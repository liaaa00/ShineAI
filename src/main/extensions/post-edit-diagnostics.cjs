'use strict';

// P0-1: Post-Edit Instant Syntax & Structural Diagnostics (SWE-agent + OpenCode + Claude Code pattern).
//
// Runs a bounded (<1.5s), strictly single-file syntax check immediately after
// `edit_file`, `write_file`, or `apply_patch` succeeds on disk.
//
// Key anti-pitfall rules (learned from OpenCode #9102 & #16353):
// 1. NEVER mark a successful file edit as a tool failure (`isError: true`). The returned
//    banner explicitly states "file write SUCCEEDED" so models fix the syntax in-place
//    instead of blindly retrying the same `edit_file`.
// 2. Strictly scoped to ONLY the edited file(s) — never leaks unrelated workspace,
//    `.venv`, or `node_modules` diagnostics into the context window.
// 3. Returns empty string `''` when clean (zero token overhead on valid edits).

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFile } = require('node:child_process');

const MAX_FILE_BYTES = 1024 * 1024; // 1 MiB
const CHECK_TIMEOUT_MS = 4000;
const MAX_ERRORS_PER_FILE = 6;
const MAX_TOTAL_CHARS = 1200;

const IGNORED_SEGMENT_RE = /(?:^|[\\/])(node_modules|\.venv|venv|\.git|__pycache__|dist|out)(?:[\\/]|$)/i;

const tsCache = new Map(); // workspaceRoot -> typescript module | null
let babelParserCache = undefined;
let acornCache = undefined;
let pythonBinCache = undefined; // string | null | undefined

function loadBabelParser() {
  if (babelParserCache !== undefined) return babelParserCache;
  try {
    babelParserCache = require('@babel/parser');
  } catch {
    babelParserCache = null;
  }
  return babelParserCache;
}

function loadAcorn() {
  if (acornCache !== undefined) return acornCache;
  try {
    acornCache = require('acorn');
  } catch {
    acornCache = null;
  }
  return acornCache;
}

function parseWithBabel(source, { isTypeScript = false, isJsx = false, sourceType = 'unambiguous' } = {}) {
  const parser = loadBabelParser();
  if (!parser || typeof parser.parse !== 'function') return null;
  const plugins = [
    'classProperties',
    'classPrivateProperties',
    'classPrivateMethods',
    'dynamicImport',
    'importAttributes',
    'topLevelAwait',
    'optionalChaining',
    'nullishCoalescingOperator',
    'objectRestSpread',
    'numericSeparator',
    'logicalAssignment',
    'decorators-legacy',
  ];
  if (isTypeScript) plugins.push('typescript');
  if (isJsx) plugins.push('jsx');

  const tryParse = (st) => {
    const cleaned = source.startsWith('#!') ? source.replace(/^#![^\n]*/, '') : source;
    parser.parse(cleaned, {
      sourceType: st,
      allowReturnOutsideFunction: st === 'script',
      allowAwaitOutsideFunction: true,
      allowImportExportEverywhere: true,
      errorRecovery: false,
      plugins,
    });
  };

  try {
    tryParse(sourceType);
    return [];
  } catch (err) {
    // If `script` failed only because of ESM or vice versa, retry once with 'unambiguous'.
    if (sourceType !== 'unambiguous') {
      try {
        tryParse('unambiguous');
        return [];
      } catch (err2) {
        err = err2;
      }
    }
    const line = err?.loc?.line;
    const col = typeof err?.loc?.column === 'number' ? err.loc.column + 1 : null;
    const rawMsg = String(err?.message || 'SyntaxError').replace(/\s*\(\d+:\d+\)\s*$/, '').trim();
    const locPrefix = line ? `Line ${line}${col ? `:${col}` : ''}: ` : '';
    return [`${locPrefix}SyntaxError: ${rawMsg}`];
  }
}

function execFileAsync(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: CHECK_TIMEOUT_MS, maxBuffer: 65536, ...options }, (err, stdout, stderr) => {
      resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function positionToLineCol(source, pos) {
  const safePos = Math.max(0, Math.min(source.length, Number(pos) || 0));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < safePos; i += 1) {
    if (source.charCodeAt(i) === 10) {
      line += 1;
      lastNl = i;
    }
  }
  return { line, col: safePos - lastNl };
}

function checkJsonSyntax(source) {
  try {
    JSON.parse(source);
    return [];
  } catch (err) {
    const msg = String(err?.message || 'Invalid JSON').replace(/\s+/g, ' ').trim();
    const posMatch = msg.match(/position\s+(\d+)/i);
    if (posMatch) {
      const { line, col } = positionToLineCol(source, Number(posMatch[1]));
      return [`Line ${line}:${col}: ${msg}`];
    }
    return [msg];
  }
}

async function checkJsSyntaxNode(filePath, ext) {
  let source = '';
  try {
    source = await fs.promises.readFile(filePath, 'utf8');
  } catch {
    return [];
  }

  // 1. Sub-5ms in-process @babel/parser (handles JS, ESM, CJS, JSX cleanly with zero subprocess cost)
  const babelRes = parseWithBabel(source, {
    isTypeScript: false,
    isJsx: ext === '.jsx',
    sourceType: ext === '.mjs' ? 'module' : ext === '.cjs' ? 'script' : 'unambiguous',
  });
  if (babelRes !== null) return babelRes;

  // 2. Fallback: in-process acorn (zero subprocess cost)
  const acorn = loadAcorn();
  if (acorn && typeof acorn.parse === 'function') {
    const cleaned = source.startsWith('#!') ? source.replace(/^#![^\n]*/, '') : source;
    const modes = ext === '.mjs' ? ['module'] : ext === '.cjs' ? ['script'] : ['module', 'script'];
    let lastErr = null;
    for (const st of modes) {
      try {
        acorn.parse(cleaned, {
          ecmaVersion: 'latest',
          sourceType: st,
          allowReturnOutsideFunction: st === 'script',
          allowHashBang: true,
        });
        return [];
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) {
      const line = lastErr?.loc?.line;
      const col = typeof lastErr?.loc?.column === 'number' ? lastErr.loc.column + 1 : null;
      const msg = String(lastErr.message || 'SyntaxError').replace(/\s*\(\d+:\d+\)\s*$/, '').trim();
      return [`${line ? `Line ${line}${col ? `:${col}` : ''}: ` : ''}SyntaxError: ${msg}`];
    }
  }

  // 3. Fallback: in-process vm.Script for CJS / classic JS (never spawns slow 150MB electron.exe!)
  if (ext !== '.mjs') {
    const stripped = source.startsWith('#!') ? source.replace(/^#![^\n]*/, '') : source;
    if (!/^\s*(?:import\s|export\s)/m.test(stripped)) {
      try {
        new vm.Script(`(function(exports,require,module,__filename,__dirname){${stripped}\n})`, { filename: path.basename(filePath) });
        return [];
      } catch (err) {
        const stackMatch = String(err?.stack || '').match(/:(\d+)/);
        const loc = stackMatch ? `Line ${stackMatch[1]}: ` : '';
        return [`${loc}${err?.name || 'SyntaxError'}: ${err?.message || 'Invalid JS'}`];
      }
    }
  }

  return checkDelimitersFallback(source);
}

function loadLocalTypeScript(filePath, workspaceRoot) {
  const key = workspaceRoot || path.dirname(filePath);
  if (tsCache.has(key)) return tsCache.get(key);
  let ts = null;
  try {
    const searchPaths = [];
    if (workspaceRoot) searchPaths.push(workspaceRoot);
    searchPaths.push(path.dirname(filePath));
    const resolved = require.resolve('typescript', { paths: searchPaths });
    ts = require(resolved);
  } catch {
    ts = null;
  }
  if (tsCache.size > 32) tsCache.clear();
  tsCache.set(key, ts);
  return ts;
}

function checkDelimitersFallback(source) {
  // Lightweight lexical balance check (ignores strings, template literals, comments, regex-ish escapes).
  const stack = [];
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const closing = new Set(['}', ')', ']']);
  let line = 1;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let blockCommentStartLine = 1;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '\n') {
      line += 1;
      inLineComment = false;
      continue;
    }
    if (inLineComment) continue;
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; blockCommentStartLine = line; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }

    if (pairs[ch]) {
      stack.push({ ch, expected: pairs[ch], line });
    } else if (closing.has(ch)) {
      const top = stack[stack.length - 1];
      if (!top) return [`Line ${line}: Unexpected closing "${ch}" with no matching opening delimiter`];
      if (top.expected !== ch) {
        return [`Line ${line}: Mismatched closing "${ch}" (expected "${top.expected}" for "${top.ch}" opened at line ${top.line})`];
      }
      stack.pop();
    }
  }

  if (inBlockComment) return [`Line ${blockCommentStartLine}: Unclosed block comment "/*"`];
  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    return [`Line ${unclosed.line}: Unclosed "${unclosed.ch}" (missing "${unclosed.expected}")`];
  }
  return [];
}

function checkTsSyntax(filePath, source, workspaceRoot) {
  const ext = path.extname(filePath).toLowerCase();
  const babelRes = parseWithBabel(source, {
    isTypeScript: ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts',
    isJsx: ext === '.tsx' || ext === '.jsx',
    sourceType: 'unambiguous',
  });
  if (babelRes !== null) return babelRes;

  const ts = loadLocalTypeScript(filePath, workspaceRoot);
  if (ts && typeof ts.transpileModule === 'function') {
    try {
      const res = ts.transpileModule(source, {
        fileName: filePath,
        reportDiagnostics: true,
        compilerOptions: {
          jsx: ts.JsxEmit?.Preserve ?? 1,
          target: ts.ScriptTarget?.ESNext ?? 99,
          module: ts.ModuleKind?.ESNext ?? 99,
          allowJs: true,
        },
      });
      const diags = Array.isArray(res?.diagnostics) ? res.diagnostics : [];
      const errors = [];
      for (const d of diags) {
        // Only syntax errors (Category.Error === 1)
        if (d.category !== 1) continue;
        const msg = typeof ts.flattenDiagnosticMessageText === 'function'
          ? ts.flattenDiagnosticMessageText(d.messageText, ' ')
          : String(d.messageText || 'Syntax error');
        if (d.file && typeof d.start === 'number') {
          const lc = d.file.getLineAndCharacterOfPosition(d.start);
          errors.push(`Line ${lc.line + 1}:${lc.character + 1}: ${msg}`);
        } else {
          errors.push(msg);
        }
        if (errors.length >= MAX_ERRORS_PER_FILE) break;
      }
      return errors;
    } catch {
      return [];
    }
  }
  return checkDelimitersFallback(source);
}

async function resolvePythonBin() {
  if (pythonBinCache !== undefined) return pythonBinCache;
  for (const bin of process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']) {
    const { err } = await execFileAsync(bin, ['--version'], { timeout: 1000 });
    if (!err) {
      pythonBinCache = bin;
      return bin;
    }
  }
  pythonBinCache = null;
  return null;
}

async function checkPythonSyntax(filePath) {
  const pyBin = await resolvePythonBin();
  if (!pyBin) return [];
  const code = 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), filename=sys.argv[1])';
  const { err, stderr } = await execFileAsync(pyBin, ['-c', code, filePath]);
  if (!err) return [];
  const lines = (stderr || err.message || '').trim().split(/\r?\n/).filter(Boolean);
  const lineMatch = (stderr || '').match(/line\s+(\d+)/i);
  const lastLine = lines[lines.length - 1] || 'Python SyntaxError';
  if (lineMatch && !lastLine.includes(`line ${lineMatch[1]}`)) {
    return [`Line ${lineMatch[1]}: ${lastLine}`];
  }
  return [lastLine];
}

function checkCssSyntax(source) {
  let line = 1;
  let depth = 0;
  let firstOpenLine = 1;
  let inComment = false;
  let commentLine = 1;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '\n') { line += 1; continue; }
    if (inComment) {
      if (ch === '*' && next === '/') { inComment = false; i += 1; }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '/' && next === '*') { inComment = true; commentLine = line; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '{') {
      if (depth === 0) firstOpenLine = line;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth < 0) return [`Line ${line}: Unexpected closing "}" in CSS`];
    }
  }
  if (inComment) return [`Line ${commentLine}: Unclosed CSS comment "/*"`];
  if (depth > 0) return [`Line ${firstOpenLine}: Unclosed CSS block "{" (${depth} missing "}")`];
  return [];
}

function checkHtmlSyntax(source) {
  const errors = [];
  // 1. Check critical block tags (<script>, <style>) are properly closed
  for (const tag of ['script', 'style']) {
    const openRe = new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'gi');
    const closeRe = new RegExp(`</${tag}\\s*>`, 'gi');
    const opens = (source.match(openRe) || []).length;
    const closes = (source.match(closeRe) || []).length;
    if (opens > closes) {
      errors.push(`Unclosed <${tag}> tag (${opens} opening vs ${closes} closing)`);
    } else if (closes > opens) {
      errors.push(`Extra </${tag}> closing tag (${opens} opening vs ${closes} closing)`);
    }
  }

  // 2. Syntax-check inline JavaScript <script> blocks (non-module, non-JSON, non-src)
  const scriptRe = /<script([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match;
  while ((match = scriptRe.exec(source)) !== null) {
    const attrs = match[1] || '';
    const body = match[2] || '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeMatch = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i);
    const scriptType = typeMatch ? typeMatch[1].toLowerCase() : '';
    if (scriptType && !['text/javascript', 'application/javascript', 'module'].includes(scriptType)) {
      continue;
    }
    if (!body.trim()) continue;

    const lineOffset = source.slice(0, match.index).split('\n').length;
    if (scriptType === 'module') {
      const modErrors = parseWithBabel(body, { isTypeScript: false, isJsx: false, sourceType: 'module' }) ?? checkDelimitersFallback(body);
      for (const e of modErrors) {
        const lm = e.match(/^Line (\d+)(?::\d+)?: (.*)$/);
        if (lm) errors.push(`Line ${lineOffset + Number(lm[1]) - 1} (inline <script type="module">): ${lm[2]}`);
        else errors.push(`Inline <script type="module"> near line ${lineOffset}: ${e}`);
      }
    } else {
      try {
        new vm.Script(body, { filename: 'inline-script.js' });
      } catch (err) {
        const stackLine = String(err?.stack || '').match(/inline-script\.js:(\d+)/);
        const relLine = stackLine ? Number(stackLine[1]) : 1;
        const absLine = lineOffset + relLine - 1;
        errors.push(`Line ${absLine} (inline <script>): ${err?.name || 'SyntaxError'}: ${err?.message || 'Invalid JS'}`);
      }
    }
    if (errors.length >= MAX_ERRORS_PER_FILE) break;
  }

  return errors;
}

function checkSvgSyntax(source) {
  const errors = [];
  const hasSvgOpen = /<svg(?:\s|>)/i.test(source);
  const hasSvgClose = /<\/svg\s*>/i.test(source);
  if (hasSvgOpen && !hasSvgClose) {
    errors.push('Unclosed root <svg> element (missing </svg>)');
  }
  const trackedTags = new Set(['svg', 'g', 'defs', 'lineargradient', 'radialgradient', 'clippath', 'mask', 'filter', 'text', 'tspan', 'style', 'script']);
  const stripped = source.replace(/<!--[\s\S]*?-->/g, '');
  const tagRe = /<(\/?)([A-Za-z][A-Za-z0-9:_-]*)([^>]*?)(\/?)>/g;
  const stack = [];
  let m;
  while ((m = tagRe.exec(stripped)) !== null) {
    const isClose = m[1] === '/';
    const tag = m[2].toLowerCase();
    const isSelfClose = m[4] === '/';
    if (!trackedTags.has(tag) || isSelfClose) continue;
    const line = stripped.slice(0, m.index).split('\n').length;
    if (!isClose) {
      stack.push({ tag, line });
    } else {
      const top = stack[stack.length - 1];
      if (!top) {
        errors.push(`Line ${line}: Unexpected closing </${tag}> in SVG`);
        break;
      }
      if (top.tag !== tag) {
        errors.push(`Line ${line}: Mismatched SVG tag </${tag}> (expected </${top.tag}> opened at line ${top.line})`);
        break;
      }
      stack.pop();
    }
  }
  if (errors.length === 0 && stack.length > 0) {
    const last = stack[stack.length - 1];
    errors.push(`Line ${last.line}: Unclosed SVG <${last.tag}> tag`);
  }
  return errors;
}

async function checkSingleFileSyntax(filePath, options = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) return [];
  if (IGNORED_SEGMENT_RE.test(filePath)) return [];

  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return [];
  }
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FILE_BYTES) return [];

  const ext = path.extname(filePath).toLowerCase();
  if (!['.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.html', '.htm', '.svg', '.css'].includes(ext)) {
    return [];
  }

  let source = '';
  if (ext !== '.js' && ext !== '.mjs' && ext !== '.cjs' && ext !== '.py') {
    try {
      source = await fs.promises.readFile(filePath, 'utf8');
    } catch {
      return [];
    }
  }

  try {
    switch (ext) {
      case '.json':
        return checkJsonSyntax(source);
      case '.js':
      case '.mjs':
      case '.cjs':
        return await checkJsSyntaxNode(filePath, ext);
      case '.ts':
      case '.tsx':
      case '.jsx':
        return checkTsSyntax(filePath, source, options.workspaceRoot);
      case '.py':
        return await checkPythonSyntax(filePath);
      case '.html':
      case '.htm':
        return checkHtmlSyntax(source);
      case '.svg':
        return checkSvgSyntax(source);
      case '.css':
        return checkCssSyntax(source);
      default:
        return [];
    }
  } catch {
    return [];
  }
}

/**
 * Checks one or more edited files and returns a clearly-delimited diagnostic suffix
 * (or empty string `''` when all files are syntactically clean).
 */
async function runPostEditDiagnostics(filePaths, options = {}) {
  const list = Array.isArray(filePaths) ? filePaths : [filePaths];
  const unique = [...new Set(list.filter((p) => typeof p === 'string' && p.trim()))].slice(0, 8);
  if (unique.length === 0) return '';

  const allLines = [];
  for (const fp of unique) {
    const errs = await checkSingleFileSyntax(fp, options);
    if (errs.length > 0) {
      const base = path.basename(fp);
      for (const e of errs.slice(0, MAX_ERRORS_PER_FILE)) {
        allLines.push(`- ${base}: ${e}`);
      }
    }
  }

  if (allLines.length === 0) return '';
  let body = allLines.join('\n');
  if (body.length > MAX_TOTAL_CHARS) {
    body = body.slice(0, MAX_TOTAL_CHARS - 20) + '\n... (truncated)';
  }
  return `\n\n[Post-Edit Diagnostics — file write SUCCEEDED, fix these syntax issues before finishing]:\n${body}`;
}

module.exports = {
  checkSingleFileSyntax,
  runPostEditDiagnostics,
  checkJsonSyntax,
  checkHtmlSyntax,
  checkSvgSyntax,
  checkCssSyntax,
  checkDelimitersFallback,
};
