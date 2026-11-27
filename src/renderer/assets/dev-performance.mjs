// No message content, event targets, URLs or stack traces cross this interface.
export function installPerformanceObserver(host, report, now = () => host.performance.now()) {
  if (typeof host.PerformanceObserver !== 'function' || typeof report !== 'function') return () => {};
  const last = new Map(), observers = [];
  let disposed = false;
  const emit = (tag, durationMs, threshold) => {
    if (disposed || host.document.visibilityState !== 'visible' || !Number.isFinite(durationMs) || durationMs < threshold) return;
    const time = now();
    if (time - (last.get(tag) ?? -Infinity) < 5000) return;
    last.set(tag, time);
    try { Promise.resolve(report({tag, durationMs, visibility: 'visible'})).catch(() => {}); } catch {}
  };
  for (const [type, tag, threshold] of [['longtask','longtask',200],['event','input-delay',100]]) {
    if (!host.PerformanceObserver.supportedEntryTypes?.includes(type)) continue;
    try {
      const observer = new host.PerformanceObserver(list => {
        for (const entry of list.getEntries()) emit(tag, type === 'event' ? entry.processingStart - entry.startTime : entry.duration, threshold);
      });
      observer.observe(type === 'event' ? {type, durationThreshold: 104} : {type});
      observers.push(observer);
    } catch {}
  }
  return () => { disposed = true; observers.forEach(observer => observer.disconnect()); };
}
if (typeof window !== 'undefined' && !window.__shinePerformanceInstalled) {
  window.__shinePerformanceInstalled = true;
  const dispose = installPerformanceObserver(window, sample => window.shineAI?.performance?.report(sample));
  window.addEventListener('pagehide', dispose, {once: true});
}
