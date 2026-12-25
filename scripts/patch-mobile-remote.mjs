import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const preloadBridge = `  // Self-hosted E2EE mobile remote control (opt-in, zero upstream cloud).
  mobileRemote: {
    getState: () => electron.ipcRenderer.invoke('dev:mobile-remote:state'),
    saveConfig: (patch) => electron.ipcRenderer.invoke('dev:mobile-remote:save-config', patch),
    testRelay: (relayUrl) => electron.ipcRenderer.invoke('dev:mobile-remote:test-relay', { relayUrl }),
    startPairing: () => electron.ipcRenderer.invoke('dev:mobile-remote:start-pairing'),
    cancelPairing: () => electron.ipcRenderer.invoke('dev:mobile-remote:cancel-pairing'),
    revokeDevice: (deviceId) => electron.ipcRenderer.invoke('dev:mobile-remote:revoke-device', { deviceId }),
    revokeAllDevices: () => electron.ipcRenderer.invoke('dev:mobile-remote:revoke-all'),
    onChanged: (callback) => {
      const listener = (_event, state) => callback(state);
      electron.ipcRenderer.on('dev:mobile-remote:changed', listener);
      return () => electron.ipcRenderer.removeListener('dev:mobile-remote:changed', listener);
    }
  },
`;

function replaceOnce(source, from, to, marker, label) {
  if (source.includes(marker)) return source;
  if (source.split(from).length !== 2) {
    throw new Error(`Mobile remote anchor changed: ${label}`);
  }
  return source.replace(from, () => to);
}

export function patchMobileRemotePreload(source) {
  const anchor = "  // Independent project installer updates; legacy hosted updater stays disabled.\n  installerUpdate: {";
  return replaceOnce(
    source,
    anchor,
    preloadBridge + anchor,
    "electron.ipcRenderer.invoke('dev:mobile-remote:state')",
    'preload mobileRemote bridge'
  );
}

export function patchMobileRemoteRenderer(source) {
  let next = source;
  const importAnchor = 'import { renderInstallerUpdateCard, renderInstallerUpdateTitlebarPill } from "./dev-installer-update.mjs";';
  const importLine = 'import { renderMobileRemoteCard } from "./dev-remote-control.mjs";';
  next = replaceOnce(
    next,
    importAnchor,
    `${importAnchor}\n${importLine}`,
    importLine,
    'renderer mobile remote import'
  );

  const catFrom = `  {
    id: "cat-remote",
    label: t2("nav.categories.remote"),
    icon: /* @__PURE__ */ jsxRuntimeExports.jsx(Send, { className: "w-4 h-4" }),
    proOnly: true,
    subTabs: [
      { id: "bot", label: t2("nav.tabs.bot") }
    ]
  },`;
  const catTo = `  {
    id: "cat-remote",
    label: t2("nav.categories.remote"),
    icon: /* @__PURE__ */ jsxRuntimeExports.jsx(Send, { className: "w-4 h-4" }),
    subTabs: [
      { id: "bot", label: "手机远程控制" }
    ]
  },`;
  next = replaceOnce(next, catFrom, catTo, '{ id: "bot", label: "手机远程控制" }', 'settings cat-remote nav');

  const botTabFrom = `          activeNav === "bot" && /* @__PURE__ */ jsxRuntimeExports.jsx(
            BotContent,
            {
              platform: botPlatform,
              onChangePlatform: setBotPlatform,
              onNavigate: (nav2) => setActiveNav(nav2)
            }
          ),`;
  const botTabTo = '          activeNav === "bot" && /* shine-mobile-remote-tab */ renderMobileRemoteCard(reactExports),';
  next = replaceOnce(next, botTabFrom, botTabTo, '/* shine-mobile-remote-tab */', 'settings remote control tab content');

  return next;
}

export function patchMobileRemoteFiles() {
  let changed = false;
  for (const [rel, fn] of [
    ['src/preload/index.js', patchMobileRemotePreload],
    ['src/renderer/assets/index-0LVJEr5c.js', patchMobileRemoteRenderer],
  ]) {
    const full = path.join(root, rel);
    const original = fs.readFileSync(full, 'utf8');
    const updated = fn(original);
    if (updated !== original) {
      fs.writeFileSync(full, updated, 'utf8');
      changed = true;
    }
  }
  return changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const changed = patchMobileRemoteFiles();
  console.log(changed ? 'Patched mobile remote bridge & Settings Remote Control tab' : 'Mobile remote patch already applied');
}
