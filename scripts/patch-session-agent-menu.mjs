import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function replace(source, before, after) {
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw Error(`Session agent menu anchor changed: ${before}`);
  return source.replace(before, after);
}

export function patchSessionAgentMenu(source) {
  const importAnchor = 'import { createPetDragRef }';
  source = replace(source, importAnchor, 'import { createSessionAgentMenu } from "./dev-session-agent-menu.mjs";\n' + importAnchor);
  const header = 'const TerminalHeader = ({ sessionId, onClose, children: children2 }) => {';
  const legacyChildHandler = '  openChild: openChildSession, statusLabel: statusLabel$3, useTranslation, Users, ChevronDown, ChevronRight';
  const childHandler = '  openChild: (id, name) => isStandaloneSessionChatWindow() ? openOrFocusSessionChatWindow(id, name) : navigateToSessionForChat(id),\n  statusLabel: statusLabel$3, useTranslation, Users, ChevronDown, ChevronRight';
  if (source.includes(legacyChildHandler)) source = replace(source, legacyChildHandler, childHandler);
  source = replace(source, header, `const SessionAgentMenu = createSessionAgentMenu({
  React: reactExports, jsx: jsxRuntimeExports.jsx, jsxs: jsxRuntimeExports.jsxs,
  createPortal: reactDomExports.createPortal, store: useSessionStore, filterAgents: filterVisibleSubAgents,
${childHandler}
});\n${header}`);
  const before = '          })(),\n          /* @__PURE__ */ jsxRuntimeExports.jsxs(\n            "div",\n            {\n              className: "inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-tiny font-semibold flex-shrink-0 w-max';
  const after = before.replace('          })(),\n', '          })(),\n          jsxRuntimeExports.jsx(SessionAgentMenu, { sessionId }, sessionId),\n');
  source = replace(source, before, after);
  source = replace(source, 'hideTopBars = false, jumpRequest, aboveInput }) => {', 'hideTopBars = false, agentsInHeader = false, jumpRequest, aboveInput }) => {');
  source = replace(source, '!hideTopBars && /* @__PURE__ */ jsxRuntimeExports.jsx(ConversationAgentStatusBar, { sessionId })', '!hideTopBars && !agentsInHeader && /* @__PURE__ */ jsxRuntimeExports.jsx(ConversationAgentStatusBar, { sessionId })');
  return replace(source, 'jsxRuntimeExports.jsx(ConversationView, { sessionId, isFocusMode: isProjectSessionFocused2 })', 'jsxRuntimeExports.jsx(ConversationView, { sessionId, isFocusMode: isProjectSessionFocused2, agentsInHeader: true })');
}

const cssLink = '<link rel="stylesheet" href="./assets/dev-session-agent-menu.css">';
export function patchSessionAgentMenuFiles() {
  const dir = new URL('../src/renderer/', import.meta.url);
  const bundle = new URL('assets/index-0LVJEr5c.js', dir);
  const html = new URL('index.html', dir);
  const source = fs.readFileSync(bundle, 'utf8');
  const markup = fs.readFileSync(html, 'utf8');
  const nextSource = patchSessionAgentMenu(source);
  const nextMarkup = replace(markup, '</head>', `${cssLink}\n  </head>`);
  if (source !== nextSource) fs.writeFileSync(bundle, nextSource);
  if (markup !== nextMarkup) fs.writeFileSync(html, nextMarkup);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchSessionAgentMenuFiles();
