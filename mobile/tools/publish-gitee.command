#!/bin/bash
# 把安装包发到 Gitee Release，并更新对应通道的更新清单（App 靠它判断有没有新版）
#
# 两条通道互不干扰：
#   调试包 → update-debug.json      tag 形如 2.1.0-debug
#   正式包 → update-release.json    tag 形如 2.1.0-release
# App 自己判断是哪种包（debuggable 标志），只认自己那条通道，所以不会把调试包推给正式版用户。
#
# 用法：
#   ./tools/publish-gitee.command           # 默认发 debug 通道
#   ./tools/publish-gitee.command release   # 发正式通道
#
# 准备：
#   1. Gitee → 设置 → 私人令牌，勾选 projects（仓库读写）；令牌存到 mobile/.gitee-token
#      或运行前 export GITEE_TOKEN=xxxx
#   2. 仓库名存 mobile/.gitee-repo，例如 boblv/bubu-pet（默认就是它）
#   3. 更新说明写在 tools/release-notes-<通道>.txt，或共用 tools/release-notes.txt，一行一条

set -u
cd "$(dirname "$0")/.." || exit 1

API="https://gitee.com/api/v5"
TOKEN_FILE=".gitee-token"
REPO_FILE=".gitee-repo"
NOTES_FILE="tools/release-notes.txt"
GRADLE="android/app/build.gradle"

say() { printf '%s\n' "$*"; }
die() { printf '出错：%s\n' "$*" >&2; exit 1; }

# ---------- 通道 ----------
CHANNEL="${1:-debug}"
case "$CHANNEL" in
  debug|release) ;;
  *) die "通道只能是 debug 或 release（收到 ${CHANNEL}）" ;;
esac
if [ "$CHANNEL" = "debug" ]; then
  CH_CN="调试版"; TASK="assembleDebug"; APK_DIR="debug"; APK_BASE="app-debug.apk"
else
  CH_CN="正式版"; TASK="assembleRelease"; APK_DIR="release"; APK_BASE="app-release.apk"
fi

# ---------- 版本号 ----------
CODE=$(grep -m1 'versionCode' "$GRADLE" | tr -dc '0-9')
NAME=$(grep -m1 'versionName' "$GRADLE" | sed 's/.*"\(.*\)".*/\1/')
[ -n "$CODE" ] && [ -n "$NAME" ] || die "读不到 ${GRADLE} 里的版本号"
TAG="${NAME}-${CHANNEL}"
say "版本：${NAME}（code ${CODE}）　通道：${CH_CN}"
[ "$CHANNEL" = "debug" ] && say "（要发正式版：./tools/publish-gitee.command release）"

# ---------- 凭据 ----------
TOKEN="${GITEE_TOKEN:-}"
[ -z "$TOKEN" ] && [ -f "$TOKEN_FILE" ] && TOKEN=$(tr -d ' \r\n' < "$TOKEN_FILE")
if [ -z "$TOKEN" ]; then
  printf '粘贴 Gitee 私人令牌（不会回显）：'
  read -rs TOKEN; echo
  [ -z "$TOKEN" ] && die "没有令牌，发不了"
  printf '%s' "$TOKEN" > "$TOKEN_FILE"; chmod 600 "$TOKEN_FILE"
  say "令牌已存到 ${TOKEN_FILE}（权限 600）"
fi

REPO="${GITEE_REPO:-}"
[ -z "$REPO" ] && [ -f "$REPO_FILE" ] && REPO=$(tr -d ' \r\n' < "$REPO_FILE")
if [ -z "$REPO" ]; then
  printf '仓库全名（owner/repo，默认 boblv/bubu-pet）：'
  read -r REPO
  [ -z "$REPO" ] && REPO="boblv/bubu-pet"
  printf '%s' "$REPO" > "$REPO_FILE"
fi
OWNER="${REPO%%/*}"
RNAME="${REPO##*/}"
say "仓库：${REPO}"

# ---------- 安装包 ----------
APK="dist/bubu-pet-${NAME}-${CHANNEL}.apk"
[ -f "$APK" ] || APK="android/app/build/outputs/apk/${APK_DIR}/${APK_BASE}"

if [ ! -f "$APK" ]; then
  say "没有现成的包，先编译（${TASK}）…"
  JDK_CAND=$(ls -d /tmp/jdk17/*/Contents/Home 2>/dev/null | head -1)
  SDK_CAND=$(grep -m1 '^sdk\.dir=' android/local.properties 2>/dev/null | cut -d= -f2-)
  export JAVA_HOME="${JAVA_HOME:-${JDK_CAND}}"
  export ANDROID_HOME="${ANDROID_HOME:-${SDK_CAND}}"
  export GRADLE_USER_HOME="${GRADLE_USER_HOME:-/tmp/gradle-home}"
  say "JAVA_HOME=${JAVA_HOME}"
  say "ANDROID_HOME=${ANDROID_HOME}"
  ( cd android && ./gradlew "$TASK" --no-daemon -q ) || die "编译失败"
  APK="android/app/build/outputs/apk/${APK_DIR}/${APK_BASE}"
fi
[ -f "$APK" ] || die "找不到 ${APK}，先手动跑 ./gradlew ${TASK}"

# 存一份带通道名的副本，dist 里一眼能分清是哪种包
mkdir -p dist
DIST_APK="dist/bubu-pet-${NAME}-${CHANNEL}.apk"
[ "$APK" != "$DIST_APK" ] && cp "$APK" "$DIST_APK"
APK="$DIST_APK"
SIZE=$(python3 -c "import os;print('%.1f MB' % (os.path.getsize('$APK')/1048576.0))")
say "安装包：${APK}（${SIZE}）"

# ---------- 更新说明（优先用通道专属的那份） ----------
if [ -f "tools/release-notes-${CHANNEL}.txt" ]; then
  NOTES_FILE="tools/release-notes-${CHANNEL}.txt"
fi
NOTES_JSON=$(python3 - "$NOTES_FILE" <<'PY'
import json, sys, os
p = sys.argv[1]
items = []
if os.path.exists(p):
    for line in open(p, encoding='utf-8'):
        line = line.strip().lstrip('-•').strip()
        if line:
            items.append(line)
print(json.dumps(items[:8], ensure_ascii=False))
PY
)

# ---------- 1. 仓库在不在 ----------
CODE_HTTP=$(curl -s -o /dev/null -w '%{http_code}' "$API/repos/$REPO?access_token=$TOKEN")
if [ "$CODE_HTTP" = "404" ]; then
  say "仓库不存在，创建 ${REPO} ..."
  curl -sS -X POST "$API/user/repos" \
    --data-urlencode "access_token=$TOKEN" --data-urlencode "name=$RNAME" --data-urlencode "private=false" \
    --data-urlencode "description=我的卜卜 — 桌面悬浮小萝卜" \
    --data-urlencode "auto_init=true" > /dev/null || die "建仓库失败"
  sleep 2
elif [ "$CODE_HTTP" != "200" ]; then
  die "查仓库失败（HTTP ${CODE_HTTP}），令牌权限不够？"
fi

# ---------- 2. Release（已存在就复用，方便重跑） ----------
REL=$(curl -sS "$API/repos/$REPO/releases/tags/$TAG?access_token=$TOKEN")
REL_ID=$(printf '%s' "$REL" | python3 -c "
import sys,json
try: print(json.load(sys.stdin).get('id',''))
except Exception: print('')" 2>/dev/null)

if [ -n "$REL_ID" ]; then
  say "Release ${TAG} 已存在（#${REL_ID}），复用"
else
  REL=$(curl -sS -X POST "$API/repos/$REPO/releases" \
    --data-urlencode "access_token=$TOKEN" \
    --data-urlencode "tag_name=$TAG" \
    --data-urlencode "name=我的卜卜 ${NAME}（${CH_CN}）" \
    --data-urlencode "target_commitish=master" \
    --data-urlencode "body=${CH_CN}发布。App 内「更新」按钮只在自己的通道里找新版本，说明条目见仓库根目录 update-${CHANNEL}.json")
  REL_ID=$(printf '%s' "$REL" | python3 -c "import sys,json;print(json.load(sys.stdin).get('id',''))" 2>/dev/null)
  [ -n "$REL_ID" ] || { say "$REL" | head -5; die "创建 Release 失败"; }
  say "Release #${REL_ID} 已建"
fi

# ---------- 3. 传 APK ----------
APK_NAME=$(basename "$APK")
DL_URL=$(printf '%s' "$REL" | python3 -c "
import sys,json
n = sys.argv[1]
try:
    d = json.load(sys.stdin)
    print(next((a['browser_download_url'] for a in d.get('assets', []) if a.get('name') == n), ''))
except Exception:
    print('')" "$APK_NAME" 2>/dev/null)

if [ -n "$DL_URL" ]; then
  say "这个包已经传过了：${DL_URL}"
else
  ATT=$(curl -sS -X POST "$API/repos/$REPO/releases/$REL_ID/attach_files?access_token=$TOKEN" \
    -F "file=@$APK" 2>&1)
  DL_URL=$(printf '%s' "$ATT" | python3 -c "
import sys,json
try: print(json.load(sys.stdin).get('browser_download_url',''))
except Exception: print('')")
  [ -n "$DL_URL" ] || { say "$ATT" | head -5; die "上传 APK 失败"; }
  say "APK 已上传：${DL_URL}"
fi

# ---------- 4. 写更新清单 ----------
put_file() {   # put_file <文件名> <内容>
  local f="$1" body="$2" b64 sha
  b64=$(printf '%s' "$body" | base64 | tr -d '\n')
  sha=$(curl -sS "$API/repos/$REPO/contents/$f?access_token=$TOKEN" \
    | python3 -c "
import sys,json
try: print(json.load(sys.stdin).get('sha',''))
except Exception: print('')")
  if [ -n "$sha" ]; then
    curl -sS -X PUT "$API/repos/$REPO/contents/$f" \
      --data-urlencode "access_token=$TOKEN" --data-urlencode "content=$b64" \
      --data-urlencode "sha=$sha" --data-urlencode "message=update: ${NAME} ${CHANNEL}" > /dev/null \
      || die "更新 ${f} 失败"
  else
    curl -sS -X POST "$API/repos/$REPO/contents/$f" \
      --data-urlencode "access_token=$TOKEN" --data-urlencode "content=$b64" \
      --data-urlencode "message=update: ${NAME} ${CHANNEL}" > /dev/null \
      || die "创建 ${f} 失败"
  fi
}

UPD=$(python3 - "$CODE" "$NAME" "$SIZE" "$DL_URL" "$NOTES_JSON" "$CHANNEL" <<'PY'
import json, sys, datetime
code, name, size, url, notes, channel = sys.argv[1:7]
print(json.dumps({
    "channel": channel,
    "versionCode": int(code),
    "versionName": name,
    "size": size,
    "publishedAt": datetime.date.today().isoformat(),
    "notes": json.loads(notes),
    "url": url,
}, ensure_ascii=False, indent=2))
PY
)

put_file "update-${CHANNEL}.json" "$UPD"

# ---------- 5. 正式版同步固定名下载链 ----------
# 对外海报的二维码永远指向 bubu-pet.apk（不带版本号），发新版只要覆盖它，
# 二维码就不用重做。文件名带版本号的 raw 链会被浏览器加 .zip，故用固定名 + octet-stream。
if [ "$CHANNEL" = "release" ]; then
  say "同步固定下载链 bubu-pet.apk ..."
  TOKEN="$TOKEN" APK_SRC="$APK" REPO="$REPO" python3 - <<'PY'
import os, base64, json, urllib.parse, urllib.request, urllib.error
token = os.environ['TOKEN']; apk = os.environ['APK_SRC']; repo = os.environ['REPO']
api = 'https://gitee.com/api/v5/repos/%s/contents/bubu-pet.apk' % repo
b64 = base64.b64encode(open(apk,'rb').read()).decode()
def call(method, params):
    req = urllib.request.Request(api, data=urllib.parse.urlencode(params).encode(), method=method)
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        return {'error': e.code, 'body': e.read().decode()[:200]}
sha = call('GET', {'access_token': token}).get('sha', '')
params = {'access_token': token, 'content': b64, 'message': 'sync: stable bubu-pet.apk'}
if sha:
    params['sha'] = sha
res = call('PUT' if sha else 'POST', params)
print('  bubu-pet.apk:', 'OK' if res.get('content') else res)
PY
fi

say ""
say "完成。${CH_CN}更新清单："
say "  https://gitee.com/${REPO}/raw/master/update-${CHANNEL}.json"
[ "$CHANNEL" = "release" ] && say "对外固定下载链（二维码指向它，永不变）："
[ "$CHANNEL" = "release" ] && say "  https://gitee.com/${REPO}/raw/master/bubu-pet.apk"
say ""
say "确认一下内容（等几秒 CDN 刷新）："
sleep 2
curl -sSL "https://gitee.com/${REPO}/raw/master/update-${CHANNEL}.json?t=$(date +%s)" | head -20
