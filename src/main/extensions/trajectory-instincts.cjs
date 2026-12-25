'use strict';

// Trajectory-Driven Continuous Learning ("Instincts") with Transparent Markdown Storage.
// Inspired by:
// - affaan-m/ECC (`observe-runner.js`, `evaluate-session.js`, Continuous Learning v2):
//   observes real Error -> Fix/Adjust -> Verified Success trajectories and distills
//   confidence-scored instincts with zero extra LLM calls on the hot path.
// - openclaw/openclaw (`MEMORY.md` / `SOUL.md`): human-readable, directly editable Markdown
//   instead of opaque black-box blobs.
// - NousResearch/hermes-agent: workspace-scoped durable workflow lessons.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { parseToolArgumentsJson } = require('./tool-json-repair.cjs');

function containsCredential(text) {
  const s = String(text || '');
  return (
    /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|\bBearer\s+[\w.+/=-]{12,}|\b(?:sk|ghp|github_pat)[-_][\w-]{12,}|https?:\/\/[^\s/@:]+:[^\s/@]+@/i.test(s) ||
    /(?:密码|口令|password|passwd|api[_ -]?key|access[_ -]?token|secret[_ -]?key)\s*[:：=]\s*["']?(?!\[?(?:redacted|已脱敏|已隐藏)|<|\$\{|环境变量|变量|由用户)[^\s"',，;；]{4,}/i.test(s)
  );
}

const MAX_INSTINCTS_PER_WORKSPACE = 40;
const MIN_RECALL_CONFIDENCE = 0.45;
const DEFAULT_INITIAL_CONFIDENCE = 0.5;
const CORROBORATION_STEP = 0.15;
const MAX_CONFIDENCE = 0.95;

const EDIT_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'create_file',
  'shineai_write_file',
  'shineai_edit_file',
  'shineai_create_file',
]);

const SHELL_TOOLS = new Set(['bash', 'shell', 'run_command', 'localshellcall']);

let configuredUserDataDir = '';
let broadcastInstinctsUpdate = null;

function normalizeWorkspaceKey(workspaceRoot) {
  const norm = path.resolve(String(workspaceRoot || ''));
  const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
}

function getInstinctsDir(userDataDir) {
  const base = userDataDir || configuredUserDataDir || process.env.SHINEAI_USER_DATA_DIR || process.env.SHINEAI_DEV_USER_DATA_DIR || path.join(os.tmpdir(), 'shineai-dev');
  return path.join(base, 'instincts');
}

function getWorkspaceInstinctsPath(workspaceRoot, userDataDir) {
  if (!workspaceRoot || !String(workspaceRoot).trim()) return null;
  return path.join(getInstinctsDir(userDataDir), `${normalizeWorkspaceKey(workspaceRoot)}.md`);
}

function getRepoAuthoredInstinctsPath(workspaceRoot) {
  if (!workspaceRoot || !String(workspaceRoot).trim()) return null;
  return path.join(path.resolve(String(workspaceRoot)), '.shineai', 'instincts.md');
}

function scrubText(text, maxLen = 180) {
  return String(text || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/(bearer\s+|(?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s&,;]+/gi, '$1[redacted]')
    .replace(/\b(?:sk|ghp|github_pat)[-_][A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function computeInstinctId(trigger, lesson) {
  return crypto
    .createHash('sha1')
    .update(`${String(trigger).toLowerCase()}::${String(lesson).toLowerCase()}`)
    .digest('hex')
    .slice(0, 10);
}

function serializeInstinctsMarkdown(items, workspaceRoot = '') {
  const lines = [
    '# ShineAI Learned Instincts',
    '',
    `<!-- workspace: ${String(workspaceRoot || '')} -->`,
    '<!-- Transparent, human-editable lessons distilled from verified error->fix trajectories. -->',
    '',
  ];
  for (const item of items) {
    const conf = Math.min(MAX_CONFIDENCE, Math.max(0.1, Number(item.confidence) || DEFAULT_INITIAL_CONFIDENCE)).toFixed(2);
    const ev = Math.max(1, Number(item.evidenceCount) || 1);
    const updated = item.updatedAt || new Date().toISOString();
    const source = item.source || 'trajectory';
    lines.push(`## [${item.id}] (confidence: ${conf}, evidence: ${ev}, source: ${source}, updated: ${updated})`);
    lines.push(`- **Trigger**: ${scrubText(item.trigger, 180)}`);
    lines.push(`- **Lesson**: ${scrubText(item.lesson, 260)}`);
    lines.push('');
  }
  return lines.join('\n');
}

function parseInstinctsMarkdown(content) {
  const items = [];
  if (typeof content !== 'string' || !content.trim()) return items;
  const blocks = content.split(/^##\s+/m).slice(1);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const header = lines[0] || '';
    const hdrMatch = header.match(/^\[([a-z0-9_-]+)\]\s*\(([^)]*)\)/i);
    if (!hdrMatch) continue;
    const id = hdrMatch[1].trim();
    const meta = hdrMatch[2];
    const confMatch = meta.match(/confidence:\s*([0-9.]+)/i);
    const evMatch = meta.match(/evidence:\s*(\d+)/i);
    const srcMatch = meta.match(/source:\s*([a-z0-9_-]+)/i);
    const updMatch = meta.match(/updated:\s*([^,\s)]+)/i);

    let trigger = '';
    let lesson = '';
    for (const l of lines.slice(1)) {
      const tm = l.match(/^\s*-\s*\*\*Trigger\*\*:\s*(.+)$/i);
      if (tm) trigger = tm[1].trim();
      const lm = l.match(/^\s*-\s*\*\*Lesson\*\*:\s*(.+)$/i);
      if (lm) lesson = lm[1].trim();
    }
    if (!trigger || !lesson) continue;
    items.push({
      id,
      trigger,
      lesson,
      confidence: confMatch ? Number(confMatch[1]) : DEFAULT_INITIAL_CONFIDENCE,
      evidenceCount: evMatch ? Number(evMatch[1]) : 1,
      source: srcMatch ? srcMatch[1] : 'trajectory',
      updatedAt: updMatch ? updMatch[1] : '',
    });
  }
  return items;
}

function loadInstincts({ workspaceRoot, userDataDir } = {}) {
  const merged = new Map();
  const repoFile = getRepoAuthoredInstinctsPath(workspaceRoot);
  if (repoFile && fs.existsSync(repoFile)) {
    try {
      for (const item of parseInstinctsMarkdown(fs.readFileSync(repoFile, 'utf8'))) {
        merged.set(item.id, { ...item, source: 'workspace-file', readonly: true });
      }
    } catch {}
  }
  const userFile = getWorkspaceInstinctsPath(workspaceRoot, userDataDir);
  if (userFile && fs.existsSync(userFile)) {
    try {
      for (const item of parseInstinctsMarkdown(fs.readFileSync(userFile, 'utf8'))) {
        merged.set(item.id, item);
      }
    } catch {}
  }
  return [...merged.values()].sort((a, b) => (b.confidence - a.confidence) || (b.evidenceCount - a.evidenceCount));
}

function saveUserInstincts(workspaceRoot, items, userDataDir) {
  const filePath = getWorkspaceInstinctsPath(workspaceRoot, userDataDir);
  if (!filePath) return false;
  const trimmed = items
    .filter((i) => !i.readonly)
    .sort((a, b) => (b.confidence - a.confidence) || (b.evidenceCount - a.evidenceCount))
    .slice(0, MAX_INSTINCTS_PER_WORKSPACE);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, serializeInstinctsMarkdown(trimmed, workspaceRoot), 'utf8');
    fs.renameSync(tmp, filePath);
    return true;
  } catch {
    return false;
  }
}

function recordInstinct({ workspaceRoot, trigger, lesson, confidence = DEFAULT_INITIAL_CONFIDENCE, source = 'trajectory', userDataDir } = {}) {
  if (containsCredential(trigger) || containsCredential(lesson)) return null;
  const cleanTrigger = scrubText(trigger, 180);
  const cleanLesson = scrubText(lesson, 260);
  if (!workspaceRoot || cleanTrigger.length < 8 || cleanLesson.length < 10) return null;

  const existingAll = loadInstincts({ workspaceRoot, userDataDir }).filter((i) => !i.readonly);
  const id = computeInstinctId(cleanTrigger, cleanLesson);
  const now = new Date().toISOString();

  // Corroborate if exact id or very similar trigger+lesson already exists.
  const match = existingAll.find((i) => i.id === id || (i.trigger.toLowerCase() === cleanTrigger.toLowerCase() && i.lesson.toLowerCase() === cleanLesson.toLowerCase()));
  let saved;
  if (match) {
    match.evidenceCount = (Number(match.evidenceCount) || 1) + 1;
    match.confidence = Math.min(MAX_CONFIDENCE, Number((Number(match.confidence || DEFAULT_INITIAL_CONFIDENCE) + CORROBORATION_STEP).toFixed(2)));
    match.updatedAt = now;
    saved = match;
  } else {
    saved = {
      id,
      trigger: cleanTrigger,
      lesson: cleanLesson,
      confidence: Math.min(MAX_CONFIDENCE, Math.max(0.2, Number(confidence) || DEFAULT_INITIAL_CONFIDENCE)),
      evidenceCount: 1,
      source,
      updatedAt: now,
    };
    existingAll.push(saved);
  }

  saveUserInstincts(workspaceRoot, existingAll, userDataDir);
  try {
    broadcastInstinctsUpdate?.({ workspaceRoot, count: existingAll.length, latest: saved });
  } catch {}
  return saved;
}

function deleteInstinct({ workspaceRoot, id, userDataDir } = {}) {
  if (!workspaceRoot || !id) return { ok: false, error: 'Missing workspaceRoot or id' };
  const items = loadInstincts({ workspaceRoot, userDataDir }).filter((i) => !i.readonly);
  const next = items.filter((i) => i.id !== id);
  if (next.length === items.length) return { ok: false, error: 'Instinct not found' };
  saveUserInstincts(workspaceRoot, next, userDataDir);
  try { broadcastInstinctsUpdate?.({ workspaceRoot, count: next.length }); } catch {}
  return { ok: true, remaining: next.length };
}

function clearInstincts({ workspaceRoot, userDataDir } = {}) {
  if (!workspaceRoot) return { ok: false, error: 'Missing workspaceRoot' };
  saveUserInstincts(workspaceRoot, [], userDataDir);
  try { broadcastInstinctsUpdate?.({ workspaceRoot, count: 0 }); } catch {}
  return { ok: true, remaining: 0 };
}

function extractKeywords(text) {
  const tokens = String(text || '').toLowerCase().match(/[a-z0-9_.-]{3,}|[\u4e00-\u9fff]{2,}/g) || [];
  return new Set(tokens.slice(0, 60));
}

function buildInstinctsPromptSection({ workspaceRoot, queryText = '', userDataDir, maxItems = 5, maxChars = 650 } = {}) {
  const items = loadInstincts({ workspaceRoot, userDataDir }).filter((i) => i.confidence >= MIN_RECALL_CONFIDENCE);
  if (items.length === 0) return '';

  const qWords = extractKeywords(queryText);
  const scored = items.map((item) => {
    let score = item.confidence;
    if (qWords.size > 0) {
      const iWords = extractKeywords(`${item.trigger} ${item.lesson}`);
      let overlap = 0;
      for (const w of iWords) {
        if (qWords.has(w)) overlap += 1;
      }
      score += Math.min(0.6, overlap * 0.15);
    }
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const lines = ['Verified workspace instincts (learned from prior error→fix trajectories):'];
  let totalChars = lines[0].length;
  let picked = 0;
  for (const { item } of scored) {
    if (picked >= maxItems) break;
    const line = `- [${Math.round(item.confidence * 100)}%] When "${item.trigger}" -> ${item.lesson}`;
    if (picked > 0 && totalChars + line.length + 1 > maxChars) break;
    lines.push(line);
    totalChars += line.length + 1;
    picked += 1;
  }
  return picked > 0 ? lines.join('\n') : '';
}

function extractCommandHead(command) {
  const clean = String(command || '').trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  const parts = clean.split(/\s+/);
  const first = path.basename(parts[0].replace(/^["']|["']$/g, '')).toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/i, '');
  if (['npm', 'pnpm', 'yarn', 'npx', 'git', 'python', 'python3', 'node', 'pytest', 'go', 'cargo', 'pip', 'uv'].includes(first) && parts[1]) {
    return `${first} ${parts[1]}`;
  }
  return first;
}

function extractErrorSignature(output) {
  const lines = String(output || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const l of lines) {
    if (/(?:Error|Exception|ERR_|ENOENT|EACCES|EADDRINUSE|TS\d{4}|SyntaxError|TypeError|ReferenceError|ModuleNotFoundError|CommandNotFound|Exit code (?:49|9009|127)|not recognized|cannot find)/i.test(l)) {
      return scrubText(l, 120);
    }
  }
  return lines[0] ? scrubText(lines[0], 100) : '';
}

/**
 * Observes a live AgentLoop turn and automatically distills verified
 * `Error -> Adjusted Command / File Fix -> Success` trajectories into workspace instincts.
 */
class TrajectoryObserver {
  constructor({ workspaceRoot = '', userDataDir = '' } = {}) {
    this.workspaceRoot = workspaceRoot;
    this.userDataDir = userDataDir;
    this.pendingFailures = new Map(); // familyKey -> { tool, cmdHead, rawCmd, errorSig, round, editedFiles: Set }
    this.round = 0;
    this.recordedCount = 0;
  }

  observeBatch(results) {
    if (!this.workspaceRoot || !Array.isArray(results) || results.length === 0) return [];
    this.round += 1;
    const newlyRecorded = [];

    for (const item of results) {
      if (!item) continue;
      const base = String(item.toolName || '').trim().split('__').pop().toLowerCase();
      const rawArgs = item.toolCall?.function?.arguments ?? item.toolInput;
      let parsed = rawArgs;
      if (typeof rawArgs === 'string') {
        try { parsed = parseToolArgumentsJson(rawArgs); } catch { parsed = {}; }
      }
      if (!parsed || typeof parsed !== 'object') parsed = {};

      // Track intervening file edits so a subsequent passing command records what file fixed it.
      if (EDIT_TOOLS.has(base) && !item.isError) {
        const fp = parsed.file_path ?? parsed.filePath ?? parsed.path;
        if (typeof fp === 'string' && fp.trim()) {
          const rel = path.isAbsolute(fp) ? path.relative(this.workspaceRoot, fp).replace(/\\/g, '/') : fp;
          for (const pending of this.pendingFailures.values()) {
            pending.editedFiles.add(rel);
          }
        }
        continue;
      }

      if (!SHELL_TOOLS.has(base)) continue;
      const cmd = scrubText(parsed.command ?? parsed.cmd ?? '', 140);
      if (!cmd) continue;
      const head = extractCommandHead(cmd);
      if (!head) continue;

      if (item.isError) {
        const sig = extractErrorSignature(item.toolResult);
        if (sig && sig.length >= 10 && !/permission denied|user rejected|cancelled|aborted/i.test(sig)) {
          this.pendingFailures.set(head, {
            cmdHead: head,
            rawCmd: cmd,
            errorSig: sig,
            round: this.round,
            editedFiles: new Set(),
          });
        }
      } else {
        // Check if this succeeding command resolves a recent failure in the same command family
        // or a closely related failure (e.g. `python` -> `python3` / `py`, `npm` -> `pnpm`).
        let matchedKey = null;
        if (this.pendingFailures.has(head)) {
          matchedKey = head;
        } else {
          const primaryBin = head.split(' ')[0];
          const cmdTokens = new Set(cmd.toLowerCase().split(/\s+/).filter((t) => t.length >= 2));
          for (const [k, f] of this.pendingFailures.entries()) {
            if (this.round - f.round > 6) continue;
            const failBin = k.split(' ')[0];
            const failTokens = f.rawCmd.toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
            const sharedToken = failTokens.some((t) => cmdTokens.has(t));
            if (failBin === primaryBin || cmdTokens.has(failBin) || sharedToken || f.editedFiles.size > 0) {
              matchedKey = k;
              break;
            }
          }
        }
        if (matchedKey && this.recordedCount < 3) {
          const failure = this.pendingFailures.get(matchedKey);
          this.pendingFailures.delete(matchedKey);
          if (this.round - failure.round <= 8) {
            const changedCmd = failure.rawCmd !== cmd;
            const editedList = [...failure.editedFiles].slice(0, 3);
            let lesson = '';
            if (changedCmd && editedList.length === 0) {
              lesson = `Use "${cmd}" instead of "${failure.rawCmd}"`;
            } else if (editedList.length > 0 && !changedCmd) {
              lesson = `Fix in ${editedList.join(', ')} resolved "${head}"`;
            } else if (changedCmd && editedList.length > 0) {
              lesson = `Updated ${editedList.join(', ')} and verified with "${cmd}"`;
            }
            if (lesson) {
              const saved = recordInstinct({
                workspaceRoot: this.workspaceRoot,
                trigger: `${failure.cmdHead}: ${failure.errorSig}`,
                lesson,
                confidence: DEFAULT_INITIAL_CONFIDENCE,
                source: 'trajectory',
                userDataDir: this.userDataDir,
              });
              if (saved) {
                this.recordedCount += 1;
                newlyRecorded.push(saved);
              }
            }
          }
        }
      }
    }

    // Expire stale failures older than 10 rounds.
    for (const [k, f] of this.pendingFailures.entries()) {
      if (this.round - f.round > 10) this.pendingFailures.delete(k);
    }
    return newlyRecorded;
  }
}

function registerInstinctsIpc({ ipcMain, BrowserWindow, config } = {}) {
  if (config?.userData) configuredUserDataDir = config.userData;
  broadcastInstinctsUpdate = (payload) => {
    try {
      const wins = BrowserWindow?.getAllWindows?.() || [];
      for (const w of wins) {
        if (!w.isDestroyed()) w.webContents.send('dev:instincts:updated', payload);
      }
    } catch {}
  };

  ipcMain.handle('dev:instincts:list', async (_event, params = {}) => {
    const workspaceRoot = String(params?.workspaceRoot || '').trim();
    const items = loadInstincts({ workspaceRoot });
    return {
      ok: true,
      workspaceRoot,
      filePath: getWorkspaceInstinctsPath(workspaceRoot) || '',
      items,
    };
  });

  ipcMain.handle('dev:instincts:add', async (_event, params = {}) => {
    const saved = recordInstinct({
      workspaceRoot: params?.workspaceRoot,
      trigger: params?.trigger,
      lesson: params?.lesson,
      confidence: params?.confidence ?? 0.75,
      source: 'manual',
    });
    if (!saved) return { ok: false, error: 'Invalid or sensitive instinct content' };
    return { ok: true, instinct: saved };
  });

  ipcMain.handle('dev:instincts:delete', async (_event, params = {}) => {
    return deleteInstinct({ workspaceRoot: params?.workspaceRoot, id: params?.id });
  });

  ipcMain.handle('dev:instincts:clear', async (_event, params = {}) => {
    return clearInstincts({ workspaceRoot: params?.workspaceRoot });
  });
}

module.exports = {
  MIN_RECALL_CONFIDENCE,
  getInstinctsDir,
  getWorkspaceInstinctsPath,
  serializeInstinctsMarkdown,
  parseInstinctsMarkdown,
  loadInstincts,
  recordInstinct,
  deleteInstinct,
  clearInstincts,
  buildInstinctsPromptSection,
  TrajectoryObserver,
  registerInstinctsIpc,
};
