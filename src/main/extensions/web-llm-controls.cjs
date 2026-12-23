'use strict';

// Per-site Web LLM sub-model & thinking-effort persistence + in-page CDP control engine.
//
// Supports all mainstream Web LLM sites (Gemini, ChatGPT, Claude, DeepSeek, Kimi,
// Doubao, Qwen, plus custom sites) with:
// 1. Atomic per-site default persistence in `web-llm-controls.json` beside `web-llm.json`.
// 2. Live DOM inspection (`inspectPageControls`) that reads real unlocked models,
//    real thinking-level submenus (e.g. Gemini `Thinking level` -> Low / Medium / High),
//    and standalone thinking toggle buttons (e.g. DeepSeek R1 / Claude Extended thinking).
// 3. Safe non-blocking DOM switching (`applyPageControls`) usable both immediately when
//    the user clicks in the ShineAI UI and right before sending prompts.
//
// Pure Node (no Electron top-level imports) so all logic is unit-testable directly.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const THINKING_EFFORT_VALUES = Object.freeze(['', 'off', 'low', 'medium', 'high']);

const DEFAULT_THINKING_OPTIONS = Object.freeze([
  { value: '', labelZh: '默认', labelEn: 'Default', descZh: '跟随网页当前选择' },
  { value: 'off', labelZh: '快速', labelEn: 'Fast / Off', descZh: '关闭深度思考或切到快速模式' },
  { value: 'medium', labelZh: '思考', labelEn: 'Thinking', descZh: '开启深度思考 / 平衡强度' },
  { value: 'high', labelZh: '深度', labelEn: 'Deep / High', descZh: '高思考强度 / 深度推理' },
]);

// Keep exported name for backward compatibility with existing callers & tests.
const THINKING_EFFORT_OPTIONS = DEFAULT_THINKING_OPTIONS;

const TOGGLE_THINKING_OPTIONS = Object.freeze([
  { value: '', labelZh: '默认', labelEn: 'Default', descZh: '跟随网页当前开关' },
  { value: 'off', labelZh: '关闭', labelEn: 'Off', descZh: '关闭网页深度思考开关' },
  { value: 'high', labelZh: '开启', labelEn: 'On', descZh: '开启网页深度思考开关' },
]);

const SUBMENU_THINKING_OPTIONS_FALLBACK = Object.freeze([
  { value: '', labelZh: '默认', labelEn: 'Default', descZh: '跟随网页当前档位' },
  { value: 'low', labelZh: '低 (Low)', labelEn: 'Low', descZh: '快速高效' },
  { value: 'medium', labelZh: '中 (Medium)', labelEn: 'Medium', descZh: '均衡深度' },
  { value: 'high', labelZh: '高 (High)', labelEn: 'High', descZh: '深度彻底' },
]);

const THINKING_LEVEL_CANDIDATES = Object.freeze({
  off: ['Off', 'None', 'Low', 'Minimal', 'Light', 'Fast', '关闭', '无', '低', '轻度', '快速'],
  low: ['Low', 'Light', 'Minimal', 'Fast', 'Off', '低', '轻度', '快速'],
  medium: ['Medium', 'Standard', 'Balanced', 'Normal', 'Auto', '中', '标准', '平衡', '均衡', '思考'],
  high: ['High', 'Extra thorough', 'Max', 'Extended', 'Heavy', 'Deep', '高', '深度', '强力', '彻底'],
});

const SITE_CONTROL_PROFILES = Object.freeze({
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    thinkingMode: 'hybrid',
    suggestedModels: ['快速', '思考', 'Pro'],
    hintZh: '点击「从网页读取」同步当前账号可用模型与思考强度（如 Thinking level）',
    hintEn: 'Click "Read from page" to sync real Gemini models and Thinking level options',
    modelTriggerSelectors: [
      'bard-mode-switcher button',
      '[data-test-id="bard-mode-menu-button"] button',
      '[data-test-id="bard-mode-menu-button"]',
      'button.input-area-switch',
      '[data-test-id="model-selector-button"]',
    ],
    modelTriggerTextPattern: '^(?:快速|思考|Pro|Fast|Thinking|Flash|Gemini|Auto|Helium|Neon|Carbon|2\\.\\d|3\\.\\d)',
    menuItemSelectors: [
      'gem-menu-item[role="menuitemradio"]',
      '[data-test-id^="bard-mode-option"]',
      'button.bard-mode-list-button',
      '[role="menuitemradio"]',
      '[role="menuitem"]',
      '[role="option"]',
      '.mat-mdc-menu-item',
    ],
    thinkingSubmenuSelectors: [
      'gem-menu-item[value="thinking_level"]',
      'gem-menu-item.expandable',
    ],
    thinkingTogglePattern: 'deep\\s*think|深度思考',
    effortAliases: {
      off: ['快速', 'Fast', 'Flash', 'Helium', '2.5 Flash', '2.0 Flash'],
      low: ['快速', 'Fast', 'Flash', 'Helium'],
      medium: ['思考', 'Thinking', 'Flash Thinking', '思考模式', 'Neon'],
      high: ['Pro', '2.5 Pro', '3 Pro', '3.0 Pro', 'Neon', 'Deep Think', '深度'],
    },
    modelAliases: {
      '快速': ['快速', 'Fast', 'Flash'],
      'Fast': ['Fast', '快速', 'Flash'],
      '思考': ['思考', 'Thinking', '思考模式'],
      'Thinking': ['Thinking', '思考', '思考模式'],
      'Pro': ['Pro', '2.5 Pro', '3 Pro', 'Gemini Pro'],
      'Helium': ['Helium', 'Everyday help'],
      'Neon': ['Neon', 'Deeper analysis'],
      'Carbon': ['Carbon', 'Code & complex work'],
    },
  },
  chatgpt: {
    id: 'chatgpt',
    name: 'ChatGPT',
    thinkingMode: 'hybrid',
    suggestedModels: ['Auto', 'Instant', 'Thinking', 'Pro'],
    hintZh: '自动切换 ChatGPT 模型下拉及 Thinking / Reason 思考开关',
    hintEn: 'Switches ChatGPT model dropdown and Thinking/Reason controls',
    modelTriggerSelectors: [
      '[data-testid="model-switcher-dropdown-button"]',
      'button[aria-label*="Model selector"]',
      'button[aria-label*="模型"]',
      'header button[aria-haspopup="menu"]',
    ],
    modelTriggerTextPattern: '(?:ChatGPT|GPT|o1|o3|o4|Auto|Instant|Thinking|Pro)',
    menuItemSelectors: [
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="option"]',
      '[data-testid^="model-switcher-"]',
    ],
    thinkingSubmenuSelectors: [],
    thinkingTogglePattern: '^(?:reason|think|thinking|extended\\s*thinking|推理|思考|深度思考)$',
    effortPickerPattern: '^(?:light|standard|extended|heavy|轻度|标准|深度|强力)$',
    effortAliases: {
      off: ['Instant', 'Fast', 'Auto', '快速', '即时'],
      low: ['Light', 'Instant', 'Auto', '轻度', '快速'],
      medium: ['Thinking', 'Standard', 'Reason', '思考', '标准'],
      high: ['Pro', 'Heavy', 'Extended', 'Thinking', '深度'],
    },
    modelAliases: {
      Auto: ['Auto', '自动'],
      Instant: ['Instant', 'Fast', '即时', '快速'],
      Thinking: ['Thinking', '思考'],
      Pro: ['Pro', '专业'],
    },
  },
  claude: {
    id: 'claude',
    name: 'Claude',
    thinkingMode: 'toggle',
    suggestedModels: ['Sonnet', 'Opus', 'Haiku'],
    hintZh: '自动切换 Claude 模型选择器与 Extended thinking 开关',
    hintEn: 'Switches Claude model picker and Extended thinking toggle',
    modelTriggerSelectors: [
      '[data-testid="model-selector-dropdown"]',
      'button[data-testid*="model"]',
      'button[aria-haspopup="menu"]',
      'button[aria-haspopup="listbox"]',
    ],
    modelTriggerTextPattern: '(?:Claude|Sonnet|Opus|Haiku)',
    menuItemSelectors: [
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="option"]',
    ],
    thinkingSubmenuSelectors: [],
    thinkingTogglePattern: 'extended\\s*thinking|thinking|深度思考|扩展思考|思考',
    effortAliases: {
      off: ['Haiku', 'Sonnet'],
      low: ['Haiku', 'Sonnet'],
      medium: ['Sonnet'],
      high: ['Opus', 'Sonnet'],
    },
    modelAliases: {
      Sonnet: ['Sonnet', 'Claude Sonnet'],
      Opus: ['Opus', 'Claude Opus'],
      Haiku: ['Haiku', 'Claude Haiku'],
    },
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    thinkingMode: 'toggle',
    suggestedModels: [],
    hintZh: '自动切换 DeepSeek 输入框旁的「深度思考 (R1)」开关',
    hintEn: 'Toggles DeepSeek DeepThink (R1) button near the composer',
    modelTriggerSelectors: [],
    modelTriggerTextPattern: '',
    menuItemSelectors: ['[role="menuitem"]', '[role="option"]'],
    thinkingSubmenuSelectors: [],
    thinkingTogglePattern: '深度思考|deep\\s*think|\\bR1\\b',
    effortAliases: {},
    modelAliases: {},
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi',
    thinkingMode: 'toggle',
    suggestedModels: ['Kimi', 'K2'],
    hintZh: '自动切换 Kimi 模型选择与「长思考 / 深度思考」开关',
    hintEn: 'Switches Kimi model picker and long-thinking toggle',
    modelTriggerSelectors: [
      '[class*="model"] button',
      'button[aria-haspopup="menu"]',
      'button[aria-haspopup="listbox"]',
    ],
    modelTriggerTextPattern: '(?:Kimi|K1\\.5|K2|k1\\.5|k2)',
    menuItemSelectors: ['[role="menuitem"]', '[role="option"]', '[class*="model"] [class*="item"]'],
    thinkingSubmenuSelectors: [],
    thinkingTogglePattern: '长思考|深度思考|thinking|k1\\.5|k2\\s*thinking',
    effortAliases: {},
    modelAliases: {},
  },
  doubao: {
    id: 'doubao',
    name: '豆包',
    thinkingMode: 'toggle',
    suggestedModels: [],
    hintZh: '自动切换豆包输入框旁的「深度思考」开关',
    hintEn: 'Toggles Doubao deep thinking switch',
    modelTriggerSelectors: [],
    modelTriggerTextPattern: '',
    menuItemSelectors: ['[role="menuitem"]', '[role="option"]'],
    thinkingSubmenuSelectors: [],
    thinkingTogglePattern: '深度思考|思考模式|deep\\s*think',
    effortAliases: {},
    modelAliases: {},
  },
  qwen: {
    id: 'qwen',
    name: '千问',
    thinkingMode: 'toggle',
    suggestedModels: ['Qwen3', 'QwQ'],
    hintZh: '自动切换千问模型下拉与「深度思考」开关',
    hintEn: 'Switches Qwen model picker and deep thinking switch',
    modelTriggerSelectors: [
      '[class*="model"] button',
      'button[aria-haspopup="menu"]',
      'button[aria-haspopup="listbox"]',
    ],
    modelTriggerTextPattern: '(?:Qwen|千问|通义|QwQ)',
    menuItemSelectors: ['[role="menuitem"]', '[role="option"]'],
    thinkingSubmenuSelectors: [],
    thinkingTogglePattern: '深度思考|深度推理|thinking|QwQ',
    effortAliases: {},
    modelAliases: {},
  },
});

const GENERIC_PROFILE = Object.freeze({
  id: 'custom',
  name: '自定义站点',
  thinkingMode: 'toggle',
  suggestedModels: [],
  hintZh: '通用匹配页面模型下拉与「深度思考 / Thinking」按钮',
  hintEn: 'Generic page model menu and thinking toggle matcher',
  modelTriggerSelectors: [
    '[data-testid*="model"] button',
    'button[data-testid*="model"]',
    'button[aria-label*="Model"]',
    'button[aria-label*="模型"]',
    'button[aria-haspopup="menu"]',
    'button[aria-haspopup="listbox"]',
  ],
  modelTriggerTextPattern: '(?:Pro|Flash|Fast|Thinking|GPT|Claude|Sonnet|Opus|Gemini|DeepSeek|Qwen|Kimi|模型|Model)',
  menuItemSelectors: ['[role="menuitem"]', '[role="menuitemradio"]', '[role="option"]'],
  thinkingSubmenuSelectors: [],
  thinkingTogglePattern: '深度思考|长思考|扩展思考|deep\\s*think|extended\\s*thinking|\\bthinking\\b|\\breason\\b',
  effortAliases: {},
  modelAliases: {},
});

function normalizeSiteId(siteId) {
  return String(siteId || '').trim().toLowerCase();
}

function getSiteControlProfile(siteOrId) {
  const rawId = typeof siteOrId === 'string' ? siteOrId : siteOrId?.id;
  const host = typeof siteOrId === 'object' ? String(siteOrId?.host || siteOrId?.url || '').toLowerCase() : '';
  const id = normalizeSiteId(rawId);
  if (SITE_CONTROL_PROFILES[id]) return SITE_CONTROL_PROFILES[id];
  if (host.includes('gemini.google.com')) return SITE_CONTROL_PROFILES.gemini;
  if (host.includes('chatgpt.com') || host.includes('chat.openai.com')) return SITE_CONTROL_PROFILES.chatgpt;
  if (host.includes('claude.ai')) return SITE_CONTROL_PROFILES.claude;
  if (host.includes('deepseek.com')) return SITE_CONTROL_PROFILES.deepseek;
  if (host.includes('kimi.com') || host.includes('moonshot.cn')) return SITE_CONTROL_PROFILES.kimi;
  if (host.includes('doubao.com')) return SITE_CONTROL_PROFILES.doubao;
  if (host.includes('qianwen.com') || host.includes('qwen.ai')) return SITE_CONTROL_PROFILES.qwen;
  return GENERIC_PROFILE;
}

function normalizeThinkingEffort(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw || raw === 'default' || raw === 'auto') return '';
  if (raw === 'off' || raw === 'none' || raw === 'fast' || raw === '关闭') return 'off';
  if (raw === 'low' || raw === 'light' || raw === 'minimal' || raw === '低') return 'low';
  if (raw === 'medium' || raw === 'on' || raw === 'thinking' || raw === 'normal' || raw === 'standard' || raw === 'balanced' || raw === '中' || raw === '思考') return 'medium';
  if (raw === 'high' || raw === 'max' || raw === 'xhigh' || raw === 'deep' || raw === 'pro' || raw === 'heavy' || raw === 'extended' || raw === '高' || raw === '深度') return 'high';
  return '';
}

function normalizeSubModel(value) {
  const cleaned = String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  return cleaned.slice(0, 80);
}

function normalizeDetectedModels(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const label = normalizeSubModel(typeof item === 'object' && item ? item.label : item);
    if (!label) continue;
    if (/^(?:thinking\s*level|thinking\s*effort|reasoning\s*effort)$/i.test(label)) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length >= 24) break;
  }
  return out;
}

function normalizeModelDetails(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const label = normalizeSubModel(item.label);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      label,
      subtitle: normalizeSubModel(item.subtitle || ''),
      modeId: normalizeSubModel(item.modeId || ''),
    });
    if (out.length >= 24) break;
  }
  return out;
}

function normalizeDetectedThinkingLevels(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const label = normalizeSubModel(typeof item === 'object' && item ? item.label : item);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length >= 8) break;
  }
  return out;
}

function mapDetectedLevelToEffort(levelLabel) {
  const low = String(levelLabel || '').trim().toLowerCase();
  if (!low) return '';
  if (/^(?:off|none|disable|关闭|无)$/i.test(low)) return 'off';
  if (/^(?:low|light|minimal|fast|低|轻度|快速)$/i.test(low)) return 'low';
  if (/^(?:medium|standard|balanced|normal|中|标准|平衡|均衡)$/i.test(low)) return 'medium';
  if (/^(?:high|max|heavy|extended|deep|extra\s*thorough|高|深度|强力)$/i.test(low)) return 'high';
  return normalizeThinkingEffort(low);
}

function buildThinkingOptionsForSite(profile, saved) {
  const levels = Array.isArray(saved?.detectedThinkingLevels) ? saved.detectedThinkingLevels : [];
  if (saved?.hasThinkingSubmenu && levels.length > 0) {
    const out = [{ value: '', labelZh: '默认', labelEn: 'Default', descZh: '跟随网页当前档位' }];
    const seenVal = new Set(['']);
    for (const lvl of levels) {
      const val = mapDetectedLevelToEffort(lvl);
      if (!val || seenVal.has(val)) continue;
      seenVal.add(val);
      const zhPrefix = val === 'low' ? '低' : val === 'medium' ? '中' : val === 'high' ? '高' : val === 'off' ? '关' : '';
      const labelZh = zhPrefix && !/[\u4e00-\u9fa5]/.test(lvl) ? `${zhPrefix} (${lvl})` : lvl;
      out.push({
        value: val,
        labelZh,
        labelEn: lvl,
        rawLevel: lvl,
        descZh: `切换网页思考强度为 ${lvl}`,
      });
    }
    if (out.length > 1) return out;
    return [...SUBMENU_THINKING_OPTIONS_FALLBACK];
  }
  if (saved?.hasThinkingToggle === true || (profile?.thinkingMode === 'toggle' && saved?.hasThinkingSubmenu !== true)) {
    return [...TOGGLE_THINKING_OPTIONS];
  }
  return [...DEFAULT_THINKING_OPTIONS];
}

function controlsFilePath(storePath) {
  if (!storePath) return '';
  return path.join(path.dirname(String(storePath)), 'web-llm-controls.json');
}

function readControlsStore(storePath) {
  const file = controlsFilePath(storePath);
  if (!file) return { version: 1, sites: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.sites && typeof parsed.sites === 'object') {
      return { version: 1, sites: parsed.sites };
    }
  } catch {}
  return { version: 1, sites: {} };
}

function writeControlsStore(storePath, data) {
  const file = controlsFilePath(storePath);
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, sites: data?.sites || {} }, null, 2), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
}

function getSiteControl(storePath, siteId) {
  const key = normalizeSiteId(siteId);
  if (!key) {
    return {
      subModel: '',
      thinkingEffort: '',
      detectedModels: [],
      modelDetails: [],
      detectedThinkingLevels: [],
      currentModel: '',
      currentThinkingLevel: '',
      detectedAt: null,
      hasThinkingToggle: null,
      hasThinkingSubmenu: null,
    };
  }
  const store = readControlsStore(storePath);
  const raw = store.sites[key] || {};
  return {
    subModel: normalizeSubModel(raw.subModel),
    thinkingEffort: normalizeThinkingEffort(raw.thinkingEffort),
    detectedModels: normalizeDetectedModels(raw.detectedModels),
    modelDetails: normalizeModelDetails(raw.modelDetails),
    detectedThinkingLevels: normalizeDetectedThinkingLevels(raw.detectedThinkingLevels),
    currentModel: normalizeSubModel(raw.currentModel),
    currentThinkingLevel: normalizeSubModel(raw.currentThinkingLevel),
    detectedAt: typeof raw.detectedAt === 'string' ? raw.detectedAt : null,
    hasThinkingToggle: typeof raw.hasThinkingToggle === 'boolean' ? raw.hasThinkingToggle : null,
    hasThinkingSubmenu: typeof raw.hasThinkingSubmenu === 'boolean' ? raw.hasThinkingSubmenu : null,
  };
}

function saveSiteControl(storePath, siteId, patch = {}) {
  const key = normalizeSiteId(siteId);
  if (!key) throw new Error('无效的网页大模型站点 ID');
  const store = readControlsStore(storePath);
  const prev = getSiteControl(storePath, key);
  const next = {
    subModel: patch.subModel !== undefined ? normalizeSubModel(patch.subModel) : prev.subModel,
    thinkingEffort: patch.thinkingEffort !== undefined ? normalizeThinkingEffort(patch.thinkingEffort) : prev.thinkingEffort,
    detectedModels: patch.detectedModels !== undefined ? normalizeDetectedModels(patch.detectedModels) : prev.detectedModels,
    modelDetails: patch.modelDetails !== undefined ? normalizeModelDetails(patch.modelDetails) : prev.modelDetails,
    detectedThinkingLevels: patch.detectedThinkingLevels !== undefined ? normalizeDetectedThinkingLevels(patch.detectedThinkingLevels) : prev.detectedThinkingLevels,
    currentModel: patch.currentModel !== undefined ? normalizeSubModel(patch.currentModel) : prev.currentModel,
    currentThinkingLevel: patch.currentThinkingLevel !== undefined ? normalizeSubModel(patch.currentThinkingLevel) : prev.currentThinkingLevel,
    detectedAt: patch.detectedAt !== undefined ? (typeof patch.detectedAt === 'string' ? patch.detectedAt : null) : prev.detectedAt,
    hasThinkingToggle: patch.hasThinkingToggle !== undefined ? (typeof patch.hasThinkingToggle === 'boolean' ? patch.hasThinkingToggle : null) : prev.hasThinkingToggle,
    hasThinkingSubmenu: patch.hasThinkingSubmenu !== undefined ? (typeof patch.hasThinkingSubmenu === 'boolean' ? patch.hasThinkingSubmenu : null) : prev.hasThinkingSubmenu,
  };
  store.sites[key] = next;
  writeControlsStore(storePath, store);
  return next;
}

function buildSiteControlView(storePath, site, sessionOverride = null) {
  const id = normalizeSiteId(site?.id || site);
  const profile = getSiteControlProfile(site);
  const saved = getSiteControl(storePath, id);
  const effectiveSubModel = sessionOverride && sessionOverride.subModel !== undefined
    ? normalizeSubModel(sessionOverride.subModel)
    : saved.subModel;
  const effectiveThinkingEffort = sessionOverride && sessionOverride.thinkingEffort !== undefined
    ? normalizeThinkingEffort(sessionOverride.thinkingEffort)
    : saved.thinkingEffort;

  // Once real models are detected from the user's logged-in page, DO NOT pollute
  // the list with stale hardcoded preset names (e.g. Chinese 快速/思考/Pro on an
  // English Gemini Auto/Helium/Neon account). Fall back to suggestedModels only
  // before live detection has run.
  const baseModels = saved.detectedModels.length > 0
    ? saved.detectedModels
    : profile.suggestedModels;

  const mergedModels = normalizeDetectedModels([
    ...baseModels,
    ...(effectiveSubModel ? [effectiveSubModel] : []),
  ]);

  const thinkingOptions = buildThinkingOptionsForSite(profile, saved);
  const siteName = (typeof site === 'object' && site?.name) || profile.name;

  let hintZh = profile.hintZh;
  let hintEn = profile.hintEn;
  if (saved.hasThinkingSubmenu && saved.detectedThinkingLevels.length > 0) {
    hintZh = `自动切换 ${siteName} 思考强度（${saved.detectedThinkingLevels.join(' / ')}）`;
    hintEn = `Switches ${siteName} Thinking level (${saved.detectedThinkingLevels.join(' / ')})`;
  } else if (saved.hasThinkingToggle === true) {
    hintZh = `自动切换 ${siteName} 页面深度思考开关`;
    hintEn = `Toggles ${siteName} page thinking switch`;
  }

  return {
    siteId: id,
    siteName,
    thinkingMode: saved.hasThinkingSubmenu ? 'submenu' : (saved.hasThinkingToggle ? 'toggle' : profile.thinkingMode),
    hintZh,
    hintEn,
    subModel: effectiveSubModel,
    thinkingEffort: effectiveThinkingEffort,
    defaultSubModel: saved.subModel,
    defaultThinkingEffort: saved.thinkingEffort,
    detectedModels: saved.detectedModels,
    modelDetails: saved.modelDetails,
    detectedThinkingLevels: saved.detectedThinkingLevels,
    currentModel: saved.currentModel,
    currentThinkingLevel: saved.currentThinkingLevel,
    suggestedModels: [...profile.suggestedModels],
    availableModels: mergedModels,
    thinkingOptions,
    detectedAt: saved.detectedAt,
    hasThinkingToggle: saved.hasThinkingToggle,
    hasThinkingSubmenu: saved.hasThinkingSubmenu,
  };
}

function expandTargetCandidates(target, profile, modelDetails = []) {
  const clean = normalizeSubModel(target);
  if (!clean) return [];
  const out = [clean];
  const low = clean.toLowerCase();
  const aliases = profile?.modelAliases || {};
  for (const [key, list] of Object.entries(aliases)) {
    if (key.toLowerCase() === low || (Array.isArray(list) && list.some((a) => a.toLowerCase() === low))) {
      out.push(key, ...(Array.isArray(list) ? list : []));
    }
  }
  if (Array.isArray(modelDetails)) {
    for (const detail of modelDetails) {
      if (!detail || typeof detail !== 'object') continue;
      const dl = String(detail.label || '').trim();
      const ds = String(detail.subtitle || '').trim();
      if ((dl && dl.toLowerCase() === low) || (ds && ds.toLowerCase() === low)) {
        if (dl) out.push(dl);
        if (ds) out.push(ds);
      }
    }
  }
  return [...new Set(out.map((s) => s.trim()).filter(Boolean))];
}

function resolveDesiredControls(site, requested = {}) {
  const profile = getSiteControlProfile(site);
  const subModel = normalizeSubModel(requested.subModel);
  const thinkingEffort = normalizeThinkingEffort(requested.thinkingEffort);
  const modelDetails = Array.isArray(requested.modelDetails) ? requested.modelDetails : [];

  const modelCandidates = subModel ? expandTargetCandidates(subModel, profile, modelDetails) : [];
  const fallbackModelCandidates = !subModel && thinkingEffort && Array.isArray(profile.effortAliases?.[thinkingEffort])
    ? [...profile.effortAliases[thinkingEffort]]
    : [];

  const thinkingLevelCandidates = thinkingEffort
    ? [...(THINKING_LEVEL_CANDIDATES[thinkingEffort] || [])]
    : [];

  let desiredThinkingToggle = null;
  if (thinkingEffort) {
    if (profile.thinkingMode === 'toggle' || profile.thinkingMode === 'hybrid') {
      desiredThinkingToggle = thinkingEffort !== 'off';
    }
  }

  return {
    profile,
    subModel,
    thinkingEffort,
    modelCandidates,
    fallbackModelCandidates,
    thinkingLevelCandidates,
    desiredThinkingToggle,
    hasWork: modelCandidates.length > 0 || fallbackModelCandidates.length > 0 || thinkingLevelCandidates.length > 0 || desiredThinkingToggle !== null,
  };
}

function matchOptionIndex(options, candidates) {
  const opts = Array.isArray(options) ? options : [];
  const cands = Array.isArray(candidates) ? candidates.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean) : [];
  if (opts.length === 0 || cands.length === 0) return -1;

  for (const cand of cands) {
    const idx = opts.findIndex((o) => String(o?.label || '').trim().toLowerCase() === cand);
    if (idx !== -1) return idx;
  }
  for (const cand of cands) {
    const idx = opts.findIndex((o) => String(o?.subtitle || '').trim().toLowerCase() === cand);
    if (idx !== -1) return idx;
  }
  for (const cand of cands) {
    const idx = opts.findIndex((o) => {
      const lbl = String(o?.label || '').trim().toLowerCase();
      return lbl.startsWith(cand + ' ') || lbl.endsWith(' ' + cand) || lbl.includes(cand);
    });
    if (idx !== -1) return idx;
  }
  for (const cand of cands) {
    const idx = opts.findIndex((o) => String(o?.fullText || '').trim().toLowerCase().includes(cand));
    if (idx !== -1) return idx;
  }
  return -1;
}

function formatWebLlmChipSuffix({ subModel = '', thinkingEffort = '', thinkingOptions = null, zh = true } = {}) {
  const model = normalizeSubModel(subModel);
  const effort = normalizeThinkingEffort(thinkingEffort);
  const opts = Array.isArray(thinkingOptions) && thinkingOptions.length > 0
    ? thinkingOptions
    : [...DEFAULT_THINKING_OPTIONS, ...SUBMENU_THINKING_OPTIONS_FALLBACK];
  const meta = effort ? opts.find((o) => o.value === effort) : null;
  const effortLabel = meta ? (meta.rawLevel || (zh ? meta.labelZh : meta.labelEn)) : effort;
  if (model && effortLabel && model.toLowerCase() !== effortLabel.toLowerCase()) {
    return `${model} · ${effortLabel}`;
  }
  return model || effortLabel || '';
}

// ---------------------------------------------------------------------------
// In-page CDP runtime helpers (pure browser JS, Trusted Types safe)
// ---------------------------------------------------------------------------

const IN_PAGE_CONTROL_HELPERS = `
  function vis(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) return false;
    return true;
  }
  function cleanText(el) {
    if (!el) return '';
    var raw = (el.innerText != null ? el.innerText : el.textContent || '');
    return String(raw).replace(/\\r/g, '').trim();
  }
  function firstLine(str) {
    var lines = String(str || '').split('\\n').map(function (s) { return s.trim(); }).filter(Boolean);
    return lines[0] || '';
  }
  function btnLabel(el) {
    if (!el) return '';
    return [
      el.getAttribute && el.getAttribute('aria-label'),
      el.getAttribute && el.getAttribute('title'),
      firstLine(cleanText(el))
    ].filter(Boolean).join(' ').trim();
  }
  function isDisabled(el) {
    if (!el) return true;
    return !!(el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('data-disabled') === 'true');
  }
  function isLockedOrUpsell(el) {
    if (!el) return true;
    var modeId = String((el.getAttribute && (el.getAttribute('data-mode-id') || el.getAttribute('data-test-id'))) || '');
    if (/upsell/i.test(modeId)) return true;
    if (el.querySelector) {
      var lock = el.querySelector('[fonticon="lock"], [data-mat-icon-name="lock"], [aria-label*="lock" i], [aria-label*="upgrade" i], [aria-label*="锁定" i]');
      if (lock) return true;
    }
    return false;
  }
  var IGNORE_ITEM_RE = /^(?:升级|订阅|upgrade|get plus|get pro|get ultra|设置|settings|退出|sign out|log out|帮助|help|更多模型|more models|legacy models|临时聊天|temporary chat)$/i;
  var AVOID_TRIGGER_RE = /(?:发送|send|停止|stop|上传|upload|附件|attach|麦克风|voice|mic|登录|sign in|log in|新对话|new chat|设置|settings|历史|history|复制|copy|删除|delete|分享|share)/i;
  var THINKING_SUBMENU_RE = /(?:thinking\\s*level|thinking\\s*effort|reasoning\\s*effort|思考强度|思考级别|思考深度|推理强度)/i;
  var DESCRIPTION_SUBLABEL_RE = /(?:adapts\\s+to|answers|fast\\s+and|balanced|thorough|everyday|complex|help\\s+with|best\\s+for|thinks\\s+longer|smart,|great\\s+for|日常|擅长|适合|回答|快速响应|深度推理|复杂任务|自动选择)/i;
  var CATEGORY_HEADING_RE = /(?:everyday\\s+help|deeper\\s+analysis|code\\s*&\\s*complex|complex\\s+work|quick\\s+answers|fast\\s+help|日常协助|深度分析|编程与复杂)/i;

  function isThinkingSubmenuTrigger(el) {
    if (!el) return false;
    var val = String((el.getAttribute && el.getAttribute('value')) || '').toLowerCase();
    if (val === 'thinking_level' || val === 'thinking_effort' || val === 'reasoning_effort') return true;
    var expandable = (el.classList && el.classList.contains('expandable'))
      || (el.getAttribute && el.getAttribute('aria-expanded') !== null)
      || (el.getAttribute && el.getAttribute('aria-haspopup') === 'menu');
    if (!expandable) return false;
    var lbl = firstLine(cleanText(el));
    return THINKING_SUBMENU_RE.test(lbl);
  }

  function extractItemLabels(el) {
    var labelEl = el.querySelector && el.querySelector('.label-container .label, .label');
    var subEl = el.querySelector && el.querySelector('.label-container .sublabel, .sublabel');
    var full = cleanText(el);
    var lines = full.split('\\n').map(function (s) { return s.trim(); }).filter(Boolean);
    var primary = labelEl ? firstLine(cleanText(labelEl)) : (lines[0] || '');
    var secondary = subEl ? firstLine(cleanText(subEl)) : (lines[1] || '');
    if (secondary && secondary.toLowerCase() === primary.toLowerCase()) secondary = '';
    if (primary && secondary) {
      var secWords = secondary.split(/\\s+/).filter(Boolean).length;
      var secLooksLikeModel = secondary.length <= 24 && secWords <= 3 && !DESCRIPTION_SUBLABEL_RE.test(secondary) && !/[.!?,。！？，]/.test(secondary);
      var priLooksLikeCategory = CATEGORY_HEADING_RE.test(primary) || (primary.length > secondary.length + 4 && /\\s|&/.test(primary));
      if (secLooksLikeModel && priLooksLikeCategory) {
        return { label: secondary, subtitle: primary, fullText: full.slice(0, 180) };
      }
    }
    return { label: primary, subtitle: secondary, fullText: full.slice(0, 180) };
  }

  function readTriggerState(el) {
    if (!el) return { currentModel: '', currentThinkingLevel: '' };
    var primary = el.querySelector && el.querySelector('.picker-primary-text');
    var secondary = el.querySelector && el.querySelector('.picker-secondary-text');
    if (primary) {
      var p = cleanText(primary);
      var s = secondary ? cleanText(secondary) : '';
      var LEVEL_RE = /^(?:low|medium|high|max|light|standard|extended|heavy|off|低|中|高|轻度|标准|深度|强力|关闭)$/i;
      if (/^gemini$/i.test(p) && s && !LEVEL_RE.test(s)) {
        return { currentModel: s, currentThinkingLevel: '' };
      }
      return {
        currentModel: p,
        currentThinkingLevel: LEVEL_RE.test(s) ? s : ''
      };
    }
    return { currentModel: firstLine(cleanText(el)), currentThinkingLevel: '' };
  }

  function findModelTrigger(profile) {
    var sels = profile.modelTriggerSelectors || [];
    var textRe = profile.modelTriggerTextPattern ? new RegExp(profile.modelTriggerTextPattern, 'i') : null;
    for (var i = 0; i < sels.length; i++) {
      var list = [];
      try { list = document.querySelectorAll(sels[i]); } catch (e) {}
      for (var j = 0; j < list.length; j++) {
        var el = list[j];
        if (!vis(el) || isDisabled(el)) continue;
        var lbl = btnLabel(el);
        if (!lbl || lbl.length > 80 || AVOID_TRIGGER_RE.test(lbl)) continue;
        if (!textRe || textRe.test(lbl) || sels[i].indexOf('model') >= 0 || sels[i].indexOf('bard-mode') >= 0 || sels[i].indexOf('input-area-switch') >= 0) {
          return el;
        }
      }
    }
    if (textRe) {
      var btns = document.querySelectorAll('button, [role="button"]');
      for (var k = 0; k < btns.length; k++) {
        var b = btns[k];
        if (!vis(b) || isDisabled(b)) continue;
        var bl = btnLabel(b);
        if (!bl || bl.length > 60 || AVOID_TRIGGER_RE.test(bl)) continue;
        var hasPopup = b.getAttribute('aria-haspopup');
        if ((hasPopup === 'menu' || hasPopup === 'listbox' || hasPopup === 'true') && textRe.test(bl)) {
          return b;
        }
      }
    }
    return null;
  }

  function findThinkingToggle(profile) {
    if (!profile.thinkingTogglePattern) return null;
    var re = new RegExp(profile.thinkingTogglePattern, 'i');
    var btns = document.querySelectorAll('button, [role="button"], [role="switch"], [role="checkbox"]');
    for (var i = 0; i < btns.length; i++) {
      var el = btns[i];
      if (!vis(el) || isDisabled(el)) continue;
      var lbl = btnLabel(el);
      if (!lbl || lbl.length > 48) continue;
      if (re.test(lbl)) return el;
    }
    return null;
  }

  function findThinkingSubmenuTrigger(profile) {
    var sels = (profile.thinkingSubmenuSelectors || []).concat([
      'gem-menu-item[value="thinking_level"]',
      'gem-menu-item.expandable',
      '[role="menuitem"][aria-expanded]',
      '[role="menuitem"][aria-haspopup="menu"]'
    ]);
    var seen = new Set();
    for (var i = 0; i < sels.length; i++) {
      var list = [];
      try { list = document.querySelectorAll(sels[i]); } catch (e) {}
      for (var j = 0; j < list.length; j++) {
        var el = list[j];
        if (seen.has(el) || !vis(el) || isDisabled(el)) continue;
        seen.add(el);
        if (isThinkingSubmenuTrigger(el)) return el;
      }
    }
    return null;
  }

  function isToggleActive(el) {
    if (!el) return false;
    var ap = el.getAttribute('aria-pressed');
    if (ap === 'true') return true;
    if (ap === 'false') return false;
    var ac = el.getAttribute('aria-checked');
    if (ac === 'true') return true;
    if (ac === 'false') return false;
    var ds = String(el.getAttribute('data-state') || '').toLowerCase();
    if (ds === 'on' || ds === 'checked' || ds === 'active' || ds === 'open') return true;
    if (ds === 'off' || ds === 'unchecked' || ds === 'inactive') return false;
    var cls = String(el.className || '').toLowerCase();
    if (/(?:^|[\\s_-])(?:selected|active|checked|enabled|toggled|pressed)(?:$|[\\s_-])/.test(cls)) return true;
    var da = el.getAttribute('data-active') || el.getAttribute('data-selected');
    if (da === 'true' || da === '1') return true;
    return false;
  }

  function isItemSelected(el) {
    if (!el) return false;
    if (el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true' || el.getAttribute('data-active') === 'true') return true;
    var cls = String(el.className || '').toLowerCase();
    return /(?:^|\\s)(?:selected|active)(?:$|\\s)/.test(cls);
  }

  function collectModelMenuItems(profile, triggerEl) {
    var sels = profile.menuItemSelectors || ['[role="menuitemradio"]', '[role="menuitem"]', '[role="option"]'];
    var raw = [];
    var seenEl = new Set();
    for (var i = 0; i < sels.length; i++) {
      var list = [];
      try { list = document.querySelectorAll(sels[i]); } catch (e) {}
      for (var j = 0; j < list.length; j++) {
        var el = list[j];
        if (seenEl.has(el) || !vis(el)) continue;
        seenEl.add(el);
        if (triggerEl && el === triggerEl) continue;
        if (el.closest && (el.closest('.expand-content') || el.closest('bard-mode-switcher'))) continue;
        if (isThinkingSubmenuTrigger(el)) continue;
        if (isLockedOrUpsell(el)) continue;
        var parsed = extractItemLabels(el);
        if (!parsed.label || parsed.label.length > 64 || IGNORE_ITEM_RE.test(parsed.label)) continue;
        raw.push({
          el: el,
          label: parsed.label,
          subtitle: parsed.subtitle,
          modeId: String((el.getAttribute && el.getAttribute('data-mode-id')) || ''),
          fullText: parsed.fullText,
          selected: isItemSelected(el),
          disabled: isDisabled(el)
        });
      }
    }
    return raw;
  }

  function collectThinkingSubmenuItems(submenuTrigger) {
    var containers = [];
    if (submenuTrigger) {
      var inside = submenuTrigger.querySelector && submenuTrigger.querySelector('.expand-content');
      if (inside) containers.push(inside);
      if (submenuTrigger.parentElement) {
        var sib = submenuTrigger.parentElement.querySelector('.expand-content');
        if (sib && containers.indexOf(sib) < 0) containers.push(sib);
      }
      containers.push(submenuTrigger);
    }
    var raw = [];
    var seenEl = new Set();
    for (var c = 0; c < containers.length; c++) {
      var list = containers[c].querySelectorAll ? containers[c].querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menuitemradio"], [role="option"], [role="radio"]') : [];
      for (var j = 0; j < list.length; j++) {
        var el = list[j];
        if (el === submenuTrigger || seenEl.has(el) || !vis(el)) continue;
        seenEl.add(el);
        var full = cleanText(el);
        var labelEl = el.querySelector && el.querySelector('.label-container .label, .label');
        var label = labelEl ? firstLine(cleanText(labelEl)) : firstLine(full);
        if (!label || label.length > 48) continue;
        raw.push({
          el: el,
          label: label,
          fullText: full.slice(0, 140),
          selected: isItemSelected(el),
          disabled: isDisabled(el)
        });
      }
      if (raw.length > 0) break;
    }
    return raw;
  }

  function dismissMenus() {
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    } catch (e) {}
  }

  function isMenuOpen(profile, triggerEl) {
    return collectModelMenuItems(profile, triggerEl).length > 0 || !!findThinkingSubmenuTrigger(profile);
  }
`;

function buildInspectControlsScript(profile) {
  const payload = JSON.stringify({
    modelTriggerSelectors: profile.modelTriggerSelectors || [],
    modelTriggerTextPattern: profile.modelTriggerTextPattern || '',
    menuItemSelectors: profile.menuItemSelectors || [],
    thinkingSubmenuSelectors: profile.thinkingSubmenuSelectors || [],
    thinkingTogglePattern: profile.thinkingTogglePattern || '',
  });
  return `(async function () {
    var profile = ${payload};
    ${IN_PAGE_CONTROL_HELPERS}
    var thinkingBtn = findThinkingToggle(profile);
    var hasThinkingToggle = !!thinkingBtn;
    var thinkingActive = thinkingBtn ? isToggleActive(thinkingBtn) : null;
    var trigger = findModelTrigger(profile);
    var triggerState = readTriggerState(trigger);
    var currentModel = triggerState.currentModel;
    var currentThinkingLevel = triggerState.currentThinkingLevel;
    var models = [];
    var modelDetails = [];
    var hasThinkingSubmenu = false;
    var thinkingLevels = [];

    if (trigger) {
      var wasOpen = isMenuOpen(profile, trigger);
      if (!wasOpen) {
        try { trigger.click(); } catch (e) {}
        await new Promise(function (r) { setTimeout(r, 360); });
      }
      var items = collectModelMenuItems(profile, trigger);
      var seen = {};
      for (var i = 0; i < items.length; i++) {
        var lbl = items[i].label;
        if (!lbl || seen[lbl.toLowerCase()] || items[i].disabled) continue;
        seen[lbl.toLowerCase()] = true;
        models.push(lbl);
        modelDetails.push({ label: lbl, subtitle: items[i].subtitle || '', modeId: items[i].modeId || '' });
        if (items[i].selected && !currentModel) currentModel = lbl;
      }

      var subTrigger = findThinkingSubmenuTrigger(profile);
      if (subTrigger) {
        hasThinkingSubmenu = true;
        if (subTrigger.getAttribute('aria-expanded') !== 'true') {
          try { subTrigger.click(); } catch (e) {}
          await new Promise(function (r) { setTimeout(r, 320); });
        }
        var levelItems = collectThinkingSubmenuItems(subTrigger);
        var seenLvl = {};
        for (var k = 0; k < levelItems.length; k++) {
          var ll = levelItems[k].label;
          if (!ll || seenLvl[ll.toLowerCase()] || levelItems[k].disabled) continue;
          seenLvl[ll.toLowerCase()] = true;
          thinkingLevels.push(ll);
          if (levelItems[k].selected) currentThinkingLevel = ll;
        }
      }

      if (!wasOpen) {
        dismissMenus();
        await new Promise(function (r) { setTimeout(r, 120); });
        if (isMenuOpen(profile, trigger)) {
          dismissMenus();
          await new Promise(function (r) { setTimeout(r, 120); });
        }
      }
    }

    return {
      ok: true,
      currentModel: currentModel,
      currentThinkingLevel: currentThinkingLevel,
      models: models,
      modelDetails: modelDetails,
      hasModelPicker: !!trigger,
      hasThinkingSubmenu: hasThinkingSubmenu,
      thinkingLevels: thinkingLevels,
      hasThinkingToggle: hasThinkingToggle,
      thinkingActive: thinkingActive
    };
  })()`;
}

function buildApplyControlsScript(profile, desired) {
  const payload = JSON.stringify({
    modelTriggerSelectors: profile.modelTriggerSelectors || [],
    modelTriggerTextPattern: profile.modelTriggerTextPattern || '',
    menuItemSelectors: profile.menuItemSelectors || [],
    thinkingSubmenuSelectors: profile.thinkingSubmenuSelectors || [],
    thinkingTogglePattern: profile.thinkingTogglePattern || '',
    modelCandidates: desired.modelCandidates || [],
    fallbackModelCandidates: desired.fallbackModelCandidates || [],
    thinkingLevelCandidates: desired.thinkingLevelCandidates || [],
    desiredThinkingToggle: desired.desiredThinkingToggle,
  });
  return `(async function () {
    var cfg = ${payload};
    ${IN_PAGE_CONTROL_HELPERS}
    var result = {
      ok: true,
      modelMatched: false,
      modelChanged: false,
      appliedModel: '',
      thinkingMatched: false,
      thinkingChanged: false,
      appliedThinkingLevel: '',
      thinkingActive: null,
      currentModel: '',
      currentThinkingLevel: '',
      notes: []
    };

    function matchesAny(text, cands) {
      var low = String(text || '').trim().toLowerCase();
      if (!low) return false;
      for (var i = 0; i < cands.length; i++) {
        var c = String(cands[i] || '').trim().toLowerCase();
        if (!c) continue;
        if (low === c || low.indexOf(c) >= 0) return true;
      }
      return false;
    }

    function pickBestItem(items, cands) {
      var lowered = cands.map(function (c) { return String(c || '').trim().toLowerCase(); }).filter(Boolean);
      for (var i = 0; i < lowered.length; i++) {
        for (var j = 0; j < items.length; j++) {
          if (!items[j].disabled && items[j].label.toLowerCase() === lowered[i]) return items[j];
        }
      }
      for (var i1 = 0; i1 < lowered.length; i1++) {
        for (var j1 = 0; j1 < items.length; j1++) {
          if (!items[j1].disabled && items[j1].subtitle && items[j1].subtitle.toLowerCase() === lowered[i1]) return items[j1];
        }
      }
      for (var i2 = 0; i2 < lowered.length; i2++) {
        for (var j2 = 0; j2 < items.length; j2++) {
          if (!items[j2].disabled && items[j2].label.toLowerCase().indexOf(lowered[i2]) >= 0) return items[j2];
        }
      }
      for (var i3 = 0; i3 < lowered.length; i3++) {
        for (var j3 = 0; j3 < items.length; j3++) {
          if (!items[j3].disabled && items[j3].fullText.toLowerCase().indexOf(lowered[i3]) >= 0) return items[j3];
        }
      }
      return null;
    }

    async function ensureMenuOpen(triggerEl) {
      if (isMenuOpen(cfg, triggerEl)) return true;
      try { triggerEl.click(); } catch (e) {}
      await new Promise(function (r) { setTimeout(r, 360); });
      return isMenuOpen(cfg, triggerEl);
    }

    async function closeMenusCleanly(triggerEl) {
      if (!isMenuOpen(cfg, triggerEl)) return;
      dismissMenus();
      await new Promise(function (r) { setTimeout(r, 120); });
      if (isMenuOpen(cfg, triggerEl)) {
        dismissMenus();
        await new Promise(function (r) { setTimeout(r, 120); });
      }
    }

    var trigger = findModelTrigger(cfg);

    // Step 1: Switch sub-model if requested.
    if (cfg.modelCandidates && cfg.modelCandidates.length > 0) {
      if (!trigger) {
        result.notes.push('未在当前网页找到模型切换控件，已沿用网页当前模型');
      } else {
        var initState = readTriggerState(trigger);
        if (matchesAny(initState.currentModel, cfg.modelCandidates)) {
          result.modelMatched = true;
          result.appliedModel = initState.currentModel;
        } else {
          await ensureMenuOpen(trigger);
          var items = collectModelMenuItems(cfg, trigger);
          var hit = pickBestItem(items, cfg.modelCandidates);
          if (hit) {
            if (hit.selected) {
              result.modelMatched = true;
              result.appliedModel = hit.label;
            } else {
              try { hit.el.click(); } catch (e) {}
              await new Promise(function (r) { setTimeout(r, 350); });
              result.modelMatched = true;
              result.modelChanged = true;
              result.appliedModel = hit.label;
            }
          } else {
            await closeMenusCleanly(trigger);
            result.notes.push('网页模型菜单中未找到「' + cfg.modelCandidates[0] + '」，已沿用网页当前模型');
          }
        }
      }
    }

    // Step 2: Switch Thinking level submenu (e.g. Gemini Thinking level: Low / Medium / High)
    // or standalone Thinking toggle (e.g. DeepSeek R1 / Claude Extended thinking), or fallback mode picker.
    if ((cfg.thinkingLevelCandidates && cfg.thinkingLevelCandidates.length > 0) || typeof cfg.desiredThinkingToggle === 'boolean') {
      var handledThinking = false;

      // 2a. Check standalone Thinking toggle first (DeepSeek / Claude / Doubao / Kimi / Qwen).
      if (typeof cfg.desiredThinkingToggle === 'boolean') {
        var toggle = findThinkingToggle(cfg);
        if (toggle) {
          var curActive = isToggleActive(toggle);
          result.thinkingMatched = true;
          result.thinkingActive = curActive;
          handledThinking = true;
          if (curActive !== cfg.desiredThinkingToggle) {
            try { toggle.click(); } catch (e) {}
            await new Promise(function (r) { setTimeout(r, 240); });
            result.thinkingChanged = true;
            result.thinkingActive = isToggleActive(toggle);
          }
        }
      }

      // 2b. Check Thinking level expandable submenu inside the model picker (Gemini LM redesign).
      if (!handledThinking && cfg.thinkingLevelCandidates && cfg.thinkingLevelCandidates.length > 0) {
        trigger = findModelTrigger(cfg) || trigger;
        if (trigger) {
          var stNow = readTriggerState(trigger);
          if (stNow.currentThinkingLevel && matchesAny(stNow.currentThinkingLevel, cfg.thinkingLevelCandidates)) {
            result.thinkingMatched = true;
            result.appliedThinkingLevel = stNow.currentThinkingLevel;
            handledThinking = true;
          } else {
            await ensureMenuOpen(trigger);
            var subTrigger = findThinkingSubmenuTrigger(cfg);
            if (subTrigger) {
              if (subTrigger.getAttribute('aria-expanded') !== 'true') {
                try { subTrigger.click(); } catch (e) {}
                await new Promise(function (r) { setTimeout(r, 320); });
              }
              var levelItems = collectThinkingSubmenuItems(subTrigger);
              var lvlHit = pickBestItem(levelItems, cfg.thinkingLevelCandidates);
              if (lvlHit) {
                handledThinking = true;
                result.thinkingMatched = true;
                result.appliedThinkingLevel = lvlHit.label;
                if (!lvlHit.selected) {
                  try { lvlHit.el.click(); } catch (e) {}
                  await new Promise(function (r) { setTimeout(r, 350); });
                  result.thinkingChanged = true;
                }
              } else {
                result.notes.push('思考强度菜单中未找到匹配档位，已沿用网页当前设置');
                handledThinking = true;
              }
            } else if (!result.modelMatched && cfg.fallbackModelCandidates && cfg.fallbackModelCandidates.length > 0) {
              // 2c. Classic model-driven site (e.g. Gemini without Thinking level submenu): map effort to mode item.
              var fbItems = collectModelMenuItems(cfg, trigger);
              var fbHit = pickBestItem(fbItems, cfg.fallbackModelCandidates);
              if (fbHit) {
                handledThinking = true;
                result.modelMatched = true;
                result.thinkingMatched = true;
                result.appliedModel = fbHit.label;
                if (!fbHit.selected) {
                  try { fbHit.el.click(); } catch (e) {}
                  await new Promise(function (r) { setTimeout(r, 350); });
                  result.modelChanged = true;
                }
              }
            }
          }
        }
      }

      await closeMenusCleanly(trigger);

      if (!handledThinking && !result.modelMatched) {
        result.notes.push('未在当前网页找到思考强度或深度思考开关，已沿用网页当前设置');
      }
    } else {
      await closeMenusCleanly(trigger);
    }

    var finalTrigger = findModelTrigger(cfg) || trigger;
    var finalState = readTriggerState(finalTrigger);
    result.currentModel = finalState.currentModel || result.appliedModel;
    result.currentThinkingLevel = finalState.currentThinkingLevel || result.appliedThinkingLevel;
    return result;
  })()`;
}

async function inspectPageControls(page, site) {
  const profile = getSiteControlProfile(site);
  const script = buildInspectControlsScript(profile);
  const res = await page.evaluate(script);
  return {
    ok: Boolean(res?.ok),
    siteId: normalizeSiteId(site?.id || profile.id),
    currentModel: normalizeSubModel(res?.currentModel),
    currentThinkingLevel: normalizeSubModel(res?.currentThinkingLevel),
    models: normalizeDetectedModels(res?.models),
    modelDetails: normalizeModelDetails(res?.modelDetails),
    hasModelPicker: Boolean(res?.hasModelPicker),
    hasThinkingSubmenu: Boolean(res?.hasThinkingSubmenu),
    thinkingLevels: normalizeDetectedThinkingLevels(res?.thinkingLevels),
    hasThinkingToggle: typeof res?.hasThinkingToggle === 'boolean' ? res.hasThinkingToggle : false,
    thinkingActive: typeof res?.thinkingActive === 'boolean' ? res.thinkingActive : null,
  };
}

async function applyPageControls(page, site, requested = {}) {
  const desired = resolveDesiredControls(site, requested);
  if (!desired.hasWork) {
    return { ok: true, skipped: true, notes: [] };
  }
  try {
    const script = buildApplyControlsScript(desired.profile, desired);
    const res = await page.evaluate(script);
    const notes = Array.isArray(res?.notes) ? res.notes.filter(Boolean) : [];
    if (res?.thinkingChanged && res?.appliedThinkingLevel) {
      notes.unshift(`已切换思考强度：${res.appliedThinkingLevel}`);
    } else if (res?.thinkingChanged && typeof desired.desiredThinkingToggle === 'boolean') {
      notes.unshift(desired.desiredThinkingToggle ? '已开启网页深度思考' : '已关闭网页深度思考');
    }
    if (res?.modelChanged && res?.appliedModel) {
      notes.unshift(`已切换网页模型：${res.appliedModel}`);
    }
    return {
      ok: Boolean(res?.ok),
      skipped: false,
      modelMatched: Boolean(res?.modelMatched),
      modelChanged: Boolean(res?.modelChanged),
      appliedModel: normalizeSubModel(res?.appliedModel),
      thinkingMatched: Boolean(res?.thinkingMatched),
      thinkingChanged: Boolean(res?.thinkingChanged),
      appliedThinkingLevel: normalizeSubModel(res?.appliedThinkingLevel),
      thinkingActive: typeof res?.thinkingActive === 'boolean' ? res.thinkingActive : null,
      currentModel: normalizeSubModel(res?.currentModel),
      currentThinkingLevel: normalizeSubModel(res?.currentThinkingLevel),
      notes,
    };
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      notes: [`网页模型/思考切换失败（已沿用当前网页设置）：${err?.message || err}`],
    };
  }
}

module.exports = {
  THINKING_EFFORT_VALUES,
  THINKING_EFFORT_OPTIONS,
  DEFAULT_THINKING_OPTIONS,
  TOGGLE_THINKING_OPTIONS,
  SUBMENU_THINKING_OPTIONS_FALLBACK,
  THINKING_LEVEL_CANDIDATES,
  SITE_CONTROL_PROFILES,
  GENERIC_PROFILE,
  getSiteControlProfile,
  normalizeThinkingEffort,
  normalizeSubModel,
  normalizeDetectedModels,
  normalizeModelDetails,
  normalizeDetectedThinkingLevels,
  mapDetectedLevelToEffort,
  buildThinkingOptionsForSite,
  controlsFilePath,
  readControlsStore,
  getSiteControl,
  saveSiteControl,
  buildSiteControlView,
  resolveDesiredControls,
  matchOptionIndex,
  formatWebLlmChipSuffix,
  buildInspectControlsScript,
  buildApplyControlsScript,
  inspectPageControls,
  applyPageControls,
};
