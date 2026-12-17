#!/bin/bash
# 把 Mac 版 dmg 发到 Gitee Release，并更新更新清单（arm64: pc-mac-update.json / x64: pc-mac-x64-update.json）
#
# 和移动端的 publish-gitee.command 一个思路，区别：
#   · Gitee 单附件上限 100MB，而 dmg 有 126MB → 按 95MB 切成几段分别上传，
#     客户端下载后按顺序拼回去（清单里的 parts 数组）
#   · 清单里带 sha256，客户端拼完校验，防止下漏一段还以为装上了
#
# 用法：
#   tools/publish-gitee-pc.command            # 版本取 package.json，架构默认 arm64
#   tools/publish-gitee-pc.command 0.3.4      # 指定版本（会同步写 package.json）
#   tools/publish-gitee-pc.command "" x64     # Intel 版：清单写到 pc-mac-x64-update.json
#   tools/publish-gitee-pc.command 0.3.4 x64  # 指定版本 + x64
#
# 两种架构的更新清单是分开的：
#   arm64（M 系列）→ pc-mac-update.json
#   x64（Intel）  → pc-mac-x64-update.json
#
# 准备：令牌与仓库沿用移动端那份 —— mobile/.gitee-token、mobile/.gitee-repo
# 更新说明写在 tools/release-notes-pc.txt，一行一条
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1

API="https://gitee.com/api/v5"
TOKEN_FILE="mobile/.gitee-token"
REPO_FILE="mobile/.gitee-repo"
NOTES_FILE="tools/release-notes-pc.txt"
PART_LIMIT=$((95 * 1024 * 1024))     # 留 5MB 余量给 100MB 硬上限

say() { printf '%s\n' "$*"; }
die() { printf '出错：%s\n' "$*" >&2; exit 1; }

# ---------- 版本 / 架构 ----------
VER="${1:-$(node -p "require('./package.json').version")}"
[ -n "$VER" ] || die "读不到版本号"
ARCH="${2:-${BUBU_ARCH:-arm64}}"
case "$ARCH" in
  arm64|x64) ;;
  *) die "架构只支持 arm64 或 x64（收到 ${ARCH}）" ;;
esac
if [ "${1:-}" != "" ]; then
  node -e "
const fs=require('fs');const p='package.json';const d=JSON.parse(fs.readFileSync(p,'utf8'));
d.version=process.argv[1];fs.writeFileSync(p,JSON.stringify(d,null,2)+'\n');" "$VER"
  say "package.json 版本已写成 $VER"
fi
if [ "$ARCH" = "arm64" ]; then
  TAG="pc-${VER}"
  MANIFEST_FILE="pc-mac-update.json"
  ARCH_CN="Apple Silicon（M 系列）"
  DMG_ARCH="arm64"
else
  TAG="pc-x64-${VER}"
  MANIFEST_FILE="pc-mac-x64-update.json"
  ARCH_CN="Intel（x86）"
  DMG_ARCH="x86"   # 对外文件名叫 x86，内部架构仍是 x64
fi
DMG="release/我的卜卜-${VER}-Mac-${DMG_ARCH}.dmg"
say "版本：${VER}　架构：${ARCH}　tag：${TAG}　清单：${MANIFEST_FILE}"

# ---------- 包 ----------
if [ ! -f "$DMG" ]; then
  say "没有现成的包，先打一个…"
  bash tools/pack-mac.command "$VER" "$ARCH" || die "打包失败"
fi
[ -f "$DMG" ] || die "找不到 ${DMG}"
SIZE_MB=$(python3 -c "import os;print('%.1f' % (os.path.getsize('$DMG')/1048576.0))")
say "安装包：${DMG}（${SIZE_MB} MB）"

# ---------- 凭据 ----------
TOKEN="${GITEE_TOKEN:-}"
[ -z "$TOKEN" ] && [ -f "$TOKEN_FILE" ] && TOKEN=$(tr -d ' \r\n' < "$TOKEN_FILE")
[ -z "$TOKEN" ] && die "没有令牌：往 ${TOKEN_FILE} 写一个，或 export GITEE_TOKEN="
REPO="${GITEE_REPO:-}"
[ -z "$REPO" ] && [ -f "$REPO_FILE" ] && REPO=$(tr -d ' \r\n' < "$REPO_FILE")
[ -z "$REPO" ] && die "没有仓库名：往 ${REPO_FILE} 写 owner/repo"
say "仓库：${REPO}"

# ---------- 切段 ----------
WORK="release/.pc-parts"
rm -rf "$WORK"; mkdir -p "$WORK"
DMG_SIZE=$(stat -f%z "$DMG" 2>/dev/null || stat -c%s "$DMG")
N=$(( (DMG_SIZE + PART_LIMIT - 1) / PART_LIMIT ))
say "切成 ${N} 段（每段 ≤ 95MB）"
# split 后缀是 aa/ab/ac…，用 -d 换成数字，顺序更直观
split -b "$PART_LIMIT" -d -a 2 "$DMG" "$WORK/part."
PARTS=()
for f in "$WORK"/part.*; do
  n=$(basename "$f" | sed 's/part\.//')
  # 附件名固定用纯英文：更新器（Electron net.request）下载的是这个 URL，
  # 中文文件名会被 percent-encode，旧版客户端不一定吃得下。dmg 本身叫中文没关系。
  target="$WORK/BubuPet-${VER}-Mac-${DMG_ARCH}.dmg.part$((10#$n + 1))"
  mv "$f" "$target"
  PARTS+=("$target")
  say "  $(basename "$target")  $(python3 -c "import os;print('%.1f MB' % (os.path.getsize('$target')/1048576.0))")"
done

SHA=$(shasum -a 256 "$DMG" | cut -d' ' -f1)
say "sha256：${SHA}"

# ---------- Release ----------
REL=$(curl -sS "$API/repos/$REPO/releases/tags/$TAG?access_token=$TOKEN")
REL_ID=$(printf '%s' "$REL" | python3 -c "
import sys,json
try: print(json.load(sys.stdin).get('id',''))
except Exception: print('')" 2>/dev/null)

if [ -n "$REL_ID" ]; then
  say "Release ${TAG} 已存在（#${REL_ID}），复用"
else
  NOTES_BODY="我的卜卜 Mac 版 ${VER}（${ARCH_CN}）。dmg 超过 Gitee 单附件 100MB 上限，已切成多段（附件用英文名，客户端会自动拼接）；手动下载请按 part1、part2 顺序 cat 合并成 .dmg。"
  REL=$(curl -sS -X POST "$API/repos/$REPO/releases" \
    --data-urlencode "access_token=$TOKEN" \
    --data-urlencode "tag_name=$TAG" \
    --data-urlencode "name=我的卜卜 Mac ${VER}" \
    --data-urlencode "target_commitish=master" \
    --data-urlencode "body=$NOTES_BODY")
  REL_ID=$(printf '%s' "$REL" | python3 -c "import sys,json;print(json.load(sys.stdin).get('id',''))" 2>/dev/null)
  [ -n "$REL_ID" ] || { say "$REL" | head -5; die "创建 Release 失败"; }
  say "Release #${REL_ID} 已建"
fi

# ---------- 传段 ----------
URLS=()
for f in "${PARTS[@]}"; do
  name=$(basename "$f")
  existing=$(curl -sS "$API/repos/$REPO/releases/$REL_ID?access_token=$TOKEN" | python3 -c "
import sys,json
n=sys.argv[1]
try:
    d=json.load(sys.stdin)
    print(next((a['browser_download_url'] for a in d.get('assets',[]) if a.get('name')==n), ''))
except Exception: print('')" "$name")
  if [ -n "$existing" ]; then
    say "  已有：${name}"
    URLS+=("$existing")
    continue
  fi
  say "  上传 ${name} …"
  ATT=$(curl -sS -X POST "$API/repos/$REPO/releases/$REL_ID/attach_files?access_token=$TOKEN" -F "file=@$f")
  URL=$(printf '%s' "$ATT" | python3 -c "
import sys,json
try: print(json.load(sys.stdin).get('browser_download_url',''))
except Exception: print('')")
  [ -n "$URL" ] || { say "$ATT" | head -3; die "上传 ${name} 失败"; }
  say "    → ${URL}"
  URLS+=("$URL")
done
rm -rf "$WORK"

# ---------- 更新清单 ----------
NOTES_JSON=$(python3 - "$NOTES_FILE" <<'PY'
import json, sys, os
items = []
if os.path.exists(sys.argv[1]):
    for line in open(sys.argv[1], encoding='utf-8'):
        line = line.strip().lstrip('-•').strip()
        if line:
            items.append(line)
print(json.dumps(items[:8], ensure_ascii=False))
PY
)

MANIFEST=$(python3 - "$VER" "$SIZE_MB" "$SHA" "$NOTES_JSON" "$TAG" "$REPO" "${URLS[@]}" <<'PY'
import json, sys, datetime
ver, size, sha, notes, tag, repo = sys.argv[1:7]
parts = sys.argv[7:]
print(json.dumps({
    "version": ver,
    "size": f"{size} MB",
    "publishedAt": datetime.date.today().isoformat(),
    "sha256": sha,
    "notes": json.loads(notes),
    "parts": parts,
    "page": f"https://gitee.com/{repo}/releases/tag/{tag}",
}, ensure_ascii=False, indent=2))
PY
)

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
      --data-urlencode "sha=$sha" --data-urlencode "message=update: pc ${VER}" > /dev/null \
      || die "更新 ${f} 失败"
  else
    curl -sS -X POST "$API/repos/$REPO/contents/$f" \
      --data-urlencode "access_token=$TOKEN" --data-urlencode "content=$b64" \
      --data-urlencode "message=create: pc ${VER}" > /dev/null \
      || die "创建 ${f} 失败"
  fi
}
put_file "${MANIFEST_FILE}" "$MANIFEST"

say ""
say "完成。更新清单："
say "  https://gitee.com/${REPO}/raw/master/${MANIFEST_FILE}"
say "确认一下内容（等几秒 CDN 刷新）："
sleep 3
curl -sSL "https://gitee.com/${REPO}/raw/master/${MANIFEST_FILE}?t=$(date +%s)" | head -30
