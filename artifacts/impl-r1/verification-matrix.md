# R1 验证矩阵 · 契约验证实测汇总（终稿）

- 基线：`main@12aa008`
- 集成链：`12aa008` → `9e3ef2e`（包B · D5 approval-request）→ `e332fcd`（包A · D9 双注册 + `surface-window:set-background`）
- 执行位置：集成 worktree `.shineai-worktrees/integrations/c248149f-5c6a-4bc4-8c5e-efb8f66e718b`（分支 `team/c248149f-.../integration`）
- Node：v20.20.2
- 数据来源：`reports/verify-r1-contract.md`（契约验证角色阶段1 + 阶段2 报告）+ `artifacts/*/report.json`（各 smoke 实际落盘输出）。
- 退出码口径（统一）：`node scripts/xxx.mjs > log 2>&1; rc=$?`，`rc` 紧跟命令本体捕获。**不是** `cmd | tail; echo $?`（那取的是 `tail` 的退出码）。

## 1. 验证矩阵

### 1.1 阶段 1 · 基线（`main@12aa008`，无本轮改动）

| # | 验证项 | 命令 | 退出码 | 输出摘要 | 结论 |
|---|---|---|---|---|---|
| B1 | 执行策略基线 | `node scripts/execution-policy-smoke.mjs` | **0** | 7/7 全 true：`onlyExactAllowAllows`、`denyPrecedence`、`reasonNormalizedAndBounded`、`handlerThrowDenies`、`normalDecisionsUnchanged`、`interactiveBypassIntact`、`wiredIntoMain`；`errors: []` | 基线 7/7 |
| B2 | 扩展登记基线 | `node scripts/extension-registry-smoke.mjs` | **0** | 9/9 全 true；`errors: []` | 基线 9/9 |
| B3 | 外观整域冒烟（首跑） | `npm run smoke:appearance` | **1** | 13/13 功能检查全 true，但 `errors` 非空：3 个懒加载 chunk `index-{BWCSMxY8,BHm6EJvs,BMArMedU}.js` 报 `Failed to fetch dynamically imported module`；收尾断言 `errors.length===0` 失败（`6 !== 0`） | **非确定性抖动**（附注 A：三文件均在磁盘，重跑干净） |
| B4 | 外观整域冒烟（重跑） | `npm run smoke:appearance` | **0** | 13/13 全 true，`errors: []` | 基线判为通过 |
| B5 | 构建基线 | `npm run build` | **0** | `Built 1800 files; SHA-256 62d78854…ddb61c` | 通过 |
| B6 | IPC 台账基线 | `node scripts/ipc-inventory.mjs --check --tracked-only` | **0** | `OK 台账与实测一致`：唯一通道 **857**，注册点 **923**（双引号 835 / 单引号 22 / 未确认 66） | 与 `docs/IPC_INVENTORY.md` 一致 |

### 1.2 阶段 2 · 集成 worktree（含 `9e3ef2e` + `e332fcd`）

| # | 验证项 | 命令 | 退出码 | 输出摘要 | 结论 |
|---|---|---|---|---|---|
| V1 | appearance 四通道双注册 | `node scripts/appearance-channels-smoke.mjs` | **0** | 注册通道 **9** 个：`appearance:{discard,get,import,save}` + `dev:appearance:{discard,get,import,save}` + `surface-window:set-background`；4/4 全 true：`dualNamesRegisteredOnceEach`、`newNamesShareImplementation`、`sameBehaviourThroughBothNames`、`setBackgroundReportsNoConsumer`；`errors: []` | 通过 |
| V2 | `surface-window:set-background` 无消费方语义 | 同上（`setBackgroundReportsNoConsumer`） | **0** | 无消费方 → `{applied:false, reason:'no-consumer'}`；输入非法抛错 | 通过（非静默假成功） |
| V3 | D5 确认态 | `node scripts/approval-request-smoke.mjs` | **0** | 8/8 全 true：`threeWayReplies`、`timeoutDenies`、`noConsumerDenies`、`pendingRegistryExact`、`exceptionsDeny`、`hookAskThroughChannel`、`allowDenyPathsUnchanged`、`wiredIntoHook`；`errors: []` | 通过 |
| V4 | 执行策略回归 | `node scripts/execution-policy-smoke.mjs` | **0** | 7/7 与基线逐项一致，`errors: []` | 保持 7/7 |
| V5 | 扩展登记回归 | `node scripts/extension-registry-smoke.mjs` | **0** | 9/9 与基线逐项一致，`errors: []` | 保持 9/9 |
| V6 | 外观整域冒烟 | `npm run smoke:appearance` | **0** | 13/13 全 true，`errors: []`（本阶段一次通过，未复现 B3 抖动） | 通过 |
| V7 | IPC 台账差异 | `node scripts/ipc-inventory.mjs --check --tracked-only` | **1** | `FAIL 台账与实测不一致（tracked-only）`：`registrationSites 923→928`、`confirmedSites 857→862`、`uniqueChannels 857→862`、`byQuote.single 22→27`、新增通道 5 | **预期差异**（见 §2），交 Leader 决定是否重生成台账 |
| V8 | 构建 | `npm run build` | **0** | `Built 1801 files; SHA-256 f2aabbc6…e104239`（基线 1800，+1 = 新增 `approval-request.cjs`；`appearance.cjs` 为原地修改） | 通过 |

**统计**：7 条命令中 6 条 `rc=0`，唯一 `rc=1` 是 V7 的台账差异，属预期。

### 1.3 过程说明（如实记录，不粉饰）

- V8 首次在前台执行被工具 120s 超时截断（`SIGKILL`，非构建失败，日志停在 `> node scripts/build.mjs` 后、无 `Built` 行）；改后台重跑后 `rc=0` 并完整输出 `Built 1801 files`。矩阵取成功那次。
- B3 的 `rc=1` 已取证排除本轮回归：三个 chunk 文件在磁盘上确实存在（32,996 / 27,960 / 39,395 字节，构建时间 20:43 早于用例启动 20:52），`index.html` 引用的 `index-0LVJEr5c.js` 也存在；同命令重跑 0 错误。
- 阶段 2 执行期间 `git status --short` 仅 `?? reports/`（报告本身），未污染集成分支。

## 2. ipc-inventory 新增通道差异（逐条，V7 实际输出）

口径 `tracked-only`，全部为**单引号字面量** `ipcMain.handle` 注册，均位于 `src/main/extensions/appearance.cjs`：

| # | 通道名 | 注册方式 | 位置 | 备注 |
|---|---|---|---|---|
| 1 | `appearance:get` | `ipcMain.handle`（单引号） | `src/main/extensions/appearance.cjs:110` | 与 `dev:appearance:get` 同一函数实例 |
| 2 | `appearance:save` | `ipcMain.handle`（单引号） | `src/main/extensions/appearance.cjs:112` | 与 `dev:appearance:save` 同一函数实例 |
| 3 | `appearance:import` | `ipcMain.handle`（单引号） | `src/main/extensions/appearance.cjs:114` | 与 `dev:appearance:import` 同一函数实例 |
| 4 | `appearance:discard` | `ipcMain.handle`（单引号） | `src/main/extensions/appearance.cjs:116` | 与 `dev:appearance:discard` 同一函数实例 |
| 5 | `surface-window:set-background` | `ipcMain.handle`（单引号） | `src/main/extensions/appearance.cjs:122` | 无消费方返回 `{applied:false, reason:'no-consumer'}`；非法输入抛错 |

**计数核对**：`uniqueChannels` 857→862（+5）、`registrationSites` 923→928（+5）、`byQuote.single` 22→27（+5）、`byQuote.double` 仍 835、`confirmedSites` 857→862。

**移除/改名丢失：0**。4 个 `dev:appearance:*` 老名字仍在原位（`appearance.cjs:111/113/115/117`），差异清单只报「新增 5」。

**不在此口径内的一条**：`execution:approval-request` 由 `approval-request.cjs` 通过 `webContents.send` 发**出站事件**，不是 `ipcMain.handle/on` 注册点，台账不统计。其存在性由 V3 的 `hookAskThroughChannel` + `wiredIntoHook` 覆盖——**不是漏做**。

**处置**：本轮**未重生成** `docs/IPC_INVENTORY.md`，差异交 Leader 上报用户决定。

## 3. 安全底线专项复核

| # | 断言 | 判据 | 实测证据 | 结论 |
|---|---|---|---|---|
| S1 | `ask` 不得默认变 `allow` | 无消费方 → deny | `noConsumerDenies` true；hook 层 `permissionDecisionReason === 'no approval consumer'` | ✅ 成立 |
| S2 | 超时归 `deny` | 超时 deny 且不残留 | `timeoutDenies` true；`timeoutMs=20` 时 deny、`reason` 含 `timed out`、`pendingCount()===0` | ✅ 成立 |
| S3 | 异常归 `deny` | 通道不可用/消费者抛错/词表外回覆 | `exceptionsDeny` true：`approval channel unavailable` / `approval consumer failed: …` / 词表外回覆（`'allow'`、`true`、`{decision:'allow'}`）全部 deny | ✅ 成立 |
| S4 | `allow-once` 只放行当次 | 不写持久授权 | 由 `threeWayReplies` 覆盖：`allow-once` 不落任何持久授权；**未单独立项**「同命令第二次仍触发确认」用例 | ⚠ 部分覆盖（未确认独立用例） |
| S5 | `allow-session-tool` 作用域 = 本会话 + 该工具 | 跨会话/跨工具不复用 | `granted('s1','Write')===false`、`granted('s2','Bash')===false` | ✅ 成立 |

独立复核结论（契约验证角色，非仅依赖他人用例）：`execution-policy.cjs` 的 `confirm()` 中 `ask` 只有收到显式 `allow-once` / `allow-session-tool` 才 `verdict('allow')`，其余（deny/超时/无消费方/异常/返回值异常）一律 `verdict('deny')`，`catch` 分支也回 deny，**不存在 ask → allow 的隐式路径**。

## 4. 基线与实测口径对照

| 项 | 基线（`12aa008`） | 实测（集成，含两包） |
|---|---|---|
| `src/main/extensions/appearance.cjs` 行数 | 120 | **140**（+26/−6） |
| `src/main/extensions/execution-policy.cjs` 行数 | 33 | **53**（+21/−1） |
| `src/main/extensions/approval-request.cjs` | 不存在 | **188**（新增） |
| `scripts/appearance-channels-smoke.mjs` | 不存在 | **103**（新增） |
| `scripts/approval-request-smoke.mjs` | 不存在 | **189**（新增） |
| 唯一通道 / 注册点 | 857 / 923 | 862 / 928 |
| 构建文件数 | 1800 | 1801 |

行数以集成 worktree `wc -l` 实测（主工作区同名文件 `sha256` 与集成提交逐一核对一致）。

## 5. 结论

- 包 A（D9 双注册 + `surface-window:set-background`）与包 B（D5 approval-request + `ask` 接入）在集成 worktree 上**验证通过**：7 条命令 6 条 `rc=0`，唯一 `rc=1` 是预期台账差异。
- 安全底线 S1/S2/S3/S5 实测成立；S4 仅部分覆盖（缺「同命令第二次仍确认」的独立用例），**不构成阻断**，已记入遗留项。
- 阻断项：**无**。`docs/IPC_INVENTORY.md` 未改动。
