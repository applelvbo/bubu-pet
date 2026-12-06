#!/bin/bash
# 卜卜 · 把 mobile/www 同步进安卓工程（android/app/src/main/assets/public）
#
# 为什么不用 `npx cap copy android`：它会先 rimraf 掉目标目录再拷贝，
# 偶尔在 macOS 上报 ENOTEMPTY / EPERM，结果只拷进去一个 assets/ 子目录，
# 打出来的包没有 index.html —— App 里直接「网页无法打开」。
# 死过一次（2.4.11 那次白屏），所以换成「先删干净、再 rsync」。
#
# 用法：bash tools/sync-www.command

set -eu
cd "$(dirname "$0")/.." || exit 1

SRC="www"
DST="android/app/src/main/assets/public"

[ -f "$SRC/index.html" ] || { echo "❌ 找不到 $SRC/index.html"; exit 1; }
[ -f "$SRC/float.html" ] || { echo "❌ 找不到 $SRC/float.html"; exit 1; }

rm -rf "$DST"
mkdir -p "$DST"
rsync -a "$SRC/" "$DST/"

N=$(find "$DST" -type f | wc -l | tr -d ' ')
echo "✅ 已同步 $N 个文件到 $DST"

# 关键页面必须在，缺了就是白屏
for f in index.html float.html pet.js style.css; do
  [ -f "$DST/$f" ] || { echo "❌ 少了 $f，别急着打包"; exit 1; }
done
echo "✅ 关键文件齐全（index / float / pet.js / style.css）"
