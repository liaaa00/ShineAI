'use strict';

/**
 * Long-session stability helpers for Web LLM browser conversations.
 *
 * Pure Node (zero Electron top-level imports) so every rule can be tested in isolation:
 * 1. Per-site proactive handoff thresholds (turns & sent chars)
 * 2. Periodic lightweight `shineai-tool` protocol reinforcement & soft drift detection
 * 3. Distinct `conversation_too_long` classification (strictly prior to rate-limit `quota_exceeded`)
 * 4. Two-tier handoff summary: retiring-tab self-summary (45s guarded) + deterministic redacted local summary
 * 5. Cross-site switch continuity & resume baseline estimation from SQLite history
 * 6. In-memory message window trimming
 */

const { defaultRedact, parseToolCalls } = require('./web-llm-tools.cjs');

const SELF_SUMMARY_TIMEOUT_MS = 45_000;
const PROTOCOL_REMIND_INTERVAL_TURNS = 12;
const DEFAULT_MAX_MEMORY_MESSAGES = 200;

const SITE_THRESHOLDS = {
  claude: { maxTurns: 24, maxChars: 120_000 },
  chatgpt: { maxTurns: 32, maxChars: 160_000 },
  deepseek: { maxTurns: 32, maxChars: 160_000 },
  kimi: { maxTurns: 32, maxChars: 160_000 },
  doubao: { maxTurns: 32, maxChars: 160_000 },
  qwen: { maxTurns: 32, maxChars: 160_000 },
  gemini: { maxTurns: 48, maxChars: 320_000 },
  custom: { maxTurns: 30, maxChars: 140_000 },
};

function normalizeSiteKey(siteOrId) {
  const raw = typeof siteOrId === 'string'
    ? siteOrId
    : String(siteOrId?.id || siteOrId?.presetId || siteOrId?.name || '');
  const lower = raw.trim().toLowerCase();
  if (!lower) return 'custom';
  if (SITE_THRESHOLDS[lower]) return lower;
  for (const key of Object.keys(SITE_THRESHOLDS)) {
    if (key !== 'custom' && lower.includes(key)) return key;
  }
  return 'custom';
}

function getSiteThresholds(siteOrId) {
  const key = normalizeSiteKey(siteOrId);
  return {
    siteKey: key,
    ...(SITE_THRESHOLDS[key] || SITE_THRESHOLDS.custom),
    protocolRemindInterval: PROTOCOL_REMIND_INTERVAL_TURNS,
  };
}

// ---------------------------------------------------------------------------
// Error classification (conversation_too_long MUST be checked before quota_exceeded)
// ---------------------------------------------------------------------------

const CONVERSATION_TOO_LONG_PATTERNS = [
  /maximum\s+length\s+for\s+this\s+conversation/i,
  /conversation\s+has\s+reached\s+(?:its\s+)?(?:maximum\s+)?length/i,
  /(?:this\s+)?(?:conversation|chat|thread)\s+is\s+too\s+long/i,
  /prompt\s+is\s+too\s+long/i,
  /context\s+(?:length|window)\s+(?:exceeded|limit|full)/i,
  /exceeded\s+(?:the\s+)?(?:maximum\s+)?(?:context|conversation)\s+(?:length|limit|window)/i,
  /(?:please\s+)?(?:start|open)\s+a\s+new\s+(?:chat|conversation)/i,
  /your\s+message\s+(?:was\s+)?too\s+long\s+for\s+this\s+conversation/i,
  /对话.{0,8}(?:过长|太长|已满|已达.{0,6}(?:长度|字数|轮次|上下文)?上限|达到.{0,6}(?:长度|字数|轮次|上下文)上限)/,
  /(?:当前|此|本|该)对话.{0,8}(?:长度|字数|上下文|轮次|消息数).{0,6}(?:上限|限制|已满|超出)/,
  /上下文(?:长度|窗口)?(?:已满|超出|达到上限|已达上限)/,
  /请(?:开启|新建|切换).{0,4}新对话/,
  /新建对话.{0,4}继续/,
];

const QUOTA_EXCEEDED_PATTERNS = [
  /usage\s+limit/i,
  /rate\s+limit/i,
  /too\s+many\s+requests/i,
  /try\s+again\s+later/i,
  /额度用完|被限流|请求过于频繁|稍后再试/,
  /(?:已达|达到).{0,6}(?:上限|限制)/,
];

function extractErrorText(input) {
  if (!input) return '';
  if (typeof input === 'string') return input;
  return String(input.message || input.text || input.content || '');
}

function isConversationTooLongError(input) {
  if (!input) return false;
  if (typeof input === 'object' && input.code === 'conversation_too_long') return true;
  const text = extractErrorText(input).trim();
  if (!text) return false;
  return CONVERSATION_TOO_LONG_PATTERNS.some((re) => re.test(text));
}

function isQuotaExceededError(input) {
  if (!input) return false;
  if (isConversationTooLongError(input)) return false;
  if (typeof input === 'object' && input.code === 'quota_exceeded') return true;
  const text = extractErrorText(input).trim();
  if (!text) return false;
  return QUOTA_EXCEEDED_PATTERNS.some((re) => re.test(text));
}

/**
 * Safe check for short page error tails / extracted error replies in presets.cjs.
 * Distinguishes real conversation-length blockers from long assistant answers discussing limits.
 */
function isConversationTooLongPageNotice(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed || trimmed.length > 900) return false;
  return CONVERSATION_TOO_LONG_PATTERNS.some((re) => re.test(trimmed));
}

// ---------------------------------------------------------------------------
// Protocol reinforcement & Soft Drift Detection
// ---------------------------------------------------------------------------

function shouldReinforceProtocol({
  toolsEnabled = false,
  webTurnCount = 0,
  lastProtocolReinforcedTurn = 0,
  charsSinceLastReinforce = 0,
  siteMaxChars = 120_000,
  needsProtocolReminder = false,
} = {}) {
  if (!toolsEnabled) return false;
  if (needsProtocolReminder) return true;
  if (webTurnCount <= 0) return false;
  if (webTurnCount - lastProtocolReinforcedTurn >= PROTOCOL_REMIND_INTERVAL_TURNS) return true;
  const charBudget = Math.max(20_000, Math.min(60_000, Math.floor((Number(siteMaxChars) || 120_000) * 0.25)));
  if (charsSinceLastReinforce >= charBudget) return true;
  return false;
}

const DRIFT_CLAIM_PATTERNS = [
  /我已(?:经)?(?:为你|帮你)?(?:修改|更新|创建|新建|写入|保存|编辑|删除)了?(?:\s*文件|\s*代码|\s*如下|[^\n。；]{0,36}\.[a-z0-9]{1,8})/i,
  /(?:已|已经)(?:完成)?(?:写入|保存到|更新了|修改了)[^\n。；]{0,36}\.[a-z0-9]{1,8}/i,
  /I(?:'ve| have)\s+(?:updated|modified|created|written|edited|saved)\s+(?:the\s+)?(?:file\s+)?[`"']?[\w./\\-]+\.[a-z0-9]{1,8}/i,
];

function detectProtocolDrift({
  toolsEnabled = false,
  webTurnCount = 0,
  replyText = '',
  parsedCallCount = 0,
} = {}) {
  if (!toolsEnabled || parsedCallCount > 0 || webTurnCount < 8) return false;
  const text = String(replyText || '');
  if (!text.trim()) return false;
  if (DRIFT_CLAIM_PATTERNS.some((re) => re.test(text))) return true;
  // Also flag a very large raw non-tool code block accompanied by file-editing phrasing
  const codeBlockMatch = text.match(/```(?!(?:shineai-tool)\b)[^\n]*\n([\s\S]{450,}?)```/);
  if (codeBlockMatch && /(?:完整代码|修改后的|替换为|保存到|写入|覆盖|请更新|更新如下|updated file|replace with)/i.test(text)) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Proactive auto-handoff decision & history baseline estimation
// ---------------------------------------------------------------------------

function shouldProactiveHandoff({
  conversationUrl = '',
  webTurnCount = 0,
  webCharsSent = 0,
  siteId = 'custom',
} = {}) {
  if (!conversationUrl) return { needed: false, reason: null, thresholds: getSiteThresholds(siteId) };
  const thresholds = getSiteThresholds(siteId);
  if (webTurnCount >= thresholds.maxTurns) {
    return { needed: true, reason: 'turn_limit', thresholds };
  }
  if (webCharsSent >= thresholds.maxChars) {
    return { needed: true, reason: 'char_limit', thresholds };
  }
  return { needed: false, reason: null, thresholds };
}

/**
 * Finds the timestamp (ms) of the latest automatic webpage handoff activity so
 * `estimateSessionUsageFromHistory` only counts messages belonging to the CURRENT
 * `conversationUrl` instead of previous rotated webpages across app restarts.
 */
function findLatestHandoffTimestamp(activities) {
  if (!Array.isArray(activities) || activities.length === 0) return 0;
  let latest = 0;
  for (const act of activities) {
    if (!act) continue;
    const detail = String(act.detail || act.message || act.content || '');
    if (!/已自动开启干净新网页并继承前序进度|已自动换新网页并继承进度重试/.test(detail)) continue;
    const ts = Date.parse(String(act.timestamp || act.createdAt || act.created_at || ''));
    if (Number.isFinite(ts) && ts > latest) latest = ts;
  }
  return latest;
}

/**
 * Estimates webTurnCount / webCharsSent baseline when resuming a persisted session
 * across app restarts so an already-long browser tab does not reset to turn 0,
 * while ignoring messages that belonged to earlier rotated webpages.
 */
function estimateSessionUsageFromHistory(messages, options = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { webTurnCount: 0, webCharsSent: 0 };
  }
  const sinceMs = typeof options.sinceTimestamp === 'number'
    ? options.sinceTimestamp
    : (options.sinceTimestamp ? Date.parse(String(options.sinceTimestamp)) : 0);
  const filterByTime = Number.isFinite(sinceMs) && sinceMs > 0;

  let webTurnCount = 0;
  let webCharsSent = 0;
  for (const msg of messages) {
    if (!msg) continue;
    if (filterByTime) {
      const msgTs = Date.parse(String(msg.timestamp || msg.createdAt || msg.created_at || ''));
      if (Number.isFinite(msgTs) && msgTs <= sinceMs) continue;
    }
    const role = msg.role;
    if (role === 'user') {
      webTurnCount += 1;
      webCharsSent += String(msg.content || '').length;
    } else if (role === 'tool_result') {
      webTurnCount += 1;
      webCharsSent += Math.min(20_000, String(msg.toolResult ?? msg.tool_result ?? msg.content ?? '').length);
    }
  }
  return { webTurnCount, webCharsSent };
}

// ---------------------------------------------------------------------------
// Two-tier handoff summary builders (retiring tab + deterministic local fallback)
// ---------------------------------------------------------------------------

function buildSelfSummaryPrompt() {
  return [
    '[ShineAI 内部进度交接请求 — 请勿调用任何工具]',
    '当前网页对话即将切换到新的干净页面继续，请你用紧凑的中文结构化输出一份进度交接单（总字数控制在 1200 字以内，不要输出任何 `shineai-tool` 代码块）：',
    '1. 用户核心目标与关键约束',
    '2. 已修改/新建的本地文件及当前状态',
    '3. 关键决策、已排查结论与已避开的坑',
    '4. 下一步待办与未完成项',
  ].join('\n');
}

function validateSelfSummary(rawText, options = {}) {
  const redact = typeof options.redact === 'function' ? options.redact : defaultRedact();
  const text = String(rawText || '').trim();
  if (text.length < 40) return null;
  if (isConversationTooLongError(text) || isQuotaExceededError(text)) return null;
  const parsed = parseToolCalls(text);
  if (parsed.calls.length > 0) return null;
  const cleaned = redact(parsed.text || text).trim();
  if (cleaned.length < 40) return null;
  if (cleaned.length > 2200) {
    return cleaned.slice(0, 2200) + '\n…（交接单已截断）';
  }
  return cleaned;
}

function normalizeMessageRecord(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const role = String(msg.role || '').trim();
  const content = typeof msg.content === 'string' ? msg.content : String(msg.content ?? '');
  const toolName = String(msg.toolName || msg.tool_name || '').trim();
  let toolInput = msg.toolInput !== undefined ? msg.toolInput : msg.tool_input;
  if (typeof toolInput === 'string' && toolInput.trim().startsWith('{')) {
    try { toolInput = JSON.parse(toolInput); } catch {}
  }
  const toolResult = msg.toolResult !== undefined
    ? String(msg.toolResult ?? '')
    : (msg.tool_result !== undefined ? String(msg.tool_result ?? '') : content);
  const isError = Boolean(msg.isError || msg.is_error);
  return { role, content, toolName, toolInput, toolResult, isError };
}

function clipInline(text, max) {
  const compact = String(text || '').replace(/\s+/g, ' ').trim();
  if (compact.length <= max) return compact;
  return compact.slice(0, max - 1) + '…';
}

function extractFileFromTool(toolName, toolInput, fallbackContent) {
  if (toolInput && typeof toolInput === 'object') {
    const p = toolInput.file_path || toolInput.path || toolInput.filePath || toolInput.file;
    if (typeof p === 'string' && p.trim()) return p.trim();
  }
  if (typeof fallbackContent === 'string') {
    const trimmed = fallbackContent.trim();
    if (trimmed && trimmed.length < 180 && !trimmed.includes('\n')) return trimmed;
  }
  void toolName;
  return '';
}

/**
 * Zero-wait deterministic redacted summary built strictly from local ShineAI
 * session history (memory or SQLite fallback). Guarantees progress continuity
 * even when the old webpage is locked, timed out, or switching across sites.
 */
function buildLocalDeterministicSummary(rawMessages = [], options = {}) {
  const redact = typeof options.redact === 'function' ? options.redact : defaultRedact();
  const maxChars = Math.max(1200, Math.min(8000, Number(options.maxChars) || 4200));
  const workingDirectory = String(options.workingDirectory || '').trim();
  const excludeLatestUserText = typeof options.excludeLatestUserText === 'string'
    ? options.excludeLatestUserText.trim()
    : '';

  const normalized = (Array.isArray(rawMessages) ? rawMessages : [])
    .map(normalizeMessageRecord)
    .filter(Boolean);

  // Exclude the very last user message if it is the exact message about to be sent right now
  if (excludeLatestUserText && normalized.length > 0) {
    const last = normalized[normalized.length - 1];
    if (last.role === 'user' && last.content.trim() === excludeLatestUserText) {
      normalized.pop();
    }
  }

  const userMessages = normalized.filter((m) => m.role === 'user' && m.content.trim());
  const writtenFiles = [];
  const writtenSet = new Set();
  const readFiles = [];
  const readSet = new Set();
  const recentErrors = [];

  for (const m of normalized) {
    if (m.role === 'tool_use') {
      const name = m.toolName.toLowerCase();
      const target = extractFileFromTool(m.toolName, m.toolInput, m.content);
      if (target) {
        if (name === 'write' || name === 'edit' || name === 'write_file' || name === 'edit_file') {
          if (!writtenSet.has(target)) {
            writtenSet.add(target);
            writtenFiles.push(target);
          }
        } else if (name === 'read' || name === 'read_file') {
          if (!readSet.has(target)) {
            readSet.add(target);
            readFiles.push(target);
          }
        }
      }
    } else if (m.role === 'tool_result' && m.isError) {
      const snippet = clipInline(m.toolResult || m.content, 180);
      if (snippet) recentErrors.push(`${m.toolName || 'Tool'}: ${snippet}`);
    }
  }

  // Collect last 4 dialogue turns (user/assistant text)
  const dialogue = normalized
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim())
    .slice(-8);

  const sections = [];
  if (workingDirectory) {
    sections.push(`- 工作目录：${workingDirectory}`);
  }
  if (userMessages.length > 0) {
    const firstGoal = clipInline(userMessages[0].content, 280);
    sections.push(`- 初始目标：${firstGoal}`);
    if (userMessages.length > 1) {
      const latestGoal = clipInline(userMessages[userMessages.length - 1].content, 240);
      if (latestGoal !== firstGoal) {
        sections.push(`- 最近诉求：${latestGoal}`);
      }
    }
  }
  if (writtenFiles.length > 0) {
    sections.push(`- 已修改/新建文件（${writtenFiles.length}）：${writtenFiles.slice(-15).join('、')}`);
  }
  if (readFiles.length > 0) {
    const readOnly = readFiles.filter((f) => !writtenSet.has(f)).slice(-10);
    if (readOnly.length > 0) {
      sections.push(`- 已查看文件：${readOnly.join('、')}`);
    }
  }
  if (recentErrors.length > 0) {
    sections.push(`- 近期工具报错：\n${recentErrors.slice(-3).map((e) => `  * ${e}`).join('\n')}`);
  }
  if (dialogue.length > 0) {
    const lines = dialogue.map((m) => {
      const tag = m.role === 'user' ? '用户' : '助手';
      return `  [${tag}] ${clipInline(m.content, 360)}`;
    });
    sections.push(`- 最近对话脉络：\n${lines.join('\n')}`);
  }

  if (sections.length === 0) return '';
  const body = redact(sections.join('\n'));
  if (body.length <= maxChars) return body;
  return body.slice(0, maxChars - 16) + '\n…（摘要已裁剪）';
}

function formatHandoffSection(summary, { reason = 'auto_handoff', previousSiteName = '' } = {}) {
  const body = String(summary || '').trim();
  if (!body) return '';
  if (reason === 'site_switch') {
    const fromHint = previousSiteName ? `（此前由 ${previousSiteName} 处理，现已无缝切换到当前站点）` : '（已从上一网页站点无缝切换过来）';
    return `[跨站对话接力摘要]\n以下是当前 ShineAI 会话的前序进展${fromHint}，请直接继承背景与约定继续处理，无需向用户重复询问已知信息：\n${body}`;
  }
  return `[对话接力摘要]\n原网页对话已接近或达到长度上限，系统已自动开启干净新页面并继承前序进度，请直接基于以下进展继续处理，无需重复已完成步骤：\n${body}`;
}

/**
 * Builds the first-turn prompt for a newly rotated webpage when passive
 * `conversation_too_long` strikes mid-tool-loop (`round > 0`), preserving
 * the tool results that just ran locally.
 */
function buildMidLoopRecoveryPrompt({
  sysPrompt = '',
  protocolPromptText = '',
  handoffSummary = '',
  pendingToolResultsPrompt = '',
} = {}) {
  const parts = [];
  if (sysPrompt) parts.push(`[系统指令]\n${sysPrompt}`);
  if (protocolPromptText) parts.push(protocolPromptText);
  if (handoffSummary) parts.push(formatHandoffSection(handoffSummary, { reason: 'auto_handoff' }));
  if (pendingToolResultsPrompt) {
    parts.push(pendingToolResultsPrompt);
  }
  parts.push('请直接承接以上进度与刚刚返回的本地工具结果继续完成任务；如果已完成，直接给出最终答复。');
  return parts.join('\n\n');
}

function trimMessageWindow(messages, maxCount = DEFAULT_MAX_MEMORY_MESSAGES) {
  if (!Array.isArray(messages)) return;
  const limit = Math.max(20, Math.floor(Number(maxCount) || DEFAULT_MAX_MEMORY_MESSAGES));
  if (messages.length > limit) {
    messages.splice(0, messages.length - limit);
  }
}

module.exports = {
  SELF_SUMMARY_TIMEOUT_MS,
  PROTOCOL_REMIND_INTERVAL_TURNS,
  DEFAULT_MAX_MEMORY_MESSAGES,
  SITE_THRESHOLDS,
  normalizeSiteKey,
  getSiteThresholds,
  isConversationTooLongError,
  isQuotaExceededError,
  isConversationTooLongPageNotice,
  shouldReinforceProtocol,
  detectProtocolDrift,
  shouldProactiveHandoff,
  findLatestHandoffTimestamp,
  estimateSessionUsageFromHistory,
  buildSelfSummaryPrompt,
  validateSelfSummary,
  buildLocalDeterministicSummary,
  formatHandoffSection,
  buildMidLoopRecoveryPrompt,
  trimMessageWindow,
};
