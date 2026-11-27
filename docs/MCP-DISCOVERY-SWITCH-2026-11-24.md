# MCP 按需发现修复与模型切换分析（2026-11-24）

## 范围与结果

只修改 D:/AI/ShineAI 开发源码及构建产物。没有改 E 盘安装、真实数据库、账号配置、工具执行审批或原模型选择界面。原有开发预览窗口没有重启，新逻辑须在下一次启动后生效。

本轮落实 MCP 发现修复；模型切换只做源码分析和隔离实测，没有调整迁移策略。

## MCP 发现

原开发模式启动只从元数据缓存恢复工具；没有缓存时启动扫描返回空目录。后续 search_mcp_tools 只查询该目录，导致没有启动服务却给出不完整/连接故障式警告。

新增 src/main/extensions/mcp-discovery.cjs，通过 scripts/patch-mcp-discovery.mjs 接入原主进程网关搜索：

- 启动保留 cache-only；指纹匹配、成功且 24 小时内的缓存直接复用。
- 指定 server_id 的搜索只发现该服务。无指定服务时每批最多三个；同一服务并发请求共享一个发现任务。
- 缓存缺失、过期、配置指纹失效时按需连接；有效缓存没有匹配工具时确认一次服务真实列表。
- 复用原 ensureClient、transport、授权及工具元数据缓存；显式 listTools 验证连接后的列表，避免原 spawnServer 吞掉列表请求错误。
- 区分 not_discovered、discovering、cached、discovered、discovered_empty、connection_failed、authorization_required。状态响应不输出指纹、连接配置或异常原文。
- 连接失败沿用原负缓存退避；运行时配置更改后回收旧客户端。
- 整次搜索等待预算 15 秒；到期仍发现中的任务可继续，后续请求共享任务。
- AgentMCPServer 的 mcp:search_tools 桥接单独预留 20 秒（连接等待 1000ms），其他增强请求保留原预算。实际链路测试发现原 2500ms 搜索预算会先于服务发现结束而超时，已一并修复。

补丁对主进程的定位限定到 VOt bootstrap，并有测试确保同名 HTTP 内部函数不受影响。开发变换入口已接入，out 由 build 生成。

## 模型切换为什么会慢

截图的“模型服务”包含 Claude SDK、Codex CLI、OpenAI API 三种适配器。已存在会话的服务切换涉及会话迁移；新建会话尚未创建时的选择只更新本地表单。以下分析针对既有会话。

| 路径 | 实际操作 | 验证范围 |
| --- | --- | --- |
| 同一 OpenAI API 服务换模型 | 更新会话 model、密钥/端点绑定及 API 客户端配置 | 隔离真实 Electron，通过原 renderer store 和 IPC 连续切换，34ms、42.7ms、19.6ms |
| Claude SDK 同类原位换模型 | 关闭 SDK query、input stream，abort，重建 query options 和 pipeline，可带 resume | 源码确认；未测真实 Claude 服务耗时 |
| Codex 换模型 | 管理器检测到模型变化时强制重建路径，保留恢复上下文 | 源码确认；未测真实 Codex 耗时 |
| 跨适配器服务切换 | buildMigrationContext → reinjectMcpConfig → start/resume 目标适配器 → terminate 旧适配器 | 源码确认；未作真实服务耗时比较 |
| 目标仍运行时切换 | 返回 queued，等当前轮安全边界后执行 | 源码确认，排队等待与实际执行耗时不同 |

跨适配器 buildMigrationContext 在具备 LLM 服务时默认启用摘要增强，会等待 adapter.summarizeText 或备用 llmService.chat（摘要请求 maxTokens 1500）。因此切换操作可能包含一次额外模型请求。重建路径中更换 Provider ID 也可能启用摘要增强；同 Provider ID 的重建显式关闭该增强。

Claude initSessionPipeline 会 await loadSdk，但 query 创建后的 consumeStream、fetchAndEmitInitData 不在同一 awaited 就绪链上；不能把切换 IPC 返回理解成首个模型响应已经就绪。

renderer 的 switchProvider 会标记 starting、等待原 switch IPC 返回后再提交结果，期间没有显示“摘要/启动运行环境/迁移完成”等细阶段。后端迁移等待因此表现为同一个切换中状态。

源码证据：src/renderer/assets/index-0LVJEr5c.js 的 useSessionStore.switchProvider 与服务选择回调；src/main/index.js 的 ProviderSwitchOrchestrator.switchProvider、SessionManagerV2.switchProvider/switchModelInPlace/migrateToNewAdapter、ClaudeSdkAdapter.switchModelInPlace/initSessionPipeline、buildMigrationContext/buildMigrationSections/enhanceMigrationSectionsWithLLM。分析提取副本为 .test-data/switch-readable.txt；主源码部分压缩方法只有字节偏移，不能据此编造行号。

实测仅证明同一 API 原位切换在该隔离夹具中没有秒级等待。没有用户那次慢切换的分段计时，无法断言它具体卡在摘要、SDK 初始化、CLI、MCP 还是轮次边界。

建议下一步优先记录各阶段耗时并展示实际进度；随后将本地确定性迁移上下文作为快速路径，LLM 摘要增强设置独立时间预算与保留上下文的回退。需要保持旧会话直到目标适配器成功启动，并保留现有安全边界及上下文恢复。此建议未在本轮实施。

## 实际验证

- test/mcp-discovery.test.mjs：8/8。覆盖缓存命中不连接、空/过期/失效缓存、结果缺项、共享发现、失败/授权/退避、进行中状态、配置变化及补丁定位与专属桥接预算。
- scripts/mcp-discovery-smoke.mjs：真实隔离 Electron、全新 profile、回环模型夹具；先 search_mcp_tools 找到 browser_navigate，再实际调用导航、能力查询、上传、下载。服务器和下载文件内容逐字节匹配，错误列表为空。
- 同一夹具通过原 renderer store 连续切换 API 模型，返回的 sessionInitData 模型均正确；耗时为 34、42.7、19.6ms。此处没有真实远端模型推理或 Claude/Codex 登录验证。
- npm run check：exit 0，487 普通单元测试全部通过；原生套件及 build/verify/各项 smoke 均通过。产物 outputMatchesSource=true，buildFingerprint=ebc2cc64d8392699b6b371a410715f8782e17f365c83b22736b83fc0f6918a42。local-runtime smoke 的 maxIpcMs=134。
- 证据：.test-data/mcp-discovery-x26wAy/report.json、tool-results.json；全量检查 .test-data/mcp-discovery-check.log（PowerShell UTF-16 日志），可读副本 .test-data/mcp-discovery-smoke-final3.utf8.log。

本轮未提交 git；保留此前授权工作区修改。
