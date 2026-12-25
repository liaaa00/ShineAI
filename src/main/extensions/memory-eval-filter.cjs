'use strict';

// Fast, conservative pre-filters for Butler's automatic memory evaluation and
// internal no-tool one-shot calls.
//
// 1. `shouldRunAutoUserInputMemoryEval`: skips obvious throwaway one-shot task
//    requests (e.g. "做一个动画...不要用任何skill，禁止测试") that accidentally
//    hit broad preference regexes (`不要...`), while keeping every genuine
//    explicit remember, durable rule, role statement, and standalone style pref.
// 2. `shouldDisableToolsForOneShot`: strips the 11 workspace tool definitions
//    (~2,894 input tokens) from internal `memory-eval-*` one-shot LLM calls whose
//    prompt explicitly forbids tool calls.

const DURABLE_SCOPE_RE = /以后|今后|下次|一律|始终|每次|总是|默认|习惯|偏好|通常|长期|永远|一般|倾向|宁愿|别老|一直|从来|\b(?:always|never|prefer|usually|whenever|by default|from now on|in general)\b/i;

const CONCISE_STYLE_PREF_RE = /^(?:请)?(?:回答|回复|答复)(?:得)?(?:简洁|简短|精简)(?:一点|些|点)?[。！!]?$|^(?:请)?(?:简洁|简短|精简)(?:一点|些|点)?(?:地)?(?:回答|回复|答复)[。！!]?$|别(?:老|总是|总)(?:给(?:我)?(?:代码|代码里).{0,5}(?:加|添加|写).{0,3}(?:注释|注解)|在代码.{0,5}(?:加|添加|写).{0,3}(?:注释|注解))/i;

const IDENTITY_OR_ROLE_RE = /我是.{0,12}(?:开发|工程师|设计|产品|负责|前端|后端|全栈|运维|测试|架构|经理|学生|老师|研究员)|\b(?:i am|i'm|my role is|i work as)\b/i;

const PERSISTENT_PREF_PHRASE_RE = /我(?:喜欢|讨厌|不喜欢|更想|偏好|习惯|通常|一般|倾向)|(?:用|使用|换成|改成|改用|切换到).{0,15}(?:不要用|而不是|替代)/i;

const ONEOFF_TASK_ACTION_RE = /(?:帮我|请你|请|动用你的能力|给我)?(?:做|写|生成|制作|画|绘制|创建|实现|开发|搭建|修改|改一下|修复|排查|查一下|看看|检查|分析|总结|翻译|打包|运行|测试|整理|列出|搜索|打开|删除|清理|同步|更新|加上|补充|解释|优化)(?:一[个段份套张款页]|这[个段份套张款页]|下|完)?|(?:把|将)这[个段份套张款页行块]/;

const PURE_GREETING_OR_ACK_RE = /^(?:你好|您好|hi|hello|hey|好的|好吧|嗯|哦|行|可以|谢谢|感谢|ok|okay|thanks|thx|收到|继续|开始|开始吧|都做|来吧|没问题|测试|test|ping)[\s,，。.!！?？~]*$/i;

const LOG_OR_CODE_DUMP_RE = /(?:^\s*```|^\s*\{[\s\S]*\}\s*$|^\s*\[(?:20\d\d|info|warn|error|debug)\]|at\s+\S+\s+\([^)]+:\d+:\d+\)|Traceback \(most recent call last\))/m;

function shouldRunAutoUserInputMemoryEval(text, options = {}) {
  if (options.explicitRemember === true) return true;
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length < 4) return false;
  if (PURE_GREETING_OR_ACK_RE.test(trimmed)) return false;

  // Standalone short style preferences & explicit role/identity always pass.
  if (CONCISE_STYLE_PREF_RE.test(trimmed)) return true;
  if (IDENTITY_OR_ROLE_RE.test(trimmed)) return true;

  // Durable cross-session scope/frequency cues ("以后/一律/始终/每次/默认/偏好/always/never...") pass
  // unless the entire message is a raw log/stack dump.
  if (DURABLE_SCOPE_RE.test(trimmed)) {
    return !(trimmed.length > 800 && LOG_OR_CODE_DUMP_RE.test(trimmed));
  }

  // Long pasted logs or code dumps without durable cues are never preferences.
  if (trimmed.length > 600 && LOG_OR_CODE_DUMP_RE.test(trimmed)) return false;

  // Explicit "我喜欢 / 我讨厌 / 改用 X 而不是 Y" statements pass unless clearly a one-off
  // imperative task request (e.g. "帮我做个动画...不要用任何skill，禁止测试").
  if (PERSISTENT_PREF_PHRASE_RE.test(trimmed) && !ONEOFF_TASK_ACTION_RE.test(trimmed)) {
    return true;
  }

  // One-off task requests with only local negative constraints ("不要看其他文件", "禁止测试", "这次...")
  // are skipped before spending an LLM call.
  if (ONEOFF_TASK_ACTION_RE.test(trimmed)) return false;
  if (/^(?:这次|本轮|本次|刚才|现在|这个(?:任务|文件|页面|按钮|动画|脚本|报错|问题))/.test(trimmed)) return false;

  // Conservative default for remaining concise non-task preference/feedback statements.
  return trimmed.length <= 240;
}

function shouldDisableToolsForOneShot(sessionId, config) {
  if (!config || config.internal !== true) return false;
  if (config.disableTools === true) return true;
  const sid = String(sessionId || '');
  return /^(?:memory-eval-|butler-eval-)/i.test(sid);
}

module.exports = {
  shouldRunAutoUserInputMemoryEval,
  shouldDisableToolsForOneShot,
};
