import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = `  // Independent project installer updates; legacy hosted updater stays disabled.
  installerUpdate: {
    getState: () => electron.ipcRenderer.invoke('dev:installer-update:state'),
    check: () => electron.ipcRenderer.invoke('dev:installer-update:check'),
    download: () => electron.ipcRenderer.invoke('dev:installer-update:download'),
    install: () => electron.ipcRenderer.invoke('dev:installer-update:install'),
    onChanged: (callback) => {
      const listener = (_event, state) => callback(state);
      electron.ipcRenderer.on('dev:installer-update:changed', listener);
      return () => electron.ipcRenderer.removeListener('dev:installer-update:changed', listener);
    }
  },
`;
export function patchInstallerRenderer(source) {
  const importLine = 'import { renderInstallerUpdateCard } from "./dev-installer-update.mjs";\n';
  if (!source.includes(importLine)) source = importLine + source;
  if (!source.includes('    renderInstallerUpdateCard(reactExports),')) {
    const anchor = 'jsxRuntimeExports.jsx(SectionHeader, { title: t2("general.sectionTitle") }),';
    if (source.split(anchor).length !== 2) throw Error('General settings anchor changed');
    source = source.replace(anchor, anchor + '\n    renderInstallerUpdateCard(reactExports),');
  }
  return source;
}
export function patchInstallerPreload(source) {
  if (source.includes(bridge)) return source;
  const anchor = '  // ==================== Update API ====================\n  update: {';
  if (source.split(anchor).length !== 2) throw Error('Update bridge anchor changed');
  return source.replace(anchor, bridge + anchor);
}
export function patchInstallerUpdateFiles() {
  for (const [file, patch] of [['src/preload/index.js', patchInstallerPreload], ['src/renderer/assets/index-0LVJEr5c.js', patchInstallerRenderer]]) {
    const target = path.join(root, file), original = fs.readFileSync(target, 'utf8'), updated = patch(original);
    if (updated !== original) fs.writeFileSync(target, updated);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchInstallerUpdateFiles();
