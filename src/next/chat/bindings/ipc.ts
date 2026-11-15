// 会话相关 IPC 的真实契约（M0 核实结果）。
//
// 来源不是猜测，是 `src/main/index.js`（官方 asar 恢复快照，压缩代码里逐一读出来的）：
//   - 通道清单与参数：preload 频道表（`api`/`channel`/`params` 三元组）
//   - `session:conversation-history` 实现：offset 约 2745580，合并 DB 消息与活动会话消息后按 timestamp 升序
//   - 消息行 → 返回对象的映射：`mapConversationRow`，offset 约 5973687
//   - DB 列定义：迁移 v0x10 的 `conversation_messages` 建表语句
//   - `session:get-history` 实现：offset 约 2723915 之后的相邻 handler（持久化会话列表）
//
// 硬约束：本文件只描述「真实返回什么」，不做任何形状猜想；猜的字段一律标 TODO。

/** `session:conversation-history` / `-paged` 返回的元素。字段全部来自 mapConversationRow。 */
export interface ConversationMessage {
  /** message_uuid 优先，退化到自增 id 的字符串形式。 */
  readonly id: string;
  readonly sessionId: string;
  /** DB 里是自由文本；实测取值 user / assistant / system。 */
  readonly role: string;
  readonly content: string | null;
  /** DB 原样（SQLite 的 CURRENT_TIMESTAMP 或 ISO 串），排序用它，不要假设时区。 */
  readonly timestamp: string;
  readonly attachments?: unknown;
  readonly toolName?: string | null;
  /** DB 里是 JSON 文本，映射时已 parse；parse 失败为 undefined。 */
  readonly toolInput?: unknown;
  readonly toolResult?: string | null;
  readonly isError: boolean;
  readonly thinkingText?: string | null;
  readonly usage?: { readonly inputTokens: number; readonly outputTokens: number };
  readonly toolUseId?: string | null;
  /** metadata_json parse 结果，节点类型线索可能在这里。 */
  readonly metadata?: unknown;
  readonly fileChange?: unknown;
}

/** `session:conversation-history-paged` 的返回。 */
export interface ConversationHistoryPage {
  readonly messages: ReadonlyArray<ConversationMessage>;
  readonly hasMore: boolean;
}

/** `session:get-history` 返回的元素：持久化会话列表（侧栏用）。 */
export interface PersistedSession {
  readonly id: string;
  readonly name: string;
  /** 含 workingDirectory —— 侧栏「按项目分组」就靠这个字段。 */
  readonly config: { readonly workingDirectory?: string; readonly providerId?: string; readonly [key: string]: unknown };
  readonly status: string;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly exitCode: number | null;
  readonly estimatedTokens: number;
  readonly claudeSessionId: string | null;
  readonly providerId: string;
}

/** 运行中排队/回显输入（preload `dev:input-flow:*` 与 running-input 文件同构）。 */
export interface RunningInput {
  readonly id: string;
  readonly revision: number;
  readonly text: string;
  readonly state: 'pending' | 'sent' | 'dismissed';
  readonly createdAt: string;
  readonly transport?: string;
  readonly sentAt?: string;
  readonly resolvedAt?: string;
  readonly confirmedBy?: string;
}

/**
 * 本前端允许调用的通道白名单。刻意不照抄 92 个 `session:*`：
 * 只列会话读路径与三条回覆，写操作等接互动时再逐个加（避免顺手调错通道）。
 */
export const CHANNELS = {
  history: 'session:conversation-history',
  historyPaged: 'session:conversation-history-paged',
  sessionList: 'session:get-history',
  sessionByIds: 'session:get-by-ids',
  queue: 'session:get-queue',
  answerQuestion: 'session:answer-question',
  approvePlan: 'session:approve-plan',
  confirm: 'session:confirm',
} as const;

export type ChannelName = (typeof CHANNELS)[keyof typeof CHANNELS];
