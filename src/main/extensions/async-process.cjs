'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

// execFile waits asynchronously, but Windows process creation itself can block.
// Keep that work off Electron's main thread, including where/which and shell PATH probes.
if (!isMainThread && workerData?.shineProcessProbe === true) {
  const { execFile } = require('node:child_process');
  const serializeError = error => error ? {
    name: error.name, message: error.message, stack: error.stack,
    code: error.code, errno: error.errno, syscall: error.syscall,
    path: error.path, spawnargs: error.spawnargs, killed: error.killed,
    signal: error.signal, cmd: error.cmd,
  } : null;
  parentPort.on('message', ({ id, file, args, options }) => {
    const finish = (error, stdout, stderr) => parentPort.postMessage({ id, error: serializeError(error), stdout, stderr });
    try { execFile(file, args, options, finish); }
    catch (error) { finish(error); }
  });
} else {
  let worker;
  let nextId = 0;
  const pending = new Map();
  const restoreOutput = value => value instanceof Uint8Array ? Buffer.from(value) : value;
  function getWorker() {
    if (worker) return worker;
    const current = new Worker(__filename, { workerData: { shineProcessProbe: true }, execArgv: [] });
    worker = current;
    const fail = error => {
      if (worker !== current) return;
      worker = undefined;
      for (const request of pending.values()) request.reject(error);
      pending.clear();
      current.unref();
    };
    current.on('error', fail);
    current.on('exit', code => fail(Object.assign(new Error(`Tool probe worker exited (${code})`), { code: 'ERR_PROBE_WORKER_EXIT' })));
    current.on('message', message => {
      if (worker !== current) return;
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (!pending.size) current.unref();
      const error = message.error ? Object.assign(new Error(message.error.message), message.error) : null;
      request.resolve({ error, stdout: restoreOutput(message.stdout), stderr: restoreOutput(message.stderr) });
    });
    // Idle probes must not keep Node tests or application shutdown alive.
    current.unref();
    return current;
  }
  function execute(file, args = [], options = {}) {
    return new Promise((resolve, reject) => {
      const current = getWorker();
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      current.ref();
      try {
        // Workers snapshot process.env at creation. Pass each caller's current
        // environment/cwd so startup PATH backfills are visible to later probes.
        current.postMessage({ id, file, args, options: { ...options, cwd: options.cwd ?? process.cwd(), env: { ...(options.env ?? process.env) } } });
      } catch (error) {
        pending.delete(id);
        if (!pending.size) current.unref();
        reject(error);
      }
    });
  }
  async function execFileOutput(file, args, options) {
    const result = await execute(file, args, options);
    if (result.error) throw result.error;
    return result.stdout;
  }
  // Preserve the existing spawnSync-compatible contract, including ENOENT and timeout.
  async function spawnResult(file, args, options) {
    let reply;
    try { reply = await execute(file, args, options); }
    catch (error) { reply = { error }; }
    const { error, stdout, stderr } = reply;
    const result = { stdout, stderr, status: error ? (Number.isInteger(error.code) ? error.code : null) : 0 };
    if (error && !Number.isInteger(error.code)) result.error = error;
    return result;
  }
  module.exports = { execFileOutput, spawnResult };
}
