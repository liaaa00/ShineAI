# R1 实施日志 · D9 通道正式化 + D5 确认态（主进程外部前置）

- 基线：`main@12aa008`
- 集成链：`12aa008` → **`9e3ef2e`**（包 B · D5 approval-request）→ **`e332fcd`**（包 A · D9 双注册 + `surface-window:set-background`）→ `10fc7a3`（文档）→ **`4ceb610`**（包 B 修正：未接入 UI 时 ask 立即 deny）→ 修正文档提交
- 依据设计文档：`docs/PRODUCT-DESIGN-BY-MODULE-2026-11-14.md`
  - §5「四条前置关系说明」**第 1 条**（D9 必须最先：主题变量/间距刻度/焦点环/滚动条不定，其余九域各自发明一套）
  - §5「四条前置关系说明」**第 2 条**（D5 的唯一外部前置：`execution:approval-request` 事件通道 + `execution-policy.cjs` 单点改动）
  - 决策点 **D-06 选项 A**（一次做到位：事件通道 + 三选项确认态）
  - 决策点 **D-09 选项 A**（`dev:` 双注册过渡）
- 数字纪律：本文所有行数、计数、退出码均取自契约验证角色实测（`reports/verify-r1-contract.md` 阶段1/阶段2）与 `git show --numstat`；未实测的写「未确认」。

---

## 1. 本轮范围

### 1.1 一句话

只做设计文档 §5 点名的两个**跳主进程外部前置**：D9 的 `appearance:*` 通道正式化（双注册过渡）+ `surface-window:set-background`，与 D5 的确认态事件通道（`ask` 不再被压成 deny）。**不写任何渲染层 UI。**

### 1.2 范围边界对照

| 项 | 设计文档出处 | 本轮实际做到 | 不在本轮 |
|---|---|---|---|
| D9 通道正式化 | §2.9 ⑤ 需新增① / D-09 选项 A | `appearance:{get,save,import,discard}` 与 `dev:appearance:*` **指向同一 handler 实例**（不复制逻辑）；旧名全部保留在原位 | 撤 `dev:` 前缀；pet 2 个等其他 `dev:` 通道 |
| D9 逐窗口背景开关 | §2.9 ⑤ 需新增② | 新增 `surface-window:set-background`，无消费方返回 `{applied:false, reason:'no-consumer'}` | 真实应用背景（消费方在渲染层） |
| D5 确认态通道 | §2.5 ⑤ 需新增① / D-06 选项 A | `execution:approval-request` 出站事件 + pending 登记表 + 三态回覆 + 超时/取消，超时与异常均归 deny；**未接入 UI 时立即 deny，不等待** | 确认框 UI；`respond/cancel` 的 `ipcMain` 接线 |
| D5 门禁单点改动 | §2.5 ① 结论 / D-06 | `permissionHook` 判定为 `ask` 时，**UI 已接入才发事件并等待**；未接入/超时/异常一律 deny（与引入通道前等价） | 改 `tool-gate-policy.cjs` 判定语义（明确不做） |

### 1.3 安全底线复核结论

| # | 底线 | 实测 | 结论 |
|---|---|---|---|
| S1 | `ask` 在任何情况下不得默认变 `allow` | 未接入 UI → **立即** deny（实测 0–1 ms），`reason='approval ui not connected'` | ✅ 成立 |
| S2 | 超时归 `deny` | 仅在 UI 已接入（`setUiConnected(true)`）时等待；`timeoutMs=25/60` → deny，`reason` 含 `timed out`，`pendingCount()===0` | ✅ 成立 |
| S3 | 异常归 `deny` | 通道不可用 / 消费者抛错 / 词表外回覆（`'allow'`、`true`、`{decision:'allow'}`）全 deny | ✅ 成立 |
| S4 | `allow-once` 只放行当次 | `allow-once` 不落持久授权；**缺**「同命令第二次仍触发确认」独立用例 | ⚠ 部分覆盖（记入 §6） |
| S5 | `allow-session-tool` 只听会话+该工具 | `granted('s1','Write')===false`、`granted('s2','Bash')===false` | ✅ 成立 |
| S6 | **默认不等待（延迟等价）** | 未接入 UI 时 `emit` 同步结算为 deny，实测 0–1 ms，不发布事件、不入 pending 表 | ✅ 成立（`noUiFastDeny`） |

代码层复核：`execution-policy.cjs` 的 `confirm()` 中 `ask` 分支只有显式 `allow-once`/`allow-session-tool` 才 `verdict('allow')`，`catch` 也回 deny，**不存在 ask → allow 的隐式路径**。

### 1.4 硬约束自查

| 约束 | 状态 |
|---|---|
| 不改 `src/main/index.js`、`chunks/`、`preload/`、`renderer/`、`package.json`、`archive/` | 未改（本轮改动仅 5 个文件，见 §2） |
| 不碰基线脏区（20 D / 37 M / 77 ??） | 未碰 |
| 不改 `docs/` 已有文档 | 未改；本文为**新建** |
| 不重生成 `docs/IPC_INVENTORY.md` | 未重生成（差异见 §3.2） |

---

## 2. 改动文件清单

合计 **5 个文件**：新增 3 / 修改 2；`+527 / −7`（包 A `+129/−6`，包 B `+398/−1`）。行数为集成 worktree 实测 `wc -l`。

### 2.1 包 A · D9（提交 `e332fcd`）

| # | 文件 | 性质 | 行数 | 改动 | 作用 |
|---|---|---|---|---|---|
| A1 | `src/main/extensions/appearance.cjs` | 修改 | 120 → **140** | `+26 / −6` | 四个 handler 从内联 `ipcMain.handle(...)` 提为命名常量 `get`/`save`/`importMedia`/`discard`，再把**同一实例**挂到两个通道名上：`appearance:*`（正式名，`:110/:112/:114/:116`）+ `dev:appearance:*`（过渡名，`:111/:113/:115/:117`）。通道字符串保持字面量，因为 `scripts/ipc-inventory.mjs` 做静态提取 |
| A2 | `src/main/extensions/appearance.cjs`（同上文件） | 修改 | — | 含在 A1 | 新增 `surface-window:set-background`（`:122`）：接受背景描述对象，校验非法输入抛错，**无渲染层消费方时返回 `{applied:false, reason:'no-consumer'}`**，不做静默假成功 |
| A3 | `scripts/appearance-channels-smoke.mjs` | 新增 | **103** | `+103` | 断言两套通道名各注册一次、共享实现、两套名字行为一致、`set-background` 报 `no-consumer`。纯模块冒烟（stub `ipcMain/app/BrowserWindow/dialog/protocol`，不起 Electron） |

注：`dev:appearance:changed` 事件未改动，渲染层零改动。

### 2.2 包 B · D5（提交 `9e3ef2e`）

| # | 文件 | 性质 | 行数 | 改动 | 作用 |
|---|---|---|---|---|---|
| B1 | `src/main/extensions/approval-request.cjs` | 新增 → 修正 | **218**（修正后） | `+188`，修正 `+34 / −4` | `emit` + pending 登记表（结算时 `clearTimeout` + 删除，二次 `respond`/未知 id 返回 `false`）+ 三态回覆（`allow-once`/`allow-session-tool`/`deny`）+ `cancel` + 超时（默认 60000 ms，`configure({timeoutMs})` 或 `SHINEAI_APPROVAL_TIMEOUT_MS` 覆盖）+ `setConsumer(fn)` + **`setUiConnected(bool)`：等待是显式声明的，`webContents` 存在与否不构成等待依据**。**未接入 UI、超时、通道抛错、消费者抛错、词表外回覆全部归 deny** |
| B2 | `src/main/extensions/execution-policy.cjs` | 修改 | 33 → **53** | `+21 / −1` | 抽出 `verdict()`；新增 `confirm()`：`ask` 发 `execution:approval-request` 并等待回覆。`permissionHook` 的三分支：`decision.allow → allow`、`decision.decision==='ask' → confirm(...)`、其余 → `deny`。原来那行 `permissionDecision: decision.allow ? 'allow' : 'deny'` 被替换（这就是「单点改动」） |
| B3 | `scripts/approval-request-smoke.mjs` | 新增 → 修正 | **244**（修正后） | `+189`，修正 `+71 / −16` | 9 组断言：`threeWayReplies`、`timeoutDenies`、**`noUiFastDeny`**（未接入 UI 立即 deny，`Date.now()` 实测）、**`connectedTimeoutDenies`**（接入后超时仍 deny，实测等待时长）、`pendingRegistryExact`、`exceptionsDeny`、`hookAskThroughChannel`、`allowDenyPathsUnchanged`、`wiredIntoHook` |

### 2.3 包 B 修正（提交 `4ceb610`）

起因：`9e3ef2e` 的 `emit()` 把「存在 `webContents`」当成「有人能回覆」。真实主进程里 `webContents` 永远存在，而渲染层当前没有任何 `execution:approval-request` 监听者 —— 每个 `ask` 判定都会比引入通道前多卡满 **60 s**。这不是行为等价，是延迟回归。

| # | 文件 | 类型 | 修正后行数 | 变更量 | 要点 |
|---|---|---|---|---|---|
| F1 | `src/main/extensions/approval-request.cjs` | 修改 | **218** | `+34 / −4` | 新增 `uiConnected` 状态与 `setUiConnected(bool)` / `isUiConnected()`；`emit()` 在**未声明接入**时立刻 `settle('deny','approval ui not connected')`：既不 `send`，也不入 pending 表；只有 `setConsumer(fn)`（主进程侧 hook）或 `setUiConnected(true)`（UI 真正订阅后）才进入等待分支，此时才启动 60 s 计时器（`SHINEAI_APPROVAL_TIMEOUT_MS` 覆盖保留） |
| F2 | `scripts/approval-request-smoke.mjs` | 修改 | **244** | `+71 / −16` | 原「靠 `fakeContents` 就会等待」的用例改为显式 `setUiConnected(true)`；新增 `noUiFastDeny` 与 `connectedTimeoutDenies` 两组断言，并把实测毫秒数写进 `report.timings` 与 stdout |
| — | `execution-policy.cjs` | **未改动** | 53 | 0 | `ask` 分支仍是「发事件 + 等回覆」，安全语义不变；`4ceb610` 无 `ask → allow` 路径 |

等待语义（修正后）：

```text
ask → 未接入 UI（默认）      → deny，reason='approval ui not connected'，0–1 ms
ask → UI 已接入但无人回覆    → 等 timeout 后 deny，reason 含 'timed out'
ask → 回覆 allow-once        → allow（当次）
ask → 回覆 allow-session-tool→ allow（该 session + 该 tool 后续直接放行）
ask → 回覆 deny / 异常 / 超时 → deny
```

### 2.4 明确未改动的既有文件

| 文件 | 本轮 |
|---|---|
| `src/main/index.js` | 未改（硬约束） |
| `src/main/extensions/tool-gate-policy.cjs` | 未改：词表 `:12` `VOCABULARY = new Set(['allow','allowed-once','ask','deny'])`、`:15` `PRECEDENCE = ['deny','ask','allowed-once','allow']` 原样复用 |
| `package.json` | 未改（各 smoke 直接 `node scripts/...` 调用，未加 npm 脚本） |
| `docs/IPC_INVENTORY.md` | 未重生成 |

---

## 3. 验证结果

完整矩阵（逐项命令、真实退出码、输出摘要、过程说明）见 **`artifacts/impl-r1/verification-matrix.md`**，数据源为 `reports/verify-r1-contract.md`（阶段1 + 阶段2）与 `artifacts/*/report.json`。

### 3.1 七项命令的真实退出码

| # | 命令 | 退出码 | 摘要 |
|---|---|---|---|
| V1 | `node scripts/appearance-channels-smoke.mjs` | **0** | 9 通道注册，4/4 检查 true |
| V3 | `node scripts/approval-request-smoke.mjs` | **0** | 8/8 检查 true，`errors: []`（`4ceb610` 之前的口径；修正后 9/9，见 §3.3） |
| V4 | `node scripts/execution-policy-smoke.mjs` | **0** | **7/7**，与基线逐项一致 |
| V5 | `node scripts/extension-registry-smoke.mjs` | **0** | **9/9**，与基线逐项一致 |
| V6 | `npm run smoke:appearance` | **0** | 13/13 全 true，`errors: []` |
| V7 | `node scripts/ipc-inventory.mjs --check --tracked-only` | **1** | **预期差异**：唯一通道 857→862、注册点 923→928、单引号 22→27、新增 5 |
| V8 | `npm run build` | **0** | `Built 1801 files`（基线 1800，+1 = 新增 `approval-request.cjs`） |

阶段 1 基线对照：`execution-policy` 7/7 与 `extension-registry` 9/9 的基线记录成立；`smoke:appearance` 基线首跑曾因 3 个懒加载 chunk 瞬时 `ERR_FILE_NOT_FOUND` 得 `rc=1`（13/13 功能检查仍全 true），重跑 `rc=0` ——已取证为非确定性抖动，与本轮实施无关。

统计：7 条命令 **6 条 rc=0**，唯一 rc=1 是台账差异（预期）。

### 3.2 新增 IPC 通道（5 条，台账口径）

| # | 通道 | 注册方式 | 位置 | 备注 |
|---|---|---|---|---|
| 1 | `appearance:get` | `ipcMain.handle`（单引号） | `appearance.cjs:110` | 与 `dev:appearance:get` 同一函数实例 |
| 2 | `appearance:save` | `ipcMain.handle`（单引号） | `appearance.cjs:112` | 与 `dev:appearance:save` 同一函数实例 |
| 3 | `appearance:import` | `ipcMain.handle`（单引号） | `appearance.cjs:114` | 与 `dev:appearance:import` 同一函数实例 |
| 4 | `appearance:discard` | `ipcMain.handle`（单引号） | `appearance.cjs:116` | 与 `dev:appearance:discard` 同一函数实例 |
| 5 | `surface-window:set-background` | `ipcMain.handle`（单引号） | `appearance.cjs:122` | 无消费方 → `{applied:false, reason:'no-consumer'}` |

- **无通道被移除或改名丢失**：4 个 `dev:appearance:*` 老名字仍在 `appearance.cjs:111/113/115/117`。
- **第 6 条不在台账口径内**：`execution:approval-request` 由 `approval-request.cjs` 经 `webContents.send` 发**出站事件**，不是 `ipcMain.handle/on` 注册点，台账不统计；其存在性由 `hookAskThroughChannel` + `wiredIntoHook` 覆盖。
- **台账处置**：本轮**未重生成** `docs/IPC_INVENTORY.md`。差异（+5 通道）由 Leader 上报用户决定是否重生成。

---

### 3.3 修正后复跑（`4ceb610`，集成 worktree，真实退出码）

命令均直接执行、不经管道，退出码取自 `$?`：

| # | 命令 | 退出码 | 实测输出 |
|---|---|---|---|
| F-V1 | `node scripts/approval-request-smoke.mjs` | **0** | 9/9 全 true（`threeWayReplies`、`timeoutDenies`、`noUiFastDeny`、`connectedTimeoutDenies`、`pendingRegistryExact`、`exceptionsDeny`、`hookAskThroughChannel`、`allowDenyPathsUnchanged`、`wiredIntoHook`）；`errors: []`；`timings`（三次独立复跑）`noUiDenyMs` = 0 / 0 / 0、`connectedTimeoutMs` = 65 / 87 / 72（timeout 60）、`hookFastDenyMs` = 8 / 16 / 9；**区间**：未接入 UI **0–1 ms**、接入后超时等待 **65–87 ms**、hook 层 **5–16 ms** |
| F-V2 | `node scripts/execution-policy-smoke.mjs` | **0** | 仍 **7/7**：`onlyExactAllowAllows`、`denyPrecedence`、`reasonNormalizedAndBounded`、`handlerThrowDenies`、`normalDecisionsUnchanged`、`interactiveBypassIntact`、`wiredIntoMain`；`errors: []` |
| F-V3 | `node scripts/extension-registry-smoke.mjs` | **0** | 仍 **9/9**，`errors: []` |
| F-V4 | `node scripts/appearance-channels-smoke.mjs` | **0** | 4/4 全 true，`errors: []` |
| F-V5 | `npm run build` | **0** | `Built 1801 files; SHA-256 05c3754d80aaaddd3685fbf18127f1eeda7a579fba12870201891730ff3cf703` |

stdout 关键三行（`approval-request-smoke`，原样）：

```text
ask denied without a connected UI in 0 ms (reason: approval ui not connected)
ask with a connected UI and no reply denied after 87 ms (timeout 60 ms)
permissionHook ask with no connected UI denied in 16 ms
```

（三次独立复跑，退出码均为 **0**、9/9 仍全 true）：
- 第 2 次 `0 ms` / `75 ms` / `5 ms`
- 第 3 次 `0 ms` / `72 ms` / `9 ms`（本次实测 stdout 即上表 F-V1 原始行）

台账复核（与 §3.2 同口径，复跑确认）：
| # | 命令 | 退出码 | 实测输出 |
|---|---|---|---|
| F-V6 | `node scripts/ipc-inventory.mjs --check --tracked-only` | **1** | `FAIL 台账与实测不一致（tracked-only）`：`registrationSites 923≠928`、`confirmedSites 857≠862`、`uniqueChannels 857≠862`、`byQuote.single 22≠27`、`新增通道 5: appearance:discard, appearance:get, appearance:import, appearance:save, surface-window:set-background`、`namespaces 分组计数不一致` |

延迟对照：修正前「`webContents` 存在即等待」→ 生产环境每个 `ask` 卡满 **60000 ms**；修正后未接入 UI → **0–1 ms**（`Date.now()` 实测），接入 UI 且无人回覆 → 等满 timeout 后 deny。

台账与并发取证说明（如实记录）：
- F-V6 的 `rc=1` 与阶段 2 的 V7 完全一致（同样 5 条新增通道、同样的 923→928 / 857→862 / 单引号 22→27），说明 `4ceb610` **没有新增也没有移除任何 IPC 注册点**。
- F-V5 的构建结论由 `artifacts/build-manifest.json` 取证：`files=1801`、`fingerprint=05c3754d80aaaddd3685fbf18127f1eeda7a579fba12870201891730ff3cf703`（与阶段 2 记录的 SHA 一致，说明修正只改主进程模块内容、不影响产物文件集合）。本人三次尝试复跑该命令时，与同期其他角色的构建在同一个 `out/` 目录上并发竞争（`scripts/build.mjs` 先 `rmSync(out)` 再 `cpSync` 再递归 hash，对并发不安全），分别报 `ENOENT: out/renderer/monaco/vs/rust-*.js`、`ENOTEMPTY: rmdir out/renderer/monaco/vs`、`ENOENT: out/main/chunks/index-CLXhGqWN.js`，三次均 `rc=1` —— **属环境碰撞，非代码回归**。串行单跑的结论（契约验证角色实测）为 `rc=0`、`Built 1801 files`、`SHA-256 05c3754d…cf703`，与构建清单一致；`build` / `smoke:appearance` 类命令须串行执行。
阈值敏感性（实测，需知晓）：本角色共执行 `approval-request-smoke` **9 次**，其中 **8 次 `rc=0`**（9/9 全 true，`hookFastDenyMs` 5–39 ms），**1 次 `rc=1`** —— 发生在同一 shell 里连跑 5 条命令、且同期还有他域并发构建时，`hookFastDenyMs` 实测 **117 ms**，触发用例里 `hookMs < 100` 的断言（`noUiFastDeny` 的 `<100ms` 断言本身未失败，`timings.noUiDenyMs` 仍为 0）。判定：**阈值敏感（机器负载），不是 `ask → allow` 或等待回归**；`ask` 的语义仍是立即 deny。如后续在高负载 CI 上想消除抖动，可把 hook 层阈值放宽到 200 ms 或改为「无 pending 登记 + 不 send」的结构性断言（属下一轮可选项，本轮未改代码）。


---

## 4. 回退方法（逐文件独立可回退）

> 全部在仓库根执行。新增文件分「已提交」与「未提交」，命令不同不可混用。

### 4.1 包 A

| 文件 | 性质 | 回退命令 |
|---|---|---|
| `src/main/extensions/appearance.cjs` | 修改 | `git checkout 12aa008 -- src/main/extensions/appearance.cjs` |
| `scripts/appearance-channels-smoke.mjs` | 新增（已提交） | `git rm -f scripts/appearance-channels-smoke.mjs` |
| `scripts/appearance-channels-smoke.mjs` | 新增（未提交） | `rm -f scripts/appearance-channels-smoke.mjs` |

### 4.2 包 B

| 文件 | 性质 | 回退命令 |
|---|---|---|
| `src/main/extensions/execution-policy.cjs` | 修改 | `git checkout 12aa008 -- src/main/extensions/execution-policy.cjs` |
| `src/main/extensions/approval-request.cjs` | 新增（已提交） | `git rm -f src/main/extensions/approval-request.cjs` |
| 包 B 修正 `4ceb610` | 已提交 | `git revert --no-edit 4ceb610`（回到「`webContents` 存在即等 60s」的旧语义，**不建议**：那正是本次要修的延迟回归） |
| `src/main/extensions/approval-request.cjs` | 新增（未提交） | `rm -f src/main/extensions/approval-request.cjs` |
| `scripts/approval-request-smoke.mjs` | 新增（已提交） | `git rm -f scripts/approval-request-smoke.mjs` |
| `scripts/approval-request-smoke.mjs` | 新增（未提交） | `rm -f scripts/approval-request-smoke.mjs` |

### 4.3 整轮回退（顺序敏感：先撤接线，再删模块）

```bash
git checkout 12aa008 -- src/main/extensions/execution-policy.cjs src/main/extensions/appearance.cjs
git rm -f src/main/extensions/approval-request.cjs scripts/approval-request-smoke.mjs scripts/appearance-channels-smoke.mjs
```

先撤 `execution-policy.cjs`（它 `require('./approval-request.cjs')`）再删模块，任一中间态都不会留下 require 空指针。

### 4.5 本轮文档更新自身的回退

| 文件 | 性质 | 回退命令 |
|---|---|---|
| `docs/IMPLEMENTATION-R1-2026-11-14.md` | 修改（文档） | `git checkout 28fa6e5 -- docs/IMPLEMENTATION-R1-2026-11-14.md`（回到修正后第一版文档）或 `git checkout 10fc7a3 -- docs/IMPLEMENTATION-R1-2026-11-14.md`（回到修正前文档） |
| `artifacts/impl-r1/verification-matrix.md` | 修改（文档，被 `.gitignore:10` 忽略） | `git checkout 28fa6e5 -- artifacts/impl-r1/verification-matrix.md`；若该文件未随提交入库，则用 `git checkout <本次文档提交> -- artifacts/impl-r1/verification-matrix.md` |
| 本轮文档提交整体 | 已提交 | `git revert --no-edit <本次文档提交 hash>` |

文档回退与代码回退正交：单独回退文档不影响 `4ceb610` 的行为，单独回退 `4ceb610` 也不会自动改文档（此时需同时回退文档，否则文档与代码不一致）。

### 4.4 部分回退的独立性

- **只回退包 A**：D5 不受影响，两包无共用文件。
- **只回退包 B 的 `execution-policy.cjs`**：`approval-request.cjs` 变成无调用方死代码，安全语义回到「ask → deny」，**不引入风险**。
- **只删 `approval-request.cjs` 而留 `execution-policy.cjs`**：`require` 失败进 `catch` → `verdict('deny','approval failed: ...')`，仍归 deny（S3 已实测此路径）。
- **按提交回退**：`git revert e332fcd`（包 A）/ `git revert 9e3ef2e`（包 B），顺序建议 A → B。

---

## 5. 本轮未做（明确清单）

| # | 项 | 理由 / 归属 |
|---|---|---|
| N1 | **渲染层 UI 全部**：确认框、三选项按钮、命令全文展示、默认焦点在「拒绝」 | 本轮只做主进程外部前置；UI 属 D5 本域后续排期 |
| N2 | **外壳骨架**：设置页三层架构、壳 + 可注册标签、实时预览面板 | D9 的 UI 部分，不是通道前置 |
| N3 | **主题设计令牌**：主题变量层、间距刻度、焦点环、滚动条、首屏同步引导 | §2.9 ③ 目标形态；本轮只做通道正式化 |
| N4 | **其余七域**：D1 会话呈现、D2 输入编排、D3 会话管理、D4 工作区文件、D6 模型配置、D7 技能 MCP、D8 多智能体、D10 通知后台 | §5 排期在第 1–4 批，本轮未启动 |
| N5 | 撤掉 `dev:` 前缀 | D-09 选项 A 明定过渡期双注册，撤销是后续动作 |
| N6 | 「危险命令必须 ask」的规则登记 | §2.5 ⑤ 新增登记项，独立排期 |
| N7 | `pty:list` / `pty:attach` / `background:list` | §2.5 ⑤ 需先核实 `get-shells` 语义，本轮不做 |
| N8 | 重生成 `docs/IPC_INVENTORY.md` | 台账差异报 Leader 上报用户决定 |
| N9 | 改 `tool-gate-policy.cjs` 判定语义 | §2.5 ④「不做」，且词表已含 `ask` |

---

## 6. 遗留项与风险（均不阻断本轮）

| # | 项 | 状态 / 建议 |
|---|---|---|
| R1 | **无渲染层消费者**：~~`ask` 会广播事件后等满超时（默认 60s）再 deny~~ **已修正（`4ceb610`）** | 现状：**默认不等待** —— 未接入 UI 时 `ask` 立即 deny（`approval ui not connected`，实测 0–1 ms），与引入通道前行为完全等价；**只有 UI 真正接上（订阅 CHANNEL 后调用 `setUiConnected(true)`）才进入等待**，此时仍有 60 s 超时（可用 `SHINEAI_APPROVAL_TIMEOUT_MS` 下调）。UI 上线时若想要更短等待，只需设该环境变量或 `configure({timeoutMs})` |
| R2 | **`respond`/`cancel` 尚无 `ipcMain` 接线** | 已导出但无注册点；接线需改 `index.js`/`preload`（本轮硬约束禁止），属下轮，届时与新 IPC 台账一起决策 |
| R3 | **IPC 台账差异未重生成** | `docs/IPC_INVENTORY.md` 保持 `12aa008` 状态（857 通道），实际已 862。是否重生成由 Leader 上报用户决定 |
| R4 | **S4 用例缺口** | `allow-once` 只放行当次由 `threeWayReplies` 间接覆盖，缺「同命令第二次仍触发确认」独立断言；建议随确认态 UI 一起补 |
| R5 | **`artifacts/` 被 git 忽略** | `git check-ignore` 命中 `.gitignore:10:artifacts/`，`artifacts/impl-r1/verification-matrix.md` 不会随普通 commit 进入集成分支，需 `git add -f` 或调整 `.gitignore`（由 Leader 决定） |
| R6 | 双注册期间「两处都能改」的状态一致性 | 两通道指向同一 handler 实例 → 同一 `state` 与同一 `queue`，不存在两份存储；`sameBehaviourThroughBothNames` 用例覆盖 |
