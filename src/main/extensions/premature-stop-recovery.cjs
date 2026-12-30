'use strict';

// Detects and recovers from premature "intent-only" stops where a model (especially
// Gemini / DeepSeek / GLM behind Anthropic or OpenAI relays) executes tool calls,
// announces its next action in a brief line (e.g. "编辑未生效，重新应用" or
// "下面修改 ocean.js："), and mistakenly emits end_turn with zero tool calls.

const MAX_INTENT_ONLY_CHARS = 140;

const PREMATURE_STOP_CONTINUE_PROMPT =
  '你刚才只预告了下一步操作，还没有实际调用工具执行。请立即调用对应工具落实这一步并继续完成当前任务；若任务已全部完成，请直接给出完整的最终结果说明。';

// Explicit completion, refusal, or user-question cues must NEVER trigger auto-continue.
const COMPLETION_OR_QUESTION_RE = new RegExp(
  [
    '[?？]\\s*$',
    '(?:已完成|已经完成|全部完成|已修复|已修改|已更新|已生成|已保存|已创建|已写入|已解决|已验证|已交付|完成交付|处理完毕)',
    '(?:请确认|请问|请提供|请告诉|是否需要|需要我|要不要|方便提供|请前往.*配置|未配置|无法继续|已停止)',
    '\\b(?:all\\s+done|completed|finished|all\\s+set|ready\\s+for|let\\s+me\\s+know|would\\s+you\\s+like|please\\s+confirm|could\\s+you\\s+clarify|cannot\\s+proceed)\\b',
  ].join('|'),
  'i'
);

// Explicit immediate-action intent phrases that promise an unexecuted next tool step.
const IMMEDIATE_INTENT_RE = new RegExp(
  [
    '[:：]\\s*$',
    '(?:重新应用|重新编辑|重新修改|重新写入|重新运行|重新执行|重新渲染|重新截图|重新检查|重新测试|重新构建)',
    '(?:立即|马上|现在)(?:修改|编辑|修复|应用|补上|重写|运行|执行|检查|查看|读取|验证|截图|渲染)',
    '(?:接下来|下面)(?:我来|我将|开始|先)?(?:修改|编辑|修复|应用|补上|重写|运行|执行|检查|查看|读取|验证|截图|渲染)',
    '(?:让我|我来|先)(?:先|来|继续)?(?:修改|编辑|修复|应用|补上|重写|运行|执行|检查|查看|读取|验证|截图|渲染|确认|定位)',
    '(?:补上|继续(?:修改|编辑|修复|应用|检查|验证|执行|处理|排查|渲染))',
    '\\b(?:re-?applying|let\\s+me\\s+(?:fix|edit|update|patch|apply|re-?apply|check|read|inspect|run|verify|render|capture)|now\\s+(?:fixing|editing|updating|applying|patching|running|checking|verifying|rendering)|proceeding\\s+to\\s+(?:fix|edit|update|apply|run|check|verify))\\b',
  ].join('|'),
  'i'
);

function extractLatestAssistantText(resultText, messages) {
  if (typeof resultText === 'string' && resultText.trim()) {
    return resultText.trim();
  }
  if (Array.isArray(messages)) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (!m) continue;
      if (m.role === 'user') break;
      if (m.role === 'assistant' && !m.isThinking && typeof m.content === 'string' && m.content.trim()) {
        return m.content.trim();
      }
    }
  }
  return '';
}

const LEAKED_TEXT_TOOL_CALL_RE = new RegExp(
  [
    '<tool_call\\b',
    '<function_calls\\b',
    '<invoke\\s+name=',
    '\\{"(?:tool|tool_name|function|name)"\\s*:\\s*"(?:read_file|write_file|edit_file|apply_patch|bash|glob|grep|repo_map|update_plan|call_mcp_tool|spawn_agent|Read|Edit|Write|Bash)"',
    '```(?:tool_call|tool_code|function_call)\\b',
    '(?:^|\\n)\\s*(?:read_file|write_file|edit_file|apply_patch|bash|update_plan|call_mcp_tool)\\s*\\(\\s*\\{',
  ].join('|'),
  'i'
);

const NORMAL_DOC_FENCE_RE = /```(?!tool_call\b|tool_code\b|function_call\b)[a-z0-9_-]*\s*\r?\n/i;

function looksLikeLeakedToolCallStub(trimmed) {
  if (!LEAKED_TEXT_TOOL_CALL_RE.test(trimmed)) return false;
  // Never intercept structured documentation/explanations that merely show a normal code block example
  // (e.g. ```json {"name":"Edit"} ``` or prose explaining <tool_call> format).
  if (NORMAL_DOC_FENCE_RE.test(trimmed) && !/<tool_call\b|<function_calls\b|<invoke\s+name=/i.test(trimmed)) {
    return false;
  }
  const nonEmptyLines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (nonEmptyLines.length > 6 && COMPLETION_OR_QUESTION_RE.test(trimmed) && !/^\s*(?:<tool_call\b|<function_calls\b|<invoke\s+name=|\{|```(?:tool_call|tool_code|function_call)\b)/i.test(trimmed)) {
    return false;
  }
  return trimmed.length <= 2200 || /^\s*(?:<tool_call\b|<function_calls\b|<invoke\s+name=)/i.test(trimmed);
}

function isPrematureIntentOnlyStop(text, options = {}) {
  const { hadToolCalls = false } = options || {};
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;

  // Crush-style plain-text leaked tool-call detection (gives Claude SDK parity without new bundle anchors).
  if (looksLikeLeakedToolCallStub(trimmed)) {
    return true;
  }

  if (!hadToolCalls) return false;
  if (trimmed.length > MAX_INTENT_ONLY_CHARS) return false;

  // Never intercept structured replies (code fences, tables, bullet lists, or links).
  if (/```|\n\s*(?:[-*+]|\d+\.)\s+|\|.+\||https?:\/\//i.test(trimmed)) return false;
  const nonEmptyLines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (nonEmptyLines.length > 2) return false;

  if (COMPLETION_OR_QUESTION_RE.test(trimmed)) return false;
  return IMMEDIATE_INTENT_RE.test(trimmed);
}

function createPrematureStopGuard(maxContinues = 2) {
  const limit = Math.max(0, Math.min(3, Number(maxContinues) || 2));
  const guard = {
    count: 0,
    maxContinues: limit,
    prompt: PREMATURE_STOP_CONTINUE_PROMPT,
    shouldContinue(text, options = {}) {
      if (guard.count >= guard.maxContinues) return false;
      if (!isPrematureIntentOnlyStop(text, options)) return false;
      guard.count += 1;
      return true;
    },
  };
  return guard;
}

module.exports = {
  MAX_INTENT_ONLY_CHARS,
  PREMATURE_STOP_CONTINUE_PROMPT,
  extractLatestAssistantText,
  isPrematureIntentOnlyStop,
  createPrematureStopGuard,
};
