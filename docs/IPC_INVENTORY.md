# ShineAI IPC 台账（基线 1262057，两种口径）

> 本文件由 `scripts/ipc-inventory.mjs --emit-doc` 生成，文末快照由 `--check` 校验。
> 手工编辑正文不影响 `--check`；但**改动通道表或快照必须重跑 `--emit-doc`**。
>
> **口径声明**：台账基准 = `--tracked-only`（只扫 HEAD 已跟踪文件、内容取 HEAD blob），文末快照记的是这个口径，因此 `--check` 在任何 checkout / 干净 worktree 里都能稳定复现。不带参数 = 工作区口径（扫磁盘文件，**含未跟踪模块**），只作对照。
>
> ⚠️ **包含未跟踪模块会让台账描述的不是 HEAD**：本机主工作区的 `src/main/extensions/` 下有 12 个未跟踪模块（`chat-sync.cjs`、`direct-image.cjs`、`extension-registry.cjs`、`image-async-adapter.cjs`、`local-cli-status.cjs`、`project-run.cjs`、`relay-credentials.cjs`、`resident-judge.cjs`、`resident-runner.cjs`、`resident-store.cjs`、`resident-watcher.cjs`、`resident.cjs`），它们注册的通道在 HEAD 里并不存在。用工作区口径生成的台账不能当作「HEAD 有什么」的证据，也无法在只含已跟踪文件的集成 worktree 里通过 `--check`。

## 使用方式

```bash
node scripts/ipc-inventory.mjs                    # 工作区口径：扫描 + 打印摘要 + 写 artifacts/ipc-inventory.json
node scripts/ipc-inventory.mjs --tracked-only     # HEAD 口径（= 台账基准）：同上，写 artifacts
node scripts/ipc-inventory.mjs --json             # 只把 JSON 打到 stdout（不写文件）
node scripts/ipc-inventory.mjs --check            # 按快照记录的口径复核：一致退出 0，不一致退出 1
node scripts/ipc-inventory.mjs --check --tracked-only  # 强制用 HEAD 口径复核
node scripts/ipc-inventory.mjs --check --workspace     # 强制用工作区口径复核（脏区会报已知差异）
node scripts/ipc-inventory.mjs --emit-doc         # 用当前源码重写本文件（同时写两种口径）
```

退出码：`0` = 一致；`1` = 台账与实测不一致（含快照标记缺失/JSON 非法）。本台账本身**不修改** `package.json`，接入 `npm run check` 的命令字符串见汇总文档。

## 两种口径（本轮修正）

| 口径 | 命令 | 扫描对象 | 注册点 | 已确认 | 未确认 | 双引号 | 单引号 | 唯一通道 |
|---|---|---|---|---|---|---|---|---|
| **HEAD / 已跟踪（台账基准）** | `--tracked-only` | HEAD 已跟踪文件的 HEAD blob（当次实测 52 个文件） | 923 | 857 | 66 | 835 | 22 | **857** |
| 工作区（含未跟踪模块） | 默认 / `--workspace` | 磁盘文件（当次实测 64 个文件） | 932 | 864 | 68 | 833 | 31 | **864** |

两口径的差 = 9 个工作区独有通道 + 2 个 HEAD 独有通道（864 - 857 = 7）。

**台账描述 HEAD，不描述工作区**：包含未跟踪模块会把 HEAD 里不存在的通道算进来，使台账数字偏向本机磁盘状态；反过来，主工作区某些已跟踪文件被改动时，工作区口径又会漏掉 HEAD 里的通道。故 `--check` 默认按快照的 `mode`（= `tracked-only`）复核。

### 工作区独有（HEAD 里不存在，共 9 个）

| 通道 | 所在文件（工作区） | 注册方式 | 为什么在 HEAD 里没有 |
|---|---|---|---|
| `dev:input-flow:settle` | `src/main/extensions/running-input.cjs` | handle | 该文件在工作区有未提交改动 |
| `image-channel:adapter-status` | `src/main/extensions/image-async-adapter.cjs` | handle | 未跟踪模块（HEAD 没有这个文件） |
| `image-channel:check` | `src/main/extensions/direct-image.cjs` | handle | 未跟踪模块（HEAD 没有这个文件） |
| `image-channel:generate` | `src/main/extensions/direct-image.cjs` | handle | 未跟踪模块（HEAD 没有这个文件） |
| `provider:local-cli-select-executable` | `src/main/extensions/local-cli-status.cjs` | handle | 未跟踪模块（HEAD 没有这个文件） |
| `provider:local-cli-status` | `src/main/extensions/local-cli-status.cjs` | handle | 未跟踪模块（HEAD 没有这个文件） |
| `resident-chat:broadcast-changed` | `src/main/extensions/chat-sync.cjs` | handle | 未跟踪模块（HEAD 没有这个文件） |
| `resident-chat:broadcast-message` | `src/main/extensions/chat-sync.cjs` | handle | 未跟踪模块（HEAD 没有这个文件） |
| `resident-chat:snapshot` | `src/main/extensions/chat-sync.cjs` | handle | 未跟踪模块（HEAD 没有这个文件） |

### HEAD 有、工作区没有（共 2 个）

| 通道 | 所在文件（HEAD） | 注册方式 | 为什么工作区看不到 |
|---|---|---|---|
| `provider:gemini-login` | `src/main/index.js` | handle | 该文件在工作区有未提交改动 |
| `provider:gemini-login-status` | `src/main/index.js` | handle | 该文件在工作区有未提交改动 |

### 未跟踪模块清单（工作区磁盘有、HEAD 没有）

- `src/main/extensions/chat-sync.cjs`
- `src/main/extensions/direct-image.cjs`
- `src/main/extensions/extension-registry.cjs`
- `src/main/extensions/image-async-adapter.cjs`
- `src/main/extensions/local-cli-status.cjs`
- `src/main/extensions/project-run.cjs`
- `src/main/extensions/relay-credentials.cjs`
- `src/main/extensions/resident-judge.cjs`
- `src/main/extensions/resident-runner.cjs`
- `src/main/extensions/resident-store.cjs`
- `src/main/extensions/resident-watcher.cjs`
- `src/main/extensions/resident.cjs`

> 这些文件属于用户预存在脏区，**本轮既不提交也不删除**；它们的存在只影响工作区口径，不影响台账基准。
> 在只含已跟踪文件的干净 checkout / 集成 worktree 里重跑 `--emit-doc`，两种口径会得到同一组数字且该清单为空 —— 那是预期结果，不代表台账变了。清单本身是本机当时的 `git status` 快照，文件一旦被跟踪就会自动缩短。

## 提取口径

- **扫描范围**：`src/main/index.js`（17MB 混淆产物）+ `src/main/extensions/*.cjs`（HEAD 口径 51 个 / 工作区口径 63 个文件）。
- **只做字符串级静态提取**：不解析 AST、不执行、不解读混淆产物的语义。
- **识别形态**：Electron 主进程注册点的所有字符串下标写法，包括
  `ipcMain.handle('…')`、`ipcMain.on("…")`、`r["ipcMain"]["handle"]("…")`、
  混引号 `r["ipcMain"]['handle'](…)`、`r['ipcMain']["handle"](…)`、
  可选链 `this["electron"]["ipcMain"]?.['on'](…)`。
- **单引号与双引号都提取**，分别计数（见下方三种口径）。
- **注册方式**只区分 `handle`（invoke）和 `on`（send/事件）。`removeHandler` 之类不算注册，不计入。
- **口径切换只改「扫哪些文件、取哪一版内容」**：`--tracked-only` 用 `git ls-tree` 取 HEAD 已跟踪文件清单、用 `git show HEAD:<path>` 取内容；不带参数则直接读磁盘。

## 三种口径（两种扫描口径下的具体数字）

| 口径 | HEAD / 已跟踪 | 工作区（含未跟踪模块） |
|---|---|---|
| 双引号写法（`"通道"`）注册点 | **835** | **833** |
| 单引号写法（`'通道'`）注册点 | **22** | **31** |
| 去重后唯一通道总数 | **857** | **864** |

- HEAD 口径：合计注册点 923 个 = 已确认字面量 857 个 + 未确认（通道名为变量/模板/表达式）66 个。
- HEAD 口径按注册方式：`handle` 850 个，`on` 7 个。
- HEAD 口径按文件：`src/main/index.js` 837，`src/main/extensions/appearance.cjs` 4，`src/main/extensions/chat-file-preview.cjs` 1，`src/main/extensions/pet-persona.cjs` 2，`src/main/extensions/request-diagnostics.cjs` 1，`src/main/extensions/running-input.cjs` 4，`src/main/extensions/runtime-info.cjs` 1，`src/main/extensions/startup-screen.cjs` 4，`src/main/extensions/startup-window.cjs` 3。
- **单引号口径与双引号口径是相加关系**，不是包含关系：两者都是「注册点」计数，各自独立；去重后唯一通道数才是台账总量。HEAD 口径 835 + 22 = 857，与已确认注册点 857 一致（差 0）。
- 与历史文档 `docs/ARCH-COMPARISON-DSH-2026-11-13.md` 的「524」口径（`rg -o '\["ipcMain"\]\["handle"\]\("[^"]+"' src/main/index.js | wc -l`，严格前缀 + 仅双引号）对照：**已查清**，不是口径分歧，而是 HEAD 与工作区文件版本不同 —— 同一条正则在 `HEAD:src/main/index.js` 上实测 **524**（与历史文档的 524 一致），在当前工作区版实测 **524**；差 0 来自工作区 `index.js` 的未提交改动（本轮不清理、不回滚，属预存在脏区）。台账基准取 HEAD，故以 HEAD 实测为准，不沿用「522」。

## 已知局限

1. **混淆变量名通道无法静态识别**：HEAD 口径有 66 个注册点的通道参数是变量/表达式（如 `["ipcMain"]?.['on'](a02,a03)`、`ipcMain.handle(channel, …)`），台账一律标 **未确认**，绝不推测补名。
2. **动态拼接通道无法静态识别**：形如运行时拼接 `"${prefix}:get"` / `prefix + ':get'` 的通道即使能猜到前缀也不计入，避免伪造通道；这类通道在本台账里是「未确认」而非「不存在」。
3. **间接注册（经本地包装函数）未确认**：`src/main/extensions/upstream108.cjs`（HEAD 口径）以及仅存在于工作区的 `project-run.cjs`、`resident.cjs` 把 `ipcMain.handle` 包成局部 `handle(channel, …)` 再调用，台账只记录「未确认调用点数量」，不推导通道名。
4. **`index.js` 位置信息**：该文件是压缩/混淆产物，物理行数极少，因此表里的 `line:column` 中 `column` 是行内字符列号，数值很大；稳定定位请用 `artifacts/ipc-inventory.json` 里的 `charOffset`（字符偏移，非字节偏移）。
5. **`on` 与 `handle` 都在同一张表**，用「注册方式」列区分；同一通道若同时有 `handle` 和 `on` 注册，会以「注册次数」反映，首次出现位置取文件序最早的一次。
6. **只覆盖注册点**：preload 侧的 `ipcRenderer.invoke/send`、渲染进程调用方**不在本台账范围**，因此「台账有、无人调用」或「有人调用、台账没有」都**未核验**。
7. **两口径差异是已知且被记录的，不是缺陷**：本轮不清理预存在脏区（不 stash、不 revert、不删未跟踪文件）。工作区口径下的未提交改动文件：`src/main/extensions/memory-policy.cjs`、`src/main/extensions/running-input.cjs`、`src/main/extensions/turn-snapshot.cjs`、`src/main/index.js`；未跟踪模块 12 个（见上表）。因此 `--check` 以 HEAD 口径为基准；在主工作区用 `--check --workspace` 会如实报出这些差异（退出码 1），这是预期行为。

## 命名空间计数

| 命名空间 | 通道数 |
|---|---|
| `session` | 70 |
| `team` | 62 |
| `mission` | 22 |
| `orchestrator` | 11 |
| `provider` | 31 |
| `browser` | 29 |
| `kanban` | 29 |
| `butler` | 27 |
| `meeting` | 21 |
| `skill` | 21 |
| `dev` | 20 |
| `knowledge` | 20 |
| `auth` | 19 |
| `org` | 19 |
| `recorder` | 19 |
| `file-manager` | 18 |
| `git` | 18 |
| `butler-memory` | 16 |
| `telegram` | 13 |
| `expert` | 12 |
| `quick-action` | 11 |
| `registry` | 11 |
| `workflow` | 11 |
| `creative-canvas` | 10 |
| `mcp` | 10 |
| `role-preset` | 10 |
| `voice` | 10 |
| `worktree` | 10 |
| `wecom` | 9 |
| `workspace` | 9 |
| `prototype` | 8 |
| `prototype-project` | 8 |
| `relay` | 8 |
| `session-chat` | 8 |
| `team-template` | 8 |
| `feishu` | 7 |
| `office` | 7 |
| `relay-template` | 7 |
| `data-path` | 6 |
| `design-comment` | 6 |
| `design-page` | 6 |
| `imagePromptLibrary` | 6 |
| `prototype-group` | 6 |
| `pty` | 6 |
| `remote` | 6 |
| `task` | 6 |
| `app` | 5 |
| `daily-report` | 5 |
| `feedback` | 5 |
| `payment` | 5 |
| `screenshare` | 5 |
| `screenshot` | 5 |
| `shared-files` | 5 |
| `update` | 5 |
| `agent` | 4 |
| `custom-prompt` | 4 |
| `design-snapshot` | 4 |
| `dialog` | 4 |
| `obsidian` | 4 |
| `prompt-insert-template` | 4 |
| `prototype-link` | 4 |
| `prototype-route` | 4 |
| `summary` | 4 |
| `audit` | 3 |
| `checkin` | 3 |
| `clipboard` | 3 |
| `config` | 3 |
| `directory` | 3 |
| `expert-memory` | 3 |
| `expert-permission-profile` | 3 |
| `provider-quota` | 3 |
| `rollback` | 3 |
| `startup` | 3 |
| `telemetry` | 3 |
| `usage` | 3 |
| `db-maintenance` | 2 |
| `log` | 2 |
| `mission-control` | 2 |
| `quota` | 2 |
| `settings` | 2 |
| `surface-window` | 2 |
| `system` | 2 |
| `task-handover` | 2 |
| `team-integration` | 2 |
| `window` | 2 |
| `workflow-builder` | 2 |
| `balance` | 1 |
| `builtin-provider` | 1 |
| `community` | 1 |
| `completion` | 1 |
| `deep-link` | 1 |
| `environment` | 1 |
| `expert-store` | 1 |
| `folder-opener` | 1 |
| `fs` | 1 |
| `nvm` | 1 |
| `review` | 1 |
| `scheduler` | 1 |
| `search` | 1 |
| `shortcut` | 1 |
| `team-assets` | 1 |
| `theme` | 1 |

## 未确认注册点（66 条，通道名无法静态识别）

| 位置 | 注册方式 | 参数片段 |
|---|---|---|
| `src/main/index.js:1:39587` | on | `a02,a03);}["onIpcInvoke"](a02,a03){const a9Z=a7z` |
| `src/main/index.js:1:39672` | handle | `a02,a03);}["openUrl"](a02,a03=console["error"]){` |
| `src/main/index.js:1:3740875` | handle | `a06,a07));};'function'==typeof a03["setEventSink` |
| `src/main/index.js:1:5575748` | handle | `aa,async(a0b,a0c)=>a0a["desktopAssistantBrain"][` |
| `src/main/index.js:1:5576157` | handle | `sa,async(a0b,a0c)=>{const cqV=cqS,a0d=function(a` |
| `src/main/index.js:11:2433` | handle | `Fa,async()=>jee(a0a)["listTasks"]()),r["ipcMain"` |
| `src/main/index.js:11:2493` | handle | `$a,async(a0c,a0d)=>jee(a0a)["upsertTask"](Uee(a0` |
| `src/main/index.js:11:2569` | handle | `ja,async(a0c,a0d,a0f)=>{const csu=css,a0g=a0b["s` |
| `src/main/index.js:11:2779` | handle | `Ua,async(a0c,a0d)=>(jee(a0a)["removeTask"](a0d),` |
| `src/main/index.js:11:2869` | handle | `qa,async(a0c,a0d,a0f)=>jee(a0a)["toggleTask"](a0` |
| `src/main/index.js:11:2948` | handle | `za,async(a0c,a0d)=>jee(a0a)["triggerNow"](a0d)),` |
| `src/main/index.js:11:3019` | handle | `Ha,async(a0c,a0d)=>jee(a0a)["cancelRun"](a0d)),r` |
| `src/main/index.js:11:3089` | handle | `Qa,async(a0c,a0d,a0f)=>jee(a0a)["getRunHistory"]` |
| `src/main/index.js:11:5720` | handle | `Ka,async()=>Jee(a0a)["getFeatureAccess"]()),r["i` |
| `src/main/index.js:11:5787` | handle | `Ja,async()=>Jee(a0a)["listHooks"]()),r["ipcMain"` |
| `src/main/index.js:11:5847` | handle | `Za,async(a0b,a0c)=>Jee(a0a)['getHook'](a0c)),r["` |
| `src/main/index.js:11:5915` | handle | `es,async(a0b,a0c)=>Jee(a0a)["createHook"](Zee(a0` |
| `src/main/index.js:11:5991` | handle | `ts,async(a0b,a0c,a0d)=>{const csB=csA,a0f=Jee(a0` |
| `src/main/index.js:11:6187` | handle | `rs,async(a0b,a0c)=>({'success':Jee(a0a)["deleteH` |
| `src/main/index.js:11:6272` | handle | `as,async(a0b,a0c,a0d)=>Jee(a0a)["toggleHook"](a0` |
| `src/main/index.js:11:6351` | handle | `ss,async(a0b,a0c,a0d,a0f)=>Jee(a0a)["testHook"](` |
| `src/main/index.js:11:6440` | handle | `is,async(a0b,a0c,a0d)=>Jee(a0a)["getHistory"](a0` |
| `src/main/index.js:11:6519` | handle | `ns,async(a0b,a0c,a0d)=>Jee(a0a)["getHistory"](a0` |
| `src/main/index.js:11:6598` | handle | `os,async(a0b,a0c)=>({'success':!0x0,'cleared':Je` |
| `src/main/index.js:11:11810` | handle | `ua,async()=>L7(a0a,{'path':"/credits/balance",'c` |
| `src/main/index.js:11:11978` | handle | `pa,async(a0b,a0c=0x1,a0d=0x14)=>{const csM=csL,a` |
| `src/main/index.js:11:12309` | handle | `ha,async()=>L7(a0a,{'path':"/credits/transaction` |
| `src/main/index.js:11:12529` | handle | `va,async()=>L7(a0a,{'path':"/shineAI/quota",'cac` |
| `src/main/index.js:11:12941` | handle | `ba,async()=>L7(a0a,{'path':"/shineAI/quota/usage` |
| `src/main/index.js:11:13084` | handle | `Aa,async()=>L7(a0a,{'path':"/shineAI/quota/model` |
| `src/main/index.js:11:13227` | handle | `ka,async()=>L7(a0a,{'path':"/shineAI/plan/status` |
| `src/main/index.js:11:13567` | handle | `ma,async()=>G7(a0a,{'path':"/promoter/profile",'` |
| `src/main/index.js:11:13782` | handle | `ga,async()=>G7(a0a,{'path':"/promoter/config",'c` |
| `src/main/index.js:11:14084` | handle | `fa,async(a0b,a0c=0x1,a0d=0x14)=>{const csO=csN,a` |
| `src/main/index.js:11:14343` | handle | `ya,async()=>{const csP=csN,a0b=await G7(a0a,{'pa` |
| `src/main/index.js:11:16287` | handle | `aee,()=>a0b['connect']()),r["ipcMain"]["handle"]` |
| `src/main/index.js:11:16336` | handle | `see,()=>a0b["disconnect"]()),r["ipcMain"]["handl` |
| `src/main/index.js:11:16388` | handle | `iee,()=>a0b["getRooms"]()),r["ipcMain"]["handle"` |
| `src/main/index.js:11:16438` | handle | `nee,(a0g,a0h)=>a0b["joinRoom"](a0h)),r['ipcMain'` |
| `src/main/index.js:11:16498` | handle | `oee,(a0g,a0h)=>a0b["leaveRoom"](a0h)),r["ipcMain` |
| `src/main/index.js:11:16559` | handle | `cee,(a0g,a0h)=>{const csS=csR,a0i=a0h&&"object"=` |
| `src/main/index.js:11:17085` | handle | `lee,(a0g,a0h,a0i,a0j)=>a0b["getMessages"](a0h,a0` |
| `src/main/index.js:11:17164` | handle | `dee,(a0g,a0h)=>{const csT=csR,a0i="string"==type` |
| `src/main/index.js:11:17318` | handle | `uee,async(a0g,a0h)=>a0f()["uploadImageFromBuffer` |
| `src/main/index.js:11:17424` | handle | `pee,(a0g,a0h)=>a0b["setNickname"](a0h)),r["ipcMa` |
| `src/main/index.js:11:17487` | handle | `hee,(a0g,a0h)=>a0b["getMembers"](a0h)),r["ipcMai` |
| `src/main/index.js:11:17549` | handle | `mee,(a0g,a0h,a0i)=>a0b["setTyping"](a0h,a0i)),r[` |
| `src/main/index.js:11:17618` | handle | `gee,(a0g,a0h)=>{const csU=csR,a0i=a0h&&'object'=` |
| `src/main/index.js:11:17863` | handle | `vee,(a0g,a0h,a0i,a0j)=>a0b["sendAIMessage"](a0h,` |
| `src/main/index.js:11:17944` | handle | `bee,(a0g,a0h)=>{const csV=csR,a0i=a0h&&"object"=` |
| `src/main/index.js:11:18128` | handle | `Aee,(a0g,a0h)=>{const csW=csR,a0i=a0h&&'object'=` |
| `src/main/index.js:11:18301` | handle | `kee,(a0g,a0h)=>{const csX=csR,a0i=a0h&&'object'=` |
| `src/main/index.js:11:18503` | handle | `wee,(a0g,a0h)=>{const csY=csR,a0i=a0h&&"object"=` |
| `src/main/index.js:11:18688` | handle | `_ee,(a0g,a0h)=>{const csZ=csR,a0i=a0h&&"object"=` |
| `src/main/index.js:11:41582` | handle | `Ea,async(a0a,a0b)=>{const cuf=cqR;if(!a0b\|\|'stri` |
| `src/main/index.js:11:42252` | handle | `a0f,(a0h,a0i)=>(Yae("ipc",a0f,"desktop-renderer"` |
| `src/main/index.js:11:89628` | handle | `a0c,(a0g,a0h)=>Bge(a0d(a0h),a0f));};a0b("goals:l` |
| `src/main/index.js:11:91058` | handle | `Ma,(a0c,a0d)=>Yge(Gge(a0d),qge,(a0f,a0g)=>a0f["l` |
| `src/main/index.js:11:91176` | handle | `Pa,(a0c,a0d)=>Yge(Vge(a0d),qge,(a0f,a0g)=>a0f["r` |
| `src/main/index.js:11:91297` | handle | `Ra,()=>{const cwS=cwR;try{const a0c=a0a?.['datab` |
| `src/main/index.js:11:91550` | handle | `Da,()=>({'success':!0x0,'data':{'level':Tq()}}))` |
| `src/main/index.js:11:91656` | handle | `Na,(a0c,a0d)=>{const cwT=cwR,a0f=a0d&&"object"==` |
| `src/main/index.js:11:92201` | handle | `a0d,(a0g,a0h)=>a0f(a0h));};a0c("workGroups:snaps` |
| `src/main/index.js:11:94305` | handle | `Oa,()=>w5(a0a));const a0c=_5(a0a,"work-group-sum` |
| `src/main/index.js:11:95186` | handle | `a0d,(a0g,a0h)=>(Yae("ipc",a0d,"desktop-renderer"` |
| `src/main/extensions/upstream108.cjs:139:48` | handle | `channel, async (event, ...args) => { try { ` |

## 间接注册（未确认，不计入台账）

| 文件 | 检测到本地包装 | 未确认调用点 | 通道名 |
|---|---|---|---|
| `src/main/extensions/upstream108.cjs` | 是 | 6 | 未确认 |

## 覆盖范围外（信息性，不计入台账）

以下文件出现 `ipcMain`，但属于包装层/传参/上游特性目录，不纳入本台账口径：

| 文件 | 字面量注册 | 未确认 |
|---|---|---|
| — | — | — |

## 通道清单（按命名空间分组）

### `session:`（70）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `session:abort` | handle | `src/main/index.js:1:2745620` | 1 |
| `session:ai-rename` | handle | `src/main/index.js:1:2730945` | 1 |
| `session:answer-question` | handle | `src/main/index.js:1:2748987` | 1 |
| `session:approve-plan` | handle | `src/main/index.js:1:2749381` | 1 |
| `session:background-shells:kill` | handle | `src/main/index.js:11:88913` | 1 |
| `session:background-shells:list` | handle | `src/main/index.js:11:88819` | 1 |
| `session:batch-delete` | handle | `src/main/index.js:1:2721163` | 1 |
| `session:check-worktree-merge` | handle | `src/main/index.js:1:2727752` | 1 |
| `session:clear-queue` | handle | `src/main/index.js:1:2750146` | 1 |
| `session:compact-context` | handle | `src/main/index.js:1:2724997` | 1 |
| `session:confirm` | handle | `src/main/index.js:1:2723883` | 1 |
| `session:conversation-history` | handle | `src/main/index.js:1:2745980` | 1 |
| `session:conversation-history-paged` | handle | `src/main/index.js:1:2746693` | 1 |
| `session:create` | handle | `src/main/index.js:1:2711319` | 1 |
| `session:delete` | handle | `src/main/index.js:1:2720689` | 1 |
| `session:edit-user-message` | handle | `src/main/index.js:1:2767632` | 1 |
| `session:get-activities` | handle | `src/main/index.js:1:2730022` | 1 |
| `session:get-all` | handle | `src/main/index.js:1:2724417` | 1 |
| `session:get-by-ids` | handle | `src/main/index.js:1:2729315` | 1 |
| `session:get-change-diff` | handle | `src/main/index.js:1:2728252` | 1 |
| `session:get-change-set` | handle | `src/main/index.js:1:2727379` | 1 |
| `session:get-diagnostic-timeline` | handle | `src/main/index.js:11:24053` | 1 |
| `session:get-favorites` | handle | `src/main/index.js:1:2764818` | 1 |
| `session:get-history` | handle | `src/main/index.js:1:2728508` | 1 |
| `session:get-logs` | handle | `src/main/index.js:1:2730246` | 1 |
| `session:get-output` | handle | `src/main/index.js:1:2724269` | 1 |
| `session:get-queue` | handle | `src/main/index.js:1:2749767` | 1 |
| `session:get-reasoning-effort` | handle | `src/main/index.js:1:2752518` | 1 |
| `session:get-stats` | handle | `src/main/index.js:1:2726338` | 1 |
| `session:get-system-prompt` | handle | `src/main/index.js:1:2726813` | 1 |
| `session:is-favorite` | handle | `src/main/index.js:1:2765382` | 1 |
| `session:list-messages` | handle | `src/main/index.js:1:2756357` | 1 |
| `session:merge-worktree` | handle | `src/main/index.js:1:2727958` | 1 |
| `session:optimize-prompt` | handle | `src/main/index.js:1:2760288` | 1 |
| `session:permission-respond` | handle | `src/main/index.js:1:2748525` | 1 |
| `session:promote-queue-message-interrupt` | handle | `src/main/index.js:1:2751710` | 1 |
| `session:remove-queue-message` | handle | `src/main/index.js:1:2750583` | 1 |
| `session:rename` | handle | `src/main/index.js:1:2730437` | 1 |
| `session:reorder-queue-messages` | handle | `src/main/index.js:1:2751333` | 1 |
| `session:resize` | handle | `src/main/index.js:1:2724333` | 1 |
| `session:restore` | handle | `src/main/index.js:1:2722867` | 1 |
| `session:resume` | handle | `src/main/index.js:1:2731607` | 1 |
| `session:rollback-apply` | handle | `src/main/index.js:1:2768779` | 1 |
| `session:rollback-preview` | handle | `src/main/index.js:1:2768295` | 1 |
| `session:rollback-redo` | handle | `src/main/index.js:1:2769265` | 1 |
| `session:search-content` | handle | `src/main/index.js:1:2747579` | 1 |
| `session:send-input` | handle | `src/main/index.js:1:2723563` | 1 |
| `session:send-message` | handle | `src/main/index.js:1:2744348` | 1 |
| `session:set-directory-access-mode` | handle | `src/main/index.js:1:2753321` | 1 |
| `session:set-global-agent-dispatch-pool` | handle | `src/main/index.js:1:2759097` | 1 |
| `session:set-mode` | handle | `src/main/index.js:1:2754007` | 1 |
| `session:set-permission-mode` | handle | `src/main/index.js:1:2752915` | 1 |
| `session:set-plan-mode` | handle | `src/main/index.js:1:2757600` | 1 |
| `session:set-reasoning-effort` | handle | `src/main/index.js:1:2752110` | 1 |
| `session:set-workspace-id` | handle | `src/main/index.js:1:2754366` | 1 |
| `session:share` | handle | `src/main/index.js:1:5517072` | 1 |
| `session:share-html:publish` | handle | `src/main/index.js:1:5517243` | 1 |
| `session:share-html:revoke` | handle | `src/main/index.js:1:5517332` | 1 |
| `session:switch-provider` | handle | `src/main/index.js:1:2755288` | 1 |
| `session:switch-provider-key-group` | handle | `src/main/index.js:1:2755714` | 1 |
| `session:terminate` | handle | `src/main/index.js:1:2719976` | 1 |
| `session:toggle-favorite` | handle | `src/main/index.js:1:2765086` | 1 |
| `session:translate-text` | handle | `src/main/index.js:1:2762207` | 1 |
| `session:unwatch` | handle | `src/main/index.js:1:2767006` | 1 |
| `session:update-agent-dispatch-pool` | handle | `src/main/index.js:1:2758654` | 1 |
| `session:update-context-window` | handle | `src/main/index.js:1:2725955` | 1 |
| `session:update-plan-stage` | handle | `src/main/index.js:1:2758007` | 1 |
| `session:update-queue-message` | handle | `src/main/index.js:1:2750954` | 1 |
| `session:watch` | handle | `src/main/index.js:1:2766071` | 1 |
| `session:watch-list-graph` | handle | `src/main/index.js:1:2765666` | 1 |

### `team:`（62）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `team:add-new-goal` | handle | `src/main/index.js:31:10765801` | 1 |
| `team:ai-generate` | handle | `src/main/index.js:31:10770079` | 1 |
| `team:ai-generate-team` | handle | `src/main/index.js:31:10768303` | 1 |
| `team:broadcast` | handle | `src/main/index.js:31:10763077` | 1 |
| `team:cancel-queue-message` | handle | `src/main/index.js:31:10765353` | 1 |
| `team:claim-task` | handle | `src/main/index.js:31:10762503` | 1 |
| `team:complete-task` | handle | `src/main/index.js:31:10762623` | 1 |
| `team:conflict:reassign` | handle | `src/main/index.js:31:10643880` | 1 |
| `team:conflict:resolve` | handle | `src/main/index.js:31:10644061` | 1 |
| `team:conflict:skip` | handle | `src/main/index.js:31:10644266` | 1 |
| `team:continue-with-leader` | handle | `src/main/index.js:31:10766019` | 1 |
| `team:create-and-assign-task` | handle | `src/main/index.js:31:10761917` | 1 |
| `team:create-definition` | handle | `src/main/index.js:31:10757290` | 1 |
| `team:create-task` | handle | `src/main/index.js:31:10761699` | 1 |
| `team:delete-definition` | handle | `src/main/index.js:31:10757388` | 1 |
| `team:delete-instance` | handle | `src/main/index.js:31:10761514` | 1 |
| `team:evaluation:force-approve` | handle | `src/main/index.js:31:10763691` | 1 |
| `team:evaluation:force-reject` | handle | `src/main/index.js:31:10764001` | 1 |
| `team:evaluation:update-threshold` | handle | `src/main/index.js:31:10764534` | 1 |
| `team:finalize-by-user` | handle | `src/main/index.js:31:10765910` | 1 |
| `team:force-approve-task` | handle | `src/main/index.js:31:10763751` | 1 |
| `team:force-reject-task` | handle | `src/main/index.js:31:10764060` | 1 |
| `team:get-evaluation` | handle | `src/main/index.js:11:19551` | 1 |
| `team:get-evaluation-summary` | handle | `src/main/index.js:11:19786` | 1 |
| `team:get-evaluations` | handle | `src/main/index.js:11:19421` | 1 |
| `team:get-goal-summaries` | handle | `src/main/index.js:31:10766274` | 1 |
| `team:get-idle-members` | handle | `src/main/index.js:31:10765479` | 1 |
| `team:get-idle-states` | handle | `src/main/index.js:31:10766376` | 1 |
| `team:get-instance` | handle | `src/main/index.js:31:10761426` | 1 |
| `team:get-interventions` | handle | `src/main/index.js:31:10765151` | 1 |
| `team:get-member-sessions` | handle | `src/main/index.js:31:10766147` | 1 |
| `team:get-member-snapshots` | handle | `src/main/index.js:31:10766472` | 1 |
| `team:get-messages` | handle | `src/main/index.js:31:10762751` | 1 |
| `team:get-productivity-snapshot` | handle | `src/main/index.js:31:10766578` | 1 |
| `team:get-provider-score-profiles` | handle | `src/main/index.js:11:20426` | 1 |
| `team:get-queue-status` | handle | `src/main/index.js:31:10763297` | 1 |
| `team:get-reviewer-pool-status` | handle | `src/main/index.js:31:10763388` | 1 |
| `team:get-stats` | handle | `src/main/index.js:31:10763215` | 1 |
| `team:get-task-evaluations` | handle | `src/main/index.js:11:19656` | 1 |
| `team:get-tasks` | handle | `src/main/index.js:31:10761621` | 1 |
| `team:getIntegrationState` | handle | `src/main/index.js:31:10640875` | 1 |
| `team:interrupt` | handle | `src/main/index.js:31:10765570` | 1 |
| `team:intervene` | handle | `src/main/index.js:31:10764660` | 1 |
| `team:intervene:list` | handle | `src/main/index.js:31:10765101` | 1 |
| `team:list-definitions` | handle | `src/main/index.js:31:10757202` | 1 |
| `team:list-instances` | handle | `src/main/index.js:31:10757932` | 1 |
| `team:member:health` | handle | `src/main/index.js:31:10768184` | 1 |
| `team:member:inject` | handle | `src/main/index.js:31:10767937` | 1 |
| `team:member:pause` | handle | `src/main/index.js:31:10767015` | 1 |
| `team:member:remove` | handle | `src/main/index.js:31:10767785` | 1 |
| `team:member:replace` | handle | `src/main/index.js:31:10767494` | 1 |
| `team:member:restart` | handle | `src/main/index.js:31:10767259` | 1 |
| `team:member:resume` | handle | `src/main/index.js:31:10767143` | 1 |
| `team:reprioritize` | handle | `src/main/index.js:31:10765204` | 1 |
| `team:reset-stuck-tasks` | handle | `src/main/index.js:31:10644791` | 1 |
| `team:resume` | handle | `src/main/index.js:31:10765724` | 1 |
| `team:send-to-role` | handle | `src/main/index.js:31:10762843` | 1 |
| `team:start` | handle | `src/main/index.js:31:10758012` | 1 |
| `team:stop` | handle | `src/main/index.js:31:10761336` | 1 |
| `team:update-definition` | handle | `src/main/index.js:31:10757503` | 1 |
| `team:update-evaluation-threshold` | handle | `src/main/index.js:31:10764597` | 1 |
| `team:upgrade-from-experts` | handle | `src/main/index.js:31:10758087` | 1 |

### `mission:`（22）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `mission:abort` | handle | `src/main/index.js:31:10772748` | 1 |
| `mission:confirm-brainstorm` | handle | `src/main/index.js:31:10774783` | 1 |
| `mission:confirm-phases` | handle | `src/main/index.js:31:10775215` | 1 |
| `mission:confirm-task-breakdown` | handle | `src/main/index.js:31:10775419` | 1 |
| `mission:confirm-team` | handle | `src/main/index.js:31:10775005` | 1 |
| `mission:create` | handle | `src/main/index.js:31:10771947` | 1 |
| `mission:delete` | handle | `src/main/index.js:31:10774633` | 1 |
| `mission:get-role-templates` | handle | `src/main/index.js:31:10773566` | 1 |
| `mission:get-role-templates-by-category` | handle | `src/main/index.js:31:10773759` | 1 |
| `mission:get-status` | handle | `src/main/index.js:31:10773254` | 1 |
| `mission:get-tasks` | handle | `src/main/index.js:31:10775651` | 1 |
| `mission:get-team-promotion-preview` | handle | `src/main/index.js:31:10774199` | 1 |
| `mission:get-team-recommendation` | handle | `src/main/index.js:31:10773993` | 1 |
| `mission:list` | handle | `src/main/index.js:31:10773422` | 1 |
| `mission:pause` | handle | `src/main/index.js:31:10772445` | 1 |
| `mission:promote-team-template` | handle | `src/main/index.js:31:10774440` | 1 |
| `mission:resume` | handle | `src/main/index.js:31:10772592` | 1 |
| `mission:retry-task` | handle | `src/main/index.js:31:10775816` | 1 |
| `mission:send-message` | handle | `src/main/index.js:31:10773062` | 1 |
| `mission:skip-phase` | handle | `src/main/index.js:31:10772895` | 1 |
| `mission:start` | handle | `src/main/index.js:31:10772110` | 1 |
| `mission:update-plan` | handle | `src/main/index.js:31:10772263` | 1 |

### `orchestrator:`（11）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `orchestrator:cancel-workflow` | handle | `src/main/index.js:1:5535177` | 1 |
| `orchestrator:get-active-executions` | handle | `src/main/index.js:1:5536246` | 1 |
| `orchestrator:get-execution` | handle | `src/main/index.js:1:5535862` | 1 |
| `orchestrator:get-recent-executions` | handle | `src/main/index.js:1:5536606` | 1 |
| `orchestrator:pause-workflow` | handle | `src/main/index.js:1:5535440` | 1 |
| `orchestrator:reset-step-review` | handle | `src/main/index.js:1:5537066` | 1 |
| `orchestrator:resolve-task-approval` | handle | `src/main/index.js:1:5537291` | 1 |
| `orchestrator:resume-workflow` | handle | `src/main/index.js:1:5535650` | 1 |
| `orchestrator:retry-from-step` | handle | `src/main/index.js:1:5536847` | 1 |
| `orchestrator:rollback-task-version` | handle | `src/main/index.js:1:5537569` | 1 |
| `orchestrator:start-workflow` | handle | `src/main/index.js:1:5534804` | 1 |

### `provider:`（31）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `provider:check-cli` | handle | `src/main/index.js:1:2929870` | 1 |
| `provider:claude-login` | handle | `src/main/index.js:1:2948746` | 1 |
| `provider:claude-login-status` | handle | `src/main/index.js:1:2950524` | 1 |
| `provider:codex-login` | handle | `src/main/index.js:1:2953071` | 1 |
| `provider:codex-login-status` | handle | `src/main/index.js:1:2954651` | 1 |
| `provider:copilot-login` | handle | `src/main/index.js:1:2956253` | 1 |
| `provider:copilot-login-status` | handle | `src/main/index.js:1:2957464` | 1 |
| `provider:create` | handle | `src/main/index.js:1:2928763` | 1 |
| `provider:delete` | handle | `src/main/index.js:1:2929294` | 1 |
| `provider:fetch-models` | handle | `src/main/index.js:1:2946275` | 1 |
| `provider:gemini-login` | handle | `src/main/index.js:1:2955491` | 1 |
| `provider:gemini-login-status` | handle | `src/main/index.js:1:2955589` | 1 |
| `provider:get` | handle | `src/main/index.js:1:2928575` | 1 |
| `provider:get-all` | handle | `src/main/index.js:1:2928294` | 1 |
| `provider:key-pool:add` | handle | `src/main/index.js:1:2939158` | 1 |
| `provider:key-pool:clear-cooldown` | handle | `src/main/index.js:1:2943618` | 1 |
| `provider:key-pool:fetch-models` | handle | `src/main/index.js:1:2944616` | 1 |
| `provider:key-pool:get-config` | handle | `src/main/index.js:1:2937898` | 1 |
| `provider:key-pool:import-current` | handle | `src/main/index.js:1:2943954` | 1 |
| `provider:key-pool:list` | handle | `src/main/index.js:1:2938789` | 1 |
| `provider:key-pool:remove` | handle | `src/main/index.js:1:2941927` | 1 |
| `provider:key-pool:reset-health` | handle | `src/main/index.js:1:2943286` | 1 |
| `provider:key-pool:set-config` | handle | `src/main/index.js:1:2938168` | 1 |
| `provider:key-pool:test` | handle | `src/main/index.js:1:2942297` | 1 |
| `provider:key-pool:test-all` | handle | `src/main/index.js:1:2942685` | 1 |
| `provider:key-pool:update` | handle | `src/main/index.js:1:2940782` | 1 |
| `provider:reorder` | handle | `src/main/index.js:1:2929617` | 1 |
| `provider:test` | handle | `src/main/index.js:1:2931020` | 1 |
| `provider:test-api` | handle | `src/main/index.js:1:2937706` | 1 |
| `provider:test-executable` | handle | `src/main/index.js:1:2936218` | 1 |
| `provider:update` | handle | `src/main/index.js:1:2929037` | 1 |

### `browser:`（29）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `browser:activate-tab` | handle | `src/main/index.js:11:64081` | 1 |
| `browser:back` | handle | `src/main/index.js:11:64773` | 1 |
| `browser:bookmarks:add` | handle | `src/main/index.js:11:67008` | 1 |
| `browser:bookmarks:list` | handle | `src/main/index.js:11:66935` | 1 |
| `browser:bookmarks:remove` | handle | `src/main/index.js:11:67159` | 1 |
| `browser:cdp-settings:get` | handle | `src/main/index.js:11:65765` | 1 |
| `browser:cdp-settings:set` | handle | `src/main/index.js:11:65826` | 1 |
| `browser:close-tab` | handle | `src/main/index.js:11:63966` | 1 |
| `browser:create-tab` | handle | `src/main/index.js:11:63879` | 1 |
| `browser:data:clear` | handle | `src/main/index.js:11:67300` | 1 |
| `browser:embed:attach` | handle | `src/main/index.js:11:63447` | 1 |
| `browser:embed:detach` | handle | `src/main/index.js:11:63793` | 1 |
| `browser:embed:rect` | on | `src/main/index.js:11:63693` | 1 |
| `browser:forward` | handle | `src/main/index.js:11:64879` | 1 |
| `browser:get-state` | handle | `src/main/index.js:11:65424` | 1 |
| `browser:history:clear` | handle | `src/main/index.js:11:66868` | 1 |
| `browser:history:list` | handle | `src/main/index.js:11:66383` | 1 |
| `browser:history:remove` | handle | `src/main/index.js:11:66490` | 1 |
| `browser:navigate` | handle | `src/main/index.js:11:64581` | 1 |
| `browser:open-in-system` | handle | `src/main/index.js:11:63022` | 1 |
| `browser:open-window` | handle | `src/main/index.js:11:65490` | 1 |
| `browser:policy-resolve` | handle | `src/main/index.js:11:64323` | 1 |
| `browser:prefs:get` | handle | `src/main/index.js:11:61942` | 1 |
| `browser:prefs:set` | handle | `src/main/index.js:11:61996` | 1 |
| `browser:reload` | handle | `src/main/index.js:11:64991` | 1 |
| `browser:set-view-bounds` | on | `src/main/index.js:11:65652` | 1 |
| `browser:set-zoom` | handle | `src/main/index.js:11:65207` | 1 |
| `browser:stop` | handle | `src/main/index.js:11:65101` | 1 |
| `browser:takeover-tab` | handle | `src/main/index.js:11:64202` | 1 |

### `kanban:`（29）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `kanban:archive-board` | handle | `src/main/index.js:1:5538612` | 1 |
| `kanban:bind-task-execution` | handle | `src/main/index.js:1:5542892` | 1 |
| `kanban:check-task-merge` | handle | `src/main/index.js:1:5546034` | 1 |
| `kanban:create-board` | handle | `src/main/index.js:1:5538237` | 1 |
| `kanban:create-column` | handle | `src/main/index.js:1:5538993` | 1 |
| `kanban:create-task` | handle | `src/main/index.js:1:5540160` | 1 |
| `kanban:delete-task` | handle | `src/main/index.js:1:5546825` | 1 |
| `kanban:get-board` | handle | `src/main/index.js:1:5538045` | 1 |
| `kanban:get-task` | handle | `src/main/index.js:1:5539984` | 1 |
| `kanban:get-task-file-diff` | handle | `src/main/index.js:1:5545339` | 1 |
| `kanban:get-task-timeline` | handle | `src/main/index.js:1:5544216` | 1 |
| `kanban:get-task-worktree-status` | handle | `src/main/index.js:1:5544544` | 1 |
| `kanban:list-boards` | handle | `src/main/index.js:1:5537945` | 1 |
| `kanban:list-columns` | handle | `src/main/index.js:1:5538804` | 1 |
| `kanban:list-task-events` | handle | `src/main/index.js:1:5541510` | 1 |
| `kanban:list-task-executions` | handle | `src/main/index.js:1:5541761` | 1 |
| `kanban:list-tasks` | handle | `src/main/index.js:1:5539764` | 1 |
| `kanban:manual-merge-task` | handle | `src/main/index.js:1:5546550` | 1 |
| `kanban:merge-task-worktree` | handle | `src/main/index.js:1:5546271` | 1 |
| `kanban:move-task` | handle | `src/main/index.js:1:5540973` | 1 |
| `kanban:refresh-task-diff` | handle | `src/main/index.js:1:5544803` | 1 |
| `kanban:refresh-task-worktree` | handle | `src/main/index.js:1:5545067` | 1 |
| `kanban:reorder-columns` | handle | `src/main/index.js:1:5539529` | 1 |
| `kanban:reorder-tasks` | handle | `src/main/index.js:1:5541299` | 1 |
| `kanban:request-task-review` | handle | `src/main/index.js:1:5545788` | 1 |
| `kanban:start-task-execution` | handle | `src/main/index.js:1:5542020` | 1 |
| `kanban:update-board` | handle | `src/main/index.js:1:5538386` | 1 |
| `kanban:update-column` | handle | `src/main/index.js:1:5539222` | 1 |
| `kanban:update-task` | handle | `src/main/index.js:1:5540607` | 1 |

### `butler:`（27）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `butler:clear-all` | handle | `src/main/index.js:11:30067` | 1 |
| `butler:float-close` | handle | `src/main/index.js:11:40638` | 1 |
| `butler:float-is-open` | handle | `src/main/index.js:11:40734` | 1 |
| `butler:float-move` | handle | `src/main/index.js:11:40820` | 1 |
| `butler:float-open` | handle | `src/main/index.js:11:40544` | 1 |
| `butler:float-resize` | handle | `src/main/index.js:11:40940` | 1 |
| `butler:float-set-ignore-mouse` | handle | `src/main/index.js:11:41056` | 1 |
| `butler:get-config` | handle | `src/main/index.js:11:27627` | 1 |
| `butler:get-context` | handle | `src/main/index.js:11:29465` | 1 |
| `butler:get-decision-detail` | handle | `src/main/index.js:11:28592` | 1 |
| `butler:get-decision-history` | handle | `src/main/index.js:11:28380` | 1 |
| `butler:get-decisions` | handle | `src/main/index.js:11:28196` | 1 |
| `butler:get-interventions` | handle | `src/main/index.js:11:29660` | 1 |
| `butler:get-overview` | handle | `src/main/index.js:11:28009` | 1 |
| `butler:get-persona` | handle | `src/main/index.js:11:29018` | 1 |
| `butler:get-status` | handle | `src/main/index.js:11:27451` | 1 |
| `butler:open-memory-folder` | handle | `src/main/index.js:11:41320` | 1 |
| `butler:quick-action` | handle | `src/main/index.js:11:30862` | 1 |
| `butler:resolve` | handle | `src/main/index.js:11:29857` | 1 |
| `butler:respond` | handle | `src/main/index.js:11:28795` | 1 |
| `butler:set-persona` | handle | `src/main/index.js:11:29233` | 1 |
| `butler:start` | handle | `src/main/index.js:11:27085` | 1 |
| `butler:stop` | handle | `src/main/index.js:11:27269` | 1 |
| `butler:toast-mute` | handle | `src/main/index.js:11:30271` | 1 |
| `butler:toast-mutes-clear` | handle | `src/main/index.js:11:30660` | 1 |
| `butler:toast-mutes-list` | handle | `src/main/index.js:11:30470` | 1 |
| `butler:update-config` | handle | `src/main/index.js:11:27803` | 1 |

### `meeting:`（21）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `meeting:close-window` | handle | `src/main/index.js:11:58174` | 1 |
| `meeting:create-room` | handle | `src/main/index.js:11:74831` | 1 |
| `meeting:disable-camera` | handle | `src/main/index.js:11:78460` | 1 |
| `meeting:disable-mic` | handle | `src/main/index.js:11:77732` | 1 |
| `meeting:enable-camera` | handle | `src/main/index.js:11:78018` | 1 |
| `meeting:enable-mic` | handle | `src/main/index.js:11:77448` | 1 |
| `meeting:end-room` | handle | `src/main/index.js:11:77066` | 1 |
| `meeting:get-gateway-port` | handle | `src/main/index.js:11:81714` | 1 |
| `meeting:get-state` | handle | `src/main/index.js:11:80357` | 1 |
| `meeting:join-room` | handle | `src/main/index.js:11:75784` | 1 |
| `meeting:leave-room` | handle | `src/main/index.js:11:76749` | 1 |
| `meeting:list-screen-sources` | handle | `src/main/index.js:11:80707` | 1 |
| `meeting:maximize-window` | handle | `src/main/index.js:11:58368` | 1 |
| `meeting:minimize-window` | handle | `src/main/index.js:11:58268` | 1 |
| `meeting:open-window` | handle | `src/main/index.js:11:58082` | 1 |
| `meeting:refresh-media-token` | handle | `src/main/index.js:11:81382` | 1 |
| `meeting:request-takeover-share` | handle | `src/main/index.js:11:79482` | 1 |
| `meeting:set-devices` | handle | `src/main/index.js:11:81082` | 1 |
| `meeting:start-screen-share` | handle | `src/main/index.js:11:78752` | 1 |
| `meeting:stop-screen-share` | handle | `src/main/index.js:11:79185` | 1 |
| `meeting:transfer-host` | handle | `src/main/index.js:11:79899` | 1 |

### `skill:`（21）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `skill:create` | handle | `src/main/index.js:1:5594484` | 1 |
| `skill:createLearned` | handle | `src/main/index.js:1:5595540` | 1 |
| `skill:delete` | handle | `src/main/index.js:1:5594968` | 1 |
| `skill:execute` | handle | `src/main/index.js:1:5596925` | 1 |
| `skill:get` | handle | `src/main/index.js:1:5594174` | 1 |
| `skill:get-all` | handle | `src/main/index.js:1:5592886` | 1 |
| `skill:get-by-command` | handle | `src/main/index.js:1:5596664` | 1 |
| `skill:import-local` | handle | `src/main/index.js:1:5598479` | 1 |
| `skill:import-local-dir` | handle | `src/main/index.js:1:5600532` | 1 |
| `skill:import-skill-dir` | handle | `src/main/index.js:1:5602377` | 1 |
| `skill:import-url` | handle | `src/main/index.js:1:5617965` | 1 |
| `skill:install-from-registry` | handle | `src/main/index.js:1:5619916` | 1 |
| `skill:install-package` | handle | `src/main/index.js:1:5604931` | 1 |
| `skill:list-builtin` | handle | `src/main/index.js:1:5593340` | 1 |
| `skill:npm-install` | handle | `src/main/index.js:1:5603315` | 1 |
| `skill:npm-preview` | handle | `src/main/index.js:1:5603082` | 1 |
| `skill:preview-url` | handle | `src/main/index.js:1:5619523` | 1 |
| `skill:reinstall-builtin` | handle | `src/main/index.js:1:5593590` | 1 |
| `skill:toggle` | handle | `src/main/index.js:1:5596402` | 1 |
| `skill:uninstall-package` | handle | `src/main/index.js:1:5605990` | 1 |
| `skill:update` | handle | `src/main/index.js:1:5594725` | 1 |

### `dev:`（20）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `dev:appearance:discard` | handle | `src/main/extensions/appearance.cjs:68:3` | 1 |
| `dev:appearance:get` | handle | `src/main/extensions/appearance.cjs:67:3` | 1 |
| `dev:appearance:import` | handle | `src/main/extensions/appearance.cjs:75:3` | 1 |
| `dev:appearance:save` | handle | `src/main/extensions/appearance.cjs:95:3` | 1 |
| `dev:chat-file:prepare` | handle | `src/main/extensions/chat-file-preview.cjs:33:3` | 1 |
| `dev:input-flow:cancel` | handle | `src/main/extensions/running-input.cjs:262:3` | 1 |
| `dev:input-flow:get` | handle | `src/main/extensions/running-input.cjs:274:3` | 1 |
| `dev:input-flow:resolve` | handle | `src/main/extensions/running-input.cjs:263:3` | 1 |
| `dev:input-flow:retry` | handle | `src/main/extensions/running-input.cjs:280:3` | 1 |
| `dev:pet:discard` | handle | `src/main/extensions/pet-persona.cjs:96:3` | 1 |
| `dev:pet:import` | handle | `src/main/extensions/pet-persona.cjs:75:3` | 1 |
| `dev:request-summary` | handle | `src/main/extensions/request-diagnostics.cjs:81:30` | 1 |
| `dev:runtime-info` | handle | `src/main/extensions/runtime-info.cjs:3:3` | 1 |
| `dev:startup:begin-launch` | handle | `src/main/extensions/startup-window.cjs:65:3` | 1 |
| `dev:startup:complete-launch` | handle | `src/main/extensions/startup-window.cjs:66:3` | 1 |
| `dev:startup:get` | handle | `src/main/extensions/startup-screen.cjs:49:2` | 1 |
| `dev:startup:import-audio` | handle | `src/main/extensions/startup-screen.cjs:51:2` | 1 |
| `dev:startup:launch-context` | handle | `src/main/extensions/startup-window.cjs:64:3` | 1 |
| `dev:startup:remove-audio` | handle | `src/main/extensions/startup-screen.cjs:65:2` | 1 |
| `dev:startup:save` | handle | `src/main/extensions/startup-screen.cjs:50:2` | 1 |

### `knowledge:`（20）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `knowledge:doc:create` | handle | `src/main/index.js:11:101177` | 1 |
| `knowledge:doc:delete` | handle | `src/main/index.js:11:101587` | 1 |
| `knowledge:doc:import` | handle | `src/main/index.js:11:101861` | 1 |
| `knowledge:doc:list` | handle | `src/main/index.js:11:100894` | 1 |
| `knowledge:doc:pick-files` | handle | `src/main/index.js:11:102029` | 1 |
| `knowledge:doc:read` | handle | `src/main/index.js:11:101041` | 1 |
| `knowledge:doc:rename` | handle | `src/main/index.js:11:101455` | 1 |
| `knowledge:doc:restore` | handle | `src/main/index.js:11:101727` | 1 |
| `knowledge:doc:write` | handle | `src/main/index.js:11:101317` | 1 |
| `knowledge:library:create` | handle | `src/main/index.js:11:100450` | 1 |
| `knowledge:library:delete` | handle | `src/main/index.js:11:100746` | 1 |
| `knowledge:library:list` | handle | `src/main/index.js:11:100289` | 1 |
| `knowledge:library:update` | handle | `src/main/index.js:11:100598` | 1 |
| `knowledge:proposal:confirm` | handle | `src/main/index.js:11:103832` | 1 |
| `knowledge:proposal:create` | handle | `src/main/index.js:11:103377` | 1 |
| `knowledge:proposal:list` | handle | `src/main/index.js:11:103689` | 1 |
| `knowledge:proposal:reject` | handle | `src/main/index.js:11:103976` | 1 |
| `knowledge:repo:scan` | handle | `src/main/index.js:11:102874` | 1 |
| `knowledge:repo:sync` | handle | `src/main/index.js:11:103131` | 1 |
| `knowledge:resolve-context` | handle | `src/main/index.js:11:102637` | 1 |

### `auth:`（19）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `auth:change-password` | handle | `src/main/index.js:11:8129` | 1 |
| `auth:clear-saved-password` | handle | `src/main/index.js:11:8999` | 1 |
| `auth:forgot-password` | handle | `src/main/index.js:11:7945` | 1 |
| `auth:get-plan` | handle | `src/main/index.js:11:7803` | 1 |
| `auth:get-promotion-status` | handle | `src/main/index.js:11:8301` | 1 |
| `auth:get-saved-credentials` | handle | `src/main/index.js:11:8818` | 1 |
| `auth:get-telemetry-enabled` | handle | `src/main/index.js:11:9166` | 1 |
| `auth:get-user` | handle | `src/main/index.js:11:7261` | 1 |
| `auth:login-email` | handle | `src/main/index.js:11:7575` | 1 |
| `auth:login-oauth` | handle | `src/main/index.js:11:7664` | 1 |
| `auth:logout` | handle | `src/main/index.js:11:7745` | 1 |
| `auth:refresh-user` | handle | `src/main/index.js:11:7326` | 1 |
| `auth:register` | handle | `src/main/index.js:11:7402` | 1 |
| `auth:resend-code` | handle | `src/main/index.js:11:7868` | 1 |
| `auth:reset-password` | handle | `src/main/index.js:11:8030` | 1 |
| `auth:save-credentials` | handle | `src/main/index.js:11:8904` | 1 |
| `auth:set-telemetry-enabled` | handle | `src/main/index.js:11:9330` | 1 |
| `auth:upgrade-plan` | handle | `src/main/index.js:11:8222` | 1 |
| `auth:verify-code` | handle | `src/main/index.js:11:7490` | 1 |

### `org:`（19）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `org:draft-deliverable` | handle | `src/main/index.js:1:3804301` | 1 |
| `org:draft-project-update` | handle | `src/main/index.js:1:3804973` | 1 |
| `org:draft-weekly-report` | handle | `src/main/index.js:1:3805270` | 1 |
| `org:drive-download` | handle | `src/main/index.js:1:3802464` | 1 |
| `org:drive-upload` | handle | `src/main/index.js:1:3801546` | 1 |
| `org:get-access-log` | handle | `src/main/index.js:1:3792985` | 1 |
| `org:get-features` | handle | `src/main/index.js:1:3791145` | 1 |
| `org:get-machine-id` | handle | `src/main/index.js:1:3792911` | 1 |
| `org:inbox-sync` | handle | `src/main/index.js:1:3792752` | 1 |
| `org:publish-dir` | handle | `src/main/index.js:1:3791707` | 1 |
| `org:push-accept` | handle | `src/main/index.js:1:3810501` | 1 |
| `org:push-create` | handle | `src/main/index.js:1:3808656` | 1 |
| `org:push-reject` | handle | `src/main/index.js:1:3812541` | 1 |
| `org:push-retry` | handle | `src/main/index.js:1:3813070` | 1 |
| `org:remote-request` | handle | `src/main/index.js:1:3792281` | 1 |
| `org:request` | handle | `src/main/index.js:1:3791389` | 1 |
| `org:revoke-dir` | handle | `src/main/index.js:1:3792175` | 1 |
| `org:task-session-start` | handle | `src/main/index.js:1:3807325` | 1 |
| `org:task-sessions` | handle | `src/main/index.js:1:3808263` | 1 |

### `recorder:`（19）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `recorder:cloud-pull` | handle | `src/main/index.js:11:97700` | 1 |
| `recorder:day-generate` | handle | `src/main/index.js:11:98680` | 1 |
| `recorder:day-get` | handle | `src/main/index.js:11:98602` | 1 |
| `recorder:get` | handle | `src/main/index.js:11:96637` | 1 |
| `recorder:get-settings` | handle | `src/main/index.js:11:96708` | 1 |
| `recorder:import` | handle | `src/main/index.js:11:97156` | 1 |
| `recorder:import-paths` | handle | `src/main/index.js:11:97059` | 1 |
| `recorder:list` | handle | `src/main/index.js:11:96574` | 1 |
| `recorder:live-connect` | handle | `src/main/index.js:11:98156` | 1 |
| `recorder:live-list-ports` | handle | `src/main/index.js:11:98077` | 1 |
| `recorder:live-status` | handle | `src/main/index.js:11:98530` | 1 |
| `recorder:live-stop` | handle | `src/main/index.js:11:98342` | 1 |
| `recorder:reextract` | handle | `src/main/index.js:11:97617` | 1 |
| `recorder:retranscribe` | handle | `src/main/index.js:11:97528` | 1 |
| `recorder:set-settings` | handle | `src/main/index.js:11:96786` | 1 |
| `recorder:voice-enroll` | handle | `src/main/index.js:11:98846` | 1 |
| `recorder:voice-status` | handle | `src/main/index.js:11:98768` | 1 |
| `recorder:watch-get` | handle | `src/main/index.js:11:96874` | 1 |
| `recorder:watch-set` | handle | `src/main/index.js:11:96961` | 1 |

### `file-manager:`（18）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `file-manager:create-dir` | handle | `src/main/index.js:1:3382332` | 1 |
| `file-manager:create-file` | handle | `src/main/index.js:1:3381645` | 1 |
| `file-manager:delete` | handle | `src/main/index.js:1:3383653` | 1 |
| `file-manager:get-file-diff` | handle | `src/main/index.js:1:3387039` | 1 |
| `file-manager:get-session-files` | handle | `src/main/index.js:1:3379845` | 1 |
| `file-manager:html-preview-url` | handle | `src/main/index.js:1:3372710` | 1 |
| `file-manager:list-dir` | handle | `src/main/index.js:1:3373107` | 1 |
| `file-manager:list-project-files` | handle | `src/main/index.js:1:3379950` | 1 |
| `file-manager:open-in-terminal` | handle | `src/main/index.js:1:3384794` | 1 |
| `file-manager:open-path` | handle | `src/main/index.js:1:3374299` | 1 |
| `file-manager:read-file` | handle | `src/main/index.js:1:3374814` | 1 |
| `file-manager:rename` | handle | `src/main/index.js:1:3382937` | 1 |
| `file-manager:replace-in-files` | handle | `src/main/index.js:1:3389236` | 1 |
| `file-manager:search-in-files` | handle | `src/main/index.js:1:3388788` | 1 |
| `file-manager:show-in-folder` | handle | `src/main/index.js:1:3384331` | 1 |
| `file-manager:unwatch-dir` | handle | `src/main/index.js:1:3378820` | 1 |
| `file-manager:watch-dir` | handle | `src/main/index.js:1:3377648` | 1 |
| `file-manager:write-file` | handle | `src/main/index.js:1:3379309` | 1 |

### `git:`（18）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `git:commit` | handle | `src/main/index.js:1:5568115` | 1 |
| `git:detect-main-branch` | handle | `src/main/index.js:1:5565757` | 1 |
| `git:discard` | handle | `src/main/index.js:1:5567613` | 1 |
| `git:get-branches` | handle | `src/main/index.js:1:5565350` | 1 |
| `git:get-commit-files` | handle | `src/main/index.js:1:5568940` | 1 |
| `git:get-current-branch` | handle | `src/main/index.js:1:5565544` | 1 |
| `git:get-file-diff` | handle | `src/main/index.js:1:5566937` | 1 |
| `git:get-log` | handle | `src/main/index.js:1:5568486` | 1 |
| `git:get-remote-status` | handle | `src/main/index.js:1:5568673` | 1 |
| `git:get-repo-root` | handle | `src/main/index.js:1:5565970` | 1 |
| `git:get-status` | handle | `src/main/index.js:1:5566590` | 1 |
| `git:is-dirty` | handle | `src/main/index.js:1:5566287` | 1 |
| `git:is-repo` | handle | `src/main/index.js:1:5565221` | 1 |
| `git:pull` | handle | `src/main/index.js:1:5568338` | 1 |
| `git:push` | handle | `src/main/index.js:1:5568412` | 1 |
| `git:stage` | handle | `src/main/index.js:1:5567157` | 1 |
| `git:stage-all` | handle | `src/main/index.js:1:5567895` | 1 |
| `git:unstage` | handle | `src/main/index.js:1:5567383` | 1 |

### `butler-memory:`（16）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `butler-memory:archive` | handle | `src/main/index.js:11:34769` | 1 |
| `butler-memory:compress` | handle | `src/main/index.js:11:37763` | 1 |
| `butler-memory:confirm` | handle | `src/main/index.js:11:38276` | 1 |
| `butler-memory:delete` | handle | `src/main/index.js:11:34566` | 1 |
| `butler-memory:disable-session-injection` | handle | `src/main/index.js:11:38739` | 1 |
| `butler-memory:embedding-reindex` | handle | `src/main/index.js:11:39721` | 1 |
| `butler-memory:embedding-status` | handle | `src/main/index.js:11:39536` | 1 |
| `butler-memory:embedding-test` | handle | `src/main/index.js:11:38974` | 1 |
| `butler-memory:get-projects` | handle | `src/main/index.js:11:37570` | 1 |
| `butler-memory:get-relations` | handle | `src/main/index.js:11:35275` | 1 |
| `butler-memory:get-stats` | handle | `src/main/index.js:11:36562` | 1 |
| `butler-memory:injection-status` | handle | `src/main/index.js:11:38525` | 1 |
| `butler-memory:list` | handle | `src/main/index.js:11:31067` | 1 |
| `butler-memory:reset-decay` | handle | `src/main/index.js:11:38020` | 1 |
| `butler-memory:restore` | handle | `src/main/index.js:11:35026` | 1 |
| `butler-memory:search-semantic` | handle | `src/main/index.js:11:31779` | 1 |

### `telegram:`（13）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `telegram:add-ai-provider` | handle | `src/main/index.js:1:5557906` | 1 |
| `telegram:add-allowed-user` | handle | `src/main/index.js:1:5559801` | 1 |
| `telegram:delete-ai-provider` | handle | `src/main/index.js:1:5558629` | 1 |
| `telegram:get-ai-providers` | handle | `src/main/index.js:1:5557763` | 1 |
| `telegram:get-allowed-users` | handle | `src/main/index.js:1:5559653` | 1 |
| `telegram:get-api-logs` | handle | `src/main/index.js:1:5560245` | 1 |
| `telegram:get-config` | handle | `src/main/index.js:1:5556815` | 1 |
| `telegram:get-status` | handle | `src/main/index.js:1:5557388` | 1 |
| `telegram:remove-allowed-user` | handle | `src/main/index.js:1:5560032` | 1 |
| `telegram:restart` | handle | `src/main/index.js:1:5557470` | 1 |
| `telegram:test-ai-provider` | handle | `src/main/index.js:1:5558840` | 1 |
| `telegram:update-ai-provider` | handle | `src/main/index.js:1:5558312` | 1 |
| `telegram:update-config` | handle | `src/main/index.js:1:5557008` | 1 |

### `expert:`（12）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `expert:archive` | handle | `src/main/index.js:1:5582481` | 1 |
| `expert:create` | handle | `src/main/index.js:1:5582126` | 1 |
| `expert:find-private-chat` | handle | `src/main/index.js:1:5584016` | 1 |
| `expert:get` | handle | `src/main/index.js:1:5582303` | 1 |
| `expert:link-session` | handle | `src/main/index.js:1:5582571` | 1 |
| `expert:list` | handle | `src/main/index.js:1:5582214` | 1 |
| `expert:list-for-session` | handle | `src/main/index.js:1:5582657` | 1 |
| `expert:record-invitations` | handle | `src/main/index.js:1:5582826` | 1 |
| `expert:remove-invitation` | handle | `src/main/index.js:1:5583002` | 1 |
| `expert:start-private-chat` | handle | `src/main/index.js:1:5584204` | 1 |
| `expert:update` | handle | `src/main/index.js:1:5582385` | 1 |
| `expert:update-invitation-runtime` | handle | `src/main/index.js:1:5583228` | 1 |

### `quick-action:`（11）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `quick-action:create` | handle | `src/main/index.js:1:3819316` | 1 |
| `quick-action:delete` | handle | `src/main/index.js:1:3819828` | 1 |
| `quick-action:exec-builtin` | handle | `src/main/index.js:1:3823225` | 1 |
| `quick-action:exec-shell` | handle | `src/main/index.js:1:3820385` | 1 |
| `quick-action:get-all` | handle | `src/main/index.js:1:3818791` | 1 |
| `quick-action:get-builtin-templates` | handle | `src/main/index.js:1:3823125` | 1 |
| `quick-action:get-by-scope` | handle | `src/main/index.js:1:3819038` | 1 |
| `quick-action:reorder` | handle | `src/main/index.js:1:3820132` | 1 |
| `quick-action:shell-kill` | handle | `src/main/index.js:1:3822721` | 1 |
| `quick-action:shell-stdin` | handle | `src/main/index.js:1:3822406` | 1 |
| `quick-action:update` | handle | `src/main/index.js:1:3819571` | 1 |

### `registry:`（11）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `registry:classify-skills-sh` | handle | `src/main/index.js:1:5632473` | 1 |
| `registry:fetch-market-mcps` | handle | `src/main/index.js:1:5624306` | 1 |
| `registry:fetch-mcps` | handle | `src/main/index.js:1:5615290` | 1 |
| `registry:fetch-skills` | handle | `src/main/index.js:1:5615986` | 1 |
| `registry:fetch-skills-sh` | handle | `src/main/index.js:1:5630164` | 1 |
| `registry:fetch-skillssh-leaderboard` | handle | `src/main/index.js:1:5629985` | 1 |
| `registry:force-refresh` | handle | `src/main/index.js:1:5616955` | 1 |
| `registry:get-skill-detail` | handle | `src/main/index.js:1:5632096` | 1 |
| `registry:install-mcp` | handle | `src/main/index.js:1:5629697` | 1 |
| `registry:install-skills-sh` | handle | `src/main/index.js:1:5632838` | 1 |
| `registry:list-skill-repos` | handle | `src/main/index.js:1:5629921` | 1 |

### `workflow:`（11）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `workflow:approve-step` | handle | `src/main/index.js:1:5531470` | 1 |
| `workflow:complete-step` | handle | `src/main/index.js:1:5531710` | 1 |
| `workflow:delete` | handle | `src/main/index.js:1:5533918` | 1 |
| `workflow:generate-from-goal` | handle | `src/main/index.js:1:5534101` | 1 |
| `workflow:get` | handle | `src/main/index.js:1:5532897` | 1 |
| `workflow:list` | handle | `src/main/index.js:1:5532693` | 1 |
| `workflow:list-versions` | handle | `src/main/index.js:1:5533412` | 1 |
| `workflow:restore-version` | handle | `src/main/index.js:1:5533638` | 1 |
| `workflow:save` | handle | `src/main/index.js:1:5531933` | 1 |
| `workflow:start` | handle | `src/main/index.js:1:5531132` | 1 |
| `workflow:update` | handle | `src/main/index.js:1:5533146` | 1 |

### `creative-canvas:`（10）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `creative-canvas:asset-delete` | handle | `src/main/index.js:11:61056` | 1 |
| `creative-canvas:asset-export` | handle | `src/main/index.js:11:60104` | 1 |
| `creative-canvas:asset-import` | handle | `src/main/index.js:11:59947` | 1 |
| `creative-canvas:asset-list` | handle | `src/main/index.js:11:59781` | 1 |
| `creative-canvas:channel-list` | handle | `src/main/index.js:11:59036` | 1 |
| `creative-canvas:provider-list` | handle | `src/main/index.js:11:58886` | 1 |
| `creative-canvas:task-cancel` | handle | `src/main/index.js:11:59614` | 1 |
| `creative-canvas:task-create` | handle | `src/main/index.js:11:59184` | 1 |
| `creative-canvas:task-get` | handle | `src/main/index.js:11:59325` | 1 |
| `creative-canvas:task-list` | handle | `src/main/index.js:11:59486` | 1 |

### `mcp:`（10）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `mcp:create` | handle | `src/main/index.js:1:5585593` | 1 |
| `mcp:delete` | handle | `src/main/index.js:1:5586185` | 1 |
| `mcp:get` | handle | `src/main/index.js:1:5585288` | 1 |
| `mcp:get-all` | handle | `src/main/index.js:1:5584546` | 1 |
| `mcp:get-for-provider` | handle | `src/main/index.js:1:5586866` | 1 |
| `mcp:install` | handle | `src/main/index.js:1:5590499` | 1 |
| `mcp:list-tools` | handle | `src/main/index.js:1:5584772` | 1 |
| `mcp:test-connection` | handle | `src/main/index.js:1:5587141` | 1 |
| `mcp:toggle` | handle | `src/main/index.js:1:5586511` | 1 |
| `mcp:update` | handle | `src/main/index.js:1:5585915` | 1 |

### `role-preset:`（10）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `role-preset:archive` | handle | `src/main/index.js:1:5309178` | 1 |
| `role-preset:clone` | handle | `src/main/index.js:1:5309088` | 1 |
| `role-preset:create` | handle | `src/main/index.js:1:5308920` | 1 |
| `role-preset:delete` | handle | `src/main/index.js:1:5309260` | 1 |
| `role-preset:get` | handle | `src/main/index.js:1:5308846` | 1 |
| `role-preset:list` | handle | `src/main/index.js:1:5308766` | 1 |
| `role-preset:list-memory-entries` | handle | `src/main/index.js:1:5310596` | 1 |
| `role-preset:list-private-sessions` | handle | `src/main/index.js:1:5309343` | 1 |
| `role-preset:search` | handle | `src/main/index.js:1:5308682` | 1 |
| `role-preset:update` | handle | `src/main/index.js:1:5309000` | 1 |

### `voice:`（10）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `voice:local-whisper-env-status` | handle | `src/main/index.js:1:3522913` | 1 |
| `voice:local-whisper-status` | handle | `src/main/index.js:1:3521030` | 1 |
| `voice:models:control` | handle | `src/main/index.js:1:3517732` | 1 |
| `voice:polish` | handle | `src/main/index.js:1:3521624` | 1 |
| `voice:stream:chunk` | on | `src/main/index.js:1:3519724` | 1 |
| `voice:stream:start` | handle | `src/main/index.js:1:3518623` | 1 |
| `voice:stream:stop` | handle | `src/main/index.js:1:3520399` | 1 |
| `voice:transcribe` | handle | `src/main/index.js:1:3521538` | 1 |
| `voice:tts:synthesize` | handle | `src/main/index.js:1:3518132` | 1 |
| `voice:wake:control` | handle | `src/main/index.js:31:10796600` | 1 |

### `worktree:`（10）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `worktree:check-merge` | handle | `src/main/index.js:1:5570083` | 1 |
| `worktree:create` | handle | `src/main/index.js:1:5569153` | 1 |
| `worktree:diff-summary` | handle | `src/main/index.js:1:5571372` | 1 |
| `worktree:file-diff` | handle | `src/main/index.js:1:5571715` | 1 |
| `worktree:lifecycle` | handle | `src/main/index.js:1:5569871` | 1 |
| `worktree:list` | handle | `src/main/index.js:1:5569681` | 1 |
| `worktree:live-diff-summary` | handle | `src/main/index.js:1:5571953` | 1 |
| `worktree:live-file-diff` | handle | `src/main/index.js:1:5572318` | 1 |
| `worktree:merge` | handle | `src/main/index.js:1:5570363` | 1 |
| `worktree:remove` | handle | `src/main/index.js:1:5569399` | 1 |

### `wecom:`（9）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `wecom:add-allowed-user` | handle | `src/main/index.js:1:5563076` | 1 |
| `wecom:get-allowed-users` | handle | `src/main/index.js:1:5562939` | 1 |
| `wecom:get-api-logs` | handle | `src/main/index.js:1:5563500` | 1 |
| `wecom:get-config` | handle | `src/main/index.js:1:5562024` | 1 |
| `wecom:get-status` | handle | `src/main/index.js:1:5562576` | 1 |
| `wecom:remove-allowed-user` | handle | `src/main/index.js:1:5563293` | 1 |
| `wecom:restart` | handle | `src/main/index.js:1:5562655` | 1 |
| `wecom:test-relay-connection` | handle | `src/main/index.js:1:5563634` | 1 |
| `wecom:update-config` | handle | `src/main/index.js:1:5562208` | 1 |

### `workspace:`（9）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `workspace:create` | handle | `src/main/index.js:1:5577104` | 1 |
| `workspace:delete` | handle | `src/main/index.js:1:5578580` | 1 |
| `workspace:get` | handle | `src/main/index.js:1:5576913` | 1 |
| `workspace:import-vscode` | handle | `src/main/index.js:1:5579562` | 1 |
| `workspace:list` | handle | `src/main/index.js:1:5576734` | 1 |
| `workspace:list-open-windows` | handle | `src/main/index.js:11:61398` | 1 |
| `workspace:open-window` | handle | `src/main/index.js:11:61294` | 1 |
| `workspace:scan-repos` | handle | `src/main/index.js:1:5578916` | 1 |
| `workspace:update` | handle | `src/main/index.js:1:5577902` | 1 |

### `prototype:`（8）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `prototype:addIteration` | handle | `src/main/index.js:11:49266` | 1 |
| `prototype:getIterations` | handle | `src/main/index.js:11:49394` | 1 |
| `prototype:getProjectDetail` | handle | `src/main/index.js:11:49132` | 1 |
| `prototype:incrementIterationCount` | handle | `src/main/index.js:11:49685` | 1 |
| `prototype:open-window` | handle | `src/main/index.js:11:47795` | 1 |
| `prototype:setPrimarySession` | handle | `src/main/index.js:11:48977` | 1 |
| `prototype:touchLastActiveAt` | handle | `src/main/index.js:11:49827` | 1 |
| `prototype:updateContextSummary` | handle | `src/main/index.js:11:49524` | 1 |

### `prototype-project:`（8）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `prototype-project:create` | handle | `src/main/index.js:11:48136` | 1 |
| `prototype-project:delete` | handle | `src/main/index.js:11:48419` | 1 |
| `prototype-project:get` | handle | `src/main/index.js:11:48022` | 1 |
| `prototype-project:get-all` | handle | `src/main/index.js:11:47915` | 1 |
| `prototype-project:get-by-session` | handle | `src/main/index.js:11:48704` | 1 |
| `prototype-project:get-sessions` | handle | `src/main/index.js:11:48841` | 1 |
| `prototype-project:link-session` | handle | `src/main/index.js:11:48552` | 1 |
| `prototype-project:update` | handle | `src/main/index.js:11:48278` | 1 |

### `relay:`（8）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `relay:connect` | handle | `src/main/index.js:11:71607` | 1 |
| `relay:disconnect` | handle | `src/main/index.js:11:71916` | 1 |
| `relay:get-config` | handle | `src/main/index.js:11:73327` | 1 |
| `relay:get-qr-url` | handle | `src/main/index.js:11:72823` | 1 |
| `relay:get-status` | handle | `src/main/index.js:11:72206` | 1 |
| `relay:list-devices` | handle | `src/main/index.js:11:73485` | 1 |
| `relay:remote-request` | handle | `src/main/index.js:11:73982` | 1 |
| `relay:update-config` | handle | `src/main/index.js:11:72556` | 1 |

### `session-chat:`（8）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `session-chat:close-window` | handle | `src/main/index.js:11:68427` | 1 |
| `session-chat:get-always-on-top` | handle | `src/main/index.js:11:68995` | 1 |
| `session-chat:is-maximized` | handle | `src/main/index.js:11:69145` | 1 |
| `session-chat:list-open-windows` | handle | `src/main/index.js:11:69288` | 1 |
| `session-chat:maximize-window` | handle | `src/main/index.js:11:68703` | 1 |
| `session-chat:minimize-window` | handle | `src/main/index.js:11:68562` | 1 |
| `session-chat:open-window` | handle | `src/main/index.js:11:68312` | 1 |
| `session-chat:set-always-on-top` | handle | `src/main/index.js:11:68844` | 1 |

### `team-template:`（8）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `team-template:archive` | handle | `src/main/index.js:1:5315784` | 1 |
| `team-template:clone` | handle | `src/main/index.js:1:5315692` | 1 |
| `team-template:create` | handle | `src/main/index.js:1:5315520` | 1 |
| `team-template:get` | handle | `src/main/index.js:1:5315444` | 1 |
| `team-template:list` | handle | `src/main/index.js:1:5315362` | 1 |
| `team-template:search` | handle | `src/main/index.js:1:5315276` | 1 |
| `team-template:set-favorite` | handle | `src/main/index.js:1:5315868` | 1 |
| `team-template:update` | handle | `src/main/index.js:1:5315602` | 1 |

### `feishu:`（7）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `feishu:add-allowed-user` | handle | `src/main/index.js:1:5561529` | 1 |
| `feishu:get-allowed-users` | handle | `src/main/index.js:1:5561390` | 1 |
| `feishu:get-config` | handle | `src/main/index.js:1:5560464` | 1 |
| `feishu:get-status` | handle | `src/main/index.js:1:5561023` | 1 |
| `feishu:remove-allowed-user` | handle | `src/main/index.js:1:5561748` | 1 |
| `feishu:restart` | handle | `src/main/index.js:1:5561103` | 1 |
| `feishu:update-config` | handle | `src/main/index.js:1:5560651` | 1 |

### `office:`（7）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `office:close-window` | handle | `src/main/index.js:11:56921` | 1 |
| `office:generate` | handle | `src/main/index.js:11:104163` | 1 |
| `office:maximize-window` | handle | `src/main/index.js:11:57216` | 1 |
| `office:minimize-window` | handle | `src/main/index.js:11:57117` | 1 |
| `office:open-window` | handle | `src/main/index.js:11:56820` | 1 |
| `office:sync-instance` | handle | `src/main/index.js:11:57315` | 1 |
| `office:toggle-fullscreen` | handle | `src/main/index.js:11:57014` | 1 |

### `relay-template:`（7）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `relay-template:create` | handle | `src/main/index.js:1:5555899` | 1 |
| `relay-template:delete` | handle | `src/main/index.js:1:5556433` | 1 |
| `relay-template:get` | handle | `src/main/index.js:1:5555636` | 1 |
| `relay-template:get-all` | handle | `src/main/index.js:1:5555101` | 1 |
| `relay-template:get-all-admin` | handle | `src/main/index.js:1:5555360` | 1 |
| `relay-template:sync` | handle | `src/main/index.js:1:5554062` | 1 |
| `relay-template:update` | handle | `src/main/index.js:1:5556165` | 1 |

### `data-path:`（6）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `data-path:get` | handle | `src/main/index.js:1:3295000` | 1 |
| `data-path:migrate` | handle | `src/main/index.js:1:3295683` | 1 |
| `data-path:migration-status` | handle | `src/main/index.js:1:3295809` | 1 |
| `data-path:reset` | handle | `src/main/index.js:1:3295899` | 1 |
| `data-path:restart` | handle | `src/main/index.js:1:3296035` | 1 |
| `data-path:select-dir` | handle | `src/main/index.js:1:3295180` | 1 |

### `design-comment:`（6）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `design-comment:apply` | handle | `src/main/index.js:11:56006` | 1 |
| `design-comment:create` | handle | `src/main/index.js:11:55548` | 1 |
| `design-comment:delete` | handle | `src/main/index.js:11:55923` | 1 |
| `design-comment:dismiss` | handle | `src/main/index.js:11:56149` | 1 |
| `design-comment:list` | handle | `src/main/index.js:11:55677` | 1 |
| `design-comment:update` | handle | `src/main/index.js:11:55786` | 1 |

### `design-page:`（6）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `design-page:create` | handle | `src/main/index.js:11:50085` | 1 |
| `design-page:delete` | handle | `src/main/index.js:11:51271` | 1 |
| `design-page:ensure-thumbnail` | handle | `src/main/index.js:11:51801` | 1 |
| `design-page:get-all` | handle | `src/main/index.js:11:49957` | 1 |
| `design-page:reorder` | handle | `src/main/index.js:11:52426` | 1 |
| `design-page:update` | handle | `src/main/index.js:11:50722` | 1 |

### `imagePromptLibrary:`（6）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `imagePromptLibrary:getById` | handle | `src/main/index.js:11:46601` | 1 |
| `imagePromptLibrary:getMode` | handle | `src/main/index.js:11:46839` | 1 |
| `imagePromptLibrary:getStats` | handle | `src/main/index.js:11:46724` | 1 |
| `imagePromptLibrary:list` | handle | `src/main/index.js:11:46484` | 1 |
| `imagePromptLibrary:search` | handle | `src/main/index.js:11:46261` | 1 |
| `imagePromptLibrary:setMode` | handle | `src/main/index.js:11:46936` | 1 |

### `prototype-group:`（6）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `prototype-group:create` | handle | `src/main/index.js:11:52788` | 1 |
| `prototype-group:delete` | handle | `src/main/index.js:11:53095` | 1 |
| `prototype-group:get` | handle | `src/main/index.js:11:52678` | 1 |
| `prototype-group:list` | handle | `src/main/index.js:11:52570` | 1 |
| `prototype-group:reorder` | handle | `src/main/index.js:11:53307` | 1 |
| `prototype-group:update` | handle | `src/main/index.js:11:52958` | 1 |

### `pty:`（6）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `pty:create` | handle | `src/main/index.js:11:21930` | 1 |
| `pty:get-output` | handle | `src/main/index.js:11:22359` | 1 |
| `pty:get-shells` | handle | `src/main/index.js:11:22444` | 1 |
| `pty:kill` | handle | `src/main/index.js:11:22274` | 1 |
| `pty:resize` | handle | `src/main/index.js:11:22169` | 1 |
| `pty:write` | handle | `src/main/index.js:11:22074` | 1 |

### `remote:`（6）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `remote:generate-pair` | handle | `src/main/index.js:11:70797` | 1 |
| `remote:get-devices` | handle | `src/main/index.js:11:71047` | 1 |
| `remote:get-status` | handle | `src/main/index.js:11:70605` | 1 |
| `remote:revoke-device` | handle | `src/main/index.js:11:71310` | 1 |
| `remote:start` | handle | `src/main/index.js:11:69418` | 1 |
| `remote:stop` | handle | `src/main/index.js:11:70261` | 1 |

### `task:`（6）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `task:create` | handle | `src/main/index.js:1:5517555` | 1 |
| `task:create-from-expert-suggestion` | handle | `src/main/index.js:1:5519862` | 1 |
| `task:delete` | handle | `src/main/index.js:1:5523708` | 1 |
| `task:get-all` | handle | `src/main/index.js:1:5524849` | 1 |
| `task:start-session` | handle | `src/main/index.js:1:5525019` | 1 |
| `task:update` | handle | `src/main/index.js:1:5523335` | 1 |

### `app:`（5）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `app:check-elevated` | handle | `src/main/index.js:11:11552` | 1 |
| `app:get-always-on-top` | handle | `src/main/index.js:11:40321` | 1 |
| `app:quit` | handle | `src/main/index.js:1:3296147` | 1 |
| `app:relaunch-elevated` | handle | `src/main/index.js:11:10974` | 1 |
| `app:set-always-on-top` | handle | `src/main/index.js:11:40051` | 1 |

### `daily-report:`（5）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `daily-report:copy-poster` | handle | `src/main/index.js:11:88230` | 1 |
| `daily-report:generate-poster` | handle | `src/main/index.js:11:88383` | 1 |
| `daily-report:get` | handle | `src/main/index.js:11:86599` | 1 |
| `daily-report:push-now` | handle | `src/main/index.js:11:88485` | 1 |
| `daily-report:save-poster` | handle | `src/main/index.js:11:88082` | 1 |

### `feedback:`（5）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `feedback:add-comment` | handle | `src/main/index.js:11:15851` | 1 |
| `feedback:create` | handle | `src/main/index.js:11:15602` | 1 |
| `feedback:detail` | handle | `src/main/index.js:11:15766` | 1 |
| `feedback:list` | handle | `src/main/index.js:11:15684` | 1 |
| `feedback:upload-image` | handle | `src/main/index.js:11:15942` | 1 |

### `payment:`（5）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `payment:create-order` | handle | `src/main/index.js:11:8465` | 1 |
| `payment:get-config` | handle | `src/main/index.js:11:8385` | 1 |
| `payment:get-orders` | handle | `src/main/index.js:11:8649` | 1 |
| `payment:get-status` | handle | `src/main/index.js:11:8559` | 1 |
| `payment:redeem-code` | handle | `src/main/index.js:11:8729` | 1 |

### `screenshare:`（5）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `screenshare:close-window` | handle | `src/main/index.js:11:57594` | 1 |
| `screenshare:maximize-window` | handle | `src/main/index.js:11:57904` | 1 |
| `screenshare:minimize-window` | handle | `src/main/index.js:11:57800` | 1 |
| `screenshare:open-window` | handle | `src/main/index.js:11:57498` | 1 |
| `screenshare:toggle-fullscreen` | handle | `src/main/index.js:11:57692` | 1 |

### `screenshot:`（5）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `screenshot:editor-cancel` | on | `src/main/index.js:31:10315293` | 1 |
| `screenshot:editor-complete` | handle | `src/main/index.js:31:10314256` | 1 |
| `screenshot:editor-ready` | on | `src/main/index.js:31:10313697` | 1 |
| `screenshot:editor-save` | handle | `src/main/index.js:31:10315125` | 1 |
| `screenshot:start-editor` | handle | `src/main/index.js:31:10315473` | 1 |

### `shared-files:`（5）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `shared-files:get-config` | handle | `src/main/index.js:1:5572625` | 1 |
| `shared-files:pick-files` | handle | `src/main/index.js:1:5573456` | 1 |
| `shared-files:save-file` | handle | `src/main/index.js:1:5574213` | 1 |
| `shared-files:select-directory` | handle | `src/main/index.js:1:5572705` | 1 |
| `shared-files:set-enabled` | handle | `src/main/index.js:1:5573169` | 1 |

### `update:`（5）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `update:check` | handle | `src/main/index.js:11:6825` | 1 |
| `update:download` | handle | `src/main/index.js:11:6913` | 1 |
| `update:get-state` | handle | `src/main/index.js:11:6755` | 1 |
| `update:install` | handle | `src/main/index.js:11:6988` | 1 |
| `update:open-download-page` | handle | `src/main/index.js:11:7062` | 1 |

### `agent:`（4）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `agent:cancel` | handle | `src/main/index.js:1:5550543` | 1 |
| `agent:get-output` | handle | `src/main/index.js:1:5550847` | 1 |
| `agent:list` | handle | `src/main/index.js:1:5549757` | 1 |
| `agent:spawn` | handle | `src/main/index.js:1:5550011` | 1 |

### `custom-prompt:`（4）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `custom-prompt:delete` | handle | `src/main/index.js:11:45566` | 1 |
| `custom-prompt:get` | handle | `src/main/index.js:11:44173` | 1 |
| `custom-prompt:get-effective` | handle | `src/main/index.js:11:45921` | 1 |
| `custom-prompt:upsert` | handle | `src/main/index.js:11:44550` | 1 |

### `design-snapshot:`（4）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `design-snapshot:create` | handle | `src/main/index.js:11:54087` | 1 |
| `design-snapshot:diff` | handle | `src/main/index.js:11:55229` | 1 |
| `design-snapshot:list` | handle | `src/main/index.js:11:54330` | 1 |
| `design-snapshot:revert` | handle | `src/main/index.js:11:54436` | 1 |

### `dialog:`（4）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `dialog:select-directory` | handle | `src/main/index.js:1:2708920` | 1 |
| `dialog:select-file` | handle | `src/main/index.js:1:2709278` | 1 |
| `dialog:select-image` | handle | `src/main/index.js:1:2710786` | 1 |
| `dialog:select-media` | handle | `src/main/index.js:1:2709888` | 1 |

### `obsidian:`（4）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `obsidian:batch-export` | handle | `src/main/index.js:11:22977` | 1 |
| `obsidian:export-memories` | handle | `src/main/index.js:11:23221` | 1 |
| `obsidian:export-session` | handle | `src/main/index.js:11:22729` | 1 |
| `obsidian:select-vault` | handle | `src/main/index.js:11:23532` | 1 |

### `prompt-insert-template:`（4）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `prompt-insert-template:create` | handle | `src/main/index.js:11:43209` | 1 |
| `prompt-insert-template:delete` | handle | `src/main/index.js:11:43777` | 1 |
| `prompt-insert-template:get-all` | handle | `src/main/index.js:11:42934` | 1 |
| `prompt-insert-template:update` | handle | `src/main/index.js:11:43492` | 1 |

### `prototype-link:`（4）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `prototype-link:delete` | handle | `src/main/index.js:11:53691` | 1 |
| `prototype-link:list` | handle | `src/main/index.js:11:53446` | 1 |
| `prototype-link:touch` | handle | `src/main/index.js:11:53832` | 1 |
| `prototype-link:upsert` | handle | `src/main/index.js:11:53567` | 1 |

### `prototype-route:`（4）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `prototype-route:create` | handle | `src/main/index.js:11:56471` | 1 |
| `prototype-route:delete` | handle | `src/main/index.js:11:56647` | 1 |
| `prototype-route:get-all` | handle | `src/main/index.js:11:56386` | 1 |
| `prototype-route:update` | handle | `src/main/index.js:11:56555` | 1 |

### `summary:`（4）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `summary:generate-briefing` | handle | `src/main/index.js:1:2961420` | 1 |
| `summary:get-all` | handle | `src/main/index.js:1:2961001` | 1 |
| `summary:get-all-sessions` | handle | `src/main/index.js:1:2961209` | 1 |
| `summary:get-latest` | handle | `src/main/index.js:1:2960802` | 1 |

### `audit:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `audit:export-session` | handle | `src/main/index.js:11:99499` | 1 |
| `audit:list-sessions` | handle | `src/main/index.js:11:98960` | 1 |
| `audit:read-session` | handle | `src/main/index.js:11:99146` | 1 |

### `checkin:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `checkin:do` | handle | `src/main/index.js:11:10391` | 1 |
| `checkin:get-status` | handle | `src/main/index.js:11:10449` | 1 |
| `checkin:report-usage` | handle | `src/main/index.js:11:10524` | 1 |

### `clipboard:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `clipboard:read-text` | handle | `src/main/index.js:1:3300315` | 1 |
| `clipboard:write-image` | handle | `src/main/index.js:1:3297345` | 1 |
| `clipboard:write-text` | on | `src/main/index.js:1:3300399` | 1 |

### `config:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `config:export` | handle | `src/main/index.js:11:81936` | 1 |
| `config:import:apply` | handle | `src/main/index.js:11:83851` | 1 |
| `config:import:preview` | handle | `src/main/index.js:11:83004` | 1 |

### `directory:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `directory:get-recent` | handle | `src/main/index.js:1:2958457` | 1 |
| `directory:remove` | handle | `src/main/index.js:1:2958865` | 1 |
| `directory:toggle-pin` | handle | `src/main/index.js:1:2958667` | 1 |

### `expert-memory:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `expert-memory:link` | handle | `src/main/index.js:1:5583732` | 1 |
| `expert-memory:list-links` | handle | `src/main/index.js:1:5583816` | 1 |
| `expert-memory:resolve-scope` | handle | `src/main/index.js:1:5583915` | 1 |

### `expert-permission-profile:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `expert-permission-profile:get` | handle | `src/main/index.js:1:5583627` | 1 |
| `expert-permission-profile:list` | handle | `src/main/index.js:1:5583529` | 1 |
| `expert-permission-profile:upsert` | handle | `src/main/index.js:1:5583418` | 1 |

### `provider-quota:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `provider-quota:failover-now` | handle | `src/main/index.js:1:5553831` | 1 |
| `provider-quota:list` | handle | `src/main/index.js:1:5553655` | 1 |
| `provider-quota:retry-now` | handle | `src/main/index.js:1:5553726` | 1 |

### `rollback:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `rollback:apply` | handle | `src/main/index.js:1:5515525` | 1 |
| `rollback:dryRun` | handle | `src/main/index.js:1:5515055` | 1 |
| `rollback:redo` | handle | `src/main/index.js:1:5516396` | 1 |

### `startup:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `startup:getError` | handle | `src/main/index.js:31:10713336` | 1 |
| `startup:openLogFile` | handle | `src/main/index.js:31:10713602` | 1 |
| `startup:retry` | handle | `src/main/index.js:31:10713439` | 1 |

### `telemetry:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `telemetry:get-enabled` | handle | `src/main/index.js:11:9757` | 1 |
| `telemetry:set-enabled` | handle | `src/main/index.js:11:9829` | 1 |
| `telemetry:track` | handle | `src/main/index.js:11:10079` | 1 |

### `usage:`（3）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `usage:flush` | handle | `src/main/index.js:1:2960736` | 1 |
| `usage:get-history` | handle | `src/main/index.js:1:2960503` | 1 |
| `usage:get-summary` | handle | `src/main/index.js:1:2960168` | 1 |

### `db-maintenance:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `db-maintenance:migrate` | handle | `src/main/index.js:11:84690` | 1 |
| `db-maintenance:stats` | handle | `src/main/index.js:11:84390` | 1 |

### `log:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `log:get-recent` | handle | `src/main/index.js:1:3296229` | 1 |
| `log:open-file` | handle | `src/main/index.js:1:3296458` | 1 |

### `mission-control:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `mission-control:close-window` | handle | `src/main/index.js:11:68129` | 1 |
| `mission-control:open-window` | handle | `src/main/index.js:11:68019` | 1 |

### `quota:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `quota:consume` | handle | `src/main/index.js:11:12816` | 1 |
| `quota:exchange` | handle | `src/main/index.js:11:12689` | 1 |

### `settings:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `settings:get-all` | handle | `src/main/index.js:1:3292763` | 1 |
| `settings:update` | handle | `src/main/index.js:1:3292839` | 1 |

### `surface-window:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `surface-window:list` | handle | `src/main/index.js:11:61736` | 1 |
| `surface-window:open` | handle | `src/main/index.js:11:61563` | 1 |

### `system:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `system:open-external` | handle | `src/main/index.js:1:3296602` | 1 |
| `system:set-ipc-topics` | handle | `src/main/index.js:1:3293668` | 1 |

### `task-handover:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `task-handover:export` | handle | `src/main/index.js:1:5547271` | 1 |
| `task-handover:handover` | handle | `src/main/index.js:1:5548181` | 1 |

### `team-integration:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `team-integration:force-merge` | handle | `src/main/index.js:31:10644499` | 1 |
| `team-integration:land` | handle | `src/main/index.js:31:10643305` | 1 |

### `window:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `window:is-fullscreen` | handle | `src/main/index.js:1:3294368` | 1 |
| `window:set-fullscreen` | handle | `src/main/index.js:1:3294156` | 1 |

### `workflow-builder:`（2）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `workflow-builder:get-draft` | handle | `src/main/index.js:11:58536` | 1 |
| `workflow-builder:remove-draft` | handle | `src/main/index.js:11:58626` | 1 |

### `balance:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `balance:get` | handle | `src/main/index.js:11:10715` | 1 |

### `builtin-provider:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `builtin-provider:get-config` | handle | `src/main/index.js:11:10777` | 1 |

### `community:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `community:publish` | handle | `src/main/index.js:1:5611479` | 1 |

### `completion:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `completion:inline` | handle | `src/main/index.js:11:85234` | 1 |

### `deep-link:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `deep-link:handle` | handle | `src/main/index.js:1:5606369` | 1 |

### `environment:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `environment:check` | handle | `src/main/index.js:1:5575516` | 1 |

### `expert-store:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `expert-store:install` | handle | `src/main/index.js:1:5314250` | 1 |

### `folder-opener:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `folder-opener:open` | handle | `src/main/index.js:1:5581006` | 1 |

### `fs:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `fs:save-image-to-temp` | handle | `src/main/index.js:1:3300540` | 1 |

### `nvm:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `nvm:list-versions` | handle | `src/main/index.js:1:2959056` | 1 |

### `review:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `review:generate-handoff` | handle | `src/main/index.js:11:94677` | 1 |

### `scheduler:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `scheduler:ai-chat` | handle | `src/main/index.js:11:3171` | 1 |

### `search:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `search:logs` | handle | `src/main/index.js:1:2959969` | 1 |

### `shortcut:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `shortcut:save-keybindings` | handle | `src/main/index.js:1:3294500` | 1 |

### `team-assets:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `team-assets:seed` | handle | `src/main/index.js:1:5308608` | 1 |

### `theme:`（1）

| 通道 | 注册方式 | 首次出现 | 注册次数 |
|---|---|---|---|
| `theme:update-title-bar` | on | `src/main/index.js:31:10725607` | 1 |

## 校验快照

<!-- ipc-inventory:snapshot:begin -->
```json
{"schema":"ipc-inventory/1","mode":"tracked-only","scope":["src/main/index.js","src/main/extensions/appearance-window-material.cjs","src/main/extensions/appearance.cjs","src/main/extensions/async-process.cjs","src/main/extensions/background-completion-policy.cjs","src/main/extensions/background-tool-history.cjs","src/main/extensions/browser-cookies.cjs","src/main/extensions/browser-input-focus.cjs","src/main/extensions/builtin-skills.cjs","src/main/extensions/chat-file-preview.cjs","src/main/extensions/chat-image-cache.cjs","src/main/extensions/claude-auth.cjs","src/main/extensions/claude-effort.cjs","src/main/extensions/codex-endpoint.cjs","src/main/extensions/codex-routing.cjs","src/main/extensions/execution-policy.cjs","src/main/extensions/image-view-events.cjs","src/main/extensions/local-identity.cjs","src/main/extensions/market-download.cjs","src/main/extensions/market-install.cjs","src/main/extensions/mcp-probe.cjs","src/main/extensions/mcp-save.cjs","src/main/extensions/memory-policy.cjs","src/main/extensions/memory108-backup.cjs","src/main/extensions/moved-path.cjs","src/main/extensions/pet-persona.cjs","src/main/extensions/port-discovery.cjs","src/main/extensions/provider-defaults.cjs","src/main/extensions/provider-probe-body.cjs","src/main/extensions/provider-proxy.cjs","src/main/extensions/public-skill-install.cjs","src/main/extensions/recovery-context.cjs","src/main/extensions/removed-cloud-services.cjs","src/main/extensions/request-diagnostics.cjs","src/main/extensions/reveal-local-path.cjs","src/main/extensions/rollback-guard.cjs","src/main/extensions/running-input.cjs","src/main/extensions/runtime-info.cjs","src/main/extensions/screenshot-shortcuts.cjs","src/main/extensions/skill-leaderboard.cjs","src/main/extensions/snapshot-budget.cjs","src/main/extensions/startup-screen.cjs","src/main/extensions/startup-window.cjs","src/main/extensions/task-completion-policy.cjs","src/main/extensions/task-notifications.cjs","src/main/extensions/tool-gate-policy.cjs","src/main/extensions/turn-snapshot.cjs","src/main/extensions/upstream108.cjs","src/main/extensions/web-llm-mcp.cjs","src/main/extensions/web-llm-state.cjs","src/main/extensions/web-llm-target.cjs","src/main/extensions/webapp-testing-runtime.cjs"],"totals":{"registrationSites":923,"confirmedSites":857,"unresolvedSites":66,"uniqueChannels":857,"byQuote":{"double":835,"single":22},"byKind":{"handle":850,"on":7}},"namespaces":[{"ns":"session","count":70},{"ns":"team","count":62},{"ns":"mission","count":22},{"ns":"orchestrator","count":11},{"ns":"provider","count":31},{"ns":"browser","count":29},{"ns":"kanban","count":29},{"ns":"butler","count":27},{"ns":"meeting","count":21},{"ns":"skill","count":21},{"ns":"dev","count":20},{"ns":"knowledge","count":20},{"ns":"auth","count":19},{"ns":"org","count":19},{"ns":"recorder","count":19},{"ns":"file-manager","count":18},{"ns":"git","count":18},{"ns":"butler-memory","count":16},{"ns":"telegram","count":13},{"ns":"expert","count":12},{"ns":"quick-action","count":11},{"ns":"registry","count":11},{"ns":"workflow","count":11},{"ns":"creative-canvas","count":10},{"ns":"mcp","count":10},{"ns":"role-preset","count":10},{"ns":"voice","count":10},{"ns":"worktree","count":10},{"ns":"wecom","count":9},{"ns":"workspace","count":9},{"ns":"prototype","count":8},{"ns":"prototype-project","count":8},{"ns":"relay","count":8},{"ns":"session-chat","count":8},{"ns":"team-template","count":8},{"ns":"feishu","count":7},{"ns":"office","count":7},{"ns":"relay-template","count":7},{"ns":"data-path","count":6},{"ns":"design-comment","count":6},{"ns":"design-page","count":6},{"ns":"imagePromptLibrary","count":6},{"ns":"prototype-group","count":6},{"ns":"pty","count":6},{"ns":"remote","count":6},{"ns":"task","count":6},{"ns":"app","count":5},{"ns":"daily-report","count":5},{"ns":"feedback","count":5},{"ns":"payment","count":5},{"ns":"screenshare","count":5},{"ns":"screenshot","count":5},{"ns":"shared-files","count":5},{"ns":"update","count":5},{"ns":"agent","count":4},{"ns":"custom-prompt","count":4},{"ns":"design-snapshot","count":4},{"ns":"dialog","count":4},{"ns":"obsidian","count":4},{"ns":"prompt-insert-template","count":4},{"ns":"prototype-link","count":4},{"ns":"prototype-route","count":4},{"ns":"summary","count":4},{"ns":"audit","count":3},{"ns":"checkin","count":3},{"ns":"clipboard","count":3},{"ns":"config","count":3},{"ns":"directory","count":3},{"ns":"expert-memory","count":3},{"ns":"expert-permission-profile","count":3},{"ns":"provider-quota","count":3},{"ns":"rollback","count":3},{"ns":"startup","count":3},{"ns":"telemetry","count":3},{"ns":"usage","count":3},{"ns":"db-maintenance","count":2},{"ns":"log","count":2},{"ns":"mission-control","count":2},{"ns":"quota","count":2},{"ns":"settings","count":2},{"ns":"surface-window","count":2},{"ns":"system","count":2},{"ns":"task-handover","count":2},{"ns":"team-integration","count":2},{"ns":"window","count":2},{"ns":"workflow-builder","count":2},{"ns":"balance","count":1},{"ns":"builtin-provider","count":1},{"ns":"community","count":1},{"ns":"completion","count":1},{"ns":"deep-link","count":1},{"ns":"environment","count":1},{"ns":"expert-store","count":1},{"ns":"folder-opener","count":1},{"ns":"fs","count":1},{"ns":"nvm","count":1},{"ns":"review","count":1},{"ns":"scheduler","count":1},{"ns":"search","count":1},{"ns":"shortcut","count":1},{"ns":"team-assets","count":1},{"ns":"theme","count":1}],"channels":["agent:cancel","agent:get-output","agent:list","agent:spawn","app:check-elevated","app:get-always-on-top","app:quit","app:relaunch-elevated","app:set-always-on-top","audit:export-session","audit:list-sessions","audit:read-session","auth:change-password","auth:clear-saved-password","auth:forgot-password","auth:get-plan","auth:get-promotion-status","auth:get-saved-credentials","auth:get-telemetry-enabled","auth:get-user","auth:login-email","auth:login-oauth","auth:logout","auth:refresh-user","auth:register","auth:resend-code","auth:reset-password","auth:save-credentials","auth:set-telemetry-enabled","auth:upgrade-plan","auth:verify-code","balance:get","browser:activate-tab","browser:back","browser:bookmarks:add","browser:bookmarks:list","browser:bookmarks:remove","browser:cdp-settings:get","browser:cdp-settings:set","browser:close-tab","browser:create-tab","browser:data:clear","browser:embed:attach","browser:embed:detach","browser:embed:rect","browser:forward","browser:get-state","browser:history:clear","browser:history:list","browser:history:remove","browser:navigate","browser:open-in-system","browser:open-window","browser:policy-resolve","browser:prefs:get","browser:prefs:set","browser:reload","browser:set-view-bounds","browser:set-zoom","browser:stop","browser:takeover-tab","builtin-provider:get-config","butler:clear-all","butler:float-close","butler:float-is-open","butler:float-move","butler:float-open","butler:float-resize","butler:float-set-ignore-mouse","butler:get-config","butler:get-context","butler:get-decision-detail","butler:get-decision-history","butler:get-decisions","butler:get-interventions","butler:get-overview","butler:get-persona","butler:get-status","butler:open-memory-folder","butler:quick-action","butler:resolve","butler:respond","butler:set-persona","butler:start","butler:stop","butler:toast-mute","butler:toast-mutes-clear","butler:toast-mutes-list","butler:update-config","butler-memory:archive","butler-memory:compress","butler-memory:confirm","butler-memory:delete","butler-memory:disable-session-injection","butler-memory:embedding-reindex","butler-memory:embedding-status","butler-memory:embedding-test","butler-memory:get-projects","butler-memory:get-relations","butler-memory:get-stats","butler-memory:injection-status","butler-memory:list","butler-memory:reset-decay","butler-memory:restore","butler-memory:search-semantic","checkin:do","checkin:get-status","checkin:report-usage","clipboard:read-text","clipboard:write-image","clipboard:write-text","community:publish","completion:inline","config:export","config:import:apply","config:import:preview","creative-canvas:asset-delete","creative-canvas:asset-export","creative-canvas:asset-import","creative-canvas:asset-list","creative-canvas:channel-list","creative-canvas:provider-list","creative-canvas:task-cancel","creative-canvas:task-create","creative-canvas:task-get","creative-canvas:task-list","custom-prompt:delete","custom-prompt:get","custom-prompt:get-effective","custom-prompt:upsert","daily-report:copy-poster","daily-report:generate-poster","daily-report:get","daily-report:push-now","daily-report:save-poster","data-path:get","data-path:migrate","data-path:migration-status","data-path:reset","data-path:restart","data-path:select-dir","db-maintenance:migrate","db-maintenance:stats","deep-link:handle","design-comment:apply","design-comment:create","design-comment:delete","design-comment:dismiss","design-comment:list","design-comment:update","design-page:create","design-page:delete","design-page:ensure-thumbnail","design-page:get-all","design-page:reorder","design-page:update","design-snapshot:create","design-snapshot:diff","design-snapshot:list","design-snapshot:revert","dev:appearance:discard","dev:appearance:get","dev:appearance:import","dev:appearance:save","dev:chat-file:prepare","dev:input-flow:cancel","dev:input-flow:get","dev:input-flow:resolve","dev:input-flow:retry","dev:pet:discard","dev:pet:import","dev:request-summary","dev:runtime-info","dev:startup:begin-launch","dev:startup:complete-launch","dev:startup:get","dev:startup:import-audio","dev:startup:launch-context","dev:startup:remove-audio","dev:startup:save","dialog:select-directory","dialog:select-file","dialog:select-image","dialog:select-media","directory:get-recent","directory:remove","directory:toggle-pin","environment:check","expert:archive","expert:create","expert:find-private-chat","expert:get","expert:link-session","expert:list","expert:list-for-session","expert:record-invitations","expert:remove-invitation","expert:start-private-chat","expert:update","expert:update-invitation-runtime","expert-memory:link","expert-memory:list-links","expert-memory:resolve-scope","expert-permission-profile:get","expert-permission-profile:list","expert-permission-profile:upsert","expert-store:install","feedback:add-comment","feedback:create","feedback:detail","feedback:list","feedback:upload-image","feishu:add-allowed-user","feishu:get-allowed-users","feishu:get-config","feishu:get-status","feishu:remove-allowed-user","feishu:restart","feishu:update-config","file-manager:create-dir","file-manager:create-file","file-manager:delete","file-manager:get-file-diff","file-manager:get-session-files","file-manager:html-preview-url","file-manager:list-dir","file-manager:list-project-files","file-manager:open-in-terminal","file-manager:open-path","file-manager:read-file","file-manager:rename","file-manager:replace-in-files","file-manager:search-in-files","file-manager:show-in-folder","file-manager:unwatch-dir","file-manager:watch-dir","file-manager:write-file","folder-opener:open","fs:save-image-to-temp","git:commit","git:detect-main-branch","git:discard","git:get-branches","git:get-commit-files","git:get-current-branch","git:get-file-diff","git:get-log","git:get-remote-status","git:get-repo-root","git:get-status","git:is-dirty","git:is-repo","git:pull","git:push","git:stage","git:stage-all","git:unstage","imagePromptLibrary:getById","imagePromptLibrary:getMode","imagePromptLibrary:getStats","imagePromptLibrary:list","imagePromptLibrary:search","imagePromptLibrary:setMode","kanban:archive-board","kanban:bind-task-execution","kanban:check-task-merge","kanban:create-board","kanban:create-column","kanban:create-task","kanban:delete-task","kanban:get-board","kanban:get-task","kanban:get-task-file-diff","kanban:get-task-timeline","kanban:get-task-worktree-status","kanban:list-boards","kanban:list-columns","kanban:list-task-events","kanban:list-task-executions","kanban:list-tasks","kanban:manual-merge-task","kanban:merge-task-worktree","kanban:move-task","kanban:refresh-task-diff","kanban:refresh-task-worktree","kanban:reorder-columns","kanban:reorder-tasks","kanban:request-task-review","kanban:start-task-execution","kanban:update-board","kanban:update-column","kanban:update-task","knowledge:doc:create","knowledge:doc:delete","knowledge:doc:import","knowledge:doc:list","knowledge:doc:pick-files","knowledge:doc:read","knowledge:doc:rename","knowledge:doc:restore","knowledge:doc:write","knowledge:library:create","knowledge:library:delete","knowledge:library:list","knowledge:library:update","knowledge:proposal:confirm","knowledge:proposal:create","knowledge:proposal:list","knowledge:proposal:reject","knowledge:repo:scan","knowledge:repo:sync","knowledge:resolve-context","log:get-recent","log:open-file","mcp:create","mcp:delete","mcp:get","mcp:get-all","mcp:get-for-provider","mcp:install","mcp:list-tools","mcp:test-connection","mcp:toggle","mcp:update","meeting:close-window","meeting:create-room","meeting:disable-camera","meeting:disable-mic","meeting:enable-camera","meeting:enable-mic","meeting:end-room","meeting:get-gateway-port","meeting:get-state","meeting:join-room","meeting:leave-room","meeting:list-screen-sources","meeting:maximize-window","meeting:minimize-window","meeting:open-window","meeting:refresh-media-token","meeting:request-takeover-share","meeting:set-devices","meeting:start-screen-share","meeting:stop-screen-share","meeting:transfer-host","mission:abort","mission:confirm-brainstorm","mission:confirm-phases","mission:confirm-task-breakdown","mission:confirm-team","mission:create","mission:delete","mission:get-role-templates","mission:get-role-templates-by-category","mission:get-status","mission:get-tasks","mission:get-team-promotion-preview","mission:get-team-recommendation","mission:list","mission:pause","mission:promote-team-template","mission:resume","mission:retry-task","mission:send-message","mission:skip-phase","mission:start","mission:update-plan","mission-control:close-window","mission-control:open-window","nvm:list-versions","obsidian:batch-export","obsidian:export-memories","obsidian:export-session","obsidian:select-vault","office:close-window","office:generate","office:maximize-window","office:minimize-window","office:open-window","office:sync-instance","office:toggle-fullscreen","orchestrator:cancel-workflow","orchestrator:get-active-executions","orchestrator:get-execution","orchestrator:get-recent-executions","orchestrator:pause-workflow","orchestrator:reset-step-review","orchestrator:resolve-task-approval","orchestrator:resume-workflow","orchestrator:retry-from-step","orchestrator:rollback-task-version","orchestrator:start-workflow","org:draft-deliverable","org:draft-project-update","org:draft-weekly-report","org:drive-download","org:drive-upload","org:get-access-log","org:get-features","org:get-machine-id","org:inbox-sync","org:publish-dir","org:push-accept","org:push-create","org:push-reject","org:push-retry","org:remote-request","org:request","org:revoke-dir","org:task-session-start","org:task-sessions","payment:create-order","payment:get-config","payment:get-orders","payment:get-status","payment:redeem-code","prompt-insert-template:create","prompt-insert-template:delete","prompt-insert-template:get-all","prompt-insert-template:update","prototype:addIteration","prototype:getIterations","prototype:getProjectDetail","prototype:incrementIterationCount","prototype:open-window","prototype:setPrimarySession","prototype:touchLastActiveAt","prototype:updateContextSummary","prototype-group:create","prototype-group:delete","prototype-group:get","prototype-group:list","prototype-group:reorder","prototype-group:update","prototype-link:delete","prototype-link:list","prototype-link:touch","prototype-link:upsert","prototype-project:create","prototype-project:delete","prototype-project:get","prototype-project:get-all","prototype-project:get-by-session","prototype-project:get-sessions","prototype-project:link-session","prototype-project:update","prototype-route:create","prototype-route:delete","prototype-route:get-all","prototype-route:update","provider:check-cli","provider:claude-login","provider:claude-login-status","provider:codex-login","provider:codex-login-status","provider:copilot-login","provider:copilot-login-status","provider:create","provider:delete","provider:fetch-models","provider:gemini-login","provider:gemini-login-status","provider:get","provider:get-all","provider:key-pool:add","provider:key-pool:clear-cooldown","provider:key-pool:fetch-models","provider:key-pool:get-config","provider:key-pool:import-current","provider:key-pool:list","provider:key-pool:remove","provider:key-pool:reset-health","provider:key-pool:set-config","provider:key-pool:test","provider:key-pool:test-all","provider:key-pool:update","provider:reorder","provider:test","provider:test-api","provider:test-executable","provider:update","provider-quota:failover-now","provider-quota:list","provider-quota:retry-now","pty:create","pty:get-output","pty:get-shells","pty:kill","pty:resize","pty:write","quick-action:create","quick-action:delete","quick-action:exec-builtin","quick-action:exec-shell","quick-action:get-all","quick-action:get-builtin-templates","quick-action:get-by-scope","quick-action:reorder","quick-action:shell-kill","quick-action:shell-stdin","quick-action:update","quota:consume","quota:exchange","recorder:cloud-pull","recorder:day-generate","recorder:day-get","recorder:get","recorder:get-settings","recorder:import","recorder:import-paths","recorder:list","recorder:live-connect","recorder:live-list-ports","recorder:live-status","recorder:live-stop","recorder:reextract","recorder:retranscribe","recorder:set-settings","recorder:voice-enroll","recorder:voice-status","recorder:watch-get","recorder:watch-set","registry:classify-skills-sh","registry:fetch-market-mcps","registry:fetch-mcps","registry:fetch-skills","registry:fetch-skills-sh","registry:fetch-skillssh-leaderboard","registry:force-refresh","registry:get-skill-detail","registry:install-mcp","registry:install-skills-sh","registry:list-skill-repos","relay:connect","relay:disconnect","relay:get-config","relay:get-qr-url","relay:get-status","relay:list-devices","relay:remote-request","relay:update-config","relay-template:create","relay-template:delete","relay-template:get","relay-template:get-all","relay-template:get-all-admin","relay-template:sync","relay-template:update","remote:generate-pair","remote:get-devices","remote:get-status","remote:revoke-device","remote:start","remote:stop","review:generate-handoff","role-preset:archive","role-preset:clone","role-preset:create","role-preset:delete","role-preset:get","role-preset:list","role-preset:list-memory-entries","role-preset:list-private-sessions","role-preset:search","role-preset:update","rollback:apply","rollback:dryRun","rollback:redo","scheduler:ai-chat","screenshare:close-window","screenshare:maximize-window","screenshare:minimize-window","screenshare:open-window","screenshare:toggle-fullscreen","screenshot:editor-cancel","screenshot:editor-complete","screenshot:editor-ready","screenshot:editor-save","screenshot:start-editor","search:logs","session:abort","session:ai-rename","session:answer-question","session:approve-plan","session:background-shells:kill","session:background-shells:list","session:batch-delete","session:check-worktree-merge","session:clear-queue","session:compact-context","session:confirm","session:conversation-history","session:conversation-history-paged","session:create","session:delete","session:edit-user-message","session:get-activities","session:get-all","session:get-by-ids","session:get-change-diff","session:get-change-set","session:get-diagnostic-timeline","session:get-favorites","session:get-history","session:get-logs","session:get-output","session:get-queue","session:get-reasoning-effort","session:get-stats","session:get-system-prompt","session:is-favorite","session:list-messages","session:merge-worktree","session:optimize-prompt","session:permission-respond","session:promote-queue-message-interrupt","session:remove-queue-message","session:rename","session:reorder-queue-messages","session:resize","session:restore","session:resume","session:rollback-apply","session:rollback-preview","session:rollback-redo","session:search-content","session:send-input","session:send-message","session:set-directory-access-mode","session:set-global-agent-dispatch-pool","session:set-mode","session:set-permission-mode","session:set-plan-mode","session:set-reasoning-effort","session:set-workspace-id","session:share","session:share-html:publish","session:share-html:revoke","session:switch-provider","session:switch-provider-key-group","session:terminate","session:toggle-favorite","session:translate-text","session:unwatch","session:update-agent-dispatch-pool","session:update-context-window","session:update-plan-stage","session:update-queue-message","session:watch","session:watch-list-graph","session-chat:close-window","session-chat:get-always-on-top","session-chat:is-maximized","session-chat:list-open-windows","session-chat:maximize-window","session-chat:minimize-window","session-chat:open-window","session-chat:set-always-on-top","settings:get-all","settings:update","shared-files:get-config","shared-files:pick-files","shared-files:save-file","shared-files:select-directory","shared-files:set-enabled","shortcut:save-keybindings","skill:create","skill:createLearned","skill:delete","skill:execute","skill:get","skill:get-all","skill:get-by-command","skill:import-local","skill:import-local-dir","skill:import-skill-dir","skill:import-url","skill:install-from-registry","skill:install-package","skill:list-builtin","skill:npm-install","skill:npm-preview","skill:preview-url","skill:reinstall-builtin","skill:toggle","skill:uninstall-package","skill:update","startup:getError","startup:openLogFile","startup:retry","summary:generate-briefing","summary:get-all","summary:get-all-sessions","summary:get-latest","surface-window:list","surface-window:open","system:open-external","system:set-ipc-topics","task:create","task:create-from-expert-suggestion","task:delete","task:get-all","task:start-session","task:update","task-handover:export","task-handover:handover","team:add-new-goal","team:ai-generate","team:ai-generate-team","team:broadcast","team:cancel-queue-message","team:claim-task","team:complete-task","team:conflict:reassign","team:conflict:resolve","team:conflict:skip","team:continue-with-leader","team:create-and-assign-task","team:create-definition","team:create-task","team:delete-definition","team:delete-instance","team:evaluation:force-approve","team:evaluation:force-reject","team:evaluation:update-threshold","team:finalize-by-user","team:force-approve-task","team:force-reject-task","team:get-evaluation","team:get-evaluation-summary","team:get-evaluations","team:get-goal-summaries","team:get-idle-members","team:get-idle-states","team:get-instance","team:get-interventions","team:get-member-sessions","team:get-member-snapshots","team:get-messages","team:get-productivity-snapshot","team:get-provider-score-profiles","team:get-queue-status","team:get-reviewer-pool-status","team:get-stats","team:get-task-evaluations","team:get-tasks","team:getIntegrationState","team:interrupt","team:intervene","team:intervene:list","team:list-definitions","team:list-instances","team:member:health","team:member:inject","team:member:pause","team:member:remove","team:member:replace","team:member:restart","team:member:resume","team:reprioritize","team:reset-stuck-tasks","team:resume","team:send-to-role","team:start","team:stop","team:update-definition","team:update-evaluation-threshold","team:upgrade-from-experts","team-assets:seed","team-integration:force-merge","team-integration:land","team-template:archive","team-template:clone","team-template:create","team-template:get","team-template:list","team-template:search","team-template:set-favorite","team-template:update","telegram:add-ai-provider","telegram:add-allowed-user","telegram:delete-ai-provider","telegram:get-ai-providers","telegram:get-allowed-users","telegram:get-api-logs","telegram:get-config","telegram:get-status","telegram:remove-allowed-user","telegram:restart","telegram:test-ai-provider","telegram:update-ai-provider","telegram:update-config","telemetry:get-enabled","telemetry:set-enabled","telemetry:track","theme:update-title-bar","update:check","update:download","update:get-state","update:install","update:open-download-page","usage:flush","usage:get-history","usage:get-summary","voice:local-whisper-env-status","voice:local-whisper-status","voice:models:control","voice:polish","voice:stream:chunk","voice:stream:start","voice:stream:stop","voice:transcribe","voice:tts:synthesize","voice:wake:control","wecom:add-allowed-user","wecom:get-allowed-users","wecom:get-api-logs","wecom:get-config","wecom:get-status","wecom:remove-allowed-user","wecom:restart","wecom:test-relay-connection","wecom:update-config","window:is-fullscreen","window:set-fullscreen","workflow:approve-step","workflow:complete-step","workflow:delete","workflow:generate-from-goal","workflow:get","workflow:list","workflow:list-versions","workflow:restore-version","workflow:save","workflow:start","workflow:update","workflow-builder:get-draft","workflow-builder:remove-draft","workspace:create","workspace:delete","workspace:get","workspace:import-vscode","workspace:list","workspace:list-open-windows","workspace:open-window","workspace:scan-repos","workspace:update","worktree:check-merge","worktree:create","worktree:diff-summary","worktree:file-diff","worktree:lifecycle","worktree:list","worktree:live-diff-summary","worktree:live-file-diff","worktree:merge","worktree:remove"]}
```
<!-- ipc-inventory:snapshot:end -->
