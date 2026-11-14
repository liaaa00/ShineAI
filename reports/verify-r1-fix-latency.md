# R1 修正验证（延迟回归修复）— 契约验证独立复跑

- 角色：契约验证（member-3，独立验证，不写功能代码）
- 基线：`main@12aa008` → 集成 worktree `.shineai-worktrees/integrations/c248149f-5c6a-4bc4-8c5e-efb8f66e718b`（分支 `team/c248149f-.../integration`）
- 被验证提交：`4ceb610` `fix(approval): deny immediately when approval UI not connected`（D9 `e332fcd` + D5 `9e3ef2e` 之上）
- 文档类提交（他域，本报告仅引用）：`28fa6e5` / `2af2fa2` / `b5632cd`
- 复跑时间：2026-11-14 21:2x–21:5x（本机 Windows 11，git-bash，Node v20.20.2）
- 结论：**通过，无阻断项**。延迟回归已消除：未接入 UI 时 `ask` 亚秒级 deny（本角色独立实测 0–2 ms，非仅依赖他人脚本断言）；接入 UI 后仍走超时并归 deny。所有既有回归项保持。

> 退出码采集方式：`cmd > /tmp/file 2>&1; echo "EXIT=$?"` —— 一律取**命令本身**的 `$?`，无 `| tail` 之类管道退出码污染。

---

## 1. 修正后验证矩阵（真实退出码）

| # | 命令 | 退出码 | 关键输出摘要 | 是否属预期差异 |
|---|------|--------|--------------|----------------|
| 1 | `node scripts/approval-request-smoke.mjs` | **0** | **9/9** 全 true（`threeWayReplies`、`timeoutDenies`、**`noUiFastDeny`**、**`connectedTimeoutDenies`**、`pendingRegistryExact`、`exceptionsDeny`、`hookAskThroughChannel`、`allowDenyPathsUnchanged`、`wiredIntoHook`）；`errors: []`；控制台实测三行：`ask denied without a connected UI in 0 ms (reason: approval ui not connected)`、`ask with a connected UI and no reply denied after 75 ms (timeout 60 ms)`、`permissionHook ask with no connected UI denied in 5 ms`；`timings` = `noUiDenyMs 0` / `connectedTimeoutMs 75` / `hookFastDenyMs 5` | 否（新增 2 条断言即为此处：未接入 UI 立即 deny、接入后超时归 deny） |
| 1b | 同上，连跑 5 次（稳定性） | **0 / 0 / 0 / 0 / 0** | 5/5 全通过；`noUiDenyMs` = 1, 0, 0, 0, 0 ms；`hookFastDenyMs` = 4, 3, 3, 4, 4 ms | 否（空闲机器上稳定；高负载下的阈值敏感性见 §4 风险 R-1） |
| 2 | `node scripts/execution-policy-smoke.mjs` | **0** | **7/7** 全 true：`onlyExactAllowAllows`、`denyPrecedence`、`reasonNormalizedAndBounded`、`handlerThrowDenies`、`normalDecisionsUnchanged`、`interactiveBypassIntact`、`wiredIntoMain`；`errors: []` | 否（与基线 `12aa008` 的 7/7 完全一致） |
| 3 | `node scripts/extension-registry-smoke.mjs` | **0** | **9/9** 全 true：`idempotentByKey`、`disposerRunsOnce`、`disposeAllIsLifo`、`missingDisposerWarns`、`factoryThrowIsolated`、`disposerThrowIsolated`、`disposeIsScoped`、`argumentValidation`、`turnSnapshotWired`；`errors: []` | 否（与基线 9/9 一致） |
| 4 | `node scripts/appearance-channels-smoke.mjs` | **0** | 4/4 true（`dualNamesRegisteredOnceEach`、`newNamesShareImplementation`、`sameBehaviourThroughBothNames`、`setBackgroundReportsNoConsumer`）；注册通道 9 个：`appearance:{get,save,import,discard}` + `dev:appearance:{get,save,import,discard}` + `surface-window:set-background`；`errors: []` | 否（旧 `dev:` 通道全部在册且与新名共享实现 → 旧通道未被破坏） |
| 5 | `npm run smoke:appearance` | **0** | 13/13 全 true（导入/解码/拷贝、`media` 协议 Range、玻璃面板、预设滑块与主题分离、非法媒体保留旧背景、GIF/WebP/WebM/H.264 播放与暂停、重启保持参数、背景不拦截点击、恢复默认）；`errors: []` | 否 |
| 6 | `node scripts/ipc-inventory.mjs --check --tracked-only` | **1** | `FAIL 台账与实测不一致（口径 tracked-only）`：`totals.registrationSites` 台账 923 ≠ 实测 **928**；`totals.confirmedSites` 857 ≠ **862**；`totals.uniqueChannels` 857 ≠ **862**；`totals.byQuote.single` 22 ≠ **27**；`namespaces 分组计数不一致`；**新增通道 5 个**：`appearance:discard`、`appearance:get`、`appearance:import`、`appearance:save`、`surface-window:set-background` | **是（预期）**。D9 新增的 5 个通道未进台账；与阶段 2 复跑结论一致，无第 6 个意外通道，也未丢失旧 `dev:appearance:*` 4 条 |
| 7 | `npm run build` | **0** | `Built 1801 files; SHA-256 05c3754d80aaaddd3685fbf18127f1eeda7a579fba12870201891730ff3cf703` | 否（文件数 1801 与阶段 2 一致；SHA 因新增/修改源码而变化，属预期） |

---

## 2. 修复前后对比（延迟回归闭环证据）

### 2.1 修复前（`10fc7a3` 的 `approval-request.cjs`，取出到临时目录独立驱动，不修改他人工作区）

| 场景 | 实测耗时 | 结果 |
|------|----------|------|
| 无任何监听方 + 存活的 `webContents`，默认超时 | **60025 ms** | `deny` / `approval request timed out` ← 就是回归本体 |
| 同上，`SHINEAI_APPROVAL_TIMEOUT_MS=1500` | **1520 ms** | `deny` / `approval request timed out`（说明修复前是"等满整个超时"，默认即 60 s） |

### 2.2 修复后（`4ceb610`，本角色自写探针直接 `require` 集成 worktree 的真实模块）

| 场景 | 实测耗时 | 结果 |
|------|----------|------|
| A：未声明任何 UI + 存活 `webContents`（真实应用常态） | **2 ms** | `deny` / `approval ui not connected`；`sent = 0`（不广播）；`pendingCount = 0`（不入表） |
| B：`setUiConnected(true)` 后无人应答（`timeoutMs=700` 覆盖） | **709 ms** | `deny` / `approval request timed out`（等待只发生在已接入 UI 时） |
| C：`setConsumer(() => 'allow-once')` 显式答复 | 即时 | `allow-once`（显式 allow 通道仍可用，未被 fail-fast 误伤） |

**延迟结论**：60025 ms → **2 ms**（默认路径），满足"亚秒级、不得超过 100 ms"的要求；`SHINEAI_APPROVAL_TIMEOUT_MS` 覆盖在已接入 UI 的等待分支上仍然生效。

---

## 3. 安全性 / 契约复核（逐条对照任务要求）

| 检查项 | 判定 | 证据 |
|--------|------|------|
| 无 `ask → allow` 隐式路径 | ✅ | `execution-policy.cjs:32-34`：ask 分支只在 `answer.decision` 为 `allow-once`/`allow-session-tool` 时 `allow`，否则 `deny`；`emit` 的失败面（无 UI、超时、cancel、throw、无法识别的答复）全部归 `deny`；smoke 的 `threeWayReplies`/`exceptionsDeny`/`allowDenyPathsUnchanged` 全 true |
| 「真实接入」不再由 `webContents` 存在与否推断 | ✅ | `emit()` 先判 `isUiConnected()`（= `uiConnected || consumer !== null`），未接入即 `settle('deny', 'approval ui not connected')`；`renderer()`/`contentsOf()` 只在等待分支里用于投递，不作为等待依据 |
| 默认行为与引入通道前等价 | ✅ | 未接入 UI：不 `send`、不入 pending 表、直接 deny；实测 0–2 ms，`sent=0`、`pendingCount=0` |
| 60 s 超时保留且可覆盖 | ✅ | `DEFAULT_TIMEOUT_MS = 60000`，`envTimeout()` 读 `SHINEAI_APPROVAL_TIMEOUT_MS`，`configure({timeoutMs})` 亦生效（探针 B 用 700 ms 验证） |
| 旧 `dev:appearance:*` 通道未被破坏 | ✅ | appearance smoke：9 通道双名各注册一次，`sameBehaviourThroughBothNames` true |
| 无双注册/重复注册 | ✅ | `dualNamesRegisteredOnceEach` true；旧名与新名各 1 次 |
| 新增的 2 条断言确实存在并通过 | ✅ | `noUiFastDeny`（含 `fastMs < 100` 与实测毫秒打印）、`connectedTimeoutDenies`（接入后超时归 deny）；控制台已打印实际耗时 |

---

## 4. 阻断项

**无。** 未发现 `ask` 被默认放行、旧 `dev:` 通道被破坏、IPC 通道双注册/重复注册等问题。

---

## 5. 需 Leader 知晓的风险（非阻断）

- **R-1（阈值敏感性，建议下一轮可选处理）**：`approval-request-smoke.mjs:172` 的 `hookMs < 100` 是**墙钟阈值**。文档角色（`b5632cd`）实测 9 次中 1 次在高负载下 `hookFastDenyMs = 117 ms` 触发 `rc=1`；本角色空闲条件下 5/5 通过（3–4 ms），并复现了同一现象的环境前提（见 R-2）。判定：语义未回归（`ask` 仍立即 deny），仅测试阈值对机器负载敏感。若上高负载 CI，可放宽到 200 ms 或改成结构性断言（`sent.length===0 && pendingCount()===0`）。
- **R-2（环境，非代码）**：`scripts/build.mjs` 对**并发不安全**——它 `fs.rmSync(out)` → `cpSync(src→out)` → 递归 hash，两个进程在同一 worktree 同时跑 `npm run build` 会互相删 `out/`，表现为随机 `ENOENT`（`out/main/bootstrap.cjs`、`out/renderer/assets/*.js` 等）；同一时段跑 `npm run smoke:appearance` 也会因 `out/` 被删而报 `Main renderer did not open`。本角色遇到的 4 次 build 失败与 1 次 appearance smoke 失败均属此类碰撞；**串行单跑全部 rc=0**（已广播给全队）。
- **R-3（台账）**：`ipc-inventory` 台账未包含新增 5 通道，`--check` 仍为 `rc=1`。是否本轮重生成台账（`node scripts/ipc-inventory.mjs --update` 之类）需 Leader 拍板；本角色不改台账。

---

## 6. 复跑环境与命令原文

```bash
W="D:/AI/ShineAI/.shineai-worktrees/integrations/c248149f-5c6a-4bc4-8c5e-efb8f66e718b"
cd "$W"
node scripts/approval-request-smoke.mjs            > /tmp/apri/apr-fix.log 2>&1; echo "EXIT=$?"   # 0
node scripts/execution-policy-smoke.mjs            > /tmp/apri/ep-fix.log  2>&1; echo "EXIT=$?"   # 0
node scripts/extension-registry-smoke.mjs          > /tmp/apri/er-fix.log  2>&1; echo "EXIT=$?"   # 0
node scripts/appearance-channels-smoke.mjs         > /tmp/apri/ac-fix.log  2>&1; echo "EXIT=$?"   # 0
npm run smoke:appearance                           > /tmp/apri/sa-final.log 2>&1; echo "EXIT=$?"  # 0
node scripts/ipc-inventory.mjs --check --tracked-only > /tmp/apri/ipc-fix.log 2>&1; echo "EXIT=$?" # 1（预期）
npm run build                                      > /tmp/apri/build-npmfinal-ok.log 2>&1; echo "EXIT=$?" # 0
```

独立探针（不属于仓库，仅本机临时目录 `/tmp/apri/`）：
- `probe-prefix.mjs`：驱动修复前（`git show 10fc7a3:...`）模块 → 60025 ms / 1520 ms。
- `probe-postfix.mjs`：驱动 `4ceb610` 真实模块 → A 2 ms deny、B 709 ms timeout deny、C `allow-once`。
