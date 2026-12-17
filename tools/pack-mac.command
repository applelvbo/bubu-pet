#!/bin/bash
# 卜卜 PC 端 · macOS 离线打包（不依赖 electron-builder）
# 用法：tools/pack-mac.command                → 版本取 package.json，架构默认 arm64
#      tools/pack-mac.command 0.3.1           → 指定版本（会同步写 package.json）
#      tools/pack-mac.command "" x64          → 版本取 package.json，打 Intel(x64)
#      tools/pack-mac.command 0.3.1 x64       → 指定版本 + x64
#      tools/pack-mac.command 0.3.1 arm64     → 指定版本 + Apple Silicon（默认）
#
# 为什么不用 electron-builder：国内网络下它下完 electron 二进制后还会走 GitHub 源，
# 600 秒超时（RequestError: Timeout awaiting 'request'），重试无用。见 memory 2026-12-04。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

VER="${1:-$(node -p "require('./package.json').version")}"
ARCH="${2:-${BUBU_ARCH:-arm64}}"
case "$ARCH" in
  arm64|x64) ;;
  *) echo "架构只支持 arm64 或 x64（收到 ${ARCH}）" >&2; exit 1 ;;
esac
STAGE="/tmp/bubu-stage-$ARCH"
# 正式名是「我的卜卜」：.app 文件名、启动台显示名、dmg 卷名都用它。
# 只有数据目录还是 ~/Library/Application Support/卜卜（跟着 package.json 的 productName 走，
# 那个不能改，一改位置/开关/天气缓存全丢），所以包名和 productName 是故意分开的。
APPNAME="我的卜卜"
APP="$ROOT/release/mac-$ARCH/$APPNAME.app"
# 文件名对外用 x86 称呼 Intel 包（内部架构名仍是 Electron 的 x64），读起来更直白
DMG_ARCH="$ARCH"; [ "$ARCH" = "x64" ] && DMG_ARCH="x86"
DMG="$ROOT/release/$APPNAME-$VER-Mac-$DMG_ARCH.dmg"
ASAR="$ROOT/node_modules/.bin/asar"

echo "== 打包 卜卜 ${VER}（${ARCH}） =="

# 1) stage：按 package.json 的 files 白名单摆文件
rm -rf "$STAGE"
mkdir -p "$STAGE/electron" "$STAGE/prototype" "$STAGE/assets/idle" "$STAGE/assets/sounds"
cp electron/*.js "$STAGE/electron/"
# 统计配置是 json，不在 *.js 里；漏了它 appId 就永远是空 → 静默不上报
cp electron/ta-config.json "$STAGE/electron/"
# prototype 里 _backup/ 是 12-02 的旧备份，别打进包
rsync -a --exclude '_backup' prototype/ "$STAGE/prototype/"
cp assets/idle/*.png "$STAGE/assets/idle/"
cp assets/bubu-angry.png assets/bubu-angry-leaves.png assets/bubu-angry-outline.png \
   assets/tray-32.png "$STAGE/assets/"
cp assets/sounds/*.mp3 "$STAGE/assets/sounds/"
cat > "$STAGE/package.json" <<JSON
{ "name": "bubu-pet", "productName": "卜卜", "version": "$VER", "main": "electron/main.js", "private": true }
JSON

# 2) asar
mkdir -p "$ROOT/release"
rm -f "$ROOT/app.asar"
"$ASAR" pack "$STAGE" "$ROOT/app.asar" >/dev/null
echo "   asar $(du -h "$ROOT/app.asar" | cut -f1)，条目 $(node -e "
const a=require('$ROOT/node_modules/@electron/asar');
console.log(a.listPackage('$ROOT/app.asar').length)" 2>/dev/null || echo '?')"

# 3) app 骨架（electron 自带的 253MB Electron.app），只换 Resources 里的东西
#    图标先落到 build/icon.icns 留着，下面 rm -rf 之后就没处拿了
if [ ! -f build/icon.icns ] && [ -f "$APP/Contents/Resources/icon.icns" ]; then
  cp "$APP/Contents/Resources/icon.icns" build/icon.icns
fi

# Electron 骨架按目标架构取：
#   · 跟本机一致（arm64 机器上打 arm64）→ 直接用 node_modules 里现成的
#   · 打 x64（Intel）→ 从镜像下同版本的 darwin-x64 zip，缓存在 release/.electron-cache
ELECTRON_VER="$(node -p "require('./node_modules/electron/package.json').version")"
HOST_ARCH="$(uname -m)"
SRC_ELECTRON=""
if [ "$ARCH" = "arm64" ] && [ "$HOST_ARCH" = "arm64" ]; then
  SRC_ELECTRON="$ROOT/node_modules/electron/dist/Electron.app"
else
  ECACHE="$ROOT/release/.electron-cache"
  EZIP="$ECACHE/electron-v${ELECTRON_VER}-darwin-${ARCH}.zip"
  EDIR="$ECACHE/electron-v${ELECTRON_VER}-darwin-${ARCH}"
  if [ ! -d "$EDIR/Electron.app" ]; then
    mkdir -p "$ECACHE"
    if [ ! -f "$EZIP" ]; then
      echo "   下载 Electron ${ELECTRON_VER} darwin-${ARCH}（约 120MB，首次才下）…"
      curl -fsSL --max-time 600 \
        "https://cdn.npmmirror.com/binaries/electron/${ELECTRON_VER}/electron-v${ELECTRON_VER}-darwin-${ARCH}.zip" \
        -o "$EZIP" || { echo "下载 Electron ${ARCH} 失败" >&2; exit 1; }
    fi
    rm -rf "$EDIR"; mkdir -p "$EDIR"
    unzip -q "$EZIP" -d "$EDIR" || { echo "解压 Electron ${ARCH} 失败" >&2; exit 1; }
  fi
  SRC_ELECTRON="$EDIR/Electron.app"
fi
echo "   骨架架构：$(file "$SRC_ELECTRON/Contents/MacOS/Electron" | sed 's/.*: //')"

rm -rf "$APP"
mkdir -p "$ROOT/release/mac-$ARCH"
cp -R "$SRC_ELECTRON" "$APP"
rm -f "$APP/Contents/Resources/default_app.asar"
cp "$ROOT/app.asar" "$APP/Contents/Resources/app.asar"
cp build/icon.icns "$APP/Contents/Resources/icon.icns"
rm -f "$ROOT/app.asar"

# 4) Info.plist（CFBundleExecutable 保持 Electron 不动，改它要连带改 helper 二进制名）
P="$APP/Contents/Info.plist"
# CFBundleName 也用中文：启动台/LaunchNext 这类列表读的是它（不是 CFBundleDisplayName），
# 写成英文名列表里就只显示英文名，找不着。改这个不影响数据目录（Electron 取的是 DisplayName）。
/usr/libexec/PlistBuddy -c "Set :CFBundleName $APPNAME" "$P" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleName string $APPNAME" "$P"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $APPNAME" "$P" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $APPNAME" "$P"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.bubu.pet" "$P" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string com.bubu.pet" "$P"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VER" "$P" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleShortVersionString string $VER" "$P"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $VER" "$P" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleVersion string $VER" "$P"
/usr/libexec/PlistBuddy -c "Set :CFBundleIconFile icon.icns" "$P" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string icon.icns" "$P"
# 不要 LSUIElement：启动台 / 各类「应用程序」列表只看这个静态标记，一旦是 true 就把卜卜
# 当成「后台程序」过滤掉（同一台机器上的 Tailscale、Crisp、QuickRecorder 都因此不显示）。
# 「不出 Dock 图标」改用运行时做法：主进程 whenReady 里 app.dock.hide()。两件事拆开，才两头都占。
/usr/libexec/PlistBuddy -c "Delete :LSUIElement" "$P" 2>/dev/null || true

# 5) 改完 plist 必须重签名，否则 macOS 直接拒绝启动
#    签之前先清扩展属性：ditto/cp 会带进来 com.apple.provenance、FinderInfo 之类的「碎屑」，
#    留着的话 codesign --verify --strict 会报 "resource fork, Finder information ... not allowed"。
xattr -cr "$APP" 2>/dev/null || true
codesign --force --deep --sign - "$APP" 2>/dev/null
codesign -dv "$APP" 2>&1 | grep -E "Identifier|Signature" | sed 's/^/   /'

# 6) dmg：带背景图和箭头的安装窗口（styled dmg）
#    坑：一开始想用「挂上读写镜像 → AppleScript 让访达摆图标」，结果没「控制访达」的
#    自动化授权，直接失败（-1743）。改用 dmgbuild —— 它自己写 .DS_Store 二进制，
#    不需要任何系统授权，背景图还会自动合成 HiDPI tiff。
#    任何一步不成就退回朴素窗口，绝不因为排版问题让打包失败。
VOL="$APPNAME $VER"
BG="$ROOT/prototype/dmg-bg.png"          # 1 倍图；旁边的 dmg-bg@2x.png 会被自动认出来
VENV="$ROOT/tools/.venv-dmg"
DMGBUILD="$VENV/bin/dmgbuild"

plain_dmg() {
  echo "   出朴素窗口的包（没有背景排版）"
  rm -f "$DMG"
  hdiutil create -volname "$VOL" -srcfolder "$APP" -ov -format UDZO -quiet "$DMG"
}

rm -f "$DMG"

if [ ! -f "$BG" ]; then
  echo "   缺背景图 ${BG}，走朴素包"
  plain_dmg
else
  # dmgbuild 没装过就现装一份到 tools/.venv-dmg（不污染系统 python，进 .gitignore）
  if [ ! -x "$DMGBUILD" ]; then
    echo "   首次打包，装 dmgbuild 到 tools/.venv-dmg（约 10 秒）"
    python3 -m venv "$VENV" >/dev/null 2>&1 || true
    [ -x "$VENV/bin/pip" ] && "$VENV/bin/pip" install -q --disable-pip-version-check dmgbuild >/dev/null 2>&1 || true
  fi

  if [ -x "$DMGBUILD" ] \
     && "$DMGBUILD" -s "$ROOT/tools/dmg-settings.py" -D app="$APP" -D bg="$BG" "$VOL" "$DMG" >/tmp/bubu-dmgbuild.log 2>&1; then
    echo "   安装窗口已排版（背景图 + 箭头）"
  else
    echo "   dmgbuild 没成（日志 /tmp/bubu-dmgbuild.log），走朴素包"
    plain_dmg
  fi
fi

# 6.5) 把镜像里那个 App 的扩展属性清干净
#   dmgbuild 出来的包，挂上就能看到 App 带 com.apple.FinderInfo；用户把它拖进 /Applications
#   时会一起带走，之后 codesign --verify --strict 会报
#   "resource fork, Finder information, or similar detritus not allowed"。
#   个别启动台类 App（LaunchNext）碰到这种包干脆不收 —— 就是「拖进去看不到」的一半原因。
#   修法：转成可读写 → 挂上清干净 → 再压回只读。任何一步失败就保留原包，不影响发版。
clean_dmg_xattr() {
  RW=/tmp/bubu-clean-rw.dmg
  MP=/tmp/bubu-clean-mnt
  OUT=/tmp/bubu-clean-out.dmg
  rm -f "$RW" "$OUT"; rm -rf "$MP"
  hdiutil convert "$DMG" -format UDRW -o "$RW" -quiet >/dev/null 2>&1 || return 1
  mkdir -p "$MP"
  hdiutil attach "$RW" -readwrite -noverify -noautoopen -mountpoint "$MP" -quiet >/dev/null 2>&1 \
    || { rm -rf "$MP"; return 1; }
  find "$MP" -maxdepth 1 -name "*.app" -exec xattr -cr {} \; 2>/dev/null
  hdiutil detach "$MP" -quiet >/dev/null 2>&1 || hdiutil detach "$MP" -force -quiet >/dev/null 2>&1
  hdiutil convert "$RW" -format UDZO -imagekey zlib-level=9 -o "$OUT" -quiet >/dev/null 2>&1 \
    || { rm -rf "$MP"; rm -f "$RW"; return 1; }
  rm -rf "$MP"; rm -f "$RW"
  mv "$OUT" "$DMG" 2>/dev/null || return 1
  return 0
}
clean_dmg_xattr && echo "   镜像里的签名是干净的（无 FinderInfo 碎屑）" || echo "   清属性没成，原包照发（拖进去也能跑）"

echo "   产物 $(du -h "$DMG" | cut -f1)  $DMG"

# 7) 同步到 Gitee 工程 Releases/ 目录（固定名 bubu-pet-mac-arm64.dmg / -x86.dmg，不带版本号）
#    跟移动端的 Releases/bubu-pet.apk 对齐：覆盖同一个文件，下载地址永远不变。
#    没令牌 / 没网 / 设了 SYNC_SKIP=1 就跳过，不影响打包结果。
#    注意：Gitee 对大于阈值的大文件 raw 链接要求登录，未登录直接访问可能 403。
python3 "$ROOT/tools/sync-mac-repo.py" "$DMG" \
  || echo "   ⚠️  Gitee 同步失败（包已生成，可稍后补跑：python3 tools/sync-mac-repo.py）"
