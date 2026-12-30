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
- 修复 Claude Code / OpenAI-API 断流与卡死隐患：修复 Claude Code 遇到上游 502 等瞬态错误自动续接时，因二次错误覆盖版本号导致看门狗失效、CLI 死流被误吞或写入僵尸队列而卡死在「正在自动续接 (1/3)」的问题；新增实时 stream_event 进展检测；同时为 OpenAI-API 补齐长等待 30s 心跳、实时重试状态横幅与运行中不误显「本轮已结束」修复。
- 预览与内置浏览器合一 + 智能免打扰体验升级：合并右侧预览面板与内置浏览器，清理多余侧边浮标与窄条，已完成任务进度卡自动收起；修复 Windows 下隐藏/收起标签页离线截屏无显示面失败的问题；新增浏览器标签页智能免打扰策略（空白页、localhost、file://、shineai-html:// 本地预览自动放行，外部已登录网页仍受保护且不抢占标签，修复 browser_new_tab 误抓自身外壳窗口，并区分用户页与跨会话报错文案）；升级全局内置前端视觉对齐与实测核验规范（统一布局/坐标锚点对齐、防重叠溢出版式约束与真实诊断/截屏闭环）。
- 性能、缓存统计与长会话稳定性升级：新增确定性条件连跑工具（run_guarded_sequence / RunGuardedSequence，支持 OpenAI-API 与网页大模型在字面量参数和确定性守卫下减少多余往返并保持完整权限护栏）；修正 Claude / Codex / OpenAI-API 实时缓存命中率与累计统计（运行中不再误闪 0%）；升级网页大模型长会话自动摘要换页续接；修复 Windows 40px 透明标题栏遮罩在弹窗暗化层下漏白块及模型选择器取消默认模型不同步的问题。
- 延续 1.0.19 国内免翻墙自动更新镜像（Ed25519 签名清单 + SHA-256 校验 + Range 断点续传，异常自动回退 GitHub Releases）。

安装文件：Windows x64 安装程序；Mac M 系列 DMG / ZIP；Mac Intel ZIP。Mac 解压或打开 DMG 后，将 ShineAI.app 移至“应用程序”。

本 Release 由 GitHub Actions 从指定源码构建。Windows 执行自动检查和实际安装器验证；Mac 在对应架构原生 runner 验证安装文件内的工作台、数据库、终端、CLI 与沙箱。未进行真实付费模型调用，也未在用户实体 Mac 上测试。详细证据见本次 Actions 运行。

安装包未商业签名，Mac 为临时签名、无 Apple Developer ID 或公证。首次打开若被拦截，请在“系统设置 → 隐私与安全性”允许打开。每个安装文件附 SHA-256；不包含个人会话、密钥或本地配置。
`;
fs.writeFileSync('artifacts/ci-release-notes.md', notes);
execFileSync('gh', ['release', 'create', tag, '--draft', '--target', commit, '--title', `ShineAI ${date} · ${tag.split('.').at(-1)}`, '--notes-file', 'artifacts/ci-release-notes.md'], { stdio: 'inherit' });
fs.appendFileSync(process.env.GITHUB_OUTPUT, `release_tag=${tag}\n`);
