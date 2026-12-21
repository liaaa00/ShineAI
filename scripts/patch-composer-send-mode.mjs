import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Wire the composer send/newline shortcut switcher (`Enter` vs `Ctrl+Enter`) into
// SessionMessageInput and remove the `!isNoviceMode` gate on the matching General Settings row.

const IMPORT_LINE = 'import { createSendModeControl, getSendShortcutCopy } from "./dev-composer-send-mode.mjs";\n';
const MARKER_CONTROL = '/* shine-composer-send-mode-control */';
const MARKER_BUTTON = '/* shine-composer-send-mode-btn */';
const MARKER_GENERAL = '/* shine-general-use-ctrl-enter */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const f = from.replaceAll('\n', nl);
  const t = to.replaceAll('\n', nl);
  if (source.indexOf(f) === -1 || source.indexOf(f) !== source.lastIndexOf(f)) {
    throw new Error(`Composer send-mode anchor changed: ${label}`);
  }
  return { source: source.replace(f, () => t), changed: true };
}

export function patchComposerSendModeSource(source) {
  let next = source;
  let changed = false;

  if (!next.includes(IMPORT_LINE.trim())) {
    const nl = next.includes('\r\n') ? '\r\n' : '\n';
    next = IMPORT_LINE.replace('\n', nl) + next;
    changed = true;
  }

  const patches = [
    [
      'const RichComposerEditor = createRichComposerEditor(reactExports);',
      `const RichComposerEditor = createRichComposerEditor(reactExports);\nconst ComposerSendModeButton = ${MARKER_CONTROL}createSendModeControl(reactExports);`,
      MARKER_CONTROL,
      'ComposerSendModeButton definition',
    ],
    [
      `              draft?.sendAddon,\n              stopAction,\n              /* @__PURE__ */ jsxRuntimeExports.jsx(\n                "button",\n                {\n                  type: "button",\n                  "data-composer-send": true,\n                  "aria-label": goalComposeMode ? t2("input.startGoal") : t2("common:actions.send"),\n                  onClick: () => {\n                    void handleSend();\n                  },\n                  disabled: isDisabled || (goalComposeMode ? !text2.trim() : !text2.trim() && !hasAttachments),\n                  title: goalComposeMode ? t2("input.startGoal") : t2("common:actions.send"),`,
      `              draft?.sendAddon,\n              stopAction,\n              ${MARKER_BUTTON}/* @__PURE__ */ jsxRuntimeExports.jsx(\n                ComposerSendModeButton,\n                {\n                  useCtrlEnter,\n                  onChange: (nextVal) => { void updateSetting("useCtrlEnter", nextVal); },\n                  language: instance.language,\n                  disabled: isDisabled\n                }\n              ),\n              /* @__PURE__ */ jsxRuntimeExports.jsx(\n                "button",\n                {\n                  type: "button",\n                  "data-composer-send": true,\n                  "aria-label": goalComposeMode ? t2("input.startGoal") : t2("common:actions.send"),\n                  onClick: () => {\n                    void handleSend();\n                  },\n                  disabled: isDisabled || (goalComposeMode ? !text2.trim() : !text2.trim() && !hasAttachments),\n                  title: getSendShortcutCopy(useCtrlEnter, instance.language).sendTitle(goalComposeMode ? t2("input.startGoal") : t2("common:actions.send")),`,
      MARKER_BUTTON,
      'SessionMessageInput send-mode button and dynamic tooltip',
    ],
    [
      `      !isNoviceMode && /* @__PURE__ */ jsxRuntimeExports.jsx(\n        SettingRow,\n        {\n          title: t2("general.settings.useCtrlEnter.title"),`,
      `      ${MARKER_GENERAL}/* @__PURE__ */ jsxRuntimeExports.jsx(\n        SettingRow,\n        {\n          title: t2("general.settings.useCtrlEnter.title"),`,
      MARKER_GENERAL,
      'General Settings useCtrlEnter visibility',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchComposerSendMode() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rendererPath = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  const res = patchComposerSendModeSource(fs.readFileSync(rendererPath, 'utf8'));
  if (res.changed) fs.writeFileSync(rendererPath, res.source);
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchComposerSendMode() ? 'patched composer send-mode switcher' : 'already patched');
}
