import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceOnce(source, from, to, label) {
  if (!source.includes(from)) throw new Error('Resident anchor missing: ' + label);
  if (source.split(from).length !== 2) throw new Error('Resident anchor ambiguous: ' + label);
  return source.replace(from, to);
}

// The runtime bootstrap for the resident subsystem. It is inserted right after the
// project-run registration and replaces that single call, so the resident context
// can carry the two lookups the runner and watcher need.
const BOOTSTRAP = `const residentCtx={...a02,
  providerById:id=>{try{return id?a02["database"]?.["getProvider"]?.(id):null;}catch{return null;}},
  defaultProvider:()=>{try{const list=a02["database"]?.["getAllProviders"]?.()||[];const usable=list.filter(p=>p&&p.enabled!==false);return usable[0]||list[0]||null;}catch{return null;}}};
const residentRuntime=require("./extensions/resident.cjs").register(residentCtx);
if(residentRuntime&&residentRuntime.tick){const residentScheduler=setInterval(()=>{void residentRuntime.tick();},60000);residentScheduler.unref?.();}
if(residentRuntime&&residentRuntime.watcher){const residentWatcher=setInterval(()=>{void residentRuntime.watcher.tick({report:residentRuntime.reportProactive,judgeCandidate:residentRuntime.judgeCandidate});},120000);residentWatcher.unref?.();}
`;

const REGISTRATION_ANCHOR = 'require("./extensions/project-run.cjs").register(a02);';
// An earlier revision added a plain `.register(a02)` call. That call must be
// removed, otherwise IPC handlers are registered twice and Electron throws.
const LEGACY_RESIDENT_CALL = 'require("./extensions/resident.cjs").register(a02);';

export function patchResidentFiles() {
  const mainFile = path.join(root, 'src/main/index.js');
  let main = fs.readFileSync(mainFile, 'utf8');

  // Regenerate whenever the bootstrap is missing or stale. The probe string is a
  // marker only the current revision contains, so an older block is replaced
  // instead of being left in place forever.
  // Drop the legacy single-argument registration before anything else.
  if (main.includes(LEGACY_RESIDENT_CALL)) {
    main = main.replace(LEGACY_RESIDENT_CALL, '');
    fs.writeFileSync(mainFile, main);
  }

  // An earlier revision of this patch removed the project-run registration by
  // mistake (it sat next to the resident call). Restore it so its channels exist.
  if (!main.includes('require("./extensions/project-run.cjs").register(a02);')
      && !main.includes('const residentCtx={...a02')) {
    const localCliAnchor = 'require("./extensions/local-cli-status.cjs").register(a02);';
    if (!main.includes(localCliAnchor)) throw new Error('Resident local-cli anchor missing');
    main = main.replace(localCliAnchor, localCliAnchor + 'require("./extensions/project-run.cjs").register(a02);');
    fs.writeFileSync(mainFile, main);
  }

  const isCurrent = main.includes('residentWatcher');
  if (!isCurrent) {
    // Strip a previous bootstrap so the anchor is unique again.
    const startMarker = 'const residentCtx={...a02';
    const endMarker = 'residentWatcher.unref?.();}';
    const start = main.indexOf(startMarker);
    if (start >= 0) {
      const end = main.indexOf(endMarker, start);
      if (end < 0) throw new Error('Resident bootstrap end marker missing');
      main = main.slice(0, start) + main.slice(end + endMarker.length);
      // Restore the anchor the bootstrap replaced, so the new bootstrap has a home.
      if (!main.includes(REGISTRATION_ANCHOR)) {
        if (!main.includes('require("./extensions/project-run.cjs").register(a02);')) {
          throw new Error('Resident project-run anchor missing during cleanup');
        }
        main = main.replace('require("./extensions/project-run.cjs").register(a02);', REGISTRATION_ANCHOR);
      }
    }
    if (!main.includes(REGISTRATION_ANCHOR)) throw new Error('Resident registration anchor missing');
    main = replaceOnce(main, REGISTRATION_ANCHOR, BOOTSTRAP, 'resident bootstrap');
    fs.writeFileSync(mainFile, main);
  }

  const preloadFile = path.join(root, 'src/preload/index.js');
  let preload = fs.readFileSync(preloadFile, 'utf8');

  // Regenerate the bridge when it is missing or stale; a stale block would keep the
  // app on an old channel list.
  const hasBlock = preload.includes('"residentApi"');
  // The probe includes the newest channel so an older block is always replaced.
  const blockIsCurrent = hasBlock && preload.includes('resident:group-send') && preload.includes('resident:snooze');
  if (hasBlock && !blockIsCurrent) {
    const start = preload.indexOf('electron.contextBridge.exposeInMainWorld("residentApi", {');
    const end = preload.indexOf('\n});', start) + '\n});'.length;
    if (start >= 0 && end > start) preload = preload.slice(0, start) + preload.slice(end);
  }
  if (!preload.includes('"residentApi"')) {
    const invoke = (name, args = '') => `electron.ipcRenderer.invoke("resident:${name}"${args ? ', ' + args : ''})`;
    const api = `
// 常驻专家：只暴露主进程真正注册过的通道。
electron.contextBridge.exposeInMainWorld("residentApi", {
  available: true,
  list: () => ${invoke('list')},
  set: input => ${invoke('set', 'input')},
  unset: id => ${invoke('unset', 'id')},
  update: (id, patch) => ${invoke('update', 'id, patch')},
  timeline: (agentInstanceId, query) => ${invoke('timeline', 'agentInstanceId, query')},
  markRead: ids => ${invoke('mark-read', 'ids')},
  send: (agentInstanceId, text) => ${invoke('send', 'agentInstanceId, text')},
  record: input => ${invoke('record', 'input')},
  getSettings: agentInstanceId => ${invoke('get-settings', 'agentInstanceId')},
  updateSettings: (agentInstanceId, patch) => ${invoke('update-settings', 'agentInstanceId, patch')},
  snooze: (agentInstanceId, until) => ${invoke('snooze', 'agentInstanceId, until')},
  proactive: input => ${invoke('proactive', 'input')},
  deliver: eventId => ${invoke('deliver', 'eventId')},
  listGroups: () => ${invoke('group-list')},
  saveGroup: input => ${invoke('group-save', 'input')},
  deleteGroup: groupId => ${invoke('group-delete', 'groupId')},
  groupMessages: groupId => ${invoke('group-messages', 'groupId')},
  sendGroup: (groupId, text) => ${invoke('group-send', 'groupId, text')},
  askGroupAll: (groupId, userEventId) => ${invoke('group-ask-all', 'groupId, userEventId')},
  listRoutines: agentInstanceId => ${invoke('routine-list', 'agentInstanceId')},
  createRoutine: (agentInstanceId, input) => ${invoke('routine-create', 'agentInstanceId, input')},
  setRoutineEnabled: (routineId, enabled) => ${invoke('routine-set-enabled', 'routineId, enabled')},
  runRoutineNow: routineId => ${invoke('routine-run-now', 'routineId')},
  deleteRoutine: routineId => ${invoke('routine-delete', 'routineId')},
  restoreRoutine: routineId => ${invoke('routine-restore', 'routineId')},
  cost: (agentInstanceId, days) => ${invoke('cost', 'agentInstanceId, days')},
  onChanged: callback => {
    const listener = (_event, payload) => callback(payload);
    electron.ipcRenderer.on("resident:changed", listener);
    return () => electron.ipcRenderer.removeListener("resident:changed", listener);
  }
});
`;
    const anchor = '\nelectron.contextBridge.exposeInMainWorld("development", {';
    if (!preload.includes(anchor)) throw new Error('Resident preload anchor missing');
    preload = preload.replace(anchor, api + anchor);
    fs.writeFileSync(preloadFile, preload);
  }
  return { channels: 24 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchResidentFiles();
