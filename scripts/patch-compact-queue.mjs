import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 消息发不出去、要等很久才发出：压缩期间的消息被排进 scheduledMessages，必须等整个压缩
// 流程结束才投递（实测 08:46:15 开始 → 08:48:18 自摘要完成，共 2 分 03 秒）。
// 两个真实缺陷，都有运行数据佐证：
// 1) 自动压缩判断阈值用的"上下文占用"取到了累计计费量，而不是上下文长度。证据：
//    activity_events 记 "Auto compact started (28,290,161/1,000,000 tokens)"，
//    而同一份 context_json 里真实单轮 tokenUsage.inputTokens 只有 123,308、
//    currentTokens 只有 251,172。阈值固定为 0.85×maxTokens=850,000，28M 远远越线，
//    于是每轮都重新压缩，每次压缩都让用户消息干等两分钟（日志里共 12 次压缩）。
// 2) 压缩进行中入队返回的 reason 是 session_running，界面读不出"正在压缩"，
//    只显示笼统的"当前任务执行中 · 本轮结束后自动发送"，看起来像消息丢了。
//
// 修复原则：上下文占用是"物理量"，不可能超过模型窗口。任何超过窗口的值都已被累计量污染，
// 必须跳过取下一个候选，而不是直接采信。
//
// 界限取 3 倍，依据真实数据（claudeops.db 全量会话实测）：
//   合法单轮上下文最大 187,098/128,000 = 1.46 倍（另一会话 1,420,631/1,000,000 = 1.42 倍）
//   累计计费污染最小 6,241,488/1,000,000 = 6.24 倍（另有 28.3 倍、56.8 倍）
// 3 倍到合法上限留 2.05 倍余量、到污染下限留 2.08 倍余量，两侧对称。
// 4 倍过宽：本会话 4 小时累计涨 6.2M，按此速率约每 30 分钟就会重新越过 850K 再压一次。
const once = (s, from, to, label) => {
  if (s.includes(to)) return s;
  if (s.split(from).length !== 2) throw new Error('Compact queue anchor changed: ' + label);
  return s.replace(from, to);
};
export function patchCompactQueueMain(s) {
  s = once(
    s,
    `["resolveAutoCompactObservedInputTokens"](a02,a03,a04){const bpK=a7z,a05=Mz(a02['context']?.["inputTokens"]);if(a05>0x0)return a05;const a06=a02["totalUsage"],a07=Mz(a06?.["inputTokens"])+Mz(a06?.["cacheCreationTokens"])+Mz(a06?.["cacheReadTokens"]);if(a07>0x0)return a07;const a08=a04?Mz(a04["inputTokens"]):0x0;return a08>0x0?a08:a03["inputTokens"];}`,
    `["resolveAutoCompactObservedInputTokens"](a02,a03,a04){const bpK=a7z,ctx=a02['context']||{},limit=Mz(ctx["maxTokens"]),tk=ctx["metadata"]?.["tokenUsage"]||{},fit=v=>v>0x0&&!(limit>0x0&&v>=limit*0x3);for(const v of [Mz(ctx["currentTokens"]),Mz(ctx["inputTokens"]),Mz(tk["inputTokens"]),a04?Mz(a04["inputTokens"]):0x0,Mz(a03?.["inputTokens"])])if(fit(v))return v;return 0x0;}`,
    'observed tokens reject physically impossible context sizes',
  );
  // resolveAutoCompactObservedInputTokens 只是若干调用方之一；真正的判定入口是这个。
  // 直接采信调用方传入的 observedInputTokens 会让污染值绕过上面的校验，必须同口径过滤。
  s = once(
    s,
    `const a06=Mz(a03["observedInputTokens"]),a07=Mz(a04["context"]?.["inputTokens"]),a08=a06>0x0?a06:a07;if(a08<=0x0)return!0x1;const a09=this["resolveAutoCompactMaxTokens"](a04,a03["observedMaxTokens"]);if(a09<=0x0)return!0x1;`,
    `const a09=this["resolveAutoCompactMaxTokens"](a04,a03["observedMaxTokens"]);if(a09<=0x0)return!0x1;const saneCompact=v=>v>0x0&&v<a09*0x3,a06=Mz(a03["observedInputTokens"]),a07=Mz(a04["context"]?.["inputTokens"]),a08=saneCompact(a06)?a06:saneCompact(a07)?a07:0x0;if(a08<=0x0)return!0x1;`,
    'compact entry rejects physically impossible context sizes',
  );
  // 压缩挡住投递时要说清原因，否则界面只能显示笼统的"执行中"。
  s = once(
    s,
    `const a0b=a07&&(a03["autoCompact"]["inFlight"]||a03["autoCompact"]['pending']);return`,
    `const a0b=a03["autoCompact"]["inFlight"]||a03["autoCompact"]['pending'];return`,
    'compact-blocked enqueue reports compact reason',
  );
  return s;
}
export function patchCompactQueueRenderer(s) {
  s = s.replace(/\r\n/g, '\n');
  // 压缩期间的排队写明"整理完自动发"。插在 interrupt_now 之后：那个分支更具体，优先。
  s = once(
    s,
    `    return { state: "interrupt_now", text: "已打断并排队，下一轮优先处理" };
  }`,
    `    return { state: "interrupt_now", text: "已打断并排队，下一轮优先处理" };
  }
  if (dispatch2.reason === "deferred_for_compact") {
    return { state: "deferred_for_compact", text: instance.language.startsWith("zh") ? "正在整理上下文 · 整理完自动发送" : "Tidying context · sends automatically when it finishes" };
  }`,
    'compacting queue hint',
  );
  return s;
}
export function patchCompactQueueFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  for (const [name, patch] of [
    ['src/main/index.js', patchCompactQueueMain],
    ['src/renderer/assets/index-0LVJEr5c.js', patchCompactQueueRenderer],
  ]) {
    const file = path.join(root, name);
    fs.writeFileSync(file, patch(fs.readFileSync(file, 'utf8')));
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchCompactQueueFiles();
