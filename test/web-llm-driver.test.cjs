'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  matchesCalibrationReply,
  hasNewCopyButton,
  hasNewMarkdownBlock,
  hasAnyReplyGrowth,
  isPromptEcho,
} = require('../src/main/extensions/web-llm-calibration.cjs');
const { createConfig } = require('../src/main/runtime/config.cjs');

const root = path.resolve(__dirname, '..');

function extractCodeBlocksSimple(text) {
  const out = [];
  const re = /^(`{3,}|~{3,})[ \t]*([^\s`]*)[^\n]*\n([\s\S]*?)\n?^\1[ \t]*$/gm;
  let m;
  while ((m = re.exec(text))) {
    out.push({ lang: m[2].toLowerCase(), code: m[3].replace(/\n+$/, '') });
  }
  return out;
}

test('matchesCalibrationReply accepts exact and mildly formatted replies while requiring fenced code', () => {
  const nonce = 'k9x2p4ab';
  assert.equal(
    matchesCalibrationReply(`SHINEAI-OK-${nonce}\n\`\`\`js\nconsole.log('${nonce}')\n\`\`\``, nonce, extractCodeBlocksSimple),
    true,
  );
  assert.equal(
    matchesCalibrationReply(`**SHINEAI-OK-${nonce}**\n\`\`\`javascript\nconsole.log("${nonce}");\n\`\`\``, nonce, extractCodeBlocksSimple),
    true,
  );
  assert.equal(
    matchesCalibrationReply(`SHINEAI-OK-${nonce}\n\`\`\`\nconsole.log('${nonce}')\n\`\`\``, nonce, extractCodeBlocksSimple),
    true,
    'allows empty fence lang when generic DOM extraction misses code header label',
  );
  assert.equal(
    matchesCalibrationReply(`SHINEAI-OK-${nonce}\nconsole.log('${nonce}')`, nonce, extractCodeBlocksSimple),
    false,
    'must reject replies whose code fence was stripped',
  );
  assert.equal(
    matchesCalibrationReply(`SHINEAI-OK-wrong\n\`\`\`js\nconsole.log('${nonce}')\n\`\`\``, nonce, extractCodeBlocksSimple),
    false,
  );
  assert.equal(
    matchesCalibrationReply(`SHINEAI-OK-${nonce}\n\`\`\`python\nconsole.log('${nonce}')\n\`\`\``, nonce, extractCodeBlocksSimple),
    false,
  );
});

test('hasNewCopyButton and hasNewMarkdownBlock separate override counts from generic counts', () => {
  const before = { copy: 0, msg: 0, lastMsg: '', genCopy: 1, genMsg: 0, genLastMsg: '' };
  const afterGeneric = { copy: 0, msg: 0, lastMsg: '', genCopy: 2, genMsg: 1, genLastMsg: 'hello' };
  const afterOverride = { copy: 1, msg: 1, lastMsg: 'hello', genCopy: 1, genMsg: 0, genLastMsg: '' };

  assert.equal(hasNewCopyButton(afterGeneric, before, false), false);
  assert.equal(hasNewCopyButton(afterGeneric, before, true), true);
  assert.equal(hasNewCopyButton(afterOverride, before, false), true);

  assert.equal(hasNewMarkdownBlock(afterGeneric, before, false), false);
  assert.equal(hasNewMarkdownBlock(afterGeneric, before, true), true);
  assert.equal(hasNewMarkdownBlock(afterOverride, before, false), true);
  assert.equal(hasAnyReplyGrowth(before, before), false);
  assert.equal(hasAnyReplyGrowth(afterGeneric, before), true);
});

test('isPromptEcho rejects literal echoes while keeping assistant replies mentioning [ShineAI 本地工具协议]', () => {
  const protocolPrompt = '[ShineAI 本地工具协议]\n你可以调用本地工具。\n\n[用户消息]\n帮我生成一份架构报告';
  assert.equal(isPromptEcho('', protocolPrompt, 'markdownBlock'), true);
  assert.equal(isPromptEcho(protocolPrompt, protocolPrompt, 'copyHook'), true);
  assert.equal(
    isPromptEcho('好的，我会遵循 [ShineAI 本地工具协议] 来为你完成这份架构报告。\n```shineai-tool\n{"tool":"list_dir"}\n```', protocolPrompt, 'markdownBlock'),
    false,
    'must not reject genuine assistant replies that mention the protocol header',
  );
  assert.equal(
    isPromptEcho('[ShineAI 本地工具协议]\n你可以调用本地工具。\n\n[用户消息]\n帮我生成一份架构报告\n复制', protocolPrompt, 'copyHook'),
    true,
    'must still reject copied user prompt bubbles',
  );
  assert.equal(
    isPromptEcho('[ShineAI 本地工具协议] 你可以调用本地工具', protocolPrompt, 'domDiff'),
    true,
    'domDiff keeps stricter echo filtering',
  );
});

test('injected window.__swl v11 runtime avoids body.innerText reflow in bodyLen while skipping trailing scripts in bodyTail', () => {
  const src = fs.readFileSync(path.join(root, 'src/main/upstream108/presets.cjs'), 'utf8');
  const start = src.indexOf('("/*\\r\\n * web-llm');
  assert.ok(start > 0, 'injected runtime literal must exist in presets.cjs');
  const end = src.indexOf('")[\'trim\']()', start);
  assert.ok(end > start, 'injected runtime literal end must exist');
  const literal = src.slice(start + 1, end + 1);
  const runtimeCode = JSON.parse(literal);

  const makeEl = (opts = {}) => {
    const el = {
      tagName: (opts.tagName || 'DIV').toUpperCase(),
      nodeType: 1,
      innerText: opts.text ?? '',
      textContent: opts.text ?? '',
      className: opts.className || '',
      classList: { contains: () => false },
      attrs: opts.attrs || {},
      children: opts.children || [],
      firstChild: null,
      nextSibling: null,
      getAttribute(k) { return this.attrs[k] ?? null; },
      getBoundingClientRect() { return opts.hidden ? { width: 0, height: 0, top: 0, bottom: 0 } : { width: 40, height: 30, top: 10, bottom: 40 }; },
      matches(sel) {
        if (sel.includes('button') && (this.tagName === 'BUTTON' || this.attrs.role === 'button')) return true;
        return false;
      },
      closest() { return null; },
      contains(other) { return other === this || this.children.some((c) => c.contains?.(other)); },
      querySelector(sel) {
        if (opts.hasInput && sel.includes('contenteditable')) return {};
        return null;
      },
      querySelectorAll() { return []; },
    };
    if (opts.textNode) {
      el.firstChild = { nodeType: 3, nodeValue: opts.textNode, nextSibling: null };
    }
    return el;
  };

  const hiddenLegacyStop = makeEl({ tagName: 'BUTTON', hidden: true, attrs: { 'aria-label': 'Stop' } });
  const visibleGenericStop = makeEl({ tagName: 'BUTTON', hidden: false, attrs: { 'aria-label': 'Cancel response' } });
  const copyPromptBtn = makeEl({ tagName: 'BUTTON', hidden: false, attrs: { 'aria-label': 'Copy prompt' } });
  const copyCodeBtn = makeEl({ tagName: 'BUTTON', hidden: false, attrs: { 'aria-label': 'Copy code' } });
  const genericCopyBtn = makeEl({ tagName: 'BUTTON', hidden: false, attrs: { 'aria-label': 'Copy response' } });
  const genericMd = makeEl({ tagName: 'DIV', className: 'neon-markdown-body', text: 'SHINEAI-OK-abc', textNode: 'SHINEAI-OK-abc' });
  const chatAppShell = makeEl({
    tagName: 'CHAT-APP',
    className: 'mobile enable-lr26-markdown-styling lr26',
    text: 'App Shell',
    hasInput: true,
    children: [genericMd],
  });
  const flagOnlyWrapper = makeEl({
    tagName: 'DIV',
    className: 'enable-lr26-markdown-styling',
    text: 'Wrapper',
    children: [genericMd],
  });

  let innerTextReads = 0;
  const makeSpaBody = (visibleText, trailingScriptText) => ({
    textContent: visibleText + trailingScriptText,
    get innerText() {
      innerTextReads += 1;
      return visibleText;
    },
  });

  const sandbox = {
    window: { innerHeight: 900 },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
    document: {
      title: 'Gemini',
      documentElement: { clientHeight: 900 },
      body: makeSpaBody('hello world', 'self.__next_f.push([1,"giant trailing hydration script"])'),
      querySelectorAll(sel) {
        if (sel === 'legacy-missing-stop') return [];
        if (sel === 'legacy-hidden-stop') return [hiddenLegacyStop];
        if (sel === 'model-response message-actions copy-button button') return [];
        if (sel === 'model-response message-content .markdown') return [];
        if (sel === 'button, [role="button"]') return [hiddenLegacyStop, visibleGenericStop, copyPromptBtn, copyCodeBtn, genericCopyBtn];
        if (sel === '[class*="markdown"], [class*="prose"]') return [chatAppShell, flagOnlyWrapper, genericMd];
        return [];
      },
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(`(${runtimeCode})();`, sandbox);

  const swl = sandbox.window.__swl;
  assert.equal(swl.v, 11);
  assert.equal(swl.bodyLen(), ('hello world' + 'self.__next_f.push([1,"giant trailing hydration script"])').length);
  assert.equal(innerTextReads, 0, '1Hz bodyLen() must read textContent and NEVER trigger document.body.innerText reflow');
  assert.equal(swl.bodyTail(5), 'world', 'bodyTail() must read visible innerText so Next.js trailing <script> payloads never mask error banners');
  assert.ok(innerTextReads > 0);
  sandbox.document.body = null;
  assert.equal(swl.bodyLen(), 0, 'bodyLen must return 0 instead of throwing when document.body is null mid-navigation');
  assert.equal(swl.bodyTail(5), '', 'bodyTail must return empty string when document.body is null');
  sandbox.document.body = makeSpaBody('hello world', '');
  assert.equal(swl.busy('legacy-missing-stop'), true, 'busy must fall back to generic stop scan when override misses');
  assert.equal(swl.busy('legacy-hidden-stop'), true, 'busy must fall back when override matches only hidden elements');
  assert.equal(swl.hasCopyButton('model-response message-actions copy-button button'), true, 'copy button lookup must fall back to generic copy button');

  const extracted = swl.extractMarkdownBlock('model-response message-content .markdown');
  assert.equal(extracted?.markdown, 'SHINEAI-OK-abc', 'must ignore CHAT-APP and enable-*-markdown-styling shells');

  const counts = swl.counts('model-response message-actions copy-button button', 'model-response message-content .markdown');
  assert.equal(counts.copy, 0);
  assert.equal(counts.genCopy, 1, 'must exclude Copy prompt and Copy code from generic copy count');
  assert.equal(counts.msg, 0);
  assert.equal(counts.genMsg, 1, 'must exclude CHAT-APP and feature-flag wrappers from generic markdown count');
  assert.equal(counts.genLastMsg, 'SHINEAI-OK-abc');
});

test('patchWebLlmDriverSource and patchBrowserUaSource are applied and idempotent', async () => {
  const { patchWebLlmDriverSource, patchBrowserUaSource } = await import('../scripts/patch-web-llm-driver.mjs');
  const presetsSrc = fs.readFileSync(path.join(root, 'src/main/upstream108/presets.cjs'), 'utf8');
  assert.ok(presetsSrc.includes('/* shine-web-llm-eval-retry */'));
  assert.ok(presetsSrc.includes('/* shine-web-llm-txt-guard */'));
  assert.ok(presetsSrc.includes('/* shine-web-llm-bodylen-noreflow-v2 */'));
  assert.ok(presetsSrc.includes('/* shine-web-llm-wait-extract-v11 */'));
  assert.ok(presetsSrc.includes('/* shine-web-llm-too-long-hint */'));
  assert.ok(presetsSrc.includes('/* shine-web-llm-too-long-extract */'));
  assert.equal(patchWebLlmDriverSource(presetsSrc).changed, false);

  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes('/* shine-browser-ua-dev */'));
  assert.ok(mainSrc.includes('/* shine-browser-tab-ua */'));
  assert.equal(patchBrowserUaSource(mainSrc).changed, false);

  const bootstrapSrc = fs.readFileSync(path.join(root, 'src/main/bootstrap.cjs'), 'utf8');
  assert.ok(bootstrapSrc.includes('app.userAgentFallback'));

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const cfg = createConfig(root, {}, { isPackaged: false });
  assert.equal(cfg.version, pkg.version);
  assert.equal(cfg.title, `ShineAI ${pkg.version} · 开发版`);

  const sampleUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) shineai-dev/1.0.13 Chrome/152.0.7977.130 Electron/41.0.0 Safari/537.36';
  const cleaned = sampleUa.replace(/ shineai[^\s/]*\/\S+/gi, '').replace(/ Electron\/\S+/g, '');
  assert.equal(cleaned, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.130 Safari/537.36');
});
