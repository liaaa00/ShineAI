// CDP diagnostics (console, uncaught exceptions, failed network requests, DOM health)
// and viewport emulation for ShineAI's built-in browser MCP (`shineai-claw`).

const MAX_CONSOLE_ENTRIES = 80;
const MAX_EXCEPTION_ENTRIES = 40;
const MAX_FAILED_REQUESTS = 40;
const DEFAULT_WAIT_MS = 600;
const MAX_WAIT_MS = 15_000;

function formatRemoteArg(arg) {
  if (!arg || typeof arg !== 'object') return String(arg ?? '');
  if (typeof arg.value === 'string') return arg.value;
  if (arg.value !== undefined) {
    try { return JSON.stringify(arg.value); } catch { return String(arg.value); }
  }
  if (typeof arg.description === 'string' && arg.description) return arg.description;
  if (typeof arg.unserializableValue === 'string') return arg.unserializableValue;
  return String(arg.type || '');
}

function summarizeException(details) {
  if (!details || typeof details !== 'object') return { text: 'Unknown exception' };
  const exceptionDesc = details.exception?.description || details.exception?.value || '';
  const text = [details.text, exceptionDesc].filter(Boolean).join(': ').slice(0, 800);
  return {
    text: text || 'Uncaught exception',
    url: typeof details.url === 'string' ? details.url : undefined,
    lineNumber: typeof details.lineNumber === 'number' ? details.lineNumber + 1 : undefined,
    columnNumber: typeof details.columnNumber === 'number' ? details.columnNumber + 1 : undefined,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const DOM_HEALTH_EXPR = `(() => {
  const doc = document;
  const root = doc.documentElement;
  const body = doc.body;
  const imgs = Array.from(doc.querySelectorAll('img'));
  const brokenImages = imgs
    .filter(img => img.complete && img.naturalWidth === 0)
    .slice(0, 20)
    .map(img => img.getAttribute('src') || img.currentSrc || '(no src)');
  const canvases = doc.querySelectorAll('canvas').length;
  const svgs = doc.querySelectorAll('svg').length;
  const scrollWidth = Math.max(root?.scrollWidth || 0, body?.scrollWidth || 0);
  const scrollHeight = Math.max(root?.scrollHeight || 0, body?.scrollHeight || 0);
  const innerWidth = window.innerWidth || 0;
  const innerHeight = window.innerHeight || 0;
  return {
    url: location.href,
    title: doc.title || '',
    readyState: doc.readyState || '',
    viewport: { width: innerWidth, height: innerHeight, devicePixelRatio: window.devicePixelRatio || 1 },
    documentSize: { width: scrollWidth, height: scrollHeight },
    hasHorizontalOverflow: innerWidth > 0 && scrollWidth > innerWidth + 2,
    counts: { images: imgs.length, brokenImages: brokenImages.length, canvases, svgs },
    brokenImageSrcs: brokenImages,
  };
})()`;

export async function collectBrowserDiagnostics(provider, options = {}, target, CdpSession) {
  const resolvedTarget = await provider.resolveTarget(target);
  if (!resolvedTarget?.webSocketDebuggerUrl) {
    throw new Error('Target has no webSocketDebuggerUrl');
  }
  const waitMs = Math.max(50, Math.min(MAX_WAIT_MS, Number(options.waitMs ?? DEFAULT_WAIT_MS) || DEFAULT_WAIT_MS));
  const reload = options.reload === true;
  const requestedTimeout = Number(options.timeoutMs ?? options.timeout ?? 0);
  const clampedRequested = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.max(5_000, Math.min(60_000, Math.round(requestedTimeout)))
    : 0;
  const timeoutMs = Math.max(provider.defaultTimeoutMs || 15_000, waitMs + 10_000, clampedRequested);

  const consoleEntries = [];
  const exceptions = [];
  const failedRequests = [];
  const requestMeta = new Map();

  const session = new CdpSession(resolvedTarget.webSocketDebuggerUrl, timeoutMs);
  session.onEvent = (method, params) => {
    if (method === 'Runtime.consoleAPICalled') {
      if (consoleEntries.length >= MAX_CONSOLE_ENTRIES) return;
      const args = Array.isArray(params?.args) ? params.args.map(formatRemoteArg).join(' ') : '';
      const topFrame = params?.stackTrace?.callFrames?.[0];
      consoleEntries.push({
        level: String(params?.type || 'log'),
        text: args.slice(0, 600),
        ...(topFrame?.url ? { url: topFrame.url, line: (topFrame.lineNumber ?? 0) + 1 } : {}),
      });
    } else if (method === 'Log.entryAdded') {
      if (consoleEntries.length >= MAX_CONSOLE_ENTRIES) return;
      const entry = params?.entry || {};
      consoleEntries.push({
        level: String(entry.level || 'info'),
        source: String(entry.source || 'log'),
        text: String(entry.text || '').slice(0, 600),
        ...(entry.url ? { url: entry.url, line: entry.lineNumber } : {}),
      });
    } else if (method === 'Runtime.exceptionThrown') {
      if (exceptions.length >= MAX_EXCEPTION_ENTRIES) return;
      exceptions.push(summarizeException(params?.exceptionDetails));
    } else if (method === 'Network.requestWillBeSent') {
      const reqId = params?.requestId;
      if (reqId && params?.request?.url) {
        if (requestMeta.size > 300) requestMeta.delete(requestMeta.keys().next().value);
        requestMeta.set(reqId, { url: params.request.url, method: params.request.method || 'GET', type: params.type || '' });
      }
    } else if (method === 'Network.loadingFailed') {
      if (failedRequests.length >= MAX_FAILED_REQUESTS) return;
      if (params?.canceled) return;
      const meta = requestMeta.get(params?.requestId) || {};
      failedRequests.push({
        kind: 'network_error',
        url: meta.url || '',
        method: meta.method || 'GET',
        resourceType: params?.type || meta.type || '',
        errorText: String(params?.errorText || 'loadingFailed'),
      });
    } else if (method === 'Network.responseReceived') {
      const status = Number(params?.response?.status || 0);
      if (status >= 400 && failedRequests.length < MAX_FAILED_REQUESTS) {
        failedRequests.push({
          kind: 'http_error',
          status,
          statusText: String(params?.response?.statusText || ''),
          url: String(params?.response?.url || ''),
          resourceType: String(params?.type || ''),
        });
      }
    }
  };

  try {
    await session.send('Runtime.enable', {}, timeoutMs);
    await session.send('Log.enable', {}, timeoutMs).catch(() => {});
    await session.send('Network.enable', {}, timeoutMs).catch(() => {});
    if (reload) {
      await session.send('Page.enable', {}, timeoutMs);
      let resolveLoad;
      const loadDone = new Promise((resolve) => { resolveLoad = resolve; });
      const prevOnEvent = session.onEvent;
      session.onEvent = (method, params) => {
        if (method === 'Page.loadEventFired') resolveLoad?.();
        prevOnEvent?.(method, params);
      };
      await session.send('Page.reload', { ignoreCache: options.ignoreCache === true }, timeoutMs);
      // Bound wait for Page.loadEventFired so slow pages settle before capture without hanging.
      const loadBudget = Math.min(Math.max(waitMs, 4000), timeoutMs);
      await Promise.race([loadDone, sleep(loadBudget)]);
      session.onEvent = prevOnEvent;
    }
    await sleep(waitMs);

    let domHealth = null;
    try {
      const evalRes = await session.send('Runtime.evaluate', {
        expression: DOM_HEALTH_EXPR,
        returnByValue: true,
        awaitPromise: false,
      }, timeoutMs);
      domHealth = evalRes?.result?.value ?? null;
    } catch {}

    const errorCount = consoleEntries.filter((e) => e.level === 'error').length + exceptions.length;
    const warningCount = consoleEntries.filter((e) => e.level === 'warning' || e.level === 'warn').length;
    return {
      ok: true,
      provider: 'browser',
      method: 'cdp-diagnostics',
      targetId: resolvedTarget.targetId,
      url: domHealth?.url || resolvedTarget.url,
      title: domHealth?.title || resolvedTarget.title,
      reloaded: reload,
      waitMs,
      summary: {
        errors: errorCount,
        warnings: warningCount,
        exceptions: exceptions.length,
        failedRequests: failedRequests.length,
        brokenImages: domHealth?.counts?.brokenImages ?? 0,
        hasHorizontalOverflow: Boolean(domHealth?.hasHorizontalOverflow),
      },
      console: consoleEntries,
      exceptions,
      failedRequests,
      dom: domHealth,
    };
  } finally {
    session.close();
  }
}

export async function setBrowserViewport(provider, options = {}, target, CdpSession) {
  const resolvedTarget = await provider.resolveTarget(target);
  if (!resolvedTarget?.webSocketDebuggerUrl) {
    throw new Error('Target has no webSocketDebuggerUrl');
  }
  const requestedTimeout = Number(options.timeoutMs ?? options.timeout ?? 0);
  const clampedRequested = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.max(5_000, Math.min(60_000, Math.round(requestedTimeout)))
    : 20_000;
  const timeoutMs = Math.max(provider.defaultTimeoutMs || 20_000, clampedRequested);
  const session = new CdpSession(resolvedTarget.webSocketDebuggerUrl, timeoutMs);
  try {
    if (options.reset === true) {
      await session.send('Emulation.clearDeviceMetricsOverride', {}, timeoutMs);
      return {
        ok: true,
        provider: 'browser',
        method: 'cdp-emulation',
        targetId: resolvedTarget.targetId,
        reset: true,
      };
    }
    const width = Math.max(240, Math.min(3840, Math.round(Number(options.width) || 1280)));
    const height = Math.max(240, Math.min(2160, Math.round(Number(options.height) || 800)));
    const deviceScaleFactor = Math.max(1, Math.min(4, Number(options.deviceScaleFactor) || 1));
    const mobile = options.mobile === true;
    await session.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile,
    }, timeoutMs);
    return {
      ok: true,
      provider: 'browser',
      method: 'cdp-emulation',
      targetId: resolvedTarget.targetId,
      viewport: { width, height, deviceScaleFactor, mobile },
    };
  } finally {
    session.close();
  }
}
