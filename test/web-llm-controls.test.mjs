import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { formatWebLlmButtonLabel } from '../src/renderer/assets/dev-web-llm-controls.mjs';
import { patchWebLlmDriverSource } from '../scripts/patch-web-llm-driver.mjs';
import { patchFrontendV2Renderer } from '../scripts/patch-frontend-v2.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webControls = require('../src/main/extensions/web-llm-controls.cjs');
const { WebLlmAdapter } = require('../src/main/extensions/web-llm-adapter.cjs');

test('web-llm-controls persists per-site defaults, filters stale Thinking level, and avoids stale preset pollution', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-ctrl-'));
  const storePath = path.join(dir, 'web-llm.json');

  assert.equal(webControls.normalizeThinkingEffort('fast'), 'off');
  assert.equal(webControls.normalizeThinkingEffort('low'), 'low');
  assert.equal(webControls.normalizeThinkingEffort('thinking'), 'medium');
  assert.equal(webControls.normalizeThinkingEffort('pro'), 'high');
  assert.equal(webControls.normalizeThinkingEffort('default'), '');

  const saved = webControls.saveSiteControl(storePath, 'gemini', {
    subModel: '  Neon \n',
    thinkingEffort: 'high',
    detectedModels: ['Thinking level', 'Auto', 'Helium', 'Neon', 'neon'],
    modelDetails: [
      { label: 'Auto', subtitle: 'Adapts to your needs', modeId: 'm1' },
      { label: 'Helium', subtitle: 'Everyday help', modeId: 'm2' },
      { label: 'Neon', subtitle: 'Deeper analysis', modeId: 'm3' },
    ],
    detectedThinkingLevels: ['Low', 'Medium', 'High'],
    currentModel: 'Neon',
    currentThinkingLevel: 'High',
    hasThinkingSubmenu: true,
    detectedAt: '2026-12-22T08:00:00Z',
  });
  assert.equal(saved.subModel, 'Neon');
  assert.equal(saved.thinkingEffort, 'high');
  assert.deepEqual(saved.detectedModels, ['Auto', 'Helium', 'Neon']);
  assert.deepEqual(saved.detectedThinkingLevels, ['Low', 'Medium', 'High']);

  const reloaded = webControls.getSiteControl(storePath, 'GEMINI');
  assert.deepEqual(reloaded, saved);

  const view = webControls.buildSiteControlView(storePath, { id: 'gemini', name: 'Gemini' }, { subModel: 'Helium' });
  assert.equal(view.subModel, 'Helium');
  assert.equal(view.defaultSubModel, 'Neon');
  assert.equal(view.thinkingEffort, 'high');
  assert.deepEqual(view.availableModels, ['Auto', 'Helium', 'Neon'], 'must not pollute detected models with stale Chinese presets');
  assert.equal(view.thinkingMode, 'submenu');
  assert.deepEqual(view.thinkingOptions.map((o) => o.value), ['', 'low', 'medium', 'high']);
  assert.ok(view.hintZh.includes('Low / Medium / High'));
});

test('resolveDesiredControls maps Gemini, ChatGPT, DeepSeek, Claude accurately without dropping thinkingEffort', () => {
  // Gemini with both subModel and thinkingEffort keeps BOTH modelCandidates and thinkingLevelCandidates
  const gemBoth = webControls.resolveDesiredControls({ id: 'gemini', host: 'gemini.google.com' }, { subModel: 'Neon', thinkingEffort: 'medium' });
  assert.equal(gemBoth.hasWork, true);
  assert.ok(gemBoth.modelCandidates.includes('Neon'));
  assert.ok(gemBoth.thinkingLevelCandidates.includes('Medium'));

  // Gemini without subModel retains fallbackModelCandidates for classic UI AND thinkingLevelCandidates for Thinking level submenu
  const gemHigh = webControls.resolveDesiredControls({ id: 'gemini', host: 'gemini.google.com' }, { thinkingEffort: 'high' });
  assert.equal(gemHigh.hasWork, true);
  assert.ok(gemHigh.fallbackModelCandidates.includes('Pro'));
  assert.ok(gemHigh.thinkingLevelCandidates.includes('High'));

  // DeepSeek toggle-driven: thinkingEffort=medium -> toggle ON, off -> toggle OFF
  const dsOn = webControls.resolveDesiredControls({ id: 'deepseek' }, { thinkingEffort: 'medium' });
  assert.equal(dsOn.desiredThinkingToggle, true);
  const dsOff = webControls.resolveDesiredControls({ id: 'deepseek' }, { thinkingEffort: 'off' });
  assert.equal(dsOff.desiredThinkingToggle, false);

  // ChatGPT hybrid: supports both model dropdown & thinking toggle
  const gpt = webControls.resolveDesiredControls({ id: 'chatgpt' }, { subModel: 'Thinking', thinkingEffort: 'high' });
  assert.ok(gpt.modelCandidates.includes('Thinking'));
  assert.equal(gpt.desiredThinkingToggle, true);

  // Default empty choice does zero DOM work
  const noop = webControls.resolveDesiredControls({ id: 'gemini' }, { subModel: '', thinkingEffort: '' });
  assert.equal(noop.hasWork, false);
});

function createFakeDomPage({ triggerText = '快速', menuItems = [], thinkingToggle = null } = {}) {
  let menuOpen = false;
  let currentTriggerText = triggerText;
  let escapedCount = 0;

  const makeBtn = (opts) => ({
    tagName: 'BUTTON',
    disabled: Boolean(opts.disabled),
    className: opts.className || '',
    attrs: { ...(opts.attrs || {}) },
    get innerText() { return typeof opts.getText === 'function' ? opts.getText() : opts.text; },
    get textContent() { return this.innerText; },
    getAttribute(k) { return this.attrs[k] ?? null; },
    getBoundingClientRect() { return opts.visible === false ? { width: 0, height: 0 } : { width: 80, height: 30 }; },
    click() { opts.onClick?.(this); },
  });

  const triggerBtn = triggerText != null ? makeBtn({
    getText: () => currentTriggerText,
    attrs: { 'aria-haspopup': 'menu', 'data-test-id': 'bard-mode-menu-button' },
    onClick: () => { menuOpen = !menuOpen; },
  }) : null;

  const renderedMenuItems = menuItems.map((item) => makeBtn({
    text: item.text,
    disabled: item.disabled,
    attrs: { role: 'menuitemradio' },
    onClick: () => {
      currentTriggerText = item.text.split('\n')[0].trim();
      menuOpen = false;
    },
  }));

  const thinkingBtn = thinkingToggle ? makeBtn({
    text: thinkingToggle.label,
    attrs: { 'aria-pressed': String(Boolean(thinkingToggle.active)) },
    onClick: (self) => {
      const next = self.attrs['aria-pressed'] !== 'true';
      self.attrs['aria-pressed'] = String(next);
    },
  }) : null;

  const sandbox = {
    setTimeout,
    KeyboardEvent: class KeyboardEvent {
      constructor(type, init) { this.type = type; this.key = init?.key; }
    },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    document: {
      dispatchEvent(ev) {
        if (ev?.key === 'Escape') {
          escapedCount += 1;
          menuOpen = false;
        }
      },
      querySelectorAll(sel) {
        if (sel.includes('bard-mode-menu-button') || sel.includes('bard-mode-switcher')) {
          return triggerBtn ? [triggerBtn] : [];
        }
        if (sel.includes('menuitem') || sel.includes('bard-mode-list-button')) {
          return menuOpen ? renderedMenuItems : [];
        }
        if (sel.includes('button')) {
          return [triggerBtn, thinkingBtn].filter(Boolean);
        }
        return [];
      },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window.window = sandbox.window;

  return {
    getCurrentModel: () => currentTriggerText,
    getThinkingActive: () => thinkingBtn?.attrs['aria-pressed'] === 'true',
    getEscapedCount: () => escapedCount,
    evaluate: (script) => vm.runInNewContext(script, sandbox),
  };
}

function createFakeGeminiRedesignPage() {
  let menuOpen = false;
  let thinkingExpanded = false;
  let activeModel = 'Neon';
  let activeLevel = 'High';

  const makeEl = (spec) => {
    const classSet = new Set((spec.className || '').split(/\s+/).filter(Boolean));
    return {
      tagName: spec.tagName || 'GEM-MENU-ITEM',
      disabled: false,
      attrs: { ...(spec.attrs || {}) },
      get className() { return [...classSet].join(' '); },
      classList: { contains: (c) => classSet.has(c) },
      get innerText() { return typeof spec.getText === 'function' ? spec.getText() : spec.text; },
      get textContent() { return this.innerText; },
      getAttribute(k) {
        if (typeof spec.getAttr === 'function') {
          const dyn = spec.getAttr(k);
          if (dyn !== undefined) return dyn;
        }
        return this.attrs[k] ?? null;
      },
      getBoundingClientRect() { return { width: 180, height: 42 }; },
      closest(sel) { return spec.inExpandContent && sel.includes('expand-content') ? {} : null; },
      querySelector(sel) { return typeof spec.querySelector === 'function' ? spec.querySelector(sel) : null; },
      querySelectorAll(sel) { return typeof spec.querySelectorAll === 'function' ? spec.querySelectorAll(sel) : []; },
      click() { spec.onClick?.(); },
    };
  };

  const triggerBtn = makeEl({
    tagName: 'BUTTON',
    attrs: { 'aria-label': 'Open mode picker' },
    getText: () => (activeModel === 'Neon' ? `${activeModel}${activeLevel}` : `Gemini${activeModel}`),
    querySelector(sel) {
      if (sel.includes('picker-primary-text')) {
        return { innerText: activeModel === 'Neon' ? activeModel : 'Gemini' };
      }
      if (sel.includes('picker-secondary-text')) {
        return { innerText: activeModel === 'Neon' ? activeLevel : activeModel };
      }
      return null;
    },
    onClick() {
      menuOpen = !menuOpen;
      if (!menuOpen) thinkingExpanded = false;
    },
  });

  const makeModelItem = ({ label, sublabel, modeId, locked = false, realName }) => makeEl({
    attrs: { role: 'menuitemradio', 'data-mode-id': modeId, 'data-test-id': `bard-mode-option-${modeId}` },
    getAttr: (k) => (k === 'aria-checked' ? String(activeModel === realName) : undefined),
    text: `${label}\n${sublabel}`,
    querySelector(sel) {
      if (sel.includes('lock')) return locked ? { tagName: 'MAT-ICON' } : null;
      if (sel.includes('sublabel')) return { innerText: sublabel };
      if (sel.includes('label')) return { innerText: label };
      return null;
    },
    onClick() {
      if (locked) throw new Error('Should never click locked upsell item');
      activeModel = realName;
      menuOpen = false;
      thinkingExpanded = false;
    },
  });

  const modelItems = [
    makeModelItem({ label: 'Auto', sublabel: 'Adapts to your needs', modeId: 'm-auto', realName: 'Auto' }),
    makeModelItem({ label: 'Everyday help', sublabel: 'Helium', modeId: 'm-helium', realName: 'Helium' }),
    makeModelItem({ label: 'Deeper analysis', sublabel: 'Neon', modeId: 'm-neon', realName: 'Neon' }),
    makeModelItem({ label: 'Code & complex work', sublabel: 'Carbon', modeId: 'upsell_MODE_CATEGORY_ULTRA', locked: true, realName: 'Carbon' }),
  ];

  const levelItems = [
    { name: 'Low', desc: 'Fast and efficient' },
    { name: 'Medium', desc: 'Balanced depth' },
    { name: 'High', desc: 'Extra thorough' },
  ].map((lvl) => makeEl({
    attrs: { role: 'menuitemradio' },
    inExpandContent: true,
    getAttr: (k) => (k === 'aria-checked' ? String(activeLevel === lvl.name) : undefined),
    text: `${lvl.name}\n${lvl.desc}`,
    querySelector(sel) {
      if (sel.includes('label') && !sel.includes('sublabel')) return { innerText: lvl.name };
      return null;
    },
    onClick() {
      activeLevel = lvl.name;
      menuOpen = false;
      thinkingExpanded = false;
    },
  }));

  const thinkingSubTrigger = makeEl({
    className: 'expandable',
    attrs: { role: 'menuitem', value: 'thinking_level' },
    getAttr: (k) => (k === 'aria-expanded' ? String(thinkingExpanded) : undefined),
    getText: () => (thinkingExpanded ? 'Thinking level\nLow\nMedium\nHigh' : 'Thinking level'),
    querySelector(sel) {
      if (sel.includes('expand-content') && thinkingExpanded) {
        return { querySelectorAll: () => levelItems };
      }
      return null;
    },
    querySelectorAll() {
      return thinkingExpanded ? levelItems : [];
    },
    onClick() { thinkingExpanded = !thinkingExpanded; },
  });

  const sandbox = {
    setTimeout,
    KeyboardEvent: class KeyboardEvent {
      constructor(type, init) { this.type = type; this.key = init?.key; }
    },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    document: {
      dispatchEvent(ev) {
        if (ev?.key === 'Escape') {
          menuOpen = false;
          thinkingExpanded = false;
        }
      },
      querySelectorAll(sel) {
        if (sel.includes('bard-mode-switcher') || sel.includes('bard-mode-menu-button')) return [triggerBtn];
        if (sel.includes('thinking_level') || sel.includes('expandable')) return menuOpen ? [thinkingSubTrigger] : [];
        if (sel.includes('menuitemradio') || sel.includes('bard-mode-option')) {
          return menuOpen ? [...modelItems, ...(thinkingExpanded ? levelItems : [])] : [];
        }
        if (sel.includes('menuitem')) return menuOpen ? [thinkingSubTrigger, ...modelItems] : [];
        return [];
      },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window.window = sandbox.window;

  return {
    getState: () => ({ activeModel, activeLevel, menuOpen, thinkingExpanded }),
    evaluate: (script) => vm.runInNewContext(script, sandbox),
  };
}

test('Gemini LM redesign inspects real models + Thinking level submenu, excludes locked upsells, and switches independently', async () => {
  const page = createFakeGeminiRedesignPage();
  const site = { id: 'gemini', name: 'Gemini', host: 'gemini.google.com' };

  const inspected = await webControls.inspectPageControls(page, site);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.currentModel, 'Neon');
  assert.equal(inspected.currentThinkingLevel, 'High');
  assert.deepEqual(inspected.models, ['Auto', 'Helium', 'Neon'], 'must extract Helium/Neon and skip locked Carbon & Thinking level');
  assert.equal(inspected.hasThinkingSubmenu, true);
  assert.deepEqual(inspected.thinkingLevels, ['Low', 'Medium', 'High']);
  assert.equal(page.getState().menuOpen, false);

  const res1 = await webControls.applyPageControls(page, site, { subModel: 'Neon', thinkingEffort: 'medium' });
  assert.equal(res1.modelChanged, false);
  assert.equal(res1.thinkingChanged, true);
  assert.equal(res1.currentModel, 'Neon');
  assert.equal(res1.currentThinkingLevel, 'Medium');
  assert.deepEqual(page.getState(), { activeModel: 'Neon', activeLevel: 'Medium', menuOpen: false, thinkingExpanded: false });

  const res2 = await webControls.applyPageControls(page, site, { subModel: 'Helium', thinkingEffort: 'low' });
  assert.equal(res2.modelChanged, true);
  assert.equal(res2.thinkingChanged, true);
  assert.equal(res2.currentModel, 'Helium', 'must read Helium even when pill renders Gemini + Helium');
  assert.equal(res2.currentThinkingLevel, 'Low');
  assert.deepEqual(page.getState(), { activeModel: 'Helium', activeLevel: 'Low', menuOpen: false, thinkingExpanded: false });
});

test('inspectPageControls and applyPageControls switch classic Gemini model picker and DeepSeek thinking toggle in simulated DOM', async () => {
  const geminiPage = createFakeDomPage({
    triggerText: '快速',
    menuItems: [
      { text: '快速\n适合日常任务' },
      { text: '思考\n处理复杂推理' },
      { text: 'Pro\n高级数学与编程' },
      { text: '升级\n获取 Ultra' },
    ],
  });
  const geminiSite = { id: 'gemini', name: 'Gemini', host: 'gemini.google.com' };

  const inspected = await webControls.inspectPageControls(geminiPage, geminiSite);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.currentModel, '快速');
  assert.deepEqual(inspected.models, ['快速', '思考', 'Pro']);
  assert.ok(geminiPage.getEscapedCount() >= 1);

  const applied = await webControls.applyPageControls(geminiPage, geminiSite, { subModel: 'Pro' });
  assert.equal(applied.ok, true);
  assert.equal(applied.modelChanged, true);
  assert.equal(applied.appliedModel, 'Pro');
  assert.equal(geminiPage.getCurrentModel(), 'Pro');

  const secondApply = await webControls.applyPageControls(geminiPage, geminiSite, { subModel: 'Pro' });
  assert.equal(secondApply.modelMatched, true);
  assert.equal(secondApply.modelChanged, false);

  const dsPage = createFakeDomPage({
    triggerText: null,
    thinkingToggle: { label: '深度思考 (R1)', active: false },
  });
  const dsSite = { id: 'deepseek', name: 'DeepSeek', host: 'chat.deepseek.com' };

  const dsOn = await webControls.applyPageControls(dsPage, dsSite, { thinkingEffort: 'high' });
  assert.equal(dsOn.thinkingChanged, true);
  assert.equal(dsOn.thinkingActive, true);
  assert.equal(dsPage.getThinkingActive(), true);

  const dsOff = await webControls.applyPageControls(dsPage, dsSite, { thinkingEffort: 'off' });
  assert.equal(dsOff.thinkingChanged, true);
  assert.equal(dsOff.thinkingActive, false);
  assert.equal(dsPage.getThinkingActive(), false);

  const emptyPage = createFakeDomPage({ triggerText: null, menuItems: [], thinkingToggle: null });
  const missingRes = await webControls.applyPageControls(emptyPage, geminiSite, { subModel: 'Pro' });
  assert.equal(missingRes.ok, true);
  assert.equal(missingRes.modelChanged, false);
  assert.ok(missingRes.notes.some((n) => n.includes('未在当前网页找到模型切换控件')));
});

test('WebLlmAdapter forwards per-site defaults and session overrides to askSite and emits controlNotes as activity', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-adapt-ctrl-'));
  const storePath = path.join(dir, 'web-llm.json');
  webControls.saveSiteControl(storePath, 'gemini', { subModel: 'Neon', thinkingEffort: 'high' });

  const askCalls = [];
  const activities = [];
  const messages = [];
  const store = {
    enabled: true,
    riskAcknowledgedAt: '2026-01-01T00:00:00Z',
    sites: [{ id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app', enabled: true, isDefault: true }],
  };
  const adapter = new WebLlmAdapter({
    ephemeral: true,
    getRuntime: () => ({
      storePath,
      ensurePort: async () => 9222,
      presets: {
        DEFAULT_MAX_CHARS: 100000,
        readStore: () => store,
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: async (_site, opts) => {
          askCalls.push(opts);
          return {
            text: '完成',
            conversationUrl: 'https://gemini.google.com/app/ctrl-test',
            timedOut: false,
            controlNotes: ['已切换网页模型：Neon', '已切换思考强度：High'],
          };
        },
      },
    }),
  });
  adapter.on('event', (ev) => { if (ev.type === 'activity') activities.push(ev.data?.detail || ''); });
  adapter.on('conversation-message', (_sid, msg) => messages.push(msg));

  await adapter.startSession('s-ctrl', { model: 'gemini', initialPrompt: '测试 Neon High' });
  assert.equal(askCalls[0].webSubModel, 'Neon');
  assert.equal(askCalls[0].webThinkingEffort, 'high');
  assert.ok(activities.some((a) => a.includes('已切换网页模型：Neon')));
  assert.equal(messages.filter((m) => m.role === 'assistant')[0].content, '完成');
  assert.equal(adapter.getSessionWebControls('s-ctrl').conversationUrl, 'https://gemini.google.com/app/ctrl-test');

  adapter.setSessionWebControls('s-ctrl', { subModel: 'Helium', thinkingEffort: 'low' });
  await adapter.sendMessage('s-ctrl', '再答一次');
  assert.equal(askCalls[1].webSubModel, 'Helium');
  assert.equal(askCalls[1].webThinkingEffort, 'low');
});

test('renderer label formatter and patched main/preload/renderer anchors are present and idempotent', () => {
  assert.equal(formatWebLlmButtonLabel('gemini', { subModel: '', thinkingEffort: '' }, true), 'gemini');
  assert.equal(formatWebLlmButtonLabel('gemini', { subModel: 'Neon', thinkingEffort: 'high', thinkingOptions: [{ value: 'high', labelZh: '高 (High)', rawLevel: 'High' }] }, true), 'gemini · Neon · High');
  assert.equal(formatWebLlmButtonLabel('gemini', { subModel: '思考', thinkingEffort: 'medium' }, true), 'gemini · 思考');
  assert.equal(formatWebLlmButtonLabel('chatgpt', { subModel: 'Thinking', thinkingEffort: 'high' }, true), 'chatgpt · Thinking · 深度');

  const presetsSrc = fs.readFileSync(path.join(root, 'src/main/upstream108/presets.cjs'), 'utf8');
  assert.ok(presetsSrc.includes('/* shine-web-llm-controls-apply */'));
  assert.ok(presetsSrc.includes('/* shine-web-llm-controls-forward */'));
  assert.ok(presetsSrc.includes('/* shine-web-llm-with-site-page-v2 */'));
  assert.equal(patchWebLlmDriverSource(presetsSrc).changed, false);

  const preloadSrc = fs.readFileSync(path.join(root, 'src/preload/index.js'), 'utf8');
  assert.ok(preloadSrc.includes('getControls:'));
  assert.ok(preloadSrc.includes('setControls:'));
  assert.ok(preloadSrc.includes('inspectControls:'));
  assert.ok(preloadSrc.includes('onControlsChanged:'));

  const rendererSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(rendererSrc.includes('/* shine-fe-v2-webllm-ctrl-import */'));
  assert.ok(rendererSrc.includes('/* shine-fe-v2-webllm-popover */'));
  assert.ok(rendererSrc.includes('/* shine-fe-v2-webllm-settings */'));
  assert.equal(patchFrontendV2Renderer(rendererSrc).changed, false);
});
