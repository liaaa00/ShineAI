'use strict';
// The "should I interrupt?" judge.
//
// The watcher can only see facts (a session has been quiet, a session failed). Deciding
// whether that fact is worth interrupting a person about needs judgement, so this layer
// asks a model. Three rules keep it from becoming a source of noise:
//
//   1. It is opt-in. Without a configured judge model, the caller keeps using the plain
//      rule gate and nothing changes.
//   2. Failures are never treated as "yes". A timeout, an empty answer or a malformed
//      reply returns `{ skipped }` and the caller falls back to the rule gate.
//   3. An explicit "no" is respected and recorded with the reason, so the user can see
//      why a finding stayed quiet instead of wondering.
const TIMEOUT_MS = 25000;
const MAX_CONTEXT = 1200;

const SYSTEM_PROMPT = [
  '你是一个安静的后台助理，任务是判断「现在是否值得打断用户」。',
  '你会收到一条自动检测到的信号。只在下面的情况回答 YES：',
  '- 用户大概率不知道这件事，而且知道之后能立刻采取行动',
  '- 这件事正在消耗用户的时间或会导致返工',
  '回答 NO 的情况：用户显然已经知道、只是正常等待、只是慢、或者这条信息本身没有可执行的动作。',
  '只输出一行：YES 或 NO，然后跟一个短句说明理由。不要解释你的思考过程。',
].join('\n');

function buildPrompt(candidate, context) {
  const lines = [
    '信号类型：' + String(candidate?.type || 'unknown'),
    '信号描述：' + String(candidate?.text || ''),
  ];
  const detail = String(context || '').trim();
  if (detail) lines.push('会话最近的输出（截断）：\n' + detail.slice(0, MAX_CONTEXT));
  return lines.join('\n\n');
}

// Parses the model's one-line answer. Anything that is not clearly YES/NO is treated
// as unusable rather than guessed at.
function parseVerdict(text) {
  const raw = String(text || '').trim();
  if (!raw) return { usable: false, reason: 'empty' };
  const first = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean)[0] || '';
  const match = /^(YES|NO)\b[\s,:，、-]*(.*)$/i.exec(first);
  if (!match) return { usable: false, reason: 'unparseable', raw: first.slice(0, 120) };
  return {
    usable: true,
    interrupt: match[1].toUpperCase() === 'YES',
    reason: (match[2] || '').trim().slice(0, 200),
  };
}

function resolveJudgeConfig(settings, providers) {
  const configured = settings?.proactiveJudge;
  if (!configured || configured.enabled !== true) return null;
  const providerId = String(configured.providerId || '').trim();
  if (!providerId) return null;
  const provider = (providers || []).find(item => item && item.id === providerId) || null;
  if (!provider) return null;
  const model = String(configured.model || provider.defaultModel || (provider.availableModels || [])[0] || '').trim();
  if (!model) return null;
  return {
    providerId,
    model,
    apiBaseUrl: String(provider.apiBaseUrl || '').trim(),
    apiKey: String(provider.apiKey || '').trim(),
    adapterType: String(provider.adapterType || '').trim(),
  };
}

// One non-streaming completion. Kept deliberately small: this is a classification
// call, not a conversation.
async function askModel(config, prompt, { fetchImpl = fetch } = {}) {
  const base = config.apiBaseUrl.replace(/\/+$/, '');
  if (!base) return { usable: false, reason: 'no-endpoint' };
  const isAnthropic = /anthropic|claude/i.test(config.adapterType) || /anthropic\.com/i.test(base);
  const url = isAnthropic
    ? (/\/v1$/i.test(base) ? base + '/messages' : base + '/v1/messages')
    : (/\/v1$/i.test(base) ? base + '/chat/completions' : base + '/v1/chat/completions');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const headers = { 'content-type': 'application/json' };
    let body;
    if (isAnthropic) {
      headers['anthropic-version'] = '2023-06-01';
      headers['x-api-key'] = config.apiKey;
      body = { model: config.model, max_tokens: 120, system: SYSTEM_PROMPT, messages: [{ role: 'user', content: prompt }] };
    } else {
      headers.authorization = 'Bearer ' + config.apiKey;
      body = {
        model: config.model,
        max_tokens: 120,
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: prompt }],
      };
    }
    const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
    const raw = await res.text();
    if (!res.ok) return { usable: false, reason: 'http-' + res.status, detail: raw.slice(0, 200) };
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return { usable: false, reason: 'bad-json' }; }
    const text = isAnthropic
      ? (Array.isArray(parsed?.content) ? parsed.content.map(part => part?.text || '').join('') : '')
      : (parsed?.choices?.[0]?.message?.content || '');
    return parseVerdict(text);
  } catch (error) {
    return { usable: false, reason: error?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

// The public entry point used by the watcher. Returns one of:
//   { interrupt: true,  reason }        → worth telling the user
//   { interrupt: false, reason }        → the model said no
//   { skipped: <why> }                  → no judgement available, fall back to rules
async function judge(candidate, context, { settings, providers, fetchImpl } = {}) {
  const config = resolveJudgeConfig(settings, providers);
  if (!config) return { skipped: 'not-configured' };
  const verdict = await askModel(config, buildPrompt(candidate, context), { fetchImpl });
  if (!verdict.usable) return { skipped: verdict.reason };
  return {
    interrupt: verdict.interrupt,
    reason: verdict.reason || (verdict.interrupt ? 'worth interrupting' : 'not worth interrupting'),
    model: config.model,
  };
}

module.exports = { judge, askModel, parseVerdict, resolveJudgeConfig, buildPrompt, SYSTEM_PROMPT };
