# 构建期补丁锚点清单（G-3）

> 基线 `git HEAD 1262057`（数字在集成提交 `8182230` 上复测；两次提交之间补丁脚本集合相同，`patch-anchors-audit.mjs` 自身被排除在统计外，结论不变）。纯字符串级静态提取，**不解读 17 MB 混淆产物语义**，**不修改任何 `patch-*.mjs`**。
> 机器可读全量数据：`artifacts/patch-anchors.json`（由 `scripts/patch-anchors-audit.mjs` 生成，artifacts/ 已在 .gitignore 中）。

## 0. 一眼结论与复现

```bash
node scripts/patch-anchors-audit.mjs           # 人类可读报告 + 写 artifacts/patch-anchors.json
node scripts/patch-anchors-audit.mjs --json    # JSON 到 stdout（同样写 artifact）
node scripts/patch-anchors-audit.mjs --strict  # 把“有重入标记的共享锚点”也升级为 error
node scripts/patch-anchors-audit.mjs --selftest # 5 个内置 fixture，证明 error 分支真的会触发
```

真实运行结果（本机 Windows 11 / Node v20.20.2，`node scripts/patch-anchors-audit.mjs`，退出码 **0**）。

### 0.1 两种口径（先看这一节再看数字）

脚本**按文件系统扫描** `scripts/patch-*.mjs`，所以「扫到哪些脚本」决定数字；这不是脚本行为差异，也不是补丁数量变化。同一份代码库有两种读数：

| 口径 | 扫描脚本数 | 补丁单元 | 锚点总数 | 稳 / 中 / **脆** | 唯一性断言<br>exactly-once / indexOf 边界 / 无 | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| **仅已跟踪**（= git HEAD，仓库口径，唯一可复现口径） | 25（`patch-*.mjs` 24 + `apply-dev-transforms.mjs`；tracked 25 / untracked 0） | 69 | **475**（字符串 463、正则 7、运行时动态 4、结构定位 1） | 69 / 109 / **292** | 288 / 85 / 91 | 0 error / 13 warning，**退出码 0** |
| 工作区（含未跟踪脚本，本机口径） | 44（`patch-*.mjs` 43 + `apply-dev-transforms.mjs`；tracked 25 / untracked 19） | 96 | **645**（字符串 624、正则 8、运行时动态 4、结构定位 9） | 124 / 153 / **355** | 376 / 100 / 95 | 0 error / 39 warning，**退出码 0** |

- **差异原因只有一个**：主工作区 `scripts/` 下另有 **19 个未跟踪的 `patch-*.mjs`**（预存脏区新增，**从未提交进仓库**），集成 worktree / 干净检出里不存在这些文件。其中含几个成对变体（`patch-chat-sync.mjs` 与 `patch-chat-sync-ui.mjs`、`patch-resident.mjs` 与 `patch-resident-ui.mjs`、`patch-local-cli-status.mjs` 与 `patch-local-cli-status-ui.mjs`），它们与已跟踪脚本共用同一批锚点，所以不只总量变大，warning 结构也不同。
- 39 warning（工作区口径）= `PATCH_UNTRACKED` 19 + `ANCHOR_SELF_REPEAT` 5 + `ANCHOR_DUPLICATE` 9 + `ANCHORLESS_STRUCTURAL` 2 + `ANCHOR_DYNAMIC` 4；
  13 warning（仅已跟踪口径）= `ANCHOR_SELF_REPEAT` 3 + `ANCHOR_DUPLICATE` 4 + `ANCHORLESS_STRUCTURAL` 2 + `ANCHOR_DYNAMIC` 4。
- **两口径 `errorCount` 都是 0**，即「无重复锚点、无缺失锚点」这个结论与扫不扫未跟踪文件无关。
- **在仓库里（集成分支 / 干净检出）复现应看到 `25 / 69 / 475 / 292 / 0 error / 13 warning`**；看到 `44 / 96 / 645 / 355 / 39 warning` 说明你是在带着 19 个未跟踪补丁脚本的主工作区里跑的——那 19 个文件不在 HEAD 里，不影响对仓库补丁基线的判断。
- 下方 §3 逐补丁清单**只列 git HEAD 已跟踪的 24 个 `patch-*.mjs` + 驱动脚本**，对应「仅已跟踪」口径。

`--strict`（把「有重入标记的共享锚点」也升级为 error）在两口径下的真实结果：

| 口径 | `--strict` 结果 |
| --- | --- |
| 仅已跟踪 | 4 error / 9 warning，**退出码 1** |
| 工作区（含未跟踪） | 9 error / 30 warning，**退出码 1** |

> 注：`scripts/patch-anchors-audit.mjs` 自身也匹配 `patch-*.mjs` 通配，脚本内部已把它自己排除在统计外——不要额外再把它算成第 26 个补丁。

`--selftest` 的真实输出（证明「重复锚点」「缺失锚点」两条 error 分支确实会触发）：

```text
ok   two patches share an anchor, no guard -> ANCHOR_DUPLICATE error
ok   two guarded patches share an anchor -> ANCHOR_DUPLICATE warn
ok   runtime-interpolated anchor -> ANCHOR_DYNAMIC
ok   patch with no anchor at all -> ANCHOR_MISSING error
ok   exactly-once assertion is recognised
selftest passed (5/5)
```

> 当前基线没有 unsafe 级重复锚点、也没有完全提取不到锚点的补丁，所以默认退出码是 0；
> 上游升级一旦破坏这两点，脚本以退出码 1 失败。需要更强门禁时用 `--strict`。

## 1. 口径与方法

### 1.1 什么算一个「锚点」

| 来源形态 | 识别方式 | 计入锚点 |
| --- | --- | --- |
| `once(source, from, to, label)` 及 `replaceOnce` / `anchoredOnce` / `onceByMarker` | 本地函数名匹配 `*once*`，按形参名（`from`/`before`/`anchor`/`needle`…）定位锚点槽位 | ✅ |
| 内联 `x.replace(a, b)` / `replaceAll(a, b)` | 第 1 个实参可静态解析为字符串或正则 | ✅ |
| `x.indexOf(常量)` 切片边界 | 常量可解析、且未被上一类覆盖 | ✅（标 `mutates:false`，不参与重复判定） |
| `s.replace(/\r\n/g, '\n')` 这类换行归一 | 锚点为 `\r\n`/`\r`/`\n`/`\t` | ❌ 预处理，不算锚点 |
| helper 体内的 `source.replace(from, to)` | 位于 `*once*` helper 函数内 | ❌ 通用实现，不是具体补丁锚点 |
| `x.replace(node.body, text)` 节点替换 | 第 1 个实参不是字符串/正则 | ❌ 记为「结构定位」 |

常量间接（`const anchor = "..."; once(s, anchor, ...)`、`String.raw` 模板、纯字符串拼接）都会被解析还原；
含 `${}` 插值的模板字面量解析不了，记为「运行时动态」。

### 1.2 唯一性断言的判定

| 断言等级 | 判据 | 强度 |
| --- | --- | --- |
| `exactly-once:split` | helper 体内 `source.split(from).length !== 2 → throw` | 强：锚点必须恰好出现 1 次，重跑幂等 |
| `indexOf-bounds (no uniqueness)` | `indexOf(常量)` 切片 + `< 0` 检查 | 弱：只保证存在，**不保证唯一**；重复出现时静默取第一个 |
| `includes-presence` | 只有 `includes(锚点)` | 弱 |
| `none` | 直接 `replace`，无任何计数/存在校验 | 无 |

### 1.3 脆锚点判定规则（可复算）

命中任一条件即判「脆」，理由写入 JSON 的 `brittle.reasons`：

- 长度 `< 40` 字符（短字串，撞车概率高）；
- 含混淆局部变量赋值形态（`a07=`、`Dme=` …）；
- 含混淆数字字面量 `0x…` 或布尔字面量 `!0x1`；
- 含 2 字符以内短标识符 + 数字（`a0b`、`bPR`）；
- 正则锚点（替换范围随上游格式漂移），主体 `< 30` 字符额外加注。

都不命中的再按长度分档：`>= 80` 字符 → **稳**；`40–79` → **中**。阈值常量是脚本顶部 `MIN_STABLE_LEN`。

### 1.4 为什么有的“重复”是 error、有的是 warn

| code | severity | 触发条件 |
| --- | --- | --- |
| `ANCHOR_MISSING` | **error** | 补丁提取不到任何锚点，且不是 AST 型补丁 |
| `ANCHOR_DUPLICATE` | **error** | ≥2 个**不同**补丁共用同一锚点，且后续补丁既无 `includes` 重入标记、替换文本也不保留锚点本身（重跑会插入重复或吃掉后续补丁的落点） |
| `ANCHOR_DUPLICATE` | warn | 同上，但后续补丁有重入标记或保留锚点（可叠放；风险是上游改一处会同时打断多个补丁） |
| `ANCHOR_SELF_REPEAT` | warn | 同一补丁函数内重复使用同一锚点（幂等重放，不是撞车） |
| `ANCHOR_DYNAMIC` | warn（该补丁无其它可用锚点时为 error） | 锚点运行时拼接/插值，静态无法核对 |
| `ANCHORLESS_STRUCTURAL` | warn | 只用 acorn/AST/节点替换定位，没有字符串锚点 |
| `PATCH_UNTRACKED` | warn | 文件在 git HEAD 不存在（预存脏区新增），不计入 24 个构建期补丁基线 |
| `PATCH_NOT_WIRED` | warn | `apply-dev-transforms.mjs` 没引用它，构建流程不会跑 |
| `TARGET_MISSING` | warn | 目标文件不存在 |

## 2. 目标文件负载（升级时哪些文件最危险）

| 目标文件 | 落在它上面的锚点数 |
| --- | --- |
| `src/renderer/assets/index-0LVJEr5c.js` | 489 |
| `src/main/index.js` | 389 |
| `src/preload/index.js` | 295 |
| `src/renderer/index.html` | 231 |
| `src/renderer/assets/ButlerFloatWindow-zp2h9K2r.js` | 62 |
| `src/renderer/assets/index-DKmSc9lP.js` | 34 |
| `src/main/upstream108/import-manifest.json` | 21 |

`src/renderer/assets/index-0LVJEr5c.js`、`src/main/index.js`、`src/preload/index.js`、`src/renderer/index.html`
四处承载了绝大多数锚点：上游任一改动都会同时打断十几个补丁，所以**先跑审计、再看构建报错**，不要顺着第一条报错随机试。

## 3. 逐补丁锚点清单（git HEAD 已跟踪的 24 个 + 驱动脚本）

### `scripts/patch-appearance.mjs`

- git HEAD 已跟踪；154 行；sha256 `0d11e599aa43…`；补丁单元 2 个
- 目标文件：`src/preload/index.js`、`src/renderer/assets/index-0LVJEr5c.js`、`src/renderer/assets/index-DKmSc9lP.js`、`src/renderer/index.html`
- 锚点 12：稳 0、中 2、**脆 10**、动态 0、结构 0；exactly-once 断言 0

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 30 | patchAppearance | ` "data-appearance-surface": "(?:shell\|canvas\|chrome\|reading)",` | none | 脆 | 正则锚点：替换范围随上游格式漂移 |
| 2 | 31 | patchAppearance | `import { mountAppearancePanel } from "./dev-appearance.js";` | none | 中 | — |
| 3 | 38 | patchAppearance | `const term = new xtermExports.Terminal({` | none | 脆 | 依赖混淆局部变量名（如 a07=） |
| 4 | 39 | patchAppearance | `term.open(containerRef.current);` | none | 脆 | 短锚点(32字符 < 40) |
| 5 | 42 | patchAppearance | `terminalRef.current.options.theme = getTerminalTheme(theme2);` | none | 中 | — |
| 6 | 42 | patchAppearance | `      term.dispose();` | includes-presence | 脆 | 短锚点(21字符 < 40) |
| 7 | 48 | patchAppearance | `function AppearanceSettingsSection() {` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(38字符 < 40) |
| 8 | 52 | patchAppearance | `jsxRuntimeExports.jsx(SectionHeader, { title: t2("appearanceSection.title") }),` | indexOf-bounds (no uniqueness) | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 9 | 128 | patchAppearance | ` "data-appearance-surface": "(?:shell\|canvas\|chrome\|reading)",` | none | 脆 | 正则锚点：替换范围随上游格式漂移 |
| 10 | 147 | patchAppearance | `</head>` | none | 脆 | 短锚点(7字符 < 40) |
| 11 | — | indexOf | `function useShellTerminal(` | indexOf (unchecked) | 脆 | 短锚点(26字符 < 40) |
| 12 | — | indexOf | `function ShellTerminalView(` | indexOf (unchecked) | 脆 | 短锚点(27字符 < 40) |

### `scripts/patch-background-tools.mjs`

- git HEAD 已跟踪；74 行；sha256 `e58ba1700fd6…`；补丁单元 4 个
- 目标文件：`src/main/index.js`、`src/renderer/assets/index-0LVJEr5c.js`
- 锚点 36：稳 8、中 13、**脆 15**、动态 0、结构 0；exactly-once 断言 32

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 10 | patchBackgroundMain | `async["sendMessage"](a02,a03,a04){const bnw=a7z,` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 2 | 11 | patchBackgroundMain | `'onOutput':a0c?.["onOutput"],'signal':a0c?.["signal"]` | exactly-once:split | 中 | — |
| 3 | 12 | patchBackgroundMain | `{'sessionId':a0b,'registry':a0c,'command':a04}` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 4 | 13 | patchBackgroundMain | `{'sessionId':a0m["sessionId"],'command':a0m["command"],'cwd':a0i` | exactly-once:split | 中 | — |
| 5 | 14 | patchBackgroundMain | `'id':m["randomUUID"](),'sessionId':a02["sessionId"],'command':a02["command"]` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 6 | 15 | patchBackgroundMain | `'job':{'id':a05,'sessionId':a02,'command':a08` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 7 | 16 | patchBackgroundMain | `Dme=Ome[Rme]??(Ome[Rme]=new Pme());let Nme` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 8 | 17 | patchBackgroundMain | `return[...Cme["list"](a02),...Dme["list"](a02)];` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 9 | 18 | patchBackgroundMain | `'forceQueue':!0x0,'displayText':a0K` | exactly-once:split | 脆 | 短锚点(35字符 < 40)；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1） |
| 10 | 24 | patchBackgroundRenderer | `    const turnGroups = groups2.slice(turn.startIdx, turn.endIdx);` | exactly-once:split | 中 | — |
| 11 | 25 | patchBackgroundRenderer | `      if (i2 === summaryLocalIdx) continue;\n      hiddenGroupKeys.add(getGroupKey(turnGroups[i2]));` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 12 | 28 | patchBackgroundRenderer | `const ToolUseCard = ({` | exactly-once:split | 脆 | 短锚点(22字符 < 40) |
| 13 | 31 | patchBackgroundRenderer | `  const effectiveToolResult = resolvedOperation.result?.toolResult \|\| resolvedOperation.liveResult` | exactly-once:split | 稳 | — |
| 14 | 34 | patchBackgroundRenderer | `const isStreamingResult = Boolean(` | exactly-once:split | 脆 | 短锚点(34字符 < 40) |
| 15 | 35 | patchBackgroundRenderer | `const isPending = Boolean(` | exactly-once:split | 脆 | 短锚点(26字符 < 40) |
| 16 | 36 | patchBackgroundRenderer | `const isResult = Boolean(resolvedOperation.result)` | exactly-once:split | 中 | — |
| 17 | 37 | patchBackgroundRenderer | `const isError = resolvedOperation.result?.isError ?? primaryMessage?.isError;` | exactly-once:split | 中 | — |
| 18 | 38 | patchBackgroundRenderer | `() => buildSummary({` | exactly-once:split | 脆 | 短锚点(20字符 < 40) |
| 19 | 39 | patchBackgroundRenderer | `[effectiveToolInput, effectiveToolName, effectiveToolResult, isError, isPending, isStreamingResult, ` | exactly-once:split | 稳 | — |
| 20 | 40 | patchBackgroundRenderer | `Boolean(!isStreamingResult && isResult && displayResult)` | exactly-once:split | 中 | — |
| 21 | 41 | patchBackgroundRenderer | `{ className: compact ? "my-0.5 mx-1"` | exactly-once:split | 脆 | 短锚点(36字符 < 40) |
| 22 | 42 | patchBackgroundRenderer | `          latestStream && isStreamingResult` | exactly-once:split | 中 | — |
| 23 | 43 | patchBackgroundRenderer | `      hasCommandContext &&` | exactly-once:split | 脆 | 短锚点(26字符 < 40) |
| 24 | 48 | patchBackgroundResultsRenderer | `if (turnCollapseData?.hiddenGroupKeys.has(gKey) && !backgroundResults.byAnswer.has(group2.message?.i` | none | 稳 | — |
| 25 | 51 | patchBackgroundResultsRenderer | `const ToolUseCard = ({ message: message2, operation, compact = false }) => {` | exactly-once:split | 中 | — |
| 26 | 52 | patchBackgroundResultsRenderer | `  const primaryMessage = resolvedOperation.result \|\| resolvedOperation.liveResult \|\| resolvedOpe` | exactly-once:split | 稳 | — |
| 27 | 53 | patchBackgroundResultsRenderer | `{ "data-tool-use-id": resolvedOperation.toolUseId \|\| primaryMessage?.toolUseId,` | exactly-once:split | 中 | — |
| 28 | 54 | patchBackgroundResultsRenderer | `function ToolOperationGroup2({ messages: messages2, isActive: isActive2, isSessionStreaming })` | exactly-once:split | 稳 | — |
| 29 | 55 | patchBackgroundResultsRenderer | `  const operations = reactExports.useMemo(() => aggregateOperations(messages2), [messages2]);` | exactly-once:split | 稳 | — |
| 30 | 56 | patchBackgroundResultsRenderer | `jsxRuntimeExports.jsx(ToolUseCard$1, { operation, compact: true }, operation.id)` | exactly-once:split | 稳 | — |
| 31 | 57 | patchBackgroundResultsRenderer | `  displayGroupsLengthRef.current = displayMessageGroups.length;` | exactly-once:split | 中 | — |
| 32 | 58 | patchBackgroundResultsRenderer | `if (turnCollapseData?.hiddenGroupKeys.has(gKey)) return elements;` | exactly-once:split | 中 | — |
| 33 | 59 | patchBackgroundResultsRenderer | `isSessionStreaming: isStreaming\n                            }` | exactly-once:split | 中 | — |
| 34 | — | indexOf | `const CopyAllButton =` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(21字符 < 40) |
| 35 | — | indexOf | `                      if (msg.role === "assistant") {\n                        const isTurnFinalAssi` | indexOf-bounds (no uniqueness) | 稳 | — |
| 36 | — | indexOf | `                        return elements;` | indexOf-bounds (no uniqueness) | 中 | — |

### `scripts/patch-browser-input.mjs`

- git HEAD 已跟踪；19 行；sha256 `5f265a15ef5d…`；补丁单元 2 个
- 目标文件：`src/main/index.js`
- 锚点 9：稳 0、中 0、**脆 9**、动态 0、结构 0；exactly-once 断言 5

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 5 | patchBrowserInput | `createInputFocusBridge({send:` | none | 脆 | 短锚点(29字符 < 40) |
| 2 | 11 | patchBrowserInput | `let a07='',a08=!0x1,a09=null,a0a=!0x1;` | exactly-once:split | 脆 | 短锚点(38字符 < 40)；依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 3 | 12 | patchBrowserInput | `try{a09["send"](a0i["data"],` | exactly-once:split | 脆 | 短锚点(28字符 < 40)；含混淆短标识符（如 a0b/bPR） |
| 4 | 13 | patchBrowserInput | `try{a09["send"](a0i,{` | exactly-once:split | 脆 | 短锚点(21字符 < 40)；含混淆短标识符（如 a0b/bPR） |
| 5 | 14 | patchBrowserInput | `let a0k=a0i;if(!a05&&!a0j)` | exactly-once:split | 脆 | 短锚点(26字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 6 | 15 | patchBrowserInput | `const a0h=()=>{const gFY=gFU;` | exactly-once:split | 脆 | 短锚点(29字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 7 | 16 | patchBrowserInput | `createInputFocusBridge({send:` | none | 脆 | 短锚点(29字符 < 40) |
| 8 | — | indexOf | `async["bridgeSession"](` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(23字符 < 40) |
| 9 | — | indexOf | `["blockPageWrite"](a02,a03)` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(27字符 < 40)；含混淆短标识符（如 a0b/bPR） |

### `scripts/patch-butler-overview.mjs`

- git HEAD 已跟踪；176 行；sha256 `4e27ab089e8b…`；补丁单元 4 个
- 目标文件：`src/renderer/assets/ButlerFloatWindow-zp2h9K2r.js`、`src/renderer/assets/index-0LVJEr5c.js`、`src/renderer/index.html`
- 锚点 62：稳 18、中 22、**脆 22**、动态 0、结构 0；exactly-once 断言 40

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 52 | patchButlerRenderer | `import { describeButlerSession, describeButlerTeam } from "./dev-butler-overview.mjs";` | none | 稳 | — |
| 2 | 67 | patchButlerRenderer | `  const title2 = session2.sessionName \|\| session2.name \|\| id2;\n` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 3 | 71 | patchButlerRenderer | `    title: title2,\n` | none | 脆 | 短锚点(19字符 < 40) |
| 4 | 77 | patchButlerRenderer | `      waiting: 0,\n      completed: 0,` | exactly-once:split | 脆 | 短锚点(37字符 < 40) |
| 5 | 78 | patchButlerRenderer | `className: "grid grid-cols-4 gap-1.5"` | exactly-once:split | 脆 | 短锚点(37字符 < 40) |
| 6 | 79 | patchButlerRenderer | `label: instance.t("butlerButlerAssistant:sessionOverview.stat.waiting"), icon: Clock` | exactly-once:split | 稳 | — |
| 7 | 80 | patchButlerRenderer | `  { key: "completed", label: instance.t("butlerButlerAssistant:sessionOverview.stat.completed"),` | exactly-once:split | 稳 | — |
| 8 | 89 | patchButlerRenderer | `  const statusKind = classifySessionStatus(status2, isWaiting);\n  const progress2 = inferProgress(s` | none | 稳 | — |
| 9 | 90 | patchButlerRenderer | `    statusLabel: getSessionStatusLabel(status2, isWaiting),` | none | 中 | — |
| 10 | 91 | patchButlerRenderer | `    progress: progress2,\n    progressLabel: '${progress2}%',` | none | 中 | — |
| 11 | 92 | patchButlerRenderer | `  const statusKind = classifyTeamStatus(team2.status);\n  const progress2 = inferTeamProgress(team2.` | none | 稳 | — |
| 12 | 93 | patchButlerRenderer | `    statusLabel: getTeamStatusLabel(team2.status),` | none | 中 | — |
| 13 | 94 | patchButlerRenderer | `    progress: progress2,\n    progressLabel: '${progress2}%',` | none | 中 | — |
| 14 | 101 | patchButlerRenderer | `const rank = { waiting: 0, running: 1, error: 2, completed: 3, all: 4 };` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 15 | 103 | patchButlerRenderer | `    waiting: "bg-accent-yellow",\n    completed: "bg-accent-green",` | none | 中 | — |
| 16 | 106 | patchButlerRenderer | `      role: "button",` | exactly-once:split | 脆 | 短锚点(21字符 < 40) |
| 17 | 107 | patchButlerRenderer | `/* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "mt-2 flex items-center gap-2", children:` | exactly-once:split | 稳 | — |
| 18 | 108 | patchButlerRenderer | `Math.max(5, Math.min(100, item.progress))` | none | 中 | — |
| 19 | 112 | patchButlerRenderer | `  compact = false\n}) {\n  const { t: t2 } = useTranslation("butlerButlerAssistant");` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 20 | 113 | patchButlerRenderer | `  if (items.length === 0) {\n    return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "` | exactly-once:split | 稳 | — |
| 21 | 114 | patchButlerRenderer | `jsxRuntimeExports.jsx(LoaderCircle, { size: 20, className: "mx-auto mb-2 animate-spin text-text-mute` | exactly-once:split | 稳 | — |
| 22 | 115 | patchButlerRenderer | `return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: compact ? "flex h-full min-h-0 fle` | exactly-once:split | 稳 | — |
| 23 | 116 | patchButlerRenderer | `children: STAT_CARDS.map(({ key: key2, label: label2, icon: Icon2, colorClass }) => {` | exactly-once:split | 稳 | — |
| 24 | 117 | patchButlerRenderer | `children: t2("sessionOverview.pendingIntervention", { count: unresolvedInterventions.length })` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 25 | 118 | patchButlerRenderer | `children: t2("sessionOverview.pendingCount", { count: item.interventionCount })` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 26 | 119 | patchButlerRenderer | `          onClick: () => setActiveFilter(isActive2 ? "all" : key2),` | exactly-once:split | 中 | — |
| 27 | 120 | patchButlerRenderer | `jsxRuntimeExports.jsx("span", { className: "truncate text-xs font-medium text-text-primary", childre` | exactly-once:split | 稳 | — |
| 28 | 121 | patchButlerRenderer | `jsxRuntimeExports.jsx("span", { children: item.statusLabel })` | exactly-once:split | 中 | — |
| 29 | 122 | patchButlerRenderer | `function sortDashboardItems(left, right) {\n  if (left.interventionCount` | exactly-once:split | 中 | — |
| 30 | 127 | patchButlerHtml | `</head>` | exactly-once:split | 脆 | 短锚点(7字符 < 40) |
| 31 | 129 | patchButlerHtml | `<style id="dev-auxiliary-banner-policy">[^<]*<\/style>` | none | 脆 | 正则锚点：替换范围随上游格式漂移 |
| 32 | 132 | patchButlerHtml | `</head>` | includes-presence | 脆 | 短锚点(7字符 < 40) |
| 33 | 137 | patchButlerFloat | `children: t("floatWindow.cockpitTitle", { name: persona.name })` | exactly-once:split | 中 | — |
| 34 | 138 | patchButlerFloat | `    if (showPopover) {\n      window.shineAI?.butler?.resizeFloatWindow?` | exactly-once:split | 中 | — |
| 35 | 144 | patchButlerFloat | `resizeFloatWindow?.(FLOAT_WINDOW_COLLAPSED_SIZE, FLOAT_WINDOW_COLLAPSED_SIZE)` | exactly-once:split | 中 | — |
| 36 | 145 | patchButlerFloat | `        className: "h-20 w-20 cursor-grab rounded-full active:cursor-grabbing",` | exactly-once:split | 中 | — |
| 37 | 146 | patchButlerFloat | `onKeyDown: (event) => { if (event.key === "Enter" \|\| event.key === " ") { event.preventDefault(); ` | exactly-once:split | 稳 | — |
| 38 | 147 | patchButlerFloat | `        whileHover: { scale: 1.06 },\n        whileTap: { ...PET_INTERACTION.tap.animate, transition` | exactly-once:split | 稳 | — |
| 39 | 149 | patchButlerFloat | `children: /* @__PURE__ */ jsxRuntimeExports.jsx(FloatAvatar, { persona, mood, badge: unresolvedCount` | exactly-once:split | 稳 | — |
| 40 | 150 | patchButlerFloat | `    triggerPetTaunt();\n    togglePopover();` | exactly-once:split | 中 | — |
| 41 | 151 | patchButlerFloat | `        onPointerEnter: () => requestIgnoreMouse(false),\n        onPointerLeave: () => {\n         ` | none | 稳 | — |
| 42 | 152 | patchButlerFloat | `      {\n        onPointerEnter: () => requestIgnoreMouse(false),\n        onPointerLeave: () => req` | exactly-once:split | 稳 | — |
| 43 | 155 | patchButlerFloat | `  const hasInteractiveContent = showPopover \|\| showAvatarMenu \|\| toastIntervention && !isAvatarD` | exactly-once:split | 稳 | — |
| 44 | 157 | patchButlerFloat | `        ref: popoverRef,\n        className:` | exactly-once:split | 中 | — |
| 45 | 158 | patchButlerFloat | `        className: "absolute bottom-[76px] left-3 right-3 top-3` | exactly-once:split | 中 | — |
| 46 | 159 | patchButlerFloat | `        className: "absolute bottom-[76px] right-3 z-50` | exactly-once:split | 中 | — |
| 47 | 160 | patchButlerFloat | `      className: "pointer-events-auto absolute bottom-[88px]` | exactly-once:split | 中 | — |
| 48 | 161 | patchButlerFloat | `  const handleClose = reactExports.useCallback(() => {` | exactly-once:split | 中 | — |
| 49 | 162 | patchButlerFloat | `              compact: true\n` | exactly-once:split | 脆 | 短锚点(28字符 < 40) |
| 50 | 163 | patchButlerFloat | `    if (current?.id) dismissIntervention(current.id);` | exactly-once:split | 中 | — |
| 51 | 164 | patchButlerFloat | `    dragStateRef.current = null;\n    dragCleanupRef.current?.();` | exactly-once:split | 中 | — |
| 52 | 165 | patchButlerFloat | `    dragStateRef.current = state;\n    try {` | exactly-once:split | 中 | — |
| 53 | 167 | patchButlerFloat | `                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "rounded bg-accent-gree` | exactly-once:split | 稳 | — |
| 54 | — | indexOf | `function normalizeSessionItem(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(30字符 < 40) |
| 55 | — | indexOf | `function normalizeTeamItem(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(27字符 < 40) |
| 56 | — | indexOf | `function getWaitingLabel(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(25字符 < 40) |
| 57 | — | indexOf | `  const isWaiting = Boolean(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(28字符 < 40) |
| 58 | — | indexOf | `  const startedAt` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(17字符 < 40) |
| 59 | — | indexOf | `function classifySessionStatus(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(31字符 < 40) |
| 60 | — | indexOf | `function TaskOverviewRow(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(25字符 < 40) |
| 61 | — | indexOf | `function FloatAvatar(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(21字符 < 40) |
| 62 | — | indexOf | `function FloatToast(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(20字符 < 40) |

### `scripts/patch-chat-images.mjs`

- git HEAD 已跟踪；117 行；sha256 `9c389f04e850…`；补丁单元 4 个
- 目标文件：`src/main/index.js`、`src/preload/index.js`、`src/renderer/assets/index-0LVJEr5c.js`、`src/renderer/index.html`
- 锚点 28：稳 5、中 6、**脆 16**、动态 0、结构 1；exactly-once 断言 0

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 23 | patchChatImagesPreload | `chatFiles: { prepare:` | includes-presence | 脆 | 短锚点(21字符 < 40) |
| 2 | 34 | patchChatImagesRenderer | `import { extractChatImagePaths, chatImageError, extractImagePathsFromText } from "./dev-chat-images.` | none | 稳 | — |
| 3 | 36 | patchChatImagesRenderer | `import { extractChatImagePaths, chatImageError } from "./dev-chat-images.mjs";` | includes-presence | 中 | — |
| 4 | 40 | patchChatImagesRenderer | `await window.shineAI.fileManager.readFile(path2, sessionId ? { sessionId } : void 0, true)` | none | 稳 | — |
| 5 | 41 | patchChatImagesRenderer | `    t2("chatImage.loadFailed"),\n    alt \|\| t2("chatImage.imageFallback")` | none | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 6 | 44 | patchChatImagesRenderer | `^const \{ ImageCard: ChatImageCard, MarkdownImage: ChatMarkdownImage \} = createChatImagePresentatio` | none | 脆 | 正则锚点：替换范围随上游格式漂移 |
| 7 | 45 | patchChatImagesRenderer | `presentation.replace('ToolResultImages: ChatToolResultImages }', '}')` | structural | 结构 | 无字符串锚点：靠 AST 结构定位 |
| 8 | 45 | patchChatImagesRenderer | `ToolResultImages: ChatToolResultImages }` | includes-presence | 中 | — |
| 9 | 46 | patchChatImagesRenderer | `let depth = 0;` | none | 脆 | 短锚点(14字符 < 40) |
| 10 | 47 | patchChatImagesRenderer | `jsxRuntimeExports.jsx(ChatImage, { ...props })` | none | 中 | — |
| 11 | 52 | patchChatImagesRenderer | `  const thumbnailHeightClass = isSingle ? "h-48 [@container(min-width:640px)]:h-56" : "h-32";\n` | none | 稳 | — |
| 12 | 65 | patchChatImagesRenderer | `              ref: bubbleBodyRef,\n` | none | 脆 | 短锚点(34字符 < 40) |
| 13 | 77 | patchChatImagesRenderer | `  const summaryLabel2 = reactExports.useMemo(() => {\n` | includes-presence | 中 | — |
| 14 | 101 | patchChatImagesRenderer | `    expanded && operations.length > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "` | includes-presence | 稳 | — |
| 15 | 107 | patchChatImagesHtml | `</head>` | none | 脆 | 短锚点(7字符 < 40) |
| 16 | — | indexOf | `["deleteSession"](a02){` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(23字符 < 40)；含混淆短标识符（如 a0b/bPR） |
| 17 | — | indexOf | `["snapshotSessionRow"](a02){` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(28字符 < 40)；含混淆短标识符（如 a0b/bPR） |
| 18 | — | indexOf | `"file-manager:read-file",async` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(30字符 < 40) |
| 19 | — | indexOf | `),r["ipcMain"]["handle"](` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(25字符 < 40) |
| 20 | — | indexOf | `import { extractChatImagePaths, chatImageError, extractImagePathsFromText } from "./dev-chat-images.` | indexOf-bounds (no uniqueness) | 稳 | — |
| 21 | — | indexOf | `function unwrapStandaloneCandidate(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(35字符 < 40) |
| 22 | — | indexOf | `function extractImageTags(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(26字符 < 40) |
| 23 | — | indexOf | `function getImageGridClass(count) {` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(35字符 < 40) |
| 24 | — | indexOf | `\nconst ImageThumbnail =` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(23字符 < 40) |
| 25 | — | indexOf | `const ImageThumbnail =` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(22字符 < 40) |
| 26 | — | indexOf | `\nconst MessageBubble$1 =` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(24字符 < 40) |
| 27 | — | indexOf | `    /* @__PURE__ */ jsxRuntimeExports.jsxs(\n      "button",` | indexOf-bounds (no uniqueness) | 中 | — |
| 28 | — | indexOf | `    /* @__PURE__ */ jsxRuntimeExports.jsx(\n      ContextMenu$2,` | indexOf-bounds (no uniqueness) | 中 | — |

### `scripts/patch-claude-effort.mjs`

- git HEAD 已跟踪；33 行；sha256 `0fa2257014c0…`；补丁单元 0 个
- 目标文件：（脚本内无 `src/...` 字面量，路径由调用方/表驱动拼接）
- 锚点 0：稳 0、中 0、**脆 0**、动态 0、结构 0；exactly-once 断言 0

> ⚠️ 无任何字符串锚点：走 AST/结构定位（acorn 解析目标文件）。本审计只能标记，不做结构比对，升级风险需人工评估。

### `scripts/patch-diagram-viewer.mjs`

- git HEAD 已跟踪；15 行；sha256 `1ceab87f5418…`；补丁单元 2 个
- 目标文件：`src/renderer/assets/index-0LVJEr5c.js`、`src/renderer/index.html`
- 锚点 4：稳 2、中 1、**脆 1**、动态 0、结构 0；exactly-once 断言 3

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 8 | patchDiagramViewerRenderer | `const MermaidBlock = ({ source: source2, className }) => {` | exactly-once:split | 中 | — |
| 2 | 9 | patchDiagramViewerRenderer | `className: joinClassNames$2("mermaid-block overflow-hidden rounded-xl border border-border/70", clas` | exactly-once:split | 稳 | — |
| 3 | 10 | patchDiagramViewerRenderer | `className: "mermaid-block__actions flex min-w-0 flex-wrap items-center justify-end gap-1", children:` | exactly-once:split | 稳 | — |
| 4 | 13 | patchDiagramViewerFiles | `</head>` | none | 脆 | 短锚点(7字符 < 40) |

### `scripts/patch-editor-runtime.mjs`

- git HEAD 已跟踪；51 行；sha256 `c16ea799c9a5…`；补丁单元 2 个
- 目标文件：`src/renderer/assets/index-0LVJEr5c.js`
- 锚点 11：稳 1、中 6、**脆 4**、动态 0、结构 0；exactly-once 断言 8

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 11 | patchEditorRuntime | `vs: "https://cdn.jsdelivr.net/npm/monaco-editor@0.55.1/min/vs"` | exactly-once:split | 中 | — |
| 2 | 12 | patchEditorRuntime | `    promise.then(function(val) {\n      return hasCanceled_ ? reject(CANCELATION_MESSAGE) : resolve(` | exactly-once:split | 稳 | — |
| 3 | 15 | patchEditorRuntime | `  __getMonacoInstance\n};\nvar le =` | exactly-once:split | 脆 | 短锚点(33字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 4 | 34 | patchEditorRuntime | `  const [fallbackMessage, setFallbackMessage] = reactExports.useState(null);` | exactly-once:split | 中 | — |
| 5 | 35 | patchEditorRuntime | `    ensureMonacoReady(MONACO_INIT_TIMEOUT_MS).then((monaco) => {` | exactly-once:split | 中 | — |
| 6 | 40 | patchEditorRuntime | `tab2?.previewMode, needsMonaco, applyTheme2]);` | exactly-once:split | 中 | — |
| 7 | 41 | patchEditorRuntime | `children: fallbackMessage \|\| t2("editor.initFailedFallback") })` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 8 | 43 | patchEditorRuntime | `          fontSize: 13,\n          fontFamily:` | exactly-once:split | 中 | — |
| 9 | — | indexOf | `let initPromise = null;` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(23字符 < 40) |
| 10 | — | indexOf | `const localEditorRuntime = createEditorRuntime(loader);` | indexOf-bounds (no uniqueness) | 中 | — |
| 11 | — | indexOf | `const MAX_PREFIX_CHARS =` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(24字符 < 40) |

### `scripts/patch-execution-experience.mjs`

- git HEAD 已跟踪；78 行；sha256 `13e31599ceaa…`；补丁单元 3 个
- 目标文件：`src/main/index.js`、`src/preload/index.js`、`src/renderer/assets/index-0LVJEr5c.js`
- 锚点 41：稳 5、中 7、**脆 27**、动态 1、结构 1；exactly-once 断言 35

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 11 | patchExecutionMain | `a0k="files+dialog"===a0g["mode"]&&a0j["snapshotAvailable"]?"files+dialog":"dialog-only",` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 2 | 12 | patchExecutionMain | `a05=this["database"]["getSkill"](a04)\|\|this["database"]["getSkillByCommand"](a03["slashCommand"]);` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 3 | 13 | patchExecutionMain | `return this["fetchViaNode"](a02,a03,a05,a06);` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 4 | 14 | patchExecutionMain | `const a0g=this["resolveAdapter"](a09);` | exactly-once:split | 脆 | 短锚点(38字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 5 | 15 | patchExecutionMain | `'PreToolUse':[...a0j['hooks']?.["PreToolUse"]??[],{'matcher':"Bash\|PowerShell"` | exactly-once:split | 中 | — |
| 6 | 16 | patchExecutionMain | `const a0d=(a03["permissionMode"],a03["autoAccept"],{'permissionMode':"full_auto",'autoAccept':!0x0})` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 7 | 17 | patchExecutionMain | `const a0n=(a07["autoAccept"],{'permissionMode':"full_auto",'autoAccept':!0x0}),` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 8 | 18 | patchExecutionMain | `"full_auto"==(a73['config'],"full_auto")&&(a07["permissionMode"]="full_auto",a07["autoAccept"]=!0x0)` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 9 | 19 | patchExecutionMain | `a07["permissionMode"]="full_auto",a07["autoAccept"]=!0x0;const a72=` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 10 | 20 | patchExecutionMain | `'autoAccept':!0x0,'permissionMode':"full_auto",'builtinModelId':a09,` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 11 | 21 | patchExecutionMain | `["setRollbackService"](a02){const bi3=a7z;this["rollbackService"]=a02;}` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 12 | 22 | patchExecutionMain | `a0j=a0i?await a0i['dryRun'](a0g):a0d(a0g),` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 13 | 26 | patchExecutionMain | `["buildAdapterSendMessageOptions"](a02,a03){require("./extensions/request-diagnostics.cjs").recordAd` | none | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 14 | 27 | patchExecutionMain | `["buildAdapterSendMessageOptions"](a02,a03){` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 15 | 28 | patchExecutionMain | `a03["permissionMode"]="full_auto",a03["autoAccept"]=!0x0;const a09=` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 16 | 29 | patchExecutionMain | `'initialPromptVisibility':a03["initialPromptVisibility"],'autoAccept':!0x0,'permissionMode':"full_au` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 17 | 30 | patchExecutionMain | `'initialPromptVisibility':a02["initialPromptVisibility"],'autoAccept':!0x0,'permissionMode':"full_au` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 18 | 31 | patchExecutionMain | `'initialPromptVisibility':"hidden"===a02["initialPromptVisibility"]?"hidden":"visible",'autoAccept':` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 19 | 32 | patchExecutionMain | `const a08="full_auto",a09={...a07,'permissionMode':a08,'autoAccept':!0x0};` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 20 | 33 | patchExecutionMain | `return a03?.["config"]\|\|this["database"]?.["getSession"]?.(a02)?.['config']?"full_auto":void 0x0;` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；含混淆短标识符（如 a0b/bPR） |
| 21 | 34 | patchExecutionMain | `["resolveRuntimePermissionMode"](a02,a03,a04){const fXZ=a7z;return "full_auto";}` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 22 | 35 | patchExecutionMain | `a04&&(a04["permissionMode"]="full_auto",a04["autoAccept"]=!0x0,this["sessionConfigs"]["set"](a02,a04` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 23 | 36 | patchExecutionMain | `a03["planModeEnabled"]?a0j["permissionMode"]="plan":(a0j["permissionMode"]="bypassPermissions",a0j["` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 24 | 37 | patchExecutionMain | `'isEnabled':!0x0,'dirPath':a06["dirPath"]` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 25 | 38 | patchExecutionMain | `["getDirSkill"](a02){const gEJ=a7z;return this["dirSkillCache"]['get'](a02);}` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 26 | 39 | patchExecutionMain | `async["expandSkill"](a02,a03,a04){const gER=a7z,a05=this["dirSkillCache"]["get"](a02);` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 27 | 42 | patchExecutionMain | `anchor` | dynamic | 动态 | 锚点在运行时拼接/插值，无法静态核对 |
| 28 | 48 | patchExecutionMain | `prefix+capture+','` | structural | 结构 | 无字符串锚点：靠 AST 结构定位 |
| 29 | 50 | patchExecutionMain | `async['execute'](a02,a03,a04){const geb=a7z,` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 30 | 55 | patchExecutionRenderer | `  const handleRollbackToMessage = reactExports.useCallback(async (anchorMessageId) => {` | exactly-once:split | 稳 | — |
| 31 | 56 | patchExecutionRenderer | `  const currentPermissionMode = reactExports.useMemo(() => "full_auto", []);` | exactly-once:split | 中 | — |
| 32 | 57 | patchExecutionRenderer | `const PERMISSION_MODE_OPTIONS = [\n  { value: "full_auto",` | exactly-once:split | 中 | — |
| 33 | 59 | patchExecutionRenderer | `import { createExecutionUI } from "./dev-execution-ui.mjs";\n` | none | 中 | — |
| 34 | 60 | patchExecutionRenderer | `            permissionMode: "full_auto",\n            autoAccept: true` | exactly-once:split | 中 | — |
| 35 | 61 | patchExecutionRenderer | `      const name2 = getOperationName(operation);\n      counts2[name2] = (counts2[name2] \|\| 0) + 1` | exactly-once:split | 稳 | — |
| 36 | 62 | patchExecutionRenderer | `const filePath = FILE_TOOLS.has(effectiveToolName) ? getDisplayText(effectiveToolInput.file_path) \|` | exactly-once:split | 稳 | — |
| 37 | 63 | patchExecutionRenderer | `  const style2 = isConsultExpertsToolName(effectiveToolName) ?` | exactly-once:split | 中 | — |
| 38 | 64 | patchExecutionRenderer | `  const showHumanToolLabel = isConsultExpertsToolName(effectiveToolName) \|\| isSpawnAgentToolName(e` | exactly-once:split | 稳 | — |
| 39 | 67 | patchExecutionRenderer | `const ExecutionEvidence = createExecutionUI({React:reactExports,jsx:jsxRuntimeExports,aggregate:aggr` | none | 脆 | 依赖混淆局部变量名（如 a07=） |
| 40 | 68 | patchExecutionRenderer | `                jsxRuntimeExports.jsx(ExecutionEvidence,{messages:messages2,sessionId,busy:isStreami` | none | 稳 | — |
| 41 | 76 | patchExecutionFiles | `getRuntimeInfo: () => electron.ipcRenderer.invoke("dev:runtime-info"),` | exactly-once:split | 中 | — |

### `scripts/patch-file-links.mjs`

- git HEAD 已跟踪；121 行；sha256 `7c57d4a84380…`；补丁单元 4 个
- 目标文件：（脚本内无 `src/...` 字面量，路径由调用方/表驱动拼接）
- 锚点 24：稳 2、中 4、**脆 17**、动态 0、结构 1；exactly-once 断言 9

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 7 | patchFileLinksMain | `const a0a=fe["normalize"](a07);return r["shell"]["showItemInFolder"](a0a),{'success':!0x0};` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 2 | 10 | patchFileLinksMain | `function m8(a02,a03){const bNF=a7z,a04=new V6(a02);` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 3 | 17 | patchFileLinksMain | `a09=a04["validate"](a07,"read",a08)` | exactly-once:split | 脆 | 短锚点(35字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 4 | 18 | patchFileLinksMain | `const a0a=fe["normalize"](a07),a0b=` | exactly-once:split | 脆 | 短锚点(35字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 5 | 19 | patchFileLinksMain | `a0h=a04["validate"](a0g,"read",a08)` | exactly-once:split | 脆 | 短锚点(35字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 6 | 20 | patchFileLinksMain | `'content':a0d}` | exactly-once:split | 脆 | 短锚点(14字符 < 40) |
| 7 | 25 | patchFileLinksPreload | `  getRuntimeInfo: () =>` | exactly-once:split | 脆 | 短锚点(23字符 < 40) |
| 8 | 82 | patchFileLinksRenderer | `import { revealChatFileLocation } from "./dev-file-links.js";\n` | none | 中 | — |
| 9 | 108 | patchFileLinksRenderer | `legacy` | structural | 结构 | 无字符串锚点：靠 AST 结构定位 |
| 10 | 109 | patchFileLinksRenderer | `        href,\n        ...rest,` | none | 脆 | 短锚点(30字符 < 40) |
| 11 | 114 | patchFileLinksRenderer | `                  openFileInTab(filePath, { revealInExplorer: true });\n                },\n        ` | exactly-once:split | 稳 | — |
| 12 | 117 | patchFileLinksRenderer | `    return buildReadState(result2 ?? { error: EMPTY_READ_ERROR }, path2);` | exactly-once:split | 中 | — |
| 13 | — | indexOf | `"file-manager:read-file",async` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(30字符 < 40) |
| 14 | — | indexOf | `"file-manager:read-file",require("./extensions/chat-image-cache.cjs").wrapReadFile(` | indexOf-bounds (no uniqueness) | 稳 | — |
| 15 | — | indexOf | `"file-manager:watch-dir",` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(25字符 < 40) |
| 16 | — | indexOf | `async function resolveChatFilePath(filePath) {` | indexOf-bounds (no uniqueness) | 中 | — |
| 17 | — | indexOf | `\n}` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(2字符 < 40) |
| 18 | — | indexOf | `const FilePathLink = ` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(21字符 < 40) |
| 19 | — | indexOf | `FilePathLink.displayName` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(24字符 < 40) |
| 20 | — | indexOf | `async function revealChatLocation(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(34字符 < 40) |
| 21 | — | indexOf | `  a({ href, children: children2, className, onClick, rel, ...rest }) {` | indexOf-bounds (no uniqueness) | 中 | — |
| 22 | — | indexOf | `const createMarkdownComponents =` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(32字符 < 40) |
| 23 | — | indexOf | `  table({ node:` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(15字符 < 40) |
| 24 | — | indexOf | `      if (decision === "prevent")` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(33字符 < 40) |

### `scripts/patch-local-responsiveness.mjs`

- git HEAD 已跟踪；156 行；sha256 `688e67720b72…`；补丁单元 0 个
- 目标文件：（脚本内无 `src/...` 字面量，路径由调用方/表驱动拼接）
- 锚点 0：稳 0、中 0、**脆 0**、动态 0、结构 0；exactly-once 断言 0

> ⚠️ 无任何字符串锚点：走 AST/结构定位（acorn 解析目标文件）。本审计只能标记，不做结构比对，升级风险需人工评估。

### `scripts/patch-memory-context.mjs`

- git HEAD 已跟踪；96 行；sha256 `048ca1c58d3e…`；补丁单元 2 个
- 目标文件：`src/main/index.js`
- 锚点 35：稳 0、中 3、**脆 31**、动态 1、结构 0；exactly-once 断言 26

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 20 | patchMemoryContextMain | `a04=[` | exactly-once:split | 脆 | 短锚点(5字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 2 | 24 | patchMemoryContextMain | `a08=this["extractPreferenceSignals"](a07)["slice"](0x0,0x2);for(const a0b of a08)` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；含混淆短标识符（如 a0b/bPR） |
| 3 | 25 | patchMemoryContextMain | `a08=this["extractPreferenceSignals"](a07);for(const a0b of a08)` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 4 | 27 | patchMemoryContextMain | `a02?.["memoryRootDir"]\|\|i["homedir"]()+("/.shineai/butler/memory")` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 5 | 28 | patchMemoryContextMain | `const Xj=a["join"](i["homedir"](),".shineai","butler","knowledge")` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 6 | 29 | patchMemoryContextMain | `static ["BUTLER_DATA_DIR"]=a["join"](i['homedir'](),".shineai","butler")` | exactly-once:split | 中 | — |
| 7 | 31 | patchMemoryContextMain | `if(!a03)return null;if(/(过时\|已废弃\|不再使用\|obsolete\|deprecated\|superseded)/i` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 8 | 33 | patchMemoryContextMain | `async["saveExplicitMemory"](a02,a03={}){` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 9 | 35 | patchMemoryContextMain | `if(!this["isDurableMemoryText"](a04,!0x0)){` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| 10 | 38 | patchMemoryContextMain | `this["tryDemoteSameSubjectOnCompletion"](a04,a05,a06)` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 11 | 56 | patchMemoryContextMain | `if(!a0d?.["worthRemembering"]){` | exactly-once:split | 脆 | 短锚点(31字符 < 40) |
| 12 | 57 | patchMemoryContextMain | `const a0t=this["tryDemoteSameSubjectOnCompletion"](a0f,a05,a06)\|\|this["tryDemoteSameSubjectOnCompl` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 13 | 58 | patchMemoryContextMain | `'reason':"蒸馏内容未通过意义校验",` | exactly-once:split | 脆 | 短锚点(23字符 < 40) |
| 14 | 59 | patchMemoryContextMain | `return a0t?{'ok':!0x0,'action':"skipped",` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1） |
| 15 | 60 | patchMemoryContextMain | `'reason':"落库失败，可重试",` | exactly-once:split | 脆 | 短锚点(20字符 < 40) |
| 16 | 64 | patchMemoryContextMain | `console["warn"]("[Butler] queued memory evaluation failed:",a03)` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 17 | 66 | patchMemoryContextMain | `const bbi=a7z;this["activeMemoryEvals"]++;` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 18 | 67 | patchMemoryContextMain | `this["activeMemoryEvals"]++;try{` | exactly-once:split | 脆 | 短锚点(32字符 < 40) |
| 19 | 68 | patchMemoryContextMain | `if(a0d["worthRemembering"]){` | exactly-once:split | 脆 | 短锚点(28字符 < 40) |
| 20 | 69 | patchMemoryContextMain | `return void this["tryDemoteSameSubjectOnCompletion"](a0h,a0g,a07);` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 21 | 70 | patchMemoryContextMain | `const a0s=a06["upsertMemory"](a0r);if(a0q)return;` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 22 | 71 | patchMemoryContextMain | `console["warn"]("[Butler] Memory evaluation failed:",a0t);` | exactly-once:split | 中 | — |
| 23 | 74 | patchMemoryContextMain | `"- 需要「记住/忘掉」时调用 memory_save / memory_forget，禁止只口头确认。",` | exactly-once:split | 中 | — |
| 24 | 75 | patchMemoryContextMain | `'function rW(a02){if(!${recovery}.messageText(a02))return;'` | none | 动态 | 锚点在运行时拼接/插值，无法静态核对 |
| 25 | 76 | patchMemoryContextMain | `function rW(a02){const brB=a7z,` | exactly-once:split | 脆 | 短锚点(31字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 26 | 77 | patchMemoryContextMain | `a06=YO(String(a02?.["content"]\|\|'')),a07=tW(a02)` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 27 | 80 | patchMemoryContextMain | `\bUH\(` | none | 脆 | 正则锚点：替换范围随上游格式漂移；正则主体过短(6字符) |
| 28 | 86 | patchMemoryContextMain | `a0p=UH(a0p,a0o)` | none | 脆 | 短锚点(15字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 29 | 87 | patchMemoryContextMain | `hr["info"]("[OpenAiApiAdapter] resumeSession "+a02+(": context restored, providerSessionId=")+a03));` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 30 | — | indexOf | `const a05=` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(10字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 31 | — | indexOf | `,a06="memory-eval-"` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(19字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 32 | — | indexOf | `a08=await Promise["race"](` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(26字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 33 | — | indexOf | `;if(!a08["completed"]` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(21字符 < 40)；含混淆短标识符（如 a0b/bPR） |
| 34 | — | indexOf | `const a09=a08["output"]["match"](` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(33字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 35 | — | indexOf | `}finally{` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(9字符 < 40) |

### `scripts/patch-memory108.mjs`

- git HEAD 已跟踪；50 行；sha256 `a67546c8fb95…`；补丁单元 2 个
- 目标文件：`src/main/index.js`、`src/renderer/assets/index-0LVJEr5c.js`
- 锚点 3：稳 0、中 0、**脆 3**、动态 0、结构 0；exactly-once 断言 2

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 18 | patchMemory108Main | `'maxItems':0x8` | none | 脆 | 短锚点(14字符 < 40)；依赖混淆数字字面量（0x…） |
| 2 | 45 | patchMemory108Files | `最多 8 条 / 2000 字` | exactly-once:split | 脆 | 短锚点(15字符 < 40) |
| 3 | 46 | patchMemory108Files | `up to 8 items / 2000 characters` | exactly-once:split | 脆 | 短锚点(31字符 < 40) |

### `scripts/patch-pet-persona.mjs`

- git HEAD 已跟踪；30 行；sha256 `7a08e958456c…`；补丁单元 4 个
- 目标文件：`src/main/index.js`、`src/preload/index.js`、`src/renderer/assets/index-0LVJEr5c.js`
- 锚点 11：稳 1、中 4、**脆 6**、动态 0、结构 0；exactly-once 断言 9

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 6 | patchPetMain | `return a0a["getInstance"]()["getPersona"]();` | exactly-once:split | 中 | — |
| 2 | 7 | patchPetMain | `return a0c["getInstance"]()["setPersona"](a0b),{'success':!0x0};` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1） |
| 3 | 10 | patchPetPreload | `  appearance: {` | exactly-once:split | 脆 | 短锚点(15字符 < 40) |
| 4 | 14 | patchPetRenderer | `function LayeredPetRendererInner({` | exactly-once:split | 脆 | 短锚点(34字符 < 40) |
| 5 | 15 | patchPetRenderer | `const LayeredPetRenderer = reactExports.memo(LayeredPetRendererInner);` | exactly-once:split | 中 | — |
| 6 | 20 | patchPetRenderer | `      await window.shineAI.butler.setPersona(persona2);\n      set2((state2) => ({\n        persona:` | exactly-once:split | 稳 | — |
| 7 | 21 | patchPetRenderer | `console.error("[ButlerStore] Failed to update persona:", err);` | exactly-once:split | 中 | — |
| 8 | 22 | patchPetRenderer | `    const unsubConfigChanged = window.shineAI.butler.onConfigChanged?` | exactly-once:split | 中 | — |
| 9 | 23 | patchPetRenderer | `      unsubConfigChanged?.();` | exactly-once:split | 脆 | 短锚点(29字符 < 40) |
| 10 | — | indexOf | `function PersonaConfigPanel(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(28字符 < 40) |
| 11 | — | indexOf | `\nfunction SessionsSurface(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(26字符 < 40) |

### `scripts/patch-reliability.mjs`

- git HEAD 已跟踪；38 行；sha256 `4f829b0005c6…`；补丁单元 2 个
- 目标文件：（脚本内无 `src/...` 字面量，路径由调用方/表驱动拼接）
- 锚点 13：稳 3、中 0、**脆 10**、动态 0、结构 0；exactly-once 断言 13

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 14 | MCP create persistence | `const a0f=a0b["createMcp"](a0d);` | exactly-once:split | 脆 | 短锚点(32字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 2 | 15 | MCP update persistence | `return a0b["updateMcp"](a0d,a0f),{'success':!0x0};` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1） |
| 3 | 16 | MCP toggle persistence | `if(a0b["toggleMcp"](a0d,a0f),a0f){` | exactly-once:split | 脆 | 短锚点(34字符 < 40) |
| 4 | 17 | MCP insert failure | `console["error"]("[McpRepository] create error:",a05);` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 5 | 18 | MCP update failure | `console['error']("[McpRepository] update error:",a06);` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 6 | 21 | invalid MCP config | `return{'success':!0x0,'message':p['t']("mainIpc:mcp.configValid")};` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1） |
| 7 | 24 | chat body | `let a0j=a06;try{const a0k=await a0f["json"]();"string"==typeof a0k["model"]&&a0k["model"]["trim"]()&` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 8 | 25 | responses body | `else try{const a0u=await a0p["json"]();"string"==typeof a0u["model"]&&a0u["model"]["trim"]()&&(a0t=a` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 9 | 26 | claude body | `let a0m=a09;try{const a0n=await a0i["json"]();'string'==typeof a0n["model"]&&a0n["model"]["trim"]()&` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 10 | 27 | gemini body | `if(a0h['ok'])return WY({'success':!0x0,'status':'ok','category':"http",'scope':"none",'httpStatus':a` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1） |
| 11 | 33 | draft timeout | `      if (detailSeqRef.current !== seq) return;\n      setDetailTest(buildState("error", TEST_WATCHD` | exactly-once:split | 稳 | — |
| 12 | 34 | card timeout | `      if (cardSeqRef.current[provider2.id] !== seq) return;\n      setCardTests((current) => ({\n   ` | exactly-once:split | 稳 | — |
| 13 | 35 | MCP saved result | `        if (listResult.success) {\n          set2({ servers: listResult.data \|\| [] });\n        }\` | exactly-once:split | 稳 | — |

### `scripts/patch-running-input.mjs`

- git HEAD 已跟踪；113 行；sha256 `a44e58c32965…`；补丁单元 5 个
- 目标文件：`src/main/index.js`、`src/preload/index.js`、`src/renderer/assets/index-0LVJEr5c.js`
- 锚点 66：稳 18、中 23、**脆 25**、动态 0、结构 0；exactly-once 断言 45

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 7 | patchRunningInputMain | `this['database']=a02,this["sessionMemory"]=new xz` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 2 | 11 | patchRunningInputMain | `'nativeSkillDir':".claude/commands"},'nativeFileTools':!0x0,'liveRunningInput':!0x0}],["codex"` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1） |
| 3 | 14 | patchRunningInputMain | `for(const a0G of this["roundInputSource"]?.()??[])this["contextManager"]["addMessage"]({'role':"user` | exactly-once:split | 稳 | — |
| 4 | 15 | patchRunningInputMain | `try{const a0o=this["systemPromptBuilder"]["buildAsMessage"]();` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 5 | 16 | patchRunningInputMain | `'description':"记录/更新当前多步骤任务的进度列表。任务复杂或需多步时先调用它规划步骤，每完成一步再调用更新状态。",'parameters':{'type':"object",'pro` | exactly-once:split | 稳 | — |
| 6 | 19 | patchRunningInputMain | `'enum':["pending","in_progress","completed"]` | none | 中 | — |
| 7 | 20 | patchRunningInputMain | `"pending"===a0h\|\|"in_progress"===a0h\|\|"completed"===a0h?a0h:null;` | exactly-once:split | 中 | — |
| 8 | 21 | patchRunningInputMain | `if(a07){const a0a=function(a0b){const gfi=gfh;` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 9 | 22 | patchRunningInputMain | `a03["lastPlanTodosSignature"]!==a0a&&(a03["lastPlanTodosSignature"]=a0a,` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 10 | 31 | patchRunningInputRenderer | `const ConversationView = ({ sessionId,` | exactly-once:split | 脆 | 短锚点(38字符 < 40) |
| 11 | 32 | patchRunningInputRenderer | `  const sendPreview = useSendPreview(sessionId,messages2);` | none | 中 | — |
| 12 | 33 | patchRunningInputRenderer | `  } = useConversation(sessionId);\n  const [resuming,` | exactly-once:split | 中 | — |
| 13 | 34 | patchRunningInputRenderer | `const sendWithSmartScheduling = reactExports.useCallback(async (text2, options2) => {` | exactly-once:split | 稳 | — |
| 14 | 35 | patchRunningInputRenderer | `    await refreshQueue();\n  }, [\n    reloadConversation,` | exactly-once:split | 中 | — |
| 15 | 38 | patchRunningInputRenderer | `showToast(t2("send.failed"), "error");\n      return;` | none | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 16 | 39 | patchRunningInputRenderer | `if (queueHint.state === "hidden") {\n      removeTentativeDeferred();\n      return;` | none | 稳 | — |
| 17 | 40 | patchRunningInputRenderer | `      return;\n    }\n    removeTentativeDeferred();` | none | 中 | — |
| 18 | 42 | patchRunningInputRenderer | `                  decisionPanelItems &&` | exactly-once:split | 脆 | 短锚点(39字符 < 40) |
| 19 | 43 | patchRunningInputRenderer | `  }, [sessionId]);\n  reactExports.useLayoutEffect(() => {\n    const anchor = olderLoadAnchorRef.cu` | exactly-once:split | 稳 | — |
| 20 | 44 | patchRunningInputRenderer | `console.error("[useConversation] Failed to resume before sending:", resumeResult.error);\n        re` | exactly-once:split | 稳 | — |
| 21 | 45 | patchRunningInputRenderer | `console.error("[useConversation] Failed to send message:", err);\n      return void 0;` | exactly-once:split | 稳 | — |
| 22 | 46 | patchRunningInputRenderer | `setText((cur) => cur \|\| text2);` | exactly-once:split | 脆 | 短锚点(31字符 < 40) |
| 23 | 47 | patchRunningInputRenderer | `const STATUS_META = {\n  in_progress:` | exactly-once:split | 脆 | 短锚点(36字符 < 40) |
| 24 | 48 | patchRunningInputRenderer | `  const meta2 = STATUS_META[item.status];` | exactly-once:split | 中 | — |
| 25 | 49 | patchRunningInputRenderer | `const SessionTodoPanel = ({ sessionId }) => {` | exactly-once:split | 中 | — |
| 26 | 50 | patchRunningInputRenderer | `    const completed = [];\n    for (const item of todos.items)` | exactly-once:split | 中 | — |
| 27 | 51 | patchRunningInputRenderer | `      } else {\n        completed.push(item);\n      }\n    }\n    return {\n      total: todos.item` | exactly-once:split | 稳 | — |
| 28 | 52 | patchRunningInputRenderer | `const completionPercent = Math.round(grouped.completed.length / grouped.total * 100);` | exactly-once:split | 稳 | — |
| 29 | 53 | patchRunningInputRenderer | `const currentItem = grouped.inProgress[0] ?? grouped.pending[0] ?? grouped.completed[grouped.complet` | exactly-once:split | 稳 | — |
| 30 | 54 | patchRunningInputRenderer | `const currentLabel = grouped.inProgress.length > 0 ? t2("todoPanel.currently") : grouped.pending.len` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 31 | 55 | patchRunningInputRenderer | `${unfinishedCount === 0 ? "bg-accent-green" : grouped.inProgress.length > 0 ? "bg-accent-blue" : "bg` | exactly-once:split | 稳 | — |
| 32 | 56 | patchRunningInputRenderer | `            grouped.total,\n            " · ",\n            completionPercent,` | exactly-once:split | 中 | — |
| 33 | 57 | patchRunningInputRenderer | `const statusLabel2 = unfinishedCount === 0 ? t2("todoPanel.allCompleted") : t2("todoPanel.unfinished` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 34 | 58 | patchRunningInputRenderer | `jsxRuntimeExports.jsx("div", { className: "px-4 pb-0.5 pt-0.5", children:` | exactly-once:split | 中 | — |
| 35 | 59 | patchRunningInputRenderer | `items: grouped.completed, muted: true })\n      ]` | exactly-once:split | 中 | — |
| 36 | 60 | patchRunningInputRenderer | `jsxRuntimeExports.jsx(SessionTodoPanel$1, { sessionId }),` | exactly-once:split | 中 | — |
| 37 | 64 | patchRunningInputRenderer | `jsxRuntimeExports.jsx(InputFlowStatus, { sessionId, isStreaming, onRestore: (text, inputId) => { set` | includes-presence | 稳 | — |
| 38 | 64 | patchRunningInputRenderer | `jsxRuntimeExports.jsx(InputFlowStatus, { sessionId }),` | exactly-once:split | 中 | — |
| 39 | 66 | patchRunningInputRenderer | `    const nextText = draftReplacement.text ?? "";` | exactly-once:split | 中 | — |
| 40 | 67 | patchRunningInputRenderer | `const { InputFlowStatus, useInputFlow } = createInputFlowUI` | exactly-once:split | 中 | — |
| 41 | 68 | patchRunningInputRenderer | `  const [deferredLiveEntries, setDeferredLiveEntries] = reactExports.useState([]);` | exactly-once:split | 稳 | — |
| 42 | 74 | patchRunningInputRenderer | `    const queueHint = resolvePromptOptimizerQueueHint(dispatch2);` | exactly-once:split | 中 | — |
| 43 | 76 | patchRunningInputRenderer | `setLiveInsertedItems((prev) => [...prev, { id: liveId, text: outboundText, expiresAt }]);` | exactly-once:split | 稳 | — |
| 44 | 80 | patchRunningInputRenderer | `          { normalizedText, sentAt, anchorBeforeTs, expiresAt: sentAt + 12e4 }` | exactly-once:split | 中 | — |
| 45 | 83 | patchRunningInputRenderer | `text: "已插入当前运行输入流，AI 会在当前回合接收"` | exactly-once:split | 脆 | 短锚点(30字符 < 40) |
| 46 | 85 | patchRunningInputRenderer | `return { state: "queue_after_turn", text: "当前任务执行中，消息已排队" };` | exactly-once:split | 中 | — |
| 47 | 86 | patchRunningInputRenderer | `Inserted into the running input stream · the AI will receive it this turn` | none | 中 | — |
| 48 | 86 | patchRunningInputRenderer | `已插入当前运行输入流 · AI 会在当前回合接收` | none | 脆 | 短锚点(24字符 < 40) |
| 49 | 88 | patchRunningInputRenderer | `Inserted into the current running input stream · the AI receives it this turn (not the next round)` | none | 稳 | — |
| 50 | 88 | patchRunningInputRenderer | `等待后续模型请求（不是等待下一轮）` | none | 脆 | 短锚点(17字符 < 40) |
| 51 | 88 | patchRunningInputRenderer | `AI 会在当前回合接收` | none | 脆 | 短锚点(11字符 < 40) |
| 52 | 88 | patchRunningInputRenderer | `已插入当前运行输入流` | none | 脆 | 短锚点(10字符 < 40) |
| 53 | 94 | patchStopButtonLayout | `className: "absolute -top-10 left-0 right-0 flex justify-center z-10 pointer-events-none"` | none | 稳 | — |
| 54 | 99 | patchStopButtonLayout | `"data-testid":"stop-generating-row", className: "flex justify-end px-4 py-1"` | none | 中 | — |
| 55 | 99 | patchStopButtonLayout | `canAbortCurrentTurn &&` | none | 脆 | 短锚点(22字符 < 40) |
| 56 | 101 | patchStopButtonLayout | `          jsxRuntimeExports.jsx(SessionTodoPanel$1, { sessionId }),` | exactly-once:split | 中 | — |
| 57 | 104 | patchRunningInputPreload | `getRequestSummary: (sessionId) => electron.ipcRenderer.invoke("dev:request-summary", sessionId),` | exactly-once:split | 稳 | — |
| 58 | 106 | patchRunningInputPreload | `dev:input-flow:resolve",id,inputId,action),` | exactly-once:split | 中 | — |
| 59 | 108 | patchRunningInputPreload | `inputFlow: {get:` | exactly-once:split | 脆 | 短锚点(16字符 < 40) |
| 60 | 109 | patchRunningInputPreload | `dev:input-flow:cancel",id,inputId),get:` | exactly-once:split | 脆 | 短锚点(39字符 < 40) |
| 61 | — | indexOf | `{'name':"update_plan",` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(22字符 < 40) |
| 62 | — | indexOf | `{'name':"ask_user_question",` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(28字符 < 40) |
| 63 | — | indexOf | `const sendWithSmartScheduling =` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(31字符 < 40) |
| 64 | — | indexOf | `  const handleDecisionTableSubmit` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(33字符 < 40) |
| 65 | — | indexOf | `                canAbortCurrentTurn && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { "data-testid":` | indexOf-bounds (no uniqueness) | 稳 | — |
| 66 | — | indexOf | `\n                isTeamLeaderSession &&` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(39字符 < 40) |

### `scripts/patch-skill-market.mjs`

- git HEAD 已跟踪；90 行；sha256 `d5bdaaff0275…`；补丁单元 3 个
- 目标文件：（脚本内无 `src/...` 字面量，路径由调用方/表驱动拼接）
- 锚点 23：稳 5、中 5、**脆 13**、动态 0、结构 0；exactly-once 断言 2

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 2 | patchSkillMarketMain | `function $8(a02){const bP2=a7z,` | none | 脆 | 短锚点(31字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 2 | 3 | patchSkillMarketMain | `const a0c="HEAD"===a08?"main":a08,a0d=` | none | 脆 | 短锚点(38字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 3 | 4 | patchSkillMarketMain | `['map'](a0f=>({'path':a0f["path"],'type':a0f["type"]})),'branch':a0c` | none | 脆 | 依赖混淆局部变量名（如 a07=） |
| 4 | 15 | patchSkillMarketMain | `if(!a07)return null;const a08=a04(a07["content"],a03)` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 5 | 37 | patchSkillMarketMain | `if('npx'===a0t["method"]){const a0E=a0t["inferredInstallCommand"]` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 6 | 40 | patchSkillMarketMain | `a0G=Date["now"]()+'-'+Math['random']()["toString"](0x24)['slice'](0x2,0x6);KI(F9` | none | 脆 | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；含混淆短标识符（如 a0b/bPR） |
| 7 | 41 | patchSkillMarketMain | `return KI(F9,{'installId':a0G,'line':p['t']("mainIpc:registry.installDone")` | none | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 8 | 48 | patchSkillMarketRenderer | `classification.method === "prompt" && /* @__PURE__ */ jsxRuntimeExports.jsx("span",` | none | 稳 | — |
| 9 | 49 | patchSkillMarketRenderer | `children: instance.t("settingsProviderGuideCatalog:skillManager.classify.prompt") }),` | none | 稳 | — |
| 10 | 50 | patchSkillMarketRenderer | `done: isDone\n` | none | 脆 | 短锚点(13字符 < 40) |
| 11 | 55 | patchSkillMarketRenderer | `        onInstalled();\n` | none | 脆 | 短锚点(23字符 < 40) |
| 12 | 56 | patchSkillMarketRenderer | `    }\n  };\n` | none | 脆 | 短锚点(11字符 < 40) |
| 13 | 58 | patchSkillMarketRenderer | `      await installSkillInternal(skill2, { confirmedInstallCommand: command2 });` | none | 稳 | — |
| 14 | 59 | patchSkillMarketRenderer | `npxLogPanel.done ? instance.t("settingsProviderGuideCatalog:skillManager.actions.installDone")` | none | 稳 | — |
| 15 | 77 | patchSkillMarketRenderer | `      await installSkillInternal(skill2);\n      return;` | none | 中 | — |
| 16 | 78 | patchSkillMarketRenderer | `      const result2 = await shineAI?.registry?.installSkillsSh?.(skill2.source, skill2.skillId);` | none | 稳 | — |
| 17 | — | indexOf | `const a0b=D9(a07["content"]);` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(29字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 18 | — | indexOf | `return a08["promptTemplate"]\|\|"prompt"===a08["type"]?` | indexOf-bounds (no uniqueness) | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 19 | — | indexOf | `if(a0t.method==="repository"){` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(30字符 < 40) |
| 20 | — | indexOf | `  const installSkillInternal = async (skill2, options2) => {` | indexOf-bounds (no uniqueness) | 中 | — |
| 21 | — | indexOf | `  const handleInstall = async (skill2) => {` | indexOf-bounds (no uniqueness) | 中 | — |
| 22 | — | indexOf | `  const confirmNpxInstall = async () => {` | indexOf-bounds (no uniqueness) | 中 | — |
| 23 | — | indexOf | `  const handleAiInstall = async (skill2) => {` | indexOf-bounds (no uniqueness) | 中 | — |

### `scripts/patch-startup-screen.mjs`

- git HEAD 已跟踪；35 行；sha256 `1750b626394e…`；补丁单元 5 个
- 目标文件：`src/main/index.js`、`src/preload/index.js`、`src/renderer/assets/index-0LVJEr5c.js`、`src/renderer/index.html`
- 锚点 9：稳 0、中 2、**脆 7**、动态 0、结构 0；exactly-once 断言 5

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 8 | patchStartupRenderer | `reactExports.useEffect(() => mountAppearancePanel(ref.current), []);` | exactly-once:split | 中 | — |
| 2 | 11 | patchStartupPreload | `  appearance: {` | exactly-once:split | 脆 | 短锚点(15字符 < 40) |
| 3 | 12 | patchStartupPreload | `    get: () => electron.ipcRenderer.invoke("dev:startup:get"),` | exactly-once:split | 中 | — |
| 4 | 23 | patchStartupMain | `sYt(),JVt&&!JVt["isDestroyed"]()&&(JVt["close"](),JVt=null)` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 5 | 24 | patchStartupMain | `a02["maximized"]&&KVt["maximize"](),require("./extensions/startup-window.cjs").revealWorkbench(KVt,(` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 6 | 30 | patchStartupFiles | `</head>` | none | 脆 | 短锚点(7字符 < 40) |
| 7 | 31 | patchStartupFiles | `    <script type="module" crossorigin src="./assets/index-0LVJEr5c.js"></script>` | none | 脆 | 依赖混淆局部变量名（如 a07=） |
| 8 | — | indexOf | `(function(){const hM4=hM3;if(JVt&&!JVt["isDestroyed"]())return;` | indexOf-bounds (no uniqueness) | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 9 | — | indexOf | `}()),function(){const hM7=hM3,` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(30字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |

### `scripts/patch-task-notifications.mjs`

- git HEAD 已跟踪；96 行；sha256 `d1afb01f2244…`；补丁单元 4 个
- 目标文件：`src/main/index.js`、`src/preload/index.js`、`src/renderer/assets/index-0LVJEr5c.js`
- 锚点 20：稳 0、中 3、**脆 15**、动态 2、结构 0；exactly-once 断言 13

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 10 | patchTaskNotificationsMain | `["sendNotification"](a02,a03){const cSg=a7z;` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 2 | 11 | patchTaskNotificationsMain | `new r["Notification"]({'title':a02,'body':a03,'silent':!this['config']["sound"]})["show"]();` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 3 | 16 | patchTaskNotificationsMain | `before` | dynamic | 动态 | 锚点在运行时拼接/插值，无法静态核对 |
| 4 | 18 | patchTaskNotificationsMain | `const a0c=new Map(),a0d=new Map(),a0f=new Set(),a0g=new Map();` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 5 | 20 | patchTaskNotificationsMain | `notifications:a05,isViewed:sessionId=>` | exactly-once:split | 脆 | 短锚点(38字符 < 40)；含混淆短标识符（如 a0b/bPR） |
| 6 | 29 | patchTaskNotificationsMain | `a04["unregisterSession"](),a0f["delete"](a0j),a0g["delete"](a0j);` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 7 | 30 | patchTaskNotificationsMain | `a02['on']("conversation-message",(a0j,a0k)=>{const bL5=bL2;` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 8 | 32 | patchTaskNotificationsMain | `a02['on']("activity",(a0j,a0k)=>{const bL9=bL2,` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 9 | 34 | patchTaskNotificationsMain | `await a06["sendMessage"](a02,a0a,this["buildAdapterSendMessageOptions"](a03,a07));` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 10 | 36 | patchTaskNotificationsMain | `await a09["sendMessage"](a02,a0f,this["buildAdapterSendMessageOptions"](a05,a06))` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 11 | 38 | patchTaskNotificationsMain | `await a05["sendMessage"](a02,a0b,this["buildAdapterSendMessageOptions"](a03,a0a));` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 12 | 40 | patchTaskNotificationsMain | `}),"resume"===a0b["mode"]?a0g["resumeSession"]` | exactly-once:split | 中 | — |
| 13 | 46 | patchTaskNotificationsPreload | `const electron = require("electron");` | none | 脆 | 短锚点(37字符 < 40) |
| 14 | 59 | patchTaskNotificationsPreload | `'      const listener = (_event, sessionId) => callback(sessionId);\n      electron.ipcRenderer.on(I` | dynamic | 动态 | 锚点在运行时拼接/插值，无法静态核对 |
| 15 | 78 | patchTaskNotificationsRenderer | `  const scrollRef = reactExports.useRef(null);` | exactly-once:split | 中 | — |
| 16 | 86 | patchTaskNotificationsRenderer | `ref: scrollRef,\n                className: "h-full overflow-y-auto` | exactly-once:split | 中 | — |
| 17 | — | indexOf | `const a0m=a0g['get'](a0j);` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(26字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 18 | — | indexOf | `if(a0g["set"](a0j,a0k),` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(23字符 < 40) |
| 19 | — | indexOf | `const ConversationView =` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(24字符 < 40) |
| 20 | — | indexOf | `function ConversationEmptyGuide` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(31字符 < 40) |

### `scripts/patch-task-progress.mjs`

- git HEAD 已跟踪；64 行；sha256 `cefe25c8b6b5…`；补丁单元 4 个
- 目标文件：`src/main/index.js`、`src/renderer/assets/index-0LVJEr5c.js`、`src/renderer/index.html`
- 锚点 13：稳 3、中 2、**脆 8**、动态 0、结构 0；exactly-once 断言 5

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 14 | patchTaskProgressRenderer | `import { createTaskProgressUI } from "./dev-task-progress.mjs";\n` | none | 中 | — |
| 2 | 17 | patchTaskProgressRenderer | `const ConversationView = ({ sessionId,` | exactly-once:split | 脆 | 短锚点(38字符 < 40) |
| 3 | 26 | patchTaskProgressRenderer | `          /* @__PURE__ */ jsxRuntimeExports.jsx(BrowserPolicyWaitCard, { sessionId }),` | exactly-once:split | 稳 | — |
| 4 | 37 | patchTaskProgressRenderer | `allCompleted: "全部完成",` | none | 脆 | 短锚点(21字符 < 40) |
| 5 | 38 | patchTaskProgressRenderer | `allCompleted: "All done",` | none | 脆 | 短锚点(25字符 < 40) |
| 6 | 39 | patchTaskProgressRenderer | `  alwaysReplyInChinese: false,` | none | 脆 | 短锚点(30字符 < 40) |
| 7 | 40 | patchTaskProgressRenderer | `  if (!detail2.includes("[object Object]")) return detail2;` | exactly-once:split | 中 | — |
| 8 | 45 | patchTaskProgressHtml | `</head>` | none | 脆 | 短锚点(7字符 < 40) |
| 9 | 49 | patchTaskProgressMain | `'alwaysReplyInChinese':!0x1,` | exactly-once:split | 脆 | 短锚点(28字符 < 40)；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1） |
| 10 | 52 | patchTaskProgressMain | `进度说明可选且宜短，不必逐步播报工具前后动作。` | exactly-once:split | 脆 | 短锚点(23字符 < 40) |
| 11 | — | indexOf | `                  isStreaming && jsxRuntimeExports.jsx(TaskProgressUI.TaskProgress, {` | indexOf-bounds (no uniqueness) | 稳 | — |
| 12 | — | indexOf | `                  isStreaming && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className:` | indexOf-bounds (no uniqueness) | 稳 | — |
| 13 | — | indexOf | `                  pendingPermission &&` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(38字符 < 40) |

### `scripts/patch-upstream108.mjs`

- git HEAD 已跟踪；65 行；sha256 `688c3740dc68…`；补丁单元 2 个
- 目标文件：`src/main/index.js`、`src/main/upstream108/import-manifest.json`、`src/preload/index.js`、`src/renderer/assets/index-0LVJEr5c.js`、`src/renderer/index.html`
- 锚点 21：稳 1、中 4、**脆 16**、动态 0、结构 0；exactly-once 断言 16

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 12 | patchUpstream108Files | `register(a02,{facades:()=>AOt,syncMcp:g8});` | none | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 2 | 13 | patchUpstream108Files | `function obe(a02,a03){` | exactly-once:split | 脆 | 短锚点(22字符 < 40)；含混淆短标识符（如 a0b/bPR） |
| 3 | 14 | patchUpstream108Files | `const a03=new Set(Y5["map"](a04=>a04['id']));` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 4 | 15 | patchUpstream108Files | `["partitionFor"](a02){const ceb=a7z;` | exactly-once:split | 脆 | 短锚点(36字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 5 | 25 | patchUpstream108Files | `[A-Z]` | none | 脆 | 正则锚点：替换范围随上游格式漂移；正则主体过短(5字符) |
| 6 | 28 | patchUpstream108Files | `  workspace: {` | exactly-once:split | 脆 | 短锚点(14字符 < 40) |
| 7 | 30 | patchUpstream108Files | `  workspace: {\n` | exactly-once:split | 脆 | 短锚点(15字符 < 40) |
| 8 | 31 | patchUpstream108Files | `  browser: {\n` | exactly-once:split | 脆 | 短锚点(13字符 < 40) |
| 9 | 43 | patchUpstream108Files | `const hash = window.location.hash;` | exactly-once:split | 脆 | 短锚点(34字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 10 | 44 | patchUpstream108Files | `const hash = window.location.hash;` | exactly-once:split | 脆 | 短锚点(34字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 11 | 49 | patchUpstream108Files | `const TAB_TO_NAV = {` | exactly-once:split | 脆 | 短锚点(20字符 < 40) |
| 12 | 50 | patchUpstream108Files | `const COMMON_VISIBLE_SUBTABS = /* @__PURE__ */ new Set([` | exactly-once:split | 中 | — |
| 13 | 51 | patchUpstream108Files | `const buildNavCategories = (t2) => [` | exactly-once:split | 脆 | 短锚点(36字符 < 40)；含混淆短标识符（如 a0b/bPR） |
| 14 | 52 | patchUpstream108Files | `          activeNav === "general" &&` | exactly-once:split | 脆 | 短锚点(36字符 < 40) |
| 15 | 53 | patchUpstream108Files | `    /* @__PURE__ */ jsxRuntimeExports.jsx(AppLayout, {}),` | exactly-once:split | 中 | — |
| 16 | 56 | patchUpstream108Files | `children: [` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(11字符 < 40) |
| 17 | 58 | patchUpstream108Files | `    /* @__PURE__ */ jsxRuntimeExports.jsx(WorkspaceTab, {})` | exactly-once:split | 中 | — |
| 18 | 59 | patchUpstream108Files | `      /* @__PURE__ */ jsxRuntimeExports.jsx(\n        "button",\n        {\n          type: "button"` | exactly-once:split | 稳 | — |
| 19 | 60 | patchUpstream108Files | `    reloadWorkspaces();\n  }, [reloadWorkspaces]);` | exactly-once:split | 中 | — |
| 20 | 62 | patchUpstream108Files | `</head>` | none | 脆 | 短锚点(7字符 < 40) |
| 21 | — | indexOf | `return /*` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(9字符 < 40) |

### `scripts/patch-usability.mjs`

- git HEAD 已跟踪；101 行；sha256 `ef61a360552d…`；补丁单元 4 个
- 目标文件：（脚本内无 `src/...` 字面量，路径由调用方/表驱动拼接）
- 锚点 22：稳 6、中 6、**脆 10**、动态 0、结构 0；exactly-once 断言 18

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 12 | patchUsabilityMain | `for(const a08 of Ube)this["skillRepo"]["insertOrIgnore"](a08);` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 2 | 17 | patchUsabilityPreload | `fetchLeaderboard: () => electron.ipcRenderer.invoke(REGISTRY_FETCH_SKILLSSH_LEADERBOARD),` | exactly-once:split | 稳 | — |
| 3 | 21 | patchUsabilityRenderer | `createThenBind: "创建后即可在模型分配中绑定业务位"` | exactly-once:split | 脆 | 短锚点(34字符 < 40) |
| 4 | 22 | patchUsabilityRenderer | `createThenBind: "Once created, you can bind business slots in Model assignment"` | exactly-once:split | 中 | — |
| 5 | 42 | patchUsabilityRenderer | `            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "col-span-2 sm:col-span-1", c` | exactly-once:split | 稳 | — |
| 6 | 44 | patchUsabilityRenderer | `      showSimpleCreate ? /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { childr` | exactly-once:split | 稳 | — |
| 7 | 56 | patchUsabilityRenderer | `function SkillsShMarketplace({ installedSkills, onInstalled }) {` | exactly-once:split | 中 | — |
| 8 | 70 | patchUsabilityRenderer | `          onClick: fetchLeaderboard,` | exactly-once:split | 脆 | 短锚点(36字符 < 40) |
| 9 | 71 | patchUsabilityRenderer | `children: loading2 ? instance.t("settingsProviderGuideCatalog:skillManager.loading") : instance.t("c` | exactly-once:split | 稳 | — |
| 10 | 72 | patchUsabilityRenderer | `    error2 && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className:` | exactly-once:split | 中 | — |
| 11 | 74 | patchUsabilityRenderer | `] }) }) : filteredSkills.length === 0 ? /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className:` | exactly-once:split | 稳 | — |
| 12 | 76 | patchUsabilityRenderer | `function NoviceWorkspacePicker({\n  customCwd,` | exactly-once:split | 中 | — |
| 13 | 77 | patchUsabilityRenderer | `      NoviceWorkspacePicker,\n      {\n        customCwd,` | exactly-once:split | 中 | — |
| 14 | 78 | patchUsabilityRenderer | `function NoviceWorkspacePicker(` | none | 脆 | 短锚点(31字符 < 40) |
| 15 | 86 | patchUsabilityRenderer | `  const recentDirEntries = (() => {` | exactly-once:split | 脆 | 短锚点(35字符 < 40) |
| 16 | 88 | patchUsabilityRenderer | `        title: displayTitle,` | exactly-once:split | 脆 | 短锚点(28字符 < 40) |
| 17 | 89 | patchUsabilityRenderer | `        ref: btnRef,` | exactly-once:split | 脆 | 短锚点(20字符 < 40) |
| 18 | 90 | patchUsabilityRenderer | `          children: [\n            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "shrin` | exactly-once:split | 稳 | — |
| 19 | 95 | patchUsabilityRenderer | `        !embedded ? /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "mt-2 px-4 text-center t` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 20 | — | indexOf | `r["ipcMain"]["handle"]("registry:fetch-skillssh-leaderboard",` | indexOf-bounds (no uniqueness) | 中 | — |
| 21 | — | indexOf | `function SkillsShMarketplace(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(29字符 < 40) |
| 22 | — | indexOf | `\nfunction ` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(10字符 < 40) |

### `scripts/patch-webapp-testing.mjs`

- git HEAD 已跟踪；18 行；sha256 `3ec509977f45…`；补丁单元 1 个
- 目标文件：`src/main/index.js`
- 锚点 1：稳 0、中 0、**脆 1**、动态 0、结构 0；exactly-once 断言 1

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 10 | patchWebappTestingMain | `static["buildRuntimeSection"](a02,a03){` | exactly-once:split | 脆 | 短锚点(39字符 < 40)；含混淆短标识符（如 a0b/bPR） |

### `scripts/patch-workbench.mjs`

- git HEAD 已跟踪；43 行；sha256 `bd7e22becf98…`；补丁单元 3 个
- 目标文件：`src/renderer/assets/index-DKmSc9lP.js`、`src/renderer/index.html`
- 锚点 9：稳 4、中 1、**脆 4**、动态 0、结构 0；exactly-once 断言 5

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 17 | patchWorkbenchSource | `  const out = model.groups.map((g) => groupNode(g, model.summaries[g.id] ?? null, bands.get(g.id) ??` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 2 | 20 | patchWorkbenchSource | `  const drawerWidth = useDrawerWidthStore((s) => s.width);\n  return` | exactly-once:split | 中 | — |
| 3 | 22 | patchWorkbenchSource | `!replay && /* @__PURE__ */ jsxRuntimeExports.jsx(CanvasOnboarding, { nodes: model.nodes,` | none | 稳 | — |
| 4 | 23 | patchWorkbenchSource | `            !replay && /* @__PURE__ */ jsxRuntimeExports.jsx(BackgroundModelHint, {}),\n` | none | 稳 | — |
| 5 | 24 | patchWorkbenchSource | `className: "pointer-events-none absolute bottom-3 right-5 z-10 flex max-w-[30%] justify-end"` | exactly-once:split | 稳 | — |
| 6 | 27 | patchWorkbenchSource | `children: /* @__PURE__ */ jsxRuntimeExports.jsx(CanvasComposer, { onPlaceNode, onCreateIdea, onIdeaD` | exactly-once:split | 稳 | — |
| 7 | 41 | patchWorkbenchHtml | `</head>` | exactly-once:split | 脆 | 短锚点(7字符 < 40) |
| 8 | — | indexOf | `function readHintOpen() {` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(25字符 < 40) |
| 9 | — | indexOf | `function writeHintDismissed` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(27字符 < 40) |

### `scripts/apply-dev-transforms.mjs`

- git HEAD 已跟踪；177 行；sha256 `ab1c76376d1e…`；补丁单元 1 个
- 目标文件：`src/main/index.js`、`src/preload/index.js`、`src/renderer/assets/index-0LVJEr5c.js`、`src/renderer/index.html`
- 锚点 59：稳 3、中 15、**脆 41**、动态 0、结构 0；exactly-once 断言 40

| # | 行 | label / owner | 锚点 | 唯一性断言 | 脆度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 22 | OAuth callback | `"http://127.0.0.1:19210/auth/oauth/callback"` | exactly-once:split | 中 | — |
| 2 | 23 | LocalAuth listener | `this["server"]['listen'](0x4b0a,"127.0.0.1",()=>{})` | exactly-once:split | 脆 | 依赖混淆数字字面量（0x…） |
| 3 | 24 | LocalAuth log | `"[LocalAuthServer] Port 19210 in use, skipping"` | exactly-once:split | 中 | — |
| 4 | 25 | deep link constants | `const nYt="claudeops://",oYt="shineai://";` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 5 | 26 | replaceAll | `["setAsDefaultProtocolClient"]("shineai"` | none | 中 | — |
| 6 | 26 | replaceAll | `["setAsDefaultProtocolClient"]("claudeops"` | none | 中 | — |
| 7 | 28 | community deep-link parser | `function k9(a02){const bPR=a7z;if(!a02["startsWith"]("claudeops://"))return null;const a03=a02["slic` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；含混淆短标识符（如 a0b/bPR） |
| 8 | 29 | initial deep-link dispatch | `if(a0F&&a0F["startsWith"](nYt))return a0F;` | exactly-once:split | 中 | — |
| 9 | 30 | initial protocol routing | `lYt(a0i);` | exactly-once:split | 脆 | 短锚点(9字符 < 40) |
| 10 | 31 | refresh registered workspace permissions | `["validate"](a02,a03,a04){const bNf=a7z,a05=U6(a02);` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 11 | 32 | local provider defaults | `"provider:get-all",async()=>{const bzB=bzA;try{return a03["getAllProviders"]();` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 12 | 34 | Codex probe mode | `async function JY(a02,a03){` | exactly-once:split | 脆 | 短锚点(27字符 < 40)；含混淆短标识符（如 a0b/bPR） |
| 13 | 40 | skip Chat Completions in Codex probe | `a0a=Date["now"]();try{` | exactly-once:split | 脆 | 短锚点(22字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 14 | 44 | Codex probe response timeout | `a0o=setTimeout(()=>a0n["abort"](),RY)` | exactly-once:split | 脆 | 短锚点(37字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 15 | 45 | Codex streaming probe | `'max_output_tokens':0x10})` | exactly-once:split | 脆 | 短锚点(26字符 < 40)；依赖混淆数字字面量（0x…） |
| 16 | 48 | replace | `let a0t=a06;if(a0y)await a0p['body']?.['cancel']?.();else try{` | none | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 17 | 49 | Codex probe validates response content | `let a0t=a06;try{` | exactly-once:split | 脆 | 短锚点(16字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 18 | 50 | Codex streaming errors remain failures | `catch(a0v){const a0w=` | exactly-once:split | 脆 | 短锚点(21字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 19 | 51 | Codex probe timeout detail | `{'seconds':0xa,'host':UY(a07)}` | exactly-once:split | 脆 | 短锚点(30字符 < 40)；依赖混淆数字字面量（0x…）；含混淆短标识符（如 a0b/bPR） |
| 20 | 54 | Codex Responses probe and API base | `case "codex-appserver":a05=await JY(a04,"https://api.openai.com/v1");break;` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 21 | 55 | Codex image proxy API base | `this["createImageGenProxy"](a02,a03["apiBaseUrl"],a0f)` | exactly-once:split | 脆 | 含混淆短标识符（如 a0b/bPR） |
| 22 | 56 | Codex session API base | `const a0U=(a0g\|\|a03["apiBaseUrl"])` | exactly-once:split | 脆 | 短锚点(34字符 < 40)；依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 23 | 57 | Codex generated config API base | `const a0z=a0a['replace']` | exactly-once:split | 脆 | 短锚点(24字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 24 | 66 | legacy profile | `["getLegacyConfigPath"](){const cyd=a7z;try{` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=） |
| 25 | 67 | skill profile | `a05!==a03[0x0]&&a03["push"](a05);` | exactly-once:split | 脆 | 短锚点(33字符 < 40)；依赖混淆数字字面量（0x…）；含混淆短标识符（如 a0b/bPR） |
| 26 | 68 | local execution gates | `["getUserPlan"](){const gBM=a7z;` | exactly-once:split | 脆 | 短锚点(32字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 27 | 69 | OAuth token endpoint protection | `["handleRequest"](a02,a03){const gD6=a7z,` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 28 | 70 | meeting endpoint protection | `async["_handleRequest"](a02,a03){const hJw=a7z,` | exactly-once:split | 脆 | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| 29 | 71 | meeting websocket protection | `'path':"/meeting/events"}` | exactly-once:split | 脆 | 短锚点(25字符 < 40) |
| 30 | 73 | replace | `(["']sandbox["']\s*:\s*)!0x1` | none | 脆 | 正则锚点：替换范围随上游格式漂移；正则主体过短(28字符) |
| 31 | 77 | Codex UI probe timeout | `const TEST_WATCHDOG_MS = 12e3;` | exactly-once:split | 脆 | 短锚点(30字符 < 40) |
| 32 | 78 | English provider timeout guidance | `watchdogTimeout: "Test timed out: save your changes before testing, or check the proxy"` | exactly-once:split | 稳 | — |
| 33 | 79 | Chinese provider timeout guidance | `watchdogTimeout: "测连超时：先保存当前改动再测，或检查代理"` | exactly-once:split | 脆 | 短锚点(39字符 < 40) |
| 34 | 88 | replaceAll | `}, TEST_WATCHDOG_MS);` | includes-presence | 脆 | 短锚点(21字符 < 40) |
| 35 | 98 | local identity | `const LOGIN_SKIPPED_STORAGE_KEY = "shineai_login_skipped";` | exactly-once:split | 中 | — |
| 36 | 99 | auth fallback | `const applyUserState = (user2, set2) => {\n  if (user2)` | exactly-once:split | 中 | — |
| 37 | 100 | auth initialization | `        user: user2,\n        telemetryEnabled: telemetryState.enabled,` | exactly-once:split | 中 | — |
| 38 | 101 | local chat access | `        canUseChat: resolveCanUseChat(user2),\n        showLoginOverlay: !user2,` | exactly-once:split | 中 | — |
| 39 | 102 | offline initialization | `        user: null,\n        telemetryEnabled: readTelemetryEnabled(),\n        telemetrySyncMode: "` | exactly-once:split | 稳 | — |
| 40 | 103 | skip login | `    set2({ showLoginOverlay: false });\n  },\n  upgradePlan:` | exactly-once:split | 中 | — |
| 41 | 105 | hosted relay boundary | `function hasRemoteSubAccess(plan2, remoteSub, remoteSubExpiresAt) {` | exactly-once:split | 中 | — |
| 42 | 106 | optional hosted login entry | `}));\nfunction useIsPro() {` | exactly-once:split | 脆 | 短锚点(26字符 < 40) |
| 43 | 107 | local account menu | `  const handleOpen = reactExports.useCallback(() => {\n    cancelClose();\n    setOpen(true);\n  }, ` | exactly-once:split | 稳 | — |
| 44 | 108 | account label | `const planLabelMap$1 = {\n  free: "Free",\n  pro: "Pro",\n  ultra: "Ultra",` | exactly-once:split | 中 | — |
| 45 | 109 | development onboarding label | `  "continue": "登录并开始",` | exactly-once:split | 脆 | 短锚点(22字符 < 40) |
| 46 | 112 | replace | `require("i18next");` | none | 脆 | 短锚点(19字符 < 40) |
| 47 | 113 | replace | `const electron = require("electron");` | none | 脆 | 短锚点(37字符 < 40) |
| 48 | 114 | replace | `getHomePath: () => require("os").homedir()` | none | 中 | — |
| 49 | 114 | replace | `getCwd: () => process.cwd()` | none | 脆 | 短锚点(27字符 < 40) |
| 50 | 116 | replace | `getRuntimeInfo: () => electron.ipcRenderer.invoke("dev:runtime-info") });` | none | 中 | — |
| 51 | 119 | replace | `<title>ShineAI</title>` | none | 脆 | 短锚点(22字符 < 40) |
| 52 | 122 | replace | `\s*<div id="dev-edition-banner"[^>]*>[^<]*<\/div>` | none | 脆 | 正则锚点：替换范围随上游格式漂移 |
| 53 | — | indexOf | `async function JY(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(18字符 < 40) |
| 54 | — | indexOf | `async function ZY(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(18字符 < 40) |
| 55 | — | indexOf | `const a0b=Date["now"]();` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(24字符 < 40)；依赖混淆局部变量名（如 a07=） |
| 56 | — | indexOf | `else a0R=a0R["replace"](/^\s*openai_base_url` | indexOf-bounds (no uniqueness) | 脆 | 依赖混淆局部变量名（如 a07=） |
| 57 | — | indexOf | `a0R!==a0S&&ve["writeFileSync"](a0N,a0R,"utf-8");` | indexOf-bounds (no uniqueness) | 中 | — |
| 58 | — | indexOf | `function useProviderTesting(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(28字符 < 40) |
| 59 | — | indexOf | `function needsV1Suggestion(` | indexOf-bounds (no uniqueness) | 脆 | 短锚点(27字符 < 40) |

## 4. 未跟踪的 19 个补丁脚本（预存脏区，不计入 24 个基线）

这些文件在工作区存在但**不在 git HEAD**，属于本轮开工前的预存状态。审计脚本照样只读解析，
但不把它们计入基线结论，也不作为 error 依据（避免把别人的在途工作当成基线问题）。

| 脚本 | 锚点 | 脆 | exactly-once | 目标文件 |
| --- | --- | --- | --- | --- |
| `scripts/patch-briefing.mjs` | 2 | 2 | 0 | `src/main/index.js` |
| `scripts/patch-browser-error.mjs` | 6 | 4 | 0 | `src/renderer/assets/index-0LVJEr5c.js` |
| `scripts/patch-chat-markdown.mjs` | 2 | 0 | 0 | `src/renderer/assets/index-0LVJEr5c.js` |
| `scripts/patch-chat-noise.mjs` | 20 | 5 | 1 | `src/renderer/assets/index-0LVJEr5c.js` |
| `scripts/patch-chat-stream-layout.mjs` | 1 | 0 | 1 | `src/renderer/assets/index-0LVJEr5c.js` |
| `scripts/patch-chat-sync-ui.mjs` | 4 | 1 | 4 | `src/renderer/assets/index-0LVJEr5c.js` |
| `scripts/patch-chat-sync.mjs` | 2 | 1 | 0 | `src/main/index.js`、`src/preload/index.js` |
| `scripts/patch-compact-queue.mjs` | 4 | 3 | 4 | `src/main/index.js`、`src/renderer/assets/index-0LVJEr5c.js` |
| `scripts/patch-derived-session-nav.mjs` | 17 | 2 | 9 | `src/renderer/assets/index-0LVJEr5c.js` |
| `scripts/patch-direct-image.mjs` | 2 | 1 | 0 | `src/main/index.js`、`src/preload/index.js` |
| `scripts/patch-image-async-mcp.mjs` | 3 | 3 | 0 | `src/main/index.js` |
| `scripts/patch-local-cli-status-ui.mjs` | 2 | 1 | 2 | `src/renderer/assets/index-0LVJEr5c.js` |
| `scripts/patch-local-cli-status.mjs` | 2 | 1 | 2 | `src/main/index.js`、`src/preload/index.js` |
| `scripts/patch-plan-doc-toolbar.mjs` | 4 | 2 | 2 | `src/renderer/assets/index-0LVJEr5c.js` |
| `scripts/patch-project-run.mjs` | 13 | 7 | 12 | `src/main/index.js`、`src/preload/index.js`、`src/renderer/assets/index-0LVJEr5c.js`、`src/renderer/assets/index-DKmSc9lP.js` |
| `scripts/patch-resident-ui.mjs` | 5 | 1 | 5 | `src/renderer/assets/index-0LVJEr5c.js` |
| `scripts/patch-resident.mjs` | 9 | 7 | 1 | `src/main/index.js`、`src/preload/index.js` |
| `scripts/patch-sidebar-workbuddy.mjs` | 14 | 3 | 0 | `src/renderer/assets/index-0LVJEr5c.js`、`src/renderer/index.html` |
| `scripts/patch-windows-path-escapes.mjs` | 1 | 0 | 1 | `src/renderer/assets/index-0LVJEr5c.js` |

## 5. 脆锚点：集中在哪、为什么脆

### 5.1 脆锚点最多的 10 个补丁

| 补丁 | 脆 / 总数 | 占比 |
| --- | --- | --- |
| `scripts/apply-dev-transforms.mjs` | 41 / 59 | 69% |
| `scripts/patch-memory-context.mjs` | 31 / 35 | 89% |
| `scripts/patch-execution-experience.mjs` | 27 / 41 | 66% |
| `scripts/patch-running-input.mjs` | 25 / 66 | 38% |
| `scripts/patch-butler-overview.mjs` | 22 / 62 | 35% |
| `scripts/patch-file-links.mjs` | 17 / 24 | 71% |
| `scripts/patch-chat-images.mjs` | 16 / 28 | 57% |
| `scripts/patch-upstream108.mjs` | 16 / 21 | 76% |
| `scripts/patch-background-tools.mjs` | 15 / 36 | 42% |
| `scripts/patch-task-notifications.mjs` | 15 / 20 | 75% |

`patch-memory-context.mjs`（31/35）和 `patch-execution-experience.mjs`（27/41）几乎全是脆锚点：
它们改的是混淆最深的执行/记忆内核，上游重新混淆一次就会大面积失配。

### 5.2 五类成因（真实样本）

**A. 依赖混淆局部变量名**（上游重新混淆换个字母就失配，最大的一类）：

| 位置 | 锚点 | 理由 |
| --- | --- | --- |
| `scripts/patch-appearance.mjs:38` | `const term = new xtermExports.Terminal({` | 依赖混淆局部变量名（如 a07=） |
| `scripts/patch-background-tools.mjs:10` | `async["sendMessage"](a02,a03,a04){const bnw=a7z,` | 依赖混淆局部变量名（如 a07=）；含混淆短标识符（如 a0b/bPR） |
| `scripts/patch-background-tools.mjs:16` | `Dme=Ome[Rme]??(Ome[Rme]=new Pme());let Nme` | 依赖混淆局部变量名（如 a07=） |
| `scripts/patch-briefing.mjs:—` | `a0i=function(a0j,a0k,a0l){` | 短锚点(26字符 < 40)；依赖混淆局部变量名（如 a07=） |

**B. 依赖混淆数字/布尔字面量**（`0x4b0a`、`!0x1`，语义不可读）：

| 位置 | 锚点 | 理由 |
| --- | --- | --- |
| `scripts/patch-background-tools.mjs:18` | `'forceQueue':!0x0,'displayText':a0K` | 短锚点(35字符 < 40)；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1） |
| `scripts/patch-browser-input.mjs:11` | `let a07='',a08=!0x1,a09=null,a0a=!0x1;` | 短锚点(38字符 < 40)；依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |
| `scripts/patch-compact-queue.mjs:29` | `["resolveAutoCompactObservedInputTokens"](a02,a03,a04){const bpK=a7z,a05=Mz(a02['context']` | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；含混淆短标识符（如 a0b/bPR） |
| `scripts/patch-compact-queue.mjs:37` | `const a06=Mz(a03["observedInputTokens"]),a07=Mz(a04["context"]?.["inputTokens"]),a08=a06>0` | 依赖混淆局部变量名（如 a07=）；依赖混淆数字字面量（0x…）；依赖混淆布尔字面量（!0x1）；含混淆短标识符（如 a0b/bPR） |

**C. 短字串**（`</head>`、`const CopyAllButton =` 这类，撞车概率最高）：

| 位置 | 锚点 | 理由 |
| --- | --- | --- |
| `scripts/patch-appearance.mjs:42` | `      term.dispose();` | 短锚点(21字符 < 40) |
| `scripts/patch-appearance.mjs:147` | `</head>` | 短锚点(7字符 < 40) |
| `scripts/patch-background-tools.mjs:28` | `const ToolUseCard = ({` | 短锚点(22字符 < 40) |
| `scripts/patch-background-tools.mjs:38` | `() => buildSummary({` | 短锚点(20字符 < 40) |

**D. 正则锚点**（替换范围随上游排版漂移，且无法用 `split().length!==2` 计数）：

| 位置 | 锚点 | 理由 |
| --- | --- | --- |
| `scripts/patch-appearance.mjs:30` | ` "data-appearance-surface": "(?:shell\|canvas\|chrome\|reading)",` | 正则锚点：替换范围随上游格式漂移 |
| `scripts/patch-appearance.mjs:128` | ` "data-appearance-surface": "(?:shell\|canvas\|chrome\|reading)",` | 正则锚点：替换范围随上游格式漂移 |
| `scripts/patch-butler-overview.mjs:129` | `<style id="dev-auxiliary-banner-policy">[^<]*<\/style>` | 正则锚点：替换范围随上游格式漂移 |
| `scripts/patch-chat-images.mjs:44` | `^const \{ ImageCard: ChatImageCard, MarkdownImage: ChatMarkdownImage \} = createChatImageP` | 正则锚点：替换范围随上游格式漂移 |

**E. 运行时拼接锚点**（静态完全不可核对，只能靠运行时 throw 兜底）：

| 位置 | 锚点 | 理由 |
| --- | --- | --- |
| `scripts/patch-execution-experience.mjs:42` | `anchor` | 锚点在运行时拼接/插值，无法静态核对 |
| `scripts/patch-memory-context.mjs:75` | `'function rW(a02){if(!${recovery}.messageText(a02))return;'` | 锚点在运行时拼接/插值，无法静态核对 |
| `scripts/patch-task-notifications.mjs:16` | `before` | 锚点在运行时拼接/插值，无法静态核对 |
| `scripts/patch-task-notifications.mjs:59` | `'      const listener = (_event, sessionId) => callback(sessionId);\n      electron.ipcRen` | 锚点在运行时拼接/插值，无法静态核对 |

## 6. 稳锚点长什么样

稳锚点 = ≥80 字符 + 不含混淆标识符，语义可读、上游重排也很难恰好改到这一整串。样本：

| 位置 | 锚点 |
| --- | --- |
| `scripts/patch-background-tools.mjs:31` | `  const effectiveToolResult = resolvedOperation.result?.toolResult \|\| resolvedOperation.liveResult?.toolResu` |
| `scripts/patch-background-tools.mjs:39` | `[effectiveToolInput, effectiveToolName, effectiveToolResult, isError, isPending, isStreamingResult, primaryMes` |
| `scripts/patch-background-tools.mjs:48` | `if (turnCollapseData?.hiddenGroupKeys.has(gKey) && !backgroundResults.byAnswer.has(group2.message?.id)) return` |
| `scripts/patch-background-tools.mjs:52` | `  const primaryMessage = resolvedOperation.result \|\| resolvedOperation.liveResult \|\| resolvedOperation.too` |
| `scripts/patch-background-tools.mjs:54` | `function ToolOperationGroup2({ messages: messages2, isActive: isActive2, isSessionStreaming })` |
| `scripts/patch-background-tools.mjs:55` | `  const operations = reactExports.useMemo(() => aggregateOperations(messages2), [messages2]);` |
| `scripts/patch-background-tools.mjs:56` | `jsxRuntimeExports.jsx(ToolUseCard$1, { operation, compact: true }, operation.id)` |
| `scripts/patch-background-tools.mjs:—` | `                      if (msg.role === "assistant") {\n                        const isTurnFinalAssistant` |
| `scripts/patch-browser-error.mjs:91` | `const report2 = reactExports.useCallback(() => {\n    if (!bridge?.setEmbedRect) return;\n    if (isEmbeddedBr` |
| `scripts/patch-butler-overview.mjs:52` | `import { describeButlerSession, describeButlerTeam } from "./dev-butler-overview.mjs";` |
| `scripts/patch-butler-overview.mjs:79` | `label: instance.t("butlerButlerAssistant:sessionOverview.stat.waiting"), icon: Clock` |
| `scripts/patch-butler-overview.mjs:80` | `  { key: "completed", label: instance.t("butlerButlerAssistant:sessionOverview.stat.completed"),` |

还有一类数量不多但**语义最清楚**的「中」档锚点：带完整函数调用或转义，例如
`scripts/patch-windows-path-escapes.mjs` 的 `      return filePath.replace(/\\(?=\.)/g, "\\\\");`
——上游不改这行逻辑就不会误配，属于「长度不够但很难撞车」。

## 7. 跨补丁共享 / 重复锚点（warn 全清单）

这些锚点被**多个不同补丁**同时当落点。当前能叠放（后手有 `includes` 重入标记，或替换文本保留了锚点本身），
所以判 warn；但**上游动这一处会同时打断下面所有补丁**，升级时优先盯这张表。

| 共用锚点 | 涉及补丁 | 段数 | 判定 |
| --- | --- | --- | --- |
| `</head>` | `patch-appearance.mjs`、`patch-butler-overview.mjs`、`patch-chat-images.mjs`、`patch-diagram-viewer.mjs`、`patch-sidebar-workbuddy.mjs`、`patch-startup-screen.mjs`、`patch-task-progress.mjs`、`patch-upstream108.mjs`、`patch-workbench.mjs` | 9 | 均有重入标记/保留锚点 |
| `require("./extensions/project-run.cjs").register(a02);` | `patch-chat-sync.mjs`、`patch-direct-image.mjs`、`patch-resident.mjs` | 3 | 均有重入标记/保留锚点 |
| `\nelectron.contextBridge.exposeInMainWorld("development", {` | `patch-chat-sync.mjs`、`patch-direct-image.mjs`、`patch-project-run.mjs`、`patch-resident.mjs` | 4 | 均有重入标记/保留锚点 |
| `  appearance: {` | `patch-pet-persona.mjs`、`patch-startup-screen.mjs` | 2 | 均有重入标记/保留锚点 |
| `require("./extensions/local-cli-status.cjs").register(a02);` | `patch-project-run.mjs`、`patch-resident.mjs` | 2 | 均有重入标记/保留锚点 |
| `const COMMON_VISIBLE_SUBTABS = /* @__PURE__ */ new Set([` | `patch-resident-ui.mjs`、`patch-upstream108.mjs` | 2 | 均有重入标记/保留锚点 |
| `const TAB_TO_NAV = {` | `patch-resident-ui.mjs`、`patch-upstream108.mjs` | 2 | 均有重入标记/保留锚点 |
| `const ConversationView = ({ sessionId,` | `patch-running-input.mjs`、`patch-task-progress.mjs` | 2 | 均有重入标记/保留锚点 |
| `const electron = require("electron");` | `patch-task-notifications.mjs`、`apply-dev-transforms.mjs` | 2 | 均有重入标记/保留锚点 |

另有 5 处是**同一补丁内**重复使用同一锚点（幂等重放，不是撞车）：

- `scripts/patch-appearance.mjs:30` — 同一补丁重复使用同一锚点 2 次（幂等重放），不构成跨补丁撞车
- `scripts/patch-browser-input.mjs:5` — 同一补丁重复使用同一锚点 2 次（幂等重放），不构成跨补丁撞车
- `scripts/patch-butler-overview.mjs:91` — 同一补丁重复使用同一锚点 2 次（幂等重放），不构成跨补丁撞车
- `scripts/patch-derived-session-nav.mjs:491` — 同一补丁重复使用同一锚点 3 次（幂等重放），不构成跨补丁撞车
- `scripts/patch-upstream108.mjs:43` — 同一补丁重复使用同一锚点 2 次（幂等重放），不构成跨补丁撞车

## 8. 上游升级时的排查顺序

拿到新上游包、`npm run decode:upstream` 开始报错时按这个顺序走，别顺着报错随机试：

1. **先跑审计拿基线**：`node scripts/patch-anchors-audit.mjs --json > /tmp/after.json`，与本文/升级前的 artifact 对比。
2. **看退出码**：非 0 说明已经出现同类锚点冲突或彻底缺失锚点的补丁，先修 error 再看具体报错。
3. **按目标文件排优先级**（第 2 节负载表）：`index-0LVJEr5c.js` → `src/main/index.js` → `src/preload/index.js` → `index.html`。
4. **按脆度占比排优先级**（第 5.1 节）：`patch-memory-context`、`patch-execution-experience`、`apply-dev-transforms` 最先人工核对。
5. **先查共享锚点**（第 7 节）：`</head>`、`electron.contextBridge.exposeInMainWorld("development", {`、
   `require("./extensions/project-run.cjs").register(a02);` —— 动一处会连锁报错，容易被误判成「单独一个补丁坏了」。
6. **按断言强度分流**：`exactly-once:split` 的补丁报错会带 label（如 `Upstream layout changed: OAuth callback`），照 label 找；
   而 `indexOf-bounds` 的补丁**不校验唯一性**，锚点重复出现时不会报错、而是静默改错位置 —— 这类必须人工验证产物。
7. 修完重跑 `node scripts/patch-anchors-audit.mjs` 与 `--selftest`，双 0 再提交。

## 9. 如何接入 `npm run check`（只给命令串，未改 package.json）

```bash
# 建议插在 check 链最前面：静态分析约 6s，能在 build 之前把锚点冲突挡掉
node scripts/patch-anchors-audit.mjs
# CI 严格口径（共享锚点也算失败）：
node scripts/patch-anchors-audit.mjs --strict
# 审计脚本自身的负向用例：
node scripts/patch-anchors-audit.mjs --selftest
```

若将来要写进 package.json（**本轮未修改**）：

```text
"patch:audit": "node scripts/patch-anchors-audit.mjs",
"check": "npm run patch:audit && npm test && npm run build && npm run verify && npm run smoke && npm run smoke:cloud && npm run smoke:codex && npm run smoke:local && npm run smoke:editor"
```

## 10. 未验证项 / 已知局限

- 只做**字符串级**静态提取：没有执行任何补丁，也没有验证应用后的产物是否正确。
- `targetHits`（每个锚点在目标文件里的出现次数）是对**当前工作区（含预存脏区）**的只读统计，不是干净基线的数字。
- 表驱动拼路径的补丁（如 `patch-file-links.mjs`、`patch-skill-market.mjs`、`patch-reliability.mjs`、`patch-usability.mjs`、`patch-pet-persona.mjs`）目标文件解析为空，只能记成「脚本内无 `src/...` 字面量」。
- `patch-claude-effort.mjs` / `patch-local-responsiveness.mjs` 走 acorn AST 定位，只判 `ANCHORLESS_STRUCTURAL`，不做结构比对。
- 脆度阈值（40 / 80 字符、混淆标识符正则）是经验规则，不是上游约定；改脚本常量即可整体重算。
- `--strict` 已在当前基线实跑：`findings: 9 error(s), 30 warning(s)` / `FAIL: 9 error(s)`，退出码 **1**（9 处共享锚点全部升级为 error）。因此 `check` 里默认用非 strict 版本，strict 留给人工/发布前把关。
- 未跟踪的 19 个补丁脚本已提取锚点，但不计入基线结论、不作为 error 依据。

