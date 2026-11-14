'use strict';

// ShineAI extends the app by patching live objects (a service, its manager)
// from src/main/extensions/*.cjs. So far every such module kept its own
// `new WeakSet()` to stay idempotent and had no way to undo itself. This is the
// shared ledger: one place that knows which extensions are installed, hands
// back a disposer for each, and can unwind them in reverse order.
//
// Three decisions worth stating:
// 1. Idempotent by key. register(key, factory) called twice returns the same
//    frozen handle and never runs the factory again — the second caller cannot
//    double-patch, and does not have to remember the first handle.
// 2. Every registration should hand back a disposer, but one without a disposer
//    is still accepted: it is registered, warned about at once (so the offender
//    is named where it is written) and listed under `warnings` by disposeAll(),
//    which keeps unwinding everything else. Rejecting would break incremental
//    adoption (today's installers have no uninstall path at all) and a silent
//    skip would hide a real leak. Warnings keep disposeAll() total: it must
//    never abort halfway.
// 3. Exceptions never leave the ledger inconsistent. A factory that throws
//    registers nothing (the entry is added only after the factory returns) and
//    the error propagates to the caller. A disposer that throws is deleted from
//    the ledger anyway and reported under `errors`; the rest still run.
//
// The key is an opaque Map key: a string for the usual named extension, or the
// object being patched when the extension is per-instance (turn-snapshot.cjs
// registers the service it patches).
// ponytail: keys are held strongly so disposeAll() has a deterministic, LIFO,
// inspectable order. Register per-instance keys only for long-lived singletons
// such as the main service; do not register per-request objects.
function describe(key) {
  if (typeof key === 'string') return key;
  if (typeof key === 'symbol') return String(key);
  if (typeof key === 'function') return 'fn:' + (key.name || 'anonymous');
  return 'obj:' + (key?.constructor?.name || 'Object');
}

// A factory may return a disposer directly, or an object exposing dispose()
// (or disposer()). Anything else is an instance with no way to undo it.
function toDisposer(value) {
  if (typeof value === 'function') return value;
  if (value && typeof value.dispose === 'function') return () => value.dispose();
  if (value && typeof value.disposer === 'function') return () => value.disposer();
  return undefined;
}

function createRegistry() {
  const entries = new Map();

  function register(key, factory) {
    if (key === null || key === undefined || typeof key === 'number' || typeof key === 'boolean' || typeof key === 'bigint')
      throw new TypeError('extension key must be a string, symbol, function or object');
    if (typeof factory !== 'function') throw new TypeError('extension factory must be a function');
    const existing = entries.get(key);
    // Idempotent: the factory is not called again, so no side effect repeats.
    if (existing) return existing;
    const value = factory(); // a throw here leaves the ledger untouched
    const dispose = toDisposer(value);
    if (!dispose) console.warn('[Extensions] ' + describe(key) + ' registered without a disposer; disposeAll() will warn and skip it');
    const handle = Object.freeze({ key, value, dispose });
    entries.set(key, handle);
    return handle;
  }

  function has(key) {
    return entries.has(key);
  }

  function list() {
    return [...entries.keys()];
  }

  // Async disposers are supported (a promise may be returned) but disposeAll()
  // stays synchronous, so their rejection is only logged.
  function settle(key, result) {
    if (!result || typeof result.then !== 'function') return;
    result.then(undefined, error => console.warn('[Extensions] async disposer for ' + describe(key) + ' failed:', error?.message || error));
  }

  function dispose(key) {
    const entry = entries.get(key);
    if (!entry) return { key, disposed: false };
    // Delete first: a throwing disposer is never retried, and re-entrant
    // cleanup from inside a disposer cannot loop.
    entries.delete(key);
    if (!entry.dispose) return { key, disposed: false, warning: 'no disposer' };
    try {
      settle(key, entry.dispose());
      return { key, disposed: true };
    } catch (error) {
      return { key, disposed: false, error };
    }
  }

  function disposeAll() {
    const summary = { disposed: [], warnings: [], errors: [] };
    // Reverse order: the last patch installed is the first one removed.
    for (const key of [...entries.keys()].reverse()) {
      const result = dispose(key);
      if (result.disposed) summary.disposed.push(key);
      if (result.warning) summary.warnings.push({ key, reason: result.warning });
      if (result.error) summary.errors.push({ key, error: result.error });
    }
    summary.disposed = summary.disposed.map(describe);
    summary.warnings = summary.warnings.map(item => ({ key: describe(item.key), reason: item.reason }));
    summary.errors = summary.errors.map(item => ({ key: describe(item.key), error: item.error }));
    return summary;
  }

  return { register, has, list, dispose, disposeAll };
}

const shared = createRegistry();

module.exports = {
  createRegistry,
  describe,
  register: shared.register,
  has: shared.has,
  list: shared.list,
  dispose: shared.dispose,
  disposeAll: shared.disposeAll
};
