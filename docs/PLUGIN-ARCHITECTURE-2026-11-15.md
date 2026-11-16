# ShineAI 2.0：保留内核 + 一切插件化 + 吸收 dsh 能力（方案 v1，2026-11-15）

> 这个方案取代此前的 `DSH-REBUILD-PLAN`（那份是"换底座"，已废）。
> 目标一句话：**内核还是我们的（多 CLI 适配器、Electron 壳、数据链路），但架构换成插件制；dsh 的能力按插件一块块拿进来；现有功能顺手精简。**

## 1. 三条原则

1. **内核不动**：Claude Code / Codex / Gemini / OpenCode 适配器、会话持久化、IPC 边界、打包分发，全部保留。
2. **一切插件化**：新功能只能以插件形式进入；老功能按插件边界重构，没重构完的留在旧壳里跑（绞杀者模式）。
3. **只留有用的**：现有 64 个 extension 里，长期没被用到的直接砍掉，不做兼容包袱。

## 2. 宿主选择：用 `@deepseek-ai/cordis` 4.1.0，不自研

事实：`@deepseek-ai/cordis` 在 `/tmp/dsh-analysis/vendor/cordis`，`version 4.1.0`，**公开发布**（`publishConfig.access: public`），MIT 系（与 dsh 同源）。

为什么用它而不是自己写一套：

| 理由 | 说明 |
|---|---|
| 与 dsh 同源 | dsh 的 62 个 `ui-*`、`packages/*` 全是 Cordis 插件；将来要搬它的能力，插件契约天然对齐，不用写适配层 |
| 它解决的是真问题 | 服务注入（`inject`）、依赖就绪等待、**可逆副作用**（`ctx.effect()` 卸载时自动清理）、HMR，这些正是现在 64 个 `register…()` 手工拼装没有的 |
| 已被验证 | dsh 用它承载了 59 个包组的组合 |

代价（要认账）：ESM-only；每次插件切换都走"卸载→重载"，状态必须可重建；`ctx` 服务契约一旦定下就很难改，得先设计再动手。

## 3. 插件契约（先定这个，再写代码）

每个插件是一个模块 + 一份 manifest：

```
plugins/<name>/
  package.json      # dsh 风格：{ "dsh": { "client": {...} } } 或我们自己的 "shineai": {...}
  src/index.mjs     # export const name / export const inject / export function apply(ctx)
  src/client.mjs    # 可选：UI 贡献（面板、设置页、会话装饰）
```

manifest 必填字段（我们自己的最小集）：

| 字段 | 作用 |
|---|---|
| `id` | 稳定标识（禁用/启停/迁移都用它） |
| `kind` | `host` / `adapter` / `ui` 三类，决定它在哪一层被加载 |
| `inject` | 依赖的服务名（`sessions`、`providers`、`ipc`、`db`、`approval`、`tools`…） |
| `platform` | `win` / `mac` / `*`，给平台锁定运行时（Claude/Codex 二进制）用 |
| `defaultEnabled` | 默认开关；精简掉的功能直接不注册 |

硬约束：**插件只能通过 `ctx` 拿到服务，不许直接 `require('../index.js')` 里的内部符号**。这条是防止"插件化"退化成"把压缩产物再 import 一遍"。

## 4. 三层插件，各自装什么

| 层 | 装什么 | 现状 |
|---|---|---|
| **adapter（内核适配器）** | `claude-code` / `codex-appserver` / `gemini-cli` / `opencode` / `openai-api`；每个适配器把 CLI 的流式事件翻译成统一 `SessionEvent` | 现在在压缩 bundle 里，P2 逐个外提 |
| **host（能力）** | 审批、工具门禁、MCP、Skills、计划/待办、团队编排、IM、Butler、记忆 | 现在散在 `src/main/extensions/*.cjs`（64 个），P1 起逐个规范化 |
| **ui（界面贡献）** | 会话装饰（状态点、来源标记）、设置页、面板、审批卡外观 | 已搬的 dsh 展示件（markdown/图标/会话流 CSS/审批卡）先作为**第一批 ui 插件**接入 |

## 5. dsh 能力的吸收顺序（按依赖强度，不按名气）

| 序 | 能力 | dsh 来源 | 依赖 | 判断 |
|---|---|---|---|---|
| 1 | 审批 / 工具门禁（五段式策略） | `packages/guard`、`sandbox`、`interaction` | 只需 `tools`+`approval` 服务 | **先做**，我们现在的审批卡是手搓的，这块最该吸收 |
| 2 | Skills / MCP 注册表 | `packages/skill`、`mcp` | `tools` | 顺着做，迁移成本低 |
| 3 | 计划 / 待办 / 目标 | `plan`、`todo`、`goal` | 会话事件流 | 中等 |
| 4 | 会话投影 / 标题 / 统计 | `session-*` 系列（尤其 `session-projection`、`session-title`） | 会话事件模型要对齐 | 有价值但要先统一事件模型 |
| 5 | 团队 / subagent（含 `subagent-claude-code`/`codex`） | `team`、`subagent/*` | 内核编排 | 最后做；它那套是"dsh 主对话 + CLI 当子 agent"，和我们方向相反，只取实现不取定位 |
| 6 | UI slots 化 | `packages/client/ui-*`（62 个） | 它的 client 服务契约（api-gateway/stores） | 只在第 1–4 步稳定后再谈，避免又变成搬 CSS |

## 6. 现有功能的精简（ShineAI 侧，按功能展示）

> 已确认：**精简只针对 ShineAI**，不动 dsh。**工作台（首页看板：待处理/在跑/收藏/优先级）保留。**

| 用户能看到的功能 | 涉及模块 | 建议 |
|---|---|---|
| 工作台首页看板 | （主 bundle 内 + `dev-workbench.css`） | **保留**，不动 |
| 会话收发、流式输出、文件预览、图片缓存 | `chat-sync`、`chat-file-preview`、`chat-image-cache`、`running-input` | **留**；`chat-*` 三个合并为 `chat-render` |
| 后台任务与工具历史、完成通知 | `background-tool-history`、`background-completion-policy`、`task-completion-policy`、`task-notifications` | **留**；四个合并为 `background` |
| 轮次快照 / 上下文预算 / 崩溃恢复 | `turn-snapshot`、`snapshot-budget`、`recovery-context` | **留** |
| 模型接入（Claude/Codex/Gemini/OpenCode/中转） | `provider-defaults`、`provider-probe-body`、`provider-proxy`、`relay-credentials`、`claude-auth`、`claude-effort`、`codex-endpoint`、`codex-routing`、`port-discovery` | **留**（核心差异化） |
| 审批 / 工具门禁 / 执行策略 / 回滚保护 | `approval-request`、`tool-gate-policy`、`execution-policy`、`rollback-guard` | **留**；P3 起内部换成 dsh 的实现，行为不变 |
| Skills + 市场 | `builtin-skills`、`public-skill-install`、`skill-leaderboard`、`market-download`、`market-install` | 合并为 `skills` + `market` 两个 |
| MCP | `mcp-probe`、`mcp-save` | 合并为 `mcp` 一个 |
| 网页 LLM 桥接 | `web-llm-mcp`、`web-llm-state`、`web-llm-target` | 待确认（还在用就留） |
| 图片生成 / 异步图片 / 查看 | `direct-image`、`image-async-adapter`、`image-view-events` | 合并为 `image` |
| 外观 / 窗口材质 / 启动画面 / 启动窗口 / 截屏快捷键 | `appearance`、`appearance-window-material`、`startup-screen`、`startup-window`、`screenshot-shortcuts` | 合并为 `theme` + `startup` |
| 桌宠 | `pet-persona` | 建议删（确认无人使用后） |
| 常驻/管家 | `resident`、`resident-judge`、`resident-runner`、`resident-store`、`resident-watcher` | 待确认 |
| 开发者工具 | `project-run`、`webapp-testing-runtime`、`browser-cookies`、`browser-input-focus`、`reveal-local-path`、`moved-path`、`local-cli-status` | 合并为 `devtools` |
| 记忆策略 / 108 备份 / 上游兼容 / 已下线云服务清理 | `memory-policy`、`memory108-backup`、`upstream108`、`removed-cloud-services` | `memory-policy` 留；后两个归档（一次性迁移补丁） |
| 基础管道 | `async-process`、`runtime-info`、`extension-registry`、`request-diagnostics`、`local-identity` | **留**；`extension-registry` 由插件宿主取代 |

净结果：**64 个模块 → 约 16 个插件**。

### 6.1 已确认决策（2026-11-15）

| 决定 | 内容 |
|---|---|
| 宿主 | 采用 `@deepseek-ai/cordis` 4.1.0（MIT，已在 `.chatv2-build` 安装并跑通 `apply → mounted → disposed`） |
| 精简范围 | 只精简 ShineAI；dsh 不动 |
| 工作台 | **保留**，不进精简名单 |
| dsh 的结果回传契约 | **不采用**：不接受"子 agent 只回最终答案 + 安全错误诊断"，理由见 §5 说明（我们要可见、可中断、可审批） |

## 7. 阶段与验收门

| 阶段 | 内容 | 验收（硬指标） | 估时 |
|---|---|---|---|
| **P0 宿主骨架** | 引入 cordis，`bootstrap.cjs` 里建 `ctx`，提供 `ipc/db/sessions/providers/tools` 五个基础服务；写一个 `hello` 插件证明加载/卸载/依赖等待都工作 | 应用照常启动；`hello` 能加载并在退出时正确 dispose；旧 64 个 extension 一个没动 | 2–3 天 |
| **P1 首批迁移** | 挑 2 个边界清晰的（建议 `background-tool-history` + `running-input`）改成插件；加插件开关 UI（先配置文件中） | 两个插件可独立启停；关闭后功能真的消失且不报错；`npm run check` 全绿 | 3–5 天 |
| **P2 适配器插件化** | `claude-code` 适配器外提成 `adapter` 插件（其余先留旧壳） | 插件版跑一个真任务，事件流与旧实现一致；可随时切回旧适配器 | 1–2 周 |
| **P3 吸收 dsh 审批/门禁** | 按第 5 节第 1 项接入，替换我们手搓的审批策略 | 写操作前必须人工确认这条不退化；审批卡 UI 不变（或更好） | 1–2 周 |
| **P4 Skills/MCP + 计划待办** | 吸收 dsh 对应实现 | 现有 `SKILLs/` 与 MCP 配置可用 | 2–3 周 |
| **P5 精简收口** | 按第 6 节删/合并；插件开关进设置页 | 删除的功能代码不在产物里；设置页可逐项启停 | 1 周 |

粗估：**P0–P2 约 3 周**得到"插件化骨架 + 一个真适配器"，这是最关键的验证；**到 P4 约 6–8 周**才谈得上"有 dsh 的功能"。

## 8. 风险

| 风险 | 对策 |
|---|---|
| 压缩产物里没法优雅注入 cordis | 只在 `out/main/bootstrap.cjs`（可读源码）层做；插件通过"服务"调用内核，不让内核 require 插件 |
| ESM/CJS 混用 | 插件全部 ESM（`.mjs`），内核侧用动态 `import()` 加载 |
| 双栈并存期状态不同步（旧 extension 与新插件都改会话） | 每个能力只有一个归属：迁移完成即刻删除旧实现，禁止两边同时活着 |
| Cordis 学习成本 | 先只用到 `inject` + `effect` + `apply` 三个概念，不用 loader/HMR |
| 插件是 host 代码、不受沙箱限制 | 只加载本仓 `plugins/` 下的代码；第三方源一律不装 |

## 9. 要你拍的三件事

1. **宿主用 `@deepseek-ai/cordis`** 认不认（不自研，理由是将来吸 dsh 能力零阻抗）。
2. **精简清单**：第 6 节"删"和"合并"两档按我的建议执行吗？"待你判断"那档里，`butler` / `team` / `wecom·telegram·feishu` / `meeting` 哪些还留着。
3. **P1 先迁哪两个**：我建议 `background-tool-history` + `running-input`（边界清楚、失败影响小）。


## 10. 执行进度（滚动更新）

| 阶段 | 状态 | 证据 |
|---|---|---|
| P0 宿主骨架 | **完成**（`d9bece4`） | 真机日志 `[plugins] hello plugin mounted`；宿主测试 4 条 |
| P1 首批迁移 | **完成** | `request-diagnostics` + `running-input` 已成为插件，bootstrap 的旧接线已摘除；真机用渲染端 API 验证：`development.inputFlow.get('session-probe')` 返回真实状态对象，`getRequestSummary` 有响应；日志显示 `mounted (1 channel)` / `mounted (5 channels)` |
| P2 适配器插件化 | **服务边界已打通，适配器外提待做** | 注入式拿到句柄：`scripts/patch-session-service.mjs` 在压缩产物的 IPC 装配中枢 `function obe(a02,a03)` 上挂 `globalThis.__shineaiSessionManager`（锚点唯一、数量断言、幂等）。宿主新增 `sessions` 服务（`list/get/conversation/raw/whenAvailable`）。真机日志：`sessions-bridge: manager ready` |
| P3 吸收 dsh 审批/门禁 | 未开始 | 需先完成 P2 的服务边界 |
| P4 Skills/MCP/计划待办 | 未开始 | 同上 |
| P5 精简收口 | 部分 | 已具备按 id 禁用插件的能力（`SHINEAI_PLUGINS_DISABLED`）；删除类动作待逐个确认 |

### P1 与计划的一处偏差（记录在案）

计划里 P1 定的是 `background-tool-history` + `running-input`。实际检查发现 `background-tool-history` 并不是 bootstrap 级扩展，而是 `background-completion-policy` 的内部模块（`install(native, sdk)` 由后者调用），没有独立接线可摘。因此改用同在 bootstrap 注册、且边界自洽的 `request-diagnostics` 顶上——它同样是"单通道、无内部依赖"的干净样本。

### P2 过程中的两个真发现

1. **静态拿不到句柄**：`sessionManagerV2` 在产物里只有解构与读取，没有可定位的赋值点；真正的赋值是 `({...sessionManagerV2:MYt,...}=await ...)` 这种对象解构。所以注入点不能选"赋值处"，只能选"装配中枢"`function obe(a02,a03)`——它的首参就是带 `sessionManagerV2` 的上下文。
2. **有时序空窗**：宿主的插件在 `app.whenReady()` 就加载，而产物的异步初始化更晚，第一版验证插件因此在空窗期读到"未就绪"。修法是 `sessions.whenAvailable()`（轮询到就绪，默认 15s），插件必须等它——这条已写进插件注释，避免下一个人再踩。

### 下一步（P2 的前置）

P2 不是"把文件挪过去"，而是先补一层服务边界：

1. 在宿主里加 `sessions` 服务：`create(config)`、`send(id, text)`、`events(id)`、`abort(id)`，内部转调现有 sessionManager；
2. 适配器插件只依赖 `sessions` 服务，不认识 sessionManager；
3. 只有第 2 步跑通（能用一个插件版适配器开出一个真会话并收到事件流），才算 P2 完成。

## 11. 三处单点借鉴的结论（2026-11-15）

### 11.1 工具门禁规则表 —— 已落地（代码）

`src/main/extensions/tool-gate-policy.cjs` 里原有词汇表、deny>ask>grant 聚合、`ask` 通道与超时兜底。这次补的是**规则表本体**：

| 档位 | 规则 | 例子 |
|---|---|---|
| deny | 系统级不可逆，不给"允许一次"的机会 | 格式化磁盘/分区、删系统注册表项、关机重启 |
| ask | 写操作一律问 | `Write`/`Edit`/`MultiEdit`/`create_file`… |
| ask | 有限破坏性 | `git push`、`git reset --hard`、`git clean -f`、递归删除、`DROP TABLE`、`npm publish` |
| allow | 只读 | `Read`/`Grep`/`Glob`/`WebFetch`；shell 首个词属只读（`ls`/`cat`/`rg`/`git status`…） |
| ask | 兜底 | 未登记的工具、看起来会改工作区的命令 |

接线：`execution-policy.cjs` 的 `permissionHook` 里把规则结论与 SDK 判定一起 `aggregate`，**`full_auto` 模式跳过规则表**（该模式语义就是"别问我"）。单测 8 条，覆盖串联命令只按第一段判定的坑。

顺手修掉一个真 bug：`aggregate()` 原先只认 `{behavior}` 与字符串，不认本模块规则返回的 `{decision}`，导致规则结论被静默降级成 deny。现在两者都接受。

### 11.2 子代理隔离三档 —— 设计结论（暂不写码）

dsh 的做法是三个后端并存：`subagent-fork-in-process` / `subagent-spawn-in-process` / `subagent-acp`（另有 `subagent-claude-code`、`subagent-codex` 走平台锁定运行时）。

我们的现状：`spawn_agent` 只有"开子会话"一档，没有隔离级别概念。建议的选档规则（**等有第二个消费方时再实现，现在写码是投机**）：

| 档 | 何时用 | 隔离度 | 代价 |
|---|---|---|---|
| `in-process` | 只读分析、共享父上下文 | 无 | 最便宜，但子任务能影响父状态 |
| `spawn` | 会写文件、长任务 | 独立工作目录 + 独立会话 | 中 |
| `external-cli` | 要"真实 Claude/Codex 行为" | 平台锁定运行时 | 重，且结果只回最终答案 |

### 11.3 会话投影 / 压缩策略 —— 对照结论（参数抄，代码不抄）

dsh 的 `compaction-basic` 默认值可以照抄，因为它是可测量参数而不是实现：

| 参数 | dsh 默认 | 含义 |
|---|---|---|
| `thresholdRatio` | `0.8` | 触发压缩的窗口占比：`floor(min(W×0.8, W−O−headroom))` |
| `retainRatio` | `0.16` | 逐字保留的近期历史占 `W−O` 的比例 |
| `headroomTokens` | `65536` | 给输出与安全留的余量 |
| `thresholdChars`（工具结果剪枝） | `8192` | 单条工具结果超过此码点数就按固定预算剪枝，**不发起模型调用** |

后两条对我们的直接启示：① 我们的上下文压缩没有"余量"概念，小窗口模型会顶爆；② 工具结果应该先做**确定性剪枝**（无模型调用、成本为零）再做摘要，而不是一上来就摘要。

## 12. 精简的实际边界（2026-11-15，实测后修正）

原计划"把 appearance / startup-* / mcp-* 继续插件化、删 pet、关 resident"在执行时撞到三类硬边界，逐一记录：

| 候选 | 结论 | 原因（实证） |
|---|---|---|
| `pet-persona` | **IPC 已下线**（bootstrap 注册行删除） | bundle 里的 `butler:persona` 处理器直接 `require('./extensions/pet-persona.cjs').readPersona/savePersona`，**文件不能删**，否则 Butler 人格坏掉。所以"删桌宠"= 只摘 UI/IPC 入口 |
| `startup-screen` | **不能插件化**（回滚到 bootstrap） | 它调用 `protocol.registerSchemesAsPrivileged([{scheme:'shineai-startup'}])`，**必须在 app ready 之前**执行；宿主在 `app.whenReady()` 之后才加载插件，时机不成立 |
| `startup-window` | 不能动 | bundle 直接调用 `createStartupWindow()` 与 `revealWorkbench()` |
| `mcp-probe` / `mcp-save` | 不能动 | bundle 的 `mcp:*` 处理器直接 `require` 它们的函数 |
| `appearance` | 不能动 | `startup-screen` 反过来依赖 `appearance.cjs` 的 `rangeFor`；bundle 也直接用 |
| `resident`（默认关闭） | **未能实现** | 它不经 bootstrap 注册、由 bundle 内部接线，`plugins.json` 的禁用名单对它无效。要关它必须先把它从 bundle 里拆出来（等于改写产物），成本高于收益 |

由此修正"64 → 16 个插件"的估算：**真正可插件化的只是 bootstrap 级、且 bundle 不引用的那几个**。其余所谓"插件化"如果不改产物，只能做到"服务化+白名单"（已在 sessions / team 上落地）。

## 13. 会话数据库的真实位置（重要发现）

之前"通道返回空"的谜底解开了：**库不在 `<userData>/claudeops.db`，而在 `<userData>/dev/claudeops.db`**。

| 事实 | 证据 |
|---|---|
| 路径形状 | `<userData>/dev/claudeops.db`（连同 `-wal` / `-shm`） |
| 之前为什么一直读到空 | 所有验证 profile 我都只把库拷到 `<userData>/` 根下，应用实际打开的是 `dev/` 子目录里的空库 |
| 修正后的实测 | 把库放到 `.data/verify/dev/` 后，`session:get-history` 立刻返回真实会话：`session-1793501158845`「你好」，`providerId=codex`，`workingDirectory=c:/Users/Asus/Downloads/Sub2API_…` |
| 单会话通道 | 单个 `session:conversation-history(id)` 同样可读（同一库、同一映射） |

**连带结论**：默认 `.data` profile 下会话列表本来就是好的——问题从来不在读取链路，而在我的验证环境搭错了路径。这一条解释了过去几轮"通道通了但数据空"的全部现象。

### 13.1 界面接真实数据的实测结果

用 `localStorage.chatV2='on'` 打开覆盖层，在带真实库的 profile 里：

- 顶栏标记变成 **「实机数据」**（不再是"离线夹具"）
- 侧栏显示真实项目分组（`Sub2API_支付宝收款码接入包_脱敏复核修正版_20261016`）与真实会话「你好 · 11/1」
- 会话流渲染真实消息体
- 截图：`artifacts/chat-v2/22-live-real-data.png`

覆盖层**仍保持默认关闭**（`?chatV2=1` 或 `localStorage.chatV2='on'` 才开），符合之前的收缩决策。

### 13.2 库路径已由应用自己确认（不再是反推）

新增 `db-path` 插件，把应用真实打开的库文件打进启动日志：

```
[plugins] db-path: userData=D:\AI\ShineAI\.data\verify12 files=["D:\\AI\\ShineAI\\.data\\verify12\\dev\\claudeops.db"]
```

这是 `PRAGMA database_list` 的输出，不是我的推断。以后换版本、换平台，先看这一行即可。

### 13.3 界面接真实数据的第二次核对（截图 `23-real-session-detail.png`）

| 检查项 | 结果 |
|---|---|
| 数据来源标记 | 「实机数据」 |
| 侧栏项目数 | 1（真实工作目录） |
| 会话项 | 「你好 · 11/1」 |
| 会话流 | 真实消息体「你好！有什么需要我帮你处理的？」 |

## 14. sessions 服务的写能力（运行时枚举得出）

用一次性探针枚举 `sessionManager` 原型：**364 个方法**，按用途挑出白名单后接进服务（探针已删）。

| 服务方法 | 转发到的真实方法 | 用途 |
|---|---|---|
| `create(config)` | `createSession` | 与 `session:create` 通道同构 |
| `createStandalone(config)` | `create_standalone_session` | 独立会话 |
| `resumeLast()` | `resume_last_session` | 恢复上次会话 |
| `send(id, text, opts)` | `sendMessage` | 发消息（适配器插件的主入口） |
| `sendInput(id, payload)` | `sendInput` | 结构化输入 |
| `abort(id)` / `terminate(id)` | `abortSession` / `terminateSession` | 中断 / 终止 |
| `rename(id, name)` | `updateSessionName` | 重命名 |
| `setPermissionMode(id, mode)` | `updateSessionPermissionMode` | 权限模式 |
| `writable`（getter） | 检查 `createSession` + `sendMessage` 是否存在 | 能力自检 |

真机验证：`sessions-bridge: manager ready, 0 live session(s), writable=true`。

**这是 P2"适配器外提"的最后一块前置**：适配器插件现在可以 `ctx.sessions.create()` 建会话、`ctx.sessions.send()` 推消息，不需要认识 sessionManager 的任何内部结构。

## 15. P2 收口：插件真的能开出一个会话（受闸门控制）

`src/main/plugins/adapter-claude-code.mjs` 是外提的第一步验证，三条安全约束：

1. **默认待命**：没有 `SHINEAI_ADAPTER_SMOKE=1` 就什么都不做；
2. **只在临时目录**（`os.tmpdir()` 下 mkdtemp）建会话，不碰用户工作区；
3. **finally 一定 terminate**，不留残余。

真机结果：

```
[plugins] adapter-claude-code: created session aa7f8b0d-4e96-4b50-b284-118b2cd03e65
[plugins] adapter-claude-code: terminated aa7f8b0d-4e96-4b50-b284-118b2cd03e65 (no residue)
[plugins] sessions-bridge: manager ready, 1 live session(s), writable=true
```

事后查库：`select id,name from sessions where name like '%adapter smoke%'` → 空，确认无残余。

### 15.1 途中抓到的一个真 bug

`createSession()` **不返回实例 id**（实测 `undefined`），第一版因此拿不到 id、也没能 terminate，会话变成了"孤儿"。修法是**前后比对**：建会话前记录已知 id 集合，建完后取差集定位新会话——既不依赖返回值形状，也不会误杀别人的会话。

这条值得记住：**服务化之后，方法返回值形状不稳定是最容易埋雷的地方**，凡是"创建即需要句柄"的调用都要走"前后比对"。

## 16. 门禁调优：用真实调用回放定规则（2026-11-16）

### 16.1 方法：不猜习惯，回放历史

从本机 `~/.claude/projects` + `~/.codex/sessions` 抽出 **292 个会话文件、23260 条真实工具调用**（含 cwd），
把每条调用喂给 `ruleDecision()` 求裁决，统计"会弹几次确认"。这是"按真实习惯调"的唯一客观依据。

### 16.2 第一次回放：64.3% 的调用都要弹窗

| 裁决 | 条数 | 占比 |
|---|---|---|
| allow | 8299 | 35.7% |
| ask | 14961 | **64.3%** |
| deny | 0 | 0% |

对着数据看，噪声来源四类，且**前两类是真 bug 不是取向问题**：

| 噪声源 | 条数 | 根因 |
|---|---|---|
| `Bash` 询问 | 8503 | ①命令切分不认引号：`grep -E 'a\|b'` 被切成两段 → 后半段成了"未登记命令"；②`cd x && ...` 里 `cd` 不识别为噪声前缀；③`node`/`python`/`npm` 被当成"只读命令"（**逆向的严重 bug**：`node any.mjs` 直接放行） |
| MCP 只读工具 | ~2300 | `search_skills`/`list_mcp_servers`/`memory_recall` 等一律走兜底 ask |
| `Edit`/`Write` | 3495 | 一律 ask，而其中 2/3 落在会话工作区内 |
| 编排类工具 | ~380 | `TaskOutput`/`TaskStop`/`Monitor` 被当未登记 |

### 16.3 改了什么

| 改动 | 性质 |
|---|---|
| 命令切分改为**引号感知的状态机**，且逐段裁决 | 修 bug（同时补掉 `ls && rm -rf x` 只能看首段的风险） |
| `cd`/`export`/`VAR=`/`sleep`/`true` 视为噪声段跳过 | 降噪 |
| 解释器与包管理器移出只读表；`npm test`/`npm run build`/`npm ls` 等安全子命令放行 | **安全修正** |
| 新增只读命令：`sed`（无 `-i` 时）、`cut`/`tr`/`nl`/`date`/`df`/`du`/`jq`/`awk`（无 `system()`）… | 降噪 |
| 重定向判定**忽略 `/dev/null`、`NUL`**，且引号内的 `>`（如 `'<!--BODY-->'`）不算重定向 | 降噪 |
| `find -delete/-exec`、`awk system()`、`git branch -D`/`git remote add` 等"看着只读实则改"的形态 → ask | 安全修正 |
| 编排类工具与 MCP 只读工具（含 `call_mcp_tool` 转发的子工具名）→ allow | 降噪 |
| **取向默认改为"工作区内写入放行、工作区外照旧 ask"**；`SHINEAI_GATE_STRICT=1` 退回一律问 | 取向 |
| 取向真正接进 `permissionHook`（此前 `evaluateToolRuleWithOrientation` 写完没人调用，等于死代码） | 修 bug |

### 16.4 第二次回放：询问率 64.3% → 35.8%

| 口径 | allow | ask |
|---|---|---|
| 规则表（无取向） | 54.6% | 45.4% |
| 生效口径（规则 + 工作区取向） | **64.2%** | **35.8%** |

剩余 35.8% 经抽样确认**基本都是该问的**：`node x.mjs`/`npx`/`python`（能执行任意代码）、`rm`/`cp`/`mkdir`/`git clone`（写盘）、`curl`（可 POST）、工作区外的 `Edit`/`Write`、`PowerShell`、通用 MCP 转发（`call_mcp_tool` 指向未知子工具）。

单测：`test/tool-gate-rules.test.mjs` + `test/tool-gate-loose.test.mjs` 共 **19 条全绿**；新增用例逐条钉死"引号内分隔符"、"后段危险不能被首段掩护"、"解释器不得放行"三类。

## 17. 团队任务板接界面（A 项，2026-11-16）

### 17.1 数据面：先确认频道，再写界面

从 main bundle 的频道表查出三条只读通道，参数形状照表，不猜：

| 用途 | 频道 | 参数 |
|---|---|---|
| 实例列表 | `team:list-instances` | 无 |
| 任务列表 | `team:get-tasks` | `instanceId` |
| 成员空闲态 | `team:get-idle-states` | `instanceId` |

### 17.2 撞到并解决的一个真边界（值得记）

第一版按会话的做法走 `window.electron.ipcRenderer.invoke('team:list-instances')`，真机直接报：

```
Error: IPC channel not allowed: team:list-instances
```

原因：preload 里有两套通道。`window.electron.ipcRenderer` 是 **safeIpcRenderer**，带 invoke 白名单（`team:*` 大多不在名单里）；
而 `window.shineAI.team.*` 直接拿未过滤的 `ipcRenderer`，所以旧界面能用、新界面被拦。
**修法不是加白名单（那是放大攻击面），而是用已经暴露的那套 API**：`resolveTeamApi()` 优先取 `window.shineAI.team`，取不到才退回通用通道。

### 17.3 做了什么

| 文件 | 内容 |
|---|---|
| `src/next/chat/bindings/client.mjs` | 新增 `resolveTeamApi / hasTeamApi / loadTeamInstances / loadTeamTasks / loadTeamIdleStates`，与会话读取同一套规矩：失败返回空、不 throw、只读 |
| `src/next/chat/react/TeamBoard.tsx` | 五列看板（待办/进行中/等待/待评审/已完成），任务卡含负责人、优先级、依赖数、完成摘要；实例下拉切换 |
| `src/next/chat/react/teamBoard.module.css` | 颜色全部走主题变量，跟随外观设置 |
| `src/next/chat/react/mount.tsx` | 顶栏加「会话 / 团队」切换；进入团队视图才读数据，两条数据面互不影响（会话挂了不影响看板） |
| `src/next/chat/preview/fixtures/team-board.mjs` | 夹具（字段照真实表结构），无 preload 时用 |

写操作（认领/完成/强制裁决）**刻意没接**：它们要过审批，不在这一版偷偷加。

### 17.4 真机验证（临时 profile `.data/verify-team`）

| 检查项 | 结果 |
|---|---|
| 覆盖层挂载 | ✅ `overlay mounted` |
| 真实频道 | ✅ `team:list-instances` 返回 `array`；`team:get-tasks` 返回 `array`（5 条） |
| 顶栏徽标 | ✅ **实机数据**（不再是"离线夹具"） |
| 五列分布 | ✅ todo 1 / in_progress 1 / waiting 1 / review 1 / done 1（与库里 5 条任务一致） |
| 空库场景 | ✅ 无实例时自动退回夹具并如实标「离线夹具」，不假装 |
| 截图 | `artifacts/chat-v2/24-team-board.png` |

数据是往验证 profile 的库里插的 5 条示意任务（`verify-inst-1`），**不碰默认 `.data`**。

### 17.5 怎么自己看

```bash
npm run build:chatv2                                   # 构建新界面
CHATV2_MOUNT=1 node scripts/patch-chat-v2-mount.mjs    # 临时允许注入
npm run build                                          # 把注入带进 out/renderer
# 启动应用后：localStorage.chatV2='on' 或地址加 ?chatV2=1，再点顶栏「团队」
# 收回：node scripts/patch-chat-v2-mount.mjs && npm run build
```
