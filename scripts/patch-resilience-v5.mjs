import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Resilience v5 anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchResilienceV5Main(source) {
  const marker = '/* shine-resilience-v5-relay-vid-desc */';
  const from = `/* shine-resilience-v4-relay-vid-desc */'description':"对话里生成视频：用设置「AI 模型 → 生视频」的中转额度调用异步视频任务 API（Sora / grok-imagine / Seedance / Veo / Kling 多协议）。需要调用 AI 生视频 API 时优先使用 generate_video；若返回密钥未配置，本会话内请勿重复调用或再次探测，直接改用代码动画/其他方案或向用户说明。"`;
  const to = `${marker}/* shine-resilience-v4-relay-vid-desc */'description':"对话里生成视频：用设置「AI 模型 → 生视频」的中转额度调用外部 AI 视频生成 API（Sora / grok-imagine / Seedance / Veo / Kling）。仅在需要外部 AI 生视频模型时使用，不要用于 Three.js/WebGL/Canvas/HTML 代码动画；若返回未配置、404/405/401/403 或接口不可用，本会话内请勿重复调用，也不要只写 prompt 文件就结束，应直接改用代码渲染动画交付。"`;
  return replaceUnique(source, from, to, marker, 'OpenAiApiAdapter relay-video description clarifies fallback to code rendering');
}

export function patchResilienceV5RelayVideo(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Update MCP tools/list description seen directly by Codex CLI, Claude Code, and OpenAI
    [
      `ae['setReque'+'stHandle'+'r'](a[_0x59a31e(0x2bf)+_0x59a31e(0x194)+'Schema'],async()=>({'tools':se}))`,
      `/* shine-resilience-v5-vid-tool-desc */ae['setReque'+'stHandle'+'r'](a[_0x59a31e(0x2bf)+_0x59a31e(0x194)+'Schema'],async()=>({'tools':se.map(t=>t&&t.name==='generate_video'?{...t,description:'Generate an AI video clip via the external Text-to-Video API configured in Settings -> AI Model -> Video Generation (Sora / Seedance / Veo / Kling). Use ONLY when the user wants an AI model video API — do NOT use for programmatic 3D/WebGL/Three.js/Canvas/HTML animations. If generate_video fails (404/405/401/403, unconfigured key/URL, or endpoint error), do NOT retry and do NOT stop at writing a prompt file; immediately fall back to coding and rendering the animation locally (e.g. HTML/Three.js/Canvas/FFmpeg) when applicable.'}:t)}))`,
      '/* shine-resilience-v5-vid-tool-desc */',
      'RelayVideoMcpServer tools/list clarifies generate_video scope and code-render fallback',
    ],
    // 2. Extend error wrapper z() beyond /未配置/ to cover HTTP 401/403/404/405 & unreachable endpoints
    [
      `/* shine-resilience-v4-vid-noretry */function z(_0x8e366){const _0x202140=_0x59a31e,_0x27b027={'lfcDd':_0x202140(0x12b)};let _0x5012f0=_0x8e366 instanceof Error?_0x8e366[_0x202140(0x115)]:String(_0x8e366);if(/未配置/.test(_0x5012f0)&&!/请勿再次调用/.test(_0x5012f0)){_0x5012f0=_0x5012f0.replace(/后再试。?$/,'。')+' 当前会话内该通道不可用且不会自动生效，请勿再次调用或重复探测 generate_video，直接改用其他方案或向用户说明。';}return{'isError':!0x0,'content':[{'type':_0x27b027['lfcDd'],'text':_0x5012f0}],'structuredContent':{'ok':!0x1,'error':_0x5012f0}};}`,
      `/* shine-resilience-v5-vid-405-fallback *//* shine-resilience-v4-vid-noretry */function z(_0x8e366){const _0x202140=_0x59a31e,_0x27b027={'lfcDd':_0x202140(0x12b)};let _0x5012f0=_0x8e366 instanceof Error?_0x8e366[_0x202140(0x115)]:String(_0x8e366);if(/(?:未配置|(?:HTTP|状态码|status|返回|\\()\\s*[:：]?\\s*(?:401|403|404|405)\\b|405\\s+Not\\s+Allowed|Not\\s+Allowed|不支持该接口|没有可用的?创建|接口不可用|fetch\\s+failed|ECONNREFUSED)/i.test(_0x5012f0)&&!/请勿再次调用/.test(_0x5012f0)){_0x5012f0=_0x5012f0.replace(/后再试。?$/,'。')+' 当前会话内该生视频接口不可用且不会自动生效，请勿再次调用或重复探测 generate_video；若任务可通过代码渲染动画（如 HTML/Three.js/WebGL/Canvas/FFmpeg）完成，请直接改用代码渲染交付，不要仅写 prompt 文件就结束。';}return{'isError':!0x0,'content':[{'type':_0x27b027['lfcDd'],'text':_0x5012f0}],'structuredContent':{'ok':!0x1,'error':_0x5012f0}};}`,
      '/* shine-resilience-v5-vid-405-fallback */',
      'RelayVideoMcpServer marks HTTP 401/403/404/405 and unreachable endpoints as non-retryable with code-render fallback',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }
  return { source: next, changed };
}

export function patchResilienceV5RelayImage(source) {
  const marker = '/* shine-resilience-v5-img-405-fallback */';
  const from = `/* shine-resilience-v4-img-noretry */function C(_0x14bdcc){const _0x264e04=_0x14c7ec,_0x4f3af8={'iuvvd':_0x264e04(0x2d1)};let _0x4a8ced=_0x14bdcc instanceof Error?_0x14bdcc['message']:String(_0x14bdcc);if(/未配置/.test(_0x4a8ced)&&!/请勿再次调用/.test(_0x4a8ced)){_0x4a8ced=_0x4a8ced.replace(/后再试。?$/,'。')+' 当前会话内该通道不可用且不会自动生效，请勿再次调用或重复探测 generate_image，直接改用其他方案或向用户说明。';}return{'isError':!0x0,'content':[{'type':_0x4f3af8[_0x264e04(0x1b0)],'text':_0x4a8ced}],'structuredContent':{'ok':!0x1,'error':_0x4a8ced}};}`;
  const to = `${marker}/* shine-resilience-v4-img-noretry */function C(_0x14bdcc){const _0x264e04=_0x14c7ec,_0x4f3af8={'iuvvd':_0x264e04(0x2d1)};let _0x4a8ced=_0x14bdcc instanceof Error?_0x14bdcc['message']:String(_0x14bdcc);if(/(?:未配置|(?:HTTP|状态码|status|返回|\\()\\s*[:：]?\\s*(?:401|403|404|405)\\b|405\\s+Not\\s+Allowed|Not\\s+Allowed|不支持该接口|接口不可用|fetch\\s+failed|ECONNREFUSED)/i.test(_0x4a8ced)&&!/请勿再次调用/.test(_0x4a8ced)){_0x4a8ced=_0x4a8ced.replace(/后再试。?$/,'。')+' 当前会话内该生图接口不可用且不会自动生效，请勿再次调用或重复探测 generate_image，直接改用 SVG/Canvas/HTML 等其他方案或向用户说明。';}return{'isError':!0x0,'content':[{'type':_0x4f3af8[_0x264e04(0x1b0)],'text':_0x4a8ced}],'structuredContent':{'ok':!0x1,'error':_0x4a8ced}};}`;
  return replaceUnique(source, from, to, marker, 'RelayImageMcpServer marks HTTP 401/403/404/405 and unreachable endpoints as non-retryable');
}

export function patchResilienceV5RelayVideoSettings(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Do not silently hijack a chat/coding provider's apiBaseUrl as a /videos endpoint when videoGeneration is unconfigured
    [
      `function p(f,g){const A=u,h=s(f),j=h[A(0x1fc)]||t;if(h[A(0x21b)+'rl']&&l(h[A(0x20c)]))return{'apiBaseUrl':h['apiBaseU'+'rl'],'apiKey':h[A(0x20c)],'model':j,'protocol':h['protocol'],'source':A(0x210)};const k=(g?.[A(0x21b)+'rl']||'')[A(0x214)](),m=(g?.['apiKey']||'')[A(0x214)]();return k&&l(m)?{'apiBaseUrl':k,'apiKey':m,'model':j,'protocol':h[A(0x1e2)],'source':A(0x220)}:null;}`,
      `/* shine-resilience-v5-vid-explicit-only */function p(f,g){const A=u,h=s(f),j=h[A(0x1fc)]||t;if(h[A(0x21b)+'rl']&&l(h[A(0x20c)]))return{'apiBaseUrl':h['apiBaseU'+'rl'],'apiKey':h[A(0x20c)],'model':j,'protocol':h['protocol'],'source':A(0x210)};return null;}`,
      '/* shine-resilience-v5-vid-explicit-only */',
      'resolveRelayVideoConfig only enables relay-video when videoGeneration is explicitly configured in settings',
    ],
    // 2. Clarify video_generation_setup prompt so programmatic/3D/WebGL/Canvas animation tasks render in code instead of stopping at prompt.md
    [
      `exports[u(0x21d)+u(0x204)+u(0x1f8)+u(0x1ff)+'r']=function(f){const E=u;return function(g){return!function(h){const D=d,j=s(h);return Boolean(j[D(0x21b)+'rl']&&l(j['apiKey']));}(g);}(f)?E(0x1fd)+E(0x215)+E(0x1e5)+E(0x207)+E(0x20d)+E(0x22a)+E(0x218)+'\\x20模型\\x20→\\x20生视'+'频**\\x20配置（地'+E(0x1e7)+E(0x22c)+E(0x1e9)+E(0x22b)+E(0x200)+'他生视频\\x20MCP'+E(0x231):'';}`,
      `/* shine-resilience-v5-vid-setup-prompt */exports[u(0x21d)+u(0x204)+u(0x1f8)+u(0x1ff)+'r']=function(f){return function(g){return!function(h){const D=d,j=s(h);return Boolean(j[D(0x21b)+'rl']&&l(j['apiKey']));}(g);}(f)?'# 对话生视频未配置\\n\\n设置里还没填外部 AI 文生视频 API（Sora / Seedance / Veo / Kling）的地址和密钥。仅当用户明确要求调用外部 AI 视频生成模型出片时，才提醒前往 **设置 → AI 模型 → 生视频** 配置；如果用户的任务是制作动画、3D/WebGL/Three.js/Canvas/HTML 视觉演示或可通过代码渲染完成，请直接编写并渲染代码动画交付，不要因为未配置生视频 API 就停下，也不要只写 prompt 文件就结束。':'';}`,
      '/* shine-resilience-v5-vid-setup-prompt */',
      'buildVideoGenerationSetupReminder distinguishes external text-to-video APIs from code-rendered animations',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }
  return { source: next, changed };
}

export function patchResilienceV5Renderer(source) {
  const marker = '/* shine-resilience-v5-bg-no-dup-fail */';
  const from = `          isResult && isHardError && jsxRuntimeExports.jsx("span", { className: "shine-tool-error text-tiny text-accent-red", children: stepFailureLabel(resultText,stepZh) }),`;
  const to = `          ${marker} !backgroundJob && isResult && isHardError && jsxRuntimeExports.jsx("span", { className: "shine-tool-error text-tiny text-accent-red", children: stepFailureLabel(resultText,stepZh) }),`;
  return replaceUnique(source, from, to, marker, 'ToolUseCard omits duplicate red failure label when BackgroundToolUI.Badge already shows status');
}

export function patchResilienceV5Files(baseRoot = root) {
  const report = {};

  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const mainRes = patchResilienceV5Main(fs.readFileSync(mainFile, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainFile, mainRes.source, 'utf8');
  report.main = mainRes.changed;

  const relayVideoFile = path.join(baseRoot, 'src/main/mcp/RelayVideoMcpServer.js');
  if (fs.existsSync(relayVideoFile)) {
    const rvRes = patchResilienceV5RelayVideo(fs.readFileSync(relayVideoFile, 'utf8'));
    if (rvRes.changed) fs.writeFileSync(relayVideoFile, rvRes.source, 'utf8');
    report.relayVideo = rvRes.changed;
  }

  const relayImageFile = path.join(baseRoot, 'src/main/mcp/RelayImageMcpServer.js');
  if (fs.existsSync(relayImageFile)) {
    const riRes = patchResilienceV5RelayImage(fs.readFileSync(relayImageFile, 'utf8'));
    if (riRes.changed) fs.writeFileSync(relayImageFile, riRes.source, 'utf8');
    report.relayImage = riRes.changed;
  }

  const relayVideoSettingsFile = path.join(baseRoot, 'src/main/chunks/relayVideoSettings-DKFXhQI8.js');
  if (fs.existsSync(relayVideoSettingsFile)) {
    const rvsRes = patchResilienceV5RelayVideoSettings(fs.readFileSync(relayVideoSettingsFile, 'utf8'));
    if (rvsRes.changed) fs.writeFileSync(relayVideoSettingsFile, rvsRes.source, 'utf8');
    report.relayVideoSettings = rvsRes.changed;
  }

  const rendererFile = path.join(baseRoot, 'src/renderer/assets/index-0LVJEr5c.js');
  const rendRes = patchResilienceV5Renderer(fs.readFileSync(rendererFile, 'utf8'));
  if (rendRes.changed) fs.writeFileSync(rendererFile, rendRes.source, 'utf8');
  report.renderer = rendRes.changed;

  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchResilienceV5Files(), null, 2));
}
