import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'artifacts/build-manifest.json'), 'utf8'));
for (const entry of manifest.files) {
  const source = fs.readFileSync(path.join(root, 'src', entry.path));
  const output = fs.readFileSync(path.join(root, 'out', entry.path));
  if (!source.equals(output) || crypto.createHash('sha256').update(output).digest('hex') !== entry.sha256) {
    throw new Error('Build mismatch: ' + entry.path);
  }
}

const html = fs.readFileSync(path.join(root, 'out/renderer/index.html'), 'utf8');
for (const match of html.matchAll(/(?:src|href)="(\.\/[^"#?]+)"/g)) {
  if (!fs.existsSync(path.resolve(root, 'out/renderer', match[1]))) {
    throw new Error('Missing renderer asset: ' + match[1]);
  }
}

function collectJsFiles(relDir, filterFn) {
  const absDir = path.join(root, relDir);
  if (!fs.existsSync(absDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile()) continue;
    if (!/\.(?:c|m)?js$/i.test(entry.name)) continue;
    if (filterFn && !filterFn(entry.name)) continue;
    results.push(`${relDir}/${entry.name}`);
  }
  return results;
}

const syntaxFileSet = new Set([
  'out/main/bootstrap.cjs',
  'out/main/index.js',
  'out/main/agent/AgentMCPServer.js',
  ...collectJsFiles('out/main/extensions'),
  ...collectJsFiles('out/main/runtime'),
  ...collectJsFiles('out/main/security'),
  ...collectJsFiles('out/preload'),
  ...collectJsFiles('out/renderer/assets', name => name.startsWith('dev-')),
  'out/renderer/assets/index-0LVJEr5c.js',
  'out/renderer/assets/index-DKmSc9lP.js',
]);
const syntaxFiles = [...syntaxFileSet].filter(rel => fs.existsSync(path.join(root, rel)));

function checkSyntax(relFile) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ['--check', path.join(root, relFile)], { encoding: 'utf8' }, (error, _stdout, stderr) => {
      if (error) reject(new Error(`Syntax error in ${relFile}:\n${stderr || error.message}`));
      else resolve();
    });
  });
}

const CONCURRENCY = 8;
let cursor = 0;
async function worker() {
  for (;;) {
    const idx = cursor++;
    if (idx >= syntaxFiles.length) return;
    await checkSyntax(syntaxFiles[idx]);
  }
}
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, syntaxFiles.length) }, () => worker()));

const required = ['better-sqlite3', 'node-pty', 'i18next', '@anthropic-ai/claude-agent-sdk', '@openai/codex', '@google/gemini-cli'];
for (const name of required) {
  if (!fs.existsSync(path.join(root, 'node_modules', name, 'package.json'))) {
    throw new Error('Missing required runtime dependency: ' + name);
  }
}
const main = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
if (main.includes('"http://127.0.0.1:19210/auth/oauth/callback"')) {
  throw new Error('Official OAuth port leaked into development runtime');
}
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const report = {
  version,
  outputFiles: manifest.files.length,
  outputMatchesSource: true,
  syntaxCheckedCount: syntaxFiles.length,
  syntaxFiles,
  requiredRuntimePackages: required,
  buildFingerprint: manifest.fingerprint,
  scope: 'Build integrity and full module syntax checks; real UI evidence is in smoke-report.json',
};
fs.writeFileSync(path.join(root, 'artifacts/verification.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, syntaxFiles: `${syntaxFiles.length} files verified` }, null, 2));
