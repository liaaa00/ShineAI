import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function once(source, from, to, label) {
  if (source.includes(to) && !source.includes(from)) return source; // already patched
  if (source.split(from).length !== 2) throw new Error('Resident UI anchor missing: ' + label);
  return source.replace(from, to);
}
// 《整块 to 是否已存在》这种判据在锚点会与其他补丁共用时不可靠：
// upstream108 与 resident 都往同一个 `Set([` / `{` 里加条目，
// 后者的插入会改写前者写下的整块字符串。只能按「本补丁特有的那一项」判断。
function onceByMarker(source, marker, from, to, label) {
  if (source.includes(marker)) return source;
  if (source.split(from).length !== 2) throw new Error('Resident UI anchor missing: ' + label);
  return source.replace(from, to);
}

// Mounts the resident-expert panel as a settings sub-tab next to the other local
// work tools. The panel renders nothing until the resident API exists, so this
// stays inert on a build without the backend.
export function patchResidentUI() {
  const rendererFile = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  let ui = fs.readFileSync(rendererFile, 'utf8');

  const importLine = 'import { createResidentUI } from "./dev-resident.mjs";\n';
  if (!ui.includes(importLine)) ui = importLine + ui;

  ui = onceByMarker(
    ui,
    '"resident",',
    'const COMMON_VISIBLE_SUBTABS = /* @__PURE__ */ new Set([',
    'const COMMON_VISIBLE_SUBTABS = /* @__PURE__ */ new Set([\n  "resident",',
    'visible subtabs'
  );
  ui = onceByMarker(
    ui,
    '"resident":"resident"',
    'const TAB_TO_NAV = {',
    'const TAB_TO_NAV = {\n  "resident":"resident",',
    'tab to nav'
  );
  ui = onceByMarker(
    ui,
    'id:"resident",label',
    'subTabs:[{id:"daily-board",label:instance.language.startsWith("zh")?"工作日报":"Daily report"},{id:"web-llm",label:instance.language.startsWith("zh")?"网页大模型":"Web models"}]},',
    'subTabs:[{id:"daily-board",label:instance.language.startsWith("zh")?"工作日报":"Daily report"},{id:"web-llm",label:instance.language.startsWith("zh")?"网页大模型":"Web models"},{id:"resident",label:instance.language.startsWith("zh")?"常驻专家":"Resident experts"}]},',
    'nav entry'
  );
  ui = onceByMarker(
    ui,
    'residentUI.ResidentPanel',
    '          activeNav === "web-llm" && jsxRuntimeExports.jsx(local108Upstream.WebLlmSettingsSection, {}),',
    `          activeNav === "resident" && jsxRuntimeExports.jsx(residentUI.ResidentPanel, {}),
          activeNav === "web-llm" && jsxRuntimeExports.jsx(local108Upstream.WebLlmSettingsSection, {}),`,
    'panel mount'
  );
  // 判据只能看「residentUI 声明在不在」。原先用 `includes(to) && !includes(from)`，
  // 但 upstream108 补丁会在 local108Upstream / local108Controls 两条声明之间插入内容，
  // 一旦两者不再相邻，from 仍在、to 不存在，就会重复插入并造成重复声明。
  if (!ui.includes('const residentUI = createResidentUI')) ui = once(
    ui,
    'const local108Controls = createLocal108Controls(',
    'const residentUI = createResidentUI({ React: reactExports, ReactDOM: reactDomExports, jsxRuntimeExports, useProviders, language: () => instance.language });\nconst local108Controls = createLocal108Controls(',
    'create resident ui'
  );
  fs.writeFileSync(rendererFile, ui);
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchResidentUI();
