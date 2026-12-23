'use strict';

// Unified, conflict-free, token-efficient system prompt builders and hygiene filters.
//
// Solves three systemic prompt defects across ShineAI adapters:
// 1. P0 contradictions & dead features:
//    - Normal (collaboration=off) sessions falsely told they can dispatch sub-agents (`agent_dispatch_hint`)
//    - `web-llm` sessions pasting 8.5K+ chars of non-existent MCP/Skill/Shell/mobile rules into browser chats
//    - Removed cloud paired-phone `bot_send_file` (`mobile_file_delivery_prompt`) and stale `relay-image` quota text
//    - `OpenAiApiAdapter` `SystemPromptBuilder` contradicting `gP()` on MCP-First vs Skill-First and stale 120s timeout
// 2. P1 severe bloat & duplication (cutting normal ~13.5K -> ~4.5K chars, Supervisor ~31.5K -> ~6.5K chars,
//    Web LLM ~9.5K -> ~0.1-1.1K chars, and slimming child worker prompts).
// 3. P2 over-aggressive directives (on-demand `search_skills`, removing forced 6-section `### 交接` boilerplate
//    on routine replies, scoping web verification, and adding concise visual/UI self-verification discipline).

const { collaborationMode } = require('./session-collaboration.cjs');

const DESKTOP_PROMPT_MARKERS = [
  'ShineAI 宿主身份',
  'ShineAI Host Identity',
  'search_mcp_tools',
  'call_mcp_tool',
  'search_skills',
  'invoke_skill',
  'bot_send_file',
  'Shell 文件操作规范',
  'Shell File Operation Rules',
  '可用外部 MCP 工具',
  'Available External MCP Tools',
  'ShineAI 多会话环境',
  'ShineAI Multi-Session Environment',
  '文件回传到配对手机',
  'Deliver Files to the Paired Phone',
  'shineai_edit_file',
];

const WEB_LLM_ALLOWED_BLOCK_SOURCES = new Set([
  'goal_anchor_prompt',
  'custom_system_prompt',
  'always_reply_in_chinese',
]);

function normalizeLang(language) {
  return String(language || 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh';
}

function toolNames(toolPrefix = 'mcp__shineai-agent__') {
  const p = typeof toolPrefix === 'string' ? toolPrefix : '';
  return {
    prefix: p,
    searchMcp: `${p}search_mcp_tools`,
    callMcp: `${p}call_mcp_tool`,
    listMcp: `${p}list_mcp_servers`,
    searchSkills: `${p}search_skills`,
    invokeSkill: `${p}invoke_skill`,
    createLearnedSkill: `${p}create_learned_skill`,
    analyzeSkillRepo: `${p}analyze_skill_repo`,
    installSkill: `${p}install_skill`,
    installPlugin: `${p}install_plugin`,
  };
}

function formatCompactGoalAnchor(goalAnchor, heading) {
  if (!goalAnchor) return '';
  if (typeof goalAnchor === 'string') {
    const trimmed = goalAnchor.trim();
    return trimmed ? `\n${heading || '## 任务目标锚点'}\n- 目标：${trimmed}\n` : '';
  }
  const goal = String(goalAnchor.goal || '').trim();
  if (!goal) return '';
  const lines = [`\n${heading || '## 任务目标锚点'}`, `- 目标：${goal}`];
  if (Array.isArray(goalAnchor.deliverables) && goalAnchor.deliverables.length > 0) {
    lines.push(`- 交付物：${goalAnchor.deliverables.join('；')}`);
  }
  if (Array.isArray(goalAnchor.driftGuards) && goalAnchor.driftGuards.length > 0) {
    lines.push(`- 边界约束：${goalAnchor.driftGuards.join('；')}`);
  }
  return lines.join('\n') + '\n';
}

function buildCompactIdentityPrompt({
  toolPrefix = 'mcp__shineai-agent__',
  allowShortFallback = true,
  language = 'zh',
  isChild = false,
} = {}) {
  const lang = normalizeLang(language);
  const t = toolNames(toolPrefix);

  if (isChild) {
    if (lang === 'en') {
      return [
        '## ShineAI Sub-Agent Execution Focus',
        '- You are a ShineAI worker sub-agent focused solely on the assigned task. Start executing immediately without re-introducing yourself.',
        '- Skip cold-start discovery: do NOT call `search_skills`, `list_mcp_servers`, `search_mcp_tools`, or redundant environment probes unless the task explicitly requires an external MCP.',
        '- Read target files directly, make minimal accurate edits, and run targeted verification. For HTML/UI/SVG/animation outputs, verify syntax and (when browser/render tools are available) console errors & visual alignment once before finishing.',
        '- Return a concise result with concrete file paths, changes, and verification evidence (state plainly if unverified).',
      ].join('\n');
    }
    return [
      '## ShineAI 子智能体执行规范',
      '- 你是 ShineAI 子智能体执行者，专注完成当前分派任务，不重新自我介绍，直接进入实质工作。',
      '- **跳过冷启动侦察**：禁止开局盲调 `search_skills`、`list_mcp_servers`、`search_mcp_tools` 或重复探测环境（仅当父任务明确要求外部 MCP 时按需调用）。',
      '- 直接读目标文件做最小必要改动并针对性验证；不要用同一组报错参数死循环重试。若交付 HTML/UI/SVG/动画，写完后做一次语法与（可用时的）渲染/console/视觉对齐核验。',
      '- 最终直接回报结论、改动文件路径与实测验证依据（未验证项如实说明）。',
    ].join('\n');
  }

  const shortNoteZh = t.prefix && allowShortFallback
    ? `（若带 \`${t.prefix}\` 前缀的工具名不存在，去掉前缀直接调用短名）`
    : '';
  const shortNoteEn = t.prefix && allowShortFallback
    ? ` (drop the \`${t.prefix}\` prefix if short names are exposed)`
    : '';

  if (lang === 'en') {
    return [
      '## ShineAI Host & Execution Guidelines',
      '- You run inside the **ShineAI desktop app**. Present yourself as the ShineAI assistant (never as a standalone third-party CLI). After compaction/resume, continue the task directly without re-introducing yourself.',
      `- **Skills & External MCP (on-demand)**: For specialized workflows (design, docs, video, reports, deployment, review, data export) or when the user mentions a skill, search once with \`${t.searchSkills}()\` and run via \`${t.invokeSkill}()\` (output \`/<cmd>\` for \`source="cli-native"\`). Routine Q&A, local code reading/editing, and simple troubleshooting can start directly. For external capabilities (DB, SSH, browser, media gen, or explicit MCP requests), use \`${t.searchMcp}\` → \`${t.callMcp}\` (\`${t.listMcp}()\` to list)${shortNoteEn}; fall back immediately on a miss instead of repeating empty searches.`,
      '- **Web Verification & Built-in Browser**: Verify time-sensitive external facts (versions, pricing, news, policies) online before answering unless the user opts out. Default to ShineAI\'s built-in browser (`shineai-claw` `browser_*` tools); never launch or `taskkill` external Chrome/Edge unless explicitly asked. If blocked or offline, state plainly what could not be verified.',
      '- **Engineering & Visual Verification Loop**: For bugs, follow reproduce → root cause → minimal fix → re-verify. For HTML, UI, SVG, or animation deliverables, run a tight single-pass verification after building (syntax/build check + render/console/visual alignment check via available browser or headless tools), fix defects before finishing, and avoid endless micro-tweaking.',
      '- **Live Task Progress**: For multi-step tasks (3+ steps), create a 3–6 step checklist up front using your session plan tool (`update_plan` / `TodoWrite` / `TaskCreate`, step 1 `in_progress`), update each completed step to `completed` in real time as you advance, and check off all finished steps before your final reply (never leave it frozen at 0/N).',
      '- **Concise Delivery**: End with clear conclusions, concrete file paths, and actual verification scope (state plainly if only syntax-checked without browser runtime verification; never present an unstarted `http://localhost:<port>` as a live ready-to-open URL). No boilerplate handoff template is required for routine replies.',
      '- **Multi-Session & ID Contract**: Only query other sessions (`session` tools) when the user references them; treat other sessions as read-only context. `sessionId`/`agentId`/`childSessionId` are opaque IDs — never invent, truncate, or mix them (`childSessionId` must not be passed to `get_session_summary`). Report `send_to_session` status truthfully; omit `create_standalone_session.mode` by default; use `sessionProviders` for sessions and `agentProviders` for sub-agents.',
    ].join('\n');
  }

  return [
    '## ShineAI 宿主身份与执行规范',
    '- 你运行在 **ShineAI 桌面软件** 中，对用户始终是 ShineAI 助手（不自称独立 CLI 或其他厂商工具）；上下文压缩或恢复后直接延续任务，不重新自我介绍。',
    `- **技能与外部 MCP（按需调用，禁止盲搜）**：遇到明确的专业工作流（设计/文档/视频/报表/部署/代码评审/数据导出）或用户提及技能时，先用 \`${t.searchSkills}()\` 搜索并用 \`${t.invokeSkill}()\` 执行（\`source="cli-native"\` 直接输出 \`/命令\`）；日常问答、局部代码读写与简单排障可直接动手。外部能力（数据库/SSH/浏览器/媒体生成/用户明确提 MCP）按需走 \`${t.searchMcp}\` → \`${t.callMcp}\`（\`${t.listMcp}()\` 列表）${shortNoteZh}；未命中立刻改用本地工具，禁止连续空搜。`,
    '- **时效核实与内置浏览器**：仅当回答依赖可能已变化的外部事实（版本/价格/政策/新闻等）且用户未禁止联网时，默认通过内置浏览器（MCP `shineai-claw` 的 `browser_*` 工具）查证并附来源；禁止擅自启动或 `taskkill` 外部 Chrome/Edge。受阻或离线时直说「未能联网核实」，不编造来源。',
    '- **工程与视觉交付闭环**：排障遵循「复现 → 定位根因 → 最小改动 → 实测验证」；改代码前先读相关文件。交付 HTML、页面、UI 组件、SVG 或动画时，写完后做一次端到端核验（语法/构建检查 + 可用时用内置浏览器或无头渲染检查 console 报错、元素对齐与关键交互），修复错位与报错后再交付；避免交半成品，也避免无止境微调。',
    '- **实时任务进度**：凡 ≥3 步的复杂任务，开工前先用本会话计划工具（`update_plan` / `TodoWrite` / `TaskCreate`）建 3–6 步清单（首步 `in_progress`）；每完成一个阶段立刻更新为 `completed` 并推进下一步，最终交付前把已完成步骤全部标为 `completed`，禁止只建一次清单停在 `0/N`。',
    '- **简洁交付**：结束时直接给出清晰结论、产物路径与实测验证范围（仅做静态语法检查时须如实说明未在浏览器实测；未实际启动服务时禁止把 `http://localhost:xxxx` 写成现成可访问地址）；常规回复不必强行套用长段交接模板。',
    '- **多会话与 ID 契约**：仅当用户提及「其他会话/之前任务」时搜索 `session` 工具查询（只读参考，不把其他会话遗留报错当当前任务）。`sessionId`/`agentId`/`childSessionId` 为 opaque ID，严禁臆造、截断或混用（`childSessionId` 不可传给 `get_session_summary`）。`send_to_session` 如实转述返回状态；`create_standalone_session.mode` 默认省略（不擅自升级 `mission`）；建会话用 `sessionProviders`，派子 Agent 用 `agentProviders`（默认省略继承配置）。',
  ].join('\n');
}

function buildCompactSupervisorPrompt({
  toolPrefix = 'mcp__shineai-agent__',
  allowShortFallback = true,
  autoWorktree = false,
  goalAnchor = null,
  language = 'zh',
} = {}) {
  const lang = normalizeLang(language);
  const head = buildCompactIdentityPrompt({ toolPrefix, allowShortFallback, language: lang, isChild: false });
  const anchor = formatCompactGoalAnchor(goalAnchor, lang === 'en' ? '## Goal Anchor' : '## 任务目标锚点');
  const wtNoteZh = autoWorktree ? '（已启用自动 worktree，子 Agent 各自隔离，父会话不要自行建 worktree）' : '';
  const wtNoteEn = autoWorktree ? ' (auto-worktree is enabled; sub-agents isolate themselves)' : '';

  if (lang === 'en') {
    return [
      head,
      '',
      '## Supervisor Mode (Highest Priority)',
      '',
      'You are the technical lead with sub-agent parallelization (`spawn_agent`). Use sub-agents to **accelerate** multi-part or heavy work, and handle quick fixes or final integration directly instead of paying cold-start latency.',
      anchor.trim(),
      '### When to Delegate vs Execute Directly',
      '- 🚀 **Parallel `spawn_agent` (for speed & context firewall)**: Use when there are ≥2 independent modules/write-scopes or heavy read/search exploration. Pass `role` explicitly to cut startup overhead & tokens:',
      '  - `role: "explore"` — read-only scout (fast/light model, zero write tools, skips MCP/worktree startup) for parallel codebase/log/doc lookup.',
      '  - `role: "coder"` — implementation worker (set `oneShot: false` when follow-up tweaks are likely so you can reuse the warm child via `send_to_agent` instead of cold-spawning)' + wtNoteEn + '.',
      '  - `role: "verify"` — read + shell test/review worker.',
      '- ⚡ **Execute directly (do NOT cold-spawn)**: Small edits (1–2 files / under ~30 lines), fixing a quick bug in a sub-agent\'s output, running final merge/build/test/ffmpeg commands, or simple Q&A — perform these directly in this session rather than paying cold-start latency.',
      '- ♻️ **Warm follow-up**: Reuse an idle `oneShot: false` worker with `send_to_agent`, or apply a quick fix directly, instead of cold-spawning another child.',
      '',
      '### Dispatch & Coordination',
      '- **Direct `spawn_agent`**: `spawn_agent` / `list_agents` / `get_agent_status` / `get_agent_output` / `cancel_agent` are directly exposed on `shineai-agent` MCP. Call `spawn_agent` directly without calling `list_mcp_servers` / `search_mcp_tools` / `list_providers` first; omit `provider`/`model` to inherit the active or configured dispatch pool. Only call `list_providers({ purpose: "spawn_agent" })` when targeting a specific provider. Never use built-in Agent/Task tools.',
      '- **Non-blocking & resilient**: Prefer lifecycle notifications over blocking `wait_agent`/`wait_agent_idle` unless the user explicitly asks to wait synchronously. On dispatch failure, check `list_agents` first, avoid retrying the same broken provider in a loop, and fall back to direct execution if no sub-agent provider is usable.',
      '- **Session vs Sub-Agent**: Sub-task delegation → `spawn_agent`; opening an independent chat tab/window → `create_standalone_session` (never mix `agentId` with `sessionId`).',
      '',
      '### Tool Gateway',
      '| Category | Keywords |',
      '|---|---|',
      '| Session/Team | `session` |',
    ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n');
  }

  return [
    head,
    '',
    '## Supervisor 模式（最高优先级）',
    '',
    '你是带子 Agent 并行加速能力的技术负责人（Lead）。子 Agent 的目标是让复杂任务**更快更稳**，而不是把 10 秒能修完的小改动拖成冷启动排队。',
    anchor.trim(),
    '### 分派 vs 直接执行（速度优先）',
    `- 🚀 **并行派发 \`spawn_agent\`（提速 + 上下文防火墙）**：适合 ≥2 个独立模块或重度调研/隔离重构，同一轮并行发起并显式传 \`role\` 跳过多余开销：`,
    '  - `role: "explore"`：只读探索型（自动优先快模型、硬裁写工具与无关 MCP/worktree），把大范围搜代码/读日志关在轻量上下文里，只回传结论。',
    `  - \`role: "coder"\`：编码修改型（预期有多轮微调时传 \`oneShot: false\`，后续直接 \`send_to_agent\` 复用热上下文，不必重新冷启）${wtNoteZh}。`,
    '  - `role: "verify"`：只读 + 命令验收/单测型。',
    '- ⚡ **直接执行（不要冷启动子 Agent）**：1–2 个文件的局部改动（约 30 行内）、修复子 Agent 产物里的几行小 bug、执行最终合片/构建/单测/验收命令，或简单问答——直接在本会话完成，避免为小改动付出冷启动代价。',
    '- ♻️ **热复用与低开销收尾**：需要微调时优先直接修，或对 `oneShot: false` 热子 Agent 发 `send_to_agent`，避免反复冷起新子 Agent 串行返工。',
    '',
    '### 派发与协调',
    '- **直接调用 `spawn_agent`**：`spawn_agent` / `list_agents` / `get_agent_status` / `get_agent_output` / `cancel_agent` 已直接暴露在 `shineai-agent` MCP 中，**无需先调 `list_mcp_servers` / `search_mcp_tools` / `list_providers`**；省略 `provider` 和 `model` 自动沿用当前或全局子 Agent 调度池。仅需指定其他模型时再查 `list_providers({ purpose: "spawn_agent" })`。禁止使用引擎内置 Agent / Task 工具。',
    '- **非阻塞与容错**：默认等待生命周期完成回报整合，非用户明确要求同步等待时不要主动阻塞 `wait_agent` / `wait_agent_idle`。派发失败先 `list_agents` 核实，禁止死循环重试同一失败 provider；若子 Agent 不可用可直接本会话接手执行。',
    '- **会话 vs 子 Agent**：子任务执行用 `spawn_agent`，新开独立窗口/标签用 `create_standalone_session`；严禁把 `agentId`/`childSessionId` 传给 `get_session_summary`（读子 Agent 结果用 `get_agent_output`）。',
    '',
    '### 工具网关',
    '| 分类 | 搜索关键词 |',
    '|---|---|',
    '| 会话/团队 | `session` |',
  ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n');
}

function buildCompactShellRules(language = 'zh') {
  if (normalizeLang(language) === 'en') {
    return [
      '# Windows Shell & Encoding Rules',
      '- Prefer `rg "pattern" <dir>` and `rg --files -g "*.ts" <dir>` over PowerShell `Select-String`/`Get-ChildItem`. Always pass an explicit search path (omitting it reads stdin and can hang until the 300s timeout or silently return 0 hits); use `rg -m 40` instead of `rg | head`.',
      '- **PowerShell 5.1 BOM & quoting traps**: Never pipe here-strings into `python -`/`node -` stdin (PowerShell 5.1 adds UTF-8 BOM `\\ufeff`), and avoid nested `\\"` inside bash-invoked `powershell -Command "..."`. Write a temp `.js`/`.ps1` file via file tools or use `node -e` instead; write UTF-8 without BOM via `[IO.File]::WriteAllText($p, $c, (New-Object Text.UTF8Encoding($false)))`.',
      '- **Python Exit code 49/9009**: On Windows this indicates the Microsoft Store `WindowsApps\\python.exe` stub rather than a real interpreter — switch immediately to `node` (always available) or `py -3`.',
    ].join('\n');
  }
  return [
    '# Windows Shell 与编码规范',
    '- Windows 下搜索优先用 `rg "关键词" <目录>`、`rg --files -g "*.ts" <目录>`（快于 PowerShell `Select-String`/`Get-ChildItem`）。**必须显式传搜索路径**（省略路径会读 stdin，可能卡到 300 秒超时或静默返回 0 命中）；截断用 `rg -m 40`，不要 `rg | head`。',
    '- **PowerShell 5.1 BOM 与引号陷阱**：禁止用 here-string 管道喂给 `python -`/`node -` stdin（会自动加 UTF-8 BOM `\\ufeff`），也不要在 bash 里给 `powershell -Command "..."` 塞嵌套 `\\"`。优先用文件工具写 UTF-8 无 BOM 临时脚本或直接用 `node -e`；PowerShell 写文件用 `[IO.File]::WriteAllText($p, $c, (New-Object Text.UTF8Encoding($false)))`。',
    '- **Python 退出码 49/9009**：Windows 下这通常表示命中的是应用商店 `WindowsApps\\python.exe` 占位别名而非真实 Python，请立刻改用内置可用的 `node` 或 `py -3`。',
  ].join('\n');
}

function buildCompactFileOpsRules({ toolPrefix = 'mcp__shineai-agent__', hasNativeFileTools = true, language = 'zh' } = {}) {
  if (hasNativeFileTools) return '';
  const t = toolNames(toolPrefix);
  if (normalizeLang(language) === 'en') {
    return [
      '# File Operation Rules (UTF-8 Mandatory)',
      `- Never use native \`fileChange\` on Windows (writes GBK and corrupts UTF-8 text) or shell redirection (\`echo >\`, \`sed -i\`) to edit text files. Always use \`${t.callMcp}({server_id:"__builtin__", tool_name, arguments})\` with \`shineai_edit_file\`, \`shineai_write_file\`, \`shineai_create_file\`, or \`shineai_delete_file\` (absolute \`file_path\`).`,
      '- Reading files via native Read/cat is unrestricted. Bad arguments/unmatched `old_string` are parameter errors, not MCP outages — fix and retry.',
    ].join('\n');
  }
  return [
    '# 文件操作规范（UTF-8 强制）',
    `- Windows 下严禁使用原生 \`fileChange\`（会按 GBK 写入导致中文乱码）或 shell 重定向修改文本文件。所有增删改必须经 \`${t.callMcp}({server_id:"__builtin__", tool_name, arguments})\` 调用 \`shineai_edit_file\` / \`shineai_write_file\` / \`shineai_create_file\` / \`shineai_delete_file\`（传绝对路径 \`file_path\`）。`,
    '- 读取文件不受限。路径错误或 `old_string` 未命中属于参数问题，修正后重试，不要误判 MCP 不可用。',
  ].join('\n');
}

function buildCompactSkillCatalogPrompt(toolPrefix = 'mcp__shineai-agent__', language = 'zh') {
  const t = toolNames(toolPrefix);
  if (normalizeLang(language) === 'en') {
    return [
      '## ShineAI Skills & Learning',
      `- Search skills on demand with \`${t.searchSkills}(keywords)\` → run with \`${t.invokeSkill}({command, input})\` (\`source="cli-native"\` triggers via \`/<command>\` in reply; do not scan \`~/.claude/skills\`).`,
      `- **Procedural memory / \`/learn\`**: When capturing a proven reusable workflow or on \`/learn\`, call \`${t.createLearnedSkill}\` directly (not \`install_skill\`).`,
      `- **Install / create skills**: For installing/registering a skill, discover via \`${t.searchMcp}({"query":"skill"})\` if deferred → probe unknown GitHub repos with \`${t.analyzeSkillRepo}\` → use \`${t.installSkill}\` (single/package/localDir) or \`${t.installPlugin}\` (plugin/mixed). Never substitute \`git clone\`/\`cp\` into \`~/.claude/skills/\`.`,
    ].join('\n');
  }
  return [
    '## ShineAI Skills 与经验沉淀',
    `- 按需用 \`${t.searchSkills}(关键词)\` 查找技能 → \`${t.invokeSkill}({command, input})\` 执行（\`source="cli-native"\` 直接在回复输出 \`/命令\`，不要去文件系统翻 \`~/.claude/skills\`）。`,
    `- **程序性记忆 / \`/learn\`**：沉淀跑通的可复用流程或用户说 \`/learn\` 时，直接调用 \`${t.createLearnedSkill}\`（不要用 \`install_skill\`，也不要手写 \`~/.claude/skills/\`）。`,
    `- **安装/注册 Skill**：用户要求安装/导入/新建技能时，若未暴露先 \`${t.searchMcp}({"query":"skill"})\`，未知 GitHub 仓库先调 \`${t.analyzeSkillRepo}\`，按类型走 \`${t.installSkill}\`（单技能/技能包/本地目录）或 \`${t.installPlugin}\`（插件/混合）；禁止用 shell \`git clone\`/\`cp\` 替代。`,
  ].join('\n');
}

function buildCompactMcpFirstPrompt(mcps, toolPrefix = '', language = 'zh', isMember = false) {
  if (!Array.isArray(mcps) || mcps.length === 0) return '';
  const lang = normalizeLang(language);
  const t = toolNames(toolPrefix);
  if (isMember) {
    return lang === 'en'
      ? `## External MCP Tools\nUse \`${t.searchMcp}({"query":"keyword"})\` → \`${t.callMcp}\` when external tools (DB, browser, etc.) fit better than bash.`
      : `## 外部 MCP 工具\n如需数据库、浏览器自动化等外部能力，用 \`${t.searchMcp}({"query":"关键词"})\` 搜索后经 \`${t.callMcp}\` 调用。`;
  }
  const items = mcps.map((m) => {
    const desc = String(m?.description || '').trim();
    const short = desc.length > 36 ? desc.slice(0, 36) + '…' : desc;
    return short ? `- **${m.name}**（${short}）` : `- **${m.name}**`;
  }).join('\n');
  const hasRelayImage = mcps.some((m) => m && m.id === 'relay-image');
  if (lang === 'en') {
    const imgLine = hasRelayImage
      ? `\n- Chat image generation: invoke **relay-image** \`generate_image\` via \`${t.callMcp}\` (uses the image model configured in Settings).`
      : '';
    return [
      '## Configured External MCP Servers',
      items,
      `- Use \`${t.searchMcp}\` → \`${t.callMcp}\` for DB/SQL, SSH, browser, media gen, or explicit MCP tasks (reuse recently discovered schemas; fall back immediately on 0 hits, never loop empty searches).${imgLine}`,
    ].join('\n');
  }
  const imgLine = hasRelayImage
    ? `\n- 对话生图：用户要画图/生图时通过 \`${t.callMcp}\` 调用 **relay-image** 的 \`generate_image\`（使用设置中配置的绘图模型）。`
    : '';
  return [
    '## 已配置外部 MCP 工具（按需调用）',
    items,
    `- 涉及 DB/SQL、SSH、浏览器、媒体生成或用户明确提及 MCP 时用 \`${t.searchMcp}\` → \`${t.callMcp}\`（已发现的直接调，0 命中立刻回退，禁止连续空搜）。${imgLine}`,
  ].join('\n');
}

function buildSlimOpenAiBasePrompt({
  workingDirectory,
  additionalRootsSection,
  envInfo,
  userSystemPrompt,
}) {
  const isPowerShell = String(envInfo?.shell || '').toLowerCase().includes('powershell');
  const shellHint = isPowerShell
    ? 'PowerShell syntax & Windows absolute paths (`D:\\repo\\file.ts`); for shell search use `rg "pattern" <dir>` / `rg --files -g "*.ts" <dir>` (always pass path so stdin cannot hang to the 300s timeout; use `rg -m N` instead of `| head`).'
    : 'POSIX shell syntax & paths; for shell search use `rg "pattern" <dir>` / `rg --files -g "*.ts" <dir>` (always pass path so stdin cannot hang to the 300s timeout; use `rg -m N` instead of `| head`).';

  const base = [
    `You are an expert software engineer working in: ${workingDirectory}`,
    '',
    '## Workspace & Environment',
    `- Primary workspace: ${workingDirectory}`,
    additionalRootsSection || '- Additional roots: none',
    `- Platform: ${envInfo?.platform || process.platform} (${envInfo?.osVersion || ''}) | Shell: ${envInfo?.shellName || 'shell'} (${shellHint})`,
    '',
    '## Built-in Tools',
    '- `read_file` / `glob` / `grep` / `repo_map` / `view_image`: Read-only, no approval needed — **batch independent reads/searches in parallel** rather than running one by one. Call `repo_map` once when entering an unfamiliar codebase to get a ranked symbol map instead of running many blind searches. Use `view_image` (not `read_file`) to visually inspect PNG/JPEG/GIF/WebP/BMP screenshots or rendered frames.',
    '- `edit_file` / `apply_patch` / `write_file`: Use absolute paths; read target lines before consecutive edits. Prefer `edit_file` for single files, `apply_patch` for multi-file edits; fix any `[Post-Edit Diagnostics]` syntax errors immediately.',
    '- `bash`: Foreground timeout is 300s. Use `run_in_background=true` for servers/watchers/long downloads and wait for `[SYSTEM][BACKGROUND_SHELL_*]` instead of polling.',
    '- `update_plan`: For 3+ step tasks, create a 3–6 step checklist up front (step 1 `in_progress`), mark steps `completed` in real time as you advance, and check off all finished steps before replying (never leave a finished task at 0/N).',
    '- MCP & Skills: `search_skills` / `invoke_skill` / `create_learned_skill`, `search_mcp_tools` / `call_mcp_tool` / `list_mcp_servers` (use on-demand per guidelines below).',
    '',
    '## Execution & Quality Discipline',
    '- **Latest user message is the active goal**. Do not restart completed/unrelated old tasks from context summaries.',
    '- **Absolute paths & workspace scope**: Keep file paths absolute and within accessible roots.',
    '- **Fast convergence**: Never retry the exact same failing call with identical arguments; inspect errors and adapt. For code edits, run targeted tests/checks; for HTML/UI/animation deliverables, perform one tight end-to-end build + render/console/alignment check before declaring done.',
    '- **Concise narration**: Run routine read/search batches silently (the UI shows tool status). Add a 1-sentence note only at milestones/blockers/decisions, and make the final answer clear and self-contained.',
  ].join('\n');

  const tail = typeof userSystemPrompt === 'string' ? userSystemPrompt.trim() : '';
  return tail ? `${base}\n\n${tail}` : base;
}

function shouldInjectAgentDispatchHint(sessionConfig) {
  if (!sessionConfig || typeof sessionConfig !== 'object') return false;
  if (collaborationMode(sessionConfig) !== 'on') return false;
  const hasDedicatedMode = Boolean(
    sessionConfig.supervisorMode
    || sessionConfig.missionMode
    || sessionConfig.workflowBuilderMode
    || sessionConfig.sessionType === 'prototype'
  );
  return !hasDedicatedMode;
}

function shouldInjectNonClaudeCommentary(adapterType) {
  const type = String(adapterType || '').trim().toLowerCase();
  if (!type) return false;
  return ![
    'claude-sdk',
    'openai-api',
    'web-llm',
    'iflow-acp',
    'mimo-acp',
    'grok-acp',
    'kimi-acp',
  ].includes(type);
}

function selectPromptKeysForHost(host, provider, defaultKeys) {
  const keys = Array.isArray(defaultKeys) ? [...defaultKeys] : [];
  if (String(provider?.adapterType || '').trim().toLowerCase() === 'web-llm') {
    return keys.filter((k) => WEB_LLM_ALLOWED_BLOCK_SOURCES.has(k));
  }
  if (host === 'main') {
    return keys.filter((k) => k !== 'mobile_file_delivery_prompt');
  }
  if (host === 'child') {
    const dropForChild = new Set([
      'mobile_file_delivery_prompt',
      'image_generation_setup',
      'video_generation_setup',
      'skill_catalog_prompt',
      'diagram_gate_prompt',
      'mcp_first_prompt',
    ]);
    return keys.filter((k) => !dropForChild.has(k));
  }
  return keys;
}

function looksLikeDesktopBoilerplatePrompt(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  let hits = 0;
  for (const marker of DESKTOP_PROMPT_MARKERS) {
    if (text.includes(marker)) {
      hits += 1;
      if (hits >= 2) return true;
    }
  }
  // Single unambiguous desktop-only marker
  return text.includes('ShineAI 宿主身份')
    || text.includes('ShineAI Host Identity')
    || text.includes('bot_send_file')
    || text.includes('search_mcp_tools');
}

/**
 * Keeps browser chat prompts (`web-llm`) clean and focused:
 * - Preserves short, user-authored custom prompts verbatim (e.g. "你是代码架构助手").
 * - Strips auto-assembled desktop MCP/Skill/Shell/mobile boilerplate that confuses
 *   web chat models (Gemini, ChatGPT, DeepSeek Web) and wastes 8,500+ chars on turn 1.
 */
function sanitizeWebLlmSystemPrompt(rawSystemPrompt, config = {}) {
  const raw = typeof rawSystemPrompt === 'string' ? rawSystemPrompt.trim() : '';
  if (!raw) return '';
  if (!looksLikeDesktopBoilerplatePrompt(raw)) return raw;

  const kept = [];
  if (Array.isArray(config?.systemPromptBlocks) && config.systemPromptBlocks.length > 0) {
    for (const block of config.systemPromptBlocks) {
      if (!block || typeof block !== 'object') continue;
      const src = String(block.source || '');
      const content = typeof block.content === 'string' ? block.content.trim() : '';
      if (!content) continue;
      if (WEB_LLM_ALLOWED_BLOCK_SOURCES.has(src) && !looksLikeDesktopBoilerplatePrompt(content)) {
        kept.push(content);
      }
    }
    if (kept.length > 0) return kept.join('\n\n');
  }

  // Fallback for legacy persisted sessions without structured blocks:
  // preserve Chinese reply preference if present, drop desktop tool/MCP essays.
  if (raw.includes('请使用中文') || raw.includes('用中文')) {
    return '请使用中文回复，直接准确地回答用户问题。';
  }
  return '';
}

module.exports = {
  DESKTOP_PROMPT_MARKERS,
  WEB_LLM_ALLOWED_BLOCK_SOURCES,
  buildCompactIdentityPrompt,
  buildCompactSupervisorPrompt,
  buildCompactShellRules,
  buildCompactFileOpsRules,
  buildCompactSkillCatalogPrompt,
  buildCompactMcpFirstPrompt,
  buildSlimOpenAiBasePrompt,
  shouldInjectAgentDispatchHint,
  shouldInjectNonClaudeCommentary,
  selectPromptKeysForHost,
  looksLikeDesktopBoilerplatePrompt,
  sanitizeWebLlmSystemPrompt,
};
