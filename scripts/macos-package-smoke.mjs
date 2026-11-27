import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { root, openTestApp, completeOnboarding } from './electron-test-helper.mjs';
const report = JSON.parse(fs.readFileSync(path.join(root, 'artifacts/installer-mac/package-report.json'), 'utf8'));
const checks = {};
// Test the app inside the generated DMG, rather than just the staging directory.
const installRoot = path.join(root, '.test-data/mac-installer-' + Date.now());
const mount = path.join(installRoot, 'volume');
fs.mkdirSync(mount, { recursive: true });
const dmg=report.files.find(f=>f.endsWith('.dmg'));
if(dmg){
  const image = path.join(root, 'artifacts/installer-mac', path.basename(dmg));
  execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, image], { timeout: 120000 });
  try {
    execFileSync('ditto', [path.join(mount, 'ShineAI.app'), path.join(installRoot, 'ShineAI.app')]);
  } finally { execFileSync('hdiutil', ['detach', mount], { timeout: 120000 }); }
}else{
  const zip=path.join(root,'artifacts/installer-mac',path.basename(report.files.find(f=>f.endsWith('.zip'))));
  execFileSync('ditto',['-x','-k',zip,installRoot],{timeout:180000});
}
const exe = path.join(installRoot, 'ShineAI.app/Contents/MacOS/ShineAI');
const appRoot = path.resolve(path.dirname(exe), '../Resources/app');
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
execFileSync(exe, ['-e', `const r=require('node:module').createRequire(${JSON.stringify(path.join(appRoot, 'package.json'))}); const d=new (r('better-sqlite3'))(':memory:'); if(d.prepare('select 42 as n').get().n!==42)process.exit(2);d.close();const p=r('node-pty').spawn('/bin/sh',['-c','echo shineai-pty-ok'],{env:process.env});let out='';p.onData(s=>out+=s);p.onExit(e=>process.exit(e.exitCode || (out.includes('shineai-pty-ok')?0:1)));setTimeout(()=>process.exit(3),15000).unref();`], { env, timeout: 25000 });
checks.nativeDatabaseAndRealTerminal = true;
const bundledClaudeNative = path.join(appRoot, 'node_modules', `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`, 'claude');
const bundledClaudeJs = path.join(appRoot, 'node_modules', '@anthropic-ai/claude-agent-sdk/cli.js');
const claudeVersion = fs.existsSync(bundledClaudeNative)
  ? execFileSync(bundledClaudeNative, ['--version'], { timeout: 60000 }).toString().trim()
  : execFileSync(exe, [bundledClaudeJs, '--version'], { env, timeout: 60000 }).toString().trim();
assert.ok(claudeVersion); checks['@anthropic-ai/claude-agent-sdk'] = claudeVersion;
const codexVersion = execFileSync(exe, [path.join(appRoot, 'node_modules', '@openai/codex/bin/codex.js'), '--version'], { env, timeout: 60000 }).toString().trim();
assert.ok(codexVersion); checks['@openai/codex/bin/codex.js'] = codexVersion;
let app;
try {
  const opened = await openTestApp(path.join(root, '.test-data/mac-package'), { auth: 19471, meeting: 18241 }, exe);
  app = opened.app;
  const page = opened.page;
  await completeOnboarding(page);
  const runtime = await page.evaluate(() => window.development.getRuntimeInfo());
  assert.equal(runtime.officialCloud, 'removed');
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(w => { const p = w.webContents.getLastWebPreferences(); return p.sandbox && p.contextIsolation && !p.nodeIntegration; })));
  checks.packagedWorkbenchAndSandbox = true;
  await page.screenshot({ path: path.join(root, 'artifacts/installer-mac/workbench.png') });
} finally { if (app) await app.close(); }
fs.writeFileSync(path.join(root, 'artifacts/installer-mac/smoke-report.json'), JSON.stringify({ platform: process.platform, arch: process.arch, checks, scope: 'Packaged workbench, sandbox, native database/terminal and CLI startup; no real provider calls or physical Mac hardware interaction.' }, null, 2));
console.log(checks);
