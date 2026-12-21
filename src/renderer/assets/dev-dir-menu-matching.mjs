const DEFAULT_DONE_STATUSES = new Set(['completed', 'terminated', 'error']);

export function normalizeDirMatchKey(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  let normalized = trimmed.replace(/\\/g, '/');
  const leadingDoubleSlash = normalized.startsWith('//');
  normalized = normalized.replace(/\/+/g, '/');
  if (leadingDoubleSlash && !normalized.startsWith('//')) {
    normalized = '/' + normalized;
  }
  if (normalized.length > 1 && normalized.endsWith('/')) {
    const isDriveRoot = /^[a-z]:\/$/i.test(normalized);
    const isUncHostRoot = /^\/\/[^/]+\/?$/i.test(normalized);
    if (!isDriveRoot && !isUncHostRoot) {
      normalized = normalized.replace(/\/+$/, '');
    }
  }
  return normalized.toLowerCase();
}

export function resolveDirMenuWorkDir(group) {
  if (!group) return undefined;
  if (group.type !== 'directory' && group.type !== 'scratch') return undefined;
  const candidate = typeof group.subtitle === 'string' && group.subtitle.trim()
    ? group.subtitle.trim()
    : group.key;
  return candidate || undefined;
}

export function matchesDirPath(targetDir, sessionWorkDir, isScratch) {
  if (!targetDir || !sessionWorkDir) return false;
  if (sessionWorkDir === targetDir) return true;
  const targetKey = normalizeDirMatchKey(targetDir);
  const sessionKey = normalizeDirMatchKey(sessionWorkDir);
  if (targetKey && sessionKey && targetKey === sessionKey) return true;
  if (typeof isScratch === 'function') {
    return Boolean(isScratch(targetDir) && isScratch(sessionWorkDir));
  }
  return false;
}

export function collectDirSessions(sessions, targetDir, options = {}) {
  if (!Array.isArray(sessions) || !targetDir) return [];
  const {
    doneOnly = false,
    doneStatuses = DEFAULT_DONE_STATUSES,
    isScratch,
    getProjectRoot,
    isTopLevel,
  } = options;
  return sessions.filter((session) => {
    if (!session) return false;
    if (typeof isTopLevel === 'function' && !isTopLevel(session)) return false;
    const root = typeof getProjectRoot === 'function'
      ? getProjectRoot(session)
      : (session.config?.worktreeSourceRepo?.trim() || session.config?.workingDirectory?.trim() || session.workingDirectory?.trim() || '');
    if (!matchesDirPath(targetDir, root, isScratch)) return false;
    if (doneOnly && !doneStatuses.has(session.status)) return false;
    return true;
  });
}
