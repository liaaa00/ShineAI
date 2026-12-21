import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { patchCodexShellEnv } from '../scripts/patch-codex-shell-env.mjs';
import { patchPlanNoAutocomplete } from '../scripts/patch-plan-no-autocomplete.mjs';

const require = createRequire(import.meta.url);
const { findWindowsGitBashDir, findRealWindowsPwshDir, isWindowsAppsDir, prependGitBashToEnv, isCodexShellCommandError } = require('../src/main/extensions/codex-shell-env.cjs');

test('prependGitBashToEnv places Git Bash ahead of Windows System32 and normalizes PATH casing', () => {
  const env = {
    Path: 'C:\\Windows\\System32;C:\\Users\\Asus\\AppData\\Local\\Programs\\Git\\cmd',
    LOCALAPPDATA: 'C:\\Users\\Asus\\AppData\\Local',
  };
  const existsSync = p => p.toLowerCase() === 'c:\\users\\asus\\appdata\\local\\programs\\git\\bin\\bash.exe';
  prependGitBashToEnv(env, { platform: 'win32', existsSync });
  assert.equal(env.Path, undefined);
  assert.equal(env.PATH.split(';')[0], 'C:\\Users\\Asus\\AppData\\Local\\Programs\\Git\\bin');
  assert.ok(env.PATH.indexOf('Git\\bin') < env.PATH.indexOf('System32'));

  // Never picks the broken WSL stub in System32
  const stubOnly = findWindowsGitBashDir({
    platform: 'win32',
    env: { CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Windows\\System32\\bash.exe' },
    existsSync: () => true,
    whereGit: () => [],
  });
  assert.notEqual(stubOnly?.toLowerCase(), 'c:\\windows\\system32');

  // Non-Windows is untouched
  const linuxEnv = { PATH: '/usr/bin:/bin' };
  prependGitBashToEnv(linuxEnv, { platform: 'linux', gitBashDir: 'C:\\Git\\bin' });
  assert.equal(linuxEnv.PATH, '/usr/bin:/bin');
});

test('prependGitBashToEnv avoids MSIX WindowsApps pwsh.exe alias when no standalone PowerShell 7 exists', () => {
  assert.equal(isWindowsAppsDir('C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps'), true);
  assert.equal(isWindowsAppsDir('C:\\Program Files\\PowerShell\\7'), false);

  // Case 1: Only MSIX WindowsApps pwsh.exe exists -> strip WindowsApps so Codex uses native powershell.exe
  const envAliasOnly = {
    PATH: [
      'C:\\Windows\\System32',
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0',
      'C:\\Users\\Asus\\AppData\\Local\\Programs\\Python\\Python312',
      'C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps',
    ].join(';'),
    SystemRoot: 'C:\\Windows',
  };
  const existsAliasOnly = p => new Set([
    'c:\\users\\asus\\appdata\\local\\programs\\git\\bin\\bash.exe',
    'c:\\users\\asus\\appdata\\local\\microsoft\\windowsapps\\pwsh.exe',
    'c:\\windows\\system32\\windowspowershell\\v1.0\\powershell.exe',
  ]).has(p.toLowerCase());
  prependGitBashToEnv(envAliasOnly, {
    platform: 'win32',
    gitBashDir: 'C:\\Users\\Asus\\AppData\\Local\\Programs\\Git\\bin',
    existsSync: existsAliasOnly,
  });
  const segs1 = envAliasOnly.PATH.split(';');
  assert.equal(segs1[0], 'C:\\Users\\Asus\\AppData\\Local\\Programs\\Git\\bin');
  assert.equal(segs1.some(s => /windowsapps/i.test(s)), false);
  assert.equal(segs1.some(s => /windowspowershell\\v1\.0/i.test(s)), true);
  assert.equal(segs1.some(s => /python312/i.test(s)), true);

  // Case 2: Real standalone PowerShell 7 exists -> prepend it ahead of WindowsApps
  const envWithRealPwsh = {
    PATH: 'C:\\Windows\\System32;C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps',
    ProgramFiles: 'C:\\Program Files',
  };
  const existsRealPwsh = p => new Set([
    'c:\\program files\\powershell\\7\\pwsh.exe',
    'c:\\users\\asus\\appdata\\local\\microsoft\\windowsapps\\pwsh.exe',
  ]).has(p.toLowerCase());
  assert.equal(findRealWindowsPwshDir({ platform: 'win32', env: envWithRealPwsh, existsSync: existsRealPwsh }), 'C:\\Program Files\\PowerShell\\7');
  prependGitBashToEnv(envWithRealPwsh, {
    platform: 'win32',
    gitBashDir: 'C:\\Git\\bin',
    existsSync: existsRealPwsh,
  });
  const segs2 = envWithRealPwsh.PATH.split(';');
  assert.equal(segs2[0], 'C:\\Git\\bin');
  assert.equal(segs2[1], 'C:\\Program Files\\PowerShell\\7');
  assert.ok(envWithRealPwsh.PATH.indexOf('PowerShell\\7') < envWithRealPwsh.PATH.indexOf('WindowsApps'));

  // Case 3: WindowsApps without pwsh.exe is left untouched
  const envNoPwshAlias = { PATH: 'C:\\Windows\\System32;C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps' };
  prependGitBashToEnv(envNoPwshAlias, {
    platform: 'win32',
    gitBashDir: 'C:\\Git\\bin',
    existsSync: () => false,
  });
  assert.equal(envNoPwshAlias.PATH.includes('WindowsApps'), true);
});

test('isCodexShellCommandError suppresses clean rg empty-result exit 1 while keeping real errors', () => {
  assert.equal(isCodexShellCommandError('pwsh.exe -Command "Get-Location"', 0, ''), false);
  assert.equal(
    isCodexShellCommandError('"C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe" -Command \'Get-Location; rg --files\'', 1, 'Path\n----\nC:\\Users\\Asus\\shineai\\scratch\\20261218'),
    false
  );
  assert.equal(
    isCodexShellCommandError('"C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe" -Command \'rg --files -g "*" .\'', 1, '(no output)'),
    false
  );
  // Real errors stay errors
  assert.equal(
    isCodexShellCommandError('"C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe" -Command \'Get-Location; rg --files audio\'', 1, 'Failed to create unified exec process: 目录名称无效。 (os error 267)'),
    true
  );
  assert.equal(
    isCodexShellCommandError('rg --files missing-dir', 2, 'rg: missing-dir: No such file or directory (os error 2)'),
    true
  );
  assert.equal(
    isCodexShellCommandError('pwsh.exe -Command "Test-Path a; Get-Item a"', 1, 'False'),
    true
  );
  assert.equal(
    isCodexShellCommandError('bash.exe -lc "cat > foo.py"', 1, '<3>WSL (338 - Relay) ERROR: execvpe(/bin/bash) failed: No such file or directory'),
    true
  );
});

test('main patches for codex shell env and plan no-autocomplete are applied and idempotent', () => {
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  assert.ok(main.includes('/* shine-codex-shell-env */'));
  assert.ok(main.includes('/* shine-codex-shell-error */'));
  assert.ok(main.includes('/* shine-plan-no-autocomplete */'));
  assert.equal(patchCodexShellEnv(), false);
  assert.equal(patchPlanNoAutocomplete(), false);
});

test('collaboration switch row never inherits solid-black pill switch fill and subagent avatars stay single-line', () => {
  const polish = fs.readFileSync(new URL('../src/renderer/assets/dev-design-polish.css', import.meta.url), 'utf8');
  assert.doesNotMatch(polish, /^button\[role="switch"\]\[aria-checked="true"\]\s*\{/m);
  assert.match(polish, /button\[role="switch"\]:not\(\[data-shine-collaboration\]\)\[aria-checked="true"\]/);
  assert.match(polish, /button\[role="switch"\]\[data-shine-collaboration\]\s*\{[^}]*background-color:\s*transparent\s*!important/);
  assert.match(polish, /\[data-subagent-roster\]\s+button\s*>\s*span:nth-of-type\(1\)\s*>\s*span\s*\{[^}]*white-space:\s*nowrap/);
});
