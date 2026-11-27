import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceOnce(source, from, to, label) {
  if (source.includes(to)) return source; // already patched
  if (source.split(from).length !== 2) throw new Error('Chat sync UI anchor missing: ' + label);
  return source.replace(from, to);
}

// Makes the pet chat store the single shared view across every window.
//
// Each window holds its own `messages` array and only fills it on mount, so a
// message sent in one surface never reached the others. Two additions fix that:
//   syncFromMain()          — re-read the thread on demand
//   subscribe/write relays  — tell the other windows when this one wrote
export function patchChatSyncUI() {
  const file = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  let ui = fs.readFileSync(file, 'utf8');

  // 1. The shared re-read method.
  ui = replaceOnce(
    ui,
    `  refreshFeatureFlag: async () => {
    let enabled = readLocalFeatureFlag() ?? true;`,
    `  // Re-reads the thread after another window wrote to it. Separate from
  // loadMessages so a sync keeps the history the user already paged in.
  syncFromMain: async () => {
    if (!get2().enabled) return;
    const api2 = getAssistantApi();
    if (!api2?.listMessages) return;
    try {
      const limit = Math.max(INITIAL_CHAT_MESSAGE_LIMIT, get2().historyLimit || INITIAL_CHAT_MESSAGE_LIMIT);
      const response = unwrapResponse$1(await api2.listMessages(get2().thread?.id, limit));
      const messages2 = Array.isArray(response) ? response : response?.messages;
      const next = normalizeMessages(messages2);
      set2({
        messages: next.length ? next : get2().messages.length ? get2().messages : [createWelcomeMessage()],
        error: null
      });
    } catch (error2) {
      set2({ error: getErrorMessage$2(error2) });
    }
  },
  refreshFeatureFlag: async () => {
    let enabled = readLocalFeatureFlag() ?? true;`,
    'store syncFromMain'
  );

  // 2. After a successful send, tell the other windows. Doing it here covers every
  //    caller (main window, float window, task overview) with one hook.
  ui = replaceOnce(
    ui,
    `      if (generation !== sendGeneration) return;
      const resultMessages = collectResultMessages(result2, threadId);`,
    `      if (generation !== sendGeneration) return;
      // Other windows must re-read; this one already has the messages below.
      try { void window.chatSync?.broadcastChanged?.({ threadId, reason: 'sent' }); } catch {}
      const resultMessages = collectResultMessages(result2, threadId);`,
    'send broadcast'
  );

  // 3. The user's own turn should appear in the other windows immediately, before the
  //    reply arrives, so the surfaces never show a different number of messages.
  ui = replaceOnce(
    ui,
    `    set2((state2) => ({
      messages: mergeMessages(state2.messages, [userMessage]),
      isSending: true,
      progressSteps: [],
      pendingAsk: null,
      error: null
    }));`,
    `    set2((state2) => ({
      messages: mergeMessages(state2.messages, [userMessage]),
      isSending: true,
      progressSteps: [],
      pendingAsk: null,
      error: null
    }));
    try { void window.chatSync?.broadcastChanged?.({ threadId, reason: 'user-turn' }); } catch {}`,
    'user turn broadcast'
  );

  // 4. Clearing the thread is also a shared mutation.
  ui = replaceOnce(
    ui,
    `  clearThread: async () => {`,
    `  clearThread: async () => {
    try { void window.chatSync?.broadcastChanged?.({ reason: 'cleared' }); } catch {}`,
    'clear broadcast'
  );

  fs.writeFileSync(file, ui);
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchChatSyncUI();
