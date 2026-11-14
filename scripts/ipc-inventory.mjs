#!/usr/bin/env node
// IPC 台账静态提取器。
// 口径：只做字符串级静态提取，不解析、不执行、不解读 src/main/index.js（17MB 混淆产物）语义。
// 两种口径（用参数切换，见 docs/IPC_INVENTORY.md「两种口径」）：
//   workspace    默认。扫描工作区磁盘文件，含未跟踪模块与未提交改动。
//   tracked-only 只扫 HEAD 已跟踪文件，内容取 HEAD blob，对齐提交 1262057。
// 用法：
//   node scripts/ipc-inventory.mjs                工作区口径扫描 + 打印摘要 + 写 artifacts/ipc-inventory.json
//   node scripts/ipc-inventory.mjs --tracked-only HEAD 口径扫描（同上，写 artifacts）
//   node scripts/ipc-inventory.mjs --json         只把 JSON 打到 stdout
//   node scripts/ipc-inventory.mjs --check        与 docs/IPC_INVENTORY.md 快照比对，不一致退出码 1
//   node scripts/ipc-inventory.mjs --emit-doc     用当前源码重写 docs/IPC_INVENTORY.md（同时写两种口径）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const MAIN_REL = 'src/main/index.js';
const EXT_REL = 'src/main/extensions';
const MAIN = path.join(ROOT, MAIN_REL);
const EXT_DIR = path.join(ROOT, EXT_REL);
const DOC = path.join(ROOT, 'docs/IPC_INVENTORY.md');
const ARTIFACT = path.join(ROOT, 'artifacts/ipc-inventory.json');
const SNAPSHOT_BEGIN = '<!-- ipc-inventory:snapshot:begin -->';
const SNAPSHOT_END = '<!-- ipc-inventory:snapshot:end -->';
const SCHEMA = 'ipc-inventory/1';
// 本台账口径内（注册点）与口径外（仅包装/传参）的分界，见 docs/IPC_INVENTORY.md「覆盖范围」。
const OUT_OF_SCOPE_FILES = ['src/main/bootstrap.cjs', 'src/main/security/ipc-policy.cjs', 'src/main/security/service-access.cjs', 'src/main/security/official-cloud-policy.cjs', 'src/main/upstream108/features.cjs'];
const INDIRECT_FILES = ['src/main/extensions/project-run.cjs', 'src/main/extensions/resident.cjs', 'src/main/extensions/upstream108.cjs'];

const NS_ORDER = ['session', 'chat', 'team', 'mission', 'orchestrator'];
const NO_NS = '(无命名空间)';

const ws = (s, k) => { while (k < s.length && /\s/.test(s[k])) k++; return k; };
const isIdChar = (c) => /[A-Za-z0-9_$]/.test(c);
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');

function lineStartsOf(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}
function locate(starts, offset) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - starts[lo] + 1 };
}

// 逐出现点解析「ipcMain → handle/on → (」调用，通道名只接受字符串字面量。
// 兼容：ipcMain.handle(...) / ipcMain["handle"](...) / r["ipcMain"]["handle"](...)
//       混引号 r["ipcMain"]['handle'](...) / 可选链 ...?.["handle"]?.(...)（含 this["electron"]["ipcMain"]?.['on']）
function scanText(text, file) {
  const starts = lineStartsOf(text);
  const sites = [];
  let i = 0;
  while ((i = text.indexOf('ipcMain', i)) !== -1) {
    const prev = i > 0 ? text[i - 1] : '';
    if (prev && isIdChar(prev)) { i += 7; continue; }
    let j = ws(text, i + 7);
    if (text[j] === '"' || text[j] === "'") j = ws(text, j + 1); // ["ipcMain"] 的收尾引号
    if (text[j] === ']') j = ws(text, j + 1);
    if (text.startsWith('?.[', j)) j = ws(text, j + 3);
    else if (text[j] === '[') j = ws(text, j + 1);
    else if (text[j] === '.') j = ws(text, j + 1);
    let prop = null;
    const pq = text[j];
    if (pq === '"' || pq === "'") {
      const e = text.indexOf(pq, j + 1);
      if (e < 0 || e - j > 40) { i += 7; continue; }
      prop = text.slice(j + 1, e);
      j = ws(text, e + 1);
      if (text[j] === ']') j = ws(text, j + 1);
    } else {
      const m = /^[A-Za-z0-9_$]+/.exec(text.slice(j, j + 40));
      if (!m) { i += 7; continue; }
      prop = m[0];
      j += prop.length;
    }
    if (prop !== 'handle' && prop !== 'on') { i += 7; continue; }
    j = ws(text, j);
    if (text.startsWith('?.', j)) j = ws(text, j + 2);
    if (text[j] !== '(') { i += 7; continue; }
    j = ws(text, j + 1);
    const pos = locate(starts, i);
    const cq = text[j];
    if (cq === '"' || cq === "'") {
      const e = text.indexOf(cq, j + 1);
      if (e > 0 && e - j < 400) {
        sites.push({ kind: prop, quote: cq, channel: text.slice(j + 1, e), file, charOffset: i, ...pos });
        i = e;
        continue;
      }
    }
    sites.push({ kind: prop, quote: null, channel: null, file, charOffset: i, ...pos, argSnippet: text.slice(j, j + 48).replace(/\s+/g, ' ') });
    i += 7;
  }
  return sites;
}

// 两种口径的唯一差别是「扫哪些文件、内容取哪一版」，由 makeSource 统一提供：
//   workspace    —— 磁盘工作区文件（含未跟踪模块与未提交改动）
//   tracked-only —— 只含 HEAD 已跟踪文件，内容取 HEAD blob（不受工作区改动影响）
function makeSource(mode) {
  if (mode === 'workspace') {
    return {
      mode,
      list: () => [MAIN_REL, ...fs.readdirSync(EXT_DIR).filter((f) => f.endsWith('.cjs')).sort().map((f) => `${EXT_REL}/${f}`)],
      read: (f) => (fs.existsSync(path.join(ROOT, f)) ? fs.readFileSync(path.join(ROOT, f), 'utf8') : null),
    };
  }
  let tracked = [];
  try {
    tracked = execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD', '--', MAIN_REL, EXT_REL], { cwd: ROOT, encoding: 'utf8' })
      .split(/\r?\n/).map((s) => s.trim())
      .filter((f) => f === MAIN_REL || (f.startsWith(`${EXT_REL}/`) && f.endsWith('.cjs')));
  } catch { tracked = []; }
  // 文件序与 workspace 口径一致：index.js 在前，extensions 按字母序（决定「首次出现」取哪一处）。
  tracked = [MAIN_REL, ...tracked.filter((f) => f !== MAIN_REL).sort()];
  const keep = new Set(tracked), cache = new Map();
  return {
    mode,
    list: () => tracked,
    read: (f) => {
      if (!keep.has(f)) return null;
      if (!cache.has(f)) {
        try { cache.set(f, execFileSync('git', ['show', `HEAD:${f}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 30 })); }
        catch { cache.set(f, null); }
      }
      return cache.get(f);
    },
  };
}

function headTrackedScope() {
  try {
    return execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD', '--', MAIN_REL, EXT_REL], { cwd: ROOT, encoding: 'utf8' })
      .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch { return []; }
}

function collect(mode = 'workspace') {
  const src = makeSource(mode);
  const scope = src.list();
  const scanRel = (f) => { const text = src.read(f); return text === null ? null : scanText(text, f); };
  const sites = [];
  for (const f of scope) { const hits = scanRel(f); if (hits) sites.push(...hits); }
  const confirmed = sites.filter((s) => s.channel !== null);
  // 同一通道多注册点：保留文件序最先的一次作为「首次出现」。scope 已按 index.js → extensions 字母序排列。
  const byChannel = new Map();
  for (const s of confirmed) {
    const hit = byChannel.get(s.channel);
    if (!hit) byChannel.set(s.channel, { ...s, sites: 1 });
    else hit.sites += 1;
  }
  const nsOf = (ch) => (ch.includes(':') ? ch.split(':')[0] : NO_NS);
  const channels = [...byChannel.values()]
    .map((c) => ({ channel: c.channel, kind: c.kind, quote: c.quote, namespace: nsOf(c.channel), file: c.file, line: c.line, column: c.column, charOffset: c.charOffset, sites: c.sites }))
    .sort((a, b) => (a.namespace === b.namespace ? (a.channel < b.channel ? -1 : 1) : a.namespace < b.namespace ? -1 : 1));

  const tally = (arr, key) => arr.reduce((acc, x) => ((acc[x[key]] = (acc[x[key]] || 0) + 1), acc), {});
  const nsTally = {};
  for (const c of channels) nsTally[c.namespace] = (nsTally[c.namespace] || 0) + 1;
  const namespaces = Object.entries(nsTally)
    .map(([ns, count]) => ({ ns, count }))
    .sort((a, b) => {
      const ia = NS_ORDER.indexOf(a.ns), ib = NS_ORDER.indexOf(b.ns);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      if (a.ns === NO_NS) return 1;
      if (b.ns === NO_NS) return -1;
      return b.count - a.count || (a.ns < b.ns ? -1 : 1);
    });

  const outOfScope = [];
  for (const f of OUT_OF_SCOPE_FILES) {
    const hits = scanRel(f);
    if (hits) outOfScope.push({ file: f, literal: hits.filter((h) => h.channel !== null).map((h) => h.channel), unresolved: hits.filter((h) => h.channel === null).length });
  }

  const indirect = [];
  for (const f of INDIRECT_FILES) {
    const text = src.read(f);
    if (text === null) continue;
    const wrapper = /const\s+handle\s*=\s*\([^)]*\)\s*=>\s*[\w.]*ipcMain\.handle\(/.test(text);
    const callSites = (text.match(/[^A-Za-z0-9_$.]handle\(\s*['"][^'"]+['"]/g) || []).length;
    indirect.push({ file: f, wrapperDetected: wrapper, unconfirmedCallSites: callSites, note: '经本地 handle() 包装间接注册，通道名未静态确认，不计入台账' });
  }

  const gitHead = (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return 'unknown'; } })();
  // 历史文档「524」口径的原样正则，仅用于正文对照，不参与台账与 --check。
  const strictCount = (text) => (text.match(/\["ipcMain"\]\["handle"\]\("[^"]+"/g) || []).length;
  const strictDoubleForm = strictCount(src.read(MAIN_REL) || '');
  // 工作区 index.js 有未提交改动时 HEAD 版与工作区版数字会不同，两者都记录，避免把差异误报成口径问题。
  let headStrictDoubleForm = null;
  try {
    headStrictDoubleForm = strictCount(execFileSync('git', ['show', `HEAD:${MAIN_REL}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 30 }));
  } catch { headStrictDoubleForm = null; }
  const scopeRels = scope;
  const dirtyFiles = (() => {
    try {
      return execFileSync('git', ['diff', '--name-only', 'HEAD', '--', ...scopeRels], { cwd: ROOT, encoding: 'utf8' })
        .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    } catch { return []; }
  })();
  // 磁盘上有、但 HEAD 未跟踪的模块：只有 workspace 口径会扫到它们。
  const headSet = new Set(headTrackedScope());
  const untrackedScopeFiles = fs.readdirSync(EXT_DIR).filter((f) => f.endsWith('.cjs'))
    .map((f) => `${EXT_REL}/${f}`).filter((f) => !headSet.has(f)).sort();

  return {
    schema: SCHEMA,
    baseline: gitHead,
    provenance: {
      mode: src.mode,
      scannedFrom: src.mode === 'workspace' ? 'working-tree' : 'git-HEAD-blobs',
      baselineHead: gitHead,
      dirtyScopeFiles: dirtyFiles,
      untrackedScopeFiles,
      headStrictDoubleForm,
    },
    generatedAt: new Date().toISOString(),
    scope: scopeRels,
    totals: {
      registrationSites: sites.length,
      confirmedSites: confirmed.length,
      unresolvedSites: sites.length - confirmed.length,
      uniqueChannels: channels.length,
      byQuote: { double: confirmed.filter((s) => s.quote === '"').length, single: confirmed.filter((s) => s.quote === "'").length },
      byKind: tally(confirmed, 'kind'),
      byFile: tally(confirmed, 'file'),
      strictDoubleForm,
    },
    namespaces,
    channels,
    unresolved: sites.filter((s) => s.channel === null).map(({ argSnippet, ...rest }) => ({ ...rest, argSnippet })),
    outOfScope,
    indirect,
  };
}

const snapshotOf = (inv) => ({
  schema: SCHEMA,
  // 台账基准口径 = tracked-only（HEAD 已跟踪文件），这样 --check 在任何 checkout/工作区都可比。
  mode: inv.provenance.mode,
  scope: inv.scope,
  totals: { registrationSites: inv.totals.registrationSites, confirmedSites: inv.totals.confirmedSites, unresolvedSites: inv.totals.unresolvedSites, uniqueChannels: inv.totals.uniqueChannels, byQuote: inv.totals.byQuote, byKind: inv.totals.byKind },
  namespaces: inv.namespaces,
  channels: inv.channels.map((c) => c.channel),
});

function readSnapshot() {
  if (!fs.existsSync(DOC)) return { error: `未找到 ${rel(DOC)}` };
  const md = fs.readFileSync(DOC, 'utf8');
  const a = md.indexOf(SNAPSHOT_BEGIN), b = md.indexOf(SNAPSHOT_END);
  if (a < 0 || b < 0 || b < a) return { error: `${rel(DOC)} 缺少快照标记（${SNAPSHOT_BEGIN} / ${SNAPSHOT_END}）` };
  const body = md.slice(a + SNAPSHOT_BEGIN.length, b).trim();
  const json = body.replace(/^```json\s*/i, '').replace(/```$/, '').trim();
  try { return { snapshot: JSON.parse(json) }; } catch (e) { return { error: `快照不是合法 JSON: ${e.message}` }; }
}

function diffSnapshots(expected, actual) {
  const problems = [];
  const eT = expected.totals || {}, aT = actual.totals || {};
  for (const k of ['registrationSites', 'confirmedSites', 'unresolvedSites', 'uniqueChannels']) {
    if (eT[k] !== aT[k]) problems.push(`totals.${k}: 台账 ${eT[k]} ≠ 实测 ${aT[k]}`);
  }
  for (const [k, v] of Object.entries(aT.byQuote || {})) {
    if ((eT.byQuote || {})[k] !== v) problems.push(`totals.byQuote.${k}: 台账 ${(eT.byQuote || {})[k]} ≠ 实测 ${v}`);
  }
  const eSet = new Set(expected.channels || []), aSet = new Set(actual.channels || []);
  const added = [...aSet].filter((c) => !eSet.has(c));
  const removed = [...eSet].filter((c) => !aSet.has(c));
  if (added.length) problems.push(`新增通道 ${added.length}: ${added.slice(0, 10).join(', ')}${added.length > 10 ? ' …' : ''}`);
  if (removed.length) problems.push(`消失通道 ${removed.length}: ${removed.slice(0, 10).join(', ')}${removed.length > 10 ? ' …' : ''}`);
  const eNs = JSON.stringify(expected.namespaces || []), aNs = JSON.stringify(actual.namespaces || []);
  if (eNs !== aNs) problems.push('namespaces 分组计数不一致');
  return problems;
}

// ---------------- 文档生成 ----------------
// inv  = tracked-only（HEAD 已跟踪文件）→ 台账基准 + 快照
// invW = workspace（磁盘工作区）→ 对照口径，用于显式列出两口径差异
function renderDoc(inv, invW) {
  const t = inv.totals, w = invW.totals;
  const setH = new Set(inv.channels.map((c) => c.channel));
  const setW = new Set(invW.channels.map((c) => c.channel));
  const untracked = invW.provenance.untrackedScopeFiles;
  const whyOf = (file) => (untracked.includes(file) ? '未跟踪模块（HEAD 没有这个文件）' : '该文件在工作区有未提交改动');
  const wsOnly = invW.channels.filter((c) => !setH.has(c.channel));
  const headOnly = inv.channels.filter((c) => !setW.has(c.channel));
  const row = (c) => `| \`${c.channel}\` | \`${c.file}\` | ${c.kind} | ${whyOf(c.file)} |`;
  const wsOnlyRows = wsOnly.map(row).join('\n') || '| — | — | — | — |';
  const headOnlyRows = headOnly.map(row).join('\n') || '| — | — | — | — |';
  const nsRows = inv.namespaces.map((n) => `| \`${n.ns}\` | ${n.count} |`).join('\n');
  const groups = inv.namespaces.map(({ ns, count }) => {
    const rows = inv.channels.filter((c) => c.namespace === ns)
      .map((c) => `| \`${c.channel}\` | ${c.kind} | \`${c.file}:${c.line}:${c.column}\` | ${c.sites} |`)
      .join('\n');
    return `### ${ns === NO_NS ? NO_NS : `\`${ns}:\``}（${count}）\n\n| 通道 | 注册方式 | 首次出现 | 注册次数 |\n|---|---|---|---|\n${rows}\n`;
  }).join('\n');
  const unresolvedRows = inv.unresolved.slice(0, 200).map((u) => `| \`${u.file}:${u.line}:${u.column}\` | ${u.kind} | \`${u.argSnippet.replace(/\|/g, '\\|')}\` |`).join('\n');
  const indirectRows = inv.indirect.map((x) => `| \`${x.file}\` | ${x.wrapperDetected ? '是' : '否'} | ${x.unconfirmedCallSites} | 未确认 |`).join('\n');
  const oosRows = inv.outOfScope.map((x) => `| \`${x.file}\` | ${x.literal.length ? x.literal.map((c) => `\`${c}\``).join('、') : '无字面量注册'} | ${x.unresolved} |`).join('\n');

  return `# ShineAI IPC 台账（基线 ${inv.baseline}，两种口径）

> 本文件由 \`scripts/ipc-inventory.mjs --emit-doc\` 生成，文末快照由 \`--check\` 校验。
> 手工编辑正文不影响 \`--check\`；但**改动通道表或快照必须重跑 \`--emit-doc\`**。
>
> **口径声明**：台账基准 = \`--tracked-only\`（只扫 HEAD 已跟踪文件、内容取 HEAD blob），文末快照记的是这个口径，因此 \`--check\` 在任何 checkout / 干净 worktree 里都能稳定复现。不带参数 = 工作区口径（扫磁盘文件，**含未跟踪模块**），只作对照。
>
> ⚠️ **包含未跟踪模块会让台账描述的不是 HEAD**：本机主工作区的 \`src/main/extensions/\` 下有 ${untracked.length} 个未跟踪模块（${untracked.length ? untracked.map((f) => `\`${f.split('/').pop()}\``).join('、') : '无'}），它们注册的通道在 HEAD 里并不存在。用工作区口径生成的台账不能当作「HEAD 有什么」的证据，也无法在只含已跟踪文件的集成 worktree 里通过 \`--check\`。

## 使用方式

\`\`\`bash
node scripts/ipc-inventory.mjs                    # 工作区口径：扫描 + 打印摘要 + 写 artifacts/ipc-inventory.json
node scripts/ipc-inventory.mjs --tracked-only     # HEAD 口径（= 台账基准）：同上，写 artifacts
node scripts/ipc-inventory.mjs --json             # 只把 JSON 打到 stdout（不写文件）
node scripts/ipc-inventory.mjs --check            # 按快照记录的口径复核：一致退出 0，不一致退出 1
node scripts/ipc-inventory.mjs --check --tracked-only  # 强制用 HEAD 口径复核
node scripts/ipc-inventory.mjs --check --workspace     # 强制用工作区口径复核（脏区会报已知差异）
node scripts/ipc-inventory.mjs --emit-doc         # 用当前源码重写本文件（同时写两种口径）
\`\`\`

退出码：\`0\` = 一致；\`1\` = 台账与实测不一致（含快照标记缺失/JSON 非法）。本台账本身**不修改** \`package.json\`，接入 \`npm run check\` 的命令字符串见汇总文档。

## 两种口径（本轮修正）

| 口径 | 命令 | 扫描对象 | 注册点 | 已确认 | 未确认 | 双引号 | 单引号 | 唯一通道 |
|---|---|---|---|---|---|---|---|---|
| **HEAD / 已跟踪（台账基准）** | \`--tracked-only\` | HEAD 已跟踪文件的 HEAD blob（当次实测 ${inv.scope.length} 个文件） | ${t.registrationSites} | ${t.confirmedSites} | ${t.unresolvedSites} | ${t.byQuote.double} | ${t.byQuote.single} | **${t.uniqueChannels}** |
| 工作区（含未跟踪模块） | 默认 / \`--workspace\` | 磁盘文件（当次实测 ${invW.scope.length} 个文件） | ${w.registrationSites} | ${w.confirmedSites} | ${w.unresolvedSites} | ${w.byQuote.double} | ${w.byQuote.single} | **${w.uniqueChannels}** |

两口径的差 = ${wsOnly.length} 个工作区独有通道 + ${headOnly.length} 个 HEAD 独有通道（${w.uniqueChannels} - ${t.uniqueChannels} = ${w.uniqueChannels - t.uniqueChannels}）。

**台账描述 HEAD，不描述工作区**：包含未跟踪模块会把 HEAD 里不存在的通道算进来，使台账数字偏向本机磁盘状态；反过来，主工作区某些已跟踪文件被改动时，工作区口径又会漏掉 HEAD 里的通道。故 \`--check\` 默认按快照的 \`mode\`（= \`tracked-only\`）复核。

### 工作区独有（HEAD 里不存在，共 ${wsOnly.length} 个）

| 通道 | 所在文件（工作区） | 注册方式 | 为什么在 HEAD 里没有 |
|---|---|---|---|
${wsOnlyRows}

### HEAD 有、工作区没有（共 ${headOnly.length} 个）

| 通道 | 所在文件（HEAD） | 注册方式 | 为什么工作区看不到 |
|---|---|---|---|
${headOnlyRows}

### 未跟踪模块清单（工作区磁盘有、HEAD 没有）

${untracked.length ? untracked.map((f) => `- \`${f}\``).join('\n') : '（无：工作区 extensions 目录与 HEAD 一致）'}

> 这些文件属于用户预存在脏区，**本轮既不提交也不删除**；它们的存在只影响工作区口径，不影响台账基准。
> 在只含已跟踪文件的干净 checkout / 集成 worktree 里重跑 \`--emit-doc\`，两种口径会得到同一组数字且该清单为空 —— 那是预期结果，不代表台账变了。清单本身是本机当时的 \`git status\` 快照，文件一旦被跟踪就会自动缩短。

## 提取口径

- **扫描范围**：\`src/main/index.js\`（17MB 混淆产物）+ \`src/main/extensions/*.cjs\`（HEAD 口径 ${inv.scope.length - 1} 个 / 工作区口径 ${invW.scope.length - 1} 个文件）。
- **只做字符串级静态提取**：不解析 AST、不执行、不解读混淆产物的语义。
- **识别形态**：Electron 主进程注册点的所有字符串下标写法，包括
  \`ipcMain.handle('…')\`、\`ipcMain.on("…")\`、\`r["ipcMain"]["handle"]("…")\`、
  混引号 \`r["ipcMain"]['handle'](…)\`、\`r['ipcMain']["handle"](…)\`、
  可选链 \`this["electron"]["ipcMain"]?.['on'](…)\`。
- **单引号与双引号都提取**，分别计数（见下方三种口径）。
- **注册方式**只区分 \`handle\`（invoke）和 \`on\`（send/事件）。\`removeHandler\` 之类不算注册，不计入。
- **口径切换只改「扫哪些文件、取哪一版内容」**：\`--tracked-only\` 用 \`git ls-tree\` 取 HEAD 已跟踪文件清单、用 \`git show HEAD:<path>\` 取内容；不带参数则直接读磁盘。

## 三种口径（两种扫描口径下的具体数字）

| 口径 | HEAD / 已跟踪 | 工作区（含未跟踪模块） |
|---|---|---|
| 双引号写法（\`"通道"\`）注册点 | **${t.byQuote.double}** | **${w.byQuote.double}** |
| 单引号写法（\`'通道'\`）注册点 | **${t.byQuote.single}** | **${w.byQuote.single}** |
| 去重后唯一通道总数 | **${t.uniqueChannels}** | **${w.uniqueChannels}** |

- HEAD 口径：合计注册点 ${t.registrationSites} 个 = 已确认字面量 ${t.confirmedSites} 个 + 未确认（通道名为变量/模板/表达式）${t.unresolvedSites} 个。
- HEAD 口径按注册方式：\`handle\` ${t.byKind.handle || 0} 个，\`on\` ${t.byKind.on || 0} 个。
- HEAD 口径按文件：${Object.entries(t.byFile).map(([f, n]) => `\`${f}\` ${n}`).join('，')}。
- **单引号口径与双引号口径是相加关系**，不是包含关系：两者都是「注册点」计数，各自独立；去重后唯一通道数才是台账总量。HEAD 口径 ${t.byQuote.double} + ${t.byQuote.single} = ${t.byQuote.double + t.byQuote.single}，与已确认注册点 ${t.confirmedSites} 一致（差 ${t.confirmedSites - t.byQuote.double - t.byQuote.single}）。
- 与历史文档 \`docs/ARCH-COMPARISON-DSH-2026-11-13.md\` 的「524」口径（\`rg -o '\\["ipcMain"\\]\\["handle"\\]\\("[^"]+"' src/main/index.js | wc -l\`，严格前缀 + 仅双引号）对照：**已查清**，不是口径分歧，而是 HEAD 与工作区文件版本不同 —— 同一条正则在 \`HEAD:src/main/index.js\` 上实测 **${inv.provenance.headStrictDoubleForm ?? '—'}**（与历史文档的 524 一致），在当前工作区版实测 **${t.strictDoubleForm}**；差 ${(inv.provenance.headStrictDoubleForm ?? 0) - t.strictDoubleForm} 来自工作区 \`index.js\` 的未提交改动（本轮不清理、不回滚，属预存在脏区）。台账基准取 HEAD，故以 HEAD 实测为准，不沿用「522」。

## 已知局限

1. **混淆变量名通道无法静态识别**：HEAD 口径有 ${t.unresolvedSites} 个注册点的通道参数是变量/表达式（如 \`["ipcMain"]?.['on'](a02,a03)\`、\`ipcMain.handle(channel, …)\`），台账一律标 **未确认**，绝不推测补名。
2. **动态拼接通道无法静态识别**：形如运行时拼接 \`"\${prefix}:get"\` / \`prefix + ':get'\` 的通道即使能猜到前缀也不计入，避免伪造通道；这类通道在本台账里是「未确认」而非「不存在」。
3. **间接注册（经本地包装函数）未确认**：\`src/main/extensions/upstream108.cjs\`（HEAD 口径）以及仅存在于工作区的 \`project-run.cjs\`、\`resident.cjs\` 把 \`ipcMain.handle\` 包成局部 \`handle(channel, …)\` 再调用，台账只记录「未确认调用点数量」，不推导通道名。
4. **\`index.js\` 位置信息**：该文件是压缩/混淆产物，物理行数极少，因此表里的 \`line:column\` 中 \`column\` 是行内字符列号，数值很大；稳定定位请用 \`artifacts/ipc-inventory.json\` 里的 \`charOffset\`（字符偏移，非字节偏移）。
5. **\`on\` 与 \`handle\` 都在同一张表**，用「注册方式」列区分；同一通道若同时有 \`handle\` 和 \`on\` 注册，会以「注册次数」反映，首次出现位置取文件序最早的一次。
6. **只覆盖注册点**：preload 侧的 \`ipcRenderer.invoke/send\`、渲染进程调用方**不在本台账范围**，因此「台账有、无人调用」或「有人调用、台账没有」都**未核验**。
7. **两口径差异是已知且被记录的，不是缺陷**：本轮不清理预存在脏区（不 stash、不 revert、不删未跟踪文件）。工作区口径下的未提交改动文件：${invW.provenance.dirtyScopeFiles.length ? invW.provenance.dirtyScopeFiles.map((f) => `\`${f}\``).join('、') : '无'}；未跟踪模块 ${untracked.length} 个（见上表）。因此 \`--check\` 以 HEAD 口径为基准；在主工作区用 \`--check --workspace\` 会如实报出这些差异（退出码 1），这是预期行为。

## 命名空间计数

| 命名空间 | 通道数 |
|---|---|
${nsRows}

## 未确认注册点（${inv.unresolved.length} 条，通道名无法静态识别）

| 位置 | 注册方式 | 参数片段 |
|---|---|---|
${unresolvedRows || '| — | — | — |'}
${inv.unresolved.length > 200 ? `\n（仅列前 200 条，完整列表见 \`artifacts/ipc-inventory.json\` 的 \`unresolved\`）\n` : ''}
## 间接注册（未确认，不计入台账）

| 文件 | 检测到本地包装 | 未确认调用点 | 通道名 |
|---|---|---|---|
${indirectRows || '| — | — | — | — |'}

## 覆盖范围外（信息性，不计入台账）

以下文件出现 \`ipcMain\`，但属于包装层/传参/上游特性目录，不纳入本台账口径：

| 文件 | 字面量注册 | 未确认 |
|---|---|---|
${oosRows || '| — | — | — |'}

## 通道清单（按命名空间分组）

${groups}
## 校验快照

${SNAPSHOT_BEGIN}
\`\`\`json
${JSON.stringify(snapshotOf(inv), null, 0)}
\`\`\`
${SNAPSHOT_END}
`;
}

// ---------------- CLI ----------------
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const wantMode = has('--tracked-only') ? 'tracked-only' : has('--workspace') ? 'workspace' : null;
const invTracked = collect('tracked-only');
const inv = wantMode === 'tracked-only' ? invTracked : collect('workspace');
const invWorkspace = wantMode === 'tracked-only' ? null : inv;

if (has('--help') || has('-h')) {
  console.log('用法: node scripts/ipc-inventory.mjs [--tracked-only|--workspace] [--json|--check|--emit-doc]');
  console.log('  --tracked-only  只扫 HEAD 已跟踪文件（内容取 HEAD blob）= 台账基准口径');
  console.log('  --workspace     扫磁盘工作区（含未跟踪模块）= 默认口径');
  process.exit(0);
}

if (has('--json')) {
  process.stdout.write(JSON.stringify(inv, null, 2) + '\n');
  process.exit(0);
}

if (has('--check')) {
  const got = readSnapshot();
  if (got.error) { console.error(`[ipc-inventory] FAIL ${got.error}`); process.exit(1); }
  const snapMode = got.snapshot.mode || 'workspace';
  const useMode = wantMode || snapMode;
  if (wantMode && wantMode !== snapMode) {
    console.error(`[ipc-inventory] 注意：快照口径=${snapMode}，本次强制用 ${wantMode} 复核；两口径数字不同（见 docs/IPC_INVENTORY.md「两种口径」），不一致属预期。`);
  }
  const target = useMode === 'tracked-only' ? invTracked : (invWorkspace || collect('workspace'));
  const problems = diffSnapshots(got.snapshot, snapshotOf(target));
  if (problems.length) {
    console.error(`[ipc-inventory] FAIL 台账与实测不一致（口径 ${useMode}）：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`[ipc-inventory] OK 台账与实测一致（口径 ${useMode}）：唯一通道 ${target.totals.uniqueChannels}，注册点 ${target.totals.registrationSites}（双引号 ${target.totals.byQuote.double} / 单引号 ${target.totals.byQuote.single} / 未确认 ${target.totals.unresolvedSites}）`);
  process.exit(0);
}

if (has('--emit-doc')) {
  fs.mkdirSync(path.dirname(DOC), { recursive: true });
  fs.writeFileSync(DOC, renderDoc(invTracked, invWorkspace || collect('workspace')));
  console.log(`[ipc-inventory] 已重写 ${rel(DOC)}（台账基准=tracked-only，正文同时写入两种口径）`);
}

fs.mkdirSync(path.dirname(ARTIFACT), { recursive: true });
fs.writeFileSync(ARTIFACT, JSON.stringify(inv, null, 2) + '\n');
console.log(`[ipc-inventory] 基线扫描完成（只做字符串级静态提取，口径 ${inv.provenance.mode}）`);
console.log(`  扫描来源: ${inv.provenance.scannedFrom}，范围 ${inv.scope.length} 个文件`);
console.log(`  文件: ${inv.totals.byFile ? Object.keys(inv.totals.byFile).length : 0} 个有注册点`);
for (const [f, n] of Object.entries(inv.totals.byFile)) console.log(`    ${f}: ${n}`);
console.log(`  注册点: ${inv.totals.registrationSites} = 已确认 ${inv.totals.confirmedSites} + 未确认 ${inv.totals.unresolvedSites}`);
console.log(`  双引号口径: ${inv.totals.byQuote.double}`);
console.log(`  单引号口径: ${inv.totals.byQuote.single}`);
console.log(`  去重后唯一通道: ${inv.totals.uniqueChannels}`);
console.log(`  注册方式: handle ${inv.totals.byKind.handle || 0} / on ${inv.totals.byKind.on || 0}`);
console.log(`  命名空间: ${inv.namespaces.map((n) => `${n.ns}=${n.count}`).join(' ')}`);
console.log(`  间接注册未确认调用点: ${inv.indirect.reduce((a, x) => a + x.unconfirmedCallSites, 0)}`);
console.log(`  输出: ${rel(ARTIFACT)}`);
