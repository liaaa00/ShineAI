# ShineAI 与 DeepSeek Harness（dsh）架构对照评审

**分析日期**：2026-11-13  
**对照基线**：ShineAI 提交 `77eae45`（"Ship latest sidebar, input recovery, images and upstream local features"）；dsh 提交 `39163dd`（`Merge pull request #8422 … worktree-sync-release-dsh-0.2.2-rc.3-to-master`，浅克隆于 `/tmp/dsh-analysis`，只读分析）

## 验证范围声明（先读）

1. 本文是对**源码结构与文档事实**的对照评审，不是功能验收报告，也不是安全审计。
2. **ShineAI 侧数字一律取 `77eae45` 提交**（与 dsh 侧同基线对照），不采用本地工作副本（dirty）的数值；两类基线的差异见 §0.5。ShineAI 侧结论全部来自可读文件（`src/main/bootstrap.cjs`、`src/main/extensions/*.cjs`、`src/main/security/*.cjs`、`scripts/*.mjs`、`test/*`、`docs/*`）。**`src/main/index.js`（`77eae45` 为 17,032,957 B）、`src/main/chunks/*.js`（`77eae45` 为 40 个文件）、`src/renderer/`（`77eae45` 为 60,057,907 B）是混淆/打包产物（`out/` 是构建生成物，`77eae45` 中不存在），本文未解读其内部实现，凡涉及其内部一律标「未确认」。**
3. dsh 侧结论来自其仓库文档（`docs/*.zh.md`、`packages/*/README.zh.md`）与源码结构（`packages/`、`scripts/`），**未运行 dsh 的任何测试套件**（未执行 `pnpm test`），因此不评价其运行时行为，只评价其设计承诺与校验入口存在性。
4. **dsh 当前处于开发者预览阶段**（`README.zh.md:11-13` 原文："DeepSeek Harness 处于 _开发者预览_ 阶段，正在快速迭代。**未来将出现破坏兼容性的变更。**"）。本文引用其 API/事件名仅作为**设计模式证据**，不视为稳定契约。
5. 与既有文档的分工：`docs/PROJECT_OPTIMIZATION_2026-10-18.md` 给出的是**产品级优化建议**（请求配置一致性、备份恢复、长会话性能、诊断、打包、能力矩阵、文件检查点），`docs/DSH_STARTUP_SCREEN_REVIEW_2026-10-18.md` 给出的是**单个 dsh 社区插件的接入评估**，并已确认 dsh 插件依赖 `webServer`/`connection`/`ctx.get(...)` 与 `window.__ModuleLoader__`（该文档 :28-31）——即 **ShineAI 没有这套插件宿主**。本文不复述上述结论，只补架构层面的对照与可落地差距。

### 0.5 与既有文档的事实偏差（合稿时不沿用旧数字）

| 旧文档表述 | 现状实测 | 证据 |
|---|---|---|
| "没有配置 `.github` CI 流程"（`PROJECT_OPTIMIZATION_2026-10-18.md:16`） | 已有 **4 个 workflow**：`finish-intel-macos.yml`、`package-desktop.yml`、`package-macos.yml`、`provision-build-inputs.yml` | `ls .github/workflows/` |
| "69 项单元测试"（`PROJECT_OPTIMIZATION_2026-10-18.md:11`）、"90 / 96 项"（`DSH_STARTUP_SCREEN_REVIEW_2026-10-18.md:138`、`:170`） | `77eae45` 的 `test/*.test.{cjs,mjs}` 为 **40 个测试文件**（旧数字是断言数口径，不可与文件数直接比较；本地工作副本为 60） | `git ls-tree --name-only 77eae45 test/ \| wc -l` |
| "主进程恢复包约 16.26 MiB"（`PROJECT_OPTIMIZATION_2026-10-18.md:14`） | `src/main/index.js` **17,032,957 B**（十进制 17 MB，与 16.26 MiB 同量级） | `git show 77eae45:src/main/index.js \| wc -c` |
| "完整安装包约 858 MiB" | 本轮**未复核**，不作为结论 | — |

本文凡涉及上述指标，只用本轮实测值，并注明口径（文件数 vs 断言数、B vs MiB）。

---

## 1. 身份与规模基线

### 1.1 ShineAI（本项目）

| 维度 | 事实 | 证据 |
|---|---|---|
| 身份 | `shineai-dev` **1.0.6**，Electron 三段式桌面 AI 工作台，由官方 1.0.6 发布客户端重建 | `package.json` |
| 依赖声明 | **`package.json` 无 `dependencies`/`devDependencies` 字段**；运行时依赖靠 `dependencies.lock.json` + `scripts/restore-dependencies.py` 还原，并由校验脚本对 `node_modules` 断言 | `package.json`；`scripts/verify.mjs`（`required` 数组断言 6 个必需包存在） |
| 恢复包体量 | `src/main/index.js` **17,032,957 B**（单文件、物理行极少）；`src/main/chunks/` **40 个 `.js` / 21,484 KB** | `wc -c < src/main/index.js`；`ls -1 src/main/chunks/*.js \| wc -l`；`du -sk src/main/chunks` |
| 界面产物 | `src/renderer/` **60,057,907 B**，`assets/` 下 **1561 个文件**；`out/` 在 `77eae45` 中**不存在**（git 忽略的生成物，需 `npm run build` 才有） | `du -sb src/renderer`；`ls -1 src/renderer/assets \| wc -l` |
| 可读扩展层 | `src/main/extensions/` **50 个 `.cjs`** | `ls -1 src/main/extensions/*.cjs \| wc -l` |
| IPC 面 | `src/main/index.js` 内 **524 处 `r["ipcMain"]["handle"]("<channel>")` 注册 / 524 个唯一通道名**（**仅双引号写法**；混引号写法 `r['ipcMain']["handle"](…)` 未计入）；分类（同双引号口径）：`team:` 40、`mission:` 12、`orchestrator:` 6 | `rg -o '\["ipcMain"\]\["handle"\]\("[^"]+"' src/main/index.js \| wc -l` |
| preload 契约 | `src/preload/index.js` **241,472 B**；另有 `preload/startup.cjs` 与手写类型 `preload/development.d.ts`（顶层键数量未按本基线复核） | `wc -c < src/preload/index.js` |
| 资源目录 | `resources/` **9 MB**（`builtin-skills`、`builtin-mcps`、`runtime`、`tools`、`web-client`…；大体积运行时不在仓库内） | `du -sm resources` |
| 脚本层 | `scripts/` **全条目 114 个**（其中 **103 个 `.mjs`**），内含 **24 个 `patch-*.mjs`**、**42 个 `*-smoke.mjs`** | `ls -1 scripts \| wc -l`；`ls -1 scripts/*.mjs \| wc -l`；`ls -1 scripts/patch-*.mjs \| wc -l`；`ls -1 scripts/*-smoke.mjs \| wc -l` |
| 测试 | `test/` **40 个 `*.test.{cjs,mjs}`**，`node --test` 直跑 | `ls -1 test/*.test.* \| wc -l`；`scripts/run-unit-tests.mjs:7-11` |
| 内置资源 | `.runtime/electron` 在 `77eae45` 中**不存在**（仅有 `package.json` + `package-lock.json`）；Electron 运行时需另行还原（本地工作副本为 44.5.1） | `ls .runtime/electron/` |
| 校验链 | `npm run check` = `npm test && npm run build && npm run verify && npm run smoke && smoke:cloud && smoke:codex && smoke:local && smoke:editor` | `package.json` scripts |

### 1.2 dsh

| 维度 | 事实 | 证据 |
|---|---|---|
| 身份 | `@deepseek-ai/dsh-root` **0.2.2-rc.3**，Cordis 驱动的"一切皆插件"agent harness | dsh `package.json`；`README.zh.md:5-9` |
| 仓库形态 | pnpm workspace；`packages/` **53 个分组、382 个叶子包**（`packages/*/*/package.json`）；另有 6 个 `apps/` | `pnpm-workspace.yaml`；dsh 仓 `/tmp/dsh-analysis/AGENTS.md:18-77`；文件系统 |
| 代码体量 | 运行时源码 **2704 个 `.ts`**（`packages/*/*/src/**/*.ts`）；包级单测 **1978 个 `.spec.ts`**（`packages/*/*/tests/**/*.spec.ts`） | 文件系统 |
| 架构校验 | `scripts/` 下 84 个 `verify-*.ts` = **50 条门禁本体 + 34 个门禁自测**（门禁也被测）；全仓 351 个 `.ts` 脚本 | 文件系统 |
| 测试矩阵 | **8 个 vitest 配置文件**（unit / e2e / snapshot / expected / web / web.perf / web-stress / bench）+ 1 个共享模块 `vitest.shared.ts` | `vitest*.config.ts` |
| 文档 | `docs/` 23 个中文主篇目、全仓 2447 个 `.md`（`rg --files -g '*.md'`）；`packages/` 下共 **441 个 `README.zh.md`**（分组级 53 + 叶子包级 382，其余 6 个为其他层级文档），与**叶子包 382** 是两个不同计数 | `rg --files -g 'README.zh.md' packages \| wc -l`；`ls -1 packages/*/*/README.zh.md \| wc -l` |
| 载体 | `apps/`：cli、desktop、desktop-host、desktop-publisher、plugin-market-generator、web | `apps/` |

### 1.3 对照点

两者都是 Electron 桌面 AI 工作台，但**规模与可读性方向相反**：ShineAI 是"17 MB 混淆内核单文件 + 40 个 chunks + 50 个可读扩展模块 + 24 个构建期补丁脚本"；dsh 是"53 分组 382 个可读包 + 8 套测试配置 + 50 条门禁（另有 34 个门禁自测，同前缀文件合计 84）"。差异不在功能多少，而在**谁有权定义扩展点**。

---

## 2. 架构范式：Electron 三段式 + 恢复包 vs Cordis 全插件

### 2.1 ShineAI：三段式 + 保护性启动壳

- 启动顺序是"先建边界，再加载内核"：`bootstrap.cjs` 先注册协议、固定 `userData`、装 IPC 策略与云服务策略，最后才 `require('./index.js')`——`src/main/bootstrap.cjs:11-13`（收集 scheme）、`:20-29`（隔离数据目录）、`:42-46`（策略安装）、`:63-68`（单实例锁后加载内核）。
- 边界是**对既有入口的包装**，不是容器：`installIpcPolicy` 直接替换 `ipcMain.handle` / `ipcMain.on`，在每次调用前校验发送方是否为 `out/renderer` 下的可信 `file:` 页面（`src/main/security/ipc-policy.cjs:15-27`，`isTrustedUrl` 见 `:4-11`）。
- Webview 一律降权：`nodeIntegration: false` + `contextIsolation: true` + `sandbox: true`（`src/main/bootstrap.cjs:57-62`）。
- 开发隔离靠"改写上游行为"而非配置：官方 OAuth 端口、深链 scheme、AppUserModelId、登录开机项都被开发版覆盖（`bootstrap.cjs:32-41`；端口/scheme 的等价改动见 `scripts/apply-dev-transforms.mjs:22-30`）。

### 2.2 dsh：无特权内核

- 原文定性："**不存在需要打补丁的特权内核**：扩展 dsh 的方式是把插件挂载到其他插件旁边，而各项注册都是副作用，会在其插件卸载时撤销。"（`docs/architecture.zh.md:9-11`）
- 产品每一部分都是插件：模型适配器、工具注册表、会话日志，**连 agent loop 本身**（`docs/architecture.zh.md:9`）。
- 运行中的 dsh 是一棵插件树，由 profile 的有序组合包 + `cordis.patch.yml` + home patch + `--patch` overlay 逐层叠加，一条 patch 按 id 定位条目并替换整个 config（`docs/architecture.zh.md:13-39`）。
- 桌面端只是载体之一：`apps/desktop` "在原生应用中运行 Harness 工作区"（`apps/desktop/README.zh.md:11`），Electron 以 Electron Node 模式起私有 Desktop Host，Host 调用共享 CLI profile runner 与完整 Web 应用（`docs/architecture.zh.md:49-53`）。

### 2.3 对照点

| 面 | ShineAI | dsh |
|---|---|---|
| 扩展点归属 | 恢复包作者；ShineAI 只能包装/改写 | 每个能力自己声明（ctx 服务名） |
| 边界实现 | 包装 `ipcMain`、包装 SDK 回调（见 §4） | 容器持有服务，插件 `inject` 依赖 |
| 升级语义 | 上游布局变化即断（见 §3.1） | 换一个提供方即可替换整块能力（`docs/architecture.zh.md:140-147`） |

**范式差距不是"要不要重写 Electron"**，而是 ShineAI 缺少一个**可命名、可替换、可撤销的扩展点登记簿**。这是本文 P0 的技术根因。

---

## 3. 扩展与插件生命周期

### 3.1 ShineAI：`src/main/extensions` 窄补丁

**两条扩展通道**（`docs/二次开发指南.md` 文件结构表与"新增一个功能"/"修改现有发布功能"两节）：

1. **可读扩展模块**：新功能写进 `src/main/extensions/*.cjs`，在 `bootstrap.cjs` 显式注册（现存 6 处直接注册：`bootstrap.cjs:47-52`；其余经 `runtime-info`/`service-access` 等在 `:45-46` 注册）。
2. **构建期补丁**：要改恢复包既有行为，只能在构建时改写 `src/main/index.js`——`77eae45` 有 **24 个 `scripts/patch-*.mjs`**，由 `scripts/apply-dev-transforms.mjs` 统一应用：该文件 `:4-9` 只有 **5 个静态 import**，其余补丁在 **`:124-145`** 区间逐个 `await import('./patch-*.mjs')` 应用（该区间共 19 处）。

按可读层归类，62 个模块实际只有三种接入形态（合稿据此判断"能不能统一生命周期"）：

| 形态 | 含义 | 代表与证据 |
|---|---|---|
| **A. 组合根注册** | `bootstrap.cjs` 直接调用 `register*(…)`，注入 `{app, ipcMain, config, …}` | `src/main/bootstrap.cjs:47-52`；实现例 `extensions/appearance.cjs:50`、`extensions/startup-window.cjs:62` |
| **B. 补丁锚点内联调用** | `scripts/patch-*.mjs` 在混淆内核的指定锚点插入 `require("./extensions/x.cjs").fn(...)`，由 `apply-dev-transforms.mjs` 落盘 | `scripts/patch-execution-experience.mjs:50`（在 `execute` 首行插 `turn-snapshot.cjs).beforeTool(...)`）；`scripts/patch-usability.mjs:12`（`installBuiltinSkills`）；`scripts/patch-reliability.mjs:19-22`（市场安装 / MCP 探活整段替换） |
| **C. 猴补丁安装** | 扩展对外提供 `install*(service)`，运行期替换既有方法 | `extensions/turn-snapshot.cjs:18-49`（替换 `service.recordSnapshot`、注入 `service.prepareTurn`）；`extensions/snapshot-budget.cjs:12-48`（替换 `execFileImpl`/`captureSnapshot`/`resolveSnapshotCommit`）；`security/official-cloud-policy.cjs:28-38` |

三种形态的共同点：**都没有 `dispose`/`unregister`**，因此"注册"在 ShineAI 是单向的；形态 B 还额外把生命周期绑死在构建期。

补丁机制的**安全阀与代价**：

- `once(source, from, to, label)` 要求锚点字符串在全文**唯一出现**，否则抛 `Upstream layout changed: <label>`（`apply-dev-transforms.mjs:15-21`，`:19` 即抛错点）。
- 这是"宁可构建失败也不静默改错"的正确选择，但也意味着**每次上游版本变化都可能同时打断数十个 patch**。
- 补丁是幂等的（`source.includes(to)` 即跳过，`:16`），但没有**撤销**：进程内不留 disposer，无法热卸载。

**进程内注册的真实幂等手法**是局部的、手写的：`installTurnSnapshots` 用 `WeakSet` 记住已处理的服务（`src/main/extensions/turn-snapshot.cjs:4`，`:18-21`）；`installSnapshotBudget` 同法（`src/main/extensions/snapshot-budget.cjs:7` 建 `new WeakSet()`，`:13-14` 是 `has()` + `add()` 守卫；`:12` 是函数签名）；`protectRollback` 用 `wrapped` 弱集合（`src/main/extensions/rollback-guard.cjs:2`，`:8-9`）。**每个模块各自重复实现**，没有统一登记簿。

### 3.2 dsh：ctx 服务 + 可逆副作用

- 插件是实现 Service 的对象，形状为 `{ inject?, apply(ctx) }` 或 `Service` 子类（`docs/cordis-primer.zh.md:9`）。
- 服务占稳定 `ctx.<key>`（如 `ctx.tools`、`ctx.llm`、`ctx.sessions`），消费方按 key 查找而非 import 实现（`docs/cordis-primer.zh.md:10`）。
- **注册必须是可撤销副作用**：提示词片段、工具 schema、适配器、提供方、监听器通过 `ctx.effect()` 或 `ctx.on()` 安装，reload/teardown 时按预期撤销（`docs/cordis-primer.zh.md:13`）；"每个注册都应有对应的 disposer"（`:51`）。
- 生命周期由 `inject` 表达而非人工排序（`:11`）；`plugin-manager` 支持运行时启停单个条目、装/删组合包，HMR 启用时配置变化立即生效（`packages/boot/plugin-manager/README.zh.md:10-14`）。
- 工具的 guard 明确返回 **effect disposer**（`docs/subsystems/tools.zh.md:739-740`）。

### 3.3 对照点

| 能力 | ShineAI 现状 | dsh 现成模式 | 差距性质 |
|---|---|---|---|
| 依赖声明 | 无（靠 `require` 顺序与手写幂等） | `inject` + 就绪等待 | 结构性 |
| 卸载 | **无**（`ipc-policy.cjs` 永久替换 `ipcMain`） | disposer / `ctx.effect()` | 结构性 |
| 热更新 | 无（改代码需重启） | HMR + plugin-manager | 可延后 |
| 幂等 | 各模块自写 `WeakSet` | 框架级 | 可收敛 |

---

## 4. Agent 内核

### 4.1 ShineAI：门禁可读、内核黑盒

**可读的部分只有门禁与快照两段**：

- 权限钩子：`permissionHook` 返回 matcher `.*` 的 `PreToolUse` hook，先 `turn-snapshot.beforeTool(...)`，再 `createPermissionHandler(...)`，把 `behavior==='allow'` 映射成 `permissionDecision:'allow'`，否则 `deny`；`AskUserQuestion` / `ExitPlanMode` 直通（`src/main/extensions/execution-policy.cjs:21-30`）。
- 权限模式只有三档：`manual` / `balanced` / `full_auto`，`full_auto` 等价 `autoAccept`（`execution-policy.cjs:2-6`）；运行时模式可由会话配置回退解析（`:7-10`）。
- 技能开关也参与门禁：`directorySkill` 在技能被禁用时不返回目录技能（`execution-policy.cjs:11-20`）。
- 写前基线：`safeTools` 白名单（只读类工具）之外的调用都要等本轮 Git 基线；注释明确"未知工具（含 shell/MCP/委派）一律视为需要门禁"，并说明"工具名里含 read 不等于安全"（`src/main/extensions/turn-snapshot.cjs:5-13`，`:60-77`）。
- 基线有真实预算：默认 `budgetMs=3000`、`retryAfterMs=60000`，且预算作用在**子进程**上（`src/main/extensions/snapshot-budget.cjs:12-36`）。
- 撤销链有事务性保护：预览与恢复之间用 Git `write-tree` 哈希比对，不一致即拒绝"以免覆盖新修改"；任务运行中禁止撤销（`src/main/extensions/rollback-guard.cjs:36-64`）。

**黑盒的部分**：turn/step 状态机本体、事件派发、工具执行流水线都在 `src/main/chunks/*.js` 与 `src/main/index.js` 内，本文**未确认**其实现；`src/main/agent/AgentMCPServer.js`（410,496 B）、`src/main/mcp/*.js`（最大 446,961 B）同样是单行混淆，只能确认入口存在。

### 4.2 dsh：显式 turn/step 状态机 + 三事件域 + 五段式工具门禁

- **turn/step 定义**："一个**步骤**是一次模型请求加上它调用的工具。一个**轮次**包含零个或多个步骤：它在领取首条输入之前打开，并在不再欠下任何工作时关闭。"（`docs/architecture.zh.md:87`）
- **主流程**（`docs/architecture.zh.md:89-127`）：`turn/start` → 认领输入 + 快照模型选择 → 组装提示词与 step 准入的工具 schema → `agent/pre-step` waterfall（可 reject / 改写成空，从而"关闭不含步骤的轮次"）→ `step/start` → `agent/request` → 绑定适配器 `prepareCall()` → 提交系统提示词与已接纳用户消息 → 记录 header/context → 冻结模型历史 → 流式 → `tool/call*` → `step/end` → `agent/turn-stopping` → `turn/end`。时序图见 `docs/agent-lifecycle.zh.md:26/37/70/73/83`。
- **三事件域**（`docs/architecture.zh.md:73-75`）：会话事件（持久事实，`session/event` 广播）、Agent 事件（`agent/*`，承载活跃 Agent）、能力事件（`fs/*`、`tools/*`、`telemetry/*` seam）；配 `emit`/`waterfall`/`parallel`/`serial`/`bail` 五种分发模式（`docs/cordis-primer.zh.md:17-27`）。
- **"模型可见即已记录"**：每个模型请求都必须能从会话日志重建，新增模型可见输入需要会话事件（`docs/architecture.zh.md:134`）。
- **工具门禁是五段固定流水线**（顺序即语义）：`tools/pre-execute`（可扩展的允许/拒绝/询问）→ **已注册单调守卫** → `tools/execute` → `tools/post-execute`（检查/替换/附加上下文）→ 定义持有的 `finalizeContent` → 仅观测的 `tools/result`（`packages/core/tools/README.zh.md:112`）。
  - `tools/pre-execute` waterfall 返回类型化 Decision，可 `deny` / `ask`，只有 `allowed-once` 才继续（`docs/subsystems/tools.zh.md:541`、`:572`）。
  - **单调守卫**经 `ctx.tools.guard(guard)` 在 pre-execute **之后**注册："返回的理由会拒绝调用，后续监听器无法把该拒绝重新变为允许"（`packages/core/tools/README.zh.md:92`、`docs/subsystems/tools.zh.md:462-473`）。
  - **参数不可被改写**："历史记录、审计、UI 和执行必须保持一致"（`docs/subsystems/tools.zh.md:572`）。
  - 代码锚点：`packages/core/tools/src/pipeline.ts:201`（pre-execute）、`:497,509`（post-execute）、`:523`（不得同时替换 value 与 content）、`:531`（不得替换失败结果的 value）。
  - **注意术语歧义**：此处的"单调守卫"属工具流水线；仓库另有 `packages/guard/` 包组，是**循环卫生**（重复调用提醒、超时策略），两者不是一回事（`packages/guard/README.zh.md:12`、`:29-30`）。
- 循环卫生是另一组**可插拔插件**（非门禁）：重复工具调用提醒、超时策略，二者在基础组合包中默认启用但可移除（`packages/guard/README.zh.md:12`、`:29-30`）。

### 4.3 对照点

| 面 | ShineAI 可读事实 | dsh 模式 | 差距 |
|---|---|---|---|
| 状态机 | 无显式声明，本体在黑盒 | `turn/*` / `step/*` 显式事件 | **P1**：无法审计"哪一步欠什么" |
| 决策词表 | 仅 `allow` / `deny`（`execution-policy.cjs:28`） | `allow` / `deny` / `ask` / `allowed-once` | **P1**：缺 `ask` 通道与一次性授权语义 |
| 拒绝单调性 | 无后置 gate；判据是单个 handler | pre-execute 之后仍有单调 guard，只能拒不能放 | **P1**：多来源策略叠加时无法保证"拒不被翻回" |
| 参数不可变 | 未声明（hook 只读 `input.tool_input`） | 显式约定"参数不可改写" | **P2**：审计一致性无契约 |
| 事后策略 | 无 `post-execute` 等价物 | `tools/post-execute` | **P2** |
| 写前基线 | 有，且带 3 s 预算与 60 s 退避 | 由 `ctx.sandbox` 与 `tools/*` 策略承担，未在本轮抽样 | ShineAI 此项**不弱**，属自有优势 |

---

## 5. 多智能体与协作

### 5.1 ShineAI：内核内置三套编排面 + 可读门面（Team / Mission / Orchestrator）

- **内核内置三套编排面**（只在混淆文件里可字符串级枚举，实现**未确认**）：`team:` **40** 个通道（`team:start` / `team:stop` / `team:create-task` / `team:complete-task` / `team:send-to-role` / `team:get-member-sessions` / `team:get-idle-states` / `team:reset-stuck-tasks` …）+ **9 个 `team:` 事件名**（`…["on"]("team:…")` 形式）；`mission:` **12** 个通道（create/start/pause/resume/abort/confirm-team/confirm-task-breakdown/get-team-recommendation/send-message …）；`orchestrator:` **6** 个通道（start/pause/resume/cancel-workflow、get-active/recent-executions 等）。另有 `role-preset:` 7、`expert:` 6。证据：`rg -o '\["ipcMain"\]\["handle"\]\("team:[^"]+"' src/main/index.js | sort -u | wc -l` 等分类统计。
  - 注意口径：上面 40/12/6 是**只统计 `["ipcMain"]["handle"]("…")` 双引号写法**的唯一通道名；混引号写法（如 `r['ipcMain']["handle"](…)`）另有一个小子集未计入，故这组数是下界而非全量。事件名（`…["on"]("team:…")`）与通道名分开计数，不混在一起。
- **可读侧只有一层**：skill 级的多模型编排提示词（`extensions/builtin-skills.cjs:30-31` 交叉审查/并行分析、`:38` 双 Agent 优化器）。**注意基线**：`resident*.cjs` 五件套在 `77eae45` 中不存在（`ls -1 src/main/extensions/resident*.cjs` 为空），仅本地工作副本有，故不作为本基线事实。
- 对内 MCP 服务器同样不可读：`src/main/agent/AgentMCPServer.js`（410,496 B）、`src/main/mcp/SSHMcpServer.js`（446,961 B）、`RelayImageMcpServer.js`（63,511 B）、`RelayVideoMcpServer.js`（74,330 B）、`WinRMMcpServer.js`（71,593 B）——**均为单行混淆，只确认 `spawn_agent`/`subagent` 字符串存在，对外暴露哪些工具未确认**。
- 可读侧**还有一层自然语言约束**（不是"协作语义只在平台层"）：`src/main/extensions/recovery-context.cjs:73` 把 "Invited expert seats already belong to this session. Do not consult_experts or spawn_agent to relaunch them…" 直接写进给模型的上下文。也就是说，**编排能力在内核（混淆、未确认），而可读侧只能看到规则文案**——协作策略没有可校验的机械约束，但"能力不在仓库里"的说法与事实不符（内核确实有 58 个 Team/Mission/Orchestrator 通道）。

### 5.2 dsh：subagent 树 + Team 共享任务板

- 职责切分干净：`subagent` 包族负责委派、发现、通信、中断与收件箱等待；`team` 包族只负责**共享任务协调**（`docs/architecture.zh.md:146`；`packages/team/README.zh.md:11`）。
- `ctx.agentTeams`：为**同一子代理树**保存每根 Session 的 Team 选择与任务板。"Team 提供**比较并交换**的任务归属更新"（`packages/team/agent-team/README.zh.md:12`）；实现上"任务是完整的版本化快照。修改必须携带 `expectedRevision`；过期更新报告 `TEAM_TASK_STALE_REVISION`"（同文件 `:134`；代码锚点 `packages/team/agent-team/src/task-board.ts:129-132`，比当前 `revision` 与 `request.expectedRevision`，不等即抛 `TEAM_TASK_STALE_REVISION`）。
- Team 模式**默认关闭**，新 Session（含普通分叉）需显式打开；关闭后整棵树后续步骤不再显示 Team 工具与提示词，但保留任务与子代理；后代继承**存活根节点**的模式（`packages/team/agent-team/README.zh.md:28`）。
- 中断是受控能力：`config.interrupt` 启用后祖先可 `interrupt_agent` 停止后代当前轮次，**内置配置默认关闭**；中断保留未认领的排队消息且不改变任务归属（`packages/team/agent-team/README.zh.md:83`）。
- 明确的能力边界（值得借用的一句话）："Team 不创建隔离工作目录、不跨进程协调，也不自动释放任务所有者"（`packages/team/agent-team/README.zh.md:38`）。

### 5.3 对照点

| 面 | ShineAI | dsh | 差距 |
|---|---|---|---|
| 协作对象 | 内核内置 Team/Mission/Orchestrator 三套 IPC 面（58 个通道 + 9 事件，仅名称可枚举） | 同一 subagent 树的共享任务板（`ctx.agentTeams`） | **P1**：能力存在但**不可审、不可单测、不可演进** |
| 规则表达 | 自然语言注入（`recovery-context.cjs:73`） | `ctx.agentTeams` 服务 + 状态机（默认关、继承存活根） | **P1**：ShineAI 无机械可校验的协作状态 |
| 中断/归属 | 未见可读实现 | `interrupt_agent` 受配置门控，归属不变 | **P2** |
| 可观测 | 依赖平台会话记录 | `agent/*` 事件 + 任务板 | **P2** |

---

## 6. Skill / MCP / 市场

### 6.1 ShineAI：扩展模块 + 信任边界校验

- 技能：`resources/builtin-skills` 11 项内置；安装入口 `src/main/extensions/builtin-skills.cjs`(97 行)、`public-skill-install.cjs`(103 行)、`market-install.cjs`(51 行)、`market-download.cjs`；排序 `skill-leaderboard.cjs`。
- 市场安装的**信任边界写得比多数项目严格**：校验 id/name 非空 → `contentUrl` 只允许 `http:`/`https:` → 下载带 15 s 超时与 `AbortSignal.timeout(45000)` → `requireSkillText` 二次校验正文 → 写库后**回读比对** `saved.promptTemplate !== body` 即抛错（`src/main/extensions/market-install.cjs:4-24`）。
- MCP：`mcp-save.cjs`(43 行)、`mcp-probe.cjs`；本地 HTTP 访问由 `src/main/security/service-access.cjs`(37 行) 保护。
- 内置 MCP 与工具资源在 `resources/builtin-mcps`、`resources/tools`。

### 6.2 dsh：注册表 + 编队 + 市场生成器

- 技能是"仅在需要时发现并加载"的指令集：`ctx.skills` 是合并任意提供方的注册表，`skill-filesystem` 从项目/自定义/用户目录发现并**监视变更**，`tool-skill` 发布会话技能目录与 `skill` 加载工具，还支持 `/name` 直接调用（`packages/skill/README.zh.md:12`、`:27-31`）。
- MCP：`mcp-client` 一个连接一台服务器；`mcp-manager` 运行**设置驱动的客户端编队**，支持运行时增改启停删、状态、重启、探测（`packages/mcp/README.zh.md:12`、`:30`）。作用域裁剪是显式的："**只有作用域中存在已配置服务器的调用方才会看到 MCP 工具与提示词文本**"（`:12`）。
- 市场是**两层**结构，且都不安装/运行被描述包的代码：
  - 生成侧：`apps/plugin-market-generator` 是**市场索引文件的参考生成器**——"读数一份由 npm 包名和 Git 仓库 URL 组成的纯文本列表，写出一个 `index.json`"，并且"是独立的 Node 程序，不是 Cordis 应用，也从不安装或运行其所描述包的代码"（`apps/plugin-market-generator/README.zh.md:5-6`）。
  - 运行侧：`pluginMarket` 服务"**Fetches, validates, and caches configured market indexes**; annotates entries with the profile's installation facts."（`packages/extensions/tool-cordis/src/api-catalog.ts:2598-2600`）。
  - 也就是说：**索引文件由生成器产出，索引的抓取/校验/缓存发生在运行期**；本文不主张 dsh 的市场数据是"构建期一次性生成"。

### 6.3 对照点

| 面 | ShineAI | dsh | 差距 |
|---|---|---|---|
| 技能发现 | 目录 + 内置 + 市场安装（已实现，含回读校验） | `ctx.skills` 注册表 + 文件系统监视 | 相当；dsh 多了**变更监视** |
| MCP 作用域 | 见 `mcp-save.cjs`（43 行，未逐行读） | 作用域内才可见，编队可运行时改 | **P1**：ShineAI 缺"未配置即不可见"的显式裁剪证明 |
| 市场数据 | 运行期从远端注册表拉取 + 条目级校验后安装（`market-install.cjs:4-24`） | 索引文件由**参考生成器**产出（`apps/plugin-market-generator/README.zh.md:5-6`），运行期由 `pluginMarket` fetch/validate/cache（`packages/extensions/tool-cordis/src/api-catalog.ts:2598-2600`）；索引格式与校验规则细节**未确认** | **P2** |

---

## 7. 验证工程

### 7.1 ShineAI：单链 `npm run check`，重在"构建完整性 + 真实 Electron"

- 单元测试：`scripts/run-unit-tests.mjs:7-11` 显式列出 `test/*.test.{cjs,mjs}` 交给 `node --test`（注释说明 Node 20 与 24 对目录参数行为不同）；`77eae45` 为 **40 个文件**。
- 构建完整性：`scripts/verify.mjs` 逐文件比对 `src` 与 `out` 字节相等**并**校验 `artifacts/build-manifest.json` 里的 sha256；再扫 `out/renderer/index.html` 的 `src`/`href` 确认资源存在；对入口文件逐个跑 `node --check`；断言 6 个必需运行时包存在；最后断言官方 OAuth 端口 `19210` 未泄漏进开发运行时。
- 真实 UI：`scripts/smoke.mjs` 用 `playwright-core` 起真 Electron，断言渲染进程无报错、`#dev-edition-banner` 已移除、所有窗口 `sandbox && !nodeIntegration && contextIsolation`、`userData` 隔离到 `.test-data/smoke-*`、`officialCloud === 'removed'`、无官方内置 provider。
- 覆盖面：`77eae45` 的 `scripts/*-smoke.mjs` 为 **42 个** + `npm run check` 串联 test/build/verify/smoke/cloud/codex/local/editor **8 级串行**。

**缺口**：无覆盖率门槛；无重复代码门槛；`patch-*.mjs` 自身没有"上游锚点清单"式的集中校验（锚点唯一性只在应用时逐条抛错）。

### 7.2 dsh：多套 vitest + 架构强校验 + 质量门槛三件套

- **8 个 vitest 配置文件 + 1 个共享模块**：unit / e2e / snapshot / expected / web / web.perf / web-stress / bench，另有 `vitest.shared.ts`（无 `test` 块，不是套件）。主配置带 **per-file 100% 覆盖闸门**（statements/branches/functions/lines 全 100，注释原文 "100% or it doesn't merge"；`vitest.config.ts:424-436`），并自写 reporter 打印每个未覆盖语句/分支/函数的 `path:line:col`（`vitest.config.ts:12-16`），另有覆盖率分区与豁免机制（`scripts/coverage-partitions.ts`、`scripts/coverage-exempt.ts`）。
- **50 条门禁本体（另有 34 个门禁自测，`verify-*.ts` 文件合计 84）**，每条都是"可执行的设计文档"，例如：
  - `scripts/verify-cordis-config.ts:1-13`：校验 Loader 条目元数据只能把表达式放在 `config` 与 `disabled`，其他字段保持静态，否则组合会被静默改变；
  - `scripts/verify-no-top-level-await.ts:1-10`：禁止可导入模块出现模块级 `await`（会让所有 importer 的求值异步化、无法降级为同步 CJS 包）；
  - `scripts/verify-client-domain-graph.ts:1-13`：客户端包内强制三层领域分层，只有装配点可跨域 import；
  - `scripts/verify-empty-catch.ts:1-6`：空 `catch` 必须命名被丢弃的错误并写理由，历史违规记在基线文件里；
  - `scripts/verify-application-entrypoints.ts`（被 `docs/architecture.zh.md:45` 引用为"拒绝任何绕过 `dsh` 的 Node 应用路径"）。
- **重复代码门槛**：`.jscpd.json` `minTokens: 60`、`minLines: 6`、`exitCode: 1`（超阈值即失败），且支持 `jscpd:ignore-start/end` 显式豁免。
- **lint**：`oxlint` 统一入口 `scripts/run-oxlint.ts`(112 行)，`lint` 前先编译 host-contracts。

### 7.3 对照点

| 面 | ShineAI | dsh | 差距 |
|---|---|---|---|
| 单元测试 | `node --test` 60 文件，无覆盖率门槛 | vitest 多套 + **per-file 100%** | **P1** |
| 架构约束 | 无（约束靠 `apply-dev-transforms` 的 `once()` 运行时抛错） | 50 条可执行门禁 + 34 个门禁自测（`verify-*.ts` 文件合计 84） | **P0/P1**（见差距表） |
| 重复代码 | 无 | jscpd `exitCode: 1` | **P1** |
| 真实载体验证 | **强**：真 Electron + 沙箱/隔离断言 | 有 e2e/web-stress 套件，本文未运行 | ShineAI **不弱** |
| 构建可复现 | **产物一致性与完整性：强**——`build.mjs:10-17` 是 `src` 全量复制到 `out` + 逐文件 sha256 清单 + 聚合 fingerprint，因此 `verify.mjs:8-11` 的"src/out 字节相等"是复制构造的**必然结果**，不构成可复现构建证据；**从零可复现：未达成**——`package.json` 无 `dependencies`/`devDependencies` 字段，`77eae45` 无 `node_modules`、无 `.runtime/electron`、无 `out/`，重建依赖 `scripts/restore-dependencies.py` 与私有保存的运行时（`AGENTS.md:13`；`docs/PROJECT_OPTIMIZATION_2026-10-18.md:105` 已明确"不能宣称当前已经支持纯 npm ci 从零构建"） | `tsc -b` 项目引用 + `tsdown`（未在同等条件下实测） | **部分相当**（内容一致性可比，从零复现不可比） |

---

## 8. 差距清单

落地入口限定在 **`src/main/extensions/`** 或 **`scripts/`**（均为可读、可测、不触碰恢复包与打包产物）。

| 编号 | 优先级 | 差距 | 影响 | 建议落地入口 |
|---|---|---|---|---|
| G-1 | **P0** | 扩展注册无统一登记簿与 disposer：`extensions/*.cjs` 各自用 `WeakSet` 手写幂等（`turn-snapshot.cjs:4,18-21`、`snapshot-budget.cjs:7,13-14`、`rollback-guard.cjs:2,8-9`），`ipc-policy.cjs:16-26` 永久替换 `ipcMain.handle/on` | 重复注册/重复加载无法断言；出问题只能重启进程；与 dsh 的"注册必须有 disposer"（`docs/cordis-primer.zh.md:13,51`）方向相反 | 新增 `src/main/extensions/extension-registry.cjs`（登记 + 幂等 + 可选 dispose），配 `scripts/extension-registry-smoke.mjs` |
| G-2 | **P0** | 工具门禁只有 `allow`/`deny` 两档、且判据是单个 handler（`execution-policy.cjs:21-30`），无 `ask` / 一次性授权 / 后置单调 gate | 多来源策略（会话模式、技能禁用、白名单）叠加时，"拒"没有结构性保证不被翻回；模型侧也拿不到"需要用户确认"的中间态 | 在 `src/main/extensions/execution-policy.cjs` 内扩展决策词表并加"拒绝优先"聚合，配 `scripts/execution-policy-smoke.mjs` |
| G-3 | **P0** | 24 个构建期补丁（`77eae45`）无集中锚点清单（`apply-dev-transforms.mjs:4-9` 只列 5 个静态导入，其余在 `:124-145` 动态加载；锚点唯一性靠 `:19` 逐个抛错） | 上游升级时无法预判会断几处；失败信息分散在应用中途，排查成本高 | 新增 `scripts/patch-anchors-audit.mjs`（静态提取各 `patch-*.mjs` 的 label/锚点，输出可核对的清单与冲突报告） |
| G-4 | P1 | 无覆盖率门槛、无重复代码门槛（`scripts/run-unit-tests.mjs` 仅调用 `node --test`） | 扩展模块质量靠人审；`extensions/` 50 个文件易长出重复实现 | `scripts/` 增覆盖率/重复度检查入口，纳入 `npm run check` 子步骤（按需引入最小依赖） |
| G-5 | P1 | turn/step 状态机与事件域不可审计（本体在 `src/main/chunks/*.js`、`index.js`） | 出问题只能看日志；"模型可见即已记录"无法验证 | 在 `src/main/extensions/` 增设只读的轮次/步骤投影（基于既有会话事件与 `turn-snapshot` 钩子），不改内核 |
| G-6 | P1 | MCP/技能"未配置即不可见"缺少显式裁剪证明（对比 `packages/mcp/README.zh.md:12`） | 作用域隔离靠未文档化行为 | `src/main/extensions/mcp-save.cjs` / `mcp-probe.cjs` 增加可见性判定并配 smoke |
| G-7 | P1 | 协作规则写在自然语言注入里（`recovery-context.cjs:73`），**无可读的状态机实现**（内核有 58 个编排通道但不可读） | 多智能体行为不可回归测试 | `src/main/extensions/` 增协作状态登记（只读投影），配 smoke |
| G-8 | P2 | ShineAI 市场条目直接来自远端注册表、安装前只做条目级校验（`market-install.cjs:4-24`），没有可离线核对的索引文件；dsh 侧是"参考生成器产出 `index.json` + 运行期 fetch/validate/cache 已配置索引"（`apps/plugin-market-generator/README.zh.md:5-6`、`packages/extensions/tool-cordis/src/api-catalog.ts:2598-2600`）。**dsh 侧索引格式与校验规则细节未确认** | 市场条目格式漂移无法在构建期抓到 | `scripts/` 增市场条目校验入口 |
| G-9 | P2 | 工具参数不可变无契约（对比 `docs/subsystems/tools.zh.md:572`） | 历史/审计/UI 与执行可能不一致 | `execution-policy.cjs` 注明只读约定并在 smoke 中冻结传入参数 |
| G-10 | P2 | 无 `post-execute` 等价的后置策略点 | 结果改写/脱敏只能改调用方 | `src/main/extensions/` 增后置钩子包装（不改内核） |

**P0 三项的技术根因是同一个**：ShineAI 的扩展是"对既有入口做包装"，缺少 dsh 那种"注册即可撤销、可被框架枚举"的机制。G-1 补机制，G-2 补语义，G-3 补升级可预测性。

---

## 9. 「只借模式不借代码」的明确边界

**可以借（设计模式 / 结构约定 / 校验清单思路）**：

1. 事件三域划分（持久事实 / 实时状态 / 能力 seam）——`docs/architecture.zh.md:73-75`。
2. seam 三角声明（Service Definition / Provider / Consumer）——`docs/architecture.zh.md:140-147`。
3. `inject` 式依赖声明 + "每个注册都应有 disposer"——`docs/cordis-primer.zh.md:11,13,51`。
4. 工具门禁的五段流水线与**单调拒绝**思路（pre-execute 可 deny/ask，之后注册的 guard 只能拒、不能被后续监听器翻回）——`packages/core/tools/README.zh.md:92,112`、`docs/subsystems/tools.zh.md:462-473,541`。
5. 架构闸门清单的可执行化写法（每个 `verify-*.ts` 顶部写清"为什么这条约束存在"）——`scripts/verify-*.ts`。
6. 测试与质量门槛的分层（多套配置 + per-file 覆盖率 + jscpd `exitCode: 1`）。
7. profile / 组合包 / patch 的**分层叠加顺序**作为配置治理思路——`docs/architecture.zh.md:13-39`。

**不可以借**：

1. 任何 Cordis 源码、类型定义、`vendor/` 内容。
2. dsh 任何包（`packages/*`）中的实现片段、事件名常量、YAML patch 文件。
3. 把 dsh 的 `0.2.2-rc.3` 开发者预览 API 当作稳定契约引用或写进 ShineAI 的对外接口。原文：中文「DeepSeek Harness 处于 _开发者预览_ 阶段……**未来将出现破坏兼容性的变更。**」`README.zh.md:11-13`；英文「**THERE WILL BE COMPATIBILITY-BREAKING CHANGES.**」`README.md:13`；配套纪律 "Public APIs are pre-stable"（dsh 仓 `AGENTS.md:5`）与"破坏性变更必须当场写升级指南"（dsh 仓 `AGENTS.md:11`）。
4. `cordis.patch.yml` / `inject` 运行时机制本身——ShineAI 没有该宿主（`docs/DSH_STARTUP_SCREEN_REVIEW_2026-10-18.md:28-31` 已确认），只能自建等价的最小登记簿。

**许可证提醒**：dsh 仓库根有 LICENSE 与 `THIRD_PARTY_NOTICES.md`，但"公开可读"不等于"可直接复制"；任何代码级复用需逐项审查许可与版权声明（与 `docs/PROJECT_OPTIMIZATION_2026-10-18.md:136-137` 的既有原则一致）。

---

## 10. 未验证项清单

| # | 未验证内容 | 原因 | 影响 |
|---|---|---|---|
| U-1 | `src/main/index.js`（`77eae45`：17,032,957 B）与 `src/main/chunks/*.js`（`77eae45`：40 个）的内部实现 | 混淆产物，静态可读性为零 | turn/step 状态机、事件派发、工具执行流水线**全部未确认** |
| U-2 | `src/main/agent/AgentMCPServer.js`、`src/main/mcp/{SSH,RelayImage,RelayVideo,WinRM}McpServer.js` 行为 | 单行混淆，仅确认体积与入口存在 | 多智能体/MCP 语义未确认 |
| U-3 | `src/renderer/`（`77eae45`：60,057,907 B）与构建生成物 `out/`（不在 `77eae45` 中） | 打包产物，本轮不逐文件审阅 | 渲染层实现与产物一致性未评价 |
| U-4 | `src/main/extensions/mcp-save.cjs`(43 行)、`mcp-probe.cjs`、`service-access.cjs`(37 行) 未逐行阅读 | 本轮聚焦架构对照 | G-6 的判据需在试点阶段核实 |
| U-5 | 本文**未运行** `npm run check`、`npm run build`、任何 smoke | 本轮为成稿任务；实测由试点任务补齐 | 本文所有 ShineAI 结论均为静态事实，非运行通过 |
| U-6 | dsh 未运行 `pnpm test` / `vitest` / 84 个 `verify-*.ts` | 只读对照，浅克隆不装依赖 | 不评价 dsh 运行时行为，只评价设计承诺与入口存在性 |
| U-7 | dsh `packages/sandbox/*`、`packages/compaction/*`、`packages/subagent/*` 未抽样深读；`packages/guard/*`、`packages/compaction/*` 只读到组级 README 概述 | 本轮抽样到 core/session/team/skill/mcp/guard 的文档层 | sandbox（`read-only`/`workspace-write`/`danger-full-access` 三档、fail-closed）、压缩策略、subagent 委派的**实现与配置字段未确认** |
| U-8 | dsh 与 ShineAI 的**性能/资源占用**对比 | 未在同等条件下实测 | 本文不作任何性能结论 |
| U-9 | dsh 版本稳定性 | `0.2.2-rc.3` 开发者预览（dsh 仓 `README.zh.md:11-13`、`README.md:13`、dsh 仓 `AGENTS.md:5`、`:11`） | 所有 dsh 引用只作模式证据，不作接口承诺 |
| U-10 | dsh 根 `README` 全文、`packages/experimental/README.md` 的包表 | 只读了 `:11-13` 与 `:1-40` 区域 | 安装要求、平台支持矩阵、experimental 组边界未确认 |

---

## 11. 复验方式（供互审使用）

- ShineAI 侧事实复核：`git log --oneline -1`（应为 `77eae45`）、`git show 77eae45:src/main/index.js | wc -c`（17,032,957）、`git ls-tree --name-only 77eae45 src/main/extensions/ | grep -c '\.cjs$'`（50）、`git ls-tree --name-only 77eae45 test/ | grep -c '\.test\.'`（40）。
- dsh 侧事实复核：`cd /tmp/dsh-analysis && git log --oneline -1`（应为 `39163dd`）、`ls -1 scripts/verify-*.ts | grep -v '\.spec\.ts' | wc -l`（50 条门禁，含 spec 为 84）、`ls -1 vitest*.config.ts`（8 个，另有 `vitest.shared.ts`）、`ls -1 packages/*/*/package.json | wc -l`（382）、`cat .jscpd.json`。
- 引用的 ShineAI 文件均可用 `read_file` 直接比对行号；引用的 dsh 文档均在 `docs/*.zh.md` 与 `packages/*/README.zh.md`。
