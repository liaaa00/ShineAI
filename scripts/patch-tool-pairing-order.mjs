import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 1. Replace random-UUID same-millisecond tie-breaking in renderer message sorts
//    with logical role order (user < system < assistant < tool_use < tool_result)
//    so `assistant` text and `tool_use` emitted in the same millisecond never invert
//    and split a tool call from its result.
// 2. Pair orphaned cross-group `tool_result` rows back to their owning `tool_use`
//    group by `toolUseId` so completed calls never render as "未返回结果".

const IMPORT_LINE = 'import { compareConversationMessages, pairCrossGroupToolResults } from "./dev-tool-pairing.mjs";';
const MARKER_PAIR = '/* shine-tool-pairing-order */';

function replaceUnique(source, from, to, label) {
  if (source.includes(to)) return { source, changed: false };
  if (source.indexOf(from) === -1 || source.indexOf(from) !== source.lastIndexOf(from)) {
    throw new Error(`Tool pairing order anchor changed: ${label}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchToolPairingOrderRenderer(source) {
  let next = source;
  let changed = false;

  if (!next.includes(IMPORT_LINE)) {
    const anchor = 'import { backgroundVisibleGroups } from "./dev-background-collapse.mjs";';
    const res = replaceUnique(next, anchor, `${anchor}\n${IMPORT_LINE}`, 'dev-tool-pairing import');
    next = res.source;
    changed = changed || res.changed;
  }

  const sortPatches = [
    [
      `            updated.sort((a2, b2) => {
              const aIsDraft = isStreamingDraftMessage$1(a2);
              const bIsDraft = isStreamingDraftMessage$1(b2);
              if (aIsDraft !== bIsDraft) return aIsDraft ? 1 : -1;
              const ta2 = new Date(a2.timestamp).getTime();
              const tb2 = new Date(b2.timestamp).getTime();
              if (ta2 === tb2) return a2.id.localeCompare(b2.id);
              return ta2 - tb2;
            });`,
      `            updated.sort((a2, b2) => compareConversationMessages(a2, b2, isStreamingDraftMessage$1));`,
      'draft snapshot sort',
    ],
    [
      `          const aIsDraft = isStreamingDraftMessage$1(a2);
          const bIsDraft = isStreamingDraftMessage$1(b2);
          if (aIsDraft !== bIsDraft) return aIsDraft ? 1 : -1;
          const ta2 = new Date(a2.timestamp).getTime();
          const tb2 = new Date(b2.timestamp).getTime();
          if (ta2 === tb2) return a2.id.localeCompare(b2.id);
          return ta2 - tb2;`,
      `          return compareConversationMessages(a2, b2, isStreamingDraftMessage$1);`,
      'incremental message sort comparator',
    ],
    [
      `    const aIsDraft = isStreamingDraftMessage$1(a2);
    const bIsDraft = isStreamingDraftMessage$1(b2);
    if (aIsDraft !== bIsDraft) return aIsDraft ? 1 : -1;
    const ta2 = new Date(a2.timestamp).getTime();
    const tb2 = new Date(b2.timestamp).getTime();
    if (ta2 === tb2) return String(a2.id || "").localeCompare(String(b2.id || ""));
    return ta2 - tb2;`,
      `    return compareConversationMessages(a2, b2, isStreamingDraftMessage$1);`,
      'hydrated conversation sort',
    ],
    [
      `    const aIsDraft = isStreamingDraftMessage(a2);
    const bIsDraft = isStreamingDraftMessage(b2);
    if (aIsDraft !== bIsDraft) return aIsDraft ? 1 : -1;
    const ta2 = new Date(a2.timestamp).getTime();
    const tb2 = new Date(b2.timestamp).getTime();
    if (ta2 === tb2) return a2.id.localeCompare(b2.id);
    return ta2 - tb2;`,
      `    return compareConversationMessages(a2, b2, isStreamingDraftMessage);`,
      'groupMessages render sort',
    ],
  ];

  for (const [from, to, label] of sortPatches) {
    const res = replaceUnique(next, from, to, label);
    next = res.source;
    changed = changed || res.changed;
  }

  const pairFrom = 'return mergeAdjacentToolGroups(groups2).map((group2) => group2.type === "tool_group" ? { ...group2, isActive: toolGroupHasPending(group2.messages) } : group2);';
  const pairTo = `return ${MARKER_PAIR} pairCrossGroupToolResults(mergeAdjacentToolGroups(groups2)).map((group2) => group2.type === "tool_group" ? { ...group2, isActive: toolGroupHasPending(group2.messages) } : group2);`;
  const pairRes = replaceUnique(next, pairFrom, pairTo, 'cross-group tool result pairing');
  next = pairRes.source;
  changed = changed || pairRes.changed;

  return { source: next, changed };
}

export function patchToolPairingOrder() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rendererFile = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  const res = patchToolPairingOrderRenderer(fs.readFileSync(rendererFile, 'utf8'));
  if (res.changed) fs.writeFileSync(rendererFile, res.source);
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchToolPairingOrder() ? 'patched tool pairing and same-ms message order' : 'already patched');
}
