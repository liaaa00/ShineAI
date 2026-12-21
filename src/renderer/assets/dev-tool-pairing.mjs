// Stable conversation message ordering and cross-group tool result pairing.
// Fixes two sources of false "调用工具 未返回结果" rows:
// 1. Same-millisecond tie-breaking by random UUID could sort `tool_use` BEFORE
//    the `assistant` text emitted in the same millisecond, splitting `tool_use`
//    and `tool_result` across an intervening message group.
// 2. Real intervening system/assistant notices arriving while a tool call is in
//    flight can separate `tool_use` and `tool_result` into different groups.

export function messageRoleOrder(message) {
  if (!message || typeof message !== 'object') return 2;
  if (message.role === 'user') return 0;
  if (message.role === 'system') return 1;
  if (message.role === 'tool_use') return 3;
  if (message.role === 'tool_result') return message.isDelta ? 4 : 5;
  return 2;
}

export function compareConversationMessages(a, b, isDraftFn) {
  if (typeof isDraftFn === 'function') {
    const aIsDraft = Boolean(isDraftFn(a));
    const bIsDraft = Boolean(isDraftFn(b));
    if (aIsDraft !== bIsDraft) return aIsDraft ? 1 : -1;
  }
  const ta = new Date(a?.timestamp).getTime();
  const tb = new Date(b?.timestamp).getTime();
  const aValid = Number.isFinite(ta);
  const bValid = Number.isFinite(tb);
  if (aValid && bValid && ta !== tb) return ta - tb;
  if (aValid !== bValid) return aValid ? -1 : 1;

  const roleDiff = messageRoleOrder(a) - messageRoleOrder(b);
  if (roleDiff !== 0) return roleDiff;

  // Preserve original DB / arrival order when timestamp and role are equal.
  return 0;
}

/**
 * Re-attach orphaned `tool_result` messages from later tool groups back onto the
 * earlier `tool_group` that owns the matching `tool_use` (by `toolUseId`), without
 * merging unrelated tool groups across intervening prose.
 */
export function pairCrossGroupToolResults(groups) {
  if (!Array.isArray(groups) || groups.length < 2) return groups;

  const pendingOwnerByUseId = new Map();
  const resolvedUseIds = new Set();

  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    if (g?.type !== 'tool_group' || !Array.isArray(g.messages)) continue;
    const localUseIds = new Set();
    const localFinalResultIds = new Set();
    for (const m of g.messages) {
      if (!m?.toolUseId) continue;
      if (m.role === 'tool_use') localUseIds.add(m.toolUseId);
      else if (m.role === 'tool_result' && !m.isDelta) localFinalResultIds.add(m.toolUseId);
    }
    for (const id of localUseIds) {
      if (localFinalResultIds.has(id)) resolvedUseIds.add(id);
      else if (!pendingOwnerByUseId.has(id)) pendingOwnerByUseId.set(id, gi);
    }
  }

  if (pendingOwnerByUseId.size === 0) return groups;

  const relocatedByGroup = new Map();
  const dropIndicesByGroup = new Map();

  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    if (g?.type !== 'tool_group' || !Array.isArray(g.messages)) continue;
    const localUseIds = new Set(
      g.messages.filter(m => m?.role === 'tool_use' && m.toolUseId).map(m => m.toolUseId)
    );
    for (let mi = 0; mi < g.messages.length; mi++) {
      const m = g.messages[mi];
      if (m?.role !== 'tool_result' || !m.toolUseId) continue;
      if (localUseIds.has(m.toolUseId)) continue;
      const ownerIdx = pendingOwnerByUseId.get(m.toolUseId);
      if (ownerIdx === undefined || ownerIdx === gi || resolvedUseIds.has(m.toolUseId)) continue;
      if (!relocatedByGroup.has(ownerIdx)) relocatedByGroup.set(ownerIdx, []);
      relocatedByGroup.get(ownerIdx).push(m);
      if (!dropIndicesByGroup.has(gi)) dropIndicesByGroup.set(gi, new Set());
      dropIndicesByGroup.get(gi).add(mi);
    }
  }

  if (relocatedByGroup.size === 0) return groups;

  const next = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    if (g?.type !== 'tool_group' || !Array.isArray(g.messages)) {
      next.push(g);
      continue;
    }
    const drops = dropIndicesByGroup.get(gi);
    const additions = relocatedByGroup.get(gi);
    if (!drops && !additions) {
      next.push(g);
      continue;
    }
    const kept = drops ? g.messages.filter((_, idx) => !drops.has(idx)) : [...g.messages];
    if (additions) kept.push(...additions);
    if (kept.length > 0) {
      next.push({ ...g, messages: kept });
    }
  }
  return next;
}
