# ShineAI

ShineAI 是以本地电脑为中心的 AI 桌面开发工程，基于 1.0.6 发布客户端重建。它保留本地项目、会话、文件、Git、终端、公开 Skill/MCP 市场，以及用户自行配置的 Claude、Codex、Gemini 和兼容 API。

当前工程包含可读的启动、安全和扩展模块，以及部分已打包、仍保留混淆命名的发布代码。它适合逐步二次开发，不等于作者完整的原始源码。

已选择性迁入官方 1.0.8 的工作日报、网页大模型、Cookie 导入、网页追加会话草稿、工作区排序和失效 worktree 文件链接回退；随后按用户确认迁入记忆核心更新，保留已有记忆内容与错误反馈修复。入口与验证边界见 [1.0.8 本地功能迁移](docs/UPSTREAM108-LOCAL-2026-10-23.md) 和 [记忆更新说明](docs/MEMORY108-2026-10-23.md)，专项验证为 `npm run smoke:upstream108`、`npm run smoke:memory108`。

旧厂商的登录、会员、计费、云中继、协作、遥测和自动更新已移除。本地身份只是本地功能配置；模型服务仍使用用户自己的凭证和额度。

## 开发

需要 Windows x64、Node.js 20+、Python 3.11+。本机完整工作目录为 `D:\AI\ShineAI`。

```powershell
npm run build
npm start
```

开发数据保存在工程的 `.data`；安装版保存在 `%APPDATA%\ShineAI\Desktop`，以避开本机另一旧项目已经使用的同名数据目录。启动不会自动读取官方版或其他旧项目的数据。改名后的浏览器偏好支持一次性复制旧键，保留新设置与原始用户内容；已有加密记录的格式参数保持兼容。

### 从 GitHub 恢复完整运行环境

仓库提交应用源码、构建脚本、测试、内置技能/MCP 代码和手机网页资源；不提交个人数据、依赖目录、官方安装快照、运行时二进制或安装包。仅克隆仓库还不能直接运行完整桌面程序。

1. 将本地保存的 `official-1.0.6.asar` 及对应的 `.asar.unpacked` 放入 `archive/`。归档 SHA-256 必须为 `352bf011b87d372e85cd8c7da35e1fccef20b271f44a4f0f43911ca26239a9fe`。然后运行 `npm run restore:dependencies`，恢复 ABI 149 的应用依赖。不要用根目录 `npm install` 替换发布快照。
2. 将固定的 `electron-v44.5.1-win32-x64.zip` 放入 `.runtime/`，运行 `python scripts/restore-runtime.py`。校验值见脚本。测试工具运行 `npm ci --prefix .runtime --ignore-scripts`。
3. 从自己的完整工程备份恢复 `resources/git-bash`、`resources/runtime`、`resources/tools`、`resources/voice`，以及 `resources/builtin-mcps/shineai-claw/node_modules`。也可用 `node scripts/restore-local-resources.mjs "完整备份目录"` 复制这些固定目录；不会读取备份中的用户数据。该 MCP 的依赖也可在其目录执行 `npm ci --omit=dev --ignore-scripts`。
4. 运行 `npm run check`，然后 `npm start`。需要重做上游解码时，还须提供未修改的 `archive/official-1.0.6/` 基线；普通开发直接修改现有 `src`。

本机完整工程保留这些离线资源。GitHub 上传的是工程代码，不是完整安装分发镜像。

## 验证与打包

**直接在 GitHub 打包：**打开 **Actions → Build and release desktop installers → Run workflow**，
选择 `main` 运行。工作流自动生成 Windows x64、Mac M 系列与 Intel 安装文件，检查通过后
公开 Release，日常发版不需要本地重复打包。操作与固定依赖维护见
[GitHub 发布流程](docs/GITHUB_RELEASES.md)。以下命令用于本地开发验证。

```powershell
npm run check
npm run smoke:brand
npm run smoke:file-links
npm run smoke:market
npm run e2e:local
npm run package:win
```

Mac 的 Apple Silicon / Intel 安装包由原生 macOS GitHub Actions 构建，流程、验证范围与
首次打开说明见 [macOS 打包](docs/MACOS_PACKAGING.md)。请按 Release 日期和提交号区分同为 1.0.6 的安装包。

`npm run smoke:desktop-baseline` 会构建开发版并依次验证启动后可输入、会话与工具逐层展开、800 条历史消息下的流式输出、草稿切换和停止恢复。测试使用独立配置及本机模拟接口，报告写入测试目录。可用 `SHINEAI_TEST_ELECTRON` 指向同版本的 Electron 可执行文件。

`check` 包含单元、构建、真实 Electron 窗口、隔离边界、云服务移除、Codex 模拟中转和本地响应检查。`e2e:local` 覆盖项目、文件、Git、真实终端与重启保存；这些检查不使用用户的模型密钥。`npm run e2e` 会调用已配置模型，需自行选择执行。

安装包输出为 `artifacts/installer/ShineAI-1.0.6-windows-x64-setup.exe`。打包工具首次准备步骤见 [安装与打包](docs/INSTALLER.md)。已有旧名称安装包不会因修改源码而自动更新。

## 代码入口

| 路径 | 用途 |
|---|---|
| `src/main/bootstrap.cjs` | 独立配置、窗口隔离、IPC 边界 |
| `src/main/extensions/` | 新功能与兼容修复，优先在这里开发 |
| `src/main/security/` | IPC 来源验证、云服务拦截 |
| `src/preload/` | 受控桌面接口与类型 |
| `src/renderer/` | 桌面 UI、全局图片/视频外观、文件定位 |
| `resources/builtin-skills/`、`resources/builtin-mcps/` | 随应用提供的本地能力 |
| `resources/web-client/` | 已发布的手机网页产物，尚未接入自建远程服务 |
| `scripts/`、`test/` | 构建、补丁、运行检查与单元测试 |

手机协同建议采用“手机网页 → 自建账号/设备服务器 → 电脑端出站连接”的方式。会话状态和产物按需同步，任务在电脑执行；电脑离线时无法操作电脑文件。现有手机网页并非可直接上线的自建方案。依据、可复用范围和实施顺序见 [手机远程协同分析](docs/MOBILE-REMOTE-PLAN.md)。

更多说明：[二次开发指南](docs/二次开发指南.md)、[文件定位](docs/FILE_LINKS.md)、[本轮交付记录](docs/SHINEAI-DELIVERY-2026-10-15.md)。其他检查报告包含此前开发阶段的历史证据，应以本轮记录区分实际验证范围。

旧独立开发版切换到完整 ShineAI 程序的备份方式、数据兼容和品牌保留范围，见
[品牌迁移说明](docs/BRAND_MIGRATION.md)。窗口和 Windows 文件图标已使用项目自己的日出标识。

壁纸文字保持默认，按需开启 [手动文字效果](docs/MANUAL_TEXT.md)。同类开源项目的
源码对照与后续优先级见 [整体优化分析](docs/PROJECT_OPTIMIZATION_2026-10-18.md)。

内置技能修正、模型接入指引、社区市场重试与工作目录显示，见
[可用性修正记录](docs/USABILITY_2026-10-18.md)。专项验证：`npm run smoke:usability`。

本仓库的重建与改名不改变上游及第三方代码、资源的权利归属；保留原有许可文件。没有将整个重建工程重新声明为 MIT 授权。
