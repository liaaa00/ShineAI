// 夹具：字段形状严格照 `session:conversation-history` 与 `session:get-history` 的真实返回
// （见 bindings/ipc.ts 的来源注释）。内容为脱敏的示意文本，不含任何真实会话数据。

/** conversation-history 的返回：按 timestamp 升序的消息数组。 */
export const SESSION_MESSAGES = [
  {
    id: 'u-1', sessionId: 'session-demo-1', role: 'user',
    content: '帮我把 PRD 第 4 节的内部编号改成业务语言，别改坏引用。',
    timestamp: '2026-11-15T12:00:00.000Z', isError: false,
  },
  {
    id: 'a-1', sessionId: 'session-demo-1', role: 'assistant',
    content: '先定位第 4 节里内部编号出现的位置，再动手改。',
    timestamp: '2026-11-15T12:00:04.000Z', isError: false,
  },
  {
    id: 't-1', sessionId: 'session-demo-1', role: 'assistant', content: null,
    toolName: 'Grep', toolInput: { pattern: 'SLC-|UC-', path: 'docs/prd' },
    toolUseId: 'call_grep_1', timestamp: '2026-11-15T12:00:05.000Z', isError: false,
  },
  {
    id: 'r-1', sessionId: 'session-demo-1', role: 'tool', content: null,
    toolUseId: 'call_grep_1', toolResult: '3 处匹配（第 4 节正文 12 处 / 接口文档 1 处）',
    timestamp: '2026-11-15T12:00:05.400Z', isError: false,
  },
  {
    id: 'a-2', sessionId: 'session-demo-1', role: 'assistant',
    content: `共 3 处，都在第 4 节。两类编号要分开处理：

- \`SLC-\` 开头的是旧编号，换成业务语言
- \`UC-\` 开头的是用例编号，保留不动

| 位置 | 出现次数 | 处理 |
|---|---|---|
| 第 4 节正文 | 12 | 替换 |
| 接口文档引用 | 1 | 同步 |

替换后跑一次构建校验：

\`\`\`bash
npm run build
\`\`\``,
    timestamp: '2026-11-15T12:00:09.000Z', isError: false,
  },
  {
    id: 't-2', sessionId: 'session-demo-1', role: 'assistant', content: null,
    toolName: 'Bash', toolInput: { command: 'npm run build' },
    toolUseId: 'call_bash_1', timestamp: '2026-11-15T12:00:10.000Z', isError: false,
  },
  {
    id: 'r-2', sessionId: 'session-demo-1', role: 'tool', content: null,
    toolUseId: 'call_bash_1', toolResult: 'built in 8.8s',
    timestamp: '2026-11-15T12:00:22.000Z', isError: false,
  },
  {
    id: 'a-3', sessionId: 'session-demo-1', role: 'assistant',
    content: '第 4 节的内部编号已全部换成业务语言，接口文档里的引用也同步更新，构建通过。',
    timestamp: '2026-11-15T12:00:23.000Z', isError: false,
  },

  {
    id: 'u-2', sessionId: 'session-demo-1', role: 'user',
    content: '再把导出脚本跑一遍。',
    timestamp: '2026-11-15T12:02:00.000Z', isError: false,
  },
  {
    id: 't-3', sessionId: 'session-demo-1', role: 'assistant', content: null,
    toolName: 'Bash', toolInput: { command: 'node scripts/export.mjs' },
    toolUseId: 'call_bash_2', timestamp: '2026-11-15T12:02:01.000Z', isError: false,
  },
  {
    id: 'r-3', sessionId: 'session-demo-1', role: 'tool', content: null,
    toolUseId: 'call_bash_2', toolResult: 'EACCES: permission denied, open dist/out.pdf',
    timestamp: '2026-11-15T12:02:02.000Z', isError: true,
  },
  {
    id: 'a-4', sessionId: 'session-demo-1', role: 'assistant',
    content: '输出目录没有写权限，换到临时目录再试一次。',
    timestamp: '2026-11-15T12:02:04.000Z', isError: false,
  },
  {
    id: 's-1', sessionId: 'session-demo-1', role: 'system',
    content: '上下文压缩：前 6 轮工具输出已折叠',
    timestamp: '2026-11-15T12:02:05.000Z', isError: false,
  },

  {
    id: 'u-3', sessionId: 'session-demo-1', role: 'user',
    content: '顺便核对一下页数和书签目录。',
    timestamp: '2026-11-15T12:03:00.000Z', isError: false,
  },
  {
    id: 'a-5', sessionId: 'session-demo-1', role: 'assistant', content: null,
    thinkingText: '先读页数信息，再抽一页书签检查。',
    timestamp: '2026-11-15T12:03:01.000Z', isError: false,
  },
  {
    id: 't-4', sessionId: 'session-demo-1', role: 'assistant', content: null,
    toolName: 'Bash', toolInput: { command: 'node scripts/pagecount.mjs dist/out.pdf' },
    toolUseId: 'call_bash_3', timestamp: '2026-11-15T12:03:02.000Z', isError: false,
  },
];

/** session:get-history 的返回：持久化会话列表，config.workingDirectory 决定项目分组。 */
export const WORKSPACE = 'D:\\AI\\ShineAI';

export const PERSISTED_SESSIONS = [
  {
    id: 'session-demo-1', name: '把 PRD 第 4 节的内部编号改成业务语言', status: 'running',
    startedAt: '2026-11-15T12:00:00.000Z', endedAt: null, exitCode: null, estimatedTokens: 41200,
    claudeSessionId: null, providerId: 'claude-code',
    config: { workingDirectory: WORKSPACE, providerId: 'claude-code' },
  },
  {
    id: 'session-demo-2', name: '导出脚本跑不通，排查权限', status: 'error',
    startedAt: '2026-11-15T11:05:00.000Z', endedAt: '2026-11-15T11:20:00.000Z', exitCode: 1, estimatedTokens: 12800,
    claudeSessionId: null, providerId: 'claude-code',
    config: { workingDirectory: WORKSPACE, providerId: 'claude-code' },
  },
  {
    id: 'session-demo-3', name: '核对导出页数和书签目录', status: 'completed',
    startedAt: '2026-11-15T09:41:00.000Z', endedAt: '2026-11-15T09:52:00.000Z', exitCode: 0, estimatedTokens: 8600,
    claudeSessionId: null, providerId: 'claude-code',
    config: { workingDirectory: WORKSPACE, providerId: 'claude-code' },
  },
  {
    id: 'session-demo-4', name: '周报自动化脚本', status: 'completed',
    startedAt: '2026-11-14T18:30:00.000Z', endedAt: '2026-11-14T18:44:00.000Z', exitCode: 0, estimatedTokens: 21000,
    claudeSessionId: null, providerId: 'claude-code',
    config: { workingDirectory: 'd:\\projects\\lite-hr', providerId: 'claude-code' },
  },
  {
    id: 'session-demo-5', name: '同步接口文档里的编号', status: 'completed',
    startedAt: '2026-11-14T10:12:00.000Z', endedAt: '2026-11-14T10:31:00.000Z', exitCode: 0, estimatedTokens: 33000,
    claudeSessionId: null, providerId: 'claude-code',
    config: { workingDirectory: 'd:\\projects\\lite-hr', providerId: 'claude-code' },
  },
  {
    id: 'session-demo-6', name: '归档 2026 Q4 的设计稿', status: 'completed',
    startedAt: '2026-11-10T16:00:00.000Z', endedAt: '2026-11-10T16:20:00.000Z', exitCode: 0, estimatedTokens: 5400,
    claudeSessionId: null, providerId: 'claude-code',
    config: { workingDirectory: 'd:\\AI\\docs', providerId: 'claude-code' },
  },
];
