#!/bin/bash
# 卜卜 PC 端 · Windows x64 打包（在 macOS 上交叉出包，不联网、不依赖 electron-builder）
# 用法：tools/pack-win.command            → 版本取 package.json
#      tools/pack-win.command 0.3.24     → 指定版本（会同步写 package.json）
#
# 为什么不用 electron-builder：它在打包这一步要往 ~/Library/Caches 写解压缓存，
# 在受限沙箱里直接 ENOENT 失败；而且它那套要联网下 winCodeSign / nsis。
# 这里改成和 pack-mac 一样的思路：拿现成的 Electron 架子拼一拼，NSIS 只负责最后一步。
#
# 前置（只需一次）：把 electron-v<ver>-win32-x64.zip 解到 .cache/win-electron
#   curl -L -o /tmp/win.zip https://npmmirror.com/mirrors/electron/45.5.0/electron-v45.5.0-win32-x64.zip
#   unzip -q /tmp/win.zip -d .cache/win-electron
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

VER="${1:-$(node -p "require('./package.json').version")}"
STAGE="/tmp/bubu-win-stage"
SRC="$ROOT/.cache/win-electron"
OUT="$ROOT/release/win-unpacked"
ASAR="$ROOT/node_modules/.bin/asar"
# exe 文件名和安装目录保持 ASCII 的 BubuPet：0.3.25 及更早的自动更新里写死了
# 「装完 start <老路径>」，一改名老版本升上来就拉不起新版。对外显示叫「我的卜卜」，
# 靠 exe 里的版本信息（FileDescription，资源管理器/任务管理器读它）+ 快捷方式名 + 安装器标题。
APPNAME="BubuPet"
TITLE="我的卜卜"

[ -d "$SRC" ] || { echo "缺少 $SRC：先把 electron win32 包解到这里（见脚本顶部注释）"; exit 1; }

echo "== 打包 Windows 卜卜 $VER =="

# 1) stage：与 pack-mac 同一份白名单
rm -rf "$STAGE"
mkdir -p "$STAGE/electron" "$STAGE/prototype" "$STAGE/assets/idle" "$STAGE/assets/sounds"
cp electron/*.js "$STAGE/electron/"
cp electron/ta-config.json "$STAGE/electron/"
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
echo "   asar $(du -h "$ROOT/app.asar" | cut -f1)"

# 3) 图标：Electron 需要 .ico（多尺寸），build 里只有 png
if [ ! -f build/icon.ico ]; then
  python3 - <<'PY'
from PIL import Image
im = Image.open("build/icon.png").convert("RGBA")
im.save("build/icon.ico", sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
print("   生成 build/icon.ico")
PY
fi

# 4) 骨架：Electron 那 357MB 原样拷过来，只换 exe 名字和 resources
rm -rf "$OUT"
cp -R "$SRC" "$OUT"
rm -f "$OUT/resources/default_app.asar"
cp "$ROOT/app.asar" "$OUT/resources/app.asar"
rm -f "$ROOT/app.asar"
mv "$OUT/electron.exe" "$OUT/$APPNAME.exe"

# 4.5) 图标 + 版本信息塞进 exe
#   Electron 官方的 exe 里带的是它自己的图标和 "Electron / GitHub, Inc." 版本信息，
#   光改名不改资源，桌面快捷方式、任务管理器、卸载列表里全都还是 Electron 那只。
#   以前只能靠 rcedit.exe + wine，mac 上跑不起来；现在用 resedit（纯 JS）直接改 PE 资源。
node tools/win/rcedit.js "$OUT/$APPNAME.exe" "$OUT/.rcedit.tmp" \
  build/icon.ico "$VER" "$TITLE" "$APPNAME.exe" || { echo "rcedit 失败（图标/版本信息没塞进去，包还能用）"; }
[ -f "$OUT/.rcedit.tmp" ] && mv "$OUT/.rcedit.tmp" "$OUT/$APPNAME.exe"

# 安装目录根上放一份 ico：快捷方式（含桌面那个）拿它当图标，不依赖 exe 资源
cp build/icon.ico "$OUT/icon.ico"

# 5) 便携版 zip（解压即用，不需要安装）
PORTABLE="$ROOT/release/$APPNAME-$VER-win-x64.zip"
rm -f "$PORTABLE"
( cd "$OUT" && zip -qr "$PORTABLE" . )
echo "   便携版 $(du -h "$PORTABLE" | cut -f1)  $PORTABLE"

# 6) 安装包（优先用 .cache/nsis 里那份 mac 版 makensis，没有才找系统的）
MAKENSIS=""
if [ -x "$ROOT/.cache/nsis/mac/makensis" ]; then
  MAKENSIS="$ROOT/.cache/nsis/mac/makensis"
  export NSISDIR="$ROOT/.cache/nsis"
elif command -v makensis >/dev/null 2>&1; then
  MAKENSIS="$(command -v makensis)"
fi

if [ -n "$MAKENSIS" ]; then
  SETUP="$ROOT/release/$APPNAME-$VER-win-x64-setup.exe"
  "$MAKENSIS" -V2 -DVER="$VER" -DAPPNAME="$APPNAME" -DTITLE="$TITLE" -DSRC="$OUT" -DOUT="$SETUP" \
    -DICON="$ROOT/build/icon.ico" "$ROOT/tools/win/installer.nsi" | tail -4
  echo "   安装包 $(du -h "$SETUP" | cut -f1)  $SETUP"
  echo "$SETUP" > /tmp/bubu-win-setup-path
else
  echo "   跳过安装包：没有 makensis"
fi

echo "完成。"
