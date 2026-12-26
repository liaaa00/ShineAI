import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const acorn = require('acorn');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function collectPatternNames(pattern, out) {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier':
      out.push(pattern.name);
      break;
    case 'ArrayPattern':
      for (const el of pattern.elements) collectPatternNames(el, out);
      break;
    case 'ObjectPattern':
      for (const prop of pattern.properties) {
        if (prop.type === 'RestElement') collectPatternNames(prop.argument, out);
        else collectPatternNames(prop.value, out);
      }
      break;
    case 'AssignmentPattern':
      collectPatternNames(pattern.left, out);
      break;
    case 'RestElement':
      collectPatternNames(pattern.argument, out);
      break;
    default:
      break;
  }
}

export function findConstReassignments(code, { sourceType = 'script', fileLabel = '<memory>' } = {}) {
  let ast;
  try {
    ast = acorn.parse(code, {
      ecmaVersion: 'latest',
      sourceType,
      locations: true,
      allowHashBang: true,
    });
  } catch (err) {
    if (sourceType === 'script' && /sourceType:\s*module/i.test(String(err?.message || ''))) {
      ast = acorn.parse(code, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        locations: true,
        allowHashBang: true,
      });
    } else {
      throw err;
    }
  }
  const hits = [];
  const scopes = [];
  const pushScope = () => scopes.push(new Map());
  const popScope = () => scopes.pop();
  const declare = (name, kind, scopeIdx = scopes.length - 1) => {
    scopes[scopeIdx].set(name, kind);
  };
  const lookup = (name) => {
    for (let i = scopes.length - 1; i >= 0; i -= 1) {
      if (scopes[i].has(name)) return scopes[i].get(name);
    }
    return null;
  };

  function hoistBlockDecls(stmts, scopeIdx) {
    for (const s of stmts || []) {
      if (!s) continue;
      if (s.type === 'VariableDeclaration' && (s.kind === 'const' || s.kind === 'let')) {
        for (const d of s.declarations) {
          const names = [];
          collectPatternNames(d.id, names);
          for (const n of names) declare(n, s.kind, scopeIdx);
        }
      } else if (s.type === 'FunctionDeclaration' && s.id) {
        declare(s.id.name, 'fn', scopeIdx);
      } else if (s.type === 'ClassDeclaration' && s.id) {
        declare(s.id.name, 'let', scopeIdx);
      } else if (s.type === 'ImportDeclaration') {
        for (const sp of s.specifiers) declare(sp.local.name, 'const', scopeIdx);
      } else if (s.type === 'ExportNamedDeclaration' && s.declaration) {
        hoistBlockDecls([s.declaration], scopeIdx);
      }
    }
  }

  function hoistVars(node, fnScopeIdx) {
    if (!node || typeof node.type !== 'string') return;
    if (
      node.type === 'FunctionDeclaration'
      || node.type === 'FunctionExpression'
      || node.type === 'ArrowFunctionExpression'
    ) {
      return;
    }
    if (node.type === 'VariableDeclaration' && node.kind === 'var') {
      for (const d of node.declarations) {
        const names = [];
        collectPatternNames(d.id, names);
        for (const n of names) {
          if (!scopes[fnScopeIdx].has(n)) declare(n, 'var', fnScopeIdx);
        }
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc') continue;
      const val = node[key];
      if (Array.isArray(val)) for (const c of val) hoistVars(c, fnScopeIdx);
      else if (val && typeof val.type === 'string') hoistVars(val, fnScopeIdx);
    }
  }

  function checkTarget(node, assignNode) {
    const names = [];
    collectPatternNames(node, names);
    for (const n of names) {
      if (lookup(n) === 'const') {
        const snippet = code
          .slice(Math.max(0, assignNode.start - 60), Math.min(code.length, assignNode.end + 60))
          .replace(/\r?\n/g, ' ');
        hits.push({
          file: fileLabel,
          name: n,
          line: assignNode.loc.start.line,
          col: assignNode.loc.start.column,
          snippet,
        });
      }
    }
  }

  function visit(node) {
    if (!node || typeof node.type !== 'string') return;

    if (node.type === 'Program') {
      pushScope();
      hoistBlockDecls(node.body, scopes.length - 1);
      for (const s of node.body) hoistVars(s, scopes.length - 1);
      for (const s of node.body) visit(s);
      popScope();
      return;
    }

    if (node.type === 'BlockStatement') {
      pushScope();
      hoistBlockDecls(node.body, scopes.length - 1);
      for (const s of node.body) visit(s);
      popScope();
      return;
    }

    if (
      node.type === 'FunctionDeclaration'
      || node.type === 'FunctionExpression'
      || node.type === 'ArrowFunctionExpression'
    ) {
      pushScope();
      if (node.type === 'FunctionExpression' && node.id) declare(node.id.name, 'fn');
      for (const p of node.params) {
        const names = [];
        collectPatternNames(p, names);
        for (const n of names) declare(n, 'param');
      }
      if (node.body.type === 'BlockStatement') {
        hoistBlockDecls(node.body.body, scopes.length - 1);
        for (const s of node.body.body) hoistVars(s, scopes.length - 1);
        for (const p of node.params) visit(p);
        for (const s of node.body.body) visit(s);
      } else {
        for (const p of node.params) visit(p);
        visit(node.body);
      }
      popScope();
      return;
    }

    if (node.type === 'ForStatement' || node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
      pushScope();
      const decl = node.init || node.left;
      if (decl && decl.type === 'VariableDeclaration' && (decl.kind === 'const' || decl.kind === 'let')) {
        for (const d of decl.declarations) {
          const names = [];
          collectPatternNames(d.id, names);
          for (const n of names) declare(n, decl.kind);
        }
      }
      if (node.type === 'ForStatement') {
        visit(node.init);
        visit(node.test);
        visit(node.update);
        visit(node.body);
      } else {
        visit(node.left);
        visit(node.right);
        visit(node.body);
      }
      popScope();
      return;
    }

    if (node.type === 'CatchClause') {
      pushScope();
      if (node.param) {
        const names = [];
        collectPatternNames(node.param, names);
        for (const n of names) declare(n, 'catch');
      }
      if (node.body) {
        hoistBlockDecls(node.body.body, scopes.length - 1);
        for (const s of node.body.body) visit(s);
      }
      popScope();
      return;
    }

    if (node.type === 'SwitchStatement') {
      visit(node.discriminant);
      pushScope();
      for (const c of node.cases) hoistBlockDecls(c.consequent, scopes.length - 1);
      for (const c of node.cases) {
        visit(c.test);
        for (const s of c.consequent) visit(s);
      }
      popScope();
      return;
    }

    if (node.type === 'AssignmentExpression') {
      checkTarget(node.left, node);
    } else if (node.type === 'UpdateExpression') {
      checkTarget(node.argument, node);
    }

    for (const key of Object.keys(node)) {
      if (key === 'loc') continue;
      const val = node[key];
      if (Array.isArray(val)) for (const c of val) visit(c);
      else if (val && typeof val.type === 'string') visit(val);
    }
  }

  visit(ast);
  return hits;
}

function listJsFiles(relDir) {
  const abs = path.join(root, relDir);
  if (!fs.existsSync(abs)) return [];
  return fs
    .readdirSync(abs, { withFileTypes: true })
    .filter((d) => d.isFile() && /\.(?:c|m)?js$/i.test(d.name))
    .map((d) => ({
      rel: `${relDir}/${d.name}`,
      sourceType: d.name.endsWith('.mjs') ? 'module' : 'script',
    }))
    .sort((a, b) => a.rel.localeCompare(b.rel));
}

test('AST const-reassignment detector catches direct, comma-list, destructured, and update assignments while allowing property mutation and shadowed lets', () => {
  assert.equal(findConstReassignments('const x = 1; x = 2;').length, 1);
  assert.equal(findConstReassignments('const a = 1, b = { toolResult: "" }; b = { ...b };').length, 1);
  assert.equal(findConstReassignments('const [k] = [1]; k = 2;').length, 1);
  assert.equal(findConstReassignments('const n = 0; n++;').length, 1);
  assert.equal(findConstReassignments('const o = { toolResult: "a" }; o.toolResult = "b";').length, 0);
  assert.equal(findConstReassignments('const x = 1; { let x = 2; x = 3; }').length, 0);
});

test('main, preload, renderer bundles and local extension modules contain zero assignments to const variables', () => {
  const targets = [
    { rel: 'src/main/bootstrap.cjs', sourceType: 'script' },
    { rel: 'src/main/index.js', sourceType: 'script' },
    { rel: 'src/preload/index.js', sourceType: 'script' },
    { rel: 'src/renderer/assets/index-0LVJEr5c.js', sourceType: 'module' },
    ...listJsFiles('src/main/extensions'),
    ...listJsFiles('src/main/runtime'),
    ...listJsFiles('src/main/security'),
    ...listJsFiles('src/remote-mobile'),
    ...listJsFiles('src/renderer/assets').filter((f) => path.basename(f.rel).startsWith('dev-')),
  ];

  const violations = [];
  for (const target of targets) {
    const abs = path.join(root, target.rel);
    if (!fs.existsSync(abs)) continue;
    const code = fs.readFileSync(abs, 'utf8');
    const hits = findConstReassignments(code, { sourceType: target.sourceType, fileLabel: target.rel });
    violations.push(...hits);
  }

  assert.equal(
    violations.length,
    0,
    `Found assignment(s) to const variables:\n${violations
      .map((v) => `  - ${v.file}:${v.line}:${v.col} [${v.name}] -> ${v.snippet}`)
      .join('\n')}`
  );
});

test('Claude tool_result error hint and spawnAgent MCP prune patches execute without const reassignment', async () => {
  const { patchResilienceV8Main } = await import('../scripts/patch-resilience-v8.mjs');
  const { patchHarnessV3Main } = await import('../scripts/patch-harness-v3.mjs');

  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.equal(patchResilienceV8Main(mainSrc).changed, false, 'patchResilienceV8Main must stay idempotent');
  assert.equal(patchHarnessV3Main(mainSrc).changed, false, 'patchHarnessV3Main must stay idempotent');

  // Verify the exact Claude tool_result snippet mutates a13.toolResult instead of reassigning const a13
  const claudeSample = `function f(a11, gJe, pJe) { const a12 = a11.content, a13=gJe(a12),a14=pJe(a12),a15=Boolean(a11["is_error"])&&!a14; return a13; }`;
  const patchedClaude = claudeSample.replace(
    'a13=gJe(a12),a14=pJe(a12),a15=Boolean(a11["is_error"])&&!a14;',
    'a13=gJe(a12),a14=pJe(a12),a15=Boolean(a11["is_error"])&&!a14;/* shine-v8-claude-err-hint */a15&&a13&&(a13["toolResult"]=require("./extensions/shell-encoding.cjs").appendShellErrorHint(a13["toolResult"],{isError:!0x0}));'
  );
  assert.equal(findConstReassignments(patchedClaude).length, 0);
  const res = new Function('require', `${patchedClaude}; return f({ content: 'Exit code 49', is_error: true }, (x) => ({ toolResult: x }), () => false);`)(
    (id) => (id === './extensions/shell-encoding.cjs' ? require('../src/main/extensions/shell-encoding.cjs') : require(id))
  );
  assert.match(res.toolResult, /Exit code 49/);
});
