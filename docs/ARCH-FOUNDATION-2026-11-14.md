# ShineAI 重构地基清理汇总（2026-11-14 · 基线 `git HEAD 1262057`）

> 本文件只汇总前三块地基产出的**真实数字与真实输出**，不重复其论证。
> 所有数字均来自：① 对应产出文档/脚本本身；② 本文作者在**集成 worktree**（`D:/AI/ShineAI/.shineai-worktrees/integrations/7369c08e-7675-41fc-801b-5052416dc3ac`，分支 `team/7369c08e-…/integration`）与**主工作区**（`d:/AI/ShineAI`）亲自复跑该脚本的 stdout。凡未亲自运行的一律标注『未确认』。
> 扫描基线：`1262057 chore(integration): [team:9bd1af1c-…] land team integration into main`（main）。
> 本轮**未修改** `package.json`、`src/main/index.js`、`src/main/chunks/`、`src/preload/`、`src/renderer/`、`archive/official-1.0.6`；工作区预存在脏区未清理、未 stash、未 revert。

---

## 0. 复跑记录（本文数字的唯一来源）

| # | 命令 | 实际退出码 | 关键输出 |
|---|------|-----------|----------|
| 1 | `node scripts/ipc-inventory.mjs --check` | **0** | `[ipc-inventory] OK 台账与实测一致（口径 tracked-only）：唯一通道 857，注册点 923（双引号 835 / 单引号 22 / 未确认 66）`（集成 worktree 内实跑；快照按 `--tracked-only` 口径） |
| 1a | `node scripts/ipc-inventory.mjs --check --workspace` | **0** | 干净 worktree 内两口径同数：`口径 workspace：唯一通道 857，注册点 923（双引号 835 / 单引号 22 / 未确认 66）`；主工作区跑同一命令会因未跟踪模块报差异（见 §0.1） |
| 1b | `node scripts/ipc-inventory.mjs`（不带参数，工作区口径扫描并写 artifact） | **0** | 干净 worktree 内与 `--tracked-only` 同数；主工作区口径为 864 / 932 / 833 / 31 / 68（见 §0.1） |
| 2 | `node scripts/extension-registry-smoke.mjs` | **0** | 9 个 check 全 `true`，`errors: []`（见 §2.2 全文） |
| 3 | `node scripts/patch-anchors-audit.mjs` | **0** | 主工作区口径：`PASS: no duplicate / missing anchor errors`；44 脚本 / 96 补丁单元 / 645 锚点 / 脆锚点 355。**集成 worktree 内实跑**（只含已跟踪补丁脚本）：25 脚本 / 69 补丁单元 / 475 锚点（stable 69 / caution 109 / brittle 292）/ 0 error + 13 warning，同样 `PASS` |
| 3b | `node scripts/patch-anchors-audit.mjs --selftest` | **0** | `selftest passed (5/5)` |

复跑环境：本机 Windows 11（`10.0.28000`）+ 项目自带 Node。**终验**在集成 worktree（HEAD `c7a16a6`，工作区除本文件外干净）内执行，smoke 自报 `2026-11-14T10:40:16.742Z`；主工作区（`d:/AI/ShineAI`）仅用于取「工作区口径」的对照数字。

> 说明：产出 3 的脚本在作者迭代过程中一度给出过 `658 锚点 / 368 脆锚点 / 退出码 1`（当时把 `\r\n` 换行归一误计为锚点、且把有重入标记的共享锚点升为 error）。**定稿口径以最终版脚本为准**：`645 / 355 / 退出码 0`，与 `docs/PATCH_ANCHORS.md` 数字一致。本文不引用任何中间版数字。

### 0.1 IPC 台账的两口径与已知差异（本轮修正）

`scripts/ipc-inventory.mjs` 现在用参数区分两种扫描口径，**台账快照与 `--check` 基准固定为 `--tracked-only`（HEAD / 已跟踪文件，内容取 HEAD blob）**：

| 口径 | 命令 | 扫描对象 | 唯一通道 | 注册点 | 双引号 / 单引号 | 已确认 / 未确认 |
|---|---|---|---|---|---|---|
| **HEAD / 已跟踪（台账基准）** | `--tracked-only` | HEAD 已跟踪文件的 HEAD blob，52 个文件 | **857** | 923 | 835 / 22 | 857 / 66 |
| 工作区（含未跟踪模块） | 默认 / `--workspace` | 主工作区磁盘文件，64 个文件 | **864** | 932 | 833 / 31 | 864 / 68 |

**为什么会有差**（不是脚本 bug，已逐通道核对）：

- **只在主工作区出现的 9 个通道**：`dev:input-flow:settle`、`image-channel:adapter-status`、`image-channel:check`、`image-channel:generate`、`provider:local-cli-select-executable`、`provider:local-cli-status`、`resident-chat:broadcast-changed`、`resident-chat:broadcast-message`、`resident-chat:snapshot` —— 来自 HEAD 里**未跟踪**的扩展模块（`chat-sync.cjs`、`direct-image.cjs`、`image-async-adapter.cjs`、`local-cli-status.cjs`）与 `running-input.cjs` 的未提交改动。
- **只在 HEAD 出现的 2 个通道**：`provider:gemini-login`、`provider:gemini-login-status` —— 主工作区 `src/main/index.js` 有未提交改动，这两个不在工作区版本里。
- 净差 7 个（9 - 2 = 7），与 864 - 857 一致。

**结论**：包含未跟踪模块会让台账描述的不是 HEAD。集成 worktree 只含已跟踪文件，因此在其内 `--check` 用 `--tracked-only` 口径 exit 0；主工作区的 864 / 68 / 833 / 31 作为已知差异保留，**不清理、不删除**那些未跟踪文件（属用户脏区，本轮禁止触碰）。

### 0.2 终验：集成 worktree 内三脚本真实输出（HEAD `c7a16a6`）

命令与退出码逐条来自 `git-bash`，每条 node 命令后**直接**跟 `echo EXIT=$?`（不经管道，因此拿到的就是 node 进程的退出码）：

```text
$ git log --oneline -1
c7a16a6 fix(ipc-inventory): 区分 --tracked-only / --workspace 两种口径，台账对齐 HEAD

$ node scripts/ipc-inventory.mjs --check
[ipc-inventory] OK 台账与实测一致（口径 tracked-only）：唯一通道 857，注册点 923（双引号 835 / 单引号 22 / 未确认 66）
EXIT=0

$ node scripts/extension-registry-smoke.mjs
{ … "errors": [], 9 个 check 全 true, "date": "2026-11-14T10:40:16.742Z" … }
EXIT=0

$ node scripts/patch-anchors-audit.mjs
git HEAD c7a16a6 | artifact artifacts/patch-anchors.json
scripts in scope      : 25  (tracked at HEAD 25, untracked 0)
patch units           : 69
anchors               : 475  (string 463, regex 7, dynamic 4, structural 1)
  stable / caution / brittle : 69 / 109 / 292
uniqueness assertions : exactly-once:split 288, indexOf-bounds 85, none 91
findings: 0 error(s), 13 warning(s)
  WARN  by code: ANCHORLESS_STRUCTURAL=2, ANCHOR_DYNAMIC=4, ANCHOR_SELF_REPEAT=3, ANCHOR_DUPLICATE=4
PASS: no duplicate / missing anchor errors
EXIT=0
```

三条全绿（3/3 exit 0）。主工作区口径的对照数字（864 / 68 / 833 / 31，44 脚本 / 96 单元 / 645 锚点 / 355 脆）是**另一条已知差异线**，不代表 HEAD。

> 关于 `git HEAD c7a16a6` 这一行：它是 `patch-anchors-audit.mjs` 运行时打印的当次 HEAD，也是本节唯一会随提交变化的字段。本节之后的提交只改本文档（不在三个脚本的扫描范围内），因此上述数字与退出码保持不变。

---

## 1. 背景：为什么不碰 UI 先清地基

依据 `docs/ARCH-COMPARISON-DSH-2026-11-13.md` 的两条 P0（本文只引用结论，论证见原文）：

- **G-1（P0）扩展注册无统一登记簿与 disposer**：`extensions/*.cjs` 各自用 `WeakSet` 手写幂等（`turn-snapshot.cjs:4,18-21`、`snapshot-budget.cjs:7,13-14`、`rollback-guard.cjs:2,8-9`），`ipc-policy.cjs:16-26` 永久替换 `ipcMain.handle/on`。→ 重复注册/重复加载无法断言，出问题只能重启进程。
- **G-3（P0）构建期补丁无集中锚点清单**：`apply-dev-transforms.mjs:4-9` 只列 5 个静态导入，其余在 `:124-145` 动态加载；锚点唯一性靠 `:19` 逐个抛错。→ 上游升级时无法预判会断几处。

原文对该判断的总结是：**P0 三项的技术根因是同一个** —— ShineAI 的扩展是"对既有入口做包装"，缺少 dsh 那种"注册即可撤销、可被框架枚举"的机制。

这三块（IPC 台账、扩展登记簿、补丁锚点审计）都是**只读或纯新增**的地基件：不改 `index.js`、不改渲染进程、不改 `package.json`，因此可以在 UI 平行外壳改造之前先落地，并把"未来会因为什么断"变成可复算的数字。

---

## 2. 三块产出的事实说明

### 2.1 IPC 台账（产出 1）

来源：`scripts/ipc-inventory.mjs` + `docs/IPC_INVENTORY.md`（由 `--emit-doc` 生成，文末快照由 `--check` 校验）。

**两种口径必须并列看**（同一份台账脚本，扫描对象不同 → 数字不同；混用会得到错误结论）：

| 指标 | **集成 worktree / HEAD 口径**（集成分支 HEAD `c7a16a6`，只有已跟踪文件，工作区干净） | **主工作区口径**（`d:/AI/ShineAI` @ `1262057` + 预存脏区与未跟踪模块） |
|---|---|---|
| 双引号注册点 `"通道"` | **835** | 833 |
| 单引号注册点 `'通道'` | **22** | 31 |
| 已确认字面量注册点 | **857** | 864 |
| 未确认（变量/模板/表达式） | **66** | 68 |
| 注册点合计 | **923** | 932 |
| 去重唯一通道 | **857** | 864 |
| `handle` / `on` | **850 / 7** | 857 / 7 |
| 有注册点的文件 | **9 个** | 13 个 |
| 间接注册未确认调用点 | **6**（仅 `upstream108.cjs`） | 36（`resident.cjs` 26 + `upstream108.cjs` 6 + `project-run.cjs` 4） |
| 严格前缀双引号口径（历史 524 参照） | 524（= HEAD 值） | 522（工作区 `index.js` 有未提交改动） |

HEAD 口径逐文件（合计 857）：`src/main/index.js` **837**、`extensions/appearance.cjs` 4、`running-input.cjs` 4、`startup-screen.cjs` 4、`startup-window.cjs` 3、`pet-persona.cjs` 2、`chat-file-preview.cjs` 1、`request-diagnostics.cjs` 1、`runtime-info.cjs` 1。
主工作区口径逐文件（合计 864）：`src/main/index.js` 835、`appearance.cjs` 4、`running-input.cjs` 5、`startup-screen.cjs` 4、`startup-window.cjs` 3、`chat-sync.cjs` 3、`direct-image.cjs` 2、`local-cli-status.cjs` 2、`pet-persona.cjs` 2、`chat-file-preview.cjs` 1、`image-async-adapter.cjs` 1、`request-diagnostics.cjs` 1、`runtime-info.cjs` 1。

**两个口径的差集（已实测量化，不是推测）**：

- 只在主工作区出现（HEAD 没有）的 **9** 个通道：`dev:input-flow:settle`、`image-channel:adapter-status`、`image-channel:check`、`image-channel:generate`、`provider:local-cli-select-executable`、`provider:local-cli-status`、`resident-chat:broadcast-changed`、`resident-chat:broadcast-message`、`resident-chat:snapshot`。其中 **8 个**来自**未跟踪**扩展模块（`chat-sync.cjs`、`direct-image.cjs`、`image-async-adapter.cjs`、`local-cli-status.cjs`、`resident*.cjs`），`dev:input-flow:settle` 来自 `src/main/extensions/running-input.cjs` 的**未提交改动**（该文件已跟踪，但工作区版本比 HEAD 多这一个注册）。
- 只在 HEAD 出现的 **2** 个通道：`provider:gemini-login`、`provider:gemini-login-status`（主工作区 `src/main/index.js` 有未提交改动，这两个不在工作区版本里）。
- 命名空间层面的 **3** 处差异：`dev` 21（工作区）/ 20（HEAD）、`image-channel` 3 / 0、`resident-chat` 3 / 0。

- 命名空间 Top 15（HEAD 口径，共 102 个命名空间）：`session` 70、`team` 62、`provider` 31、`browser` 29、`kanban` 29、`butler` 27、`mission` 22、`meeting` 21、`skill` 21、`knowledge` 20、`dev` 20…（完整逐通道表见 `docs/IPC_INVENTORY.md`）。
- 关于历史文档里的 **524**：不是口径分歧，而是 HEAD 与工作区版本差异（同一条严格前缀正则：HEAD = 524，主工作区版 = 522）；两种口径都记录了该值，`--check` 不拿它当总量。

**由此得到的结论**：主工作区口径的台账**描述的不是 HEAD**——它混入了未跟踪模块与 `index.js` 的未提交改动。要对 HEAD 做断言必须用 `--tracked-only`（HEAD/已跟踪口径）；工作区差异作为已知差异保留，本轮**不清理、不删除**那些未跟踪文件（属用户脏区）。

**接入方式**：`--check` 按快照里记录的 `mode` 复核（当前快照 `mode = tracked-only`），一致退 0，不一致退 1；可显式覆盖为 `--check --tracked-only` / `--check --workspace`；`--emit-doc` 用当前源码重写文档（同时写两种口径）。台账本身不读 `package.json`。

### 2.2 扩展登记簿 G-1（产出 2）

来源：`src/main/extensions/extension-registry.cjs` + `scripts/extension-registry-smoke.mjs`（真实输出见下）。

**API 形状**（`createRegistry()` 返回，另有模块级 `shared` 单例同名导出）：

| 成员 | 签名 / 返回 | 语义 |
|------|------------|------|
| `register(key, factory)` | → 冻结句柄 `{ key, value, dispose }` | 同 `key` 幂等：第二次直接返回**同一个句柄**，factory 不再执行（不会二次 patch） |
| `has(key)` / `list()` | → boolean / key[] | 按注册顺序枚举，可被框架枚举 |
| `dispose(key)` | → `{ key, disposed, warning?, error? }` | 只撤一个；先删账本条目再调用 disposer（抛错不重试、不循环） |
| `disposeAll()` | → `{ disposed[], warnings[], errors[] }` | **逆序（LIFO）**全撤，且必须走完：无 disposer 的进 `warnings`、抛错的进 `errors`，其余照常撤 |
| 异常隔离 | — | factory 抛错 → 不落账本、错误上抛、`key` 之后仍可注册；disposer 抛错 → 条目已删除并记入 `errors` |

`key` 允许 string / symbol / function / object（object 用于按实例 patch，`turn-snapshot.cjs` 就注册它 patch 的 service）；number/boolean/bigint/null/undefined 一律 `TypeError`。

**接到登记簿的只有一个模块**：`turn-snapshot.cjs`（去掉了自带的 `WeakSet` 幂等，改走 registry）。`snapshot-budget.cjs` 本轮未接。

**真实冒烟输出**（在集成 worktree 内 `node scripts/extension-registry-smoke.mjs`，退出码 **0**）：

```json
{
  "date": "2026-11-14T10:40:16.742Z",
  "checks": {
    "idempotentByKey": true,
    "disposerRunsOnce": true,
    "disposeAllIsLifo": true,
    "missingDisposerWarns": true,
    "factoryThrowIsolated": true,
    "disposerThrowIsolated": true,
    "disposeIsScoped": true,
    "argumentValidation": true,
    "turnSnapshotWired": true
  },
  "errors": [],
  "scope": "The real src/main/extensions/extension-registry.cjs driven by stub factories, plus the real turn-snapshot.cjs install path against a stub service/manager. No Electron, no SDK, no model calls, no Git; only artifacts/extension-registry/report.json is written."
}
```

`turnSnapshotWired` 断言的内容（真实代码路径，非 stub 断言）：install 后 `recordSnapshot` 被换、注入 `prepareTurn`、挂上 `conversation-message` 监听；同一 service 二次 install 不叠加；`disposeAll()` 后原方法、注入方法、监听器全部还原，且可再次 install。

> 注：`src/main/extensions/turn-snapshot.cjs` 属预存在脏区文件，本轮由产出 2 修改（只改这一个），本文不将其计入"新增文件"。

### 2.3 补丁锚点审计 G-3（产出 3）

来源：`scripts/patch-anchors-audit.mjs` + `docs/PATCH_ANCHORS.md`（`artifacts/patch-anchors.json` 为机器可读全量）。

**同样有两种口径**，差别只在**扫描集里有几个未跟踪的 `patch-*.mjs`**：

| 指标 | **集成 worktree / HEAD 口径**（`git HEAD c7a16a6`，untracked 0） | **主工作区口径**（untracked 19） |
|---|---|---|
| 扫描脚本 | **25** | 44 |
| 补丁单元 | **69** | 96 |
| 锚点 | **475**（string 463 / regex 7 / dynamic 4 / structural 1） | 645（string 624 / regex 8 / dynamic 4 / structural 9） |
| 稳 / 中 / 脆 | **69 / 109 / 292** | 124 / 153 / 355 |
| 唯一性断言 | exactly-once 288 / indexOf 85 / none 91 | 376 / 100 / 95 |
| 告警 / 错误 | **13 warn / 0 error** | 39 warn / 0 error |
| 退出码 | **0** | **0** |

**HEAD 口径真实输出（集成 worktree 内 `node scripts/patch-anchors-audit.mjs`，退出码 0，节选头部与尾部）**：

```text
Patch anchor audit — build-time patch scripts (read-only static analysis)
git HEAD c7a16a6 | artifact artifacts/patch-anchors.json

scripts in scope      : 25  (patch-*.mjs + apply-dev-transforms.mjs; tracked at HEAD 25, untracked 0)
patch units           : 69
anchors               : 475  (string 463, regex 7, dynamic 4, structural 1)
  stable / caution / brittle : 69 / 109 / 292
uniqueness assertions : exactly-once:split 288, indexOf-bounds 85, none 91
…
findings: 0 error(s), 13 warning(s)
  WARN  by code: ANCHORLESS_STRUCTURAL=2, ANCHOR_DYNAMIC=4, ANCHOR_SELF_REPEAT=3, ANCHOR_DUPLICATE=4
…
PASS: no duplicate / missing anchor errors
```

**主工作区口径真实输出（`d:/AI/ShineAI` 内同一条命令，退出码 0，节选头部）**：

```text
Patch anchor audit — build-time patch scripts (read-only static analysis)
git HEAD 1262057 | artifact artifacts/patch-anchors.json

scripts in scope      : 44  (patch-*.mjs + apply-dev-transforms.mjs; tracked at HEAD 25, untracked 19)
patch units           : 96
anchors               : 645  (string 624, regex 8, dynamic 4, structural 9)
  stable / caution / brittle : 124 / 153 / 355
uniqueness assertions : exactly-once:split 376, indexOf-bounds 100, none 95
…
  WARN  by code: PATCH_UNTRACKED=19, ANCHORLESS_STRUCTURAL=2, ANCHOR_DYNAMIC=4, ANCHOR_SELF_REPEAT=5, ANCHOR_DUPLICATE=9
…
PASS: no duplicate / missing anchor errors
```

- 扫描集：HEAD 已跟踪 **25** 个（24 个 `patch-*.mjs` + `apply-dev-transforms.mjs` 驱动）；主工作区另有 **19** 个未跟踪 `patch-*.mjs`，因此多出 `PATCH_UNTRACKED=19` 这一整类告警（HEAD 口径下该类告警为 0，符合定义）。
- 脆锚点判定规则见 `docs/PATCH_ANCHORS.md` §1.3：长度 < 40、依赖混淆短标识符/数字字面量、正则锚点等。脆锚点占比 HEAD 口径 292/475 = **61.5%**，主工作区口径 355/645 = **55.0%**（未跟踪补丁脚本的锚点整体略长于已跟踪部分）。
- 告警构成差异：HEAD 口径 = `ANCHOR_DUPLICATE=4` + `ANCHOR_SELF_REPEAT=3` + `ANCHOR_DYNAMIC=4` + `ANCHORLESS_STRUCTURAL=2`；主工作区口径 = 同上再加 `PATCH_UNTRACKED=19`、`ANCHOR_DUPLICATE=9`、`ANCHOR_SELF_REPEAT=5`（未跟踪补丁脚本带来的增量）。
- `--selftest` 真实输出（集成 worktree 内，退出码 **0**）：

```text
ok   two patches share an anchor, no guard -> ANCHOR_DUPLICATE error
ok   two guarded patches share an anchor -> ANCHOR_DUPLICATE warn
ok   runtime-interpolated anchor -> ANCHOR_DYNAMIC
ok   patch with no anchor at all -> ANCHOR_MISSING error
ok   exactly-once assertion is recognised
selftest passed (5/5)
```

即：**当前基线没有 unsafe 级重复锚点或完全缺失锚点**，所以默认退 0；一旦上游升级导致"两个无重入标记的补丁共用锚点"或"补丁零锚点"，脚本会以退出码 1 失败（该两条分支由 `--selftest` 证明会真的触发）。

---

## 3. 接入 `npm run check` 的建议（只给命令串，**未修改 `package.json`**）

当前 `check` 链（只读核对，未改）：

```text
check = npm test && npm run build && npm run verify && npm run smoke
        && npm run smoke:cloud && npm run smoke:codex && npm run smoke:local && npm run smoke:editor
```

建议新增三个 script 条目，并插在 `build` 之后、`verify` 之前（`build` 之后再跑，才能对"这一版产物 + 这一版补丁脚本"做同一快照的一致性校验）：

```json
"check:ipc": "node scripts/ipc-inventory.mjs --tracked-only --check",
"check:extensions": "node scripts/extension-registry-smoke.mjs",
"check:patch-anchors": "node scripts/patch-anchors-audit.mjs",
"check": "npm test && npm run build && npm run check:ipc && npm run check:patch-anchors && npm run check:extensions && npm run verify && npm run smoke && npm run smoke:cloud && npm run smoke:codex && npm run smoke:local && npm run smoke:editor"
```

`check:ipc` 必须带 `--tracked-only`：CI 检出的是干净 HEAD，只有已跟踪文件，不带该参数会在「工作区口径快照 vs HEAD 实测」之间反复红。本地想核对脏区差异时另跑 `node scripts/ipc-inventory.mjs`（工作区口径，不参与 `--check` 断言）。

若不想加 `check:*` 别名，可直接内联：

```json
"check": "npm test && npm run build && node scripts/ipc-inventory.mjs --tracked-only --check && node scripts/patch-anchors-audit.mjs && node scripts/extension-registry-smoke.mjs && npm run verify && npm run smoke && npm run smoke:cloud && npm run smoke:codex && npm run smoke:local && npm run smoke:editor"
```

三点注意事项（都是脚本本身的真实行为，不是建议性猜测）：

1. `ipc-inventory --tracked-only --check` 会与 `docs/IPC_INVENTORY.md` 的快照比对；**只要有人改动了已跟踪文件里通道表范围内的源码（含 `src/main/index.js`），check 就会红**，需要 `node scripts/ipc-inventory.mjs --tracked-only --emit-doc` 刷新文档后再提交。这是设计意图（台账不允许悄悄漂移），但要提前约定谁负责刷新。
2. `extension-registry-smoke.mjs` 会写 `artifacts/extension-registry/report.json`；`patch-anchors-audit.mjs` 会写 `artifacts/patch-anchors.json`；`ipc-inventory.mjs` 会写 `artifacts/ipc-inventory.json`。三者都是 `artifacts/` 下的产物（已 gitignore），不污染源码树。
3. `patch-anchors-audit.mjs --strict` 会把"有重入标记的共享锚点"也升为 error。HEAD 口径当前有 **4** 条 `ANCHOR_DUPLICATE` warn（主工作区口径 9 条），一旦加 `--strict` 会**立即失败**，所以上面只写默认模式；要上 `--strict` 需先逐条消化这些 warn（属于后续任务，本轮不动）。

---

## 4. UI 平行外壳改造的必读前置 IPC 通道

结论先说：**没有任何单独的"通道清单文档"能替代本轮台账**，因为 UI 外壳要的正是这 **857 个（HEAD 口径）**唯一通道里的可见面；而且 preload 侧本轮**确认**是一个通用转发层（`src/preload/index.js:1561-1588` 的 `safeIpcRenderer` + `contextBridge.exposeInMainWorld("electron", { ipcRenderer: safeIpcRenderer })`），通道名不在 preload 落地，所以**无法用 preload 反推白名单**。

按台账命名空间计数（**逐项在两种口径下核对过，下表除注明外两者一致**；逐通道清单见 `docs/IPC_INVENTORY.md`），外壳改造前必须逐条读完的命名空间：

| 优先级 | 命名空间（通道数） | 为什么是前置 |
|--------|-------------------|-------------|
| 必读 | `session` 70 / `session-chat` 8 | 会话列表、切换、发送 —— 外壳主路径 |
| 必读 | `provider` 31 / `provider-quota` 3 | 模型与 Provider 选择，外壳要重画配置面 |
| 必读 | `app` 5 / `window` 2 / `surface-window` 2 / `startup` 3 / `startup-window`(ext 3) | 窗口外壳、surface 生命周期、启动屏 |
| 必读 | `settings` 2 / `config` 3 / `theme` 1 | 设置与主题注入点 |
| 必读 | `browser` 29 / `screenshot` 5 / `screenshare` 5 | 内嵌浏览器与截屏，跨窗口最易漏 |
| 高 | `kanban` 29 / `file-manager` 18 / `dialog` 4 / `clipboard` 3 | 有独立 surface 的功能面板 |
| 高 | `team` 62 / `mission` 22 / `org` 19 / `agent` 4 | 多智能体/组织视图，事件流最多 |
| 中 | `butler` 27 / `butler-memory` 16 / `skill` 21 / `knowledge` 20 / `recorder` 19 / `git` 18 | 旁路功能，可第二批迁 |

风险点（必须同时读）：

1. **66 个未确认注册点（HEAD 口径；工作区 68）** + **6 个间接注册点（HEAD 口径；工作区 36，多出 `resident.cjs` 26 + `project-run.cjs` 4）** 里可能就藏着外壳要用的通道，台账按设计**不猜名**。
2. **9 个通道只在主工作区存在、HEAD 里没有**（8 个来自未跟踪模块 + 1 个来自 `running-input.cjs` 未提交改动）：`dev:input-flow:settle`、`image-channel:adapter-status/check/generate`、`provider:local-cli-select-executable`、`provider:local-cli-status`、`resident-chat:broadcast-changed/broadcast-message/snapshot`。**外壳改造不能把它们当作稳定契约**——干净检出 / CI 里这些通道不存在。
3. **2 个通道只在 HEAD 存在**：`provider:gemini-login`、`provider:gemini-login-status`（主工作区 `index.js` 未提交改动里没有）。外壳若按主工作区现状画登录面板，会漏掉这两个。

---

## 5. 未验证项与局限清单

| # | 项目 | 状态 | 说明 |
|---|------|------|------|
| 1 | 未确认通道名 | **未确认** | 66 个注册点（HEAD 口径）/ 68 个（工作区口径）；通道名是变量/模板/表达式，台账拒绝推测 |
| 2 | 间接注册点通道名 | **未确认** | 6 处（HEAD，仅 `upstream108.cjs`）/ 36 处（工作区，含 `resident.cjs` 26、`project-run.cjs` 4）；经本地 `handle()` 包装，只统计数量 |
| 3 | preload / renderer 调用面与台账的交叉核对 | **未确认** | 本轮只确认 preload 暴露通用 `ipcRenderer` 与 `IPC.*` 常量（`src/preload/index.js:1587`），未逐通道比对"台账有、无人调用"与"有人调用、台账没有" |
| 4 | 历史 `524` 口径 | **已核实（脚本内计算）** | 扫描脚本对 HEAD blob 与工作区文件分别计算：HEAD = 524、主工作区 = 522；两次 JSON 的 `provenance.headStrictDoubleForm` / `totals.strictDoubleForm` 均可复算 |
| 5 | 其它扩展模块是否仍有自带 `WeakSet` 幂等 | **未确认** | 本轮只把 `turn-snapshot.cjs` 接到登记簿；`snapshot-budget.cjs`、`rollback-guard.cjs` 等是否仍各自幂等未逐文件核对 |
| 6 | 4 条动态锚点 | **未确认** | 运行时拼接/插值，静态无法核对（`patch-execution-experience.mjs:42`、`patch-memory-context.mjs:75`、`patch-task-notifications.mjs:16,59`） |
| 7 | `--strict` 模式的真实退出码 | **未确认（未运行）** | 按 HEAD 口径 4 条 / 主工作区 9 条 `ANCHOR_DUPLICATE` warn 推断会退 1，但未实际跑，不写成"已验证" |
| 8 | 完整 `npm run check` 全链路 | **未确认（未运行）** | §3 的命令串只由三段脚本单跑验证构成，未真的执行整条 `check`（含 build / verify / 各 smoke） |
| 9 | Electron 真实运行时下的登记簿行为 | **未确认** | smoke 用 stub service/manager + 真实 `turn-snapshot.cjs`，未启动 Electron |
| 10 | 台账口径与 HEAD 的关系 | **已知局限（已量化）** | 主工作区口径（864/68/833/31）**描述的不是 HEAD**：含未跟踪扩展模块与 `index.js` 未提交改动，已列明 9 个只存在于工作区、2 个只存在于 HEAD 的通道。HEAD 口径用 `--tracked-only`（857/66/835/22） |
| 11 | 未跟踪模块里的 9 个通道是否算产品接口 | **未确认** | 它们来自 `chat-sync.cjs`/`direct-image.cjs`/`image-async-adapter.cjs`/`local-cli-status.cjs`/`resident*.cjs` 等未跟踪文件；是否要正式纳入仓库、由谁提交，本轮不改、不提交、不删除 |
| 12 | 两种口径下 `patch-anchors` 的差异归属 | **已知局限** | 差异全部来自 19 个未跟踪 `patch-*.mjs`（`PATCH_UNTRACKED=19`）；HEAD 口径 25 脚本 / 69 单元 / 475 锚点 / 292 脆 / 13 warn |
| 13 | 平台覆盖 | 已知局限 | 只在 Windows 11 本机跑过，Linux/macOS 未验证 |
| 14 | 17 MB 混淆产物语义 | 不在范围 | 只做字符串级静态提取，未解读语义；`index.js` 仅 48 个物理行，位置用 `artifacts/ipc-inventory.json` 的 `charOffset` 才稳定 |

---

## 6. 本轮新增/修改文件（本文作者视角）

- 新增：`docs/ARCH-FOUNDATION-2026-11-14.md`（本文件）
- 本轮（口径修正轮）本文作者**只改了本文件**：把 IPC 台账与补丁锚点审计的数字改成「HEAD 口径 / 主工作区口径」并列，并补齐差集、接入命令与局限项
- 未改：`package.json`、`src/main/index.js`、`src/main/chunks/`、`src/preload/`、`src/renderer/`、`archive/official-1.0.6`、他人产出文件（`scripts/ipc-inventory.mjs`、`docs/IPC_INVENTORY.md`、`scripts/patch-anchors-audit.mjs`、`docs/PATCH_ANCHORS.md`、`scripts/extension-registry-smoke.mjs`、`src/main/extensions/extension-registry.cjs`）
- 预存在脏区（非本轮产生、未清理、未 stash、未 revert）：`scripts/*.mjs` 多条修改、`src/main/chunks/*.js` 多条删除、`src/main/extensions/` 下未跟踪文件（`chat-sync.cjs`、`direct-image.cjs`、`image-async-adapter.cjs`、`local-cli-status.cjs`、`resident*.cjs` 等）。**这些文件的差异只被量化记录，未被修改或提交**

前三块归属：`scripts/ipc-inventory.mjs` + `docs/IPC_INVENTORY.md`（产出 1）、`src/main/extensions/extension-registry.cjs` + `scripts/extension-registry-smoke.mjs` + `src/main/extensions/turn-snapshot.cjs`（产出 2）、`scripts/patch-anchors-audit.mjs` + `docs/PATCH_ANCHORS.md`（产出 3）。详见各产出文档。
