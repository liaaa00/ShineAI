<div align="center">

<img src="resources/icon.png" alt="ShineAI" width="84" height="84" />

# ShineAI

**本地优先的多模型 AI 桌面工作台**

把模型对话、项目文件、代码编辑、终端执行、内置浏览器、公开 Skill 与 MCP 工具整合在一个完全掌控在自己电脑上的桌面应用里。

[![Releases](https://img.shields.io/github/v/release/liaaa00/ShineAI?include_prereleases&label=最新版本&color=2563eb)](https://github.com/liaaa00/ShineAI/releases)
![Platform](https://img.shields.io/badge/平台-Windows%20x64%20%7C%20macOS%20arm64%20%2F%20x64-0ea5e9)
![Mode](https://img.shields.io/badge/架构-Local--First%20纯本地数据-10b981)

[立即下载最新版本](https://github.com/liaaa00/ShineAI/releases) · [快速上手](#快速上手) · [功能亮点](#核心功能) · [二次开发](#本地开发与构建)

</div>

---

## 核心功能

| 模块 | 说明 |
|---|---|
| **多模型统一接入** | 支持自行配置 OpenAI / Anthropic / Gemini 兼容 API 与第三方中转（支持一键拉取模型列表）、自带/本机 CLI 引擎（Claude Code、Codex 等）以及网页大模型 + 本地工具链协同。 |
| **本地优先 · 数据自主** | 已移除旧云端登录、会员订阅、计费、云中继与遥测上报；会话记录、记忆、配置全部留在本地，模型凭证与额度完全由用户自行管理。 |
| **一体化工作台** | 左侧「空间 → 会话」直列视图，内置文件树与 Monaco 代码编辑器、真实本地终端（PTY）、Git 差异审阅、内置浏览器与实时预览。 |
| **多会话流畅并发** | 针对多窗口与双会话同时流式输出做了隔离与节流优化；支持运行中排队发消息、历史草稿撤回、中文实时步骤卡与工具执行分类展示。 |
| **公开 Skill 与 MCP 市场** | 内置并保留公开 Skill 市场与 MCP 市场，无需云账号即可浏览、刷新、一键下载与本地安装，支持从本地目录 / GitHub 导入技能及重复技能清理。 |
| **外观与桌面体验** | 支持自定义图片/视频壁纸、毛玻璃质感、手动文字效果、Mermaid 图表与图片内联预览，Windows 安装版支持应用内检查与下载新版安装包。 |

---

## 下载安装

前往 **[GitHub Releases](https://github.com/liaaa00/ShineAI/releases)** 下载对应平台的最新安装包（每个安装包均附带 `.sha256` 校验文件）：

| 平台 | 安装文件 | 说明 |
|---|---|---|
| **Windows (x64)** | `ShineAI-*-windows-x64-setup.exe` | 运行安装即可；已安装用户可在应用内「设置 → 常规 → 检查更新」获取新版（自动跟随系统代理）。 |
| **macOS (Apple Silicon / M 系列)** | `ShineAI-*-arm64.dmg` 或 `.zip` | 打开 DMG 或解压后，将 `ShineAI.app` 拖入「应用程序」。 |
| **macOS (Intel x64)** | `ShineAI-*-x64.zip` | 解压后将 `ShineAI.app` 移入「应用程序」。 |

> **提示**：安装包由 GitHub Actions 从源码自动构建，目前未进行商业代码签名或 Apple 公证。macOS 首次打开若被系统拦截，请前往「系统设置 → 隐私与安全性」点击允许打开。安装包不包含任何个人会话、密钥或配置。

---

## 快速上手

1. **接入模型**：打开 ShineAI，进入 **设置 → AI 模型**，点击「新增模型服务」填入你的 API 地址与密钥（支持自动拉取可用模型并测试连接）；也可以展开「本机 CLI」选用已安装的命令行引擎，或前往 **网页大模型** 登录常用网页模型。
2. **开始协作**：新建或打开本地项目工作区，直接发送需求即可读写代码、执行终端命令、查看文件变更与实时预览。
3. **扩展能力**：前往 **设置 → 能力** 管理自定义技能、内置技能、MCP 外部工具与自定义提示词，或从技能市场一键安装社区技能。

---

## 本地开发与构建

> **工程说明**：本项目基于 `1.0.6` 发布客户端重建为本地优先桌面工程，包含可读的主进程启动、安全边界、扩展模块与测试套件，以及部分仍保留混淆命名的上游打包代码；适合持续二次开发与功能演进，不等于上游作者完整的原始工程源码。

### 环境要求

- Windows x64（macOS 安装包推荐直接通过 GitHub Actions 原生 runner 构建）
- Node.js 20+、Python 3.11+

### 日常开发命令

```powershell
npm run build      # 同步 src -> out 并生成构建指纹
npm start          # 启动独立隔离的开发版（数据保存在 .data）
npm run check      # 运行全部单元测试、构建校验与核心冒烟检查
npm run e2e:local  # 本地项目、文件、Git、终端与重启持久化端到端检查
npm run package:win
```

> 数据目录严格隔离：开发版数据保存在工程目录 `.data/`；Windows 安装版数据保存在 `%APPDATA%\ShineAI\Desktop`，不会自动迁移或覆盖其他旧版本配置。

### 云端自动打包发布

日常发版无需本机重复打包：直接打开本仓库 **Actions → `Build and release desktop installers` → Run workflow**（分支选择 `main`），工作流会自动完成测试、构建 Windows x64 / macOS arm64 / macOS Intel 安装包并发布到 Releases。详细说明见 [GitHub 发布流程](docs/GITHUB_RELEASES.md) 与 [macOS 打包说明](docs/MACOS_PACKAGING.md)。

<details>
<summary><strong>从 GitHub 克隆后恢复完整离线运行环境（点击展开）</strong></summary>

仓库仅提交源码、脚本、测试与内置技能/MCP 代码，不提交个人数据、依赖快照、官方归档、运行时二进制或安装包。从零克隆后需按以下步骤恢复完整本地运行环境：

1. 将本地保存的 `official-1.0.6.asar` 及对应的 `.asar.unpacked` 放入 `archive/`（归档 SHA-256 须为 `352bf011b87d372e85cd8c7da35e1fccef20b271f44a4f0f43911ca26239a9fe`），执行 `npm run restore:dependencies` 恢复原生 ABI 149 依赖（请勿在根目录执行 `npm install` 覆盖依赖快照）。
2. 将固定版本 `electron-v44.5.1-win32-x64.zip` 放入 `.runtime/`，执行 `python scripts/restore-runtime.py`，测试依赖运行 `npm ci --prefix .runtime --ignore-scripts`。
3. 从完整本地工程备份恢复 `resources/git-bash`、`resources/runtime`、`resources/tools`、`resources/voice` 及 `resources/builtin-mcps/shineai-claw/node_modules`（可执行 `node scripts/restore-local-resources.mjs "<备份目录>"`）。
4. 运行 `npm run check` 验证通过后，即可 `npm start` 启动开发版。

</details>

---

## 目录结构

| 路径 | 用途 |
|---|---|
| `src/main/bootstrap.cjs` | 独立配置、窗口隔离、更新器与 IPC 边界 |
| `src/main/extensions/` | 新增能力、兼容性修复与扩展逻辑（新功能优先放这里） |
| `src/main/security/` | IPC 来源校验、云服务拦截策略 |
| `src/preload/` | 受控桌面桥接接口与类型声明 |
| `src/renderer/` | 桌面端界面、主题外观、实时进度与交互模块 |
| `resources/builtin-skills/`、`resources/builtin-mcps/` | 随应用内置的本地技能与 MCP 服务 |
| `scripts/`、`test/` | 构建脚本、冒烟测试、打包流水线与单元测试 |

## 相关文档

- [二次开发指南](docs/二次开发指南.md) · [GitHub 发布流程](docs/GITHUB_RELEASES.md) · [安装与打包](docs/INSTALLER.md) · [macOS 打包](docs/MACOS_PACKAGING.md)
- [1.0.8 本地功能迁移](docs/UPSTREAM108-LOCAL-2026-10-23.md) · [记忆更新说明](docs/MEMORY108-2026-10-23.md) · [文件定位说明](docs/FILE_LINKS.md) · [手动文字效果](docs/MANUAL_TEXT.md) · [品牌迁移说明](docs/BRAND_MIGRATION.md) · [手机远程协同分析](docs/MOBILE-REMOTE-PLAN.md)

---

## 版权与声明

本仓库的重建、本地化改造与改名不改变上游及第三方代码、资源的原有权利归属；原有许可文件均已保留，未将整个重建工程重新声明为 MIT 授权。
