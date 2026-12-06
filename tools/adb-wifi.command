#!/bin/bash
# 卜卜 · 开无线调试（一条命令，之后可以拔线）
#
# 为什么需要这个脚本：这台手机是 Android 10，没有 Android 11 才有的
# 「无线调试 + 配对码」界面，只能用老办法 —— 先插 USB，让手机把调试端口
# 开到 Wi-Fi 上（adb tcpip 5555），再从电脑连过去。
# 手机重启 / 关掉开发者选项后这个端口就没了，所以每次重启后跑一遍这条命令就行。
#
# 用法：工具目录下 ./adb-wifi.command      或   bash tools/adb-wifi.command

set -u
PORT=5555

command -v adb >/dev/null 2>&1 || { echo "❌ 没找到 adb，先 brew install android-platform-tools"; exit 1; }

# 只挑 USB 那条（无线设备的序列号里带冒号）
USB=$(adb devices | awk -F'\t' '$2 ~ /device/ && $1 !~ /:/ {print $1; exit}')

if [ -z "${USB}" ]; then
  echo "❌ 没看到 USB 连接的手机。"
  echo "   无线调试第一次必须先插线：插上 → 手机上「允许 USB 调试」→ 再跑一次。"
  exit 1
fi

MODEL=$(adb -s "$USB" shell getprop ro.product.model 2>/dev/null | tr -d '\r')
SDK=$(adb -s "$USB" shell getprop ro.build.version.sdk 2>/dev/null | tr -d '\r')
echo "📱 手机：${MODEL:-未知}（Android API ${SDK:-?}）"

# 拿 Wi-Fi 上的 IP（wlan0，偶尔是 wlan1/wlan2）
IP=""
for IF in wlan0 wlan1 wlan2; do
  IP=$(adb -s "$USB" shell "ip addr show $IF 2>/dev/null" | awk '/inet /{sub(/\/.*/,"",$2); print $2; exit}' | tr -d '\r')
  [ -n "$IP" ] && break
done
[ -z "$IP" ] && IP=$(adb -s "$USB" shell "ip route get 1.1.1.1 2>/dev/null" | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1); exit}' | tr -d '\r')

if [ -z "${IP}" ]; then
  echo "❌ 读不到手机的 Wi-Fi IP —— 先确认手机连的是 Wi-Fi（不是只开流量）"
  exit 1
fi
echo "🌐 手机 IP：${IP}"

echo "🔧 把调试端口开到 Wi-Fi（adb tcpip ${PORT}）…"
adb -s "$USB" tcpip "$PORT" >/dev/null 2>&1
sleep 2

echo "🔌 连过去（${IP}:${PORT}）…"
adb connect "${IP}:${PORT}" 2>&1 | tail -1
sleep 1

# 复查：无线那条真的在，且能执行命令
if adb devices | awk -F'\t' '$2 ~ /device/' | grep -q "${IP}:${PORT}"; then
  echo "✅ 好了，现在可以拔数据线了。"
  echo "   之后所有命令都加 -s ${IP}:${PORT}，例如："
  echo "   adb -s ${IP}:${PORT} install -r 某个.apk"
else
  echo "❌ 连上了但设备不在线。检查：手机和电脑是不是同一个 Wi-Fi；"
  echo "   路由器有没有开「AP 隔离 / 访客网络」（开着就连不通）。"
  exit 1
fi
