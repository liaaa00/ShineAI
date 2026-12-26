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

本次更新（${version} 热修版）：
- 修复严重崩溃（Assignment to constant variable.）：修复 Claude Code 工具返回错误时因主进程补丁重赋 const 变量导致会话循环中断与反复重试的问题，同时一并修复子 Agent 派发中同类 const 重赋值隐患，并新增全库 AST 静态检查单测杜绝回归。
- 包含 1.0.17 全套升级：手机端到端加密远程控制（多用户隔离 + 生成文件一键预览 + 历史会话续跑）、目录访问权限三档全链路修复、原生视频与音频多模态附件支持（OpenAI / Responses / Codex CLI）、Harness v4 能力升级与 Windows 更新器跨环境 SHA-256 校验加固。

安装文件：Windows x64 安装程序；Mac M 系列 DMG / ZIP；Mac Intel ZIP。Mac 解压或打开 DMG 后，将 ShineAI.app 移至“应用程序”。

本 Release 由 GitHub Actions 从指定源码构建。Windows 执行自动检查和实际安装器验证；Mac 在对应架构原生 runner 验证安装文件内的工作台、数据库、终端、CLI 与沙箱。未进行真实付费模型调用，也未在用户实体 Mac 上测试。详细证据见本次 Actions 运行。

安装包未商业签名，Mac 为临时签名、无 Apple Developer ID 或公证。首次打开若被拦截，请在“系统设置 → 隐私与安全性”允许打开。每个安装文件附 SHA-256；不包含个人会话、密钥或本地配置。
`;
fs.writeFileSync('artifacts/ci-release-notes.md', notes);
execFileSync('gh', ['release', 'create', tag, '--draft', '--target', commit, '--title', `ShineAI ${date} · ${tag.split('.').at(-1)}`, '--notes-file', 'artifacts/ci-release-notes.md'], { stdio: 'inherit' });
fs.appendFileSync(process.env.GITHUB_OUTPUT, `release_tag=${tag}\n`);
