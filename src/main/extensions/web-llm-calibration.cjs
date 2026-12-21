'use strict';

/**
 * Calibration acceptance check for Web LLM sites.
 * Verifies both that the exact nonce marker was echoed and that at least one
 * fenced code block survived extraction (needed for `shineai-tool` blocks),
 * while tolerating minor model/DOM formatting variations such as an optional
 * trailing semicolon, double quotes, markdown emphasis around the marker, or
 * an omitted language tag when falling back to generic DOM extraction.
 */
function matchesCalibrationReply(replyText, nonce, extractCodeBlocks) {
  const text = String(replyText || '');
  const token = `SHINEAI-OK-${nonce}`;
  const hasMarker = text.split(/\r?\n/).some((line) => {
    const cleaned = line.trim().replace(/^[*_`>\s-]+|[*_`\s.,;:!?。；！？]+$/g, '');
    return cleaned === token;
  });
  if (!hasMarker) return false;

  const blocks = typeof extractCodeBlocks === 'function' ? extractCodeBlocks(text) : [];
  const escaped = String(nonce).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const codePattern = new RegExp(`^console\\.log\\(\\s*(['"])${escaped}\\1\\s*\\)\\s*;?$`);
  return blocks.some((block) => {
    const lang = String(block?.lang || '').trim().toLowerCase();
    const okLang = lang === '' || lang === 'js' || lang === 'javascript';
    return okLang && codePattern.test(String(block?.code || '').trim());
  });
}

function hasNewCopyButton(afterCounts, beforeCounts, useGeneric) {
  const afterVal = useGeneric ? (afterCounts?.genCopy ?? afterCounts?.copy ?? 0) : (afterCounts?.copy ?? 0);
  const beforeVal = useGeneric ? (beforeCounts?.genCopy ?? beforeCounts?.copy ?? 0) : (beforeCounts?.copy ?? 0);
  return afterVal > beforeVal;
}

function hasNewMarkdownBlock(afterCounts, beforeCounts, useGeneric) {
  const afterMsg = useGeneric ? (afterCounts?.genMsg ?? afterCounts?.msg ?? 0) : (afterCounts?.msg ?? 0);
  const beforeMsg = useGeneric ? (beforeCounts?.genMsg ?? beforeCounts?.msg ?? 0) : (beforeCounts?.msg ?? 0);
  const afterLast = useGeneric ? (afterCounts?.genLastMsg ?? afterCounts?.lastMsg ?? '') : (afterCounts?.lastMsg ?? '');
  const beforeLast = useGeneric ? (beforeCounts?.genLastMsg ?? beforeCounts?.lastMsg ?? '') : (beforeCounts?.lastMsg ?? '');
  return afterMsg > beforeMsg || afterLast !== beforeLast;
}

function hasAnyReplyGrowth(afterCounts, beforeCounts) {
  return (
    hasNewCopyButton(afterCounts, beforeCounts, false) ||
    hasNewCopyButton(afterCounts, beforeCounts, true) ||
    hasNewMarkdownBlock(afterCounts, beforeCounts, false) ||
    hasNewMarkdownBlock(afterCounts, beforeCounts, true)
  );
}

/**
 * Determine whether an extracted text looks like an accidental echo of the user's
 * own prompt bubble rather than a genuine assistant reply.
 *
 * Notice that ShineAI's Web LLM bridge prepends `[ShineAI 本地工具协议]` on line 1
 * of complex prompts. Naive `reply.includes(firstLine.slice(0, 30))` falsely drops
 * real model responses that mention the protocol header. For assistant-targeted
 * strategies (`copyHook`, `markdownBlock`), only treat the extraction as an echo
 * when it matches or starts like the prompt itself without extending into a reply.
 */
function isPromptEcho(replyText, promptText, strategy = 'markdownBlock') {
  const reply = String(replyText || '').trim();
  if (!reply) return true;
  const prompt = String(promptText || '').trim();
  if (!prompt) return false;
  if (reply === prompt) return true;

  const firstLine = prompt.split(/\r?\n/)[0].trim().slice(0, 30);
  const head80 = prompt.slice(0, 80);

  if (strategy === 'domDiff') {
    if (firstLine && reply.startsWith(firstLine)) return true;
    if (firstLine && reply.length <= prompt.length + 60 && reply.includes(firstLine)) return true;
    return false;
  }

  // copyHook / markdownBlock already target assistant output; only reject literal prompt echoes.
  if (head80.length >= 12 && reply.startsWith(head80) && reply.length <= prompt.length + 80) {
    return true;
  }
  if (firstLine.length >= 6 && reply.startsWith(firstLine) && reply.length <= Math.max(firstLine.length + 20, prompt.length + 40)) {
    // Allow short replies that start with a generic protocol mention only if they diverge quickly.
    if (prompt.length <= 40 || reply.includes(prompt.slice(0, Math.min(prompt.length, 60)))) {
      return true;
    }
  }
  return false;
}

module.exports = {
  matchesCalibrationReply,
  hasNewCopyButton,
  hasNewMarkdownBlock,
  hasAnyReplyGrowth,
  isPromptEcho,
};
