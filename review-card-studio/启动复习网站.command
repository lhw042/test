#!/bin/bash
set -u

cd "$(dirname "$0")"

PORT="${PORT:-5177}"
URL="http://localhost:${PORT}/"
LOG_FILE="$(pwd)/启动日志.txt"

echo "判断引擎训练器"
echo "项目目录：$(pwd)"
echo "访问地址：${URL}"
echo "启动日志：${LOG_FILE}"
echo

front_page_ok() {
  curl -fsS "${URL}" 2>/dev/null | grep -q "判断引擎训练器"
}

api_ok() {
  curl -fsS "${URL}api/settings" >/dev/null 2>&1
}

if ! command -v node >/dev/null 2>&1; then
  echo "没有找到 Node.js。请先安装 Node.js 20 或更高版本。"
  echo
  read -r -n 1 -p "按任意键关闭窗口..."
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "没有找到 npm。请确认 Node.js 安装完整。"
  echo
  read -r -n 1 -p "按任意键关闭窗口..."
  exit 1
fi

if api_ok && front_page_ok; then
  echo "后台已经在运行，首页和接口都正常，正在打开网页。"
  open "${URL}" >/dev/null 2>&1 || true
  echo
  read -r -n 1 -p "按任意键关闭窗口..."
  exit 0
fi

if lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "端口 ${PORT} 被占用，但首页没有正常显示。"
  echo "这通常是旧后台还占着端口，尤其是在你改过文件夹名字之后。"
  echo "请先关闭旧的后台窗口，或把下面这一行发给我看："
  lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN
  echo
  read -r -n 1 -p "按任意键关闭窗口..."
  exit 1
fi

echo "正在启动后台..."
echo "这个窗口保持打开，网站就会一直运行。要停止后台，可以回到这里按 Control+C。"
echo
echo "如果启动失败，请把这个日志文件发给我：${LOG_FILE}"
echo

(
  for _ in {1..30}; do
    if api_ok && front_page_ok; then
      echo
      echo "后台启动成功，正在打开网页。"
      open "${URL}" >/dev/null 2>&1 || true
      exit 0
    fi
    sleep 0.5
  done
  echo
  echo "后台启动超时：端口 ${PORT} 没有正常响应。"
  echo "请查看日志：${LOG_FILE}"
) &

npm run dev 2>&1 | tee "${LOG_FILE}"

echo
echo "后台已停止。"
read -r -n 1 -p "按任意键关闭窗口..."
