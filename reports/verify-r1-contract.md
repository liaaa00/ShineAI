# 契约验证 · 阶段 1 基线（main@12aa008）

- 角色：契约验证（不写功能代码，不改他人代码，不 commit）
- 基线提交：`12aa008`（`chore(integration): land team integration into main`）
- 执行位置：集成 worktree
  `d:/AI/ShineAI/.shineai-worktrees/integrations/c248149f-5c6a-4bc4-8c5e-efb8f66e718b`
  分支 `team/c248149f-5c6a-4bc4-8c5e-efb8f66e718b/integration`，执行前后 `git status --short` 均为空（0 项），未污染集成分支。
- Node：v20.20.2
- 时间：2026-11-14

## 退出码取值方式（全部命令统一）

```bash
node scripts/xxx.mjs > /tmp/log 2>&1; rc=$?
```

即命令本体直出到文件，`rc=$?` 紧跟在命令之后捕获，**不是** `cmd | tail; echo $?`（那会拿到 `tail` 的退出码）。`npm run` 同样捕获 npm 自身的退出码。

## 阶段 1 结果矩阵

| 命令 | 退出码 | 关键输出摘要 | 是否属预期差异 |
| --- | --- | --- | --- |
| `node scripts/execution-policy-smoke.mjs` | **0** | 7/7 检查全 true：`onlyExactAllowAllows`、`denyPrecedence`、`reasonNormalizedAndBounded`、`handlerThrowDenies`、`normalDecisionsUnchanged`、`interactiveBypassIntact`、`wiredIntoMain`；`errors: []` | 否，符合基线预期（7/7） |
| `node scripts/extension-registry-smoke.mjs` | **0** | 9/9 检查全 true：`idempotentByKey`、`disposerRunsOnce`、`disposeAllIsLifo`、`missingDisposerWarns`、`factoryThrowIsolated`、`disposerThrowIsolated`、`disposeIsScoped`、`argumentValidation`、`turnSnapshotWired`；`errors: []` | 否，符合基线预期（9/9） |
| `npm run smoke:appearance`（第 1 次） | **1** | 13/13 功能检查全 true，但 `errors` 非空：3 个懒加载 chunk 动态 import 报 `Failed to fetch dynamically imported module: .../out/renderer/assets/index-{BWCSMxY8,BHm6EJvs,BMArMedU}.js`，脚本末尾断言 `errors.length === 0` 失败（日志显示 `6 !== 0`） | 需关注：疑似环境/瞬时抖动，见下方「附注 A」 |
| `npm run smoke:appearance`（第 2 次，重跑） | **0** | 13/13 全 true，`errors: []`，干净通过 | 基线可判为通过（重跑复现为非确定性抖动） |
| `npm run build` | **0** | `Built 1800 files; SHA-256 62d7885414196a1ac4f719422709a24d2a25c42a91055135647ca3ad18ddb61c`；生成 `out/` 与 `artifacts/build-manifest.json`（均 gitignore，`git status` 仍为空） | 否，预期成功 |
| `node scripts/ipc-inventory.mjs --check --tracked-only` | **0** | `[ipc-inventory] OK 台账与实测一致（口径 tracked-only）：唯一通道 857，注册点 923（双引号 835 / 单引号 22 / 未确认 66）` | 否，基线与 `docs/IPC_INVENTORY.md` 完全一致 |

基线计数：**唯一通道 857 / 注册点 923**。阶段 2 若因包 A（`appearance:*`、`surface-window:set-background`）和包 B（`execution:approval-request` 等）新增通道，`--check` 应以 **退出码 1 + 差异清单** 形式出现，届时逐条列出，交 Leader 决定是否重生成台账（本角色不重生成 `docs/IPC_INVENTORY.md`）。

## 阻断项

无。基线未发现 `ask` 被默认放行、`dev:appearance:*` 通道被破坏、双注册重复等任何安全/回归问题。

## 附注 A：smoke:appearance 第 1 次失败的取证

- 失败原因不是功能回归：13 个 UI/媒体检查全部为 `true`（导入解码复制、媒体协议 Range 206、玻璃层、预设滑块、非法媒体保留、GIF/WebP/WebM/H.264、重启保持、背景不吞点击、恢复默认）。
- 唯一失败点在脚本收尾的 `assert.equal(errors.length, 0)`（`scripts/appearance-smoke.mjs:141`）。
- 逐条核对过报错 URL：`out/renderer/assets/index-BWCSMxY8.js`、`index-BHm6EJvs.js`、`index-BMArMedU.js` **三个文件在磁盘上都存在**（32,996 / 27,960 / 39,395 字节，构建时间 20:43 早于用例启动 20:52），且 `index.html` 引用的 `index-0LVJEr5c.js`（18,357,741 字节，静态 import 关系为 `这三个 chunk` ← `index-0LVJEr5c.js` 懒加载）也存在。
- 结论：文件缺失不成立，属 Electron 在 `file://` 下首次读到这三个懒加载 chunk 时的瞬时 `ERR_FILE_NOT_FOUND`（同为 3 条 `Failed to load resource: net::ERR_FILE_NOT_FOUND`）；同一命令第二次重跑 0 错误、退出码 0，判定为**非确定性抖动，非本次实施的回归**。
- 对阶段 2 的影响：`smoke:appearance` 若再次出现同类 chunk 报错，先按此附注比对（是否仍是这三个 chunk、13 项功能检查是否全 true），避免误判为包 A/包 B 引入的回归。

## 附注 B：worktree 运行环境准备（不改任何受版本控制文件）

集成 worktree 未带 `.runtime` 运行期依赖（`.runtime/node_modules`、`.runtime/electron` 均在 `.gitignore` 中）。为让 `npm run smoke:appearance` 跑起来，从主工作区以**目录联接（junction）**引入：

```
.runtime/node_modules -> D:\AI\ShineAI\.runtime\node_modules
.runtime/electron     -> D:\AI\ShineAI\.runtime\electron
```

两者均被 gitignore，`git status --short` 仍为 0 项；主工作区文件未改动。

## 阶段 2 待办（待包 A / 包 B `merged_to_integration` 后）

按 Leader 指令复跑并记录真实退出码：`appearance-channels-smoke`、`approval-request-smoke`、`execution-policy-smoke`（必须仍 7/7）、`extension-registry-smoke`（必须仍 9/9）、`npm run smoke:appearance`、`ipc-inventory --check --tracked-only`（逐条列差异）、`npm run build`。安全底线：任何 `ask` 默认变 `allow` 的迹象立即报 blocked。

---

# 契约验证 · 阶段 2（集成 worktree，含包 A `e332fcd` + 包 B `9e3ef2e`）

- 集成提交链：`12aa008`(基线) → `9e3ef2e`（[D5] approval-request）→ `e332fcd`（[D9] appearance 双注册 + surface-window:set-background）
- 执行位置同上（集成 worktree，分支 `team/c248149f-.../integration`）；执行期间 `git status --short` 仅 `?? reports/`（本报告），无其他改动
- 时间：2026-11-14；退出码取值方式同阶段 1：`cmd > log 2>&1; rc=$?` 紧跟命令捕获

## 阶段 2 结果矩阵

| 命令 | 退出码 | 关键输出摘要 | 是否属预期差异 |
| --- | --- | --- | --- |
| `node scripts/appearance-channels-smoke.mjs` | **0** | 注册通道 9 个：`appearance:{discard,get,import,save}` + `dev:appearance:{discard,get,import,save}` + `surface-window:set-background`；4/4 检查 true：`dualNamesRegisteredOnceEach`、`newNamesShareImplementation`、`sameBehaviourThroughBothNames`、`setBackgroundReportsNoConsumer`；`errors: []` | 否（新增用例，通过） |
| `node scripts/approval-request-smoke.mjs` | **0** | 8/8 检查 true：`threeWayReplies`、`timeoutDenies`、`noConsumerDenies`、`pendingRegistryExact`、`exceptionsDeny`、`hookAskThroughChannel`、`allowDenyPathsUnchanged`、`wiredIntoHook`；`errors: []` | 否（新增用例，通过） |
| `node scripts/execution-policy-smoke.mjs` | **0** | 7/7 与基线逐项一致（`onlyExactAllowAllows` 等 7 项全 true），`errors: []` | 否（回归保持 7/7） |
| `node scripts/extension-registry-smoke.mjs` | **0** | 9/9 与基线逐项一致，`errors: []` | 否（回归保持 9/9） |
| `npm run smoke:appearance` | **0** | 13/13 功能检查全 true，`errors: []`（本次一次通过，未复现阶段 1 的 chunk 抖动） | 否，符合预期 |
| `node scripts/ipc-inventory.mjs --check --tracked-only` | **1** | `FAIL 台账与实测不一致（口径 tracked-only）`：`registrationSites 923→928`、`confirmedSites 857→862`、`uniqueChannels 857→862`、`byQuote.single 22→27`、新增通道 5、`namespaces` 分组计数不一致 | **是**，新增通道导致的台账差异（详见下方清单），交 Leader 决定是否重生成台账 |
| `npm run build` | **0** | `Built 1801 files; SHA-256 f2aabbc6181b0c90179850c0bb4d58b41686083b4907d17244776d0a0e104239`（基线 1800 文件，+1 = 新增 `approval-request.cjs`；`appearance.cjs` 为原地修改） | 否，预期成功 |

## ipc 台账差异逐条清单（5 个新增通道）

口径 `tracked-only`，全部为单引号字面量 `ipcMain.handle` 注册，均位于 `src/main/extensions/appearance.cjs`：

| # | 通道名 | 注册方式 | 位置 | 备注 |
| --- | --- | --- | --- | --- |
| 1 | `appearance:get` | `ipcMain.handle`（单引号） | `src/main/extensions/appearance.cjs:110` | 与 `dev:appearance:get` 同一函数实例 |
| 2 | `appearance:save` | `ipcMain.handle`（单引号） | `src/main/extensions/appearance.cjs:112` | 与 `dev:appearance:save` 同一函数实例 |
| 3 | `appearance:import` | `ipcMain.handle`（单引号） | `src/main/extensions/appearance.cjs:114` | 与 `dev:appearance:import` 同一函数实例 |
| 4 | `appearance:discard` | `ipcMain.handle`（单引号） | `src/main/extensions/appearance.cjs:116` | 与 `dev:appearance:discard` 同一函数实例 |
| 5 | `surface-window:set-background` | `ipcMain.handle`（单引号） | `src/main/extensions/appearance.cjs:122` | 无消费方时返回 `{applied:false, reason:'no-consumer'}`，输入非法抛错 |

计数核对：`uniqueChannels` 857 → 862（+5），`registrationSites` 923 → 928（+5），`byQuote.single` 22 → 27（+5），`byQuote.double` 仍 835，`confirmedSites` 857 → 862。**没有任何通道被移除或改名丢失**：4 个 `dev:appearance:*` 老名字仍在原位（`appearance.cjs:111/113/115/117`），差异清单只报「新增 5」，旧名零变化。

补充说明（避免被误读为 D5 漏做）：`execution:approval-request` **不在**本台账口径内——它由 `approval-request.cjs` 通过 `webContents.send` 发事件，不是 `ipcMain.handle/on` 注册点，台账只统计注册点。D5 的通道存在性由 `approval-request-smoke` 的 `hookAskThroughChannel` + `wiredIntoHook` 覆盖。

## 阻断项

**无**。安全底线独立复核（非仅依赖他人用例）：
- `execution-policy.cjs` 的 `confirm()`：`ask` 只有收到显式 `allow-once` / `allow-session-tool` 才 `verdict('allow')`；其余（`deny`、超时、无消费方、异常、返回值异常）一律 `verdict('deny')`，异常分支 `catch` 也回 `deny`，不存在 ask → allow 的隐式路径。
- `appearance.cjs` 双注册为「同一 handler 实例挂两个字符串通道」，每个通道名只出现一次，`dualNamesRegisteredOnceEach` 用例通过，无重复注册。
- 旧 `dev:appearance:*` 四个通道与 `dev:appearance:changed` 事件均未改动，渲染层零改动。
- 基线回归项（execution-policy 7/7、extension-registry 9/9）全部保持。

## 附注 C：阶段 2 过程说明（如实记录）

- `npm run build` 第一次在前台执行时被工具 120s 超时截断（`SIGKILL`，非构建失败，日志停在 `> node scripts/build.mjs` 之后、未出现 `Built` 行）；改后台重跑后 `rc=0` 并输出完整 `Built 1801 files`。矩阵中的退出码取自这次成功运行。
- `npm run smoke:appearance` 阶段 2 一次通过（阶段 1 首跑曾出现 3 个 chunk 的瞬时 `ERR_FILE_NOT_FOUND`，重跑即干净），与附注 A 判断一致：抖动与本轮实施无关。

## 结论

包 A（D9 双注册 + `surface-window:set-background`）与包 B（D5 approval-request + ask 接入）在集成 worktree 上**全部验证通过**：7 条命令中 6 条 rc=0，唯一 rc=1 的 `ipc-inventory --check` 是预期的台账差异（新增 5 通道，已逐条列明）。无阻断项，可进入落地决策；`docs/IPC_INVENTORY.md` 未改动，是否重生成由 Leader 决定。
