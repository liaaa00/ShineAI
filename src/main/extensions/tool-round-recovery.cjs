'use strict';

function errorSummary(value) {
  return String(value ?? '').split(/\r?\n/)[0]
    .replace(/(bearer\s+|(?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s&,;]+/gi, '$1[已隐藏]')
    .replace(/\bsk-[A-Za-z0-9_-]+/g, '[已隐藏]').slice(0, 160) || '工具未返回错误详情';
}

// One instance per runLoop, one observation per completed batch of tool calls.
class ToolRoundRecovery {
  counts = new Map();
  paused = new Set();
  hardRounds = 0;
  lastError = '';

  observe(loop, results) {
    const failed = new Set(), succeeded = new Set();
    let rejectedPaused = false;
    for (const item of results) {
      if (!item) continue;
      const {trackKey, displayName} = loop.resolveToolFailureIdentity(item.toolName, item.toolCall.function.arguments);
      if (this.paused.has(trackKey)) { rejectedPaused = true; continue; }
      if (!item.isError) { succeeded.add(trackKey); continue; }
      if (loop.isSoftToolFailure(item.toolResult)) continue;
      failed.add(trackKey);
      this.lastError = `${errorSummary(displayName)}：${errorSummary(item.toolResult)}`;
    }
    for (const key of succeeded) this.counts.delete(key);
    for (const key of failed) {
      if (succeeded.has(key)) continue;
      const count = (this.counts.get(key) ?? 0) + 1;
      this.counts.set(key, count);
      if (count >= 3) this.paused.add(key);
    }
    this.hardRounds = succeeded.size || !failed.size ? 0 : this.hardRounds + 1;
    return !succeeded.size && (rejectedPaused || this.hardRounds >= 10);
  }

  blocked(loop, name, args) {
    return this.paused.size > 0 && this.paused.has(loop.resolveToolFailureIdentity(name, args).trackKey);
  }

  async finish(loop) {
    const stopped = () => loop.aborted || loop.userInitiatedAbort;
    if (stopped()) return;
    const notice = `工具执行受阻，已停止自动重试。最近的错误：${this.lastError || '未提供详情'}。`;
    let text = '';
    try {
      const system = loop.systemPromptBuilder.buildAsMessage();
      const instruction = [system.content, loop.turnSystemInstruction, '工具执行已暂停。仅根据已有上下文用文字回答用户，区分已完成和未完成的操作，不再调用工具。'].filter(Boolean).join('\n\n');
      loop.setState('calling_api');
      // No tool listeners and no result dispatch: even an unsolicited call cannot execute.
      const response = await loop.apiClient.chatCompletionStream([{...system, content: instruction}, ...loop.contextManager.getCompressedMessages({freezePrefix: loop.turnPrefixFrozen})], []);
      if (stopped()) return;
      loop.recordRoundUsage(response);
      if (!response.toolCalls?.length) text = String(response.content || '').trim();
    } catch { /* The local notice remains usable when the provider cannot reply. */ }
    if (stopped()) return;
    const content = text ? `${text}\n\n${notice}` : notice;
    loop.contextManager.addMessage({role:'assistant', content});
    loop.setState('turn_complete');
    loop.emit('turn_complete', loop.buildTurnCompletePayload({content}));
  }
}
module.exports = {ToolRoundRecovery};
