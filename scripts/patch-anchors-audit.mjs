#!/usr/bin/env node
// Static anchor audit for the build-time patch scripts (read-only).
//
// Parses scripts/patch-*.mjs and scripts/apply-dev-transforms.mjs and extracts, per edit:
//   label / target file(s) / anchor (string or regex) / uniqueness assertion / guard
// then reports duplicate anchors, dynamic (unresolvable) anchors and anchors that no
// longer exist in the current target file.
//
// Nothing is written except artifacts/patch-anchors.json. No patch script is modified.
//
// Usage:
//   node scripts/patch-anchors-audit.mjs            # human-readable report + JSON artifact
//   node scripts/patch-anchors-audit.mjs --json     # JSON on stdout + artifact
//   node scripts/patch-anchors-audit.mjs --strict   # guarded duplicates are errors too
//   node scripts/patch-anchors-audit.mjs --selftest # prove the error paths actually fire
//
// Exit codes: 0 = clean, 1 = findings classified as errors, 2 = audit could not run.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCRIPTS = path.join(ROOT, 'scripts');
const ARTIFACTS = path.join(ROOT, 'artifacts');
const JSON_OUT = path.join(ARTIFACTS, 'patch-anchors.json');
const SELF = path.basename(fileURLToPath(import.meta.url));

const SELF_MARKERS = ['source', 's', 'src', 'code', 'main', 'renderer', 'ui', 'pre', 'preload', 'text', 'content', 'str', 'input', 'markup', 'html', 'body', 'css', 'bundle', 'haystack'];
const ANCHOR_MARKERS = ['from', 'before', 'old', 'anchor', 'needle', 'search', 'find', 'target', 'pattern'];
const TARGET_RE = /^(?:src\/)?(?:main|preload|renderer|shared)\/[A-Za-z0-9_./@-]+\.(?:js|mjs|cjs|html|css|json)$/;
const MIN_STABLE_LEN = 40;
// Pure line-ending / whitespace normalisation is pre-processing, never an anchor.
const NORMALISERS = new Set(['\r\n', '\r', '\n', '\t', '\u00a0']);
// `/\r\n/` as a regex literal carries the escaped form, not the characters.
const isEolNormaliser = (resolved) => !!resolved
  && (NORMALISERS.has(resolved.value) || (resolved.kind === 'regex' && /^(?:\\[rn])+$/.test(resolved.value)));
const HELPER_RE = /(?:^|_)(?:once|onceByMarker|replaceOnce|anchoredOnce|patchOnce)$/i;

const require = createRequire(import.meta.url);
let acorn;
try {
  acorn = require('acorn');
} catch {
  console.error('patch-anchors-audit: acorn not resolvable. It ships as a transitive dependency of this repo;');
  console.error('install dev tooling rather than adding it to package.json for this audit.');
  process.exit(2);
}

// ------------------------------------------------------------------ AST utilities

const isStr = (node) => node && node.type === 'Literal' && typeof node.value === 'string';
const isRegex = (node) => node && node.type === 'Literal' && !!node.regex;

function parseScript(source) {
  return acorn.parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    locations: true,
    allowHashBang: true,
    allowAwaitOutsideFunction: true,
  });
}

function forEachNode(node, visit, parents = []) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parents);
  for (const key of Object.keys(node)) {
    if (key === 'loc') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) if (child && typeof child.type === 'string') forEachNode(child, visit, [...parents, node]);
    } else if (value && typeof value.type === 'string') {
      forEachNode(value, visit, [...parents, node]);
    }
  }
}

function fnName(node, parent) {
  if (node.type === 'FunctionDeclaration' && node.id) return node.id.name;
  if (node.type === 'FunctionExpression' && node.id) return node.id.name;
  if (parent && parent.type === 'VariableDeclarator' && parent.id.type === 'Identifier') return parent.id.name;
  return null;
}

const paramNames = (fn) => fn.params.map((p) => (p.type === 'Identifier' ? p.name : `$${p.type}`));

// Which call argument is the anchor? By parameter name first, arity second.
function anchorIndex(names) {
  if (names.length === 2) return 0;                       // once(from, to)
  const named = names.findIndex((n) => ANCHOR_MARKERS.includes(n));
  if (named >= 0) return named;                           // once(source, from, to[, label])
  const markerSlot = names.findIndex((n, i) => i > 0 && !SELF_MARKERS.includes(n) && !ANCHOR_MARKERS.includes(n));
  if (names.length >= 4 && markerSlot > 0 && ANCHOR_MARKERS.includes(names[markerSlot + 1])) return markerSlot + 1;
  return 1;
}

// Helper contract: which parameter is the anchor, is uniqueness asserted, is there a guard.
function helperContract(name, fn, source) {
  const names = paramNames(fn);
  const body = source.slice(fn.body.start, fn.body.end);
  const idx = anchorIndex(names);
  const split = body.match(/\.split\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\.length\s*!==\s*2/);
  const mustExist = body.match(/!\s*[\w$.[\]'"()[\]*]*\.includes\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\)\s*(?:throw|\{)/);
  const guard = body.match(/if\s*\([^;{]*\.includes\(/);
  return {
    name,
    names,
    anchorIndex: idx,
    anchorParam: names[idx] || null,
    labelParam: names.length > idx + 1 && !ANCHOR_MARKERS.includes(names[idx + 1]) ? names[names.length - 1] : null,
    exactlyOnce: !!split && split[1] === names[idx],
    mustExist: !!mustExist && mustExist[1] === names[idx],
    guarded: !!guard,
  };
}


// Does the replacement text keep the anchor in place? Three signals: the raw source
// text mentions the anchor literal, the replacement references an identifier that
// resolves to the anchor, or a literal inside it contains the anchor.
function replacementPreserves(replNode, anchor, source, resolve) {
  if (!replNode || !anchor) return null;
  const text = source.slice(replNode.start, replNode.end);
  if (text.includes(anchor)) return true;
  if (replNode.type === 'Identifier') {
    const r = resolve(replNode);
    return r && r.kind === 'string' && r.value.includes(anchor) ? true : null;
  }
  let hit = false;
  forEachNode(replNode, (node) => {
    if (hit) return;
    if (node.type === 'Identifier') {
      const r = resolve(node);
      if (r && r.kind === 'string' && r.value.includes(anchor)) hit = true;
    }
    if (isStr(node) && node.value.includes(anchor)) hit = true;
    if (node.type === 'TemplateLiteral' && node.expressions.length === 0
      && node.quasis.some((q) => (q.value.cooked || '').includes(anchor))) hit = true;
  });
  return hit ? true : false;
}

// Resolve expressions to a literal, following local const indirection.
function makeResolver(scopes, fallbackTop) {
  const stack = new Set();
  function resolve(node, depth = 0) {
    if (!node || depth > 10) return null;
    if (isStr(node)) return { value: node.value, kind: 'string', node };
    if (isRegex(node)) return { value: node.regex.pattern, kind: 'regex', node, flags: node.regex.flags };
    if (node.type === 'TemplateLiteral') {
      if (node.expressions.length === 0) {
        return { value: node.quasis.map((q) => q.value.cooked ?? q.value.raw).join(''), kind: 'string', node };
      }
      return null; // interpolated at runtime
    }
    if (node.type === 'TaggedTemplateExpression' && node.quasi
      && node.tag.type === 'MemberExpression' && node.tag.object.name === 'String' && node.tag.property.name === 'raw') {
      return { value: node.quasi.quasis.map((q) => q.value.raw).join(''), kind: 'string', node };
    }
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const l = resolve(node.left, depth + 1);
      const r = resolve(node.right, depth + 1);
      if (l && r && l.kind === 'string' && r.kind === 'string') {
        return { value: l.value + r.value, kind: 'string', node, composed: true };
      }
      return null;
    }
    if (node.type === 'Identifier') {
      if (stack.has(node.name)) return null;
      stack.add(node.name);
      let hit = null;
      for (let i = scopes.length - 1; i >= 0 && !hit; i -= 1) hit = scopes[i].get(node.name) || null;
      if (!hit && fallbackTop) hit = fallbackTop.get(node.name) || null;
      const out = hit ? resolve(hit, depth + 1) : null;
      stack.delete(node.name);
      return out ? { ...out, via: `${node.name}${out.via ? `->${out.via}` : ''}` } : null;
    }
    return null;
  }
  return resolve;
}

// ------------------------------------------------------------------ file analysis

function analyzeSource(source, relPath, { tracked = null, ast = null } = {}) {
  const tree = ast || parseScript(source);

  // Pre-pass: helper contracts + flat declaration map (for forward references).
  const helpers = new Map();
  const flatTop = new Map();
  forEachNode(tree, (node, parents) => {
    if (node.type === 'FunctionDeclaration' && node.id && HELPER_RE.test(node.id.name)) {
      helpers.set(node.id.name, helperContract(node.id.name, node, source));
    }
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
      if (/Function/.test(node.init.type) && HELPER_RE.test(node.id.name)) {
        helpers.set(node.id.name, helperContract(node.id.name, node.init, source));
      }
      flatTop.set(node.id.name, node.init);
    }
  });

  const scopes = [new Map()];
  const resolve = makeResolver(scopes, flatTop);
  const anchors = [];
  const targets = new Set();
  const literalChecks = new Map(); // literal -> Set<split|indexOf|includes>
  let scopeInfo = [];              // {mustExist:Set, guard:Set, hasBounds:boolean}
  let fn = null;

  const mark = (value, kind) => {
    if (!literalChecks.has(value)) literalChecks.set(value, new Set());
    literalChecks.get(value).add(kind);
  };

  (function visit(node, parents) {
    if (!node || typeof node.type !== 'string') return;

    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      const name = fnName(node, parents[parents.length - 1]);
      const prevFn = fn;
      if (name) fn = name;
      const bodyText = node.body ? source.slice(node.body.start, node.body.end) : '';
      const mustExist = new Set();
      for (const m of bodyText.matchAll(/!\s*[\w$.]+\.includes\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\)?\s*(?:throw|\{)/g)) mustExist.add(m[1]);
      const guard = new Set();
      for (const m of bodyText.matchAll(/if\s*\([^;{]*\.includes\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) guard.add(m[1]);
      scopes.push(new Map());
      scopeInfo.push({ mustExist, guard, helper: name && helpers.has(name) ? helpers.get(name) : null });
      node.params.forEach((p) => visit(p, [...parents, node]));
      visit(node.body, [...parents, node]);
      scopeInfo.pop();
      scopes.pop();
      fn = prevFn;
      return;
    }

    if (node.type === 'BlockStatement' || node.type === 'Program') {
      for (const statement of node.body) visit(statement, [...parents, node]);
      return;
    }

    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
      scopes[scopes.length - 1].set(node.id.name, node.init);
    }

    if (isStr(node) && TARGET_RE.test(node.value)) {
      targets.add(node.value.startsWith('src/') ? node.value : `src/${node.value}`);
    }

    const inHelper = fn && helpers.has(fn);
    const line = node.loc ? node.loc.start.line : null;

    if (node.type === 'CallExpression' && node.callee) {
      const name = node.callee.type === 'Identifier'
        ? node.callee.name
        : (node.callee.type === 'MemberExpression' && node.callee.property.type === 'Identifier' ? node.callee.property.name : null);

      // 1) once-like helper call sites
      if (!inHelper && node.callee.type === 'Identifier' && helpers.has(name)) {
        const contract = helpers.get(name);
        const arg = node.arguments[contract.anchorIndex];
        const resolved = resolve(arg);
        const labelIdx = contract.names.indexOf('label');
        const lastArg = node.arguments[node.arguments.length - 1];
        const labelArg = labelIdx >= 0 && isStr(node.arguments[labelIdx])
          ? node.arguments[labelIdx]
          : (node.arguments.length > contract.anchorIndex + 2 && isStr(lastArg) ? lastArg : null);
        const replacement = resolve(node.arguments[contract.anchorIndex + 1]);
        anchors.push({
          label: labelArg ? labelArg.value : null,
          anchor: resolved ? resolved.value : null,
          kind: resolved ? resolved.kind : 'dynamic',
          argText: arg ? source.slice(arg.start, arg.end).slice(0, 200) : null,
          line,
          via: name,
          owner: fn,
          assertion: resolved ? (contract.exactlyOnce ? 'exactly-once:split' : 'helper (no count check)') : 'dynamic',
          mustExist: contract.mustExist,
          guarded: contract.guarded,
          preserves: replacementPreserves(node.arguments[contract.anchorIndex + 1], resolved ? resolved.value : null, source, resolve),
          mutates: true,
        });
      }

      // 2) inline .replace/.replaceAll
      if (node.callee.type === 'MemberExpression' && (name === 'replace' || name === 'replaceAll') && node.arguments.length >= 2) {
        const targetArg = node.arguments[0];
        const resolved = resolve(targetArg);
        const structural = !resolved && !isStr(targetArg) && targetArg.type !== 'TemplateLiteral';
        // Line-ending normalisation (`s.replace(/\r\n/g,'\n')`) is pre-processing, not an anchor.
        const normalisation = isEolNormaliser(resolved);
        if (!inHelper && !structural && !normalisation) {
          const replacement = resolve(node.arguments[1]);
          anchors.push({
            label: null,
            anchor: resolved ? resolved.value : null,
            kind: resolved ? resolved.kind : 'dynamic',
            argText: source.slice(targetArg.start, targetArg.end).slice(0, 200),
            line,
            via: name,
            owner: fn,
            assertion: null, // filled below from literalChecks
            mustExist: false,
            guarded: false,
            preserves: replacementPreserves(node.arguments[1], resolved ? resolved.value : null, source, resolve),
            mutates: true,
          });
        }
        if (!inHelper && structural) {
          anchors.push({
            label: null, anchor: null, kind: 'structural', argText: source.slice(targetArg.start, targetArg.end).slice(0, 200),
            line, via: name, owner: fn, assertion: 'structural', mustExist: false, guarded: false, preserves: null, mutates: true,
          });
        }
      }

      // 3) assertion evidence: split / indexOf / includes on a literal
      if (name === 'split' || name === 'indexOf' || name === 'includes') {
        const resolved = resolve(node.arguments[0]);
        if (resolved && resolved.kind === 'string') mark(resolved.value, name);
      }
    }

    for (const key of Object.keys(node)) {
      if (key === 'loc') continue;
      const value = node[key];
      if (Array.isArray(value)) {
        for (const child of value) if (child && typeof child.type === 'string') visit(child, [...parents, node]);
      } else if (value && typeof value.type === 'string') {
        visit(value, [...parents, node]);
      }
    }
  })(tree, []);

  // Slice-marker anchors: indexOf(constant) used to cut a region out of the target.
  const covered = new Set(anchors.filter((a) => a.anchor).map((a) => a.anchor));
  const hasBounds = /<\s*0\s*\|\|\s*\w+\s*<\s*\w+|<\s*0\s*\)\s*(?:throw|\{)|if\s*\(\s*[\w.]+\s*<\s*0\s*\)/.test(source);
  for (const [literal, kinds] of literalChecks) {
    if (!kinds.has('indexOf') || covered.has(literal)) continue;
    anchors.push({
      label: null, anchor: literal, kind: 'string', argText: JSON.stringify(literal).slice(0, 200),
      line: null, via: 'indexOf', owner: null,
      assertion: hasBounds ? 'indexOf-bounds (no uniqueness)' : 'indexOf (unchecked)',
      mustExist: false, guarded: false, preserves: null, mutates: false,
    });
  }

  // Fill assertion strength for inline replaces from the literal check map.
  for (const a of anchors) {
    if (a.assertion) continue;
    const checks = a.anchor ? literalChecks.get(a.anchor) : null;
    if (checks && checks.has('split')) a.assertion = 'exactly-once:split';
    else if (checks && checks.has('indexOf')) a.assertion = 'indexOf-bounds (no uniqueness)';
    else if (checks && checks.has('includes')) a.assertion = 'includes-presence';
    else a.assertion = 'none';
  }

  for (const a of anchors) a.brittle = brittleness(a);

  return {
    file: relPath,
    trackedAtHead: tracked,
    lineCount: source.split('\n').length,
    sha256: crypto.createHash('sha256').update(source).digest('hex'),
    targets: [...targets].sort(),
    structural: /\bacorn\b|ClassDeclaration|body\.find\(|ast\.body/.test(source),
    anchors,
  };
}

// Fragility classification with explicit reasons.
function brittleness(anchor) {
  if (anchor.kind === 'structural') return { level: 'structural', reasons: ['无字符串锚点：靠 AST 结构定位'] };
  if (!anchor.anchor) return { level: 'dynamic', reasons: ['锚点在运行时拼接/插值，无法静态核对'] };
  const text = anchor.anchor;
  const reasons = [];
  if (anchor.kind === 'regex') {
    reasons.push('正则锚点：替换范围随上游格式漂移');
    if (text.length < 30) reasons.push(`正则主体过短(${text.length}字符)`);
    return { level: 'brittle', reasons };
  }
  if (text.length < MIN_STABLE_LEN) reasons.push(`短锚点(${text.length}字符 < ${MIN_STABLE_LEN})`);
  if (/(?:^|[^\w$])[A-Za-z][A-Za-z0-9_$]{0,3}\s*=(?!=)/.test(text)) reasons.push('依赖混淆局部变量名（如 a07=）');
  if (/0x[0-9a-fA-F]+/.test(text)) reasons.push('依赖混淆数字字面量（0x…）');
  if (/!0x[01]\b/.test(text)) reasons.push('依赖混淆布尔字面量（!0x1）');
  if (/\b[a-zA-Z]{1,2}\d{1,2}\b/.test(text)) reasons.push('含混淆短标识符（如 a0b/bPR）');
  if (reasons.length) return { level: 'brittle', reasons };
  return { level: text.length >= MIN_STABLE_LEN * 2 ? 'stable' : 'caution', reasons: [] };
}

// ------------------------------------------------------------------ inventory

function scopeFiles() {
  let tracked = new Set();
  try {
    const out = execFileSync('git', ['ls-files', 'scripts'], { cwd: ROOT, encoding: 'utf8' });
    tracked = new Set(out.split('\n').map((l) => l.trim()).filter(Boolean).map((p) => path.basename(p)));
  } catch {
    tracked = new Set();
  }
  const trackedOk = tracked.size > 0;
  const files = fs.readdirSync(SCRIPTS)
    .filter((f) => /^patch-.*\.mjs$/.test(f) && f !== SELF)
    .sort()
    .map((f) => `scripts/${f}`);
  files.push('scripts/apply-dev-transforms.mjs');
  return { files, tracked, trackedOk };
}

function wiredSet() {
  const text = fs.readFileSync(path.join(SCRIPTS, 'apply-dev-transforms.mjs'), 'utf8');
  const wired = new Set();
  for (const m of text.matchAll(/import\(\s*['"]\.\/(patch-[^'"]+\.mjs)['"]\s*\)/g)) wired.add(m[1]);
  for (const m of text.matchAll(/from\s+['"]\.\/(patch-[^'"]+\.mjs)['"]/g)) wired.add(m[1]);
  return wired;
}

// ------------------------------------------------------------------ findings

function buildFindings(patches, { strict, wired }) {
  const findings = [];

  for (const p of patches) {
    const real = p.anchors.filter((a) => a.kind !== 'structural');
    const usable = real.filter((a) => a.anchor);
    if (p.anchors.length === 0) {
      const structuralOnly = p.structural === true;
      findings.push({
        severity: structuralOnly ? 'warn' : 'error',
        code: structuralOnly ? 'ANCHORLESS_STRUCTURAL' : 'ANCHOR_MISSING', file: p.file, line: null,
        detail: structuralOnly
          ? '无字符串锚点：靠 AST/结构定位（acorn 解析目标文件），升级影响需单独评估'
          : '未提取到任何锚点：上游升级时无法预判会断在哪里',
      });
    } else if (usable.length === 0) {
      const structural = p.anchors.every((a) => a.kind === 'structural');
      findings.push({
        severity: 'warn', code: structural ? 'ANCHORLESS_STRUCTURAL' : 'ANCHOR_ALL_DYNAMIC', file: p.file, line: p.anchors[0].line,
        detail: structural
          ? '仅结构定位（acorn/AST/节点替换），无字符串锚点；升级风险需单独评估'
          : '全部锚点都是运行时拼接，静态无法核对',
      });
    }
    for (const a of p.anchors) {
      if (a.kind === 'dynamic') {
        findings.push({
          severity: usable.length ? 'warn' : 'error', code: 'ANCHOR_DYNAMIC', file: p.file, line: a.line,
          detail: `锚点无法静态解析：${a.argText}`,
        });
      }
    }
    if (p.trackedAtHead === false) {
      findings.push({
        severity: 'warn', code: 'PATCH_UNTRACKED', file: p.file, line: null,
        detail: '存在但 git HEAD 未跟踪（预存脏区里新增的补丁脚本），不计入 24 个构建期补丁基线',
      });
    }
    if (wired && p.file !== 'scripts/apply-dev-transforms.mjs' && !wired.has(path.basename(p.file))) {
      findings.push({
        severity: 'warn', code: 'PATCH_NOT_WIRED', file: p.file, line: null,
        detail: 'apply-dev-transforms.mjs 未引用该补丁，构建流程不会执行它',
      });
    }
    for (const t of p.targets) {
      if (!fs.existsSync(path.join(ROOT, t))) {
        findings.push({ severity: 'warn', code: 'TARGET_MISSING', file: p.file, line: null, detail: `目标文件不存在：${t}` });
      }
    }
  }

  // Duplicate anchors: only edits that rewrite the text count (indexOf probes do not).
  const byKey = new Map();
  for (const p of patches) {
    for (const a of p.anchors) {
      if (!a.anchor || a.kind === 'structural' || a.mutates === false) continue;
      const key = `${a.kind}\u0000${a.anchor}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push({
        file: p.file, owner: a.owner, label: a.label || a.owner || p.file, line: a.line,
        guarded: a.guarded, mustExist: a.mustExist, preserves: a.preserves,
      });
    }
  }
  for (const [key, hits] of byKey) {
    if (hits.length < 2) continue;
    const anchor = key.split('\u0000')[1];
    // Same patch re-using its own anchor (idempotent re-apply) is not a collision.
    const distinct = new Set(hits.map((h) => `${h.file}#${h.owner || ''}`));
    if (distinct.size < 2) {
      findings.push({
        severity: 'warn', code: 'ANCHOR_SELF_REPEAT', file: hits[0].file, line: hits[0].line,
        detail: `同一补丁重复使用同一锚点 ${hits.length} 次（幂等重放），不构成跨补丁撞车`,
        hits,
      });
      continue;
    }
    // A later edit is safe when it is marker-guarded or re-inserts the anchor it matches.
    const later = hits.slice(1);
    const unsafe = later.filter((h) => !h.guarded && h.preserves !== true);
    findings.push({
      severity: strict || unsafe.length > 0 ? 'error' : 'warn',
      code: 'ANCHOR_DUPLICATE',
      anchor,
      anchorKind: key.split('\u0000')[0],
      file: [...new Set(hits.map((h) => h.file))].join(' + '),
      line: hits[0].line,
      detail: `${hits.length} 个补丁共用同一锚点 ${JSON.stringify(anchor.slice(0, 120))}`
        + (unsafe.length
          ? `；其中 ${unsafe.length} 个补丁既无重入标记、也不保留锚点本身，重跑会插重复或吃掉后续补丁的落点`
          : `；后续 ${later.length} 个补丁均有重入标记或保留锚点（可叠放，但上游改这一处会同时打断 ${distinct.size} 个补丁）`),
      hits,
    });
  }
  return findings;
}

// ------------------------------------------------------------------ report

function summarize(patches, findings) {
  const all = patches.flatMap((p) => p.anchors);
  const count = (level) => all.filter((a) => a.brittle.level === level).length;
  return {
    patchFiles: patches.length,
    patchFilesTrackedAtHead: patches.filter((p) => p.trackedAtHead === true).length,
    patchFilesUntracked: patches.filter((p) => p.trackedAtHead === false).length,
    patchUnits: patches.reduce((n, p) => n + p.units.length, 0),
    anchors: all.length,
    anchorsString: all.filter((a) => a.kind === 'string').length,
    anchorsRegex: all.filter((a) => a.kind === 'regex').length,
    anchorsDynamic: count('dynamic'),
    anchorsStructural: count('structural'),
    anchorsStable: count('stable'),
    anchorsCaution: count('caution'),
    anchorsBrittle: count('brittle'),
    exactlyOnceChecked: all.filter((a) => a.assertion === 'exactly-once:split').length,
    boundsChecked: all.filter((a) => a.assertion.startsWith('indexOf-bounds')).length,
    noAssertion: all.filter((a) => a.assertion === 'none').length,
    errorCount: findings.filter((f) => f.severity === 'error').length,
    warnCount: findings.filter((f) => f.severity === 'warn').length,
  };
}

function attachOccurrences(patches) {
  const cache = new Map();
  const read = (rel) => {
    if (!cache.has(rel)) {
      const abs = path.join(ROOT, rel);
      cache.set(rel, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null);
    }
    return cache.get(rel);
  };
  for (const p of patches) {
    const haystacks = p.targets.map((t) => [t, read(t)]).filter(([, text]) => text != null);
    for (const a of p.anchors) {
      if (!a.anchor || a.kind !== 'string' || a.anchor.length < 8) continue;
      a.targetHits = {};
      for (const [t, text] of haystacks) a.targetHits[t] = text.split(a.anchor).length - 1;
    }
  }
}

function unitsOf(patch, sourceCache) {
  const exported = new Set();
  const text = sourceCache.get(patch.file);
  if (text) {
    const ast = parseScript(text);
    for (const node of ast.body) {
      if (node.type === 'ExportNamedDeclaration' && node.declaration) {
        if (node.declaration.type === 'FunctionDeclaration' && node.declaration.id) exported.add(node.declaration.id.name);
        if (node.declaration.type === 'VariableDeclaration') for (const d of node.declaration.declarations) exported.add(d.id.name);
      }
    }
  }
  const map = new Map();
  for (const a of patch.anchors) {
    const name = a.owner && exported.has(a.owner) ? a.owner : (a.owner || '(top level)');
    if (!map.has(name)) map.set(name, { name, anchors: 0, exactlyOnce: 0 });
    const u = map.get(name);
    u.anchors += 1;
    if (a.assertion === 'exactly-once:split') u.exactlyOnce += 1;
  }
  return [...map.values()];
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) return selftest();
  const asJson = argv.includes('--json');
  const strict = argv.includes('--strict');

  let patches;
  try {
    const { files, tracked, trackedOk } = scopeFiles();
    const sourceCache = new Map();
    patches = files.map((rel) => {
      const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      sourceCache.set(rel, source);
      const result = analyzeSource(source, rel, { tracked: trackedOk ? tracked.has(path.basename(rel)) : null });
      result.units = unitsOf(result, sourceCache);
      return result;
    });
    attachOccurrences(patches);
  } catch (error) {
    console.error(`patch-anchors-audit: analysis failed: ${error.message}`);
    process.exit(2);
  }

  const wired = wiredSet();
  const findings = buildFindings(patches, { strict, wired });
  const summary = summarize(patches, findings);
  let gitHead = 'unknown';
  try { gitHead = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { /* keep unknown */ }

  const payload = {
    generatedAt: new Date().toISOString(),
    gitHead,
    scope: 'scripts/patch-*.mjs + scripts/apply-dev-transforms.mjs (read-only static analysis)',
    summary,
    findings,
    patches,
  };

  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.writeFileSync(JSON_OUT, `${JSON.stringify(payload, null, 2)}\n`);

  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    printHuman(payload);
  }
  process.exit(summary.errorCount > 0 ? 1 : 0);
}

function printHuman(payload) {
  const { summary, findings, patches, gitHead } = payload;
  console.log('Patch anchor audit — build-time patch scripts (read-only static analysis)');
  console.log(`git HEAD ${gitHead} | artifact artifacts/patch-anchors.json`);
  console.log('');
  console.log(`scripts in scope      : ${summary.patchFiles}  (patch-*.mjs + apply-dev-transforms.mjs; tracked at HEAD ${summary.patchFilesTrackedAtHead}, untracked ${summary.patchFilesUntracked})`);
  console.log(`patch units           : ${summary.patchUnits}`);
  console.log(`anchors               : ${summary.anchors}  (string ${summary.anchorsString}, regex ${summary.anchorsRegex}, dynamic ${summary.anchorsDynamic}, structural ${summary.anchorsStructural})`);
  console.log(`  stable / caution / brittle : ${summary.anchorsStable} / ${summary.anchorsCaution} / ${summary.anchorsBrittle}`);
  console.log(`uniqueness assertions : exactly-once:split ${summary.exactlyOnceChecked}, indexOf-bounds ${summary.boundsChecked}, none ${summary.noAssertion}`);
  console.log('');
  console.log('per script                                                                 anchors  britt  checked  targets');
  for (const p of patches) {
    const brittle = p.anchors.filter((a) => a.brittle.level === 'brittle').length;
    const checked = p.anchors.filter((a) => a.assertion === 'exactly-once:split').length;
    const errs = findings.filter((f) => f.severity === 'error' && f.file.startsWith(p.file)).length;
    const structural = p.anchors.every((a) => a.kind === 'structural') || p.anchors.length === 0;
    const flag = errs ? 'ERR ' : structural ? 'AST ' : brittle ? 'FRAG' : 'ok  ';
    console.log(`${flag} ${p.file.padEnd(46)}${String(p.anchors.length).padStart(7)}${String(brittle).padStart(7)}${String(checked).padStart(9)}  ${p.targets.join(', ') || '-'}${p.trackedAtHead === false ? '  [untracked]' : ''}`);
  }
  console.log('');
  const errors = findings.filter((f) => f.severity === 'error');
  const warns = findings.filter((f) => f.severity === 'warn');
  console.log(`findings: ${errors.length} error(s), ${warns.length} warning(s)`);
  for (const f of errors) console.log(`  ERROR ${f.code.padEnd(20)} ${f.file}${f.line ? `:${f.line}` : ''} — ${f.detail}`);
  if (warns.length) {
    const byCode = new Map();
    for (const f of warns) byCode.set(f.code, (byCode.get(f.code) || 0) + 1);
    console.log(`  WARN  by code: ${[...byCode].map(([c, n]) => `${c}=${n}`).join(', ')}`);
    for (const f of warns.filter((w) => w.code === 'ANCHOR_DYNAMIC' || w.code === 'TARGET_MISSING' || w.code === 'PATCH_NOT_WIRED')) {
      console.log(`  warn  ${f.code.padEnd(20)} ${f.file}${f.line ? `:${f.line}` : ''} — ${f.detail}`);
    }
  }
  console.log('');
  const brittle = patches.flatMap((p) => p.anchors.filter((a) => a.brittle.level === 'brittle')
    .map((a) => ({ file: p.file, anchor: a.anchor, line: a.line, reasons: a.brittle.reasons })));
  console.log(`brittle anchors: ${brittle.length} (showing 25)`);
  for (const b of brittle.slice(0, 25)) {
    console.log(`  - ${b.file}${b.line ? `:${b.line}` : ''} ${JSON.stringify((b.anchor || '').slice(0, 60))} — ${b.reasons.join('；')}`);
  }
  console.log('');
  console.log(summary.errorCount ? `FAIL: ${summary.errorCount} error(s)` : 'PASS: no duplicate / missing anchor errors');
}

// ------------------------------------------------------------------ selftest

function selftest() {
  const helper = `function once(s,from,to,label){if(s.includes(to))return s;if(s.split(from).length!==2)throw Error(label);return s.replace(from,to);}\n`;
  const cases = [
    {
      name: 'two patches share an anchor, no guard -> ANCHOR_DUPLICATE error',
      files: [
        { rel: 'patch-fx-a.mjs', src: `function once(s,from,to,label){if(s.split(from).length!==2)throw Error(label);return s.replace(from,to);}\nexport function patchA(s){return once(s,'const anchor = 1;','const anchor = 2;','A');}` },
        { rel: 'patch-fx-b.mjs', src: `function once(s,from,to,label){if(s.split(from).length!==2)throw Error(label);return s.replace(from,to);}\nexport function patchB(s){return once(s,'const anchor = 1;','const anchor = 3;','B');}` },
      ],
      expect: (f) => f.some((x) => x.code === 'ANCHOR_DUPLICATE' && x.severity === 'error'),
    },
    {
      name: 'two guarded patches share an anchor -> ANCHOR_DUPLICATE warn',
      files: [
        { rel: 'patch-fx-c.mjs', src: `${helper}export function patchC(s){return once(s,'const anchor = 1;','const anchor = 2;','C');}` },
        { rel: 'patch-fx-d.mjs', src: `${helper}export function patchD(s){return once(s,'const anchor = 1;','const anchor = 3;','D');}` },
      ],
      expect: (f) => f.some((x) => x.code === 'ANCHOR_DUPLICATE' && x.severity === 'warn'),
    },
    {
      name: 'runtime-interpolated anchor -> ANCHOR_DYNAMIC',
      files: [{ rel: 'patch-fx-e.mjs', src: `${helper}export function patchE(s,m){return once(s,\`["\${m}"](a02){\`,'x','E');}` }],
      expect: (f) => f.some((x) => x.code === 'ANCHOR_DYNAMIC'),
    },
    {
      name: 'patch with no anchor at all -> ANCHOR_MISSING error',
      files: [{ rel: 'patch-fx-f.mjs', src: 'export function patchF(s){return s + "x";}\n' }],
      expect: (f) => f.some((x) => x.code === 'ANCHOR_MISSING' && x.severity === 'error'),
    },
    {
      name: 'exactly-once assertion is recognised',
      files: [{ rel: 'patch-fx-g.mjs', src: `${helper}export function patchG(s){return once(s,'const someLongEnoughAnchorName = 1;','const someLongEnoughAnchorName = 2;','G');}` }],
      expect: (f, patches) => patches[0].anchors.some((a) => a.assertion === 'exactly-once:split'),
    },
  ];

  let failed = 0;
  for (const testCase of cases) {
    const patches = testCase.files.map((f) => {
      const r = analyzeSource(f.src, f.rel, { tracked: true });
      r.units = [{ name: f.rel, anchors: r.anchors.length }];
      return r;
    });
    const findings = buildFindings(patches, { strict: false, wired: null }).filter((x) => x.code !== 'PATCH_NOT_WIRED');
    const ok = testCase.expect(findings, patches);
    if (!ok) failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${testCase.name}`);
    if (!ok) console.log(`     findings: ${JSON.stringify(findings.map((x) => `${x.severity}:${x.code}`))} anchors: ${JSON.stringify(patches.map((p) => p.anchors.map((a) => [a.kind, a.assertion])))}`);
  }
  console.log(failed ? `selftest FAILED (${failed}/${cases.length})` : `selftest passed (${cases.length}/${cases.length})`);
  process.exit(failed ? 1 : 0);
}

main();
