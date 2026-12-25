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
- 手机远程控制（E2EE 端到端加密 · 多用户隔离）：在「设置 → 远程控制」提供开箱即用的极简手机遥控，采用 X25519 + ChaCha20-Poly1305 应用层加密（兼容 Electron 运行时）与每台电脑独立所有权凭证；手机端支持搜索历史会话、历史/已终止会话自动续跑、代码改动查看、语音输入与拍照传图，以及生成文件（HTML / 图片 / 文本）一键点击预览。
- 目录访问权限全链路修复：统一「仅工作区 / 用户目录 / 完全访问」三档路径校验与提示词策略，完全访问与用户目录模式下可直接读写桌面、文档等非系统目录（仍保留系统关键目录黑名单保护），并支持会话内热切换同步与真实状态提示。
- 原生视频与音频多模态附件支持：打通 OpenAI Chat Completions / Responses API（自动通过 `/v1/files` 上传大视频并在 400/过期时自动降级重传）以及 Codex CLI 本地代理视频桥接。
- Agent 执行架构与交互体验升级：引入 Hashline 行锚点编辑、统一续跑与增量语义校验门控、防作弊护栏与轨迹经验复用、Codex 断连重连去重与异步缓存清理、rAF 流式渲染与 Markdown 分块缓存、以及支持断点续传的 Windows 后台自动更新。

安装文件：Windows x64 安装程序；Mac M 系列 DMG / ZIP；Mac Intel ZIP。Mac 解压或打开 DMG 后，将 ShineAI.app 移至“应用程序”。

本 Release 由 GitHub Actions 从指定源码构建。Windows 执行自动检查和实际安装器验证；Mac 在对应架构原生 runner 验证安装文件内的工作台、数据库、终端、CLI 与沙箱。未进行真实付费模型调用，也未在用户实体 Mac 上测试。详细证据见本次 Actions 运行。

安装包未商业签名，Mac 为临时签名、无 Apple Developer ID 或公证。首次打开若被拦截，请在“系统设置 → 隐私与安全性”允许打开。每个安装文件附 SHA-256；不包含个人会话、密钥或本地配置。
`;
fs.writeFileSync('artifacts/ci-release-notes.md', notes);
execFileSync('gh', ['release', 'create', tag, '--draft', '--target', commit, '--title', `ShineAI ${date} · ${tag.split('.').at(-1)}`, '--notes-file', 'artifacts/ci-release-notes.md'], { stdio: 'inherit' });
fs.appendFileSync(process.env.GITHUB_OUTPUT, `release_tag=${tag}\n`);
