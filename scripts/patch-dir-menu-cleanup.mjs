import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Fix Windows case/slash mismatch in DirContextMenu ("清理已完成会话" / "批量导出到 Obsidian"),
// preserve original-case workDir on directory context menus, align cleanup statuses with the
// sidebar "已结束" group (DONE_STATUSES), and show feedback when no done sessions exist.

const IMPORT_LINE = 'import { matchesDirPath, collectDirSessions, resolveDirMenuWorkDir } from "./dev-dir-menu-matching.mjs";\n';
const MARKER_EN = '/* shine-dir-menu-no-done-en */';
const MARKER_ZH = '/* shine-dir-menu-no-done-zh */';
const MARKER_GROUP_CARD = '/* shine-dir-menu-workdir-card */';
const MARKER_DORMANT_CARD = '/* shine-dir-menu-workdir-dormant */';
const MARKER_MATCH = '/* shine-dir-menu-match */';
const MARKER_EXPORT = '/* shine-dir-menu-export */';
const MARKER_CLEAN = '/* shine-dir-menu-clean */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const f = from.replaceAll('\n', nl);
  const t = to.replaceAll('\n', nl);
  if (source.indexOf(f) === -1 || source.indexOf(f) !== source.lastIndexOf(f)) {
    throw new Error(`DirContextMenu cleanup anchor changed: ${label}`);
  }
  return { source: source.replace(f, () => t), changed: true };
}

export function patchDirMenuCleanupSource(source) {
  let next = source;
  let changed = false;

  if (!next.includes(IMPORT_LINE.trim())) {
    const nl = next.includes('\r\n') ? '\r\n' : '\n';
    next = IMPORT_LINE.replace('\n', nl) + next;
    changed = true;
  }

  const patches = [
    [
      '  cleanConfirmMessage: "Clean up {{count}} completed sessions?",\n  cleanDoneSessions: "Clean up completed sessions"',
      `  cleanConfirmMessage: "Clean up {{count}} completed sessions?",\n  ${MARKER_EN}noDoneSessions: "No completed sessions in this directory",\n  cleanDoneSessions: "Clean up completed sessions"`,
      MARKER_EN,
      'English dirMenu.noDoneSessions',
    ],
    [
      '  cleanConfirmMessage: "确定清理 {{count}} 个已完成的会话吗？",\n  cleanDoneSessions: "清理已完成会话"',
      `  cleanConfirmMessage: "确定清理 {{count}} 个已完成的会话吗？",\n  ${MARKER_ZH}noDoneSessions: "该目录下没有已结束的会话",\n  cleanDoneSessions: "清理已完成会话"`,
      MARKER_ZH,
      'Chinese dirMenu.noDoneSessions',
    ],
    [
      `            onContextMenu: (event2) => onDirContextMenu(event2, {\n              workDir: group2.type === "directory" || group2.type === "scratch" ? group2.key : void 0,\n              workspaceId: group2.type === "workspace" ? group2.key : void 0\n            }),`,
      `            onContextMenu: (event2) => onDirContextMenu(event2, {\n              workDir: ${MARKER_GROUP_CARD}resolveDirMenuWorkDir(group2),\n              workspaceId: group2.type === "workspace" ? group2.key : void 0\n            }),`,
      MARKER_GROUP_CARD,
      'DirGroupCard onContextMenu workDir',
    ],
    [
      `        onContextMenu: (e3) => onDirContextMenu(e3, {\n          workDir: group2.type === "directory" || group2.type === "scratch" ? group2.key : void 0,\n          workspaceId: group2.type === "workspace" ? group2.key : void 0\n        }),`,
      `        onContextMenu: (e3) => onDirContextMenu(e3, {\n          workDir: ${MARKER_DORMANT_CARD}resolveDirMenuWorkDir(group2),\n          workspaceId: group2.type === "workspace" ? group2.key : void 0\n        }),`,
      MARKER_DORMANT_CARD,
      'DormantProjectGroupsCard onContextMenu workDir',
    ],
    [
      `  const matchesDir = (sessionWorkDir) => {\n    const dir = dirContextMenu.workDir;\n    if (!dir || !sessionWorkDir) return false;\n    if (sessionWorkDir === dir) return true;\n    return isScratchWorkingDirectory(dir) && isScratchWorkingDirectory(sessionWorkDir);\n  };`,
      `  const matchesDir = ${MARKER_MATCH}(sessionWorkDir) => matchesDirPath(dirContextMenu.workDir, sessionWorkDir, isScratchWorkingDirectory);`,
      MARKER_MATCH,
      'DirContextMenu matchesDir',
    ],
    [
      `                  const dirSessions = sessions2.filter((s2) => matchesDir(s2.config?.workingDirectory));`,
      `                  const dirSessions = ${MARKER_EXPORT}collectDirSessions(sessions2, dirContextMenu.workDir, {\n                    isScratch: isScratchWorkingDirectory,\n                    getProjectRoot: getSessionProjectRoot,\n                    isTopLevel: isTopLevelListSession\n                  });`,
      MARKER_EXPORT,
      'DirContextMenu batchExport session lookup',
    ],
    [
      `                const doneSessions = sessions2.filter(\n                  (s2) => matchesDir(s2.config?.workingDirectory) && (s2.status === "completed" || s2.status === "terminated")\n                );\n                if (doneSessions.length === 0) return;`,
      `                const doneSessions = ${MARKER_CLEAN}collectDirSessions(sessions2, dirContextMenu.workDir, {\n                  doneOnly: true,\n                  doneStatuses: DONE_STATUSES,\n                  isScratch: isScratchWorkingDirectory,\n                  getProjectRoot: getSessionProjectRoot,\n                  isTopLevel: isTopLevelListSession\n                });\n                if (doneSessions.length === 0) {\n                  await alertAsync({ message: t2("dirMenu.noDoneSessions") });\n                  return;\n                }`,
      MARKER_CLEAN,
      'DirContextMenu cleanDoneSessions lookup and empty feedback',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchDirMenuCleanup() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rendererPath = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  const res = patchDirMenuCleanupSource(fs.readFileSync(rendererPath, 'utf8'));
  if (res.changed) fs.writeFileSync(rendererPath, res.source);
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchDirMenuCleanup() ? 'patched DirContextMenu cleanup matching' : 'already patched');
}
