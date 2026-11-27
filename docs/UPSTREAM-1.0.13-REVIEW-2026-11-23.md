# 官方 1.0.13 借鉴评估（2026-11-23）

## 范围与结论

对照 `D:/AI/SpectrAI-v1013-recovered/src` 与当前 `D:/AI/ShineAI/src`，重点为实际卡顿、长会话和 Agent Teams。此轮只读分析，没有移植产品代码，没有运行官方程序，没有改安装版或真实数据库。提取目录的 `verification.json` 记录 1665 个文件字节匹配；这是提取记录，不是本轮重新验证或功能测试。附带比较报告基线为 1.0.9，不能直接作为当前定制版的差异。

建议顺序：本地性能诊断 → 对话/工具详情分离加载 → 后台历史数据分批清理 → worktree 手动删除校验。当前 UI 和团队可靠性修复应保留。

## 1. 最值得移植：对话正文与工具过程分开读取

当前 `D:/AI/ShineAI/src/renderer/assets/index-0LVJEr5c.js:149301` 首次 `getConversationPaged(sid, { limit: 500 })`，较老消息每次 200 条（149348），属于已有普通分页，并非全量历史一次加载。

新版 `D:/AI/SpectrAI-v1013-recovered/src/renderer/assets/index-BDSrzfER.js:168242` 设置 `DESKTOP_DIALOGUE_INITIAL_LIMIT = 100`、`DESKTOP_DIALOGUE_OLDER_LIMIT = 100`、`DESKTOP_DIALOGUE_RECENT_TOOL_LIMIT = 200`。168413 通过 `mode: "dialogue"` 请求正文和有限近期工具；168490 `loadTurnTools` 根据 `totalToolRows / loadedToolRows / nextToolCursor` 在展开后读取工具过程；272999、273865 是调用入口。

新版预加载 `D:/AI/SpectrAI-v1013-recovered/src/preload/index.js:2282` 新增 `getConversationTurnTools`。主进程 `D:/AI/SpectrAI-v1013-recovered/src/main/index.js` 的 `getConversationMessagesDialoguePaged`、`aggregateTurnToolCountsInSql`、`getConversationTurnTools` 配合执行：SQL 汇总工具数量、复合时间戳+ID游标、查询主表/归档表/历史表，并处理未落盘消息。

收益机制：减少第一次读取、IPC传输、前端合并和渲染中的工具细节体积。100 是对话条数，不能把 500→100 直接说成总加载量减少80%，近期工具与边界补齐仍会增加数据。

难度中高。必须成套移植数据库查询、IPC、store和原有轮次折叠；只降低 limit 会让工具很多的会话看不到完整提问。测试需覆盖同时间戳分页、孤立工具、跨页tool_use/tool_result、归档表、实时流与历史交叠、加载失败重试、跳转定位、展开更多和失败详情。当前 Codex 风格折叠和原始功能控件保留。

## 2. 优先作为诊断基础：性能日志

新版 `D:/AI/SpectrAI-v1013-recovered/src/renderer/assets/index-BDSrzfER.js:443762`：长任务阈值200ms、画布同步计算50ms、同tag日志节流5秒；443836 `installLongTaskObserver`；443866 输入阈值100ms；443868 `installInputDelayObserver`；447581和447582在主界面接入；448079在会话窗口接入。新版预加载 `D:/AI/SpectrAI-v1013-recovered/src/preload/index.js:2118` 是 `log.warnPerf`。

值得借鉴：将用户感觉卡顿变成带当前场景的本地记录，区分JS阻塞、输入延迟和画布计算。诊断本身不等于加速，也不能测出网络慢或所有GPU合成问题。当前已有专项压力脚本，但没有这组官方通用入口；应加本地、限频、可关闭日志及严格IPC校验，不引入官方遥测。

## 3. 后台维护分批让出主线程

新版主进程 `runBackgroundTtlCleanup(a02=0x1e)`，与 `deleteOldActivityEventsChunk`、`activityTtlCursorRowid` 配合：活动事件每块500条、最多400块，每块间等待25ms；日志清理阶段间也让出事件循环；有closed/maintenanceRunning检查，末尾 `wal_checkpoint(PASSIVE)`。

这是具体的维护调度改进候选：数据库很大时避免长时间连续同步清理占用 Electron 主进程。每个SQL块依然同步执行，不能声称已彻底消除数据库卡顿。需要单独确认调用时机、现有保留策略和索引。使用合成大库验证，不对真实数据库做清理；不直接照搬30天默认保留期。

## 4. worktree 手动删除防丢数据

新版主进程 `inspectWorktreeRemovalRisk` / `checkManualWorktreeRemoval` / `removeWorktreeIfSafe` 校验绝对路径、真实linked worktree、主工作区排除、分支一致、脏文件数、内容是否已合入；删除前再次检查HEAD；检查失败返回retained。使用普通 `git worktree remove -- path`，可选分支删除用带预期HEAD的 `update-ref`。

价值是数据安全，不是直接加速。新版仍有旧 `removeWorktree` 强制删除路径，因此新方法存在不代表所有清理入口都安全；移植前逐个核对调用入口。本地已跳过启动自动worktree清理，不能为了跟新版一致把启动清理恢复。

## 5. 已有能力，不作为新增收益

- 工作台按需import：新版 `index-BDSrzfER.js:440497`，当前 `index-0LVJEr5c.js:412701` 都已有；不能凭多个chunk文件宣称整套前端已完成拆包。
- 记忆注入白名单、主题排序、预算和注入详情：当前 `D:/AI/ShineAI/src/main/upstream108/memory.cjs:236` 及241–292已有。新版主进程中同名方法不能再算“新增改进”。仍需独立评估召回命中和模型是否遵守，不能靠存在实现证明效果。
- MCP PathGuard在旧版已有对应chunk，此轮不把新构建哈希当安全改进。

## 6. 不应整块覆盖的部分

新版 `D:/AI/SpectrAI-v1013-recovered/src/main/index.js`：

- `submitExternalEvaluation` 在pendingEvaluations缺失且数据库review_pending时，仍执行 `acceptTaskSubmission(..., "system-auto-resolve", "accepted")`，传入 `passed:false` 也自动接受。
- `finalizeTeamByUser` 仍调用 `completeAllActiveTasks`，该方法SQL会将pending/in_progress/blocked与review_pending任务批量改为完成，待评审改accepted。

本地刚加的 `D:/AI/ShineAI/src/main/extensions/team-reliability.cjs` 必须保留。新版并没有解决这两个问题。

新版还增加常驻专家、日程看板、网页模型桥接等大块功能；与本轮减轻负担的目标不一致。官方登录、会员、遥测、云协作、relay和发布不移植；已退役workflow和prototype不恢复。

## 尺寸与证据限制

当前renderer入口18,349,259字节，新版19,929,065字节（实读文件长度）。当前包含既有定制和部分上游移植，大小不是纯官方版本对比，也不直接代表运行速度；至少不能宣称新版入口更轻。

主进程混淆字符串仅静态解码至 `D:/AI/ShineAI/.test-data/upstream-v1013-main.decoded.cjs`；没有执行应用主模块。此轮两次子代理分析未正常完成，结论来自主代理直接核对源码。没有运行真实新版A/B，所有收益均为机制判断而非实测加速值。
