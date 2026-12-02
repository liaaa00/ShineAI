import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function replaceUnique(source, before, after) {
  if (source.indexOf(before) === -1 || source.indexOf(before) !== source.lastIndexOf(before)) {
    throw new Error(`Composer layout anchor changed: ${before.slice(0, 120)}`);
  }
  return source.replace(before, () => after);
}

function patchStopActionMarkup(source) {
  if (source.includes('stopAction: canAbortCurrentTurn && /* @__PURE__ */ jsxRuntimeExports.jsx(ShineStopButton,')) return source;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = (...text) => text.join(eol);
  const currentStop = lines(
    '                    stopAction: canAbortCurrentTurn && /* @__PURE__ */ jsxRuntimeExports.jsx("div", {',
    '                      "data-testid": "stop-generating-row",',
    '                      children: /* @__PURE__ */ jsxRuntimeExports.jsx("button", {',
    '                        type: "button",',
    '                        "aria-label": t2("composer.stopGenerating"),',
    '                        title: t2("composer.stopGenerating"),',
    '                        onClick: abortSession,',
    '                        children: /* @__PURE__ */ jsxRuntimeExports.jsx("span", { "aria-hidden": true })',
    '                      })',
    '                    }),'
  );
  const enhancedStop = lines(
    '                    stopAction: canAbortCurrentTurn && /* @__PURE__ */ jsxRuntimeExports.jsx("div", {',
    '                      "data-testid": "stop-generating-row",',
    '                      children: /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {',
    '                        type: "button",',
    '                        "aria-label": t2("composer.stopGenerating"),',
    '                        title: t2("composer.stopThinking") || t2("composer.stopGenerating"),',
    '                        "data-stop-tip": t2("composer.stopGenerating"),',
    '                        onClick: abortSession,',
    '                        children: [/* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-stop-square", "aria-hidden": true })]',
    '                      })',
    '                    }),'
  );
  if (source.includes('"data-stop-tip": t2("composer.stopGenerating")')) return source;
  return replaceUnique(source, currentStop, enhancedStop);
}

export function patchComposerRenderer(source) {
  if (source.includes('"data-shine-composer": true')) return patchStopActionMarkup(source);
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = (...text) => text.join(eol);
  const scrollClass = source.match(/^const COMPOSER_HSCROLL_CLASS = .+;\r?$/m)?.[0].trimEnd();
  if (!scrollClass) throw new Error('Missing composer toolbar scroll class');
  let next = replaceUnique(source, scrollClass + eol, '');
  next = replaceUnique(next, '  allowInputWhileSending = false', lines('  allowInputWhileSending = false,', '  stopAction'));
  next = replaceUnique(next, 'className: composerShellClass({ dragOver }), children:', '"data-shine-composer": true, "data-composer-dragging": dragOver || void 0, className: composerShellClass({ dragOver }), children:');
  next = replaceUnique(next, 'className: COMPOSER_BAR_CLASS, children:', '"data-composer-toolbar": true, className: COMPOSER_BAR_CLASS, children:');

  const start = next.indexOf('            (sessionId && onSkillClick && onSkillExecute || draft) &&');
  const actions = next.indexOf('            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-0.5 flex-shrink-0 ml-auto", children: [', start);
  if (start === -1 || actions === -1) throw new Error('Missing composer toolbar groups');
  const toolbar = next.slice(start, actions);
  const inner = toolbar.indexOf('                  SessionToolbar,');
  const close = /\r?\n {16}\) \}\)/.exec(toolbar.slice(Math.max(0, inner)));
  const propsEnd = close && inner >= 0 ? inner + close.index : -1;
  if (inner === -1 || propsEnd === -1 || !toolbar.includes('className: COMPOSER_HSCROLL_CLASS')) {
    throw new Error('Missing composer toolbar contents');
  }
  next = next.slice(0, start) + lines(
    '            (sessionId && onSkillClick && onSkillExecute || draft) && /* @__PURE__ */ jsxRuntimeExports.jsx("div", {',
    '              "data-composer-tools": true,',
    '              children: /* @__PURE__ */ jsxRuntimeExports.jsx(',
    toolbar.slice(inner, propsEnd),
    '              )',
    '            }),',
    ''
  ) + next.slice(actions);
  next = replaceUnique(next, 'className: "flex items-center gap-0.5 flex-shrink-0 ml-auto", children: [' + eol + '              sessionId &&', '"data-composer-actions": true, className: "flex items-center gap-0.5 flex-shrink-0 ml-auto", children: [' + eol + '              sessionId &&');
  next = replaceUnique(next, '              draft?.sendAddon,' + eol, '              draft?.sendAddon,' + eol + '              stopAction,' + eol);
  next = replaceUnique(next, '                  "data-composer-send": true,', lines('                  "data-composer-send": true,', '                  "aria-label": goalComposeMode ? t2("input.startGoal") : t2("common:actions.send"),'));

  const stopStart = next.indexOf('                !isSessionEnded && canAbortCurrentTurn && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { "data-testid":"stop-generating-row"');
  const stopEnd = next.indexOf('          jsxRuntimeExports.jsx(SessionTodoPanel$1, { sessionId }),', stopStart);
  if (stopStart === -1 || stopEnd === -1 || !next.slice(stopStart, stopEnd).includes('onClick: abortSession,')) {
    throw new Error('Missing existing stop action');
  }
  next = next.slice(0, stopStart) + next.slice(stopEnd);
  const patched = replaceUnique(next, '                    allowInputWhileSending: canAbortCurrentTurn,', lines(
    '                    allowInputWhileSending: canAbortCurrentTurn,',
    '                    stopAction: canAbortCurrentTurn && /* @__PURE__ */ jsxRuntimeExports.jsx("div", {',
    '                      "data-testid": "stop-generating-row",',
    '                      children: /* @__PURE__ */ jsxRuntimeExports.jsx("button", {',
    '                        type: "button",',
    '                        "aria-label": t2("composer.stopGenerating"),',
    '                        title: t2("composer.stopGenerating"),',
    '                        onClick: abortSession,',
    '                        children: /* @__PURE__ */ jsxRuntimeExports.jsx("span", { "aria-hidden": true })',
    '                      })',
    '                    }),'
  ));
  return patchStopActionMarkup(patched);
}

export function patchComposerFiles() {
  const renderer = new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url);
  const html = new URL('../src/renderer/index.html', import.meta.url);
  const source = fs.readFileSync(renderer, 'utf8');
  const entry = fs.readFileSync(html, 'utf8');
  const style = '<link rel="stylesheet" href="./assets/dev-composer.css">';
  const patchedEntry = entry.includes(style) ? entry : replaceUnique(entry, '  </head>', `  ${style}${entry.includes('\r\n') ? '\r\n' : '\n'}  </head>`);
  fs.writeFileSync(renderer, patchComposerRenderer(source));
  fs.writeFileSync(html, patchedEntry);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) patchComposerFiles();
