import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function patchComposerPopovers(source) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const replace = (before, after) => {
    before = before.replaceAll('\n', newline);
    after = after.replaceAll('\n', newline);
    const start = source.indexOf(before);
    if (start < 0 || start !== source.lastIndexOf(before)) throw new Error(`Composer popover anchor changed: ${before.slice(0, 120)}`);
    source = source.slice(0, start) + after + source.slice(start + before.length);
  };
  const hookStart = source.indexOf('function useToolbarPopoverStyle(');
  const hookEnd = source.indexOf('function stopToolbarPopoverWheel(', hookStart);
  if (hookStart < 0 || hookEnd < 0) throw new Error('Missing composer position hook');
  const hook = source.slice(hookStart, hookEnd).replaceAll('\r\n', '\n');
  if (!hook.includes('const layoutObserver =')) {
    const before = '    update2();\n    window.addEventListener("resize", update2);';
    const after = `    update2();
    const layoutObserver = new ResizeObserver(update2);
    const anchor = anchorRef.current;
    if (anchor) {
      layoutObserver.observe(anchor);
      for (const selector of ["[data-composer-tools]", "[data-composer-toolbar]", "[data-shine-composer]", "[data-conversation-scope]"]) {
        const element = anchor.closest(selector);
        if (element) layoutObserver.observe(element);
      }
    }
    window.addEventListener("resize", update2);`;
    const cleanup = '      window.removeEventListener("resize", update2);';
    if (!hook.includes(before) || !hook.includes(cleanup)) throw new Error('Composer position listeners changed');
    replace(hook, hook.replace(before, after).replace(cleanup, '      layoutObserver.disconnect();\n' + cleanup));
  }
  if (source.includes('"data-shine-composer-popover": "memory"')) return source;
  for (const [kind, ref, style, padding] of [
    ['model', 'modelPopoverRef', 'modelPopoverStyle', 'py-1'],
    ['memory', 'memoryPopoverRef', 'memoryPopoverStyle', 'py-1.5']
  ]) {
    const label = kind === 'model' ? 'instance.language.startsWith("zh") ? "模型设置" : "Model settings"' : 'instance.t("conversationSessionToolbar:memory.popoverLabel")';
    replace(`ref: ${ref},\n            role: "dialog",\n            "aria-label": ${label},\n            className: "bg-bg-secondary border border-border rounded-lg shadow-lg ${padding}",\n            style: ${style},`,
      `ref: ${ref},\n            role: "dialog",\n            "aria-label": ${label},\n            "data-shine-composer-popover": "${kind}",\n            style: { ...${style}, maxHeight: \`calc(100dvh - \${${style}.bottom + 8}px)\` },`);
  }
  replace('px-3 pb-1.5 border-b border-border", children: [\n                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between", children: [\n                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-caption text-text-muted font-medium uppercase tracking-wide", children: instance.t("conversationSessionToolbar:memory.popoverLabel")',
    'shine-memory-heading", children: [\n                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex flex-wrap items-center justify-between gap-x-2", children: [\n                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-sm text-text-primary font-medium", children: instance.t("conversationSessionToolbar:memory.popoverLabel")');
  replace('className: "text-tiny text-text-muted", children: memoryInjectionStatus ? `${memoryInjectionStatus.usedChars}/${memoryInjectionStatus.budgetChars} · ${injectionUsagePercent}%` : instance.t("conversationSessionToolbar:memory.noStatus")',
    'className: "text-xs text-text-muted tabular-nums", title: memoryInjectionStatus ? `${memoryInjectionStatus.usedChars}/${memoryInjectionStatus.budgetChars} · ${injectionUsagePercent}%` : void 0, children: memoryInjectionStatus ? (instance.language.startsWith("zh") ? `${injectedCount} 条` : `${injectedCount} items`) : instance.t("conversationSessionToolbar:memory.noStatus")');
  replace('className: "mt-0.5 text-tiny text-text-muted", children: instance.t("conversationSessionToolbar:memory.popoverSubtitle")', 'className: "mt-1 text-xs text-text-secondary", children: instance.t("conversationSessionToolbar:memory.popoverSubtitle")');
  replace('injectedItems.length === 0 ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "px-3 py-4 text-xs text-text-muted text-center", children: instance.t("conversationSessionToolbar:memory.noneSafeToInject") }) : injectedItems.map',
    'injectedItems.length === 0 ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "shine-memory-empty", children: instance.t(`conversationSessionToolbar:memory.${memoryInjectionStatus && !memoryInjectionStatus.error ? "noneSafeToInject" : "noStatus"}`) }) : injectedItems.map');
  replace('popoverSubtitle: "开会话时写入的快照，不是记忆库"', 'popoverSubtitle: "此会话开始时带入的记忆"');
  replace('noneSafeToInject: "没有可安全注入的偏好。项目事实不会硬塞，需要时 Agent 会自己查。"', 'noneSafeToInject: "这次会话没有带入记忆。"');
  replace('popoverSubtitle: "A snapshot written when the session starts, not the memory store"', 'popoverSubtitle: "Memories included when this session started"');
  replace('noneSafeToInject: "No preference is safe to inject. Project facts are not forced in; the Agent looks them up when needed."', 'noneSafeToInject: "No memories were included in this session."');
  return source;
}

export function patchComposerPopoverFiles() {
  const file = new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url);
  const source = fs.readFileSync(file, 'utf8');
  const patched = patchComposerPopovers(source);
  if (patched !== source) fs.writeFileSync(file, patched);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) patchComposerPopoverFiles();
