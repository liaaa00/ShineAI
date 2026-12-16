'use strict';

const { validateCandidate, descriptions } = require('./memory-policy.cjs');

const ALLOWED_TYPES = new Set(['user', 'feedback', 'project', 'reference']);
const MAX_TITLE_LEN = 80;
const MAX_CONTENT_LEN = 2000;
const MIN_CONTENT_LEN = 2;
const MAX_TAGS = 12;
const MAX_TAG_LEN = 32;

function normalizeType(value, fallback = 'user') {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return ALLOWED_TYPES.has(key) ? key : fallback;
}

function normalizeTags(raw, { includeManual = false } = {}) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,，、;\n]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const cleaned = String(entry ?? '').trim().replace(/^#+/, '').slice(0, MAX_TAG_LEN);
    if (!cleaned || cleaned === 'pending-review' || cleaned === 'auto-captured') continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_TAGS) break;
  }
  if (includeManual && !seen.has('manual') && out.length < MAX_TAGS) {
    out.push('manual');
  }
  return out;
}

function deriveTitle(name, content) {
  const trimmed = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  if (trimmed) return trimmed.slice(0, MAX_TITLE_LEN);
  const firstLine = content.split(/\r?\n/).find((line) => line.trim()) || content;
  const compact = firstLine.trim().replace(/\s+/g, ' ');
  return compact.length > 28 ? `${compact.slice(0, 28)}…` : compact;
}

function normalizeProjectPath(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function checkManualText(text, fieldLabel) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed) {
    return { ok: false, error: fieldLabel === 'title' ? '标题不能为空' : '请输入要记住的内容' };
  }
  if (fieldLabel !== 'title' && trimmed.length < MIN_CONTENT_LEN) {
    return { ok: false, error: '内容过短，请写清楚想让 AI 记住的偏好、规则或背景' };
  }
  if (trimmed.length > (fieldLabel === 'title' ? MAX_TITLE_LEN : MAX_CONTENT_LEN)) {
    return {
      ok: false,
      error: fieldLabel === 'title'
        ? `标题请控制在 ${MAX_TITLE_LEN} 字以内`
        : `单条记忆请控制在 ${MAX_CONTENT_LEN} 字以内`
    };
  }
  const check = validateCandidate(trimmed, { explicitRemember: true, maxLength: MAX_CONTENT_LEN });
  if (!check.ok && check.reason === 'sensitive_content') {
    return { ok: false, error: descriptions.sensitive_content };
  }
  return { ok: true, value: trimmed };
}

function createManualMemory(service, input, serialize) {
  if (!service || typeof service.getMemoryStore !== 'function') {
    return { success: false, error: '记忆服务尚未初始化' };
  }
  const payload = input && typeof input === 'object' ? input : {};
  const contentCheck = checkManualText(payload.description ?? payload.content ?? payload.claim ?? '', 'content');
  if (!contentCheck.ok) {
    return { success: false, error: contentCheck.error };
  }
  const rawName = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (rawName) {
    const nameCheck = checkManualText(rawName, 'title');
    if (!nameCheck.ok) {
      return { success: false, error: nameCheck.error };
    }
  }
  const type = normalizeType(payload.type, 'user');
  const name = deriveTitle(rawName, contentCheck.value);
  const tags = normalizeTags(payload.tags, { includeManual: true });
  const projectPath = normalizeProjectPath(payload.projectPath);
  const pinned = Boolean(payload.pinned);

  const store = service.getMemoryStore();
  if (!store || typeof store.upsertMemory !== 'function') {
    return { success: false, error: '记忆存储不可用' };
  }

  const record = {
    type,
    name,
    description: contentCheck.value,
    claim: contentCheck.value,
    tags,
    projectPath,
    status: 'active',
    archived: false,
    trustTier: pinned ? 'pinned' : 'active',
    pinned,
    confidence: 'high',
    source: 'user',
    confirmed: true
  };
  if (type === 'feedback') {
    record.rule = name;
  } else if (type === 'project' && projectPath) {
    record.path = projectPath;
  } else if (type === 'reference') {
    record.systemName = name;
    record.summary = contentCheck.value;
  }

  try {
    const result = store.upsertMemory(record);
    if (store.loader && typeof store.loader.loadTiers === 'function') {
      store.loader.loadTiers();
    }
    const saved = result && result.memory ? result.memory : null;
    if (!saved || !saved.id) {
      return { success: false, error: '保存记忆失败，请稍后重试' };
    }
    return {
      success: true,
      action: result.action || 'inserted',
      memory: typeof serialize === 'function' ? serialize(saved) : saved
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error && err.message ? err.message : '保存记忆失败，请稍后重试'
    };
  }
}

function updateManualMemory(service, memoryId, input, serialize) {
  if (!service || typeof service.getMemoryStore !== 'function') {
    return { success: false, error: '记忆服务尚未初始化' };
  }
  const id = typeof memoryId === 'string' ? memoryId.trim() : '';
  if (!id) {
    return { success: false, error: '缺少记忆 ID' };
  }
  const store = service.getMemoryStore();
  const existing = store && typeof store.get === 'function' ? store.get(id) : null;
  if (!existing) {
    return { success: false, error: '未找到要编辑的记忆' };
  }

  const payload = input && typeof input === 'object' ? input : {};
  const patch = {};
  const nextMetadata = existing.metadata && typeof existing.metadata === 'object'
    ? { ...existing.metadata }
    : {};

  if (payload.description !== undefined || payload.content !== undefined || payload.claim !== undefined) {
    const contentCheck = checkManualText(payload.description ?? payload.content ?? payload.claim ?? '', 'content');
    if (!contentCheck.ok) {
      return { success: false, error: contentCheck.error };
    }
    patch.description = contentCheck.value;
    patch.claim = contentCheck.value;
    nextMetadata.claim = contentCheck.value;
    if (existing.type === 'reference') {
      patch.summary = contentCheck.value;
    }
  }

  if (payload.name !== undefined) {
    const rawName = String(payload.name ?? '').trim();
    const fallbackContent = patch.description || existing.description || existing.name || '';
    if (rawName) {
      const nameCheck = checkManualText(rawName, 'title');
      if (!nameCheck.ok) {
        return { success: false, error: nameCheck.error };
      }
      patch.name = deriveTitle(rawName, fallbackContent);
    } else {
      patch.name = deriveTitle('', fallbackContent);
    }
    if (existing.type === 'feedback') {
      patch.rule = patch.name;
    } else if (existing.type === 'reference') {
      patch.systemName = patch.name;
    }
  }

  if (payload.tags !== undefined) {
    patch.tags = normalizeTags(payload.tags, { includeManual: false });
  } else if (Array.isArray(existing.tags)) {
    patch.tags = existing.tags.filter((t) => t !== 'pending-review' && t !== 'auto-captured');
  }

  if (payload.projectPath !== undefined) {
    const nextProjectPath = normalizeProjectPath(payload.projectPath);
    patch.projectPath = nextProjectPath;
    if (existing.type === 'project') {
      patch.path = nextProjectPath;
    }
  }

  if (typeof payload.pinned === 'boolean') {
    patch.pinned = payload.pinned;
    nextMetadata.pinned = payload.pinned;
    nextMetadata.trustTier = payload.pinned ? 'pinned' : 'active';
  }

  if (existing.type === 'feedback') {
    patch.confirmed = true;
  }
  if (!existing.archived) {
    patch.status = 'active';
  }
  patch.metadata = nextMetadata;

  try {
    const updated = store.update(id, patch);
    if (store.loader && typeof store.loader.loadTiers === 'function') {
      store.loader.loadTiers();
    }
    if (!updated) {
      return { success: false, error: '更新记忆失败，请稍后重试' };
    }
    return {
      success: true,
      memory: typeof serialize === 'function' ? serialize(updated) : updated
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error && err.message ? err.message : '更新记忆失败，请稍后重试'
    };
  }
}

module.exports = {
  createManualMemory,
  updateManualMemory,
  normalizeType,
  normalizeTags,
  deriveTitle,
  checkManualText
};
