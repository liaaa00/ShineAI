'use strict';
// Only these existing TTL tables may be changed; no session/conversation deletion.
const TABLES = {session_logs:'timestamp', activity_events:'timestamp', ai_call_logs:'created_at'};
const states = new WeakMap();
const runs = new WeakMap();
function deleteExpiredChunk(db, table, days, cursor = 0, limit = 500) {
  if (!Object.hasOwn(TABLES, table) || !Number.isFinite(days) || days < 1) throw Error('Invalid cleanup request');
  limit = Math.max(1, Math.min(500, Math.floor(limit)));
  const column = TABLES[table], modifier = '-' + Math.floor(days);
  const indexed = db.prepare(`PRAGMA index_list(${table})`).all().some(index => {
    // Index names are database metadata, still quote them before PRAGMA.
    if (index.partial) return false;
    return db.prepare(`PRAGMA index_info("${index.name.replaceAll('"','""')}")`).all()[0]?.name === column;
  });
  if (indexed) {
    const deleted = db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column} < datetime('now', ? || ' days') LIMIT ?)`).run(modifier, limit).changes;
    return {deleted, done: deleted < limit, cursor:0};
  }
  const rows = db.prepare(`SELECT rowid AS rid, (${column} < datetime('now', ? || ' days')) AS expired FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`).all(modifier, cursor, limit);
  const expired = rows.filter(row => row.expired).map(row => row.rid);
  const deleted = expired.length ? db.prepare(`DELETE FROM ${table} WHERE rowid IN (${expired.map(()=>'?').join(',')})`).run(...expired).changes : 0;
  const done = rows.length < limit;
  return {deleted, done, cursor: done ? 0 : rows.at(-1).rid};
}
function runBackgroundCleanup(owner, days = 30, {yieldControl = () => new Promise(resolve => setTimeout(resolve,25)), maxChunks = 400} = {}) {
  if (runs.has(owner)) return runs.get(owner);
  const task = (async () => {
    const started = Date.now(), counts = {logsCleaned:0, eventsTtlCleaned:0, aiCallsCleaned:0};
    if (!Number.isFinite(days) || days < 1) return {...counts, tookMs:0};
    const state = states.get(owner) || {}; states.set(owner, state);
    const available = () => owner.db && owner.usingSqlite && !owner._closed && !owner.maintenanceRunning && owner.db.open !== false;
    const fields = ['logsCleaned','eventsTtlCleaned','aiCallsCleaned'];
    let index=0;
    for (const table of Object.keys(TABLES)) {
      const field = fields[index++];
      for (let i=0; i<maxChunks && available(); i++) {
        const result = deleteExpiredChunk(owner.db, table, days, state[table] || 0);
        counts[field] += result.deleted; state[table] = result.cursor;
        await yieldControl();
        if (result.done) break;
      }
    }
    if (available()) owner.db.pragma('wal_checkpoint(PASSIVE)');
    return {...counts, tookMs:Date.now()-started};
  })();
  runs.set(owner, task);
  task.finally(() => {if(runs.get(owner) === task) runs.delete(owner);}).catch(() => {});
  return task;
}
module.exports = {deleteExpiredChunk, runBackgroundCleanup};
