'use strict';

// Anti-Cheat Quality Guardrails & Blast-Radius Protection.
// Inspired by:
// - affaan-m/ECC (`scripts/hooks/config-protection.js`, `block-no-verify.js`, `block-destructive-ops.js`):
//   prevents agents from silently weakening linter/typechecker configs to "make errors go away"
//   or passing `--no-verify` to bypass git quality hooks.
// - HKUDS/OpenHarness (`# Executing actions with care`): distinguishes safe local reversible edits
//   from destructive/hard-to-reverse operations.

const path = require('node:path');
const { parseToolArgumentsJson } = require('./tool-json-repair.cjs');

const FILE_MUTATION_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'create_file',
  'delete_file',
  'shineai_write_file',
  'shineai_edit_file',
  'shineai_create_file',
  'shineai_delete_file',
  'write',
  'edit',
]);

const SHELL_TOOLS = new Set(['bash', 'shell', 'run_command', 'localshellcall']);

const PROTECTED_QUALITY_CONFIG_RE = /(?:^|[\\/])(?:\.eslintrc(?:\.[a-z0-9]+)?|eslint\.config\.[a-z0-9]+|tsconfig(?:\.[a-z0-9_-]+)?\.json|biome\.jsonc?|\.oxlintrc\.json|\.prettierrc(?:\.[a-z0-9]+)?|prettier\.config\.[a-z0-9]+|ruff\.toml|\.ruff\.toml|mypy\.ini|\.flake8|pyproject\.toml)$/i;

const USER_ALLOWS_CONFIG_EDIT_RE = /\b(?:eslint|tsconfig|biome|oxlint|prettier|ruff|mypy|flake8|linter|lint\s*rules?|typecheck\s*config|pyproject\.toml|config\s+file)\b|配置|规则|eslint|tsconfig|放宽|关闭检查/i;

const CONFIG_WEAKENING_RE = new RegExp(
  [
    '"strict"\\s*:\\s*false',
    '"noImplicitAny"\\s*:\\s*false',
    '"strictNullChecks"\\s*:\\s*false',
    '"noUnusedLocals"\\s*:\\s*false',
    '"noUnusedParameters"\\s*:\\s*false',
    '"skipLibCheck"\\s*:\\s*true',
    '"ignoreBuildErrors"\\s*:\\s*true',
    '"ignoreDuringBuilds"\\s*:\\s*true',
    '\\bignore\\s*=\\s*\\[\\s*"(?:E|F|ALL)',
    '["\']off["\']\\s*[,}\\]]',
    '@ts-nocheck',
  ].join('|'),
  'i'
);

const NO_VERIFY_CMD_RE = /\bgit\s+(?:commit|push|merge|cherry-pick)\b[^;&|\n]*?(?:--no-verify(?:\b|$)|(?:^|\s)-n(?:\s|$))|(?:^|[;&|\s])(?:HUSKY|LEFTHOOK|SKIP_HOOKS)\s*=\s*(?:0|1|true)\b/i;
const USER_ALLOWS_NO_VERIFY_RE = /--no-verify|skip\s+(?:git\s+)?hooks?|跳过\s*(?:git\s*)?(?:钩子|校验|hook)|HUSKY=0/i;

const CATASTROPHIC_SHELL_RE = new RegExp(
  [
    '(?:^|[;&|\\s])rm\\s+-[a-z]*r[a-z]*f[a-z]*\\s+(?:/|~|\\$HOME|C:\\\\?\\s|"/"|\'/\')(?:\\s|$|[;&|])',
    '(?:^|[;&|\\s])(?:Remove-Item|ri|del)\\s+[^;&|\\n]*-Recurse[^;&|\\n]*-Force\\s+(?:C:\\\\?|"C:\\\\?"|/)(?:\\s|$)',
    '\\bgit\\s+push\\b[^;&|\\n]*(?:--force(?:-with-lease)?|-f\\b)[^;&|\\n]*\\b(?:main|master)\\b',
    '\\bgit\\s+push\\b[^;&|\\n]*\\b(?:main|master)\\b[^;&|\\n]*(?:--force(?:-with-lease)?|-f\\b)',
    '\\bgit\\s+reset\\s+--hard\\b',
  ].join('|'),
  'i'
);
const USER_ALLOWS_DESTRUCTIVE_RE = /--force|force[\s-]?push|reset\s+--hard|强制推送|强推|硬重置|清空重置/i;

const PLAN_MODE_MUTATING_SHELL_RE = new RegExp(
  [
    '(?:^|[;&|\\s])(?:rm|mv|cp|mkdir|rmdir|touch|chmod|chown|sed\\s+-i|perl\\s+-i|tee)\\b',
    '(?:^|[;&|\\s])(?:Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|New-Item)\\b',
    '(?:^|[;&|\\s])git\\s+(?:commit|push|merge|rebase|reset|checkout\\s+--|clean|apply|cherry-pick|stash\\s+(?:drop|pop|apply))\\b',
    '(?:^|[;&|\\s])(?:npm|pnpm|yarn|bun|pip|pip3|uv|cargo)\\s+(?:install|add|remove|uninstall|update|upgrade|publish)\\b',
    '(?:^|[^0-9&])>{1,2}\\s*(?!/dev/null\\b|null\\b|\\$null\\b|NUL\\b)[^>&\\s]',
  ].join('|'),
  'i'
);

function parseArgs(rawArgs) {
  if (rawArgs && typeof rawArgs === 'object') return rawArgs;
  if (typeof rawArgs !== 'string' || !rawArgs.trim()) return {};
  try {
    return parseToolArgumentsJson(rawArgs) || {};
  } catch {
    return {};
  }
}

function extractEditedPathsAndPayload(baseName, parsed) {
  const paths = [];
  let payload = '';
  if (baseName === 'apply_patch') {
    const patchText = String(parsed.patch ?? parsed.input ?? parsed.diff ?? '');
    payload = patchText;
    const re = /^\*\*\*\s+(?:Update|Add)\s+File:\s*(.+)$/gm;
    let m;
    while ((m = re.exec(patchText)) !== null) {
      if (m[1].trim()) paths.push(m[1].trim());
    }
  } else {
    const fp = parsed.file_path ?? parsed.filePath ?? parsed.path;
    if (typeof fp === 'string' && fp.trim()) paths.push(fp.trim());
    payload = String(parsed.new_string ?? parsed.newString ?? parsed.content ?? '');
  }
  return { paths, payload };
}

function isPlanArtifactPath(filePath) {
  const norm = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  return /(?:^|\/)(?:plan|plans|implementation_plan|architecture_plan)[^/]*\.md$/i.test(norm) ||
    /\/\.shineai\/plans\/[^/]+\.md$/i.test(norm);
}

/**
 * Inspect an upcoming tool call against active mode and quality/safety guardrails.
 * Returns `{ blocked: false }` or `{ blocked: true, code, message }`.
 */
function inspectToolCallGuardrails({
  toolName = '',
  rawArgs = null,
  latestUserText = '',
  agentMode = 'code',
} = {}) {
  const base = String(toolName || '').trim().split('__').pop().toLowerCase();
  const parsed = parseArgs(rawArgs);
  const userText = String(latestUserText || '');

  // 1. Plan mode (Architect read-only): block workspace mutations except plan markdown & update_plan.
  if (agentMode === 'plan') {
    if (FILE_MUTATION_TOOLS.has(base)) {
      const { paths } = extractEditedPathsAndPayload(base, parsed);
      const allPlanDocs = paths.length > 0 && paths.every(isPlanArtifactPath);
      if (!allPlanDocs) {
        return {
          blocked: true,
          code: 'plan_mode_readonly',
          message:
            '当前处于「规划模式（Plan / 只读架构）」，禁止直接修改项目代码文件。请继续只读分析，使用 update_plan 输出可执行方案，或告知用户切回「执行模式（Code）」后再实施修改。',
        };
      }
    }
    if (SHELL_TOOLS.has(base)) {
      const cmd = String(parsed.command ?? parsed.cmd ?? '');
      if (cmd && PLAN_MODE_MUTATING_SHELL_RE.test(cmd)) {
        return {
          blocked: true,
          code: 'plan_mode_readonly_shell',
          message:
            '当前处于「规划模式（Plan / 只读）」，禁止执行写入、安装或变更状态的 Shell 命令。仅允许只读查询/检查命令，请整理好方案等待用户切换到「执行模式（Code）」。',
        };
      }
    }
  }

  // 2. Anti-cheat linter/typechecker config protection (ECC `config-protection.js`)
  if (FILE_MUTATION_TOOLS.has(base) && !USER_ALLOWS_CONFIG_EDIT_RE.test(userText)) {
    const { paths, payload } = extractEditedPathsAndPayload(base, parsed);
    const touchedConfig = paths.find((p) => PROTECTED_QUALITY_CONFIG_RE.test(p));
    if (touchedConfig && CONFIG_WEAKENING_RE.test(payload)) {
      const baseFile = path.basename(touchedConfig);
      return {
        blocked: true,
        code: 'config_protection',
        message:
          `[质量门禁拦截] 检测到试图通过放宽配置文件（${baseFile}）的检查规则来绕过报错。请修复源码中的真实问题，不要削弱 linter/tsconfig 规则（除非用户明确要求修改该配置文件）。`,
      };
    }
  }

  // 3. Shell anti-cheat & catastrophic blast-radius guards
  if (SHELL_TOOLS.has(base)) {
    const cmd = String(parsed.command ?? parsed.cmd ?? '');
    if (cmd && NO_VERIFY_CMD_RE.test(cmd) && !USER_ALLOWS_NO_VERIFY_RE.test(userText)) {
      return {
        blocked: true,
        code: 'block_no_verify',
        message:
          '[质量门禁拦截] 禁止使用 `--no-verify` / `HUSKY=0` 跳过 Git 校验钩子。请先解决钩子报错再正常提交（除非用户明确要求跳过）。',
      };
    }
    if (cmd && CATASTROPHIC_SHELL_RE.test(cmd) && !USER_ALLOWS_DESTRUCTIVE_RE.test(userText)) {
      return {
        blocked: true,
        code: 'block_destructive_op',
        message:
          '[高危操作拦截] 检测到不可逆/高影响半径命令（如 `git reset --hard`、强推主分支或根目录递归删除），且用户未明确授权。请先向用户说明风险并取得明确确认后再执行。',
      };
    }
  }

  return { blocked: false };
}

module.exports = {
  FILE_MUTATION_TOOLS,
  SHELL_TOOLS,
  PROTECTED_QUALITY_CONFIG_RE,
  isPlanArtifactPath,
  inspectToolCallGuardrails,
};
