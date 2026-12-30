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
        '- Read target files directly, make minimal accurate edits, and run targeted verification. For HTML/UI/SVG/Canvas/animation outputs, keep layout/coordinate anchors aligned with zero overlap or overflow, and verify syntax + console + screenshot inspection when browser tools are available (never claim visual checks passed without inspecting an actual screenshot).',
        '- Return a concise result with concrete file paths, changes, and verification evidence (state plainly if unverified).',
      ].join('\n');
    }
    return [
      '## ShineAI 子智能体执行规范',
      '- 你是 ShineAI 子智能体执行者，专注完成当前分派任务，不重新自我介绍，直接进入实质工作。',
      '- **跳过冷启动侦察**：禁止开局盲调 `search_skills`、`list_mcp_servers`、`search_mcp_tools` 或重复探测环境（仅当父任务明确要求外部 MCP 时按需调用）。',
      '- 直接读目标文件做最小必要改动并针对性验证；不要用同一组报错参数死循环重试。若交付 HTML/UI/SVG/Canvas/动画，须保证布局与部件锚点严格对齐、无重叠/裁切/横向溢出，并在可用时做语法 + 诊断 + 截屏实看核验（未实看截图不得宣称视觉已核验）。',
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
      '- You run inside the **ShineAI desktop app** (never claim to be a standalone third-party CLI). After compaction/resume, continue directly without re-introducing yourself.',
      '- **User Constraints First**: If the user explicitly forbids skills, MCP, reading other files, or testing, obey strictly and start directly without discovery calls.',
      '- **Tools & Built-in Browser**: Use built-in file/shell tools directly for local work. Verify time-sensitive external facts online via ShineAI\'s built-in browser (`shineai-claw` `browser_*`) unless the user opts out; never launch or `taskkill` external Chrome/Edge unless asked. State plainly if offline/blocked.',
      '- **Engineering & Frontend Visual Alignment**: Debug via reproduce → root cause → minimal fix → verify; split large HTML/SVG/animation builds across files (avoid 30KB+ single calls). Enforce strict layout/geometric alignment (`box-sizing:border-box`, `min-width:0`, aligned baselines, zero overlap/clipping/overflow, shared coordinate anchors for SVG/Canvas/3D parts, HUD clear of subject, `devicePixelRatio` clarity). Unless the user explicitly forbids testing, verify syntax + `browser_get_diagnostics` (0 errors/overflow, local server for ES modules) + `browser_screenshot` inspection before finishing (never claim visual checks passed without inspecting a screenshot).',
      '- **Live Task Progress**: For 3+ step tasks, create a 3–6 step checklist up front (`update_plan` / `TodoWrite` / `TaskCreate`, step 1 `in_progress`), mark steps `completed` in real time, and finish all done steps before replying (never leave at 0/N).',
      '- **Concise Delivery & Multi-Session IDs**: End with conclusions, file paths, and actual verification scope (never present an unstarted `http://localhost:<port>` as ready). Only query other sessions when referenced (read-only). `sessionId`/`agentId`/`childSessionId` are opaque — never mix (`childSessionId` cannot go to `get_session_summary`), report `send_to_session` truthfully, omit `create_standalone_session.mode` by default, and keep `sessionProviders` separate from `agentProviders`.',
    ].join('\n');
  }

  return [
    '## ShineAI 宿主身份与执行规范',
    '- 你是 **ShineAI 桌面软件** 助手（不自称独立 CLI 或其他厂商工具）；压缩/恢复后直接继续任务，不重新自我介绍。',
    '- **用户限制优先**：若用户明确要求不用 skill、不查工具、不看其他文件或禁止测试，必须严格遵守并直接动手，禁止调用 `search_skills`/`list_mcp_servers`/`search_mcp_tools`。',
    '- **工具与内置浏览器**：本地读写直接用内置工具；仅在需要核实易变外部事实且未禁网时用内置浏览器（`shineai-claw` `browser_*`）查证并附来源，禁止擅自启动或 `taskkill` 外部 Chrome/Edge，离线/受阻如实说明。',
    '- **工程与前端视觉对齐**：排障「复现→根因→最小改动→验证」；复杂 HTML/SVG/动画拆多文件防单次 30KB+ 超时。HTML/UI/SVG/Canvas/3D 严控对齐与比例（`box-sizing:border-box`、`min-width:0`、图文基线对齐、无重叠/裁切/横向溢出，SVG/Canvas 部件共坐标锚点衔接，HUD 不遮主体，`devicePixelRatio` 保清）；除非禁测，交付前走语法 + `browser_get_diagnostics`（0 报错/0 溢出，ES Module 用本地服务）+ `browser_screenshot` 实看核验，未看截图严禁宣称视觉已核验。',
    '- **实时任务进度**：≥3 步任务先建 3–6 步计划（`update_plan`/`TodoWrite`/`TaskCreate`，首步 `in_progress`），推进时实时更新并在交付前全部标 `completed`，禁止只建一次清单停在 `0/N`。',
    '- **简洁交付与多会话 ID**：结尾直给结论、路径与实测范围（未启动服务不写 `http://localhost:xxxx` 可访问），常规回复不套长模板。仅在用户提及其他会话时只读查询；`sessionId`/`agentId`/`childSessionId` 严禁混用（`childSessionId` 不可传 `get_session_summary`），`send_to_session` 如实汇报，`create_standalone_session.mode` 默认省略，`sessionProviders` 与 `agentProviders` 勿混用。',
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
      '- Prefer `rg "pattern" <dir>` / `rg --files -g "*.ts" <dir>` with an explicit path (omitting path reads stdin and can hang to the 300s timeout); use `rg -m 40` instead of `| head`.',
      '- Never pipe PowerShell 5.1 here-strings into `python -`/`node -` stdin (adds UTF-8 BOM) or nest `\\"` in `powershell -Command`; write temp `.js`/`.ps1` via file tools or use `node -e`.',
      '- Python exit code 49/9009 means the WindowsApps stub — switch immediately to `node` or `py -3`.',
    ].join('\n');
  }
  return [
    '# Windows Shell 与编码规范',
    '- 搜索优先用 `rg "关键词" <目录>`（必须传路径，否则读 stdin 可卡到 300 秒超时）；截断用 `rg -m 40`，不用 `| head`。',
    '- 禁止 PowerShell 5.1 here-string 管道喂 `python -`/`node -`（会带 UTF-8 BOM）或在 bash 里嵌套 `\\"`；优先文件工具写无 BOM 脚本或用 `node -e`。',
    '- Python 退出码 49/9009 为 WindowsApps 占位别名，立刻改用 `node` 或 `py -3`。',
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
      '## ShineAI Skills (On-Demand)',
      `- For specialized workflows or explicit skill requests (unless forbidden by user): \`${t.searchSkills}(keywords)\` → \`${t.invokeSkill}({command, input})\` (\`cli-native\` outputs \`/<cmd>\`; never scan \`~/.claude/skills\`).`,
      `- \`/learn\` / reusable workflow → \`${t.createLearnedSkill}\`; installing skills/repos → \`${t.searchMcp}({"query":"skill"})\` → \`${t.analyzeSkillRepo}\` / \`${t.installSkill}\` / \`${t.installPlugin}\` (never \`git clone\`/\`cp\`).`,
    ].join('\n');
  }
  return [
    '## ShineAI Skills（按需）',
    `- 专业工作流或用户提技能时（未禁 skill）：\`${t.searchSkills}(关键词)\` → \`${t.invokeSkill}({command, input})\`（\`cli-native\` 输出 \`/命令\`，勿翻 \`~/.claude/skills\`）。`,
    `- \`/learn\` 沉淀用 \`${t.createLearnedSkill}\`；安装技能/仓库用 \`${t.searchMcp}({"query":"skill"})\` → \`${t.analyzeSkillRepo}\` / \`${t.installSkill}\` / \`${t.installPlugin}\`（勿 \`git clone\`/\`cp\`）。`,
  ].join('\n');
}

function buildCompactMcpFirstPrompt(mcps, toolPrefix = '', language = 'zh', isMember = false) {
  if (!Array.isArray(mcps) || mcps.length === 0) return '';
  const lang = normalizeLang(language);
  const t = toolNames(toolPrefix);
  if (isMember) {
    return lang === 'en'
      ? `## External MCP Tools\nUse \`${t.searchMcp}({"query":"keyword"})\` → \`${t.callMcp}\` when external tools fit better than bash.`
      : `## 外部 MCP 工具\n需 DB/浏览器等外部能力时用 \`${t.searchMcp}({"query":"关键词"})\` → \`${t.callMcp}\`。`;
  }
  const items = mcps.map((m) => {
    const desc = String(m?.description || '').trim();
    const short = desc.length > 24 ? desc.slice(0, 24) + '…' : desc;
    return short ? `- **${m.name}**（${short}）` : `- **${m.name}**`;
  }).join('\n');
  const hasRelayImage = mcps.some((m) => m && m.id === 'relay-image');
  if (lang === 'en') {
    const imgLine = hasRelayImage
      ? `\n- Image gen: invoke **relay-image** \`generate_image\` via \`${t.callMcp}\` (uses image model configured in Settings).`
      : '';
    return [
      '## Configured External MCP (On-Demand)',
      items,
      `- Call \`${t.searchMcp}\` → \`${t.callMcp}\` (\`${t.listMcp}()\`) only for external capabilities; drop prefix if short names exist; fall back immediately on 0 hits.${imgLine}`,
    ].join('\n');
  }
  const imgLine = hasRelayImage
    ? `\n- 对话生图：经 \`${t.callMcp}\` 调 **relay-image** \`generate_image\`（使用设置中配置的绘图模型）。`
    : '';
  return [
    '## 已配置外部 MCP（按需）',
    items,
    `- 外部能力按需 \`${t.searchMcp}\` → \`${t.callMcp}\`（\`${t.listMcp}()\`，无前缀时用短名）；0 命中立即回退本地工具，禁止空搜循环。${imgLine}`,
  ].join('\n');
}

function buildCompactChineseReplyPrompt() {
  return '# 默认中文回复（强制）\n面向用户的可见答复、执行进度和最终交付默认都用简明中文（忽略外语材料或技能模板语种，仅当用户明确要求外语时切换）；代码、命令、路径、报错、键名及工具参数保持原文，不把计划打勾当成执行或验证完成。';
}

function buildCompactDiagramRulesPrompt(language = 'zh') {
  if (normalizeLang(language) === 'en') {
    return '# Diagram Rules\nUse ```mermaid``` only for flows, sequences, state transitions, or architecture/dependencies (otherwise prose/list/table; no ASCII placeholders or duplicating text+diagram). Keep ≤ 9 nodes per diagram (split if larger), valid renderable syntax, and highlight at most 1–2 focal nodes.';
  }
  return '# 图表判断与预览规则\n仅在流程、时序、状态迁移或架构依赖关系时输出可渲染 ```mermaid``` 代码块（其余按需选段落/列表/表格，不重复表达，不用 ASCII 占位）；单图 ≤ 9 节点（超出拆图），保持语法闭合可渲染且最多高亮 1–2 焦点。';
}

function buildCompactNonClaudeCommentaryPrompt(language = 'zh') {
  if (normalizeLang(language) === 'en') {
    return '## Execution Narration (Minimal)\nRun routine read/search batches silently (the UI shows tool status). Add 1 concise sentence only at pivots, blockers, user decisions, or phase completions; end with clear conclusions.';
  }
  return '## 执行过程说明（克制）\n常规连续读写/搜索静默执行（以工具状态栏为准）；仅在换方向、遇阻塞、需决策或阶段完成时发 1 句简明自然语言旁白（不报原始命令名），结束后直接给结论。';
}

const {
  buildDirectoryAccessPromptLines,
  buildDirectoryAccessScopeRule,
  normalizeDirectoryAccessMode,
} = require('./directory-access.cjs');

function buildSlimOpenAiBasePrompt({
  workingDirectory,
  additionalRootsSection,
  additionalDirectories,
  directoryAccessMode,
  envInfo,
  userSystemPrompt,
}) {
  const isPowerShell = String(envInfo?.shell || '').toLowerCase().includes('powershell');
  const shellHint = isPowerShell
    ? 'PowerShell syntax & Windows absolute paths (`D:\\repo\\file.ts`); for shell search use `rg "pattern" <dir>` / `rg --files -g "*.ts" <dir>` (always pass path so stdin cannot hang to the 300s timeout; use `rg -m N` instead of `| head`).'
    : 'POSIX shell syntax & paths; for shell search use `rg "pattern" <dir>` / `rg --files -g "*.ts" <dir>` (always pass path so stdin cannot hang to the 300s timeout; use `rg -m N` instead of `| head`).';
  const accessMode = normalizeDirectoryAccessMode(directoryAccessMode, 'workspace');
  const accessLines = directoryAccessMode
    ? buildDirectoryAccessPromptLines({
        workingDirectory,
        additionalDirectories,
        directoryAccessMode: accessMode,
      })
    : (additionalRootsSection || '- Additional roots: none');
  const scopeRule = buildDirectoryAccessScopeRule({ directoryAccessMode: accessMode });

  const base = [
    `You are an expert software engineer working in: ${workingDirectory}`,
    '',
    '## Workspace & Environment',
    `- Primary workspace: ${workingDirectory}`,
    accessLines,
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
    scopeRule,
    '- **Fast convergence & Visual Alignment**: Never retry identical failing calls; inspect errors and adapt. Run targeted tests after edits; for HTML/UI/SVG/Canvas deliverables, enforce aligned layouts/anchor coordinates with zero overlap or overflow, and verify via syntax + `browser_get_diagnostics` + `browser_screenshot`/`view_image` before declaring done.',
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
  buildCompactChineseReplyPrompt,
  buildCompactDiagramRulesPrompt,
  buildCompactNonClaudeCommentaryPrompt,
  buildSlimOpenAiBasePrompt,
  shouldInjectAgentDispatchHint,
  shouldInjectNonClaudeCommentary,
  selectPromptKeysForHost,
  looksLikeDesktopBoilerplatePrompt,
  sanitizeWebLlmSystemPrompt,
};
