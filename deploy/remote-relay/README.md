# ShineAI 私有端到端加密中继（纯公网 IP Linux 一键部署）

这是一个极轻量的**零知识盲转发中继**（内存 < 30MB，无数据库），用来在**没有域名、没有 HTTPS 证书的纯公网 IP Linux 服务器**上连接你的电脑端 ShineAI 与安卓手机。

- **真·端到端加密**：电脑与手机之间采用 `X25519 + ChaCha20-Poly1305` 应用层加密，中继本身无法读取任何代码、对话、审批内容或照片。
- **多用户严格隔离**：每台电脑持有本地独立的 `hostSecret` 所有权凭证（`ownerHash` 绑定）与 X25519 密钥对，配对码 120 秒单次有效；支持 `RELAY_AUTH_MODE=open`（多用户共享中继，终端用户开箱即用无需输入中继密钥）与 `RELAY_AUTH_MODE=token`（私密团队/个人密钥模式）。
- **支持多台电脑**：公司电脑和家里电脑可同时连入同一台中继，手机端一键切换。

---

## 方式一：systemd 直接部署（推荐 · 无需 Docker）

将本仓库（或打包后的 `deploy/remote-relay/` + `src/remote-mobile/`）传到你的 Linux 服务器后执行：

```bash
sudo PORT=8765 bash deploy/remote-relay/install-systemd.sh
```

脚本会自动生成随机高强度 `RELAY_TOKEN`、配置开机自启并打印可直接填入电脑端 ShineAI 设置页的地址和密钥。

常用运维命令：
```bash
sudo systemctl status shineai-relay
sudo journalctl -u shineai-relay -f
curl http://127.0.0.1:8765/health
```

---

## 方式二：Docker Compose 一键部署

在项目根目录执行：

```bash
export RELAY_TOKEN="$(openssl rand -base64 24 | tr '+/' '-_' | tr -d '=')"
echo "你的中继密钥: $RELAY_TOKEN"
docker compose -f deploy/remote-relay/docker-compose.yml up -d --build
```

---

## 服务器防火墙放行（别忘了云服务器控制台安全组！）

- Ubuntu/Debian (`ufw`): `sudo ufw allow 8765/tcp`
- CentOS/Rocky (`firewalld`): `sudo firewall-cmd --permanent --add-port=8765/tcp && sudo firewall-cmd --reload`
- 并在阿里云 / 腾讯云 / 华为云控制台「安全组」里放行入方向 **TCP 8765**。
