'use strict';

/**
 * Matches the legacy upstream Ponytail global system prompt seeded by migration 0x8a.
 * Deliberately checks multiple exact lines from the seeded template so user-authored
 * custom prompts are never removed.
 */
function isSeededPonytailPrompt(content) {
  if (typeof content !== 'string') return false;
  return (
    content.includes('# Ponytail (default: full)') &&
    content.includes('You are a lazy senior developer.') &&
    content.includes('Fewest files, shortest working diff.')
  );
}

/**
 * Removes only the legacy built-in global Ponytail seed row from `custom_system_prompts`.
 * Leaves all user-created global, provider, and workspace prompts untouched.
 */
function removeSeededPonytailPrompt(db) {
  if (!db || typeof db.prepare !== 'function') return { removed: 0 };
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'custom_system_prompts'")
    .get();
  if (!table) return { removed: 0 };
  const rows = db
    .prepare("SELECT id, content FROM custom_system_prompts WHERE scope = 'global'")
    .all();
  const deleteStmt = db.prepare('DELETE FROM custom_system_prompts WHERE id = ?');
  let removed = 0;
  for (const row of rows) {
    if (isSeededPonytailPrompt(row?.content)) {
      deleteStmt.run(row.id);
      removed += 1;
    }
  }
  return { removed };
}

module.exports = {
  isSeededPonytailPrompt,
  removeSeededPonytailPrompt,
};
