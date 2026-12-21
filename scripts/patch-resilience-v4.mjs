import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Resilience v4 anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchResilienceV4Main(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Model maxOutputTokens fallback for DeepSeek V4 / dated reasoning model IDs (e.g. deepseek-v4-1-flash-1214-261214)
    [
      `'maxTokens':a03["maxOutputTokens"]??G1e(a03["model"])?.["maxOutputTokens"]??0x8000,`,
      `/* shine-resilience-v4-maxtokens */'maxTokens':a03["maxOutputTokens"]??G1e(a03["model"])?.["maxOutputTokens"]??require("./extensions/harness-optimization.cjs").resolveModelMaxOutputTokens(a03["model"])??0x8000,`,
      '/* shine-resilience-v4-maxtokens */',
      'OpenAiApiAdapter uses resolveModelMaxOutputTokens fallback before 32K',
    ],
    // 2. ApiClient auto-clamps max_tokens on HTTP 400 max_tokens range rejection and retries once
    [
      `if(!this["disableCacheControl"]&&QV(a04)){`,
      `/* shine-resilience-v4-maxtokens-clamp */{const __cap=require("./extensions/harness-optimization.cjs").extractMaxTokensCapFromError(a04?.["message"],this["config"]?.["maxTokens"]);if(__cap&&__cap<this["config"]["maxTokens"]){hr["warn"]("[ApiClient] Clamping maxTokens "+this["config"]["maxTokens"]+" -> "+__cap+" after gateway 400, retrying stream...");this["config"]["maxTokens"]=__cap;try{const __reqCap=this["buildChatCompletionRequest"](a02,a03,!0x0);return await zV(()=>this["doStreamRequest"](__reqCap),this['config']["maxRetries"]??0x3,this["sleep"]['bind'](this));}catch(__capErr){a04=__capErr;}}}if(!this["disableCacheControl"]&&QV(a04)){`,
      '/* shine-resilience-v4-maxtokens-clamp */',
      'ApiClient clamps max_tokens automatically when upstream rejects high limit',
    ],
    // 3. Preserve parsed toolInput on pre-blocked calls so chat UI never shows blank {}
    [
      `/* shine-harness-v3-doom-preblock */if(shineRecovery.blocked(this,a0E,a0F)){this.emit("tool_use_start",{toolName:a0E,toolInput:{},toolUseId:a0C.id});return a0G(shineRecovery.preBlockReason?.(this,a0E,a0F)||"本轮已暂停此工具，请改用其他方法或直接文字回复。",true);}`,
      `/* shine-harness-v3-doom-preblock *//* shine-resilience-v4-preblock-input */if(shineRecovery.blocked(this,a0E,a0F)){let __blkIn={};try{__blkIn=shineNormalizeGatewayInput(a0E,require("./extensions/tool-json-repair.cjs").parseToolArgumentsJson(a0F||'{}'))||{};}catch{__blkIn={};}this.emit("tool_use_start",{toolName:a0E,toolInput:__blkIn,toolUseId:a0C.id});return a0G(shineRecovery.preBlockReason?.(this,a0E,a0F)||"本轮已暂停此工具，请改用其他方法或直接文字回复。",true);}`,
      '/* shine-resilience-v4-preblock-input */',
      'Pre-blocked tool calls preserve parsed toolInput for UI clarity',
    ],
    // 4. Soften relay-image and relay-video built-in MCP descriptions so unconfigured channels do not trigger repeated probing
    [
      `'description':"对话里画图：用设置「AI 模型 → 生图」的中转额度调用 Images API。任意会话说画一张/生图时必须用这个 generate_image，不要用 Remotion/KIE。"`,
      `/* shine-resilience-v4-relay-img-desc */'description':"对话里画图：用设置「AI 模型 → 生图」的中转额度调用 Images API。需要调用 AI 生图 API 时优先使用 generate_image；若返回密钥未配置，本会话内请勿重复调用或再次探测，直接说明原因或改用其他方案。"`,
      '/* shine-resilience-v4-relay-img-desc */',
      'relay-image MCP description avoids forcing repeat probes when unconfigured',
    ],
    [
      `'description':"对话里生成视频：用设置「AI 模型 → 生视频」的中转额度调用异步视频任务 API（Sora / grok-imagine / Seedance / Veo / Kling 多协议）。任意会话说生成一段视频/生视频时必须用这个 generate_video，不要用 Remotion/KIE。"`,
      `/* shine-resilience-v4-relay-vid-desc */'description':"对话里生成视频：用设置「AI 模型 → 生视频」的中转额度调用异步视频任务 API（Sora / grok-imagine / Seedance / Veo / Kling 多协议）。需要调用 AI 生视频 API 时优先使用 generate_video；若返回密钥未配置，本会话内请勿重复调用或再次探测，直接改用代码动画/其他方案或向用户说明。"`,
      '/* shine-resilience-v4-relay-vid-desc */',
      'relay-video MCP description avoids forcing repeat probes when unconfigured',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchResilienceV4RelayVideo(source) {
  const marker = '/* shine-resilience-v4-vid-noretry */';
  const from = `function z(_0x8e366){const _0x202140=_0x59a31e,_0x27b027={'lfcDd':_0x202140(0x12b)},_0x5012f0=_0x8e366 instanceof Error?_0x8e366[_0x202140(0x115)]:String(_0x8e366);return{'isError':!0x0,'content':[{'type':_0x27b027['lfcDd'],'text':_0x5012f0}],'structuredContent':{'ok':!0x1,'error':_0x5012f0}};}`;
  const to = `${marker}function z(_0x8e366){const _0x202140=_0x59a31e,_0x27b027={'lfcDd':_0x202140(0x12b)};let _0x5012f0=_0x8e366 instanceof Error?_0x8e366[_0x202140(0x115)]:String(_0x8e366);if(/未配置/.test(_0x5012f0)&&!/请勿再次调用/.test(_0x5012f0)){_0x5012f0=_0x5012f0.replace(/后再试。?$/,'。')+' 当前会话内该通道不可用且不会自动生效，请勿再次调用或重复探测 generate_video，直接改用其他方案或向用户说明。';}return{'isError':!0x0,'content':[{'type':_0x27b027['lfcDd'],'text':_0x5012f0}],'structuredContent':{'ok':!0x1,'error':_0x5012f0}};}`;
  return replaceUnique(source, from, to, marker, 'RelayVideoMcpServer marks unconfigured errors as non-retryable');
}

export function patchResilienceV4RelayImage(source) {
  const marker = '/* shine-resilience-v4-img-noretry */';
  const from = `function C(_0x14bdcc){const _0x264e04=_0x14c7ec,_0x4f3af8={'iuvvd':_0x264e04(0x2d1)},_0x4a8ced=_0x14bdcc instanceof Error?_0x14bdcc['message']:String(_0x14bdcc);return{'isError':!0x0,'content':[{'type':_0x4f3af8[_0x264e04(0x1b0)],'text':_0x4a8ced}],'structuredContent':{'ok':!0x1,'error':_0x4a8ced}};}`;
  const to = `${marker}function C(_0x14bdcc){const _0x264e04=_0x14c7ec,_0x4f3af8={'iuvvd':_0x264e04(0x2d1)};let _0x4a8ced=_0x14bdcc instanceof Error?_0x14bdcc['message']:String(_0x14bdcc);if(/未配置/.test(_0x4a8ced)&&!/请勿再次调用/.test(_0x4a8ced)){_0x4a8ced=_0x4a8ced.replace(/后再试。?$/,'。')+' 当前会话内该通道不可用且不会自动生效，请勿再次调用或重复探测 generate_image，直接改用其他方案或向用户说明。';}return{'isError':!0x0,'content':[{'type':_0x4f3af8[_0x264e04(0x1b0)],'text':_0x4a8ced}],'structuredContent':{'ok':!0x1,'error':_0x4a8ced}};}`;
  return replaceUnique(source, from, to, marker, 'RelayImageMcpServer marks unconfigured errors as non-retryable');
}

export function patchResilienceV4ClawProvider(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      `        const session = new CdpSession(resolvedTarget.webSocketDebuggerUrl, this.defaultTimeoutMs);
        try {
            await session.send('Page.enable', {}, this.defaultTimeoutMs);
            const captured = await session.send('Page.captureScreenshot', params, this.defaultTimeoutMs);`,
      `        /* shine-resilience-v4-cdp-screenshot-timeout */
        const requestedTimeout = Number(options.timeoutMs ?? options.timeout ?? 0);
        const screenshotTimeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
            ? Math.max(5_000, Math.min(60_000, Math.round(requestedTimeout)))
            : Math.max(this.defaultTimeoutMs || 15_000, 20_000);
        const session = new CdpSession(resolvedTarget.webSocketDebuggerUrl, screenshotTimeoutMs);
        try {
            await session.send('Page.enable', {}, screenshotTimeoutMs);
            const captured = await session.send('Page.captureScreenshot', params, screenshotTimeoutMs);`,
      '/* shine-resilience-v4-cdp-screenshot-timeout */',
      'BrowserDomCdpProvider captureScreenshot respects timeoutMs with 20s default',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }
  return { source: next, changed };
}

export function patchResilienceV4ClawTools(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      `            savePath: { type: 'string', description: 'File path to save screenshot. Default: temp shineai_browser_ss_yyyyMMdd_HHmmss_fff.png|.jpg.' },
        },
        additionalProperties: false,
    }, async (args) => {
        const provider = await createProvider(args);
        const result = await provider.captureScreenshot({
            format: args.format === 'jpeg' ? 'jpeg' : 'png',
            quality: typeof args.quality === 'number' ? args.quality : undefined,
            fullPage: args.fullPage === true,
        }, readObject(args.target));`,
      `            savePath: { type: 'string', description: 'File path to save screenshot. Default: temp shineai_browser_ss_yyyyMMdd_HHmmss_fff.png|.jpg.' },
            /* shine-resilience-v4-screenshot-tool-timeout */
            timeoutMs: { type: 'number', description: 'CDP screenshot timeout in ms (5000-60000, default 20000).' },
            timeout: { type: 'number', description: 'Alias for timeoutMs.' },
        },
        additionalProperties: false,
    }, async (args) => {
        const provider = await createProvider(args);
        const result = await provider.captureScreenshot({
            format: args.format === 'jpeg' ? 'jpeg' : 'png',
            quality: typeof args.quality === 'number' ? args.quality : undefined,
            fullPage: args.fullPage === true,
            timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : (typeof args.timeout === 'number' ? args.timeout : undefined),
        }, readObject(args.target));`,
      '/* shine-resilience-v4-screenshot-tool-timeout */',
      'browser_screenshot accepts and forwards timeoutMs/timeout',
    ],
    [
      `            waitMs: { type: 'number', description: 'Milliseconds to listen for console/network events (50-15000, default 600).' },
        },
        additionalProperties: false,
    }, async (args) => {
        const provider = await createProvider(args);
        const result = await provider.getDiagnostics({
            reload: args.reload === true,
            ignoreCache: args.ignoreCache === true,
            waitMs: args.waitMs,
        }, readObject(args.target));`,
      `            waitMs: { type: 'number', description: 'Milliseconds to listen for console/network events (50-15000, default 600).' },
            /* shine-resilience-v4-diag-tool-timeout */
            timeoutMs: { type: 'number', description: 'CDP diagnostics command timeout in ms (5000-60000).' },
            timeout: { type: 'number', description: 'Alias for timeoutMs.' },
        },
        additionalProperties: false,
    }, async (args) => {
        const provider = await createProvider(args);
        const result = await provider.getDiagnostics({
            reload: args.reload === true,
            ignoreCache: args.ignoreCache === true,
            waitMs: args.waitMs,
            timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : (typeof args.timeout === 'number' ? args.timeout : undefined),
        }, readObject(args.target));`,
      '/* shine-resilience-v4-diag-tool-timeout */',
      'browser_get_diagnostics accepts and forwards timeoutMs/timeout',
    ],
    [
      `            reset: { type: 'boolean', description: 'Clear viewport override when true.' },
        },
        additionalProperties: false,
    }, async (args) => {
        const provider = await createProvider(args);
        const result = await provider.setViewport({
            width: args.width,
            height: args.height,
            deviceScaleFactor: args.deviceScaleFactor,
            mobile: args.mobile === true,
            reset: args.reset === true,
        }, readObject(args.target));`,
      `            reset: { type: 'boolean', description: 'Clear viewport override when true.' },
            /* shine-resilience-v4-viewport-tool-timeout */
            timeoutMs: { type: 'number', description: 'CDP viewport command timeout in ms (5000-60000, default 20000).' },
            timeout: { type: 'number', description: 'Alias for timeoutMs.' },
        },
        additionalProperties: false,
    }, async (args) => {
        const provider = await createProvider(args);
        const result = await provider.setViewport({
            width: args.width,
            height: args.height,
            deviceScaleFactor: args.deviceScaleFactor,
            mobile: args.mobile === true,
            reset: args.reset === true,
            timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : (typeof args.timeout === 'number' ? args.timeout : undefined),
        }, readObject(args.target));`,
      '/* shine-resilience-v4-viewport-tool-timeout */',
      'browser_set_viewport accepts and forwards timeoutMs/timeout',
    ],
    [
      `async function createProvider(args) {
    const options = readObject(args.connection) ?? {};
    await ensureDebugBrowser(options);
    return new BrowserDomCdpProvider(options);
}`,
      `async function createProvider(args) {
    /* shine-resilience-v4-provider-default-timeout */
    const options = { ...(readObject(args.connection) ?? {}) };
    if (options.defaultTimeoutMs == null) {
        const req = Number(args.timeoutMs ?? args.timeout ?? 0);
        options.defaultTimeoutMs = Number.isFinite(req) && req > 0
            ? Math.max(5_000, Math.min(60_000, Math.round(req)))
            : 15_000;
    }
    await ensureDebugBrowser(options);
    return new BrowserDomCdpProvider(options);
}`,
      '/* shine-resilience-v4-provider-default-timeout */',
      'createProvider raises default CDP timeout to 15s and honors args.timeoutMs',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }
  return { source: next, changed };
}

export function patchResilienceV4Renderer(source) {
  const marker = '/* shine-resilience-v4-filter-ellipsis */';
  const from = `  return /* shine-tool-pairing-order */ pairCrossGroupToolResults(mergeAdjacentToolGroups(groups2)).map((group2) => group2.type === "tool_group" ? { ...group2, isActive: toolGroupHasPending(group2.messages) } : group2);`;
  const to = `  ${marker}
  const __keptGroups = [];
  for (let idx2 = 0; idx2 < groups2.length; idx2++) {
    const g2 = groups2[idx2];
    if (g2.type !== "message" || !g2.message) { __keptGroups.push(g2); continue; }
    const m2 = g2.message;
    if (m2.role !== "assistant" || m2.isDelta || m2.isThinking || m2.fileChange) { __keptGroups.push(g2); continue; }
    if (!/^(?:\\.{2,6}|…+|。{2,6}|···)$/.test(String(m2.content || "").trim())) { __keptGroups.push(g2); continue; }
    const prev2 = groups2[idx2 - 1];
    const next2 = groups2[idx2 + 1];
    const adjacentToProcess = (prev2 && (prev2.type === "tool_group" || prev2.type === "file_change" || prev2.message?.role === "assistant"))
      || (next2 && (next2.type === "tool_group" || next2.type === "file_change" || next2.message?.role === "assistant"));
    if (!adjacentToProcess) { __keptGroups.push(g2); continue; }
    const hasExtra = Boolean(String(m2.thinkingText || "").trim() || (m2.attachments && m2.attachments.length > 0) || (m2.images && m2.images.length > 0));
    if (hasExtra) { __keptGroups.push({ ...g2, message: { ...m2, content: "" } }); }
  }
  groups2.length = 0;
  groups2.push(...__keptGroups);
  ${from}`;
  return replaceUnique(source, from, to, marker, 'Renderer filters standalone ellipsis filler messages between tool steps');
}

export function patchResilienceV4Files(baseRoot = root) {
  const report = {};

  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const mainRes = patchResilienceV4Main(fs.readFileSync(mainFile, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainFile, mainRes.source, 'utf8');
  report.main = mainRes.changed;

  const relayVideoFile = path.join(baseRoot, 'src/main/mcp/RelayVideoMcpServer.js');
  if (fs.existsSync(relayVideoFile)) {
    const rvRes = patchResilienceV4RelayVideo(fs.readFileSync(relayVideoFile, 'utf8'));
    if (rvRes.changed) fs.writeFileSync(relayVideoFile, rvRes.source, 'utf8');
    report.relayVideo = rvRes.changed;
  }

  const relayImageFile = path.join(baseRoot, 'src/main/mcp/RelayImageMcpServer.js');
  if (fs.existsSync(relayImageFile)) {
    const riRes = patchResilienceV4RelayImage(fs.readFileSync(relayImageFile, 'utf8'));
    if (riRes.changed) fs.writeFileSync(relayImageFile, riRes.source, 'utf8');
    report.relayImage = riRes.changed;
  }

  const clawDir = path.join(baseRoot, 'resources/builtin-mcps/shineai-claw/dist/computer-use/providers/browser');
  if (fs.existsSync(clawDir)) {
    const srcDiag = path.join(baseRoot, 'src/main/runtime/browser-diagnostics.mjs');
    const dstDiag = path.join(clawDir, 'shine-browser-diagnostics.mjs');
    const srcBuf = fs.readFileSync(srcDiag);
    const dstBuf = fs.existsSync(dstDiag) ? fs.readFileSync(dstDiag) : null;
    if (!dstBuf || !srcBuf.equals(dstBuf)) {
      fs.writeFileSync(dstDiag, srcBuf);
      report.clawDiagnostics = true;
    } else {
      report.clawDiagnostics = false;
    }

    const provFile = path.join(clawDir, 'provider.js');
    const provRes = patchResilienceV4ClawProvider(fs.readFileSync(provFile, 'utf8'));
    if (provRes.changed) fs.writeFileSync(provFile, provRes.source, 'utf8');
    report.clawProvider = provRes.changed;

    const toolsFile = path.join(clawDir, 'tools.js');
    const toolsRes = patchResilienceV4ClawTools(fs.readFileSync(toolsFile, 'utf8'));
    if (toolsRes.changed) fs.writeFileSync(toolsFile, toolsRes.source, 'utf8');
    report.clawTools = toolsRes.changed;
  }

  const rendererFile = path.join(baseRoot, 'src/renderer/assets/index-0LVJEr5c.js');
  const rendRes = patchResilienceV4Renderer(fs.readFileSync(rendererFile, 'utf8'));
  if (rendRes.changed) fs.writeFileSync(rendererFile, rendRes.source, 'utf8');
  report.renderer = rendRes.changed;

  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchResilienceV4Files(), null, 2));
}
