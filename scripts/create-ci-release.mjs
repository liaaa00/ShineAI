import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main') throw Error('Release only from main in GitHub Actions');
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const tag = process.env.RELEASE_TAG || `v${version}-local.${date.replaceAll('-', '')}.r${process.env.GITHUB_RUN_NUMBER}`;
if (!/^v[0-9][0-9A-Za-z._-]{0,79}$/.test(tag)) throw Error('Invalid release tag');
const commit = process.env.GITHUB_SHA;
if (!/^[a-f0-9]{40}$/.test(commit)) throw Error('Missing source commit');
fs.mkdirSync('artifacts', { recursive: true });
const notes = `ShineAI ${date} 桌面体验版。内部兼容版本 ${version}，源码提交：${commit}。

本次更新（${version}）：
- 解决「仅工作区」模式下已安装 Skill 无法读取自身参考文档的问题：在 OpenAI-API（read_file / glob / grep / view_image）、网页大模型（Read / LS / Grep）、Claude Code（--add-dir）与 Kimi/ACP 全适配器打通 ShineAI 已安装/内置 Skill 目录的只读白名单；写入/编辑/删除、符号链接逃逸及敏感凭证（.env / 私钥）仍保持严格拦截。
- OpenAI-API 协议大幅提速与强推理体验升级：精简每轮下发的 MCP 工具 Schema 体积（保留核心直出工具与全部会话查询工具，减少 60%+ 工具定义 Token 占用，全量工具仍可经统一网关按需调用）；优先用本机 Node (>=18) 快速拉起内置 MCP 服务并后台预热/去重（失败自动回退 Electron）；为深度思考模型与 high/xhigh/max 档位自适应放宽首包等待超时至 240s，并补齐 gemini-4 系列 1M 上下文与 65,536 最大输出窗口识别。
- 输入区推理强度直显与一键切换：模型选择器按钮直接展示当前推理档位（如「gemini-4-neon · 高」），弹出面板内嵌常驻分段强度条（默认/低/中/高/极高）支持一键切换，并修复切换会话后残留旧推理档位的问题。
- 贴边全画布与高对比正文排版升级：拆除浮空大白框并压缩顶部导航条至 30px、无缝衔接纯白/深碳标题栏；强化 Windows 下的 700 粗体标题与正文层级对比，优化 Markdown 表格与无斜体引用块阅读质感。
- 延续国内免翻墙自动更新镜像（Ed25519 签名清单 + SHA-256 校验 + Range 断点续传，异常自动回退 GitHub Releases）。

安装文件：Windows x64 安装程序；Mac M 系列 DMG / ZIP；Mac Intel ZIP。Mac 解压或打开 DMG 后，将 ShineAI.app 移至“应用程序”。

本 Release 由 GitHub Actions 从指定源码构建。Windows 执行自动检查和实际安装器验证；Mac 在对应架构原生 runner 验证安装文件内的工作台、数据库、终端、CLI 与沙箱。未进行真实付费模型调用，也未在用户实体 Mac 上测试。详细证据见本次 Actions 运行。

安装包未商业签名，Mac 为临时签名、无 Apple Developer ID 或公证。首次打开若被拦截，请在“系统设置 → 隐私与安全性”允许打开。每个安装文件附 SHA-256；不包含个人会话、密钥或本地配置。
`;
fs.writeFileSync('artifacts/ci-release-notes.md', notes);
execFileSync('gh', ['release', 'create', tag, '--draft', '--target', commit, '--title', `ShineAI ${date} · ${tag.split('.').at(-1)}`, '--notes-file', 'artifacts/ci-release-notes.md'], { stdio: 'inherit' });
fs.appendFileSync(process.env.GITHUB_OUTPUT, `release_tag=${tag}\n`);
