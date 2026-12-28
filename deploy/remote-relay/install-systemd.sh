#!/usr/bin/env bash
set -euo pipefail

# ShineAI 私有盲转发中继一键 systemd 部署脚本（适用于纯公网 IP Linux 服务器）
# 用法（在 Linux 服务器项目目录下执行）：
#   sudo bash deploy/remote-relay/install-systemd.sh
# 可选环境变量：
#   PORT=8765 RELAY_TOKEN="你的自定义密钥" INSTALL_DIR="/opt/shineai-relay"

PORT="${PORT:-8765}"
INSTALL_DIR="${INSTALL_DIR:-/opt/shineai-relay}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node.js 18+（建议 Node 20）。"
  exit 1
fi

NODE_BIN="$(command -v node)"
echo "[1/5] 准备目录 ${INSTALL_DIR}..."
mkdir -p "${INSTALL_DIR}/public"
cp "${SCRIPT_DIR}/server.mjs" "${INSTALL_DIR}/server.mjs"
cp "${SCRIPT_DIR}/update-mirror.mjs" "${INSTALL_DIR}/update-mirror.mjs"
cp "${SCRIPT_DIR}/package.json" "${INSTALL_DIR}/package.json"

if [ -d "${REPO_ROOT}/src/remote-mobile" ]; then
  cp -r "${REPO_ROOT}/src/remote-mobile/"* "${INSTALL_DIR}/public/"
elif [ -d "${SCRIPT_DIR}/public" ]; then
  cp -r "${SCRIPT_DIR}/public/"* "${INSTALL_DIR}/public/"
else
  echo "[错误] 找不到手机端静态文件目录（src/remote-mobile 或 public）。"
  exit 1
fi

echo "[2/5] 安装唯一依赖 ws..."
(cd "${INSTALL_DIR}" && npm install --omit=dev --no-audit --no-fund)

ENV_FILE="${INSTALL_DIR}/.env"
if [ -n "${RELAY_TOKEN:-}" ]; then
  TOKEN="${RELAY_TOKEN}"
elif [ -f "${ENV_FILE}" ] && grep -q '^RELAY_TOKEN=' "${ENV_FILE}"; then
  TOKEN="$(grep '^RELAY_TOKEN=' "${ENV_FILE}" | head -n1 | cut -d= -f2-)"
else
  TOKEN="$("${NODE_BIN}" -e "console.log(require('crypto').randomBytes(24).toString('base64url'))")"
fi

echo "[3/5] 写入配置文件 ${ENV_FILE}（权限 600）..."
cat > "${ENV_FILE}" <<EOF
HOST=0.0.0.0
PORT=${PORT}
RELAY_TOKEN=${TOKEN}
EOF
chmod 600 "${ENV_FILE}"

echo "[4/5] 写入 systemd 服务 /etc/systemd/system/shineai-relay.service..."
cat > /etc/systemd/system/shineai-relay.service <<EOF
[Unit]
Description=ShineAI Self-Hosted Blind E2EE Relay
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=${NODE_BIN} ${INSTALL_DIR}/server.mjs
Restart=always
RestartSec=3
MemoryMax=128M
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

echo "[5/5] 启动服务..."
systemctl daemon-reload
systemctl enable shineai-relay
systemctl restart shineai-relay
sleep 1
systemctl --no-pager status shineai-relay | head -n 12 || true

PUBLIC_IP="$(curl -fsS --max-time 3 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
echo ""
echo "=============================================================="
echo "  ShineAI 私有中继已部署成功！（端到端加密盲转发）"
echo "=============================================================="
echo "  中继地址（填进电脑端 ShineAI 设置页）： http://${PUBLIC_IP}:${PORT}"
echo "  中继密钥（填进电脑端 ShineAI 设置页）： ${TOKEN}"
echo "  健康检查： curl http://127.0.0.1:${PORT}/health"
echo "  请确保云服务器安全组/防火墙已放行 TCP ${PORT} 端口。"
echo "=============================================================="
