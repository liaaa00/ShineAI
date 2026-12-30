import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Harden Web LLM page driver (`src/main/upstream108/presets.cjs`) and browser UA sanitizer (`src/main/index.js`):
// 1. Fall back to generic DOM heuristics when preset overrides fail to match busy/copy/message elements.
// 2. Exclude user-prompt/code copy buttons (`Copy prompt`, `Copy code`) from generic copy-button matching.
// 3. Exclude page shells (`CHAT-APP`, `INFINITE-SCROLLER`, containers holding the input box) and feature-flag
//    classes (`enable-*-markdown-*`) from generic markdown block extraction.
// 4. Track both override and generic counts in `window.__swl.counts` so fallback extraction preserves baselines.
// 5. Guard `txt(el)` against null elements (e.g. `document.body` mid-navigation) to prevent `bodyLen` crashes.
// 6. Avoid false prompt-echo rejection on `[ShineAI 本地工具协议]` prompts and keep waiting across slow
//    thinking phases even when `needsForeground` is already enabled, while retrying transient CDP navigation errors.
// 7. Strip `shineai-dev/<ver>` and `Electron/<ver>` from both the session UA sanitizer and every new tab's
//    `WebContentsView` (`navigator.userAgent` + HTTP headers, including CDP `/json/new` tabs).
// 8. Use tolerant calibration code-block matching (`web-llm-calibration.cjs`) while still requiring both the
//    exact nonce marker and a preserved fenced code block.

const MARKER_VERSION = 'var VERSION = 11 /* shine-web-llm-fallback-v11 */';
const MARKER_TXT = '/* shine-web-llm-txt-guard */';
const MARKER_BODYLEN = '/* shine-web-llm-bodylen-noreflow-v2 */';
const MARKER_BUSY = '/* shine-web-llm-busy-fallback */';
const MARKER_COPY = '/* shine-web-llm-copy-fallback-v8 */';
const MARKER_MD = '/* shine-web-llm-md-fallback-v8 */';
const MARKER_COUNTS = '/* shine-web-llm-counts-fallback */';
const MARKER_WAIT_EXTRACT = '/* shine-web-llm-wait-extract-v11 */';
const MARKER_TOO_LONG_HINT = '/* shine-web-llm-too-long-hint */';
const MARKER_TOO_LONG_EXTRACT = '/* shine-web-llm-too-long-extract */';
const MARKER_CALIBRATE = '/* shine-web-llm-calibrate-accept */';
const MARKER_EVAL_RETRY = '/* shine-web-llm-eval-retry */';
const MARKER_TAB_ISOLATION = '/* shine-web-llm-tab-isolation */';
const MARKER_TAB_LOCK = '/* shine-web-llm-tab-lock */';
const MARKER_CONTROLS_APPLY = '/* shine-web-llm-controls-apply */';
const MARKER_CONTROLS_FORWARD = '/* shine-web-llm-controls-forward */';
const MARKER_WITH_SITE_PAGE = '/* shine-web-llm-with-site-page-v2 */';
const MARKER_UA = '/* shine-browser-ua-dev */';
const MARKER_TAB_UA = '/* shine-browser-tab-ua */';

function replaceUnique(source, fromList, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const candidates = Array.isArray(fromList) ? fromList : [fromList];
  for (const from of candidates) {
    const idx = source.indexOf(from);
    if (idx !== -1 && idx === source.lastIndexOf(from)) {
      return { source: source.replace(from, () => to), changed: true };
    }
  }
  throw new Error(`Web LLM driver anchor changed: ${label}`);
}

const WAIT_EXTRACT_V6 = `const ay=a5(),az=async aP=>{const bu=bo;a9("wait",'running');let aQ=-0x1,aR=a5(),aS=!0x1;const aT=a5();for(;a5()<aP;){await a4(0x3e8),await at();const aU=await j(a6,"bodyLen"),aV=await j(a6,"busy",a7["stop"]);if(aS||=aV,aU!==aQ&&(aQ=aU,aR=a5()),!aV&&a5()-aT>=0x7d0&&a5()-aR>=(aS?0xbb8:0x1770))return a9("wait",'ok'),!0x0;}return a9('wait',"fail",'等待超时'),!0x1;},aA=async()=>{const bv=bo;await at();const aP=await j(a6,'counts',a7["copy"],a7["message"]);for(const aQ of D(P,a2["ignoreLearned"]?void 0x0:a8?.['extract'])){let aR='';try{if("copyHook"===aQ){if(aP['copy']<=am["copy"])continue;const aS=await j(a6,"copyViaHook",a7["copy"],0x7d0);aR=aS['ok']?aS["text"]??'':'';}else{if("markdownBlock"===aQ){if(aP['msg']<=am["msg"]&&aP["lastMsg"]===am["lastMsg"])continue;aR=(await j(a6,"extractMarkdownBlock",a7["message"]))?.['markdown']??'';}else aR=(await j(a6,"extractDomDiff",ac))?.["markdown"]??'';}}catch(aT){if(aT instanceof m)throw aT;continue;}if(aR=aR["trim"](),!(!aR||ac&&aR["includes"](ac))&&(!a2["accept"]||a2["accept"](aR)))return{'text':aR,'strategy':aQ};}return null;},aB=ay+a2["timeoutMs"];let aC=await az(aB);a9('extract',"running");let aD=await aA();if(aD||an||(await ao("后台没有渲染回复，已切到前台"),aC=await az(Math["max"](aB,a5()+0x7530)),aD=await aA()),!aD){`;

const WAIT_EXTRACT_V8 = `const __wlCal=require("../extensions/web-llm-calibration.cjs");/* shine-web-llm-wait-extract */const ay=a5(),az=async aP=>{const bu=bo;a9("wait",'running');let aQ=-0x1,aInit=-0x1,aR=a5(),aS=!0x1;const aT=a5();for(;a5()<aP;){await a4(0x3e8),await at();const aU=await j(a6,"bodyLen"),aV=await j(a6,"busy",a7["stop"]);if(aInit<0)aInit=aU;if(aS||=aV,aU!==aQ&&(aQ=aU,aR=a5()),!aV&&a5()-aT>=0x7d0){const aQuietMs=aS?0xbb8:(aU>aInit+0x14?0x1770:0x3a98);if(a5()-aR>=aQuietMs)return a9("wait",'ok'),!0x0;}}return a9('wait',"fail",'等待超时'),!0x1;},aA=async()=>{const bv=bo;await at();const aP=await j(a6,'counts',a7["copy"],a7["message"]);for(const aQ of D(P,a2["ignoreLearned"]?void 0x0:a8?.['extract'])){const aSels="copyHook"===aQ?(a7["copy"]?[a7["copy"],null]:[null]):"markdownBlock"===aQ?(a7["message"]?[a7["message"],null]:[null]):[null];for(const aSel of aSels){let aR='';try{if("copyHook"===aQ){if(!__wlCal.hasNewCopyButton(aP,am,!aSel))continue;const aS=await j(a6,"copyViaHook",aSel,0x7d0);aR=aS['ok']?aS["text"]??'':'';}else if("markdownBlock"===aQ){if(!__wlCal.hasNewMarkdownBlock(aP,am,!aSel))continue;aR=(await j(a6,"extractMarkdownBlock",aSel))?.['markdown']??'';}else{aR=(await j(a6,"extractDomDiff",ac))?.["markdown"]??'';}}catch(aT){if(aT instanceof m)throw aT;continue;}if(aR=aR["trim"](),!(!aR||ac&&aR["includes"](ac))&&(!a2["accept"]||a2["accept"](aR)))return{'text':aR,'strategy':aQ};}}return null;},aB=ay+a2["timeoutMs"];let aC=await az(aB);a9('extract',"running");let aD=await aA();if(!aD&&!an){await ao("后台没有渲染回复，已切到前台");aC=await az(Math["max"](aB,a5()+0x7530));aD=await aA();}if(!aD&&aC&&a5()<aB&&await j(a6,"busy",a7["stop"])){aC=await az(aB);aD=await aA();}if(!aD){`;

const WAIT_EXTRACT_V9 = `const __wlCal=require("../extensions/web-llm-calibration.cjs");/* shine-web-llm-wait-extract-v9 */const ay=a5(),az=async aP=>{const bu=bo;a9("wait",'running');let aQ=-0x1,aInit=-0x1,aR=a5(),aS=!0x1;const aT=a5();for(;a5()<aP;){await a4(0x3e8),await at();const aU=await j(a6,"bodyLen"),aV=await j(a6,"busy",a7["stop"]);if(aInit<0)aInit=aU;if(aS||=aV,aU!==aQ&&(aQ=aU,aR=a5()),!aV&&a5()-aT>=0x7d0&&a5()-aR>=0xbb8){const aNowCounts=aS?null:await j(a6,'counts',a7["copy"],a7["message"]);const aGrew=aNowCounts?__wlCal.hasAnyReplyGrowth(aNowCounts,am):!0x1;const aQuietMs=aS||aGrew?0xbb8:(aU>aInit+0x14?0x2ee0:0xafc8);if(a5()-aR>=aQuietMs)return a9("wait",'ok'),!0x0;}}return a9('wait',"fail",'等待超时'),!0x1;},aA=async()=>{const bv=bo;await at();const aP=await j(a6,'counts',a7["copy"],a7["message"]);for(const aQ of D(P,a2["ignoreLearned"]?void 0x0:a8?.['extract'])){const aSels="copyHook"===aQ?(a7["copy"]?[a7["copy"],null]:[null]):"markdownBlock"===aQ?(a7["message"]?[a7["message"],null]:[null]):[null];for(const aSel of aSels){let aR='';try{if("copyHook"===aQ){if(!__wlCal.hasNewCopyButton(aP,am,!aSel))continue;const aS=await j(a6,"copyViaHook",aSel,0x7d0);aR=aS['ok']?aS["text"]??'':'';}else if("markdownBlock"===aQ){if(!__wlCal.hasNewMarkdownBlock(aP,am,!aSel))continue;aR=(await j(a6,"extractMarkdownBlock",aSel))?.['markdown']??'';}else{aR=(await j(a6,"extractDomDiff",ac))?.["markdown"]??'';}}catch(aT){if(aT instanceof m)throw aT;continue;}if(aR=aR["trim"](),aR&&!__wlCal.isPromptEcho(aR,a2["prompt"],aQ)&&(!a2["accept"]||a2["accept"](aR)))return{'text':aR,'strategy':aQ};}}return null;},aB=ay+a2["timeoutMs"];let aC=await az(aB);a9('extract',"running");let aD=await aA();if(!aD&&!an){await ao("后台没有渲染回复，已切到前台");aC=await az(Math["max"](aB,a5()+0x7530));aD=await aA();}for(let aRetry=0;!aD&&aC&&aRetry<2&&a5()<aB;aRetry++){if(E(await j(a6,"bodyTail",0x320)))break;const aStillBusy=await j(a6,"busy",a7["stop"]);aC=await az(aStillBusy?aB:Math["min"](aB,a5()+0xafc8));a9('extract',"running");aD=await aA();}if(!aD){`;

const WAIT_EXTRACT_V10 = `const __wlCal=require("../extensions/web-llm-calibration.cjs");/* shine-web-llm-wait-extract-v10 */const ay=a5(),az=async aP=>{const bu=bo;a9("wait",'running');let aQ=-0x1,aInit=-0x1,aR=a5(),aS=!0x1;const aT=a5();for(;a5()<aP;){await a4(0x3e8),await at();const aU=await j(a6,"bodyLen"),aV=await j(a6,"busy",a7["stop"]);if(aInit<0)aInit=aU;if(aS||=aV,aU!==aQ&&(aQ=aU,aR=a5()),!aV&&a5()-aT>=0x7d0&&a5()-aR>=0xbb8){const aNowCounts=aS?null:await j(a6,'counts',a7["copy"],a7["message"]);const aGrew=aNowCounts?__wlCal.hasAnyReplyGrowth(aNowCounts,am):!0x1;const aQuietMs=aS||aGrew?0xbb8:(aU>aInit+0x14?0x3a98:0xafc8);if(a5()-aR>=aQuietMs)return a9("wait",'ok'),!0x0;}}return a9('wait',"fail",'等待超时'),!0x1;},aA=async()=>{const bv=bo;await at();const aP=await j(a6,'counts',a7["copy"],a7["message"]);for(const aQ of D(P,a2["ignoreLearned"]?void 0x0:a8?.['extract'])){const aSels="copyHook"===aQ?(a7["copy"]?[a7["copy"],null]:[null]):"markdownBlock"===aQ?(a7["message"]?[a7["message"],null]:[null]):[null];for(const aSel of aSels){let aR='';try{if("copyHook"===aQ){if(!__wlCal.hasNewCopyButton(aP,am,!aSel))continue;const aS=await j(a6,"copyViaHook",aSel,0x7d0);aR=aS['ok']?aS["text"]??'':'';}else if("markdownBlock"===aQ){if(!__wlCal.hasNewMarkdownBlock(aP,am,!aSel))continue;aR=(await j(a6,"extractMarkdownBlock",aSel))?.['markdown']??'';}else{aR=(await j(a6,"extractDomDiff",ac))?.["markdown"]??'';}}catch(aT){if(aT instanceof m)throw aT;continue;}if(aR=aR["trim"](),aR&&!__wlCal.isPromptEcho(aR,a2["prompt"],aQ)&&(!a2["accept"]||a2["accept"](aR)))return{'text':aR,'strategy':aQ};}}return null;},aB=ay+a2["timeoutMs"];let aC=await az(aB);a9('extract',"running");let aD=await aA();if(!aD&&!an){await ao("后台没有渲染回复，已切到前台");aC=await az(Math["max"](aB,a5()+0x7530));aD=await aA();}for(let aRetry=0;!aD&&aC&&aRetry<4&&a5()<aB;aRetry++){if(E(await j(a6,"bodyTail",0x320)))break;aC=await az(aB);a9('extract',"running");aD=await aA();}if(!aD){`;

const WAIT_EXTRACT_V11_PREV = `const __wlCal=require("../extensions/web-llm-calibration.cjs");const __wlLong=require("../extensions/web-llm-long-session.cjs");/* shine-web-llm-wait-extract-v11 */const ay=a5(),az=async aP=>{const bu=bo;a9("wait",'running');let aQ=-0x1,aInit=-0x1,aR=a5(),aS=!0x1;const aT=a5();for(;a5()<aP;){await a4(0x3e8),await at();const aU=await j(a6,"bodyLen"),aV=await j(a6,"busy",a7["stop"]);if(aInit<0)aInit=aU;if(aS||=aV,aU!==aQ&&(aQ=aU,aR=a5()),!aV&&a5()-aT>=0x7d0&&a5()-aR>=0xbb8){const aNowCounts=aS?null:await j(a6,'counts',a7["copy"],a7["message"]);const aGrew=aNowCounts?__wlCal.hasAnyReplyGrowth(aNowCounts,am):!0x1;const aQuietMs=aS||aGrew?0xbb8:(aU>aInit+0x14?0x3a98:0xafc8);if(a5()-aR>=aQuietMs)return a9("wait",'ok'),!0x0;}}return a9('wait',"fail",'等待超时'),!0x1;},aA=async()=>{const bv=bo;await at();const aP=await j(a6,'counts',a7["copy"],a7["message"]);for(const aQ of D(P,a2["ignoreLearned"]?void 0x0:a8?.['extract'])){const aSels="copyHook"===aQ?(a7["copy"]?[a7["copy"],null]:[null]):"markdownBlock"===aQ?(a7["message"]?[a7["message"],null]:[null]):[null];for(const aSel of aSels){let aR='';try{if("copyHook"===aQ){if(!__wlCal.hasNewCopyButton(aP,am,!aSel))continue;const aS=await j(a6,"copyViaHook",aSel,0x7d0);aR=aS['ok']?aS["text"]??'':'';}else if("markdownBlock"===aQ){if(!__wlCal.hasNewMarkdownBlock(aP,am,!aSel))continue;aR=(await j(a6,"extractMarkdownBlock",aSel))?.['markdown']??'';}else{aR=(await j(a6,"extractDomDiff",ac))?.["markdown"]??'';}}catch(aT){if(aT instanceof m)throw aT;continue;}if(aR=aR["trim"](),aR&&!__wlCal.isPromptEcho(aR,a2["prompt"],aQ)&&(!a2["accept"]||a2["accept"](aR)))return{'text':aR,'strategy':aQ};}}return null;},aB=ay+a2["timeoutMs"];let aC=await az(aB);a9('extract',"running");let aD=await aA();if(!aD&&!an){await ao("后台没有渲染回复，已切到前台");aC=await az(Math["max"](aB,a5()+0x7530));aD=await aA();}for(let aRetry=0;!aD&&aC&&aRetry<4&&a5()<aB;aRetry++){const __wlTail=await j(a6,"bodyTail",0x320);if(__wlLong.isConversationTooLongPageNotice(__wlTail)||E(__wlTail))break;aC=await az(aB);a9('extract',"running");aD=await aA();}if(!aD){`;

const WAIT_EXTRACT_V11 = `const __wlCal=require("../extensions/web-llm-calibration.cjs");const __wlLong=require("../extensions/web-llm-long-session.cjs");/* shine-web-llm-wait-extract-v10 */${MARKER_WAIT_EXTRACT}const ay=a5(),az=async aP=>{const bu=bo;a9("wait",'running');let aQ=-0x1,aInit=-0x1,aR=a5(),aS=!0x1;const aT=a5();for(;a5()<aP;){await a4(0x3e8),await at();const aU=await j(a6,"bodyLen"),aV=await j(a6,"busy",a7["stop"]);if(aInit<0)aInit=aU;if(aS||=aV,aU!==aQ&&(aQ=aU,aR=a5()),!aV&&a5()-aT>=0x7d0&&a5()-aR>=0xbb8){const aNowCounts=aS?null:await j(a6,'counts',a7["copy"],a7["message"]);const aGrew=aNowCounts?__wlCal.hasAnyReplyGrowth(aNowCounts,am):!0x1;const aQuietMs=aS||aGrew?0xbb8:(aU>aInit+0x14?0x3a98:0xafc8);if(a5()-aR>=aQuietMs)return a9("wait",'ok'),!0x0;}}return a9('wait',"fail",'等待超时'),!0x1;},aA=async()=>{const bv=bo;await at();const aP=await j(a6,'counts',a7["copy"],a7["message"]);for(const aQ of D(P,a2["ignoreLearned"]?void 0x0:a8?.['extract'])){const aSels="copyHook"===aQ?(a7["copy"]?[a7["copy"],null]:[null]):"markdownBlock"===aQ?(a7["message"]?[a7["message"],null]:[null]):[null];for(const aSel of aSels){let aR='';try{if("copyHook"===aQ){if(!__wlCal.hasNewCopyButton(aP,am,!aSel))continue;const aS=await j(a6,"copyViaHook",aSel,0x7d0);aR=aS['ok']?aS["text"]??'':'';}else if("markdownBlock"===aQ){if(!__wlCal.hasNewMarkdownBlock(aP,am,!aSel))continue;aR=(await j(a6,"extractMarkdownBlock",aSel))?.['markdown']??'';}else{aR=(await j(a6,"extractDomDiff",ac))?.["markdown"]??'';}}catch(aT){if(aT instanceof m)throw aT;continue;}if(aR=aR["trim"](),aR&&!__wlCal.isPromptEcho(aR,a2["prompt"],aQ)&&(!a2["accept"]||a2["accept"](aR)))return{'text':aR,'strategy':aQ};}}return null;},aB=ay+a2["timeoutMs"];let aC=await az(aB);a9('extract',"running");let aD=await aA();if(!aD&&!an){await ao("后台没有渲染回复，已切到前台");aC=await az(Math["max"](aB,a5()+0x7530));aD=await aA();}for(let aRetry=0;!aD&&aC&&aRetry<4&&a5()<aB;aRetry++){const __wlTail=await j(a6,"bodyTail",0x320);if(__wlLong.isConversationTooLongPageNotice(__wlTail)||E(__wlTail))break;aC=await az(aB);a9('extract',"running");aD=await aA();}if(!aD){`;

export function patchWebLlmDriverSource(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      [
        'a7=async a8=>{const bf=bb,a9=await a6("Runtime.evaluate",{\'expression\':a8,\'returnByValue\':!0x0,\'awaitPromise\':!0x0});if(a9?.["exceptionDetails"])throw new Error("页面脚本异常："+(a9["exceptionDetails"]["exception"]?.["description"]||a9["exceptionDetails"]["text"]||"unknown"));return a9?.["result"]?.["value"];};',
      ],
      `a7=async a8=>{${MARKER_EVAL_RETRY}const bf=bb;for(let aTry=0;;aTry++){try{const a9=await a6("Runtime.evaluate",{'expression':a8,'returnByValue':!0x0,'awaitPromise':!0x0});if(a9?.["exceptionDetails"])throw new Error("页面脚本异常："+(a9["exceptionDetails"]["exception"]?.["description"]||a9["exceptionDetails"]["text"]||"unknown"));return a9?.["result"]?.["value"];}catch(aErr){if(aTry<3&&/Cannot find default execution context|Execution context was destroyed/i.test(String(aErr?.message||aErr))){await new Promise(r=>setTimeout(r,400));continue;}throw aErr;}}};`,
      MARKER_EVAL_RETRY,
      'Runtime.evaluate transient navigation retry',
    ],
    [
      [
        'var VERSION = 6\\r\\n  if (window.__swl && window.__swl.v === VERSION) return\\r\\n\\r\\n  var INPUT_SEL = \'textarea, [contenteditable=\\"true\\"], [contenteditable=\\"\\"], [role=\\"textbox\\"]\'\\r\\n  var BTN_SEL = \'button, [role=\\"button\\"]\'\\r\\n  var LOGIN_TEXT = /^(登录|登入|注册|log ?in|sign ?in|sign ?up)$/i\\r\\n  var STOP_LABEL = /停止|stop/i\\r\\n  var COPY_LABEL = /copy|复制/i',
        'var VERSION = 7 /* shine-web-llm-fallback */\\r\\n  if (window.__swl && window.__swl.v === VERSION) return\\r\\n\\r\\n  var INPUT_SEL = \'textarea, [contenteditable=\\"true\\"], [contenteditable=\\"\\"], [role=\\"textbox\\"]\'\\r\\n  var BTN_SEL = \'button, [role=\\"button\\"]\'\\r\\n  var LOGIN_TEXT = /^(登录|登入|注册|log ?in|sign ?in|sign ?up)$/i\\r\\n  var STOP_LABEL = /停止|终止|中断|stop|cancel response|abort/i\\r\\n  var COPY_LABEL = /copy|复制/i',
        'var VERSION = 8 /* shine-web-llm-fallback-v8 */\\r\\n  if (window.__swl && window.__swl.v === VERSION) return\\r\\n\\r\\n  var INPUT_SEL = \'textarea, [contenteditable=\\"true\\"], [contenteditable=\\"\\"], [role=\\"textbox\\"]\'\\r\\n  var BTN_SEL = \'button, [role=\\"button\\"]\'\\r\\n  var LOGIN_TEXT = /^(登录|登入|注册|log ?in|sign ?in|sign ?up)$/i\\r\\n  var STOP_LABEL = /停止|终止|中断|stop|cancel response|abort/i\\r\\n  var COPY_LABEL = /copy|复制/i\\r\\n  var NOT_COPY_LABEL = /copy prompt|copy code|复制提示词|复制提问|复制代码/i',
        'var VERSION = 9 /* shine-web-llm-fallback-v9 */\\r\\n  if (window.__swl && window.__swl.v === VERSION) return\\r\\n\\r\\n  var INPUT_SEL = \'textarea, [contenteditable=\\"true\\"], [contenteditable=\\"\\"], [role=\\"textbox\\"]\'\\r\\n  var BTN_SEL = \'button, [role=\\"button\\"]\'\\r\\n  var LOGIN_TEXT = /^(登录|登入|注册|log ?in|sign ?in|sign ?up)$/i\\r\\n  var STOP_LABEL = /停止|终止|中断|stop|cancel response|abort/i\\r\\n  var COPY_LABEL = /copy|复制/i\\r\\n  var NOT_COPY_LABEL = /copy prompt|copy code|复制提示词|复制提问|复制代码/i',
        'var VERSION = 10 /* shine-web-llm-fallback-v10 */\\r\\n  if (window.__swl && window.__swl.v === VERSION) return\\r\\n\\r\\n  var INPUT_SEL = \'textarea, [contenteditable=\\"true\\"], [contenteditable=\\"\\"], [role=\\"textbox\\"]\'\\r\\n  var BTN_SEL = \'button, [role=\\"button\\"]\'\\r\\n  var LOGIN_TEXT = /^(登录|登入|注册|log ?in|sign ?in|sign ?up)$/i\\r\\n  var STOP_LABEL = /停止|终止|中断|stop|cancel response|abort/i\\r\\n  var COPY_LABEL = /copy|复制/i\\r\\n  var NOT_COPY_LABEL = /copy prompt|copy code|复制提示词|复制提问|复制代码/i',
      ],
      `${MARKER_VERSION}\\r\\n  if (window.__swl && window.__swl.v === VERSION) return\\r\\n\\r\\n  var INPUT_SEL = 'textarea, [contenteditable=\\"true\\"], [contenteditable=\\"\\"], [role=\\"textbox\\"]'\\r\\n  var BTN_SEL = 'button, [role=\\"button\\"]'\\r\\n  var LOGIN_TEXT = /^(登录|登入|注册|log ?in|sign ?in|sign ?up)$/i\\r\\n  var STOP_LABEL = /停止|终止|中断|stop|cancel response|abort/i\\r\\n  var COPY_LABEL = /copy|复制/i\\r\\n  var NOT_COPY_LABEL = /copy prompt|copy code|复制提示词|复制提问|复制代码/i`,
      MARKER_VERSION,
      'runtime VERSION, STOP_LABEL, and NOT_COPY_LABEL',
    ],
    [
      "function txt(el) { return (el.innerText != null ? el.innerText : el.textContent || '') }",
      `function txt(el) { ${MARKER_TXT} if (!el) return ''; return (el.innerText != null ? el.innerText : el.textContent || '') }`,
      MARKER_TXT,
      'txt(el) null guard',
    ],
    [
      [
        'function bodyLen() { return txt(document.body).length }\\r\\n\\r\\n  function bodyTail(n) { var t = txt(document.body); return t.slice(Math.max(0, t.length - n)) }',
        `function bodyLen() { /* shine-web-llm-bodylen-noreflow */ var b = document.body; return b && b.textContent != null ? b.textContent.length : 0 }\\r\\n\\r\\n  function bodyTail(n) { var b = document.body; var t = b && b.textContent != null ? b.textContent : ''; return t.slice(Math.max(0, t.length - n)) }`,
      ],
      `function bodyLen() { ${MARKER_BODYLEN} var b = document.body; return b && b.textContent != null ? b.textContent.length : 0 }\\r\\n\\r\\n  function bodyTail(n) { var t = txt(document.body); return t.slice(Math.max(0, t.length - n)) }`,
      MARKER_BODYLEN,
      'reflow-free textContent bodyLen while preserving script-free visible bodyTail',
    ],
    [
      `'quota_exceeded':"该站额度用完或被限流，请稍后再试，或用 site 参数换一个站点。",`,
      `'conversation_too_long':${MARKER_TOO_LONG_HINT}"当前网页对话已达长度上限，系统会自动开启新网页并继承进度。",'quota_exceeded':"该站额度用完或被限流，请稍后再试，或直接切换到其他网页大模型站点（系统会自动继承当前进度）。",`,
      MARKER_TOO_LONG_HINT,
      'conversation_too_long error hint and cross-site quota guidance',
    ],
    [
      'function busy(stopSel) {\\r\\n    if (stopSel) {\\r\\n      var s = lastOf(stopSel)\\r\\n      return !!(s && shown(s))\\r\\n    }\\r\\n    return Array.prototype.some.call(document.querySelectorAll(BTN_SEL), function (b) {\\r\\n      return STOP_LABEL.test(label(b)) && shown(b)\\r\\n    })\\r\\n  }',
      `function busy(stopSel) { ${MARKER_BUSY}\\r\\n    if (stopSel) {\\r\\n      try {\\r\\n        if (Array.prototype.some.call(document.querySelectorAll(stopSel), shown)) return true\\r\\n      } catch {}\\r\\n    }\\r\\n    return Array.prototype.some.call(document.querySelectorAll(BTN_SEL), function (b) {\\r\\n      return STOP_LABEL.test(label(b)) && shown(b)\\r\\n    })\\r\\n  }`,
      MARKER_BUSY,
      'busy(stopSel) fallback',
    ],
    [
      [
        "function findCopyButton(sel) {\\r\\n    if (sel) return lastOf(sel)\\r\\n    var btns = Array.prototype.filter.call(document.querySelectorAll(BTN_SEL), function (b) {\\r\\n      return COPY_LABEL.test(label(b)) && !b.closest('code-block, pre, [data-code-block]')\\r\\n    })\\r\\n    return btns[btns.length - 1] || null\\r\\n  }",
        "function genericCopyButtons() { /* shine-web-llm-copy-fallback */\\r\\n    return Array.prototype.filter.call(document.querySelectorAll(BTN_SEL), function (b) {\\r\\n      return COPY_LABEL.test(label(b)) && !b.closest('code-block, pre, [data-code-block]')\\r\\n    })\\r\\n  }\\r\\n  function findCopyButton(sel) {\\r\\n    var hit = sel ? lastOf(sel) : null\\r\\n    if (hit) return hit\\r\\n    var btns = genericCopyButtons()\\r\\n    return btns[btns.length - 1] || null\\r\\n  }",
      ],
      `function genericCopyButtons() { ${MARKER_COPY}\\r\\n    return Array.prototype.filter.call(document.querySelectorAll(BTN_SEL), function (b) {\\r\\n      var lbl = label(b)\\r\\n      return COPY_LABEL.test(lbl) && !NOT_COPY_LABEL.test(lbl) && !b.closest('code-block, pre, [data-code-block]')\\r\\n    })\\r\\n  }\\r\\n  function findCopyButton(sel) {\\r\\n    var hit = sel ? lastOf(sel) : null\\r\\n    if (hit) return hit\\r\\n    var btns = genericCopyButtons()\\r\\n    return btns[btns.length - 1] || null\\r\\n  }`,
      MARKER_COPY,
      'findCopyButton(sel) fallback excluding prompt/code copy buttons',
    ],
    [
      [
        'function extractMarkdownBlock(sel) {\\r\\n    var root = sel ? lastOf(sel) : null\\r\\n    if (!sel) {\\r\\n      var all = topLevel(Array.prototype.slice.call(document.querySelectorAll(\'[class*=\\"markdown\\"], [class*=\\"prose\\"]\')))\\r\\n      root = all[all.length - 1] || null\\r\\n    }\\r\\n    if (!root) return null\\r\\n    return toMarkdown(root)\\r\\n  }',
        'function genericMarkdownBlocks() { /* shine-web-llm-md-fallback */\\r\\n    return topLevel(Array.prototype.slice.call(document.querySelectorAll(\'[class*=\\"markdown\\"], [class*=\\"prose\\"]\')))\\r\\n  }\\r\\n  function extractMarkdownBlock(sel) {\\r\\n    var root = sel ? lastOf(sel) : null\\r\\n    if (!root) {\\r\\n      var all = genericMarkdownBlocks()\\r\\n      root = all[all.length - 1] || null\\r\\n    }\\r\\n    if (!root) return null\\r\\n    return toMarkdown(root)\\r\\n  }',
      ],
      `function isMarkdownClass(cls) {\\r\\n    return String(cls || '').split(/\\\\s+/).some(function (tok) {\\r\\n      return tok && !/^(?:enable|disable)-/i.test(tok) && /(?:^|-)(?:markdown|prose)(?:-|$)/i.test(tok)\\r\\n    })\\r\\n  }\\r\\n  function genericMarkdownBlocks() { ${MARKER_MD}\\r\\n    var nodes = Array.prototype.filter.call(document.querySelectorAll('[class*=\\"markdown\\"], [class*=\\"prose\\"]'), function (el) {\\r\\n      if (!el || /^(BODY|HTML|MAIN|CHAT-APP|INFINITE-SCROLLER)$/.test(el.tagName)) return false\\r\\n      if (!isMarkdownClass(el.className)) return false\\r\\n      if (el.querySelector && el.querySelector(INPUT_SEL)) return false\\r\\n      return true\\r\\n    })\\r\\n    return topLevel(nodes)\\r\\n  }\\r\\n  function extractMarkdownBlock(sel) {\\r\\n    var root = sel ? lastOf(sel) : null\\r\\n    if (!root) {\\r\\n      var all = genericMarkdownBlocks()\\r\\n      root = all[all.length - 1] || null\\r\\n    }\\r\\n    if (!root) return null\\r\\n    return toMarkdown(root)\\r\\n  }`,
      MARKER_MD,
      'extractMarkdownBlock(sel) fallback excluding shell/feature-flag classes',
    ],
    [
      'counts: function (copySel, msgSel) {\\r\\n      var copy = copySel ? qsaLen(copySel)\\r\\n        : Array.prototype.filter.call(document.querySelectorAll(BTN_SEL), function (b) { return COPY_LABEL.test(label(b)) && !b.closest(\'code-block, pre, [data-code-block]\') }).length\\r\\n      var blocks = msgSel ? (function () { try { return document.querySelectorAll(msgSel) } catch { return [] } })()\\r\\n        : topLevel(Array.prototype.slice.call(document.querySelectorAll(\'[class*=\\"markdown\\"], [class*=\\"prose\\"]\')))\\r\\n      var last = blocks[blocks.length - 1]\\r\\n      // lastMsg：块数没变多但最后一块换了内容（SPA 切新对话时基线还是旧对话）也算新回复\\r\\n      return { copy: copy, msg: blocks.length, lastMsg: last ? txt(last).trim().slice(0, 200) : \'\' }\\r\\n    },',
      `counts: function (copySel, msgSel) { ${MARKER_COUNTS}\\r\\n      var genCopyBtns = genericCopyButtons()\\r\\n      var genBlocks = genericMarkdownBlocks()\\r\\n      var genLast = genBlocks[genBlocks.length - 1]\\r\\n      var copy = copySel ? qsaLen(copySel) : genCopyBtns.length\\r\\n      var blocks = msgSel ? (function () { try { return document.querySelectorAll(msgSel) } catch { return [] } })() : genBlocks\\r\\n      var last = blocks[blocks.length - 1]\\r\\n      return { copy: copy, msg: blocks.length, lastMsg: last ? txt(last).trim().slice(0, 200) : '', genCopy: genCopyBtns.length, genMsg: genBlocks.length, genLastMsg: genLast ? txt(genLast).trim().slice(0, 200) : '' }\\r\\n    },`,
      MARKER_COUNTS,
      'counts(copySel, msgSel) dual override + generic tracking',
    ],
    [
      [WAIT_EXTRACT_V6, WAIT_EXTRACT_V8, WAIT_EXTRACT_V9, WAIT_EXTRACT_V10, WAIT_EXTRACT_V11_PREV],
      WAIT_EXTRACT_V11,
      `/* shine-web-llm-wait-extract-v10 */${MARKER_WAIT_EXTRACT}`,
      'wait + extract fallback loop in R()',
    ],
    [
      `if(!aD){if(E(await j(a6,"bodyTail",0x320))&&aa("quota_exceeded","extract",a1["name"]+(" 提示额度用完或被限流。")),!aC)return a9("extract","skip","超时，尚无可抽取内容"),{'text':'','codeBlocks':[],'conversationUrl':await a6["url"](),'elapsedSec':Math["round"]((a5()-ay)/0x3e8),'timedOut':!0x0,'used':{'input':ai,'send':au,'extract':a8?.["extract"]??"markdownBlock"},'healed':ab,'foregrounded':an};aa("page_changed",'extract',a2["accept"]?a1["name"]+(" 抽到的回复与暗号不一致（或抽不到回复）。"):a1["name"]+(" 抽不到回复内容。"));}return E(aD["text"])&&aa("quota_exceeded","extract",a1["name"]+(" 提示额度用完或被限流：")+aD["text"]["slice"](0x0,0x50)),`,
      `if(!aD){${MARKER_TOO_LONG_EXTRACT}const __failTail=await j(a6,"bodyTail",0x320);if(__wlLong.isConversationTooLongPageNotice(__failTail))aa("conversation_too_long","extract",a1["name"]+" 提示当前对话已达长度上限。");if(E(__failTail)&&aa("quota_exceeded","extract",a1["name"]+(" 提示额度用完或被限流。")),!aC)return a9("extract","skip","超时，尚无可抽取内容"),{'text':'','codeBlocks':[],'conversationUrl':await a6["url"](),'elapsedSec':Math["round"]((a5()-ay)/0x3e8),'timedOut':!0x0,'used':{'input':ai,'send':au,'extract':a8?.["extract"]??"markdownBlock"},'healed':ab,'foregrounded':an};aa("page_changed",'extract',a2["accept"]?a1["name"]+(" 抽到的回复与暗号不一致（或抽不到回复）。"):a1["name"]+(" 抽不到回复内容。"));}if(__wlLong.isConversationTooLongPageNotice(aD["text"]))aa("conversation_too_long","extract",a1["name"]+" 提示当前对话已达长度上限："+aD["text"]["slice"](0x0,0x50));return E(aD["text"])&&aa("quota_exceeded","extract",a1["name"]+(" 提示额度用完或被限流：")+aD["text"]["slice"](0x0,0x50)),`,
      MARKER_TOO_LONG_EXTRACT,
      'prioritize conversation_too_long before quota_exceeded in extract error classification',
    ],
    [
      `'accept':a8=>function(a9,aa){const bz=by,ab=a9["split"]('\\x0a')['some'](ad=>ad["trim"]()==="SHINEAI-OK-"+aa),ac=_(a9)["some"](ad=>('js'===ad["lang"]||"javascript"===ad["lang"])&&ad["code"]["trim"]()==="console.log('"+aa+'\\x27)');return ab&&ac;}(a8,a4)`,
      `'accept':a8=>${MARKER_CALIBRATE}require("../extensions/web-llm-calibration.cjs").matchesCalibrationReply(a8,a4,_)`,
      MARKER_CALIBRATE,
      'calibration accept matcher in H()',
    ],
    [
      `a6=a2&&a5["find"](a7=>a7["url"]===a2)||a5["find"](a7=>function(a8){const ba=b8;try{return new URL(a8)["host"];}catch{return'';}}(a7["url"])===a1['host']);`,
      `a6=${MARKER_TAB_ISOLATION}require("../extensions/web-llm-calibration.cjs").selectReusableWebLlmTab(a5,a1,a2);`,
      MARKER_TAB_ISOLATION,
      'strict Web LLM tab isolation in b()',
    ],
    [
      `const a8=await y(a7["webSocketDebuggerUrl"]);try{return await a3({'page':a8,'activate':()=>v(a0,a7['id'])});}finally{a8['close']();}`,
      `const __wlTabCal=${MARKER_TAB_LOCK}require("../extensions/web-llm-calibration.cjs");__wlTabCal.acquireWebLlmTab(a7['id']);let a8;try{a8=await y(a7["webSocketDebuggerUrl"]);return await a3({'page':a8,'activate':()=>v(a0,a7['id'])});}finally{try{a8?.['close']();}catch{}__wlTabCal.releaseWebLlmTab(a7['id']);}`,
      MARKER_TAB_LOCK,
      'in-flight Web LLM tab lock in G()',
    ],
    [
      `a9("login",'ok'),a9("input","running");`,
      `a9("login",'ok');let __wlCtrlNotes=[];${MARKER_CONTROLS_APPLY}if(a2["webSubModel"]||a2["webThinkingEffort"]){const __wlCtrlRes=await require("../extensions/web-llm-controls.cjs").applyPageControls(a6,a1,{subModel:a2["webSubModel"],thinkingEffort:a2["webThinkingEffort"]});if(Array.isArray(__wlCtrlRes?.notes)&&__wlCtrlRes.notes.length)__wlCtrlNotes=__wlCtrlRes.notes;}a9("input","running");`,
      MARKER_CONTROLS_APPLY,
      'apply Web LLM sub-model and thinking controls in R()',
    ],
    [
      `'used':{'input':ai,'send':au,'extract':aD['strategy']},'healed':ab,'foregrounded':an};}`,
      `'used':{'input':ai,'send':au,'extract':aD['strategy']},'healed':ab,'foregrounded':an,'controlNotes':__wlCtrlNotes};}`,
      `'controlNotes':__wlCtrlNotes`,
      'return controlNotes from R()',
    ],
    [
      [
        `exports["askSite"]=async function(a0,a1){`,
        `/* shine-web-llm-with-site-page */exports["withSitePage"]=G;exports["askSite"]=async function(a0,a1){`,
      ],
      `${MARKER_WITH_SITE_PAGE}exports["withSitePage"]=G;exports["connectCdpPage"]=y;exports["activateCdpPage"]=v;exports["listCdpPages"]=async function(a0){const a1=await w(a0,"/json/list");return Array["isArray"](a1)?a1["filter"](a2=>a2&&"page"===a2["type"]):[];};exports["askSite"]=async function(a0,a1){`,
      MARKER_WITH_SITE_PAGE,
      'export CDP page helpers on presets.cjs',
    ],
    [
      `const a7=await R(a6,a4,{'prompt':a1['prompt'],'conversationUrl':a1["conversationUrl"],'newChat':a1["newChat"],'timeoutMs':a1["timeoutMs"],'onProgress':a1["onProgress"]},a2)`,
      `const a7=await R(a6,a4,{'prompt':a1['prompt'],'conversationUrl':a1["conversationUrl"],'newChat':a1["newChat"],'timeoutMs':a1["timeoutMs"],'onProgress':a1["onProgress"],/* shine-web-llm-controls-forward */'webSubModel':a1["webSubModel"],'webThinkingEffort':a1["webThinkingEffort"]},a2)`,
      MARKER_CONTROLS_FORWARD,
      'forward webSubModel and webThinkingEffort in askSite()',
    ],
    [
      `'healed':a7["healed"],'calibrated':a5};`,
      `'healed':a7["healed"],'calibrated':a5,...(Array.isArray(a7["controlNotes"])&&a7["controlNotes"].length?{'controlNotes':a7["controlNotes"]}:{})};`,
      `{'controlNotes':a7["controlNotes"]}`,
      'return controlNotes from askSite()',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchBrowserUaSource(source) {
  let next = source;
  let changed = false;

  const uaFn = replaceUnique(
    next,
    'function the(a02){const cdx=a7z;return a02["replace"](/ shineai\\/\\S+/gi,\'\')["replace"](/ Electron\\/\\S+/g,\'\');}',
    `function the(a02){const cdx=a7z;return ${MARKER_UA}a02["replace"](/ shineai[^\\s/]*\\/\\S+/gi,'')["replace"](/ Electron\\/\\S+/g,'');}`,
    MARKER_UA,
    'built-in browser UA shineai-dev stripping',
  );
  next = uaFn.source;
  if (uaFn.changed) changed = true;

  const tabUa = replaceUnique(
    next,
    'this["tabs"]["set"](a08,a09),this["wireTabEvents"](a09)',
    `${MARKER_TAB_UA}a07["webContents"]["setUserAgent"](the(a07["webContents"]["getUserAgent"]())),this["tabs"]["set"](a08,a09),this["wireTabEvents"](a09)`,
    MARKER_TAB_UA,
    'per-WebContentsView sanitized User-Agent',
  );
  next = tabUa.source;
  if (tabUa.changed) changed = true;

  return { source: next, changed };
}

export function patchWebLlmDriver() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const presetsPath = path.join(root, 'src/main/upstream108/presets.cjs');
  const presetsRes = patchWebLlmDriverSource(fs.readFileSync(presetsPath, 'utf8'));
  if (presetsRes.changed) fs.writeFileSync(presetsPath, presetsRes.source);

  const mainPath = path.join(root, 'src/main/index.js');
  const mainRes = patchBrowserUaSource(fs.readFileSync(mainPath, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainPath, mainRes.source);

  return presetsRes.changed || mainRes.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchWebLlmDriver() ? 'patched Web LLM driver and browser UA' : 'already patched');
}
