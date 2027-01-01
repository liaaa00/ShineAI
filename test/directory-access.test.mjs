import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { patchDirectoryAccessMain } from '../scripts/patch-directory-access.mjs';

const require = createRequire(import.meta.url);
const directoryAccess = require('../src/main/extensions/directory-access.cjs');
const promptHygiene = require('../src/main/extensions/system-prompt-hygiene.cjs');
const toolGatePolicy = require('../src/main/extensions/tool-gate-policy.cjs');
const executionPolicy = require('../src/main/extensions/execution-policy.cjs');
const webTools = require('../src/main/extensions/web-llm-tools.cjs');
const { WebLlmAdapter } = require('../src/main/extensions/web-llm-adapter.cjs');
const { executeViewImage } = require('../src/main/extensions/openai-view-image.cjs');

test('directory-access enforces workspace / extended (homedir) / full while keeping system blacklist protected', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-dir-access-'));
  const workspace = path.join(tmpBase, 'workspace');
  const fakeHome = path.join(tmpBase, 'home');
  const fakeDesktop = path.join(fakeHome, 'Desktop');
  const outsideOther = path.join(tmpBase, 'other-drive');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(fakeDesktop, { recursive: true });
  fs.mkdirSync(outsideOther, { recursive: true });

  const wsFile = path.join(workspace, 'a.txt');
  const desktopFile = path.join(fakeDesktop, 'screenshot-note.txt');
  const otherFile = path.join(outsideOther, 'report.txt');
  fs.writeFileSync(wsFile, 'ok');
  fs.writeFileSync(desktopFile, 'desktop');
  fs.writeFileSync(otherFile, 'other');

  try {
    // 1. workspace mode: only workspace allowed
    assert.equal(directoryAccess.checkPathAccess(wsFile, { workspaceRoot: workspace, homeDir: fakeHome, directoryAccessMode: 'workspace' }).allowed, true);
    assert.equal(directoryAccess.checkPathAccess(desktopFile, { workspaceRoot: workspace, homeDir: fakeHome, directoryAccessMode: 'workspace' }).allowed, false);
    assert.equal(directoryAccess.checkPathAccess(otherFile, { workspaceRoot: workspace, homeDir: fakeHome, directoryAccessMode: 'workspace' }).allowed, false);

    // 2. extended mode: workspace + homeDir (Desktop/Documents) allowed, arbitrary outside folder blocked
    assert.equal(directoryAccess.checkPathAccess(wsFile, { workspaceRoot: workspace, homeDir: fakeHome, directoryAccessMode: 'extended' }).allowed, true);
    assert.equal(directoryAccess.checkPathAccess(desktopFile, { workspaceRoot: workspace, homeDir: fakeHome, directoryAccessMode: 'extended' }).allowed, true);
    assert.equal(directoryAccess.checkPathAccess(otherFile, { workspaceRoot: workspace, homeDir: fakeHome, directoryAccessMode: 'extended' }).allowed, false);

    // 3. full mode: workspace + Desktop + other non-system directories ALL allowed
    assert.equal(directoryAccess.checkPathAccess(wsFile, { workspaceRoot: workspace, homeDir: fakeHome, directoryAccessMode: 'full' }).allowed, true);
    assert.equal(directoryAccess.checkPathAccess(desktopFile, { workspaceRoot: workspace, homeDir: fakeHome, directoryAccessMode: 'full' }).allowed, true);
    assert.equal(directoryAccess.checkPathAccess(otherFile, { workspaceRoot: workspace, homeDir: fakeHome, directoryAccessMode: 'full' }).allowed, true);

    // 4. System blacklist ALWAYS rejected even in full mode (Windows & POSIX)
    const winSys = directoryAccess.checkPathAccess('C:\\Windows\\System32\\drivers\\etc\\hosts', {
      workspaceRoot: 'D:\\repo',
      directoryAccessMode: 'full',
      platform: 'win32',
      skipRealpath: true,
    });
    assert.equal(winSys.allowed, false);
    assert.equal(winSys.blacklisted, true);

    const winRoot = directoryAccess.checkPathAccess('C:\\', {
      workspaceRoot: 'D:\\repo',
      directoryAccessMode: 'full',
      platform: 'win32',
      skipRealpath: true,
    });
    assert.equal(winRoot.allowed, false);
    assert.equal(winRoot.blacklisted, true);

    const posixSys = directoryAccess.checkPathAccess('/etc/passwd', {
      workspaceRoot: '/home/dev/repo',
      directoryAccessMode: 'full',
      platform: 'linux',
      skipRealpath: true,
    });
    assert.equal(posixSys.allowed, false);
    assert.equal(posixSys.blacklisted, true);
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('OpenAI base system prompt reflects workspace / extended / full accurately without self-contradiction', () => {
  const fullPrompt = promptHygiene.buildSlimOpenAiBasePrompt({
    workingDirectory: 'D:\\AI\\ShineAI',
    directoryAccessMode: 'full',
    envInfo: { platform: 'Windows', osVersion: '11', shellName: 'PowerShell', shell: 'PowerShell' },
  });
  assert.ok(fullPrompt.includes('FULL ACCESS granted by user'));
  assert.ok(fullPrompt.includes('do NOT refuse') || fullPrompt.includes('instead of refusing'));
  assert.equal(fullPrompt.includes('- Additional roots: none'), false);

  const extPrompt = promptHygiene.buildSlimOpenAiBasePrompt({
    workingDirectory: 'D:\\AI\\ShineAI',
    directoryAccessMode: 'extended',
    envInfo: { platform: 'Windows', osVersion: '11', shellName: 'PowerShell', shell: 'PowerShell' },
  });
  assert.ok(extPrompt.includes('User Home access granted'));
  assert.ok(extPrompt.includes('Desktop'));

  const wsPrompt = promptHygiene.buildSlimOpenAiBasePrompt({
    workingDirectory: 'D:\\AI\\ShineAI',
    directoryAccessMode: 'workspace',
    envInfo: { platform: 'Windows', osVersion: '11', shellName: 'PowerShell', shell: 'PowerShell' },
  });
  assert.ok(wsPrompt.includes('Directory access mode: workspace'));
  assert.ok(wsPrompt.includes('- Additional roots: none'));
});

test('ClaudeSdkAdapter additionalDirectories + tool-gate-policy + execution-policy honor extended & full while protecting system/sensitive files', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-claude-access-'));
  const workspace = path.join(tmpBase, 'project');
  const fakeHome = path.join(tmpBase, 'home');
  const fakeDesktop = path.join(fakeHome, 'Desktop');
  const otherDir = path.join(tmpBase, 'external');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(fakeDesktop, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });

  const desktopFile = path.join(fakeDesktop, 'notes.md');
  const otherFile = path.join(otherDir, 'output.txt');
  const sshKey = path.join(fakeHome, '.ssh', 'id_rsa');

  try {
    // Claude additionalDirectories expansion
    const wsDirs = directoryAccess.resolveClaudeAdditionalDirectories({
      workingDirectory: workspace,
      directoryAccessMode: 'workspace',
      homeDir: fakeHome,
    });
    assert.equal(wsDirs.length, 0);

    const extDirs = directoryAccess.resolveClaudeAdditionalDirectories({
      workingDirectory: workspace,
      directoryAccessMode: 'extended',
      homeDir: fakeHome,
    });
    assert.ok(extDirs.includes(fakeDesktop));
    assert.equal(extDirs.includes(fakeHome), false, 'must prefer concrete user subdirs over raw homeDir root to avoid Claude CLI scanning entire home/.claude');

    const minimalHome = path.join(tmpBase, 'minimal-home');
    fs.mkdirSync(minimalHome, { recursive: true });
    const minimalDirs = directoryAccess.resolveClaudeAdditionalDirectories({
      workingDirectory: workspace,
      directoryAccessMode: 'extended',
      homeDir: minimalHome,
    });
    assert.ok(minimalDirs.includes(minimalHome), 'falls back to homeDir when no standard user subdirs exist');

    // Preserves claude_code preset when systemPrompt is initially undefined
    const presetPrompt = directoryAccess.appendDirectoryAccessToSystemPrompt(undefined, {
      directoryAccessMode: 'full',
      adapterType: 'claude-sdk',
    });
    assert.deepEqual(presetPrompt.type, 'preset');
    assert.equal(presetPrompt.preset, 'claude_code');
    assert.match(presetPrompt.append, /目录访问权限（完全访问）/);

    // Built-in `claude-code` provider has DB `adapter_type = NULL` (`adapterType: undefined`): must STILL preserve preset!
    const builtinPresetPrompt = directoryAccess.appendDirectoryAccessToSystemPrompt(undefined, {
      directoryAccessMode: 'full',
      adapterType: undefined,
      providerId: 'claude-code',
    });
    assert.deepEqual(builtinPresetPrompt.type, 'preset');
    assert.equal(builtinPresetPrompt.preset, 'claude_code');
    assert.match(builtinPresetPrompt.append, /目录访问权限（完全访问）/);

    // tool-gate-policy orientation
    assert.equal(
      toolGatePolicy.evaluateToolRuleWithOrientation({
        toolName: 'Write',
        toolInput: { file_path: desktopFile },
        workspaceRoot: workspace,
        directoryAccessMode: 'workspace',
        homeDir: fakeHome,
      }).decision,
      'ask'
    );
    assert.equal(
      toolGatePolicy.evaluateToolRuleWithOrientation({
        toolName: 'Write',
        toolInput: { file_path: desktopFile },
        workspaceRoot: workspace,
        directoryAccessMode: 'extended',
        homeDir: fakeHome,
      }).decision,
      'allow'
    );
    assert.equal(
      toolGatePolicy.evaluateToolRuleWithOrientation({
        toolName: 'Write',
        toolInput: { file_path: otherFile },
        workspaceRoot: workspace,
        directoryAccessMode: 'full',
        homeDir: fakeHome,
      }).decision,
      'allow'
    );
    // Sensitive credentials stay protected even in full mode
    assert.equal(
      toolGatePolicy.evaluateToolRuleWithOrientation({
        toolName: 'Write',
        toolInput: { file_path: sshKey },
        workspaceRoot: workspace,
        directoryAccessMode: 'full',
        homeDir: fakeHome,
      }).decision,
      'ask'
    );
    assert.equal(
      toolGatePolicy.isHighRiskAsk('Write', { file_path: sshKey }, workspace, { directoryAccessMode: 'full', homeDir: fakeHome }),
      true
    );
    assert.equal(
      toolGatePolicy.isHighRiskAsk('Write', { file_path: otherFile }, workspace, { directoryAccessMode: 'full', homeDir: fakeHome }),
      false
    );

    // execution-policy PreToolUse hook honors live session directoryAccessMode
    const fakeAdapter = {
      sessionManager: {
        getSession: () => ({
          workingDirectory: workspace,
          config: { permissionMode: 'balanced', directoryAccessMode: 'full' },
          messages: [],
        }),
      },
      createPermissionHandler: () => async () => ({ behavior: 'allow' }),
    };
    const hook = executionPolicy.permissionHook(fakeAdapter, 'sess-claude', {
      permissionMode: 'balanced',
      directoryAccessMode: 'full',
    });
    const res = await hook.hooks[0]({ tool_name: 'Write', tool_input: { file_path: otherFile } });
    assert.equal(res.hookSpecificOutput.permissionDecision, 'allow');
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('WebLlmAdapter & web-llm-tools enforce 3-tier directoryAccessMode and support hot update', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-webllm-access-'));
  const workspace = path.join(tmpBase, 'workspace');
  const fakeHome = path.join(tmpBase, 'home');
  const fakeDesktop = path.join(fakeHome, 'Desktop');
  const externalDir = path.join(tmpBase, 'external');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(fakeDesktop, { recursive: true });
  fs.mkdirSync(externalDir, { recursive: true });
  const desktopFile = path.join(fakeDesktop, 'readme.txt');
  const externalFile = path.join(externalDir, 'notes.txt');
  fs.writeFileSync(desktopFile, 'hello from desktop');
  fs.writeFileSync(externalFile, 'hello from external');

  try {
    const rtWs = webTools.createToolRuntime({ workspaceRoot: workspace, permissionMode: 'balanced', directoryAccessMode: 'workspace', homeDir: fakeHome, approvals: null });
    assert.equal(rtWs.decide({ name: 'Read', input: { file_path: desktopFile } }).decision, 'ask');

    const rtExt = webTools.createToolRuntime({ workspaceRoot: workspace, permissionMode: 'balanced', directoryAccessMode: 'extended', homeDir: fakeHome, approvals: null });
    assert.equal(rtExt.decide({ name: 'Read', input: { file_path: desktopFile } }).decision, 'allow');
    assert.equal(rtExt.decide({ name: 'Read', input: { file_path: externalFile } }).decision, 'ask');
    assert.ok(rtExt.protocolPrompt().includes('用户目录'));

    const rtFull = webTools.createToolRuntime({ workspaceRoot: workspace, permissionMode: 'balanced', directoryAccessMode: 'full', homeDir: fakeHome, approvals: null });
    assert.equal(rtFull.decide({ name: 'Read', input: { file_path: externalFile } }).decision, 'allow');
    assert.equal(rtFull.decide({ name: 'Write', input: { file_path: externalFile, content: 'x' } }).decision, 'allow');
    assert.ok(rtFull.protocolPrompt().includes('完全访问'));

    // Hot update on WebLlmAdapter
    const adapter = new WebLlmAdapter({ ephemeral: true, approvals: null });
    await adapter.startSession('web-1', { workingDirectory: workspace, directoryAccessMode: 'workspace' });
    assert.equal(adapter.updateDirectoryAccessMode('web-1', 'full'), true);
    assert.equal(adapter.sessions.get('web-1').config.directoryAccessMode, 'full');
    assert.equal(adapter.sessions.get('web-1').pendingAccessModeNotice, 'full');
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('installed ShineAI skills directories allow read-only access in workspace mode while keeping writes, credentials, and symlink escapes blocked', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-skill-ro-'));
  const workspace = path.join(tmpBase, 'workspace');
  const dataDir = path.join(tmpBase, 'ShineAI', 'Desktop');
  const skillsDir = path.join(dataDir, 'skills');
  const skillRefDir = path.join(skillsDir, 'dir_novel-to-drama', 'references');
  const outsideDir = path.join(tmpBase, 'outside-secret');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(skillRefDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const refFile = path.join(skillRefDir, 'adaptation.md');
  const envFile = path.join(skillsDir, 'dir_novel-to-drama', '.env');
  const keyFile = path.join(skillsDir, 'dir_novel-to-drama', 'id_rsa');
  const outsideFile = path.join(outsideDir, 'private.txt');
  fs.writeFileSync(refFile, '# Adaptation guide\n');
  fs.writeFileSync(envFile, 'SECRET=1\n');
  fs.writeFileSync(keyFile, 'PRIVATE KEY\n');
  fs.writeFileSync(outsideFile, 'do not leak\n');

  try {
    // 1. Read access to installed skill reference is allowed in workspace mode
    const readRes = directoryAccess.checkPathAccess(refFile, {
      workspaceRoot: workspace,
      directoryAccessMode: 'workspace',
      access: 'read',
      skillReadRoots: [skillsDir],
    });
    assert.equal(readRes.allowed, true);
    assert.equal(readRes.skillReadOnly, true);

    // 2. Write / default access to installed skill reference stays blocked in workspace mode
    const writeRes = directoryAccess.checkPathAccess(refFile, {
      workspaceRoot: workspace,
      directoryAccessMode: 'workspace',
      access: 'write',
      skillReadRoots: [skillsDir],
    });
    assert.equal(writeRes.allowed, false);
    const defaultRes = directoryAccess.checkPathAccess(refFile, {
      workspaceRoot: workspace,
      directoryAccessMode: 'workspace',
      skillReadRoots: [skillsDir],
    });
    assert.equal(defaultRes.allowed, false);

    // 3. Credentials / .env inside skills dir remain blocked even for read
    assert.equal(
      directoryAccess.checkPathAccess(envFile, {
        workspaceRoot: workspace,
        directoryAccessMode: 'workspace',
        access: 'read',
        skillReadRoots: [skillsDir],
      }).allowed,
      false
    );
    assert.equal(
      directoryAccess.checkPathAccess(keyFile, {
        workspaceRoot: workspace,
        directoryAccessMode: 'workspace',
        access: 'read',
        skillReadRoots: [skillsDir],
      }).allowed,
      false
    );

    // 4. Env var SHINEAI_DATA_DIR resolves <dataDir>/skills automatically
    const envRoots = directoryAccess.resolveShineAiSkillReadRoots({
      env: { SHINEAI_DATA_DIR: dataDir },
    });
    assert.ok(envRoots.includes(skillsDir));
    assert.equal(
      directoryAccess.checkPathAccess(refFile, {
        workspaceRoot: workspace,
        directoryAccessMode: 'workspace',
        access: 'read',
        env: { SHINEAI_DATA_DIR: dataDir },
      }).allowed,
      true
    );

    // 5. Symlink escape inside skillsDir pointing to outsideDir is blocked
    const linkDir = path.join(skillsDir, 'dir_novel-to-drama', 'escape-link');
    let linked = false;
    try {
      fs.symlinkSync(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch {}
    if (linked) {
      const escapedTarget = path.join(linkDir, 'private.txt');
      assert.equal(
        directoryAccess.checkPathAccess(escapedTarget, {
          workspaceRoot: workspace,
          directoryAccessMode: 'workspace',
          access: 'read',
          skillReadRoots: [skillsDir],
        }).allowed,
        false,
        'symlink escape out of skillsDir must be blocked'
      );
    }

    // 6. ClaudeSdkAdapter additionalDirectories includes existing skillReadRoots in workspace mode
    const claudeDirs = directoryAccess.resolveClaudeAdditionalDirectories({
      workingDirectory: workspace,
      directoryAccessMode: 'workspace',
      skillReadRoots: [skillsDir],
    });
    assert.ok(claudeDirs.includes(skillsDir));

    // 7. WebLlmAdapter tool runtime allows Read/LS/Grep on skill references in workspace mode, keeps Write/Edit ask
    const rtWs = webTools.createToolRuntime({
      workspaceRoot: workspace,
      permissionMode: 'balanced',
      directoryAccessMode: 'workspace',
      skillReadRoots: [skillsDir],
      approvals: null,
    });
    assert.equal(rtWs.decide({ name: 'Read', input: { file_path: refFile } }).decision, 'allow');
    assert.equal(rtWs.decide({ name: 'LS', input: { path: skillRefDir } }).decision, 'allow');
    assert.equal(rtWs.decide({ name: 'Grep', input: { pattern: 'Adaptation', path: skillRefDir } }).decision, 'allow');
    assert.equal(rtWs.decide({ name: 'Write', input: { file_path: refFile, content: 'overwrite' } }).decision, 'ask');
    assert.equal(rtWs.decide({ name: 'Edit', input: { file_path: refFile, old_string: 'a', new_string: 'b' } }).decision, 'ask');

    // 8. openai-view-image forwards { access: 'read' } to pathGuard.assertPathAllowed
    const imgPath = path.join(skillRefDir, 'sample.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    let observedOpts = null;
    const imgResult = await executeViewImage(
      {
        assertPathAllowed(target, label, opts) {
          observedOpts = opts;
          const check = directoryAccess.checkPathAccess(target, {
            workspaceRoot: workspace,
            directoryAccessMode: 'workspace',
            skillReadRoots: [skillsDir],
            access: opts?.access,
          });
          if (!check.allowed) throw new Error(check.reason || 'blocked');
          return check.resolvedPath;
        },
      },
      { file_path: imgPath }
    );
    assert.deepEqual(observedOpts, { access: 'read' });
    assert.match(imgResult, /^Image loaded: sample\.png/);
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('src/main/index.js has all directory-access patches applied and idempotent', () => {
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  const rerun = patchDirectoryAccessMain(main);
  assert.equal(rerun.changed, false);
  for (const marker of [
    '/* shine-dir-access-rze */',
    '/* shine-dir-access-d4e */',
    '/* shine-dir-access-glob */',
    '/* shine-dir-access-grep */',
    '/* shine-dir-access-gze */',
    '/* shine-dir-access-oai-sp */',
    '/* shine-dir-access-i2e */',
    '/* shine-dir-access-oai-hot */',
    '/* shine-dir-access-claude-dirs */',
    '/* shine-dir-access-claude-sp */',
    '/* shine-dir-access-claude-sp-preset */',
    '/* shine-dir-access-cli-sp */',
    '/* shine-dir-access-cli-sp-preset */',
    '/* shine-dir-access-hot-status */',
    '/* shine-dir-access-skill-ro-sig */',
    '/* shine-dir-access-skill-ro-rze */',
    '/* shine-dir-access-skill-ro-read */',
    '/* shine-dir-access-skill-ro-glob */',
    '/* shine-dir-access-skill-ro-grep */',
    '/* shine-dir-access-skill-ro-gze-sig */',
    '/* shine-dir-access-skill-ro-gze */',
    '/* shine-dir-access-skill-ro-acp-read */',
  ]) {
    assert.ok(main.includes(marker), `Missing marker ${marker}`);
  }
});
