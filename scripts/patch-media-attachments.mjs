import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function replaceOnce(source, from, to, label) {
  if (source.includes(to)) return source;
  const parts = source.split(from);
  if (parts.length !== 2) {
    throw new Error(`Media attachments anchor changed (${parts.length - 1} hits): ${label}`);
  }
  return parts[0] + to + parts[1];
}

export function patchMediaAttachmentsMain(source) {
  let next = source;

  // 1. NV(content): treat video_url / input_audio / input_video_reference / input_file as valid non-empty content
  next = replaceOnce(
    next,
    'function NV(a02){const bw5=a7z;return "string"==typeof a02?a02["trim"]()["length"]>0x0:!!Array["isArray"](a02)&&a02["some"](a03=>"text"===a03[\'type\']?Boolean(a03["text"]?.["trim"]()):"image_url"!==a03["type"]||Boolean(a03["image_url"]?.["url"]));}',
    '/* shine-media-nv */function NV(a02){const bw5=a7z;return "string"==typeof a02?a02["trim"]()["length"]>0x0:!!Array["isArray"](a02)&&a02["some"](a03=>require("./extensions/chat-media-attachments.cjs").isNonEmptyMultimodalPart(a03));}',
    'NV non-empty multimodal check',
  );

  // 2. /chat/completions streaming body sanitization (strip internal _shineMedia metadata & handle >20MB video placeholders)
  next = replaceOnce(
    next,
    'const a05=await this["fetchWithTimeout"](a04,{\'method\':"POST",\'headers\':this["buildRequestHeaders"](),\'body\':JSON["stringify"](a02),\'signal\':a03},{\'streamIdle\':!0x0});',
    '/* shine-media-cc-stream */const a05=await this["fetchWithTimeout"](a04,{\'method\':"POST",\'headers\':this["buildRequestHeaders"](),\'body\':JSON["stringify"](require("./extensions/chat-media-attachments.cjs").sanitizeChatCompletionsBody(a02)),\'signal\':a03},{\'streamIdle\':!0x0});',
    '/chat/completions streaming body sanitization',
  );

  // 3. /chat/completions non-streaming body sanitization
  next = replaceOnce(
    next,
    'const a04=this["config"]["baseUrl"]+("/chat/completions"),a05=await this["fetchWithTimeout"](a04,{\'method\':"POST",\'headers\':this["buildRequestHeaders"](),\'body\':JSON["stringify"](a02),\'signal\':a03});',
    '/* shine-media-cc-nonstream */const a04=this["config"]["baseUrl"]+("/chat/completions"),a05=await this["fetchWithTimeout"](a04,{\'method\':"POST",\'headers\':this["buildRequestHeaders"](),\'body\':JSON["stringify"](require("./extensions/chat-media-attachments.cjs").sanitizeChatCompletionsBody(a02)),\'signal\':a03});',
    '/chat/completions non-streaming body sanitization',
  );

  // 4. doResponsesRequest: upload staged videos via OpenAI Files API (`POST /files`, purpose=user_data) before building payload
  next = replaceOnce(
    next,
    'const a09=this["config"]["baseUrl"]+("/responses"),a0a=this["buildResponsesRequest"](a02,a03,a05);',
    '/* shine-media-resp-upload */await require("./extensions/chat-media-attachments.cjs").prepareResponsesMediaUploads(this,a02,a06);const a09=this["config"]["baseUrl"]+("/responses"),a0a=this["buildResponsesRequest"](a02,a03,a05);',
    'doResponsesRequest Files API upload hook',
  );

  // 5. buildResponsesRequest: attach `{ type: "video_read", execution: "server" }` server tool whenever input_video_reference is present
  next = replaceOnce(
    next,
    'const a09=this["resolveCacheAffinityKey"]();return a09&&this["shouldAttachPromptCacheKey"]()&&(a07["prompt_cache_key"]=a09),a07;}["buildResponsesInput"]',
    '/* shine-media-resp-tool */const a09=this["resolveCacheAffinityKey"]();return a09&&this["shouldAttachPromptCacheKey"]()&&(a07["prompt_cache_key"]=a09),require("./extensions/chat-media-attachments.cjs").attachResponsesVideoReadToolIfNeeded(a07);}["buildResponsesInput"]',
    'buildResponsesRequest video_read server tool injection',
  );

  // 6. buildResponsesInput: convert text / image_url / video_url / input_audio / input_file into Responses API parts
  next = replaceOnce(
    next,
    'for(const a0b of a08["content"])\'text\'===a0b["type"]?a0a["push"]({\'type\':"input_text",\'text\':a0b[\'text\']}):"image_url"===a0b["type"]&&a0a["push"]({\'type\':"input_image",\'image_url\':a0b["image_url"]["url"],...a0b["image_url"][\'detail\']?{\'detail\':a0b["image_url"]["detail"]}:{}});',
    '/* shine-media-resp-parts */for(const a0b of a08["content"]){const __mp=require("./extensions/chat-media-attachments.cjs").convertPartToResponsesInput(a0b);__mp&&a0a["push"](__mp);}',
    'buildResponsesInput multimodal conversion',
  );

  // 7. AgentLoop.sendMessage: detect and embed video/audio attachments alongside images
  next = replaceOnce(
    next,
    'const a04=VO(a02),a05=this["supportsVision"]&&!this["visionDisabledAtRuntime"];if(a04[\'length\']>0x0&&a05){',
    '/* shine-media-agentloop */const a04=VO(a02),a05=this["supportsVision"]&&!this["visionDisabledAtRuntime"],__shineMediaRes=require("./extensions/chat-media-attachments.cjs").buildOpenAiUserContent({rawText:a02,imageItems:a04,baseText:a04["length"]>0x0?JO(a02,a04):a02,supportsVision:this["supportsVision"],mediaDisabledAtRuntime:this["visionDisabledAtRuntime"],logger:hr});if(__shineMediaRes){this["contextManager"]["addMessage"]({\'role\':"user",\'compactPolicy\':a03?.["compactPolicy"],\'content\':__shineMediaRes["content"]});}else if(a04[\'length\']>0x0&&a05){',
    'AgentLoop.sendMessage video/audio attachment embedding',
  );

  // 8. ContextManager.downgradeImageBlocks: also degrade video_url / input_audio / input_video_reference / input_file on 400
  next = replaceOnce(
    next,
    '["downgradeImageBlocks"](){const g9Y=a7z;for(let a02=0x0;a02<this["messages"]["length"];a02++){const a03=this[\'messages\'][a02];if(!Array["isArray"](a03[\'content\']))continue;if(!a03["content"][\'some\'](a06=>"image_url"===a06["type"]))continue;const a04=a03["content"]["map"](a06=>"image_url"===a06["type"]?{\'type\':"text",\'text\':"[图片内容已移除：当前模型不支持图片识别]"}:a06),a05=a04["every"](a06=>\'text\'===a06["type"]);this["messages"][a02]=a05?{...a03,\'content\':a04[\'map\'](a06=>a06["text"])["join"](\'\\x0a\')}:{...a03,\'content\':a04};}this["syncCompactArtifactMessages"]();}',
    '/* shine-media-downgrade */["downgradeImageBlocks"](){require("./extensions/chat-media-attachments.cjs").downgradeMediaBlocksInMessages(this["messages"]);this["syncCompactArtifactMessages"]();}',
    'ContextManager.downgradeImageBlocks multimodal downgrade',
  );

  // 9. AgentLoop.looksLikeImageError: also detect video/audio unsupported 400 responses for auto-degrade retry
  next = replaceOnce(
    next,
    '["looksLikeImageError"](a02){const gcK=a7z,a03=a02["toLowerCase"]();return["image","vision","image_url","multimodal","does not support","not support image","invalid content type","invalid_request_error","content type is not supported"]["some"](a04=>a03["includes"](a04));}',
    '/* shine-media-errcheck */["looksLikeImageError"](a02){return require("./extensions/chat-media-attachments.cjs").looksLikeMediaUnsupportedError(a02);}',
    'AgentLoop.looksLikeImageError multimodal error check',
  );

  // 10. doResponsesRequest: auto-reupload expired staged /v1/files video_id once on 400 file_not_found/expired
  next = replaceOnce(
    next,
    'if(!this["disableServiceTier"]&&YV(a0k))return this["disableServiceTier"]=!0x0,hr["warn"]("[ApiClient] service_tier unsupported (Responses), disabling and retrying without service_tier"),this["doResponsesRequest"](a02,a03,a04,a05);',
    '/* shine-media-resp-expired */if(!a05&&require("./extensions/chat-media-attachments.cjs").isStagedVideoExpiredError(a0k)&&require("./extensions/chat-media-attachments.cjs").invalidateUploadedVideoFiles(this,a02))return hr["warn"]("[ApiClient] Staged video file expired on gateway, re-uploading via /v1/files and retrying /responses"),this["doResponsesRequest"](a02,a03,a04,!0x0);if(!this["disableServiceTier"]&&YV(a0k))return this["disableServiceTier"]=!0x0,hr["warn"]("[ApiClient] service_tier unsupported (Responses), disabling and retrying without service_tier"),this["doResponsesRequest"](a02,a03,a04,a05);',
    'doResponsesRequest expired staged video auto-reupload retry',
  );

  // 11. CodexAdapter local proxy: prevent duplicate /v1/v1 when joining normalized baseUrl with req.url
  next = replaceOnce(
    next,
    'const aVf=aVd,a0g=a07+(a0d["url"]||\'/\'),a0h=new URL(a0g),a0i="POST"===a0d["method"]&&(a0d[\'url\']||\'\')["includes"]("/responses")',
    '/* shine-media-codex-url */const aVf=aVd,a0g=require("./extensions/chat-media-attachments.cjs").joinProxyTargetUrl(a07,a0d["url"]||\'/\'),a0h=new URL(a0g),a0i="POST"===a0d["method"]&&(a0d[\'url\']||\'\')["includes"]("/responses")',
    'CodexAdapter proxy target URL join without duplicate /v1',
  );

  // 12. CodexAdapter local proxy: inject staged input_video_reference + video_read tool on POST /responses
  next = replaceOnce(
    next,
    'const a0A=a0w(a0v["tools"]),a0B=Buffer["from"](JSON["stringify"](a0v),\'utf-8\');',
    '/* shine-media-codex-inject */require("./extensions/chat-media-attachments.cjs").injectPendingCodexProxyVideos(a0s,a0v);const a0A=a0w(a0v["tools"]),a0B=Buffer["from"](JSON["stringify"](a0v),\'utf-8\');',
    'CodexAdapter proxy pending video_reference injection',
  );

  // 13. CodexAdapter: enable local HTTP proxy for custom apiBaseUrl providers so video uploads work without local ffmpeg
  next = replaceOnce(
    next,
    'const a0h=\'1\'===process.env.CLAUDEOPS_INJECT_IMAGE_GEN_TOOL;if(a03["apiBaseUrl"]&&a0h)try{a0g=await this["createImageGenProxy"](a02,require("./extensions/codex-endpoint.cjs").normalizeCodexBaseUrl(a03["apiBaseUrl"]),a0f);}catch(a0q){console["warn"]("[CodexAdapter] Failed to create image gen proxy: "+a0q);}',
    '/* shine-media-codex-proxy */const a0h=\'1\'!==process.env.SHINEAI_DISABLE_CODEX_VIDEO_PROXY;if(a03["apiBaseUrl"]&&a0h)try{a0g=await this["createImageGenProxy"](a02,require("./extensions/codex-endpoint.cjs").normalizeCodexBaseUrl(a03["apiBaseUrl"]),a0f);}catch(a0q){console["warn"]("[CodexAdapter] Failed to create image gen proxy: "+a0q);}',
    'CodexAdapter enable local video bridge proxy for custom providers',
  );

  return next;
}

export function patchMediaAttachmentsFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainPath = path.join(root, 'src/main/index.js');
  const orig = fs.readFileSync(mainPath, 'utf8');
  const next = patchMediaAttachmentsMain(orig);
  if (next !== orig) {
    fs.writeFileSync(mainPath, next, 'utf8');
  }
  return { changed: next !== orig };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = patchMediaAttachmentsFiles();
  console.log('[patch-media-attachments]', res);
}
