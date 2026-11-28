import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

function replaceOnce(source, before, after, label) {
  if (source.includes(after)) return source;
  const count = source.split(before).length - 1;
  if (count !== 1) throw Error(`Conversation spacing ${label} anchor matched ${count} times`);
  return source.replace(before, after);
}

// Keep all original copy/translate/task/derive handlers. A reply has one footer:
// actions on the left, timestamp/cache information on the right, in the same row.
// Also suppress that final reply footer (and its timestamp/cache row) while the turn
// is still live or when tool activity follows the last assistant text message.
export function patchConversationSpacingRenderer(source) {
  if (!source.includes('"data-shine-reply-footer": true')) {
    const timestampAnchor = 'timestamp && (shouldRenderTimestamp || canEditUserMessage && !isEditing || isUser && !isEditing && !!(content2 || plainTextContent))';
    const actionAnchor = '!isUser && !isStreamingDraft && isTurnFinalAssistant && plainTextContent && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: `mb-2 flex items-center gap-0.5 transition-opacity';
    for (const [anchor, label] of [[timestampAnchor, 'timestamp'], [actionAnchor, 'reply actions']]) {
      const count = source.split(anchor).length - 1;
      if (count !== 1) throw Error(`Conversation spacing ${label} anchor matched ${count} times`);
    }
    const start = source.indexOf(timestampAnchor);
    const timeContentStart = source.indexOf('                  shouldRenderTimestamp && !isUser && message2.usage?.cacheReadTokens ?', start);
    const timeContentEnd = source.indexOf('\n                ] })', timeContentStart);
    if (timeContentStart < start || timeContentEnd < timeContentStart) throw Error('Conversation spacing timestamp contents missing');
    const timeContent = source.slice(timeContentStart, timeContentEnd);
    source = source.replace(timestampAnchor, '(!isTurnFinalAssistant || isUser || isStreamingDraft || !plainTextContent) && ' + timestampAnchor);
    source = source.replace(actionAnchor, actionAnchor.replace('{ className: `mb-2', '{ "data-shine-reply-footer": true, className: `mt-1 w-full'));
    const actionStart = source.indexOf('"data-shine-reply-footer": true');
    const actionEnd = source.indexOf('\n          ] })', actionStart);
    if (actionEnd < actionStart) throw Error('Conversation spacing reply footer end missing');
    const timeRow = ',\n            timestamp && shouldRenderTimestamp && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-shine-reply-time": true, className: "ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5", children: [\n' + timeContent + '\n            ] })';
    source = source.slice(0, actionEnd) + timeRow + source.slice(actionEnd);
  }
  source = replaceOnce(
    source,
`function buildTurnDurationMetaMap(messages2) {
  const turnMetaMap = /* @__PURE__ */ new Map();
  let currentTurnStartTimestamp = null;
  let lastAssistantTextMessageId = null;
  for (const message2 of messages2) {
    if (message2.role === "user") {
      if (currentTurnStartTimestamp && lastAssistantTextMessageId) {
        turnMetaMap.set(lastAssistantTextMessageId, {
          turnStartTimestamp: currentTurnStartTimestamp,
          isLastAssistantTextInTurn: true
        });
      }
      currentTurnStartTimestamp = message2.timestamp || null;
      lastAssistantTextMessageId = null;
      continue;
    }
    if (!currentTurnStartTimestamp) {
      currentTurnStartTimestamp = message2.timestamp || null;
    }
    if (!currentTurnStartTimestamp) continue;
    if (isAssistantTextMessageForTurn(message2)) {
      lastAssistantTextMessageId = message2.id;
    }
  }
  if (currentTurnStartTimestamp && lastAssistantTextMessageId) {
    turnMetaMap.set(lastAssistantTextMessageId, {
      turnStartTimestamp: currentTurnStartTimestamp,
      isLastAssistantTextInTurn: true
    });
  }
  return turnMetaMap;
}`,
`function buildTurnDurationMetaMap(messages2) {
  const turnMetaMap = /* @__PURE__ */ new Map();
  let currentTurnStartTimestamp = null;
  let lastAssistantTextMessageId = null;
  let hasActivityAfterLastAssistantText = false;
  for (const message2 of messages2) {
    if (message2.role === "user") {
      if (currentTurnStartTimestamp && lastAssistantTextMessageId) {
        turnMetaMap.set(lastAssistantTextMessageId, {
          turnStartTimestamp: currentTurnStartTimestamp,
          isLastAssistantTextInTurn: true,
          hasFollowingActivity: hasActivityAfterLastAssistantText
        });
      }
      currentTurnStartTimestamp = message2.timestamp || null;
      lastAssistantTextMessageId = null;
      hasActivityAfterLastAssistantText = false;
      continue;
    }
    if (!currentTurnStartTimestamp) {
      currentTurnStartTimestamp = message2.timestamp || null;
    }
    if (!currentTurnStartTimestamp) continue;
    if (isAssistantTextMessageForTurn(message2)) {
      lastAssistantTextMessageId = message2.id;
      hasActivityAfterLastAssistantText = false;
    } else if (lastAssistantTextMessageId && (message2.role === "tool_use" || message2.role === "tool_result" || message2.isThinking)) {
      hasActivityAfterLastAssistantText = true;
    }
  }
  if (currentTurnStartTimestamp && lastAssistantTextMessageId) {
    turnMetaMap.set(lastAssistantTextMessageId, {
      turnStartTimestamp: currentTurnStartTimestamp,
      isLastAssistantTextInTurn: true,
      hasFollowingActivity: hasActivityAfterLastAssistantText
    });
  }
  return turnMetaMap;
}`,
    'turn duration meta following activity'
  );
  source = replaceOnce(
    source,
`function shouldShowMessageTimestamp(role, turnDurationMeta, showTimestamp) {
  if (typeof showTimestamp === "boolean") return showTimestamp;
  if (role === "user") return true;
  if (role === "assistant") return !!turnDurationMeta?.isLastAssistantTextInTurn;
  return true;
}
function isTurnFinalAssistantMessage(role, turnDurationMeta) {
  return role === "assistant" && !!turnDurationMeta?.isLastAssistantTextInTurn;
}`,
`function shouldShowMessageTimestamp(role, turnDurationMeta, showTimestamp) {
  if (typeof showTimestamp === "boolean") return showTimestamp;
  if (role === "user") return true;
  if (role === "assistant") return !!turnDurationMeta?.isLastAssistantTextInTurn && !turnDurationMeta?.hasFollowingActivity && !turnDurationMeta?.isTurnInProgress;
  return true;
}
function isTurnFinalAssistantMessage(role, turnDurationMeta) {
  return role === "assistant" && !!turnDurationMeta?.isLastAssistantTextInTurn && !turnDurationMeta?.hasFollowingActivity && !turnDurationMeta?.isTurnInProgress;
}`,
    'final assistant message helper'
  );
  source = replaceOnce(
    source,
`                      if (msg.role === "assistant") {
                        const isTurnFinalAssistant = !!turnDurationMetaByMessageId.get(msg.id)?.isLastAssistantTextInTurn;`,
`                      if (msg.role === "assistant") {
                        const isTurnFinalAssistant = !!turnDurationMetaByMessageId.get(msg.id)?.isLastAssistantTextInTurn && !turnDurationMetaByMessageId.get(msg.id)?.hasFollowingActivity && !(collapseHeader?.mode === "live" || (isStreaming && idx === arr.length - 1));
                        const rawTurnMeta = turnDurationMetaByMessageId.get(msg.id);
                        const bubbleTurnDurationMeta = rawTurnMeta ? ((collapseHeader?.mode === "live" || (isStreaming && idx === arr.length - 1)) ? { ...rawTurnMeta, isTurnInProgress: true } : rawTurnMeta) : void 0;`,
    'live turn final assistant'
  );
  source = replaceOnce(
    source,
`                                    turnDurationMeta: turnDurationMetaByMessageId.get(msg.id),
                                    hideTurnDurationChip: hideDurationChip,
                                    onInsertToInput: setExternalInsert,`,
`                                    turnDurationMeta: bubbleTurnDurationMeta,
                                    hideTurnDurationChip: hideDurationChip,
                                    onInsertToInput: setExternalInsert,`,
    'bubble turn meta prop'
  );
  source = replaceOnce(
    source,
    `/* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "py-2 text-center text-xs text-text-muted/70", children: t2("emptyState.startOfConversation") })`,
    `/* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-shine-conversation-origin": "true", className: "py-3 text-center text-xs text-text-muted/70 flex items-center justify-center gap-3", children: [/* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "h-px w-8 bg-border/40", "aria-hidden": true }), /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-origin-badge", children: t2("emptyState.startOfConversation") }), /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "h-px w-8 bg-border/40", "aria-hidden": true })] })`,
    'conversation origin badge'
  );
  source = replaceOnce(
    source,
    'function MessageNavRail({\n  items,\n  scrollContainerRef,',
    'function MessageNavRail() { return null; }\nfunction _DisabledMessageNavRail({\n  items,\n  scrollContainerRef,',
    'disable message nav rail'
  );
  return source;
}
export function patchConversationSpacingFiles(){
 const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 const file=path.join(root,'src/renderer/assets/index-0LVJEr5c.js');
 const before=fs.readFileSync(file,'utf8'),after=patchConversationSpacingRenderer(before);
 if(after!==before)fs.writeFileSync(file,after);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))patchConversationSpacingFiles();
