# ShineAI 产品设计（按 10 个功能域）· 2026-11-14

> 这是**给你审阅的设计文档**，不是实现计划、不是接口契约、不是验收报告。
> 本轮没有写任何实现代码，没有改动渲染层，没有跑任何功能验证。文档里的每个数字都能用附录 A 的命令复算。

| 项 | 值 |
|---|---|
| 基线 | `main@fa321a0`（主工作区） |
| 交付物 | 本文件（唯一新增文件） |
| 输入产物 | `artifacts/design/01-current-surface.md`（现状 291 行）、`02-dsh-ui-patterns.md`（dsh 结构提取 598 行）、`03-module-designs.md`（十域设计正文 941 行） |
| 对照仓库 | dsh `main` 提交 `39163dd`，路径 `/tmp/dsh-analysis`，**只读**，未向 ShineAI 搬运任何代码 |
| 工作区状态 | 135 项预存在脏区（20 D / 37 M / 78 ??），本轮**未清理、未 stash、未 revert、未提交** |

---

## 0. 怎么读这份文档

### 0.1 验证范围声明

**这份文档里没有任何东西被运行验证过。** 具体说：

1. **没写代码**。`src/main`、`src/preload`、`src/renderer`、`package.json`、`archive/` 一个字节没动；没写实现、没写测试、没写补丁脚本。
2. **没跑功能**。没启动应用、没跑 smoke、没跑 `npm run check` / `npm run build`（跑构建会污染 `out/`，对文档产出无意义）。
3. **UI 结构一律未确认**。`src/renderer/assets/index-0LVJEr5c.js` 等是混淆打包产物，本轮只读文件名与字节数，**不解读语义**。所以本文所有「目标 UI 形态」都是**设计意图**，不是对现状的陈述；所有「现状」段只写能从通道台账、可读扩展源码（`src/main/extensions/*.cjs`）、补丁脚本和已跟踪文档里核到的东西。
4. **数字来源**：`docs/IPC_INVENTORY.md` 台账、`docs/PATCH_ANCHORS.md`、`docs/ARCH-FOUNDATION-2026-11-14.md`、`docs/ARCH-COMPARISON-DSH-2026-11-13.md`、以及附录 A 里逐条列出的实跑命令。**拿不到的写「未确认」，不推测填充。**
5. **dsh 侧细节**只写 02 实际读过 README/源码后记录的内容；02 标注「未确认」的（例如各包空态文案、`ui-workspace` 全量行为），本文不引用。

### 0.2 阅读指引

三种读法，按你的身份选：

| 你是 | 读这些 | 可以跳过 |
|---|---|---|
| **产品/决策者**（要拍板） | §1.1 总览表 → §4 决策点（11 项，重点） → §5 依赖顺序 → §7 五个重点位置 | §2 正文里的 ①②④⑦、§3 全文 |
| **设计/前端负责人**（要看形态） | §2.0 共用基准 → §2.1–§2.10 每个域的 ③（目标 UI 形态）和 ⑧（验收） → §3 与 dsh 的关系 | §1.3 底座数字、附录 A |
| **工程负责人**（要看代价） | §1.1 总览表的「需新 IPC」列 → 各域 ⑤（依赖） → §6 未验证项 → 附录 A | ③ 的交互细节 |

全文章节顺序固定：`0 怎么读 → 1 总览 → 2 十域正文 → 3 与 dsh 的对应 → 4 决策点 → 5 实施依赖顺序 → 6 未验证项 → 7 审阅重点 → 附录 A/B`。

### 0.3 术语统一（本文只用这一套词）

合成过程中发现 01/02/03 三份产物对同一件事有不同叫法，这里定死，正文不再换词：

| 术语 | 定义 | 曾出现的别名 |
|---|---|---|
| **功能域 / D1–D10** | 本文的十个设计单元，编号固定（D1 会话与消息呈现 … D10 通知与后台） | 「模块」「域」「板块」 |
| **平行外壳** | 在现有编译产物之外**另起一套渲染层**接管 UI，通过既有 IPC 通道读数据。不是改产物，也不是改主进程 | 「新外壳」「独立前端」 |
| **补丁路线** | 继续用 `scripts/patch-*.mjs` 在构建期往产物里插代码 | 「现有路线」「注入路线」 |
| **执行带** | 会话消息流里「一次工具/命令调用 = 一行可折叠条目」的呈现形态（D1 定义，D5 消费） | 「工具卡」「工具行」 |
| **内容卡** | 图片/文件/图表/附件共用的外框骨骼（标题行 + 内容 + 操作行），只换内芯（D1 定义，D4 复用） | 「富媒体卡」「附件卡」 |
| **座位** | 输入区附近一个**位置固定、可空**的槽（模式胶囊、队列条、问题卡都坐在座位上） | 「slot」「插槽」 |
| **状态点** | `idle 灰 / blocked 橙 / running 动画 / done 绿` 四态语义，位置与含义全局唯一 | 「状态灯」「指示灯」 |
| **G-1 … G-8** | `docs/ARCH-COMPARISON-DSH-2026-11-13.md` §8 的架构缺口编号，本文只引用不改写 | 「缺口」「问题编号」 |
| **HEAD 口径 / 工作区口径** | 台账两种统计范围：HEAD=已跟踪文件；工作区=磁盘含未跟踪。**两者不可混用、不可相加** | 「仓库口径」「本地口径」 |

### 0.4 三条全局判断（十个域都建立在它上面）

**判断 A：渲染层是编译产物，仓库里没有可改的 UI 源码。**
`git ls-files src/renderer` = 1685 个文件，全部是 `index.html` / `startup.html` / `monaco/` / `assets/` 打包产物与 `dev-*` 旁挂资产。所以「改 UI」在现工程里只有两条路：**构建期打补丁**，或**另起外壳**。这不是设计偏好，是工程现状的强制约束。

**判断 B：现有 UI 变更已经在付一笔很贵的维护税。**
HEAD 口径 `docs/PATCH_ANCHORS.md` 实测：25 个脚本 / 69 个补丁单元 / **475 个锚点**（stable 69 / caution 109 / **brittle 292**）/ 0 error、13 warning。含义：每跟一次上游版本，就有 292 个脆锚点要逐条复验。这是「继续打补丁」的税基，也是「做外壳」的最强论据。

**判断 C：preload 是通用转发层，没有通道白名单，也没有类型契约。**
`src/preload/index.js` 用 `contextBridge` 暴露通用 `ipcRenderer` 转发。后果：外壳能调任意通道，但「台账有、没人调用」与「有人调用、台账没有」**都无法静态断言**（台账 §已知局限）。所以本文每个域的 ⑤ 只能写到「命名空间 + 通道数」级别，写不出字段级契约——这是限制，不是遗漏。

---

## 1. 一页总览

### 1.1 总览表

| # | 功能域 | 优先级 | 工作量 | 需新 IPC | 属平行外壳范围 | 一句话理由 |
|---|---|---|---|---|---|---|
| **D1** | 会话与消息呈现 | **P0** | L | 否（复用 `session:` 70 / `session-chat:` 8）<br>可选 +1 事件通道 | **是**（主路径，最高风险面） | 外壳第一屏就是它；流式与滚动锚定不能靠补丁反复修 |
| **D2** | 输入与编排 | **P0** | L | 是（1–2 个） | 是 | 发送/排队/打断三态语义已在通道层存在，UI 没表达 |
| **D3** | 会话管理 | P1 | M | 是（1–3 个，最小 1 个撤销） | 是 | 侧栏是全应用点击最密集区，误删无撤销 |
| **D4** | 工作区与文件 | P1 | L | 是（1–2 个） | 是（编辑器内核保留原产物） | **11** 个命名空间语义重叠（8 个文件动作 + 3 个系统壳），「打开」无单一决策 |
| **D5** | 工具与终端 | **P0** | L | 是（1–4 个，含 1 个事件推送） | 是 | 主进程 ask 词表已就绪但**无渲染层通道**，确认态缺失 |
| **D6** | 模型与能力配置 | P1 | M | 否（可选 +1 只读） | 是 | 31 个 provider 通道要收敛成三层信息架构 |
| **D7** | 技能与 MCP 与市场 | P1 | L | 是（1–2 个，可见性） | 是 | G-6 可见性无显式裁剪证明、G-8 市场无离线索引 |
| **D8** | 多智能体与团队 | P2 | L | 是（2–3 个，含事件流） | 是（第二批） | 铺 95 个编排通道要读成一个「谁在干什么」 |
| **D9** | 外观与设置 | **P0** | M | 是（4 个**改名** + **1 个净新增**，取决于 D-09） | 是（底座，必须最先） | 所有域共用主题/密度/材质/焦点环；底座不定则各域各自发明 |
| **D10** | 通知与后台 | P1 | M | 是（2–4 个，`notification:activity` 为可选） | 是 | 5 类通知来源没有统一入口，免打扰只覆盖 toast |

### 1.2 汇总与两处口径说明

- **优先级分布**：P0 四域（D1 / D2 / D5 / D9）、P1 五域（D3 / D4 / D6 / D7 / D10）、P2 一域（D8）。
- **外壳覆盖**：十域**全部**落在平行外壳范围内；其中 D4 的编辑器内核（Monaco）与 D8 整域排在第二批（见 §5）。
- **净新增通道**：按逐域 ⑤ 的**最小集求和 = 9**、**最大集求和 = 19**（标「是」的 7 个域：D2 1–2 / D3 1–3 / D4 1–2 / D5 1–4 / D7 1–2 / D8 2–3 / D10 2–4），占现有 **857** 唯一通道的 1.0–2.2%。若再叠加 D1 / D6 的 2 个可选只读/事件通道与 D9 的 `surface-window:set-background`，全局上限 **22**。D9 另有 4 个 `appearance:*` 是**改名**、不计入。区间宽度由 §4 决策点 **D-11** 的审批口径决定，实现阶段应按最小集收敛。

口径说明（合成时对 03 的两处订正，均为**同一张表内自相矛盾**，此处统一）：

1. **D9 的「需新 IPC」列**：03 总览表写「否」，但 03 的 D9⑤ 与决策点 D-09 都要求把 `dev:appearance:*` 4 个通道正式化为 `appearance:*` 并双注册过渡，④ 另要 1 个 `surface-window:set-background`。**订正为「是（4 个改名 + 1 个净新增）」**——4 个改名通道是既有通道的别名、**不增加净新增能力**（不计入 9–19），第 5 个是真净新增。
2. **D5 的「需新 IPC」区间**：03 总览表写 2–3 个，但其 D5⑤ 列了 `pty:list` + `pty:attach` + `execution:approval-request` + `background:list` 四组。**订正为 1–4 个**，最小集是 1 个（`execution:approval-request`，见 §2.5 与 D-06）。

### 1.3 现状底座（十个域共用的数字，全部可复算）

| 事实 | 数值 | 出处 |
|---|---|---|
| 唯一 IPC 通道（HEAD 口径） | **857** | 附录 A #1（`--check --tracked-only` exit 0） |
| 注册点（HEAD 口径） | **923**（双引号 835 / 单引号 22 / 未确认 66），handle 850 / on 7 | 同上 |
| 命名空间数 | **102**（取自 `--json --tracked-only` 的 `namespaces.length`；`rg -c '^### \`' docs/IPC_INVENTORY.md` 亦为 102，可交叉校验） | 附录 A #2 |
| 工作区口径（并列参考，**不可与 HEAD 混用**） | 932 注册点 / 864 唯一通道 / 双引号 833 / 单引号 31 | 01 §0.1 |
| 主进程入口 | `src/main/index.js` 17,033,483 B（单行混淆，含 837 个通道） | 附录 A #3 |
| 可读扩展层 | HEAD **52** 个 `.cjs` / 工作区 **63** 个 / 未跟踪 **11** 个 | 附录 A #4 |
| 扩展自有通道 | **20 个注册点 / 8 个文件**（唯一能「按文件追溯到通道」的部分） | 01 §3 |
| 构建期补丁 | HEAD **24** 个 `patch-*.mjs` + 1 个驱动 | 附录 A #5 |
| 补丁锚点 | **475**（stable 69 / caution 109 / **brittle 292**），0 error / 13 warning | `docs/PATCH_ANCHORS.md` |
| 渲染层产物 | `src/renderer/assets` **44,503,556 B ≈ 42.4 MiB**（工作区磁盘口径，`du -sb`）；HEAD 已跟踪 **1562** 个文件 / 工作区 **1569** 个 | 附录 A #6 |
| `dev-*` 旁挂资产 | HEAD **30** / 工作区 **38**；`index.html` HEAD 实际引用 **9** 个 | 附录 A #6、#7 |
| 窗口级 chunk | **12** 个（`BrowserWindowApp`、`SessionChatWindow`、`ButlerFloatWindow`、`SurfaceWindow`、`TerminalDockPanel`、`MissionControlWindowPage`、`MeetingWindow`、`ScreenShareWindow`、`ScreenshotEditor` 等） | 01 §1 |
| smoke / 单测 | HEAD **43** 个 `*-smoke.mjs`（+总入口）；**40** 个 `test/*.test.{cjs,mjs}` | 01 §0.3 |
| 内置资源 | `resources/builtin-skills/` **11** 项；`resources/builtin-mcps/shineai-claw` **1** 项 | 01 §0.3 |

**HEAD 里 `index.html` 实际引用的 9 个 `dev-*`**（这是判断「哪些 UI 补丁真的生效」的唯一硬证据，各域 ① 段反复用到）：
`dev-appearance.css`、`dev-chat-images.css`、`dev-diagram-viewer.css`、`dev-sidebar-space-list.css`、`dev-startup.css`、`dev-startup.js`、`dev-storage-migration.js`、`dev-task-progress.css`、`dev-workbench.css`。

> **合成时订正（03 → 本文）**：03 的 D1① 写「`index.html` 里已挂载 `dev-chat-images.css`、`dev-task-progress.css`、`dev-chat-workbuddy.css` 等」。实测 `dev-chat-workbuddy.css` **不在** HEAD 的 `index.html` 引用列表里（它是工作区未跟踪资产）。本文改为按实际引用清单陈述。

---

## 2. 十个功能域设计正文

### 2.0 十域共用基准（只写一次，各域不再重复）

十个域的 ③ 段都建立在这套基准上。它来自 `/design` 技能的 `craft-floor` 口径，**不是**本项目的既有实现描述；具体像素值属现有实现，本轮未扫描渲染层语义，标未确认。

**排版**：正文行长 65–75ch；展示级标题 ≤ 6rem；标题字距 ≥ -0.04em。每域至少三档可辨字阶（域标题 / 区块标题 / 正文），层级**先靠字号与留白，后靠颜色**；标题上方留白 > 下方留白。真实文案在每个断点跑一遍，不留「长文案靠截断」的口子。

**间距与层次**：统一间距刻度（绑定项目现有 token，不新造数值），规则是**紧组内聚、组间放大**。一屏内表达层级只用三件套：留白、字号、一档底色差。**禁止**卡片堆叠、禁止嵌套卡片、禁止 `border-left` 式彩色色条强调、禁止渐变文字。

**颜色与材质**：正文与占位文字对比度 ≥ 4.5:1，大字号 ≥ 3:1。彩色表面上次级文字从该色相 tint，不直接降灰。玻璃/模糊只作为有明确目的的材质，不作装饰性底噪——`docs/APPEARANCE.md` 记录了外观版 4→7 的反复修材质/遮挡/清晰度，说明材质面是**长期维护成本**。

**动效**：一个域**只允许一个作者级动效瞬间**，其余状态变化用短促过渡；不要每块同一套入场。流式文本、工具执行、任务进度属**内容驱动动效**，不受此限，但必须有终止态与暂停条件。必须尊重 `prefers-reduced-motion`（降级为无位移、无缩放）。

**状态齐全性**：七个基础态缺一不可——`hover / active / focus-visible / disabled / loading / empty / error`；再加三个常被漏掉的——**中止态**（在跑但可停）、**部分成功态**（批量里一半失败）、**离线/只读态**。空态必须给下一步动作（不写「暂无数据」），错误态必须给恢复动作（不只给原因）。

**可访问性**：全部可达操作用键盘可完成，焦点顺序 = 视觉顺序，焦点环与相邻底色 ≥ 3:1。流式输出、进度、通知容器需 `aria-live`。弹窗只用于「需要打断或需要保护焦点」的任务，只读详情用行内抽屉。

**文案**：控件名用动词，名字即动作（「删除会话」而非「确定」）。错误文案 = 问题 + 恢复路径。

**浏览器原生表面**（本项目尤为重要，因渲染层是产物）：文本选区色、光标色、滚动条、下划线偏移、数字等宽对齐、焦点环——默认都不是任何设计体系的，必须从调色板主题化。

**性能口径**：每个域都要表态首屏可交互 / 面板切换 / 长列表滚动的预算，但本轮**不给毫秒数字**——现有产物没有可信基线测量，写数字就是编造。统一记为「**未确认，需在实现域内先测一次基线**」。

**全局验收项（适用于 D1–D10 全部，各域 ⑧ 不再重复）**：
`node scripts/ipc-inventory.mjs --check --tracked-only` 退出码必须为 `0`。任何域若实际新增或改名通道，必须先用 `--emit-doc` 刷新 `docs/IPC_INVENTORY.md` 台账再提交，否则台账与实测不一致。

---

### 2.1 D1 · 会话与消息呈现

#### ① 现状（证据）

- **通道面**：`session:` **70**，本域直接相关 **10 个**——`list-messages`、`conversation-history`、`conversation-history-paged`、`watch`、`watch-list-graph`、`get-diagnostic-timeline`、`get-change-set`、`get-change-diff`、`rollback-preview`、`translate-text`。另有 `session-chat:` **8**（`open-window` / `close-window` / `minimize-window` / `maximize-window` / `is-maximized` / `set-always-on-top` / `get-always-on-top` / `list-open-windows`）与 `summary:` **4**。
- **两条渲染路径**：主窗口（`BrowserWindowApp-CvsRVRlg.js`）+ **独立聊天窗口**（`SessionChatWindow-D2phsrDJ.js`）。独立窗口有 8 个窗口控制通道，是真正的独立 `BrowserWindow`，不是内嵌面板。
- **可读扩展**：`chat-image-cache.cjs`（87 行，`wrapReadFile` / `removeSessionCopies`）、`chat-file-preview.cjs`（67 行，注册 `dev:chat-file:prepare`）、`image-view-events.cjs`（35 行）。
- **生效的 UI 补丁**（以 `index.html` 引用为准）：`dev-chat-images.css`、`dev-diagram-viewer.css` 两个在 HEAD 生效；`patch-execution-experience.mjs`、`patch-task-progress.mjs` 产出 `dev-execution-*` / `dev-task-progress.css`（后者在 HEAD 生效，但其语义归属 D10）。
- **未跟踪的同域资产**：`dev-chat-reading.css`、`dev-chat-workbuddy.css`（均不在 HEAD `index.html` 引用列表）、`dev-tool-summary.mjs`（11,803 B，无已跟踪补丁注入）。
- **对应文档**：`docs/EXECUTION_EXPERIENCE_2026-10-18.md`、`docs/CHAT-IMAGE-LAYOUT-2026-10-27.md`、`docs/CHAT_IMAGE_PATHS_AND_SESSION_COPIES.md`、`docs/FILE_LINKS.md`、`docs/DIAGRAM_EXPANDED_VIEW.md`。
- **能确认**：分页历史与变更集/回滚预览通道齐全；聊天图片有主进程缓存 + 预检通道；图表查看器有专属资产与 smoke。
- **无法确认**：消息列表虚拟化/懒加载、空/加载/错误态实现、`#root` 内组件结构（打包产物）；`session:watch` 在 UI 侧的实际订阅范围。

#### ② 问题（可感知痛点）

1. **答案与过程在同一视觉层**：模型回答、工具执行卡、思考过程、任务进度四种东西用相近容器并列，长会话里分不清「结论在哪」和「过程在哪」。`patch-execution-experience.mjs` 与 `patch-task-progress.mjs` 的存在本身就是这个问题被反复局部修补的证据。
2. **富媒体靠多个补丁各自修**：图片、文件链接、图表、任务进度是四套独立注入，骨骼不统一；改一处样式要记住四份补丁的锚点。
3. **聊天区缺少单一归属**：聊天相关 `dev-*` 资产有 5 个（`dev-chat-images.css`/`.mjs`、`dev-chat-image-layout.mjs`、`dev-chat-reading.css`、`dev-chat-workbuddy.css`），而 HEAD `index.html` 只引用 **1 个**（`dev-chat-images.css`）→ 改版时互相覆盖。
4. **两条渲染路径的状态同步面极薄**：主窗口与独立会话窗口并存，**923 个注册点中 `on` 类仅 7 处（按注册方式计）**，「滚动位置/折叠状态/未读」要么各存一份、要么靠这 7 个事件硬撑。

#### ③ 目标 UI 形态

**信息架构**：三区纵向——会话上下文条 / 消息流 / 输入区（输入区归 D2）。

- **会话上下文条**：会话名、目录、模式胶囊、分支/worktree 标记。仅一行，可折叠。
- **消息流**：单一滚动容器，按**消息四类**分层——用户（右对齐、轻底）、助手（全文宽、正文）、工具执行（执行带，折叠）、系统/状态（细线、无容器）。

**关键交互**：

- **执行带**：工具与命令默认只显示一行（调用名 + 参数摘要 + 状态点 + 耗时）；展开一次看 stdout/stderr 分段。**禁止默认铺开工具输出。**
- **流式**：回答区逐字出现 + 末尾光标；工具输出走等宽单行更新。滚动锚定策略可选「跟随 / 锁定」。中止后**保留已产出内容**并显示「已中止」，不清空。
- **内容卡统一骨骼**：图片 / 文件 / 图表 / 附件共用同一外框（标题行 + 内容 + 操作行），只换内芯（D4 复用同一套）。
- **错误就地**：消息级错误在消息内给「重试 / 切换 Provider」，非阻断，不弹 modal。

**空态**：新会话显示 3 条可点引导（真实来源为 quick-action / 提示模板通道，不写死文案），不显示「暂无消息」。
**加载态**：首屏 3 行骨架；历史回填用顶部「载入更早」占位块，不整页转圈。
**错误态**：顶部细条 + 重试；历史拉取失败不阻断已加载消息。

#### ④ 功能边界

**做**：会话视图布局、消息四类分层、执行带折叠、内容卡统一骨骼、空/加载/错误/中止态、滚动锚定与流式呈现。
**不做**：不改消息数据结构与发送语义（仍走 `session:send-message` / `send-input`）；不改 SDK 上下文装配（属 D2/D6）；不做消息级富文本编辑（用户消息编辑复用 `session:edit-user-message`）；不新建跨会话全文索引（复用 `session:search-content`）。

#### ⑤ 依赖

| 类型 | 内容 |
|---|---|
| IPC 命名空间 | `session:` 70（本域用约 10 个）、`session-chat:` 8、`summary:` 4 —— **全为既有** |
| 需新增 | 无强制。若要做「滚动/折叠状态跨两窗口同步」，需 **1 个事件通道**（建议 `session:presentation-state`，台账无此通道） |
| 主进程扩展 | 无强制。若新增上述通道，建议加 `src/main/extensions/session-presentation.cjs` 并挂 `extension-registry.cjs` |
| 新增登记项 | ① 两条渲染路径的统一归属（主窗口 vs 独立窗口）；② 4 类富媒体补丁合并为 1 个域级补丁，登记「补丁 → 域」映射，止损锚点清单继续按功能碎片增长 |

#### ⑥ 优先级与工作量

**P0 / L**。外壳第一屏、停留时间最长、状态最多（流式/中止/错误/回填），且现状由多个补丁分别修补——不重写就永远在修。

#### ⑦ 风险与回退

- **风险 1（最高）**：滚动锚定与流式是最容易做坏的两件事，坏的表现是「长会话往上翻就跳」「流式时页面跟着抖」。影响全体用户。
- **风险 2**：只接管两条渲染路径中的一条，会出现「主窗口新的、独立会话窗口还是旧的」的割裂。
- **风险 3**：历史回填与去重处理不当会显示重复消息（`docs/QUEUE-REPEATED-CONTINUE-2026-10-28.md` 记录过同类问题）。
- **回退**：第一版**只接管外层框架**（上下文条 + 消息流容器 + 空/错误态），消息气泡与内容卡仍挂载原产物组件；配「兼容视图」开关一键回退。**禁止**第一版替换消息组件本体（见 D-04）。

#### ⑧ 验收（可测条件）

1. 1000 条消息的会话，滚到顶再回底，位置不漂移、不重复加载。
2. 任一工具执行默认占 ≤ 1 行，展开恰需 1 次点击。
3. 新会话空态显示 3 个可点引导，文案不含「暂无消息」。
4. 中止正在流式的会话：已产出内容保留，界面显示「已中止」。
5. 主窗口与独立会话窗口对同一会话显示相同消息集合（可对比计数）。
6. 键盘：Tab 依次到达上下文条 → 消息流 → 执行带展开按钮，焦点环可见。

---

### 2.2 D2 · 输入与编排

#### ① 现状（证据）

- **通道面**（`session:` 中本域 **18 个**）：`send-input`、`send-message`、`abort`、`get-queue`、`clear-queue`、`remove-queue-message`、`reorder-queue-messages`、`update-queue-message`、`promote-queue-message-interrupt`、`answer-question`、`permission-respond`、`approve-plan`、`optimize-prompt`、`set-plan-mode`、`set-permission-mode`、`set-mode`、`set-reasoning-effort`、`update-plan-stage`。
- **外围命名空间**：`dev:` 20（其中输入流专属 `dev:input-flow:get`/`cancel`/`resolve`/`retry` **4 个**，工作区另有 `dev:input-flow:settle` = 5）、`custom-prompt:` 4、`prompt-insert-template:` 4、`voice:` 10、`quick-action:` 11。
- **可读扩展**：`running-input.cjs`（**工作区 506 行 / HEAD 310 行**；HEAD 内最长是 `upstream108.cjs` **334 行**）、`execution-policy.cjs`（33 行）、`tool-gate-policy.cjs`（62 行）、`turn-snapshot.cjs`（93）、`snapshot-budget.cjs`（91）、`recovery-context.cjs`（88）、`memory-policy.cjs`（157）、`claude-effort.cjs`（50）。
- **生效 UI 补丁**：`patch-running-input.mjs` → `dev-running-input.mjs` + `dev-send-preview.mjs`；`patch-execution-experience.mjs` → `dev-execution-model.mjs` + `dev-execution-ui.mjs`。（注：这三者均不在 HEAD `index.html` 的 9 个引用里，属「由补丁注入但不经 `index.html`」路径——注入机制的精确归属未确认。）
- **能确认**：输入有「挂起/恢复/取消/重试」四态通道；**门禁词表已是四档**——`tool-gate-policy.cjs:12` 的 `VOCABULARY = {allow, allowed-once, ask, deny}`，`:15` 的 `PRECEDENCE = deny > ask > allowed-once > allow`（拒绝优先聚合）。
- **无法确认**：编辑器/输入框的实际组件与快捷键；`dev:input-flow:*` 的调用方（台账不覆盖渲染侧）。

#### ② 问题（可感知痛点）

1. **三种发送意图在 UI 上分不清**：新消息 / 插队到运行中 / 先排队，分别对应 `send-message` / `send-input` / 队列三件套，但用户看到的仍是「一个发送键」。`SEND_DELAY_ANALYSIS_2026-10-20.md`、`SEND_SNAPSHOT_LATENCY_FIX_2026-10-20.md` 说明这条链路已被反复追查。
2. **队列是暗功能**：`get-queue` / `reorder` / `update` / `remove` / `clear` / `promote-...-interrupt` 六个通道齐全，但「用户看得见队列吗」**未确认**；`QUEUE-REPEATED-CONTINUE` 记录的重复继续问题本质是队列状态与 UI 不同步。
3. **模式开关平铺成认知负担**：`set-plan-mode`、`set-permission-mode`、`set-mode`、`set-reasoning-effort`、`set-directory-access-mode`、`update-context-window` 六个维度各有通道；若都做成顶部一排开关，用户发送前要先读六个名词。
4. **辅助输入四套并存**：快捷动作 11、提示模板 4、自定义提示 4、语音 10，是否有统一入口**未确认**，但通道层确实是四套。

#### ③ 目标 UI 形态

**信息架构**：输入区 = 单一条 + 上方状态条 + 右侧动作簇。

- **状态条**（仅运行中出现）：三态明示——「运行中·可排队」「运行中·可打断」「阻塞·等待你回答」。阻塞态在此升起「问题卡」（对应 `answer-question`），**不要跑到消息流里**。
- **队列可视化**：输入框上方横向卡片条，可拖拽排序（`reorder-queue-messages`），每卡可改/删（`update` / `remove`）。这是队列条作为「座位」的占用方式。
- **模式**：收成**一个胶囊 + 一个抽屉**。胶囊只显示当前生效组合（如「计划 · 只读 · 高推理」），点开抽屉逐项改。**禁止六个开关平铺。**
- **辅助输入**：快捷动作 / 提示模板 / 自定义提示 / 语音收进一个「+」菜单，按使用频率排序。

**关键交互**：

- 运行中回车 = 排队（默认），`Ctrl/Cmd+Enter` = 打断并立即发送。**默认值必须写在按钮上**，按钮文案随状态变（不写恒定的「发送」）。
- 输入草稿按会话隔离，切回来不丢（草稿存本地，不触发主进程通道）。
- 语音转写显示波形 + 「停止」；转写结果先落草稿，不自动发送。

**空态**：占位文案随模式变化（计划模式写「描述你要规划的目标」），不用泛化的「输入消息…」。
**加载态**：发送后 0–300ms 内按钮转「已发送」确认态，不等模型响应。
**错误态**：发送失败保留草稿 + 「重试 / 转为排队」两个恢复动作，不静默丢弃。

#### ④ 功能边界

**做**：三态明示、队列可视化与排序、模式收敛为胶囊 + 抽屉、辅助输入合并入口、草稿隔离、发送失败恢复。
**不做**：不改发送语义与重试策略（属主进程/SDK）；不做富文本编辑器（不做 WYSIWYG、不做输入框内 markdown 实时渲染）；不做模板语言/宏；不改 `optimize-prompt` 的提示词算法（只做入口）。

#### ⑤ 依赖

| 类型 | 内容 |
|---|---|
| IPC 命名空间 | `session:`（本域 **18 个**既有）、`quick-action:` 11、`prompt-insert-template:` 4、`custom-prompt:` 4、`voice:` 10、`dev:input-flow:` 4 —— **全为既有** |
| 需新增 | ① 若「发送意图预判」放主进程，需 1 个（建议 `session:preview-input-route`）；② 队列变更若要事件推送而非轮询，需 1 个（建议 `session:queue-event`） |
| 主进程扩展 | 无强制。若做意图判定，建议 `src/main/extensions/input-routing.cjs` 并接 `extension-registry.cjs` 以便 dispose |
| 新增登记项 | ① `dev:input-flow:*` 是开发前缀（4 个通道，其中 `settle` 不在 HEAD），是否提升为正式 `input-flow:` 需登记；② 发送意图判定归属（渲染层本地 vs 主进程）必须写进登记簿，否则两边各实现一份 |

#### ⑥ 优先级与工作量

**P0 / L**。输入区是「每次对话都要过一遍」的唯一入口，且三态语义已在通道层存在、只差 UI 表达——高杠杆改造。

#### ⑦ 风险与回退

- **风险 1**：默认键位改变导致误发/误排队。运行中回车默认排队是行为变更，老用户会当场踩到。缓解：首次出现新行为时给一次性行内提示，不用 modal。
- **风险 2**：队列拖拽与主进程队列顺序不一致会重演 `QUEUE-REPEATED-CONTINUE` 类问题。缓解：以主进程 `get-queue` 为唯一真相，UI 只做乐观更新 + 回滚。
- **风险 3**：草稿以会话 id 为键，会话被删后草稿变孤儿。缓解：草稿带 TTL，删会话时同域清理。
- **回退**：保留「经典发送键」开关，关闭后行为与现版本一致；队列条可隐藏。

#### ⑧ 验收（可测条件）

1. 运行中发送：「排队」与「打断」两条路径各 ≤ 1 次点击，按钮文案明确区分。
2. 连续快速发送 3 次，最终消息集合无重复、无丢失（对照 `QUEUE-REPEATED-CONTINUE` 场景）。
3. 切换会话再切回，草稿内容一致。
4. 队列拖拽排序后，`session:get-queue` 返回顺序与 UI 一致。
5. 阻塞态（模型提问）时，问题卡在状态条位置且 1 屏内可见，不需滚动。
6. 任一模式项变更后，胶囊组合文案同步更新，抽屉内该模式当前值可读。

### 2.3 D3 · 会话管理

#### ① 现状（证据）

- **通道面**：`session:` **70** 的管理子集约 20 个——`create`、`get-all`、`get-by-ids`、`rename`、`ai-rename`、`delete`、`batch-delete`、`restore`、`resume`、`terminate`、`compact-context`、`search-content`、`watch`/`unwatch`/`watch-list-graph`、`is-favorite`/`toggle-favorite`/`get-favorites`、`share`、`share-html:publish`/`revoke`、`set-workspace-id`。
- **交叉命名空间**：`worktree:` **10**（`create`/`remove`/`merge`/`check-merge`/`lifecycle`/`list`/`diff-summary`/`file-diff`/`live-diff-summary`/`live-file-diff`）、`kanban:` **29**（任务板形态的会话组织）、`checkin:` 3、`surface-window:` 2。
- **可读扩展**：`recovery-context.cjs`（88）、`moved-path.cjs`（22）、`rollback-guard.cjs`（67）、`memory108-backup.cjs`（44）。
- **生效 UI 补丁**：`dev-sidebar-space-list.css` 是 HEAD `index.html` 引用的 **唯一**会话管理类资产；`patch-usability.mjs`、`patch-workbench.mjs`（`dev-workbench.css`）也触及侧栏。
- **对应文档**：`docs/USABILITY_2026-10-18.md`、`docs/WORKBENCH_STARTUP.md`、`docs/PROJECT_OPTIMIZATION_2026-10-18.md`。
- **能确认**：有 `watch`/`unwatch` 订阅对；有软删除 + `restore` 与批量删除；`compact-context` 是一等通道；会话可分享并撤销。
- **无法确认**：侧栏列表的实际信息层级、搜索交互、批量操作确认对话框；`watch-list-graph` 的用途（名字可读、语义未确认）。

#### ② 问题（可感知痛点）

1. **删除高风险的通道层没有「撤销」**：`delete` / `batch-delete` 都在，`restore` 的语义是「恢复被归档/中断的会话」，**不等于撤销删除**。用户误删即数据风险。
2. **两套组织形态并存**：会话列表（`session:*`）+ 任务板（`kanban:` 29），分组/排序规则是否一致**未确认**，但用户在同一侧栏里会同时遇到。
3. **侧栏被多补丁反复触碰**：`patch-usability` + `patch-workbench` + `dev-sidebar-space-list.css`，说明「会话列表的视觉」是多处叠加的结果，任何样式决策都难单点修改。
4. **管理通道 20+ ↔ 可读 UI 控制点 1 个**：本仓库对侧栏几乎没有可读控制点，改造必须靠外壳接管。

#### ③ 目标 UI 形态

**信息架构**：左侧栏三段——顶部工作区切换 + 搜索 → 中部会话列表 → 底部固定区（设置/外观/账户）。

- **会话项两层信息**：主行（标题 + 状态点 + 未读/运行标记），次行（目录名 / 最后活动时间，二选一可配置）。**禁止三层以上。**
- **收藏与最近分开**：收藏置顶（复用 `get-favorites` / `toggle-favorite`），其余按活动时间。
- **批量**：进入多选后顶部出现操作条（删除 / 移动工作区 / 收藏）；删除二次确认并显示「将删除 N 个会话、其中 M 个正在运行」。

**关键交互**：

- 行内重命名（双击或 F2），失焦即保存（`rename`）；`ai-rename` 是空标题行内的小按钮，不占常驻位置。
- 拖拽移动工作区（需新增通道，见 ⑤）；**不做自由排序**——顺序由活动时间决定，避免与 `kanban` 排序语义打架。
- 搜索为列表顶部内联输入，输入即过滤，不清空列表结构。
- 右键菜单**捕获点中的那一项**（不随选中项漂移）。

**空态**：无会话时给「新建会话 / 从目录导入」（`workspace:scan-repos` 可用）两条引导。
**加载态**：3 行骨架；批量操作中在操作条显示进度，不锁全栏。
**错误态**：加载失败在列表区顶部细条 + 重试；单条删除失败只标记该行并给重试，不影响其他行。

#### ④ 功能边界

**做**：侧栏信息架构、会话项两层信息、收藏置顶、批量操作与确认、行内重命名、搜索过滤、空/加载/错误/部分成功态。
**不做**：不做无限层级文件夹；不做多窗口拖拽拆分（窗口相关属 `surface-window:`）；不改会话存储格式；不做跨机器会话同步（`org:` 属 D8）。

#### ⑤ 依赖

| 类型 | 内容 |
|---|---|
| IPC 命名空间 | `session:`（约 20 个既有）、`kanban:` 29（只读消费，不扩展）、`workspace:` 9、`worktree:` 10、`surface-window:` 2 —— 全为既有 |
| 需新增 | ① 删除撤销：`session:restore-deleted`（台账无此语义通道）；② 标签/分组持久化：`session:set-labels`；③ 拖拽移动工作区：`session:move-to-workspace`。**最小集只需 ①** |
| 主进程扩展 | 若做删除撤销，需新增 `src/main/extensions/session-trash.cjs`（软删表 + TTL）并接 `extension-registry.cjs` |
| 新增登记项 | 会话组织两套形态（列表 vs `kanban:`）的归属与排序真相源，否则同一会话在两侧顺序不一致 |

#### ⑥ 优先级与工作量

**P1 / M**。痛点真实，但可先用「确认 + 影响面文案」降风险；侧栏重写不必排进外壳第一波。

#### ⑦ 风险与回退

- **风险 1**：侧栏是点击最密集区，误点即误删/误切。缓解：破坏性动作二次确认 + 显示影响面（N 个会话 / M 个运行中）。
- **风险 2**：批量删除与 `kanban:` 视图并发时出现「列表没了、板上还在」。缓解：删除后同时刷新两侧数据源。
- **回退**：外壳只替换侧栏容器与列表项样式，保留原列表数据逻辑与右键菜单；「多选」整体可开关关闭。

#### ⑧ 验收（可测条件）

1. 删除单个会话出现确认，文案含会话标题；批量删除文案含数量与运行中数量。
2. 若实现撤销：删除后 1 步可恢复，恢复后消息数与原会话一致。
3. 会话 500 条时列表首屏可交互（毫秒基线待测）。
4. 行内重命名保存后，重新加载列表标题不丢。
5. 收藏切换后置顶位置即时变化，重启后保持。
6. 键盘可用上下键在列表内移动，Enter 打开会话。

---

### 2.4 D4 · 工作区与文件

#### ① 现状（证据）

- **通道面（11 个命名空间：8 个文件动作 + 3 个系统壳）**：文件动作——`file-manager:` **18**、`git:` **18**、`workspace:` **9**、`worktree:` 10、`knowledge:` **20**、`shared-files:` 5、`fs:` **1**、`folder-opener:` **1**；系统壳——`data-path:` 6、`dialog:` 4、`clipboard:` 3。
- **语义重叠实证**：`file-manager:open-path`、`file-manager:show-in-folder`、`folder-opener:open` 三个通道都在做「打开/定位」；`file-manager:open-in-terminal` 又跨到 D5。
- **编辑器内核**：`src/renderer/monaco/` 已随仓库跟踪（`editor.main.js` 等）——编辑器是内置 Monaco，不是外部编辑器。
- **可读扩展**：`chat-file-preview.cjs`（67，`validateRead`）、`reveal-local-path.cjs`（29）、`moved-path.cjs`（22）、`rollback-guard.cjs`（67）、`turn-snapshot.cjs`（93）、`snapshot-budget.cjs`（91）；`project-run.cjs`（271）**仅工作区**。
- **生效 UI 补丁**：`dev-workbench.css`（HEAD 引用）；`patch-file-links.mjs` → `dev-file-links.js`、`patch-editor-runtime.mjs` → `dev-editor-runtime.js`（二者不在 HEAD `index.html` 的 9 个引用内，注入路径未确认）。
- **对应文档**：`docs/EDITOR_RUNTIME.md`、`docs/FILE_LINKS.md`、`docs/CHAT_IMAGE_PATHS_AND_SESSION_COPIES.md`。
- **能确认**：写前有 Git 基线预算（`snapshot-budget.cjs`）与撤销事务保护（`rollback-guard.cjs`）；文件管理是最大可读功能面之一。
- **无法确认**：文件树/编辑器面板的实际组件与布局；`knowledge:` 资料库面板与 `file-manager:` 的边界；`data-path:` 迁移是否有 UI 入口。

#### ② 问题（可感知痛点）

1. **「打开」没有单一决策**：同一个文件从聊天链接、文件面板、图预览点进去可能走三条不同通道（`patch-file-links.mjs` 专门修的就是这条）。用户侧表现为「有时在编辑器开、有时在系统里开、有时只是定位到文件夹」。
2. **能力分散在 11 个命名空间**（其中 8 个是真文件动作、3 个是系统壳）：设计者拿不到「文件动作该挂哪一层」的唯一答案，UI 只能按通道堆按钮。
3. **缺「打开前先知道类型」的通道**：有 `read-file` / `list-dir` / `get-file-diff`，但没有 `stat`（`fs:` 只有 1 个通道）→ 类型判断只能靠 `read-file` 试探或前端猜扩展名。
4. **只读/权限模式与写操作的关系没有一张表**：`session:set-directory-access-mode` 存在，但「只读模式下哪些写操作被禁」没有统一呈现。

#### ③ 目标 UI 形态

**信息架构**：文件面板 = 左树 + 右预览，两栏；顶部一行面包屑 + 变更集入口。每个分栏**保留自己的一棵树**（宽度、展开、滚动位置独立，不复用同一棵树）。

- **单一「打开」决策表**（唯一真源，判定逻辑只写一处）：文本 → 内置编辑器；图片/音视频 → 查看器；HTML → 内置预览（`html-preview-url`）；目录 → 树内展开；其余 → 系统默认（`show-in-folder` / `open-path`）。
- **变更集**：只做状态 + diff + stage/commit（`git:` 18 个足够），提交信息框内联。
- **worktree**：作为「会话工作目录」的可视标记出现在面包屑，**不单开页面**。
- **预览按类型分派 + 纯文本兜底**：未知扩展名走纯文本，不报「不支持」；不支持预览时给「用系统打开」的扩展位。

**关键交互**：

- 树支持键盘：方向键展开/收起，Enter 打开，Space 预览。
- 预览内改文件：脏标记 + 保存（`write-file`）；只读模式下保存按钮**禁用**，而不是点了才报错。
- 大文件与二进制不尝试进编辑器，直接给系统打开。
- 目录惰性列举，**已展开目录局部刷新**而不是整树重载；图片灯箱与 D1 的内容卡共用同一查看器。

**空态**：未选目录 → 「选择目录 / 导入 VS Code 工作区」（`workspace:import-vscode` / `dialog:select-directory`）。
**加载态**：目录展开行内骨架；diff 加载显示行级占位。
**错误态**：区分「不存在 / 无权限 / 二进制不支持预览」，各给不同恢复动作。

#### ④ 功能边界

**做**：文件面板两栏、打开决策表、变更集视图、只读模式呈现、键盘操作、空/加载/错误态。
**不做**：不做完整 IDE（无多光标高级编辑、无 LSP 补全后台、无断点调试）；不做 git 图形化历史图谱；不改 Monaco 内核与工作区存储格式；不重写 `obsidian:` 4 通道的导出界面。

#### ⑤ 依赖

| 类型 | 内容 |
|---|---|
| IPC 命名空间 | `file-manager:` 18、`git:` 18、`workspace:` 9、`worktree:` 10、`knowledge:` 20、`data-path:` 6、`shared-files:` 5、`dialog:` 4、`clipboard:` 3 —— 全为既有 |
| 需新增 | ① `file-manager:stat`（打开决策前的类型/大小判定）；② 目录变更事件驱动刷新（替代 `watch-dir` 轮询）：`file-manager:watch-event` |
| 主进程扩展 | 无强制。若新增，建议并入 `chat-file-preview.cjs` 附近新增 `file-probe.cjs` 并接 `extension-registry.cjs` |
| 新增登记项 | ① 收敛 `file-manager:open-path` / `folder-opener:open` / `show-in-folder` 三者语义边界（谁负责编辑器打开、谁负责系统打开）；② 只读模式与写通道的对应关系必须登记成一张表，否则每个域各判一次 |

#### ⑥ 优先级与工作量

**P1 / L**。能力齐全但语义分散，整理成本高、不做也不会立刻崩；重写面收敛在面板与决策层，Monaco 内核保留。

#### ⑦ 风险与回退

- **风险 1（安全）**：路径越权。外壳若自行拼路径可能绕过 `set-directory-access-mode`。缓解：路径一律经主进程通道，外壳不做字符串拼接。
- **风险 2**：Monaco 主题独立于应用主题，容器与编辑器可能不匹配。缓解：编辑器主题跟随 D9 定义的主题变量。
- **风险 3**：`watch-dir` 未成对清理导致句柄泄漏（存量 `unwatch-dir` 说明是已知关注点）。
- **回退**：文件面板整体可关闭，回到「聊天里点文件链接」的轻量路径。

#### ⑧ 验收（可测条件）

1. 同一文件从聊天链接、文件树、搜索结果三处打开，落到同一个查看器。
2. 只读模式下保存按钮为禁用态，点击**无写请求发出**（可查日志/通道调用）。
3. 目录含 10000 个文件时树可展开且不冻结（基线待测）。
4. 二进制文件不进入编辑器，直接给系统打开路径。
5. 变更集条数与 `git:get-status` 返回一致。
6. 键盘可完成「展开目录 → 打开文件 → 回到树」全程。

---

### 2.5 D5 · 工具与终端

#### ① 现状（证据）

- **通道面**：`pty:` **6**（`create`/`write`/`resize`/`kill`/`get-output`/`get-shells`）、`browser:` **29**、`screenshot:` **5**（`start-editor`/`editor-ready`/`editor-save`/`editor-cancel`/`editor-complete`）、`screenshare:` **5**、`clipboard:` 3、`session:background-shells:list`/`kill` 2。
- **门禁真实结构（01 已核实源码，是对 G-2 表述的修正）**：
  - `tool-gate-policy.cjs:12` → `VOCABULARY = new Set(['allow','allowed-once','ask','deny'])`；`:15` → `PRECEDENCE = ['deny','ask','allowed-once','allow']`（拒绝优先聚合）。
  - `tool-gate-policy.cjs:7` 的注释原文：「`ask` has no renderer channel yet, so it denies instead…」。
  - `execution-policy.cjs:30` → `permissionDecision: decision.allow ? 'allow' : 'deny'`，**把四档压成两档**。
  - **结论**：主进程**词表已有 `ask`**，缺的是**渲染层确认态通道 + UI**。`docs/ARCH-COMPARISON-DSH-2026-11-13.md` 的 G-2 原文说「只有 allow/deny 两档」，那是台账层的表述；按源码，`ask` 的语义已就绪、只是无出口。这使 D5 的 P0 前置**远小于**原判断（详见 D-06）。
- **可读扩展**：`background-tool-history.cjs`（118，`BackgroundToolHistory`/`install`/`list`/`displayText`）、`browser-input-focus.cjs`（54）、`browser-cookies.cjs`（134）、`async-process.cjs`（21）、`screenshot-shortcuts.cjs`（35）、`webapp-testing-runtime.cjs`（24）。
- **窗口面**：终端面板（`TerminalDockPanel-2hrQHTSz.js`）、截图编辑器（`ScreenshotEditor`）、屏幕共享（`ScreenShareWindow`）、浏览器——**四个独立窗口表面**。
- **生效 UI 补丁**：`patch-background-tools.mjs` → `dev-background-tools.mjs` + `dev-background-results.mjs` + `dev-background-collapse.mjs`（均不在 HEAD `index.html` 的 9 个引用内，注入路径未确认）。
- **对应文档**：`docs/EXECUTION_EXPERIENCE_2026-10-18.md`、`docs/BROWSER_INPUT_FOCUS_FIX_2026-10-21.md`、`docs/BACKGROUND_TOOL_DETAILS_2026-10-20.md`。
- **无法确认**：`pty:get-shells` 返回的是「可用 shell 类型」还是「已开实例」（决定能否做多标签终端）；终端与浏览器面板是否共享停靠容器。

#### ② 问题（可感知痛点）

1. **「需要你确认」这个状态在 UI 上不存在**：`ask` 语义已就绪，但 `execution-policy.cjs:30` 把它压成 deny。用户可感知的后果是：**要么直接执行，要么直接失败**，没有「先看完整命令再决定」的第三选项。
2. **终端无法枚举**：`pty:` 6 个通道里没有实例列表语义，UI 做不出多标签终端（`get-shells` 语义未确认）。
3. **浏览器抢占输入焦点**：`browser:` 29 通道 + `browser-input-focus.cjs` 的存在，说明「页面抢焦点」是真实且已被专门修补的问题。
4. **三套窗口抢同一块屏幕**：浏览器、截图编辑器、屏幕共享是三个独立窗口，用户不知道谁在前台、谁占着快捷键。

#### ③ 目标 UI 形态

**信息架构**：工具面统一为「执行带 + 面板」。执行带在会话内（D1 定义），工具面板是右侧/底部标签页——终端 / 浏览器 / 后台任务。终端若通道不支持多实例，明确显示「单终端」而不是假装多标签。

**关键交互**：

- **确认态（本域核心）**：危险命令或写操作触发确认时，**必须显示将执行的完整命令字符串**（不截断、不折叠、可横向滚动）；三选项：`允许一次` / `本会话允许此类` / `拒绝`。**默认焦点落在「拒绝」**，不允许回车直批。
- **状态表达极克制**：失败与中断**不换图标**，用「冻结的调用/结果状态 + 无障碍状态文本 + 失败摘要」表达；非零退出码用中性胶囊（只显示退出码/信号/「未正常退出」），运行中/成功/后台调用**不显示胶囊**。
- **派发前 vs 派发后**：模型给了工具名但尚未 `tool/call` 时显示为**不可展开的一行**；`tool/call` 到达才启用展开——「参数块结束」本身不代表开始执行。
- 终端输出虚拟化，保留尾部 N 行；复制走 `clipboard:write-text`。
- 浏览器明确「当前是否接管输入」指示条，接管时快捷键让位（Esc 释放）。
- 后台任务面板**收起即停流**；没有保留输出的任务保持静态行。

**空态**：无终端 → 「新建终端」+ 显示 shell 类型（来自 `get-shells`）；无后台任务 → 整块省略，不显示空盒子。
**加载态**：状态点 + 已耗时（「已运行 12s」这类连续信息），不用闪烁转圈。
**错误态**：非零退出码中性标出 + 「复制错误输出」；门禁拒绝用独立样式并写明「被哪条策略拒绝」——主进程若未返回策略名，如实写「被策略拒绝」，不编造。

#### ④ 功能边界

**做**：执行带、确认态 UI（消费主进程 `ask` 词表）、终端面板、浏览器焦点指示、后台任务列表、空/加载/错误/中止态。
**不做**：不改门禁判定语义（`tool-gate-policy.cjs` / `execution-policy.cjs` 的改造单独排期）；不做图形化调试器；不做任意 shell 任意命令的白名单外执行；不做浏览器 DevTools 替代品。

#### ⑤ 依赖

| 类型 | 内容 |
|---|---|
| IPC 命名空间 | `pty:` 6、`browser:` 29、`screenshot:` 5、`screenshare:` 5、`clipboard:` 3、`quick-action:`（其中 shell 类 **3** 个：`exec-shell` / `shell-kill` / `shell-stdin`；含 `exec-builtin` 则为 4）、`session:background-shells:` 2 —— 全为既有 |
| 需新增 | ① **`execution:approval-request`（`on` 事件，最小必需，本域 P0 的唯一硬前置）**；② `pty:list` + `pty:attach`（先核实 `get-shells` 语义，若已覆盖则取消）；③ `background:list`（若 `session:background-shells:list` 已够用则取消） |
| 主进程扩展 | ① `execution-policy.cjs:30` 需支持把 `ask` 作为第三种 `permissionDecision` 透出（**主进程小改，不是重写**）；② 新增 `src/main/extensions/approval-broker.cjs` 承载一次性授权，接 `extension-registry.cjs` |
| 新增登记项 | 「危险命令」判定规则必须登记（哪些必须 ask），否则确认框会时有时无 |

#### ⑥ 优先级与工作量

**P0 / L**。确认态缺失是**安全性**问题，不是体验优化；终端与浏览器同属高频面。P0 的前置是 1 个事件通道 + `execution-policy.cjs:30` 的单点改动（比原估的「G-2 主进程改造」小一个量级）。

#### ⑦ 风险与回退

- **风险 1（最严重）**：确认框显示不完整命令 → 用户在不知情下批准危险操作。缓解：命令全文单行等宽、不省略、必须可横向滚动。
- **风险 2**：确认态若做成一键「总是允许」等于把 deny 变成 allow-all。缓解：只允许「允许一次 / 本会话此类」，且「本会话此类」须显示匹配的规则文本。
- **风险 3**：终端虚拟化不当导致**输出丢行**（比卡顿严重）。缓解：保留可回溯原始输出（`pty:get-output`），UI 只做视图。
- **回退**：确认通道未落地时自动隐藏「允许」类按钮，只保留只读命令展示与「拒绝」；终端面板可整体关闭。

#### ⑧ 验收（可测条件）

1. 危险命令确认框显示完整命令（与主进程收到的字符串逐字符一致），默认焦点在「拒绝」。
2. 「允许一次」只放行当次：同样命令第二次仍触发确认。
3. 终端连续输出 10 万行后 UI 不冻结，末尾内容与 `get-output` 尾部一致。
4. 退出码非零时执行带显示非零标记且可一键复制 stderr。
5. 浏览器接管输入时显示指示条；按 Esc 后指示条消失且焦点回到应用。
6. 后台任务列表条目数与 `session:background-shells:list` 一致。

### 2.6 D6 · 模型与能力配置

#### ① 现状（证据）

- **通道面**：`provider:` **31**、`provider-quota:` 3（`list`/`failover-now`/`retry-now`）、`quota:` 2、`balance:` 1、`usage:` 3（`get-summary`/`get-history`/`flush`）、`builtin-provider:` 1、`settings:` 2（`get-all`/`update`）、`config:` 3（`export`/`import:preview`/`import:apply`）、`auth:` **19**、`relay:` 8、`relay-template:` 7。
- **`provider:` 内部结构（8 + 12 + 11 = 31）**：登录/状态成对 **8** 个（`claude-*`、`codex-*`、`copilot-*`、`gemini-*` 各 `login` + `login-status`）；`provider:key-pool:` 前缀 **12** 个（`add`/`remove`/`update`/`list`/`set-config`/`get-config`/`test`/`test-all`/`fetch-models`/`import-current`/`reset-health`/`clear-cooldown`）；其余 CRUD 与探测 **11** 个。
- **可读扩展**：`provider-defaults.cjs`（24）、`provider-probe-body.cjs`（26）、`provider-proxy.cjs`（21）、`port-discovery.cjs`（39）、`codex-endpoint.cjs`（80）、`codex-routing.cjs`（26）、`claude-auth.cjs`（22）、`claude-effort.cjs`（50）、`web-llm-mcp.cjs`（141）；**仅工作区**：`local-cli-status.cjs`（225）、`relay-credentials.cjs`（110）、`direct-image.cjs`（377）、`image-async-adapter.cjs`（492）。
- **UI 现状**：无专属窗口 chunk、**0 个已跟踪 UI 补丁** → Provider 配置页全部在恢复包 bundle 内（**未确认**）。
- **口径冲突实证**：`provider:gemini-login`、`provider:gemini-login-status` **只在 HEAD 存在**，主工作区 `index.js` 里没有；反向地 `provider:local-cli-status` / `local-cli-select-executable` **只在工作区存在**。
- **对应文档**：`docs/Claude思考强度修复.md`、`docs/Codex中转连接测试.md`、`docs/云服务移除说明.md`。
- **无法确认**：Provider 配置页结构、错误态文案、模型列表加载态；`imagePromptLibrary:` 6 个通道的 UI 入口；`web-llm-*` 三模块是否有用户可见入口。

#### ② 问题（可感知痛点）

1. **31 个通道 = 用户看到的是表单碎片**：新增/测试/换模型/换密钥/看配额分散在四类操作里，用户心智里只有一个问题——「我现在能不能用、用什么」。
2. **配额与故障切换对用户不可见**：`failover-now`、`retry-now`、`reset-health` 都是系统级动作，用户看不到「刚才为什么切到了另一个 Provider」。
3. **登录类通道成对出现但语义不统一**：8 个 `*-login` + `*-login-status`，每家流程不同；UI 若为每家画一套，等于把 4 家实现细节搬上界面。
4. **口径冲突会直接坑到设计**：按主工作区现状画 Gemini 登录面板，会漏掉 HEAD 才有的 2 个通道（后果是干净检出/CI 里该按钮无效）。

#### ③ 目标 UI 形态

**信息架构**：三层——Provider 列表 / 连接详情 / 能力与配额。

- **列表**：每 Provider 一行卡（名称、状态点、模型数、默认标记）。状态**四态**：未配置 / 已配置未验证 / 可用 / 失败。
- **详情**：凭证（掩码）、端点、模型选择、推理强度、测试连接按钮（就地出结果，不弹窗）。
- **能力与配额**：用量摘要（`usage:get-summary`）、余额（`balance:get`）、故障切换记录（`provider-quota:list`）、key pool 健康（`key-pool:*`）。

**关键交互**：

- **一次只展开一张卡**（手风琴）；添加 Provider 三步内完成：选类型 → 填端点/凭证 → 测试并设默认。
- **两类错误分开呈现**：字段级语法错误在字段处拦截；请求失败（网络 / 401 / 模型不存在）作为独立错误条显示——不合并成「连接失败」。
- **先查再选**：拉模型/测试用表单**当前端点**，不需要先保存；返回结果打开可搜索选择器，只有点「更新列表」才改草稿；「全选/取消全选」只改变可见结果，避免在看不见时移除已配置项。
- 密钥**永远掩码**，提供「复制」而不是「显示」；主进程侧不回传明文。
- `failover` 发生后在列表行加一次性「已切换」标记，详情可看切换原因。
- 导入/导出走 `config:export` / `import:preview` → `import:apply`，**先看差异再确认**。
- 模型切换的生效边界：**从下一次请求开始生效**，运行中的步骤保留启动时的模型与推理强度。

**空态**：无 Provider → 「添加第一个 Provider」+ 列内置可选项（`builtin-provider:get-config`）。
**加载态**：测试时按钮 loading + 已耗时；模型列表拉取失败展示缓存值并标注「上次可用」。
**错误态**：分类错误 + 恢复动作；凭证错误**禁止自动重试**（避免锁定账户）。

#### ④ 功能边界

**做**：三层信息架构、四态状态点、就地测试、配额/余额/切换记录展示、掩码与复制、导入导出预览、模型切换生效边界提示。
**不做**：不做计费与购买（`payment:` 5 保留原入口）；不做自动轮换策略编辑（只展示与手动触发）；不改 Provider 存储格式与代理实现；不重画各家登录页（复用 `*-login` 原流程，只统一外壳）。

#### ⑤ 依赖

| 类型 | 内容 |
|---|---|
| IPC 命名空间 | `provider:` 31、`provider-quota:` 3、`quota:` 2、`balance:` 1、`usage:` 3、`builtin-provider:` 1、`settings:` 2、`config:` 3、`auth:` 19 —— 全为既有 |
| 需新增 | 无强制。若要把「切换原因」做成可读，建议只读 `provider:get-failover-log`（`provider-quota:list` 是否已含原因**未确认**） |
| 主进程扩展 | 无强制；配额/健康只读消费现有扩展输出 |
| 新增登记项 | ① `provider:gemini-login` / `-status` 的 HEAD/工作区口径冲突必须登记，UI 按「通道不存在则隐藏入口」处理；② 掩码字段清单需登记（哪些字段绝不可回传渲染层） |

#### ⑥ 优先级与工作量

**P1 / M**。配置是低频高价值动作；不重写也能用，但「四态 + 就地测试 + 两类错误分开」能显著降低支持成本。

#### ⑦ 风险与回退

- **风险 1（安全）**：凭证泄露——掩码做错比不显示更危险。缓解：主进程不回传明文，UI 不提供「显示」按钮。
- **风险 2**：改配置导致全员不可用（把默认 Provider 设成未验证项）。缓解：设默认前强制先测试；不可用时一键回上一个可用项。
- **风险 3**：`config:import:apply` 覆盖式写入可能抹掉手工配置。缓解：强制先 `import:preview` 并给差异列表。
- **回退**：外壳只做只读展示 + 跳转原设置页；写入动作全部保留原入口。

#### ⑧ 验收（可测条件）

1. 添加 → 测试 → 设为默认，全流程 ≤ 3 步，每步有明确成功/失败反馈。
2. 渲染层 DOM 中搜索任一真实密钥字符串，命中数为 0。
3. 测试失败时至少区分「网络」与「鉴权」两类原因。
4. 导入配置必须先出预览，未点确认不发生任何写入。
5. `gemini-login` 两通道在干净检出不存在时，对应入口不出现且无控制台报错。
6. 切换模型后，运行中的步骤仍用旧模型，下一请求用新模型（可对照请求日志）。

---

### 2.7 D7 · 技能与 MCP 与市场

#### ① 现状（证据）

- **通道面**：`skill:` **21**（含 8 条安装/导入路径：`import-local`、`import-local-dir`、`import-skill-dir`、`import-url`、`install-from-registry`、`install-package`、`npm-install`、`npm-preview`）、`mcp:` **10**（`create`/`delete`/`get`/`get-all`/`get-for-provider`/`install`/`list-tools`/`test-connection`/`toggle`/`update`）、`registry:` **11**、`community:` 1（`publish`）、`knowledge:` 20。
- **可读扩展**：`builtin-skills.cjs`（97，`definitions`/`installBuiltinSkills`）、`public-skill-install.cjs`（103，`repositoryPlan`/`selectFiles`）、`market-install.cjs`（51，`installRegistrySkill`/`marketMcpConfig`，`:4-24` 只有条目级校验）、`market-download.cjs`（66）、`skill-leaderboard.cjs`（62）、`mcp-save.cjs`（43）、`mcp-probe.cjs`（50）。
- **UI 现状**：**无专属窗口 chunk、0 个 `dev-*` 补丁** → 技能/MCP/市场全部在恢复包 bundle 内（**未确认**）。一旦要重画，本仓库**没有任何可读控制点**可直接复用。
- **内置资源**：`resources/builtin-skills/` **11** 个目录、`resources/builtin-mcps/shineai-claw` **1** 个。
- **已有硬约束**：`patch-skill-market.mjs` 会拒绝含占位符或非 `npx skills add` 的安装命令，抛错文案「安装命令包含示例占位符或不是技能安装命令，请改用 GitHub 技能目录导入」。
- **已知缺口（引用，非本轮新结论）**：**G-6** MCP/技能「未配置即不可见」缺少显式裁剪证明；**G-8** 市场条目来自远端注册表、无离线可核对索引。
- **无法确认**：G-6 / G-8 的真实行为（`docs/ARCH-FOUNDATION-2026-11-14.md:304` 把 preload/renderer 交叉核对列为未确认）；技能/MCP 面板的 UI 结构；`shineai-claw` 对外暴露的工具清单。

#### ② 问题（可感知痛点）

1. **安装路径太多，用户不知道自己在选什么**：8 条通道，UI 若都摆出来，用户面对的是「`import-local-dir` 还是 `install-package`」这种实现词汇。
2. **可见性不可解释（G-6）**：技能与 MCP 有作用域概念，但「这个技能在我的哪些会话里可见」没有显式证明。用户侧表现为「装了但某个会话里没有」。
3. **市场可验证性弱（G-8）**：条目来自远端，构建期抓不到格式漂移；安装前只做条目级校验。
4. **占位符/非安装命令已硬拒，但只在安装瞬间报错**——缺少「先检查再提交」的前置。

#### ③ 目标 UI 形态

**信息架构**：三段 tab —— 已安装 / 市场 / MCP 连接。

- **已安装（技能）**：名称、来源、作用域、启用开关、可更新徽标。作用域一列直接给「在 N 个会话可见」或「全局」，拿不到真实裁剪时如实写「作用域未确认」。
- **市场**：检索 + 条目详情（作者、来源可信标注）+ 安装前检查结果。
- **MCP**：连接状态 + 工具数（`mcp:list-tools`）+ 作用域 + 测试连接。

**关键交互**：

- **安装收敛为一个选择器**：`本地目录` / `GitHub 仓库` / `注册表`。选完再走对应通道，用户不需要知道通道名。
- **安装前检查**：先跑 `npm-preview` / `preview-url`，把将安装的内容摘要给用户看，再执行。
- **禁用不消失**：`skill:toggle` / `mcp:toggle` 后条目仍在列表，状态可辨。
- 作用域变更二次确认并显示受影响的会话数。
- **技能调用行内容冻结**：已结算行的卡原样呈现持久化输出，名称/正文只来自冻结切片，**绝不读当前目录**——已安装 skill 变了，回放仍稳定。

**空态**：无已装 → 「从市场选一个 / 从本地目录导入」。
**加载态**：市场列表骨架卡；安装显示阶段（下载 / 校验 / 落盘），每阶段独立状态；主进程只给单阶段时如实只显示一个。
**错误态**：分四类——占位符/非安装命令（直接展示现有硬拒文案）、网络、权限、条目格式不合法。

#### ④ 功能边界

**做**：三 tab 信息架构、安装选择器收敛、安装前检查、作用域呈现、禁用态保留、分类错误态、技能调用行冻结。
**不做**：不做代码级审计/沙箱（安装器仍是代码执行面，本域不承诺安全性）；不做任意 zip 安装；不做市场内容审核；不重写 `knowledge:` 20 个通道的知识库界面（属旁路，第二批）。

#### ⑤ 依赖

| 类型 | 内容 |
|---|---|
| IPC 命名空间 | `skill:` 21、`mcp:` 10、`registry:` 11、`community:` 1、`knowledge:` 20 —— 全为既有 |
| 需新增 | ① 可见性查询：`mcp:visibility` 与 `skill:visibility`（直接回应 G-6；最小集可先只做 `skill:visibility`）；市场离线校验若落构建期属脚本，不占通道 |
| 主进程扩展 | `mcp-save.cjs` / `mcp-probe.cjs` 增加可见性判定（G-6 建议入口）；`scripts/` 增市场条目校验入口（G-8 建议入口） |
| 新增登记项 | ① 4 个 `web-llm-*` 扩展与 `registry:` 的关系；② `skills.sh` 系列通道（`registry:fetch-skills-sh`、`install-skills-sh`、`classify-skills-sh`、`fetch-skillssh-leaderboard`）作为来源方的地位 |

#### ⑥ 优先级与工作量

**P1 / L**。安装器涉及代码执行，先把「看清再装」做出来收益最大；三个 tab 的信息架构改造量不小。

#### ⑦ 风险与回退

- **风险 1（安全）**：安装器 = 代码执行面。UI 把「一键安装」做得太顺等于降低危险操作门槛。缓解：安装前摘要必看，**不加「不再提示」**。
- **风险 2**：作用域语义与主进程实际裁剪不一致会给出错误承诺（比不显示更糟）。缓解：拿不到真实可见性时如实显示「作用域未确认」。
- **风险 3**：市场格式漂移（G-8）在运行期才暴露。缓解：失败给「条目格式不合法」的明确归因，不笼统失败。
- **回退**：市场 tab 可整体隐藏，保留「已安装 + 本地导入」；安装动作始终可跳回原入口。

#### ⑧ 验收（可测条件）

1. 安装命令含占位符时被拒，并显示现有硬拒文案（可测：输入 `npx skills add <repo>`）。
2. 每个已安装项能读到「全局 / N 个会话可见 / 作用域未确认」三者之一，不出现空白。
3. 禁用后条目仍在列表且状态可见，重新启用后状态恢复。
4. 安装流程至少展示实际发生的阶段（若主进程只给单阶段则只显示一个）。
5. 市场加载失败时显示重试，且「已安装」tab 不受影响。

---

### 2.8 D8 · 多智能体与团队

#### ① 现状（证据）

- **通道面（全项目最大的一块，18 个命名空间合计 143）**：`team:` **62**、`mission:` **22**、`kanban:` **29**、`meeting:` **21**、`org:` **19**、`expert:` 12、`orchestrator:` 11、`workflow:` 11、`role-preset:` 10、`team-template:` 8、`agent:` **4**、`team-integration:` 2、`mission-control:` 2、`expert-memory:` 3、`expert-permission-profile:` 3、`expert-store:` 1、`team-assets:` 1、`audit:` 3。其中**编排三件套 `team:` + `mission:` + `orchestrator:` = 95**（本文「95 个编排通道」特指这三个，不含 `kanban:` 29 与 `org:` 19）。
- **`team:` 内部动作密度**：成员生命周期（`member:pause`/`resume`/`restart`/`replace`/`remove`/`inject`/`health`）、任务（`create-task`/`claim-task`/`complete-task`/`force-approve-task`/`reset-stuck-tasks`）、评审（`evaluation:*` 6）、冲突（`conflict:resolve`/`reassign`/`skip`）、干预（`intervene`/`interrupt`）。
- **可读扩展**：`recovery-context.cjs`（88，`:73` 把「已邀请的专家席位属于本会话，不要再 spawn_agent」写进模型上下文）、`local-identity.cjs`（20）；**仅工作区**：`resident.cjs`（456）、`resident-store.cjs`（415）、`resident-watcher.cjs`（203）、`resident-runner.cjs`（175）、`resident-judge.cjs`（127）。
- **UI 入口**：`MissionControlWindowPage-B3OMidd7.js`、`MeetingWindow-CVBdC3FT.js`、`OfficeSceneWindow-CVs28jLS.js`；`dev-resident.mjs`（39,401 B，最大补丁资产）**仅工作区**。
- **测试面**：4 个 resident smoke **全部未跟踪**；HEAD 内多智能体专属 `dev-*` 补丁 **0 个**。
- **已知缺口（引用）**：**G-7（P1）** 协作规则写在自然语言注入里，无可读状态机实现，多智能体行为不可回归测试。
- **无法确认**：95 个编排通道的内部语义（`index.js` 混淆）；任务板/审批 UI 的实际结构；`MeetingWindow` / `OfficeSceneWindow` 与团队域的耦合。

#### ② 问题（可感知痛点）

1. **95 个通道（62+22+11）↔ 用户只有一个问题**：「现在谁在干什么、卡在哪」。通道丰富度与用户可见信息密度严重不匹配。
2. **不可回归（G-7）**：协作规则是注入的自然语言，UI 显示的状态可能与实际行为漂移，且无测试能证明不漂移。
3. **破坏性动作密集且不可逆感强**：`team:stop`、`interrupt`、`member:remove`、`member:replace` 都是「一句话停掉一支团队」级别。
4. **会议是另一套窗口**：`meeting:` 21 通道 + 独立窗口，多人协作时窗口切换成本高。

#### ③ 目标 UI 形态

**信息架构**：团队视图 = 三列（成员 / 事件流 / 任务板）。

- **成员列**：角色、状态（空闲/工作中/暂停/异常）、当前任务标题、健康度。**状态点 + 文本双重表达**（不只用颜色）。
- **事件流**（中）：消息、认领、完成、冲突、干预，按时间**单流**，可按成员过滤。这是本域唯一需要「一条时间线」的地方。
- **任务板**（右）：按状态分列（待认领/进行中/待评审/完成），卡片点击在**行内抽屉**展开详情与评审，不用 modal。**任务板对 UI 是只读的**——任务由 Agent 通过工具改，面板不提供修改控件。
- **会议**：保留独立窗口（`meeting:open-window`），但团队视图顶部给「会议进行中 · 3 人」状态条。

**关键交互**：

- 破坏性动作（停止团队 / 移除成员 / 强制通过评审）确认框**必须显示受影响的成员数与正在执行的任务数**，默认焦点「取消」。
- 空转成员与卡住任务显式提示（`get-idle-states` / `reset-stuck-tasks` 已有通道），成员列与任务板各标一次。
- 事件流支持「只看需要我处理的」过滤（评审、冲突、阻塞）——本域最高价值的一个开关。
- **显示条件逐条规定**：成员与任务都为空 → 隐藏入口；**记录错误仍保留查看入口**；无内容时不显示区域标题、不显示空态文案、不显示分隔线。
- 负责人显示 `ownerName → ownerId → 「无负责人」` 回退链；长名省略号且仅在截断时给 tooltip。

**空态**：无团队 → 「用模板建队 / 由目标生成团队」（`team-template:list`、`team:ai-generate-team`、`mission:create`）。
**加载态**：成员状态用骨架点阵；事件流首屏保留最近 N 条再增量。
**错误态**：成员异常/超时用独立标记 + 「重启成员」；事件流中断显示「连接中断，正在重试」而**不清空历史**。

#### ④ 功能边界

**做**：三列信息架构、事件单流与过滤、行内抽屉评审、破坏性动作影响面显示、卡住/空转显式提示、会议状态条、只读任务板。
**不做**：不做自由拓扑拖拽编排（`workflow:` 11 保留原入口）；不做可视化状态机编辑器（本轮只做只读呈现）；不改协作规则语义（G-7 属主进程/内核）；不做多人实时协同编辑同一团队配置。

#### ⑤ 依赖

| 类型 | 内容 |
|---|---|
| IPC 命名空间 | `team:` 62、`mission:` 22、`orchestrator:` 11、`org:` 19、`expert:` 12、`role-preset:` 10、`team-template:` 8、`agent:` 4、`kanban:` 29、`meeting:` 21 —— 全为既有 |
| 需新增 | ① 聚合读取 `team:get-overview`（一次拿成员+任务+异常摘要，替代 N 次轮询）；② 事件推送 `team:event-stream`（`on`）；③ 回放入口 `team:get-event-log`（与 `audit:` 3 的关系需先核实） |
| 主进程扩展 | 新增只读投影 `src/main/extensions/team-projection.cjs` 并接 `extension-registry.cjs`，输出可直接消费的聚合态（G-7 建议的同一入口） |
| 新增登记项 | ① `team:` 62 与 `mission:` 22 的职责边界（同一任务两侧都会出现）；② `expert:` 12 与 `role-preset:` 10 是否同一概念，否则 UI 出现两个入口做同一件事 |

#### ⑥ 优先级与工作量

**P2 / L**。通道最重、语义最不确定（G-7 未解），协作语义未固定前重写 UI 会返工。排第二批，但需**先**做主进程只读投影，否则 UI 只能靠 95 次轮询拼状态。

#### ⑦ 风险与回退

- **风险 1**：一句话停掉整支团队。缓解：所有破坏性动作二次确认 + 影响面数字 + 默认焦点「取消」。
- **风险 2**：UI 状态与真实协作行为漂移（G-7）。缓解：文案明确「状态为只读投影，规则以运行为准」，不做「UI 能改规则」的承诺。
- **风险 3**：三列布局在窄窗口崩溃。缓解：窄屏降级为单列 + tab（成员/事件/任务），不横向滚动。
- **回退**：新视图作为「总览」与原入口并行存在，可关闭。

#### ⑧ 验收（可测条件）

1. 单一视图可读到每个成员的状态与当前任务标题，不需要进多个页面。
2. 停止团队前显示受影响成员数与运行中任务数。
3. 3 个成员并发产生事件时，事件流顺序与 `team:get-messages` 返回顺序一致。
4. 「只看需要我处理的」过滤后无关事件数为 0。
5. 窄窗口（如 900px）降级为单列 tab，无横向滚动条。
6. 任务板不提供任何修改控件（可枚举可交互元素验证）。

### 2.9 D9 · 外观与设置（外壳底座）

#### ① 现状（证据）

- **通道面**：`dev:` **20**，其中外观相关 **13** 个——`dev:appearance:get`/`save`/`import`/`discard`（4）、`dev:pet:import`/`discard`（2）、`dev:startup:get`/`save`/`import-audio`/`remove-audio`/`begin-launch`/`complete-launch`/`launch-context`（7）；另有 `dev:runtime-info`、`dev:request-summary`。外部命名空间：`settings:` 2、`config:` 3、`theme:` **1**（`update-title-bar`，且是 `on` 类）、`startup:` 3、`surface-window:` 2、`window:` 2、`app:` 5、`system:` 2、`shortcut:` 1。
- **可读扩展（可读性最强的一域）**：`appearance.cjs`（120，注册 4 通道，导出 `defaults`/`normalize`/`sniff`/`rangeFor`/`textDefaults`）、`appearance-window-material.cjs`（27，`registerWindowMaterial`）、`startup-screen.cjs`（81，注册 4 通道）、`startup-window.cjs`（68，`createStartupCoordinator`）、`pet-persona.cjs`（113，注册 2 通道）、`runtime-info.cjs`、`request-diagnostics.cjs`（82）。
- **生效 UI 资产**：HEAD `index.html` 引用 `dev-appearance.css`、`dev-startup.css`、`dev-startup.js`、`dev-storage-migration.js` 4 个外观类；另有 `dev-material.js`（8,600 B）、`dev-text-appearance.js`（1,592 B）、`dev-occlusion.js`（7,530 B）、`dev-pet-persona.mjs`（8,432 B）。`dev-startup.css` 单文件 **65,628 B**，是外观域最重的单点。
- **测试面**：外观域 **9 个 smoke 全部在 HEAD**（`appearance` / `appearance-board` / `appearance-occlusion` / `appearance-surfaces` / `appearance-video` / `brand` / `startup-screen` / `pet-persona` / `manual-text`）——十域中最厚的验证面。
- **对应文档**：`docs/APPEARANCE.md`（记录「全局外观版 4/5/6/7」）、`docs/APPEARANCE-FULL-COVERAGE-AUDIT-2026-10-14.md`、`docs/APPEARANCE-RESEARCH-2026-10-14.md`、`docs/BRAND_MIGRATION.md`、`docs/PET_PERSONA_CUSTOM_IMAGES_2026-10-20.md`、`docs/DSH_STARTUP_SCREEN_REVIEW_2026-10-18.md`。
- **无法确认**：设置页（`settings:` 2 通道）的实际面板结构与空态；`config:import:preview` 的 UI 流程；外观面板与设置面板是否同一入口；9 个 smoke 的具体断言内容。

#### ② 问题（可感知痛点）

1. **外观能力住在 `dev:` 前缀下**：`dev:appearance:*` 是开发扩展命名，不是产品契约。任何正式外观能力依赖它，都建立在一个「随时可能被当调试代码清掉」的名字上。
2. **材质是长期维护面，不是一次性选择**：`docs/APPEARANCE.md` 记录了版本 4→7 的反复修（透明浮层文字遮挡、视频清晰度、全量组件材质、工作台整体背景、全局连续背景）。
3. **主题能力极薄**：`theme:` 只有 1 个 `on` 通道（`update-title-bar`），深浅切换完全靠 CSS 变量。对一个 42.4 MiB 渲染产物的应用，主题是唯一能低成本统一所有域的手段，但通道级支持只有标题栏。
4. **设置面碎片**：`settings:` 2 个通道承载全部设置读写，`shortcut:` 1、`config:` 3、`data-path:` 6 分散在不同命名空间。
5. **首屏闪变风险**：主题若靠「加载后补应用」，42.4 MiB 产物首屏必然先闪一下默认色——这是 dsh 用「shell 加载前同步引导」专门解决的问题（见 §3）。

#### ③ 目标 UI 形态

**信息架构**：设置 = 三层（外观 / 能力 / 数据）。

- **外观**：左侧选项、右侧**实时预览面板**（改动即时生效，不做「保存后预览」）。分组：主题（明/暗/跟随系统）、材质（纯色 / 玻璃 / 视频背景）、排版密度、强调色、宠物/角色形象、启动屏。
- **能力**：模型与 Provider 入口（摘要 + 跳 D6）、快捷键表（内联可搜，`shortcut:save-keybindings`）、技能/MCP 入口摘要（跳 D7）。
- **数据**：数据目录（`data-path:` 6，迁移需显示「迁移中 / 需重启」）、配置导入导出、清理与备份。

**关键交互**：

- 外观改动 → 即时生效 + 「撤销」（对应 `dev:appearance:discard` 语义）+ 显式「保存」（`save`）。
- **安全外观**：一键回到纯色 + 关背景 + 关动效（同时满足 `prefers-reduced-motion` 用户与排障场景）。
- 视频背景下给「影响所有窗口性能」的一次性说明，并允许**逐窗口**关闭。
- 快捷键冲突即时提示，不允许保存冲突组合。
- **首屏同步引导**：主题 token 在 shell 加载前同步注入，避免首屏闪变（机制来自 dsh，见 §3.3）。
- **设置页 = 壳 + 可注册标签**：分区本身在列表里注册，新增分区不改壳。

**空态**：设置无空态；但外观自定义项为空时显示默认值来源（「当前为默认」）。
**加载态**：设置读取中显示骨架，**不允许在未加载时提交**（防覆盖）。
**错误态**：保存失败保留用户改动 + 「重试 / 恢复默认」；视频文件不可解码给明确原因并自动降级到静态背景。

#### ④ 功能边界

**做**：三层设置架构、实时预览、安全外观、快捷键冲突检测、数据目录迁移状态、主题与材质的统一变量层、首屏同步引导。
**不做**：不做任意 CSS 注入（用户自定义样式表）；不做主题/皮肤市场；不做宠物形象的新生成能力（`dev:pet:*` 只做导入与选择）；不改 `appearance.cjs` 存储格式（只换前缀与 UI）。

#### ⑤ 依赖

| 类型 | 内容 |
|---|---|
| IPC 命名空间 | `dev:appearance:` 4、`dev:pet:` 2、`dev:startup:` 7、`theme:` 1、`settings:` 2、`config:` 3、`shortcut:` 1、`window:` 2、`surface-window:` 2、`startup:` 3、`app:` 5 —— 全为既有 |
| 需新增 | ① 正式化 `appearance:get`/`save`/`import`/`discard` **4 个改名通道**（与 `dev:` 版并存过渡，**不是净新增能力**）；② 逐窗口背景开关：`surface-window:set-background` |
| 主进程扩展 | `appearance.cjs` 增加别名双注册（`dev:appearance:*` 与 `appearance:*` 指向同一存储），登记在 `extension-registry.cjs`；过渡期结束后撤 `dev:` |
| 新增登记项 | ① `dev:` 前缀通道的正式化路线（20 个 `dev:` 通道里只有 appearance 4 个是产品能力）；② 材质能力与 `appearance-window-material.cjs` 的窗口白名单，否则新窗口默认没有材质 |

#### ⑥ 优先级与工作量

**P0 / M**。**它是外壳的底座**：主题变量、密度、材质、焦点环、滚动条由所有域共用；底座不定，其它九个域每做一个都要临时发明一套。

#### ⑦ 风险与回退

- **风险 1**：外观层影响所有窗口的渲染与性能（视频背景最贵）。缓解：默认关闭视频背景；进设置即显示性能提示；提供安全外观一键降级。
- **风险 2**：`dev:` → `appearance:` 双注册期间可能「两处都能改、状态不一致」。缓解：双注册指向同一存储，只读校验一致后才允许切换。
- **风险 3**：玻璃/视频背景上的可读性会复发（`APPEARANCE.md` 记录的遮挡问题）。缓解：把对比度 ≥ 4.5:1 作为材质切换的**验收项**，不是视觉偏好。
- **回退**：整体回到「纯色 + 系统主题」；`dev:appearance:discard` 即现成回退通道。

#### ⑧ 验收（可测条件）

1. 任一外观项改动后 ≤ 2 秒可见，点「撤销」回到改动前状态（可对照 `dev:appearance:get` 返回比对）。
2. 玻璃/视频背景下，正文与占位文字对比度 ≥ 4.5:1（可取样计算）。
3. 开启 `prefers-reduced-motion` 后，背景动效与页面过渡位移为 0。
4. 快捷键设置保存冲突组合被拒并指出冲突项。
5. 数据目录迁移中显示「迁移中」，迁移后出现重启提示，失败有恢复动作。
6. 冷启动首屏不出现「先白/先黑再变色」的闪变（可用录屏逐帧检查）。
7. 纯键盘可完成「切主题 → 改密度 → 撤销」全程。

---

### 2.10 D10 · 通知与后台

#### ① 现状（证据）

- **通道面**：`butler:` **27**（含 `float-open`/`float-close`/`float-move`/`float-resize`/`float-is-open`/`float-set-ignore-mouse`、`toast-mute`/`toast-mutes-clear`/`toast-mutes-list`、`get-decisions`/`get-decision-detail`/`get-decision-history`、`get-interventions`、`get-overview`、`get-context`、`resolve`/`respond`、`start`/`stop`）、`butler-memory:` **16**、`task:` 6（`create`/`update`/`delete`/`get-all`/`start-session`/`create-from-expert-suggestion`）、`task-handover:` 2、`update:` 5（`check`/`download`/`get-state`/`install`/`open-download-page`）、`checkin:` 3、`recorder:` 19、`telegram:` 13、`wecom:` 9、`feishu:` 7、`daily-report:` 5、`audit:` 3、`telemetry:` 3、`log:` 2、`scheduler:` 1、`completion:` 1、`search:` 1。
- **两类后台载体**：后台 shell（`session:background-shells:list`/`kill`）与后台任务（`task:` **6 个，含 `start-session`**）。
- **可读扩展（通知链路的全部逻辑）**：`task-notifications.cjs`（51，Electron 原生 `Notification`，点击后唤醒主窗并推送 `butler:navigate-session` —— **这是 `contents.send` 事件，不占台账通道数**）、`task-completion-policy.cjs`（97，`createTracker`/`beginTurn`/`isSessionViewed`/`sendTurn`）、`background-completion-policy.cjs`（79）、`background-tool-history.cjs`（118）。
- **生效 UI 资产**：`dev-task-progress.css`（HEAD `index.html` 引用）；`dev-task-notifications.mjs`（**仅 1,045 B**）、`dev-task-progress.mjs`、`dev-butler-overview.mjs`；`dev-butler-float.css`/`.mjs` **仅工作区**。
- **对应文档**：`docs/TASK_NOTIFICATIONS.md`、`docs/TASK_COMPLETION_NOTIFICATIONS_2026-10-21.md`、`docs/BACKGROUND_TOOL_DETAILS_2026-10-20.md`、`docs/BUTLER_OVERVIEW_FIX_2026-10-20.md`、`docs/LAZY_TURN_SNAPSHOT_2026-10-20.md`。
- **能确认**：「会话是否被观看」参与完成通知决策（`isSessionViewed`）；任务进度/完成各有独立 UI 补丁与 smoke；助手浮窗有 6 个窗口几何通道 + 透明窗策略样式。
- **无法确认**：通知在打包/安装版上的真实投递（系统通知策略）；`recorder` 19 / `daily-report` 5 / `telegram` / `wecom` / `feishu` 是否有 UI 入口（无 `dev-*` 补丁、无专属 smoke）；`scheduler` / `completion` 两个单通道命名空间的语义。

#### ② 问题（可感知痛点）

1. **通知来源至少五类，没有统一入口**：Butler 浮动窗（27 通道含整套窗口几何控制）、toast 免打扰（3）、任务完成策略、后台工具完成、更新提示（`update:` 5）。用户要判断「刚才那条提示是哪来的」。
2. **免打扰只覆盖 toast**：`toast-mute` 三个通道只管 toast；Butler 浮窗、任务完成、更新提示不在同一套静音语义里。
3. **Butler 是独立浮动窗口**，与主窗口通知存在重复展示风险；`patch-butler-overview.mjs` 与 `docs/BUTLER_OVERVIEW_FIX_2026-10-20.md` 说明已被修过。
4. **后台 shell 有后端、UI 未知**：`list`/`kill` 存在，但「用户在哪看这些后台任务」**未确认**；通知 UI 侧只有 1,045 B 的一层薄补丁，问题定位成本高。
5. **已读 ≠ 已完成被混用**：现状难以区分「我看到了」和「它跑完了」两种状态。

#### ③ 目标 UI 形态

**信息架构**：通知中心 = 右侧抽屉，三类分栏 + 一个后台活动列表。

- **三类通知**：**需要我**（提问/确认/评审）/ **已完成**（任务、后台 shell、长任务）/ **系统**（更新、连接、错误）。
- **标题栏 badge 只统计「需要我」**（不要把全部通知累加成红点）。
- **后台活动与通知分开**：活动是「正在跑什么」，通知是「发生了什么」。
- **免打扰按来源分设**（Butler / 任务 / 后台 / 系统），不是全局一个开关。
- **四层粒度不混用**：会话状态点 / 会话内后台任务 / 宿主定时任务 / 账号级通知，各占独立表面。

**关键交互**：

- 通知点开直达来源（跳到具体会话/任务/设置项），点开即标记已读；**已读不改变对话历史、不进入模型请求**。
- 后台任务条目显示状态、已耗时、可 kill（`session:background-shells:kill`）。
- Butler 浮动窗保留，在通知中心作为「Butler 正在做的事」的一个来源展示；**两者不重复弹同一条**。
- 更新提示归入「系统」，**不在启动时弹模态**。
- **已展示过的通知不因下一次列表快照而消失**（「已呈现过」是本地状态）。
- 批量完成时同类事件在窗口期内合并为「N 项完成」。

**空态**：抽屉打开无内容 → 「暂无活动」+ 一行说明如何触发（不写「暂无数据」）。
**加载态**：打开时首屏骨架；增量到达只在顶部插入，不整列重排。
**错误态**：拉取失败显示「重试」；单条通知目标已失效（会话被删）时给「目标已不存在」而不是死链。

#### ④ 功能边界

**做**：统一通知中心、三类分栏、badge 只计「需要我」、按来源免打扰、后台活动列表、点开直达与失效处理、已读/已完成的语义分离。
**不做**：不做系统级通知策略覆盖（系统通知权限仍用 OS API）；不做 IM 完整客户端（`telegram:` 13 / `wecom:` 9 / `feishu:` 7 只做连通状态与开关）；不改 `task-completion-policy.cjs` / `background-completion-policy.cjs` 的判定语义；不做通知历史导出（`audit:` 3 已有独立能力）。

#### ⑤ 依赖

| 类型 | 内容 |
|---|---|
| IPC 命名空间 | `butler:` 27、`butler-memory:` 16、`task:` 6、`task-handover:` 2、`update:` 5、`checkin:` 3、`session:background-shells:` 2、`audit:` 3 —— 全为既有 |
| 需新增 | ① `notification:list` + `notification:mark-read`（**2 个，最小必需**）；② 按来源免打扰 `notification:mute`（替代只覆盖 toast 的 `butler:toast-mute`）；③ 活动实时推送 `notification:activity`（`on`，**可选**——若允许轮询 `session:background-shells:list` 则不加） |
| 主进程扩展 | 新增 `src/main/extensions/notification-hub.cjs` 汇总 `task-notifications.cjs` / `background-completion-policy.cjs` / butler 事件，接 `extension-registry.cjs`；**不改**现有策略模块 |
| 新增登记项 | ① Butler 浮动窗与通知中心的职责边界（谁持久展示、谁瞬时提醒）；② 后台 shell 与 `task:` 两类后台载体的关系（同一件事两侧都会出现） |

#### ⑥ 优先级与工作量

**P1 / M**。通知漏报/重复报告是高频抱怨来源，但可用「聚合读」先解决 80%，不必排 P0。

#### ⑦ 风险与回退

- **风险 1**：漏报关键完成（比打扰更严重）。缓解：hub 只做读聚合；hub 失败不得影响来源模块自身通知。
- **风险 2**：通知风暴（批量完成一次弹 N 条）。缓解：窗口期内同类合并。
- **风险 3**：抢焦点。缓解：通知中心永不自动打开；badge 变化不改变焦点。
- **回退**：通知中心可整体关闭，退化为现有 Butler 浮动窗 + toast 双通道。

#### ⑧ 验收（可测条件）

1. 三类通知在同一处可读，每条可追溯到来源会话/任务（点开可达）。
2. badge 数字 = 「需要我」类未读数量（可与列表计数比对）。
3. 对某来源开免打扰后该来源不再出提示，其它来源不受影响。
4. 任务完成后 5 秒内出现通知（可计时）。
5. 批量 10 个任务完成时通知条数 ≤ 2（合并生效）。
6. 通知出现时输入框焦点不变（连续输入不被打断）。
7. 会话删除后其历史通知显示「目标已不存在」，不出现死链。

---

## 3. 与 dsh 的对应关系

> 本章全部事实来自 `artifacts/design/02-dsh-ui-patterns.md`（读过 dsh `39163dd` 的 62 个 `ui-*/README.zh.md` 共 7,281 行 + 3 个源文件）。02 标注「未确认」的 dsh 细节本文不引用。**不搬任何 dsh 代码**，只借结构与交互规则。

### 3.1 三分类口径

| 分类 | 判据 |
|---|---|
| **直接借用模式** | 结构与交互规则能照搬，用 ShineAI 现有 IPC + 自研渲染层即可实现 |
| **自建等价物** | dsh 依赖 Cordis / Slot / Remote 能力，ShineAI 必须用自研机制达成同样的**用户可见效果** |
| **明确不做** | 该机制在 ShineAI 的产品边界/架构里不成立，或收益不抵成本 |

dsh 的 62 个 `ui-*` 包里 **60 个 import Cordis**、**55 个用 `ctx.slots.*`**——这两个数字决定了「可借的永远是模式，不是代码」。

### 3.2 逐域总账

| 域 | 直接借用模式（摘要） | 自建等价物（摘要） | 明确不做 |
|---|---|---|---|
| **D1** 会话与消息呈现 | 15 种消息节点闭集 + **未知节点兜底**；`groupTree` 四层位置语义（exchange→input→turn→process）；工具卡「根调用树 + 按键分发原子视图 + 通用兜底」；**本地回显 / 权威记录 / 排队三分**（排队提交不进消息流）；节点锚点恢复阅读位置；轨迹「工具栏分别折叠 + 子调用摘要」 | 事件/视图双 registry → 轻量注册表（Map + 重放）；slot keyed 分发 → 「按工具名查组件」注册表；Markdown fence 级 slot → 自建扩展注册表 | 插件级 composer 接管投票；`inherited-history`（fork 继承历史，ShineAI 无此模型） |
| **D2** 输入与编排 | `/` 命令三形态且**禁止降级为普通提示词**；触发器流水线 vs source 分离（按注册序裁决）；`sending` 单飞 + 失败保留草稿与附件；Queue / Steer 双模式且**按钮文案随模式变**；接管型浮层统一 `focus()` 归还编辑器；审批 Enter/Esc 契约；问答计时卡；**composer 座位化** | 草稿编辑器（Lexical 那层不可搬，需按现有栈自建或复用）；引用 chip 原子 decorator；`matchSpace`/`matchEnter` 式注册序裁决（数组 + 逐项调用即可）；pendingInteraction 优先级仲裁（数字优先级排序即可） | 插件级 composer 接管投票；多 composer 并列挂载与文档级粘贴路由；`@路径` chip 拖入文件夹 |
| **D3** 会话管理 | 左右栏**非对称让步**；右栏 `push`/`fullscreen` 双形态 + 768px 断点；折叠轨道上的**不可交互 badge**；New Session 三级回退；会话状态表单一来源（运行/待交互/已读）；右键菜单**捕获目标不漂移**；行内状态符号集 | Tab 描述符（kind / 关闭策略 / 是否持久）；会话行 action 注册表；`useSessionAccess` 类访问钩子 → 用现有 IPC 权限判断包装 | 多前端共享已读提醒（ShineAI 单窗口）；`ctx.layout` 式反转控制；Windows 标题栏专项缩进（除非改自绘标题栏） |
| **D4** 工作区与文件 | 目录选择器**按部署形态二选一**（组合替换而非 if/else）；每分栏保留独立树状态；惰性列举 + 已展开目录局部刷新；按类型分派预览 + 纯文本兜底 + 空态扩展位；**不谎称知道本机路径**；路径去噪规则 | 预览渲染器注册表（扩展名/MIME → 组件）；PDF/Office 渲染需评估现有依赖（**未确认**）；Office 转 PDF 需自建或明确不做 | 右侧栏 sandbox 浏览器 tab（`<webview>` + 保活，安全与进程成本高）；分栏无限嵌套的停靠套件 |
| **D5** 工具与终端 | **失败不换图标**，只用状态/文案/胶囊；派发前不可展开 vs 派发后可展开；`NKB` 口径写死且失败行省略统计；渲染器丢弃原始 HTML、限制链接、解析 ANSI；后台面板**收起即停流**；用户终端权限独立于 Agent 权限且折叠不断进程；设置页「暂存-保存-重置」 | 工具名 → 卡片组件注册表（普通 Map 即可）；终端/差异/搜索/JSON 内容渲染器按现有栈重写 | PTC 并行工具调用的递归子调用树（ShineAI 无对应运行时）；「回答已交给模型的 subagent」静态行；用户终端独立进程保活（ShineAI 是否具备**未确认**） |
| **D6** 模型与能力配置 | 设置页 = 壳 + 可注册标签；**单一共享快照**保证「提供商目录/设置文档/凭据描述」三面一致；API Key **只写不读**；一次只展开一张卡；**字段级语法错误 vs 请求级错误分开**；「先查再选 + 只改草稿 + 全选只影响可见」；权限预设双入口分工；模型切换从下次请求生效 | `configForms` 的命名空间读写 + schema 校验 + 并发保护 → 基于现有 `settings:` IPC 自建；provider-card 注册表；动态模型目录查询（ShineAI 现状**未确认**） | `whileServed` 式「页面随 Host 服务能力出现/消失」；手工声明任意上游路由 |
| **D7** 技能与 MCP 与市场 | `/` 两入口（菜单选中 vs 手敲）**共用同一字面命令且命令优先**；候选匹配范围显式限定（描述不参与匹配）；单组失败静默丢弃、其他组照常；**工具行内容冻结**（快照优先于实时）；插件页「已安装 / 发现 / 配置」三段式 + 卸载确认 + 设置里只读；清单页五态 + 搜索时两组都展开 | 技能调用卡（SKILL.md 路径可点开、落定后冻结）；市场索引浏览/筛选/排序/条目页 → 需先盘点 ShineAI 现有市场实现（`registry:` 11 通道，**未确认** UI）；入口定制草稿 | 基于 pnpm 的插件安装运行时；`cordis.yml` 组合替换；**照 dsh 做 MCP 面板——dsh 侧没有 MCP 管理 UI**，必须完全自建 |
| **D8** 多智能体与团队 | 开关与任务板同处一个菜单；显示条件**逐条规定**（空则隐藏、错则保留入口、无内容不显示标题/空态/分隔线）；投影失败以警告降级但保留内容；**任务板只读**；任务行几何与「开一个关上一个」；`ownerName → ownerId → 无负责人` 回退链；工作流三层折叠 + **焦点离开才自动折叠**；「界面只显示身份与状态」的边界 | 共享任务板数据源（映射到「主题/状态/负责人/描述」四字段）；子代理目录与续接路由（ShineAI 现有 `agent:` 4 通道，能力**未确认**） | 持久工作流运行节点（依赖 dsh workflow 运行时）；「外部任务叶子项」；Team 开关影响 KV cache 的整套语义 |
| **D9** 外观与设置 | **token 化 + 不可变主题快照**；**首屏同步引导防闪变**；主题值跨重启持久化；布局引擎与产品解耦并**声明是内部 API**；单实例挂载 + 明确 disposer 顺序；设置壳不加引导文案；快捷键是**可搜索的命令目录**（固定输入操作只读）；品牌层作为可替换填充物 | `ui-slots` 类型链 + `ui-renderer` 的 observable→selector 绑定 → 自建轻量版（React context + Map 注册表，牺牲编译期类型推导、保留运行期校验） | `renderSlot('root')` 根占用权与组合替换；第三方主题注册别名 token；停靠套件浮窗/分裂树全量能力 |
| **D10** 通知与后台 | **四层通知粒度分层**；已读 ≠ 已完成且不影响历史/模型；**已展示通知不被后续快照撤销**；定时任务编辑器两处复用 + 专门空态插画；反馈旁路「仅写日志、不进上下文」；弹窗关闭焦点复位 | 宿主内存提醒表 → 单窗口下简化为本地持久化已读表；cron 规则编辑器（ShineAI 是否有定时任务**未确认**）；feedback 需自建 | 多客户端共享已读/未读；「离线期间完成也补提醒」的跨前端一致性；账号级服务端通知 |

### 3.3 五个跨包共性结构（比任何单包都值得抄）

这五条在 62 个包里反复出现，是 dsh 真正的方法论：

1. **三层分离：纯核 → 绑定层 → 功能包**。业务包只拿 props、**不做数据订阅**，订阅统一在渲染器 outlet 完成。这直接决定「新增一个功能页的成本」。
2. **Slot 声明式扩展点（5 种 kind）**：`single` / `list` / `keyed` / `chain` / `hoc`。ShineAI 用不了类型链，但**「按 key 分派 + 有兜底」的模式可以照搬**——D1 的工具卡、D6 的 provider 卡、D7 的技能卡都靠它。
3. **空态/加载/错误的分级惯例**：① 静默隐藏（条件不满足就整块不渲染，不留占位）；② 显式加载行（不伪造数据）；③ 失败保留原状 + 内联错误（不乐观清空）。**注意反例**：「目录或任务记录错误**仍保留查看入口**」——错误不降级为隐藏。
4. **状态点语义全局唯一**：`idle 灰 / blocked 橙 / running 动画 / done 绿` 跨包复用。值得抄的是「语义固定、位置固定」，不是颜色本身。
5. **键盘与无障碍是硬约束**：顶层 Esc/Tab 与关闭回焦、`aria-activedescendant`/`aria-keyshortcuts`、审批面板 Enter 批准 / Esc 拒绝且焦点在「拒绝」时 Enter 保留原生拒绝、粗指针下隐藏快捷键提示但**保留占位以稳定宽度**。

### 3.4 需要自建等价物的 8 个 Cordis 阻塞点

| # | dsh 机制 | 影响面 | ShineAI 替代思路 |
|---|---|---|---|
| 1 | Slot 类型链（5 kind + 声明合并类型推导） | 几乎所有功能的扩展方式 | 运行期注册表（React context + Map），放弃编译期类型推导 |
| 2 | 插件生命周期与 disposer 幂等 | registry 重建、binding 释放、事件订阅去重 | 显式注册/注销函数 + 单例 manager |
| 3 | Remote 命名空间与投影帧 | 所有「前端读宿主状态」的地方 | 映射到现有 857 个 IPC 通道 |
| 4 | `configForms` 的 `whileServed` | 「能力不存在则整页消失」 | 显式能力探测 + 页面内条件渲染 |
| 5 | `sidebarRightTabs` / Tab 域 | 右栏 tab 生命周期与导航来源 | 自建 tab 描述符（kind / 关闭策略 / 是否持久） |
| 6 | composer 接管投票（`chain`） | 审批/问答/plan 的输入区占据方式 | 简化为「固定座位 + 单一活动接管者」 |
| 7 | `ctx.theme` 快照 + `--dsw-*` 注入 + 首屏同步引导 | 主题/字号/字体全链路 | CSS 变量 + 首屏 inline 注入，机制可等价 |
| 8 | `cordis.yml` 一行替换表面实现 | 目录选择器等双实现 | 用环境/平台判断在入口选实现 |

**另外 3 条「看起来像 Cordis 其实不是」**（最接近普通 React 项目，可放心借鉴代码组织方式）：`ui-primitives`（157 文件 0 cordis）、`ui-dockkit`（25 文件 0 cordis）、`ui-slots` 的类型定义部分。

### 3.5 明确不做的总清单（跨域汇总）

- **插件生态类**：插件级 composer 接管投票、`cordis.yml` 组合替换、pnpm 运行时、`renderSlot('root')` 根占用权、第三方主题别名 token。
- **多客户端类**：多前端共享已读提醒、「离线期间完成也补提醒」、账号级服务端通知、文档级粘贴路由。
- **重运行时类**：持久工作流运行节点、PTC 并行工具调用递归树、停靠套件浮窗/分裂树、sandbox 浏览器 tab。
- **ShineAI 无对应模型**：`inherited-history`（fork 继承历史）、`whileServed` 命名空间服务矩阵。

### 3.6 dsh 完全帮不上的地方（必须自建）

1. **MCP 管理面板**：dsh 侧**没有 MCP 管理 UI**——结论成立，但不要把「提到 MCP」等同于「有 MCP 能力」。按 QA 实测 `rg -il 'mcp' ui-*/` 命中 **4 个文件**，其中只有 `ui-chat/src/client/conversation-nodes/README.zh.md:278,295,331` 是实质相关（工具名归类：`list_mcp_resources`/`read_mcp_resource` 归 `tools` 组）；其余三处分别是同名 `README.md`、`ui-chat/tests/process-groups.client.spec.ts:216`（测试断言）、`ui-brand-official/src/client/home-whale/artwork.ts:25`（像素鲸鱼图案里的字面串 `'MCP.connect()'`，非功能）。D7 的 MCP 管理面板零参照。
2. **Provider 生态**：ShineAI 有 4 家 CLI 登录 + `provider:key-pool:` 12 通道 + 中转，dsh 是自有账号体系。D6 的凭证/配额/切换部分零参照。
3. **Butler 浮动窗**：ShineAI 特有形态，D10 的浮窗语义零参照。
4. **团队/Mission/Orchestrator 三套编排的语义**：dsh 的团队/子代理面**分散在 4 个包**——`ui-agent-team`、`ui-subagent`、`ui-workflow-run`（本文归 D8）与 `ui-settings-subagent`（本文归 D6，因此在本表里容易被漏算）。它们提供的是「开关位置、显示条件、任务行几何、折叠策略」这类**呈现规则**（见 §3.2 D8 行），而 ShineAI 的 `team:`/`mission:`/`orchestrator:` 语义（认领、评审、冲突、干预、Mission 生命周期）在 dsh 侧**无对应**——所以 D8 可借呈现、不可借语义。
5. **`kanban:` 29 通道的任务板**：dsh 无对应。

---

## 4. 需要你拍板的决策点

11 项。每项给 2–3 个选项、我的推荐、以及影响面。**这是本文档的审阅重点**——其余章节都是为这 11 个判断提供依据。其中 **D-01 / D-02 / D-03 / D-06 是 P0 级前置**，其余可以延后拍。

### D-01 平行外壳怎么落地

- **选项 A**：整壳一次性接管（新渲染层全替换）
- **选项 B**：逐域渐进 + 每域独立开关
- **选项 C**：不做外壳，继续走 `patch-*.mjs` 补丁路线
- **推荐：B**。A 的失败面是「全应用不可用」；C 的失败面是 292 个脆锚点持续累积（判断 B）。
- **影响面**：决定其余 9 个域的排期方式与 §5 的依赖顺序是否成立。选 B 需要每个域都有「切回原产物」的开关（各域 ⑦ 已按此写回退）。

### D-02 渲染层源码归属

- **选项 A**：维持「编译产物 + 构建期补丁」
- **选项 B**：引入可读源码树（需上游授权或自行维护 fork）
- **选项 C**：外壳自建，产物只作参考
- **推荐：按 B 的目标设计、按 A 的现状排期**（第一版用 C 的形态落地，即外壳自有源码树，但不试图替换产物）。
- **影响面**：决定 24 个补丁脚本 / 475 个锚点是继续增长还是逐步退役。B 的代价是长期维护 fork；C 的代价是双轨期（产物 + 外壳）并存。

### D-03 与 dsh 的关系

- **选项 A**：直接借代码
- **选项 B**：只借模式（事件三域、seam 三角、disposer、门禁流水线等）
- **选项 C**：不参考
- **推荐：B**。§3.2 已给出逐域三分类。
- **影响面**：A 有许可与破坏性变更风险（dsh 为开发者预览版，62 包里 60 个 import Cordis，搬过来等于搬宿主机）；C 会让文档里 §3 的价值归零。

### D-04 D1 消息呈现的重写半径

- **选项 A**：只换外层框架，消息组件保留原产物
- **选项 B**：连消息气泡与内容卡一起重写
- **选项 C**：连流式渲染协议一起改
- **推荐：第一版 A → 第二版 B**。C 不在本轮范围。
- **影响面**：A 风险最低但会有视觉割裂（新旧混排）；B 收益最大但滚动锚定/流式是最高风险面（D1 风险 1）。**A 是唯一能保证「第一个版本不砸掉主场景」的选择。**

### D-05 D2 运行中发送的默认行为

- **选项 A**：默认排队，`Ctrl/Cmd+Enter` 打断
- **选项 B**：默认打断，`Ctrl/Cmd+Enter` 排队
- **选项 C**：每次弹选择
- **推荐：A**（对应 dsh `ui-conversation` 的 Queue/Steer 双模式，且按钮文案随模式变）。
- **影响面**：改默认键位直接影响老用户（D2 风险 1）；C 是每轮多一次点击，不可作为长期方案。缓解：首次出现时给一次性行内提示。

### D-06 D5 工具确认态本轮怎么做 ⚠ 本项依据被 01 修正

- **原文缺口表述**：G-2 说「门禁只有 allow/deny 两档」。**按源码核实后已修正**：`tool-gate-policy.cjs:12` 的词表**已含 `ask`**，`:15` 的拒绝优先序也已就绪；`tool-gate-policy.cjs:7` 注释明说「ask 尚无渲染层通道，因此按 deny 处理」；`execution-policy.cjs:30` 把结果二值化为 allow/deny。**缺口是「1 个事件通道 + UI」，不是主进程框架改造。**
- **选项 A**：一次做到位——新增 `execution:approval-request` 事件通道 + 完整三选项确认态（允许一次 / 本会话此类 / 拒绝）
- **选项 B**：先做「只读命令展示 + 拒绝」，暂不给「允许」
- **选项 C**：不做，保持现状
- **推荐：A**。前置已缩小为 1 个事件通道 + `execution-policy.cjs:30` 的单点改动，成本远低于原估；B 只能止血（用户至少看见完整命令），但危险命令依然无法执行；C 让安全性缺口长期存在。
- **影响面**：D5 是 P0；此决策同时决定 §5 里 D5 是否阻塞 D4/D6 的排期。

### D-07 D7 技能/MCP 可见性口径（G-6）

- **选项 A**：显式裁剪并展示「在 N 个会话可见」/「全局」
- **选项 B**：维持隐式，UI 如实显示「作用域未确认」
- **选项 C**：弱化作用域概念，只给全局开关
- **推荐：A**（最小集先只做 `skill:visibility`，`mcp:visibility` 跟进）。
- **影响面**：A 需新增 1–2 个通道 + `mcp-save.cjs`/`mcp-probe.cjs` 的判定；B 诚实但体验差（且会长期停留在 B）；C 让「装了但某些会话看不到」变成不可解释。

### D-08 D8 团队视图本轮做到哪

- **选项 A**：本轮只做主进程只读投影（`team-projection.cjs`）+ 保留原视图
- **选项 B**：UI 一并重做（P2 但排进本轮）
- **选项 C**：完全不做
- **推荐：A**。G-7 未解时重写 UI 会返工。
- **影响面**：A 让状态可读且不承诺规则语义；B 的返工概率高（协作语义还会变）；C 保留「95 通道 ↔ 一个轮询页面」的现状。

### D-09 `dev:` 前缀通道是否正式化

- **选项 A**：双注册过渡（`dev:appearance:*` + `appearance:*` 指向同一存储）
- **选项 B**：直接改名（破坏性）
- **选项 C**：维持 `dev:` 不动
- **推荐：A**。
- **影响面**：涉及 6 个通道（appearance 4 + pet 2）；**这是「改名」不是「净新增」**，4 个改名额不计入 §1.2 的 9–19；若采纳 ④ 的 `surface-window:set-background`，那是真净新增 1 个（§1.2 已单列进上限）。B 会让旧配置与调试脚本失效；C 让产品能力继续挂在开发前缀上。

### D-10 D10 通知中心与 Butler 浮动窗的关系

- **选项 A**：通知中心为唯一入口，浮动窗降为快捷视图
- **选项 B**：两者平级，各自免打扰
- **选项 C**：只做 badge，不做中心
- **推荐：A**。
- **影响面**：A 需新增 2–4 个通道（3 个必需 + `notification:activity` 可选）+ `notification-hub.cjs`；B 会保留「同一条弹两次」的风险；C 零成本但「不知提示从哪来」必然复发。

### D-11 新增 IPC 的审批口径

- **选项 A**：每域新增通道需在设计阶段逐个列名并签字
- **选项 B**：设计阶段只定命名空间与最小必需集，具体通道名实现时再定
- **选项 C**：不新增，全部复用既有 857 个通道
- **推荐：B**。
- **影响面**：A 让设计阶段变成接口评审（成本高，且现在写不出字段级契约——见判断 C）；C 会逼 UI 用不匹配的通道硬拼，D5 的确认态与 D10 的通知中心基本不可行。

---

## 5. 实施依赖顺序

十个域合并为 **9 个节点**（D1 与 D3 共用一个节点：二者共用侧栏与消息数据源，拆开会导致侧栏被改两次）。

```mermaid
graph LR
  A[D9 外观与设置<br/>底座:主题/密度/材质] --> B[D1+D3 会话<br/>呈现与管理]
  A --> C[D2 输入与编排]
  B --> C
  C --> D[D5 工具与终端<br/>含确认态]
  C --> E[D10 通知与后台]
  D --> F[D4 工作区与文件]
  D --> G[D6 模型与能力配置]
  G --> H[D7 技能与 MCP 与市场]
  E --> H
  H --> I[D8 多智能体与团队<br/>第二批]
```

**四条前置关系说明**：

1. **D9 必须最先**：主题变量、间距刻度、焦点环、滚动条样式不确定，其余九域会各自发明一套（这是 **P0/M** 的全部理由）。
2. **D5 有一个外部前置**：`execution:approval-request` 事件通道 + `execution-policy.cjs:30` 单点改动。若按 D-06 选 A，这是本顺序里唯一跨主进程的动作，建议与 D9 并行启动。
3. **D8 排最后**：P2 来自「协作语义未固定（G-7）」，且需要主进程先做只读投影，否则 UI 只能靠 95 个通道轮询。
4. **D10 与 D5 并行**：二者共用「后台/执行中」的语义但不互相阻塞；D10 → D7 的边表示「市场安装属后台长任务，需要通知中心先能报进度」。

**分批建议**（若按 D-01 选 B 的逐域渐进）：

| 批次 | 域 | 理由 |
|---|---|---|
| 第 0 批（底座） | D9 | 其余九域的前置 |
| 第 1 批（主场景） | D1+D3、D2 | 用户每天经过的两块，风险最高也最值得先做 |
| 第 2 批（止血） | D5 确认态、D10 通知中心 | 安全性 + 高频抱怨，可与第 1 批并行 |
| 第 3 批（整理） | D4、D6、D7 | 语义收敛类，收益稳定但不紧急 |
| 第 4 批（第二批） | D8 | 协作语义未固定，只做只读投影 |

---

## 6. 未验证项清单

四组，按「影响多少结论」排序。**任何一组里的项目被推翻，都会导致对应章节的措辞需要修改。**

### A 组 · 架构级（影响全文档）

| # | 未验证 | 原因 | 影响面 |
|---|---|---|---|
| A-1 | 全部打包 chunk（`index-0LVJEr5c.js` 等）的组件与交互 | 混淆产物，只读文件名与字节数 | **D1–D10 的「现状 UI」一律未确认**，所有 ③ 段都是设计意图而非现状描述 |
| A-2 | `src/main/index.js` 内 837 个通道的业务语义 | 单行混淆，未解读 | D3/D6/D7/D8/D10 的交互细节只能靠通道名推断 |
| A-3 | preload 与台账的交叉核对（「台账有无人调用」/「有人调用台账没有」） | 台账只覆盖注册点 | 全部域的 ⑤ 依赖可能漏记或多记 |
| A-4 | 66 个未确认注册点的通道名（HEAD 口径） | 通道是变量/模板/表达式 | 任何域都可能有漏记通道 |
| A-5 | 各域性能预算（首屏可交互 / 面板切换 / 长列表滚动） | 现有产物无基线测量 | §2.0「性能口径」只能写「未确认」；D1/D3/D5/D8 的验收里相关条目待测 |

### B 组 · 通道与语义级

| # | 未验证 | 影响 |
|---|---|---|
| B-1 | `pty:get-shells` 返回「shell 类型」还是「已开实例」 | 决定 D5 能否做多标签终端（决定 `pty:list`/`pty:attach` 是否要加） |
| B-2 | 队列在 UI 上是否已可见 | 决定 D2 是「新增」还是「重排」 |
| B-3 | Butler 浮动窗与主窗口通知是否已去重 | 决定 D10 是合并还是新建 |
| B-4 | `file-manager:stat` 缺失是否为真缺口 | `fs:` 只有 1 个通道，但前端是否已有等效本地判断未确认 |
| B-5 | `session:watch-list-graph`、`scheduler:*`、`completion:*`、`search:*` 四组通道用途 | 名称可读、语义未确认（影响 D3、D10） |
| B-6 | `kanban:` 29 通道归 D3 还是 D8 | 本文口径：**D3 只读消费（列表面板）／D8 计入「全项目最大一块」**（§2.8① 的 143 合计含它），两处都出现是因为同一任务板被两个视图共用；排序真相源仍未定（见 §2.3⑤ 新增登记项） |
| B-7 | 会话 500 条 / 目录 10000 文件的真实性能 | D3、D4 验收依赖 |
| B-8 | 通知在打包/安装版的真实投递（系统通知策略） | D10 验收第 4 条能否成立 |
| B-9 | `resources/builtin-mcps/shineai-claw` 对外暴露的工具清单 | D7 的作用域呈现 |
| B-10 | `dev:input-flow:*` 等「由补丁注入但不经 `index.html`」通道的注入机制 | D2/D4/D5 的「生效补丁」判定口径 |

### C 组 · dsh 侧（禁止当事实引用）

| # | 未验证 | 影响 |
|---|---|---|
| C-1 | 每个 `ui-*` 包空态的具体文案与插图（只读 README 概述段，未核 locale 字典） | §3 只说「分级惯例」，不引用具体文案 |
| C-2 | `ui-workspace` 全量行为（README 304 行只读到第 24 行） | D3 的会话行 action slot 完整清单未确认 |
| C-3 | `ui-sidebar-documentpreview` 渲染器清单是否可关 | D4 的预览类型分派只写「按类型分派 + 兜底」 |
| C-4 | `ui-chat` 15 种节点各自的空/错态表现 | D1 的节点分层只借「闭集 + 兜底」结构 |
| C-5 | `ui-tool` 内置原子视图与 wire 工具名的对应表 | D5 的「按键分发」只借机制不借映射 |
| C-6 | `ui-primitives` 组件目录全表 | §3.4 第 3 条只声明「零 cordis」 |
| C-7 | dsh 市场索引的具体格式（02 已标注未确认） | D7 的 G-8 只借「离线索引 + 运行期校验」模式 |
| C-8 | ShineAI 侧对应能力（预览/模型目录/子 Agent/定时任务/PTY）在 02 写作时未核 | 已由 01 部分补齐；仍不确定的见 B 组 |

### D 组 · 本文合成中发现、需你注意的存疑点

| # | 存疑点 | 说明 |
|---|---|---|
| D-1 | **03 与 01 对 G-2 的表述不一致** | 03 沿用 G-2 原文（只有 allow/deny），01 按源码核实为「词表已含 ask、缺渲染层通道」。**本文采用 01**（§2.5①、D-06 已按此修正）。若你认为应以 G-2 原文为准，D-06 的推荐需改回「等主进程改造」 |
| D-2 | **03 的 D1① 引用了不存在的引用关系** | 03 称 `dev-chat-workbuddy.css` 已挂在 `index.html`，实测不在引用列表（未跟踪资产）。已在 §1.3 订正 |
| D-3 | **03 总览表与自身 ⑤ 段对 D5/D9 的「需新 IPC」不一致** | 已在 §1.2 订正并说明口径 |
| D-4 | **净新增通道区间已按逐域重算** | 03 汇总的「9–16」无法由逐域列表复算；§1.2 已按最小/最大集重算为 **9–19**（全局上限 22），并单列 D9 的 4 个改名为非净新增。最终值仍需 D-11 选 B 后按最小集收敛 |
| D-5 | **脏区数量** | 任务书写「134 项」（`20 D / 37 M / 77 ??`）。实测 `git status --porcelain` = **135 项 / 20 D / 37 M / 78 ??**，差额是**本文这个新增未跟踪文件本身**（134 预存在 + 1 本文）。01 §0.2 也记为 135，口径一致。本轮未清理任何脏区 |
| D-6 | **`renderer/assets` 文件数两个口径** | HEAD 已跟踪 **1562** / 工作区 **1569**。03 只写了 1569（工作区），本文并列标注，避免混用 |
| D-7 | **03 记为「105 个待新增通道」的清单** | 逐域 ⑤ 实际清点约 **20 组候选**（每项都是「按 UI 形态反推的最小集」），实现阶段可能用既有通道等价实现；该数字不进总览表，只作可选增强参考 |

### E 组 · S 级建议（本轮**不返工**，仅记录待你决定）

两轮 QA 共提 12 条 S 级。按返工约定，本节只登记不修改；其中 member-1 的 6 条在上一次 9 处 B 级修正时已顺带落地（此处列出便于你核对是否认可），member-2 的 6 条**保持现状**。

| # | 来源 | 建议内容 | 现状 | 影响 |
|---|---|---|---|---|
| S-1 | member-1 | §2.1② 第 4 条把「`on` 类注册在全部 857 个通道里只有 7 个」改为「923 个注册点中 `on` 仅 7 处（按注册方式计）」 | **已落地**（§2.1②） | 口径正确性；857 是唯一通道数，7 是注册方式计数，混写会误导 |
| S-2 | member-1 | §2.5⑤ 的 `quick-action:`「shell 类 4」需注明 3 个（`exec-shell`/`shell-kill`/`shell-stdin`），含 `exec-builtin` 才为 4 | **已落地**（§2.5⑤） | 通道归属精度 |
| S-3 | member-1 | §2.1① 的「本域直接相关约 10 个」正好 10 个，去掉「约」 | **已落地**（§2.1①） | 表述精度 |
| S-4 | member-1 | §1.3「命名空间数 102」注明取自 `--json` 的 `namespaces.length`，可用 `rg -c '^### \`'` 交叉校验 | **已落地**（§1.3） | 可复算性 |
| S-5 | member-1 | §2.8① 列 18 个命名空间未给合计，补「合计 143，其中 team+mission+orchestrator = 95」 | **已落地**（§2.8①） | 避免「95」被误读为整域通道数 |
| S-6 | member-1 | §6 B-6 与 §2.3/§2.8 对 `kanban:` 29 的归属说法不一，建议点名「D3 只读消费 / D8 算最大一块」 | **已落地**（§6 B-6） | 归属一致性 |
| S-7 | member-2 | §6 C-7 括注「02 已标注未确认」失实——02 的 §5 八条里没有这一条；改为「02 未覆盖，本文补记」 | **未改**（仍写「02 已标注未确认」） | 归因诚实性；不改变结论（dsh 市场索引格式确实未被 02 覆盖） |
| S-8 | member-2 | §2.9③「见 §3.3」指错，首屏同步引导实为 **§3.4 第 7 条** | **未改**（仍写「见 §3.3」） | 交叉引用可读性 |
| S-9 | member-2 | §3.4 第 3 条把「857 个 IPC 通道」与 dsh Remote 并列，易被读成 1:1 映射；建议加注「全量 857，实际每域只用其中数个」 | **未改** | 读者预期管理 |
| S-10 | member-2 | 「composer 接管投票」同时出现在 D1 与 D2 的「明确不做」，建议 D1 移除（该机制本质属 D2 输入面） | **未改**（D1/D2 各留一处） | 去重；不影响决策 |
| S-11 | member-2 | §3.2 全表无行号引用；而 02 自身行号约半数偏移（`ui-renderer:44→32`、`ui-sidebar-right:31→39`、`ui-slots:24→28`、`ui-agent-team:44→28`、`ui-tool:28→32`、`ui-approval:22→21`、`ui-chat:14→13`、`ui-conversation:26→31`），若补行号须先校正 02 | **未改**（保持无行号） | 可溯源性与返工成本；本轮若补行号会引入新的未验证定位 |
| S-12 | member-2 | 「停靠套件浮窗/分裂树」（§3.5）与「分栏无限嵌套的停靠套件」（§3.2 D4 行）是同一物的两种措辞，建议统一 | **未改**（两处并存） | 术语一致性；不影响语义 |

> 这 12 条都不改变任何结论或数字。要采纳 S-7 … S-12，需要一次独立的"仅文案"返工（其中 S-11 还需先校正 02 的行号，属另一份产物）。

---

## 7. 审阅时建议重点看的 5 个位置

按「看完能改变决策」排序：

1. **§1.1 总览表** —— 一屏决定 P0/P1/P2 与工作量分布。特别看 **D9 行**（「需新 IPC = 4 个改名 + 1 个净新增」是合成时对 03 的订正）和 **D5 行**（1–4 个，最小集 1 个）、**D10 行**（2–4 个，`notification:activity` 可选）。若你不接受这些订正，后续 §5 的排期都要动。
2. **§2.5 D5① ＋ §4 D-06** —— 本文与 03 分歧最大的地方，也是**唯一有源码证据链**的地方（`tool-gate-policy.cjs:7,12,15` + `execution-policy.cjs:30`）。这条证据决定了「工具确认态」是低成本的 1 个通道，还是原以为的大改造。**请优先确认这条。**
3. **§2.1 D1③ 消息四层分层 ＋ 执行带** —— 全文档风险最高的设计面（滚动锚定、流式、中止态）。D-04 的推荐（第一版只换外层框架）需要你在这里点头。
4. **§4 D-01 / D-02** —— 外壳落地方式与源码归属。这两个不定，其余 9 个域的排期都是空谈。
5. **§6 A 组 ＋ D 组 ＋ E 组** —— A 组决定「所有 ③ 段都是设计意图而非现状」这句免责到底有多重；D 组是我在合成时发现、需要你判定的 7 处存疑（尤其 D-1 与 D-5）；**E 组是 12 条 S 级：member-1 的 6 条已落地待你确认，member-2 的 6 条未改、等你决定是否开一次「仅文案」返工**。

---

## 附录 A · 实际跑过的命令与退出码

全部只读命令。基线 `main@fa321a0`。

| # | 命令 | 退出码 | 关键输出 |
|---|---|---|---|
| 1 | `node scripts/ipc-inventory.mjs --check --tracked-only` | **0** | `[ipc-inventory] OK 台账与实测一致（口径 tracked-only）：唯一通道 857，注册点 923（双引号 835 / 单引号 22 / 未确认 66）` |
| 2 | `rg -c '^### \`' docs/IPC_INVENTORY.md` | 0 | `102`（命名空间数；来源 01 §0.3 #2） |
| 3 | `wc -l -c src/main/index.js` | 0 | `47 17033483`（来源 03 §8 #3） |
| 4 | `git ls-tree -r --name-only HEAD src/main/extensions/ \| rg -c '\.cjs$'`；`ls -1 src/main/extensions/*.cjs \| wc -l`；`git status --porcelain src/main/extensions/ \| rg -c '^\?\?'` | 0 | `52` / `63` / `11` |
| 5 | `git ls-tree -r --name-only HEAD scripts/ \| rg 'scripts/patch-.*\.mjs$' \| rg -vc 'patch-anchors-audit'` | 0 | `24` |
| 6 | `git ls-tree -r --name-only HEAD src/renderer/assets/ \| wc -l`；`ls -1 src/renderer/assets \| wc -l`；`git ls-files src/renderer \| wc -l` | 0 | `1562` / `1569` / `1685` |
| 7 | `git show HEAD:src/renderer/index.html \| rg -o 'dev-[a-z0-9-]+\.(css\|js)' \| sort -u` | 0 | 列出 **9** 个：`dev-appearance.css`、`dev-chat-images.css`、`dev-diagram-viewer.css`、`dev-sidebar-space-list.css`、`dev-startup.css`、`dev-startup.js`、`dev-storage-migration.js`、`dev-task-progress.css`、`dev-workbench.css`（**无** `dev-chat-workbuddy.css`） |
| 8 | `cat -n src/main/extensions/execution-policy.cjs \| sed -n '1,40p'`；`rg -n "VOCABULARY\|PRECEDENCE\|ask" src/main/extensions/tool-gate-policy.cjs` | 0 | `:12 VOCABULARY = {allow, allowed-once, ask, deny}`；`:15 PRECEDENCE = [deny, ask, allowed-once, allow]`；`:7` 注释「ask has no renderer channel yet, so it denies…」；`execution-policy.cjs:30` `decision.allow ? 'allow' : 'deny'` |
| 9 | `git status --porcelain \| wc -l` | 0 | `135`（20 D / 37 M / 78 ??，预存在，**未处理**） |
| 10 | `rg -n "475\|292" docs/PATCH_ANCHORS.md` | 0 | `475` 锚点 / `292` brittle / `0 error` `13 warning`（HEAD 口径 25 脚本 / 69 补丁单元） |
| 11 | `node scripts/ipc-inventory.mjs --json --tracked-only` → 过滤 `channel.includes('key-pool')` | 0 | **12**：`provider:key-pool:` 的 `add`/`remove`/`update`/`list`/`set-config`/`get-config`/`test`/`test-all`/`fetch-models`/`import-current`/`reset-health`/`clear-cooldown` |
| 12 | `git show HEAD:src/main/extensions/running-input.cjs \| wc -l`；`wc -l < src/main/extensions/running-input.cjs` | 0 | **310**（HEAD）/ **506**（工作区） |
| 13 | 逐个 `git show HEAD:<ext> \| wc -l \| sort -rn` | 0 | HEAD 最长扩展 **`upstream108.cjs` 334 行**，次之 `running-input.cjs` 310、`web-llm-mcp.cjs` 141 |
| 14 | `node scripts/ipc-inventory.mjs --json --tracked-only` → 过滤 `startsWith('task:')` | 0 | **6**：`create`/`create-from-expert-suggestion`/`delete`/`get-all`/**`start-session`**/`update` |

**未跑过的**：`npm run check`、`npm run build`、任何 smoke、任何应用启动。本任务只产出文档，跑构建会污染 `out/` 且对文档无验证价值。所有性能类结论均标「未确认」。

## 附录 B · 文档统计与自查

| 项 | 值 |
|---|---|
| 文档总行数 | **1233** 行 / ≈122.5 KiB（约 125,400 B；精确值以 `wc -l -c` 为准——本表自身也占字节，故只给量级） |
| 功能域覆盖 | **10 / 10**（D1 会话与消息呈现、D2 输入与编排、D3 会话管理、D4 工作区与文件、D5 工具与终端、D6 模型与能力配置、D7 技能与 MCP 与市场、D8 多智能体与团队、D9 外观与设置、D10 通知与后台） |
| 每域段数 | 8 段齐全（① 现状 ② 问题 ③ 目标 UI 形态 ④ 功能边界 ⑤ 依赖 ⑥ 优先级+工作量 ⑦ 风险与回退 ⑧ 验收） |
| 决策点 | **11** 项（D-01 … D-11），其中 P0 级前置 4 项（D-01 / D-02 / D-03 / D-06） |
| 依赖图 | mermaid `graph LR`，**9** 个节点（D1+D3 合并为一个节点） |
| 未验证项 | A 组 5 项 / B 组 10 项 / C 组 8 项 / D 组合成存疑 7 项，合计 **30** 项 |
| S 级记录 | E 组 **12** 条（member-1 6 条已落地 / member-2 6 条未改），全部不改变结论与数字 |
| 合成订正 | 4 处（§1.2 两处、§1.3 一处、§2.5+D-06 一处）：D9 需新 IPC、D5 区间、`dev-chat-workbuddy.css` 引用、G-2 表述 |
| QA 复核修正（轮次 0） | **9 处 B 级全部修正**：key-pool 11→**12**（8+12+11=31）、D4 命名空间 8→**11**（8 动作+3 系统壳）×3 处、D2 会话通道 15→**18** ×2 处、`running-input.cjs` 506→**工作区 506 / HEAD 310**（HEAD 最长 `upstream108.cjs` 334）、净新增 9–16→**9–19**（上限 22）、D10 2–3→**2–4**（activity 可选）、D9 补「+1 净新增」、`task:` 6 含 `start-session`、字节数改为实测值。另采 6 处 S 级建议 |
| 返工轮次 1 | **11 处 B 级全部修正** = 轮次 0 的 9 处（IPC 数字，值以 `docs/IPC_INVENTORY.md` 台账为准）+ 本轮 2 处 §3.6 dsh 表述（①MCP 提及面按实测 4 个文件改写，结论「dsh 无 MCP 管理 UI」不变；②团队/子代理面按实测改写为分散在 `ui-agent-team`/`ui-subagent`/`ui-workflow-run`/`ui-settings-subagent` 4 个包，并区分「可借呈现、不可借语义」）。12 条 S 级按约定**不返工**，登记在 §6 E 组 |
| 本轮新增文件 | 仅本文件 |
| 未改动 | `src/main`、`src/preload`、`src/renderer`、`package.json`、`archive/`；未清理/未 stash/未 revert 任何脏区 |

