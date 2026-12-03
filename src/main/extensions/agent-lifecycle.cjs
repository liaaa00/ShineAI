'use strict';

const DEFAULT_WORKTREE_SETTLE_TIMEOUT_MS = 10000;

function normalizeFailure(exitCode, error) {
  if (exitCode === 0) return undefined;
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error.message === 'string' && error.message.trim()) return error.message.trim();
  if (Number.isFinite(exitCode)) return `Agent exited with code ${exitCode}`;
  return 'Agent failed without an error message';
}

function settleWorktreeCommit(promise, timeoutMs = DEFAULT_WORKTREE_SETTLE_TIMEOUT_MS) {
  const delay = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_WORKTREE_SETTLE_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ timedOut: true }), delay);
    Promise.resolve(promise).then(value => {
      clearTimeout(timer);
      resolve(value);
    }, error => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

module.exports = { DEFAULT_WORKTREE_SETTLE_TIMEOUT_MS, normalizeFailure, settleWorktreeCommit };
