// Compact inline reasoning-effort formatting & localized picker helpers for the
// composer Model chip (`✦ gemini-4-neon · 高 ∨`) and always-visible Model popover
// effort strip (matching Antigravity's one-click speed/depth control).

const EFFORT_META = {
  '': {
    shortZh: '',
    shortEn: '',
    pillZh: '默认',
    pillEn: 'Default',
    descZh: '跟随模型默认推理策略',
    descEn: 'Follow model default reasoning depth',
  },
  low: {
    shortZh: '低',
    shortEn: 'Low',
    pillZh: '低',
    pillEn: 'Low',
    descZh: '最快响应，适合日常问答与简单修改',
    descEn: 'Fastest replies for quick Q&A and minor edits',
  },
  medium: {
    shortZh: '中',
    shortEn: 'Med',
    pillZh: '中',
    pillEn: 'Med',
    descZh: '速度与质量平衡（推荐日常使用）',
    descEn: 'Balanced speed and quality (recommended)',
  },
  high: {
    shortZh: '高',
    shortEn: 'High',
    pillZh: '高',
    pillEn: 'High',
    descZh: '深度推理，适合复杂架构与大型任务',
    descEn: 'Deep reasoning for complex engineering tasks',
  },
  xhigh: {
    shortZh: '极高',
    shortEn: 'XHigh',
    pillZh: '极高',
    pillEn: 'XHigh',
    descZh: '最长思考预算，首字等待会明显增加',
    descEn: 'Extended thinking budget (slower first token)',
  },
  max: {
    shortZh: '最大',
    shortEn: 'Max',
    pillZh: '最大',
    pillEn: 'Max',
    descZh: '最高推理上限，仅建议极复杂难题使用',
    descEn: 'Maximum reasoning ceiling for hardest tasks',
  },
};

export function normalizeEffortValue(effort) {
  const clean = String(effort || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(EFFORT_META, clean) ? clean : clean;
}

export function formatEffortShortLabel(effort, zh = true) {
  const key = normalizeEffortValue(effort);
  if (!key) return '';
  const meta = EFFORT_META[key];
  if (!meta) return key;
  return zh ? meta.shortZh : meta.shortEn;
}

export function formatModelButtonLabelWithEffort({ baseLabel, effort, showEffort = true, zh = true } = {}) {
  const base = String(baseLabel || '').trim();
  if (!base || !showEffort) return base;
  const tag = formatEffortShortLabel(effort, zh);
  return tag ? `${base} · ${tag}` : base;
}

export function localizeEffortOption(opt, zh = true) {
  const value = normalizeEffortValue(opt?.value);
  const meta = EFFORT_META[value];
  if (!meta) {
    return {
      value: opt?.value ?? '',
      label: opt?.label || String(opt?.value || ''),
      title: opt?.label || '',
    };
  }
  return {
    value: opt?.value ?? value,
    label: zh ? meta.pillZh : meta.pillEn,
    title: zh ? meta.descZh : meta.descEn,
  };
}
