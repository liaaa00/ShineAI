import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function once(source, from, to, label) {
  if (source.includes(to)) return source;
  if (source.split(from).length !== 2) throw new Error('Local CLI UI anchor changed: ' + label);
  return source.replace(from, to);
}
// Mount the local-CLI status panel inside the provider settings page. The panel
// only renders when at least one configured provider uses a local CLI.
export function patchLocalCliStatusRenderer() {
  const rendererFile = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  let renderer = fs.readFileSync(rendererFile, 'utf8');
  const importLine = 'import { createLocalCliStatusUI } from "./dev-local-cli.mjs";\n';
  if (!renderer.includes(importLine)) renderer = importLine + renderer;
  renderer = once(
    renderer,
    'function ProvidersContent() {',
    `const LocalCliStatusSection = createLocalCliStatusUI({ reactExports, jsxRuntimeExports, language: () => instance.language });
function ProvidersContent() {
  const localCliProviders = useProviders();`,
    'providers content provider list'
  );
  renderer = once(
    renderer,
    '  return /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex-1 min-h-0 flex flex-col", children: /* @__PURE__ */ jsxRuntimeExports.jsx(ProviderManager, { embedded: true }) });\n}',
    `  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex-1 min-h-0 flex flex-col gap-4", children: [
    /* @__PURE__ */ jsxRuntimeExports.jsx(LocalCliStatusSection, { providers: localCliProviders }),
    /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex-1 min-h-0 flex flex-col", children: /* @__PURE__ */ jsxRuntimeExports.jsx(ProviderManager, { embedded: true }) })
  ] });
}`,
    'providers content layout'
  );
  fs.writeFileSync(rendererFile, renderer);
  return true;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchLocalCliStatusRenderer();
