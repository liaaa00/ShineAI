'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { validateConversationUrl } = require('./web-llm-target.cjs');
const webTools = require('./web-llm-tools.cjs');
const { createDialogApprovals } = require('./web-llm-approval.cjs');
const { sanitizeWebLlmSystemPrompt } = require('./system-prompt-hygiene.cjs');
const webControls = require('./web-llm-controls.cjs');
const longSession = require('./web-llm-long-session.cjs');

const MAX_TOOL_ROUNDS = 25;
let activeAdapterInstance = null;

function getActiveWebLlmAdapter() {
  return activeAdapterInstance;
}

/**
 * First-class provider adapter backed by locally configured Web LLM browser sites.
 * Routes standard chat, expert, and AI-team turns through presets.askSite while
 * keeping browser-side conversation URLs isolated per ShineAI session.
 *
 * When the session has a working directory the adapter also runs a local tool
 * loop (see web-llm-tools.cjs): the site's reply may contain `shineai-tool`
 * blocks, which are gated, executed locally and answered in the same browser
 * conversation until the model replies without a tool block.
 */
class WebLlmAdapter extends EventEmitter {
  constructor(options = {}) {
    super();
    this.providerId = 'web-llm';
    this.displayName = '网页大模型';
    this.sessions = new Map();
    this.database = options.database || null;
    this.getRuntime = options.getRuntime || (() => require('./upstream108.cjs').getWebLlmRuntime());
    this.createToolRuntime = options.createToolRuntime || webTools.createToolRuntime;
    this.approvals = options.approvals === undefined ? createDialogApprovals() : options.approvals;
    if (!options.ephemeral) activeAdapterInstance = this;
  }

  getSessionWebControls(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return {
      siteId: String(session.config?.model || '').trim(),
      subModel: session.webSubModel,
      thinkingEffort: session.webThinkingEffort,
      conversationUrl: session.conversationUrl || '',
      busy: session.status === 'running',
    };
  }

  setSessionWebControls(sessionId, { subModel, thinkingEffort } = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    if (subModel !== undefined) session.webSubModel = webControls.normalizeSubModel(subModel);
    if (thinkingEffort !== undefined) session.webThinkingEffort = webControls.normalizeThinkingEffort(thinkingEffort);
    session.appliedWebControlKey = '';
    return true;
  }

  // Declaring a permission handler marks this adapter as write-gated, so the
  // turn-snapshot barrier captures a file baseline before the first write.
  createPermissionHandler(sessionId, _autoAccept, _sessionMode, permissionMode, disallowedTools, planModeEnabled) {
    return async (toolName, toolInput) => {
      const session = this.sessions.get(sessionId);
      const root = String(session?.config?.workingDirectory || '').trim();
      if (!root) return { behavior: 'deny', message: '没有工作目录' };
      const tools = this.createToolRuntime({
        workspaceRoot: root,
        sessionKey: sessionId,
        permissionMode: this.resolvePermissionMode({ permissionMode }),
        directoryAccessMode: session?.config?.directoryAccessMode,
        additionalDirectories: session?.config?.additionalDirectories,
        planMode: planModeEnabled === true,
        disallowedTools,
        approvals: null,
      });
      const verdict = tools.decide({ name: webTools.canonicalName(toolName), input: toolInput || {} });
      return { behavior: verdict.decision, message: verdict.reason };
    };
  }

  // Remote page text must not silently gain full-auto authority, so a session
  // that never chose a permission mode runs balanced.
  resolvePermissionMode(config = {}) {
    return ['manual', 'balanced', 'full_auto'].includes(config.permissionMode) ? config.permissionMode : 'balanced';
  }

  /** Local tool bridge for this session, or null when it is unavailable or switched off. */
  buildTools(session, runtime, store) {
    if (process.env.SHINEAI_WEB_LLM_TOOLS === '0' || session.config.webLlmTools === false || session.config.internal === true) return null;
    const root = String(session.config.workingDirectory || '').trim();
    if (!root) return null;
    try {
      if (!fs.statSync(root).isDirectory()) return null;
    } catch {
      return null;
    }
    const presets = runtime.presets;
    return this.createToolRuntime({
      workspaceRoot: root,
      sessionKey: session.id,
      permissionMode: this.resolvePermissionMode(session.config),
      directoryAccessMode: session.config.directoryAccessMode,
      additionalDirectories: session.config.additionalDirectories,
      approvals: this.approvals,
      planMode: session.config.planModeEnabled === true || session.config.sessionMode === 'plan',
      disallowedTools: session.config.disallowedTools,
      loadFiles: typeof presets.loadFiles === 'function' ? (files, allowlist) => presets.loadFiles(files, allowlist) : undefined,
      allowlist: Array.isArray(store?.sensitiveAllowlist) ? store.sensitiveAllowlist : [],
      beforeTool: (name, signal) => require('./turn-snapshot.cjs').beforeTool(session.id, name, signal),
    });
  }

  updateDirectoryAccessMode(sessionId, mode) {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.config.directoryAccessMode = mode;
    session.pendingAccessModeNotice = mode;
    return true;
  }

  pushMessage(session, message) {
    session.lastActivityAt = Date.now();
    session.messages.push(message);
    longSession.trimMessageWindow(session.messages);
    this.emit('conversation-message', session.id, message);
    return message;
  }

  loadHistoryForSummary(session) {
    const mem = Array.isArray(session?.messages) ? session.messages : [];
    let dbRows = [];
    if (mem.length < 4 && this.database && typeof this.database.getConversationMessages === 'function') {
      try {
        const fetched = this.database.getConversationMessages(session.id, 120);
        if (Array.isArray(fetched)) dbRows = fetched;
      } catch {
        dbRows = [];
      }
    }
    if (dbRows.length === 0) return mem;
    if (mem.length === 0) return dbRows;
    const seenIds = new Set(dbRows.map((m) => m?.id).filter(Boolean));
    const merged = [...dbRows];
    for (const m of mem) {
      if (!m?.id || !seenIds.has(m.id)) merged.push(m);
    }
    return merged;
  }

  resetWebConversationTracking(session) {
    session.conversationUrl = undefined;
    session.systemPromptSent = false;
    session.resumedConversation = false;
    session.webTurnCount = 0;
    session.webCharsSent = 0;
    session.lastProtocolReinforcedTurn = 0;
    session.charsSinceLastReinforce = 0;
    session.needsProtocolReminder = false;
    session.appliedWebControlKey = '';
  }

  retireOldConversationTab(runtime, oldUrl) {
    if (!oldUrl || typeof runtime?.closeIdleConversationTab !== 'function') return false;
    try {
      return Boolean(runtime.closeIdleConversationTab(oldUrl));
    } catch {
      return false;
    }
  }

  async performSilentSelfSummary({ presets, site, port, storePath, conversationUrl, signal }) {
    if (!conversationUrl || !presets || typeof presets.askSite !== 'function') return null;
    try {
      const summaryResult = await presets.askSite(site, {
        port,
        storePath,
        prompt: longSession.buildSelfSummaryPrompt(),
        conversationUrl,
        newChat: false,
        timeoutMs: longSession.SELF_SUMMARY_TIMEOUT_MS,
        signal,
      });
      if (summaryResult?.timedOut) return null;
      return longSession.validateSelfSummary(summaryResult?.text);
    } catch {
      return null;
    }
  }

  emitToolUse(session, call, toolUseId) {
    const timestamp = new Date().toISOString();
    this.pushMessage(session, {
      id: crypto.randomUUID(),
      sessionId: session.id,
      role: 'tool_use',
      content: webTools.summarizeCall(call),
      toolName: call.name,
      toolUseId,
      toolInput: call.input,
      timestamp,
      isDelta: false,
    });
    this.emit('event', { sessionId: session.id, type: 'tool_use_start', timestamp, data: { toolName: call.name, toolUseId, toolInput: call.input } });
  }

  emitToolResult(session, call, toolUseId, result) {
    const timestamp = new Date().toISOString();
    this.pushMessage(session, {
      id: crypto.randomUUID(),
      sessionId: session.id,
      role: 'tool_result',
      content: result.content,
      toolResult: result.content,
      toolName: call.name,
      toolUseId,
      toolInput: call.input,
      isError: result.isError,
      timestamp,
      isDelta: false,
    });
    this.emit('event', { sessionId: session.id, type: 'tool_use_end', timestamp, data: { toolName: call.name, toolUseId, toolResult: result.content, isError: result.isError } });
  }

  setDatabase(database) {
    this.database = database || null;
  }

  async startSession(sessionId, config = {}) {
    const initialConversationUrl = /^https?:\/\//i.test(String(config.conversationUrl || ''))
      ? String(config.conversationUrl)
      : undefined;
    const resumed = Boolean(initialConversationUrl && config.__resumedFromPersistence === true);
    let baselineTurns = 0;
    let baselineChars = 0;
    if (resumed && this.database && typeof this.database.getConversationMessages === 'function') {
      try {
        const persisted = this.database.getConversationMessages(sessionId, 160);
        const activities = typeof this.database.getSessionActivities === 'function'
          ? this.database.getSessionActivities(sessionId, 80)
          : [];
        const sinceTimestamp = longSession.findLatestHandoffTimestamp(activities);
        const est = longSession.estimateSessionUsageFromHistory(persisted, { sinceTimestamp });
        baselineTurns = est.webTurnCount;
        baselineChars = est.webCharsSent;
      } catch {}
    }
    const session = {
      id: sessionId,
      config: { ...config },
      status: 'waiting_input',
      messages: [],
      conversationUrl: initialConversationUrl,
      systemPromptSent: resumed,
      resumedConversation: resumed,
      webTurnCount: baselineTurns,
      webCharsSent: baselineChars,
      lastProtocolReinforcedTurn: 0,
      charsSinceLastReinforce: 0,
      needsProtocolReminder: resumed,
      pendingHandoffSummary: null,
      pendingHandoffReason: null,
      pendingHandoffPreviousSite: '',
      webSubModel: config.webSubModel !== undefined ? webControls.normalizeSubModel(config.webSubModel) : undefined,
      webThinkingEffort: config.webThinkingEffort !== undefined ? webControls.normalizeThinkingEffort(config.webThinkingEffort) : undefined,
      appliedWebControlKey: '',
      turnGeneration: 0,
      abort: null,
      lastActivityAt: Date.now(),
      activeToolCalls: new Set(),
    };
    delete session.config.__resumedFromPersistence;
    this.sessions.set(sessionId, session);

    if (typeof config.initialPrompt === 'string' && config.initialPrompt.trim()) {
      const prompt = config.initialPrompt;
      delete session.config.initialPrompt;
      await this.sendMessage(sessionId, prompt);
    } else {
      session.lastActivityAt = Date.now();
      session.status = 'waiting_input';
      this.emit('status-change', sessionId, 'waiting_input');
      this.emit('event', {
        sessionId,
        type: 'turn_complete',
        timestamp: new Date().toISOString(),
        data: { exitCode: 0, final: true },
      });
    }
  }

  async sendMessage(sessionId, message) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);

    session.abort?.abort();
    const gen = ++session.turnGeneration;
    const controller = new AbortController();
    session.abort = controller;
    session.status = 'running';
    this.emit('status-change', sessionId, 'running');

    const text = typeof message === 'string'
      ? message
      : String(message?.text || message?.content || '');

    const userMessage = {
      id: crypto.randomUUID(),
      sessionId,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
      isDelta: false,
    };
    session.messages.push(userMessage);
    longSession.trimMessageWindow(session.messages);
    this.emit('conversation-message', sessionId, userMessage);

    try {
      const runtime = this.getRuntime?.();
      if (!runtime?.storePath || !runtime?.presets || typeof runtime?.ensurePort !== 'function') {
        throw new Error('网页大模型运行时尚未就绪，请稍后重试。');
      }
      const { storePath, ensurePort, presets } = runtime;
      const store = presets.readStore(storePath);
      if (!store?.enabled || !store?.riskAcknowledgedAt) {
        throw new Error('请先在「设置 → 工作工具 → 网页大模型」中开启总开关并确认提示。');
      }

      const enabledSites = (store.sites || []).filter((site) => site && site.enabled !== false);
      const requestedModel = String(session.config.model || '').trim();
      let site = enabledSites.find((entry) => entry.id === requestedModel)
        || presets.pickDefaultSite(store)
        || enabledSites[0];
      if (!site || site.enabled === false) {
        throw new Error('没有可用的网页大模型站点，请在「设置 → 工作工具 → 网页大模型」中添加、登录并启用站点。');
      }
      site = presets.withPresetDefaults(storePath, site);

      validateConversationUrl(site.url, session.conversationUrl);

      const tools = this.buildTools(session, runtime, store);
      const rawSysPrompt = typeof session.config.systemPrompt === 'string' ? session.config.systemPrompt.trim() : '';
      const sysPrompt = sanitizeWebLlmSystemPrompt(rawSysPrompt, session.config);
      const resultBudget = Math.max(4000, Math.min(60000, Math.floor((site.maxChars || presets.DEFAULT_MAX_CHARS) * 0.4)));
      const isCurrent = () => this.sessions.has(sessionId) && session.turnGeneration === gen;

      // Proactive auto-handoff before sending a new user turn when the current
      // browser conversation has reached the site's comfort threshold.
      let pendingRetiredUrl = null;
      let handoffSummary = session.pendingHandoffSummary || '';
      let handoffReason = session.pendingHandoffReason || 'auto_handoff';
      let handoffPrevSite = session.pendingHandoffPreviousSite || '';
      session.pendingHandoffSummary = null;
      session.pendingHandoffReason = null;
      session.pendingHandoffPreviousSite = '';

      let autoHandoffsThisTurn = 0;
      const proactiveCheck = !session.config.internal
        ? longSession.shouldProactiveHandoff({
          conversationUrl: session.conversationUrl,
          webTurnCount: session.webTurnCount || 0,
          webCharsSent: session.webCharsSent || 0,
          siteId: site.id,
        })
        : { needed: false };

      if (proactiveCheck.needed && session.conversationUrl) {
        autoHandoffsThisTurn += 1;
        this.emit('event', {
          sessionId,
          type: 'activity',
          timestamp: new Date().toISOString(),
          data: { detail: `原网页对话较长，正在自动整理进度并切换新页面（${site.name}）...` },
        });
        const oldUrl = session.conversationUrl;
        let summaryText = null;
        try {
          const portForSummary = await ensurePort();
          if (!isCurrent()) return;
          summaryText = await this.performSilentSelfSummary({
            presets,
            site,
            port: portForSummary,
            storePath,
            conversationUrl: oldUrl,
            signal: controller.signal,
          });
        } catch {
          summaryText = null;
        }
        if (!isCurrent()) return;
        if (!summaryText) {
          summaryText = longSession.buildLocalDeterministicSummary(this.loadHistoryForSummary(session), {
            workingDirectory: session.config.workingDirectory,
            excludeLatestUserText: text,
          });
        }
        pendingRetiredUrl = oldUrl;
        handoffSummary = summaryText || '';
        handoffReason = 'auto_handoff';
        handoffPrevSite = site.name || site.id;
        this.resetWebConversationTracking(session);
        this.emit('event', {
          sessionId,
          type: 'activity',
          timestamp: new Date().toISOString(),
          data: { detail: '已自动开启干净新网页并继承前序进度' },
        });
      }

      const buildFirstTurnPrompt = (summary, reason, prevSite) => {
        const sections = [];
        if (sysPrompt) sections.push(`[系统指令]\n${sysPrompt}`);
        if (tools) sections.push(tools.protocolPrompt());
        const handoffBlock = longSession.formatHandoffSection(summary, {
          reason,
          previousSiteName: prevSite,
        });
        if (handoffBlock) sections.push(handoffBlock);
        return sections.length ? `${sections.join('\n\n')}\n\n[用户消息]\n${text}` : text;
      };

      const firstSections = [];
      let reinforcedThisTurn = false;
      if (!session.systemPromptSent) {
        session.pendingAccessModeNotice = null;
      } else if (session.pendingAccessModeNotice) {
        const note = require('./directory-access.cjs').buildAdapterDirectoryAccessNote({
          directoryAccessMode: session.pendingAccessModeNotice,
        });
        session.pendingAccessModeNotice = null;
        if (note) firstSections.push(`[系统更新]\n${note}`);
      }

      let prompt;
      if (!session.systemPromptSent) {
        prompt = buildFirstTurnPrompt(handoffSummary, handoffReason, handoffPrevSite);
        reinforcedThisTurn = Boolean(tools);
      } else {
        prompt = firstSections.length ? `${firstSections.join('\n\n')}\n\n[用户消息]\n${text}` : text;
        if (longSession.shouldReinforceProtocol({
          toolsEnabled: Boolean(tools),
          webTurnCount: session.webTurnCount || 0,
          lastProtocolReinforcedTurn: session.lastProtocolReinforcedTurn || 0,
          charsSinceLastReinforce: session.charsSinceLastReinforce || 0,
          siteMaxChars: site.maxChars || presets.DEFAULT_MAX_CHARS,
          needsProtocolReminder: Boolean(session.needsProtocolReminder || session.resumedConversation),
        })) {
          prompt = `${prompt}\n\n${tools.protocolReminder()}`;
          reinforcedThisTurn = true;
        }
      }

      for (let round = 0; ; round += 1) {
        // Periodic protocol reinforcement inside long multi-round tool loops
        if (round > 0 && tools && longSession.shouldReinforceProtocol({
          toolsEnabled: true,
          webTurnCount: session.webTurnCount || 0,
          lastProtocolReinforcedTurn: session.lastProtocolReinforcedTurn || 0,
          charsSinceLastReinforce: session.charsSinceLastReinforce || 0,
          siteMaxChars: site.maxChars || presets.DEFAULT_MAX_CHARS,
          needsProtocolReminder: Boolean(session.needsProtocolReminder),
        })) {
          prompt = `${prompt}\n\n${tools.protocolReminder()}`;
          reinforcedThisTurn = true;
        } else if (round > 0) {
          reinforcedThisTurn = false;
        }

        presets.assertLength(prompt, site.maxChars || presets.DEFAULT_MAX_CHARS);

        this.emit('event', {
          sessionId,
          type: 'activity',
          timestamp: new Date().toISOString(),
          data: { detail: round === 0 ? `正在通过网页大模型询问 ${site.name}...` : `正在把工具结果交给 ${site.name}（第 ${round} 轮）...` },
        });

        const port = await ensurePort();
        if (round > 0 && !session.conversationUrl) {
          throw new Error('网页大模型没有返回会话链接，无法在同一对话里继续工具调用。');
        }
        session.lastActivityAt = Date.now();
        const savedCtrl = webControls.getSiteControl(storePath, site.id);
        const effSubModel = session.webSubModel !== undefined ? session.webSubModel : savedCtrl.subModel;
        const effThinking = session.webThinkingEffort !== undefined ? session.webThinkingEffort : savedCtrl.thinkingEffort;
        const ctrlKey = `${site.id}::${effSubModel}::${effThinking}`;
        const shouldApplyControls = !session.config.internal && (round === 0 || session.appliedWebControlKey !== ctrlKey) && Boolean(effSubModel || effThinking);

        let result;
        try {
          result = await presets.askSite(site, {
            port,
            storePath,
            prompt,
            conversationUrl: session.conversationUrl,
            newChat: !session.conversationUrl,
            timeoutMs: 540_000,
            signal: controller.signal,
            ...(shouldApplyControls ? { webSubModel: effSubModel, webThinkingEffort: effThinking } : {}),
          });
        } catch (askError) {
          // Passive auto-handoff: site reported conversation length limit mid-session.
          if (
            isCurrent() &&
            !session.config.internal &&
            session.conversationUrl &&
            autoHandoffsThisTurn < 1 &&
            longSession.isConversationTooLongError(askError)
          ) {
            autoHandoffsThisTurn += 1;
            const failedUrl = session.conversationUrl;
            const localSummary = longSession.buildLocalDeterministicSummary(this.loadHistoryForSummary(session), {
              workingDirectory: session.config.workingDirectory,
              excludeLatestUserText: round === 0 ? text : '',
            });
            pendingRetiredUrl = failedUrl;
            this.resetWebConversationTracking(session);
            prompt = round === 0
              ? buildFirstTurnPrompt(localSummary, 'auto_handoff', site.name || site.id)
              : longSession.buildMidLoopRecoveryPrompt({
                sysPrompt,
                protocolPromptText: tools ? tools.protocolPrompt() : '',
                handoffSummary: localSummary,
                pendingToolResultsPrompt: prompt,
              });
            reinforcedThisTurn = Boolean(tools);
            presets.assertLength(prompt, site.maxChars || presets.DEFAULT_MAX_CHARS);
            this.emit('event', {
              sessionId,
              type: 'activity',
              timestamp: new Date().toISOString(),
              data: { detail: '原网页对话已达长度上限，已自动换新网页并继承进度重试...' },
            });
            const retryApplyControls = Boolean(effSubModel || effThinking);
            result = await presets.askSite(site, {
              port,
              storePath,
              prompt,
              conversationUrl: undefined,
              newChat: true,
              timeoutMs: 540_000,
              signal: controller.signal,
              ...(retryApplyControls ? { webSubModel: effSubModel, webThinkingEffort: effThinking } : {}),
            });
          } else {
            throw askError;
          }
        }

        if (!isCurrent()) return;
        session.lastActivityAt = Date.now();
        if (shouldApplyControls || autoHandoffsThisTurn > 0) session.appliedWebControlKey = ctrlKey;
        if (Array.isArray(result?.controlNotes) && result.controlNotes.length > 0) {
          this.emit('event', {
            sessionId,
            type: 'activity',
            timestamp: new Date().toISOString(),
            data: { detail: result.controlNotes.join('；') },
          });
        }

        session.systemPromptSent = true;
        session.resumedConversation = false;
        session.webTurnCount = (session.webTurnCount || 0) + 1;
        session.webCharsSent = (session.webCharsSent || 0) + prompt.length;
        if (reinforcedThisTurn) {
          session.lastProtocolReinforcedTurn = session.webTurnCount;
          session.charsSinceLastReinforce = 0;
          session.needsProtocolReminder = false;
        } else {
          session.charsSinceLastReinforce = (session.charsSinceLastReinforce || 0) + prompt.length;
        }

        if (result?.conversationUrl) {
          const newUrl = result.conversationUrl;
          session.conversationUrl = newUrl;
          this.emit('provider-session-id', sessionId, newUrl);
          if (pendingRetiredUrl && pendingRetiredUrl !== newUrl) {
            this.retireOldConversationTab(runtime, pendingRetiredUrl);
            pendingRetiredUrl = null;
          }
        }

        const baseText = typeof result?.text === 'string' ? result.text : '';
        const parsed = tools ? tools.parse(baseText) : { calls: [], text: baseText };
        const shownText = tools ? parsed.text : baseText;
        if (longSession.detectProtocolDrift({
          toolsEnabled: Boolean(tools),
          webTurnCount: session.webTurnCount,
          replyText: shownText,
          parsedCallCount: parsed.calls.length,
        })) {
          session.needsProtocolReminder = true;
        }
        const rawNote = typeof result?.note === 'string' ? result.note.trim() : '';
        const noteParts = rawNote
          ? rawNote.split(/[；;]+/).map((part) => part.trim()).filter(Boolean)
          : [];
        const isTransportNote = (part) => /该站需要前台渲染|已临时切到浏览器面板前台|页面有变化，已自动改用新策略/.test(part);
        const isRawTimeoutNote = (part) => /等待超时|conversation_url/.test(part);
        const transportNotes = noteParts.filter(isTransportNote);
        const userNotes = noteParts.filter((part) => !isTransportNote(part) && !isRawTimeoutNote(part));
        if (transportNotes.length > 0) {
          this.emit('event', {
            sessionId,
            type: 'activity',
            timestamp: new Date().toISOString(),
            data: { detail: transportNotes.join('；') },
          });
        }
        if (result?.timedOut) {
          userNotes.push(
            shownText
              ? '等待超时，以上是目前已生成的部分；可直接发送「继续」让它接着完成。'
              : '网页大模型响应超时，暂未抽取到新回复；可检查内置浏览器面板状态后直接发送「继续」重试。'
          );
        }
        const visibleNote = parsed.calls.length > 0 && !result?.timedOut
          ? ''
          : userNotes.join('；');
        const replyText = visibleNote
          ? (shownText ? `${shownText}\n\n> ${visibleNote}` : `> ${visibleNote}`)
          : shownText;

        if (!parsed.calls.length || replyText) {
          this.pushMessage(session, {
            id: crypto.randomUUID(),
            sessionId,
            role: 'assistant',
            content: replyText,
            timestamp: new Date().toISOString(),
            isDelta: false,
          });
        }
        if (!parsed.calls.length) break;

        if (round >= MAX_TOOL_ROUNDS) {
          this.pushMessage(session, {
            id: crypto.randomUUID(),
            sessionId,
            role: 'system',
            content: `⚠️ 已达到单次任务的工具调用轮数上限（${MAX_TOOL_ROUNDS}），已停止。可发送「继续」让它接着做。`,
            timestamp: new Date().toISOString(),
            isDelta: false,
          });
          break;
        }

        const items = [];
        const accepted = parsed.calls.slice(0, webTools.MAX_CALLS_PER_TURN);
        for (const call of accepted) {
          const toolUseId = crypto.randomUUID();
          const shown = call.error ? { name: 'invalid', input: { raw: call.raw } } : call;
          this.emitToolUse(session, shown, toolUseId);
          session.activeToolCalls.add(toolUseId);
          let outcome;
          try {
            outcome = await tools.run(call, { signal: controller.signal });
          } finally {
            session.activeToolCalls.delete(toolUseId);
            session.lastActivityAt = Date.now();
          }
          if (!isCurrent()) return;
          this.emitToolResult(session, shown, toolUseId, outcome);
          items.push({
            name: call.name || 'invalid',
            summary: call.error ? '' : webTools.summarizeCall(call),
            content: outcome.content,
            isError: outcome.isError,
          });
        }
        if (parsed.calls.length > accepted.length) {
          items.push({
            name: 'notice',
            summary: '',
            content: `本轮只执行了前 ${accepted.length} 个工具块，其余 ${parsed.calls.length - accepted.length} 个被忽略，请按需重新发出。`,
            isError: false,
          });
        }
        prompt = webTools.formatResults(items, resultBudget);
      }

      session.lastActivityAt = Date.now();
      session.status = 'waiting_input';
      this.emit('status-change', sessionId, 'waiting_input');
      this.emit('event', {
        sessionId,
        type: 'turn_complete',
        timestamp: new Date().toISOString(),
        data: { exitCode: 0, final: true },
      });
    } catch (error) {
      if (!this.sessions.has(sessionId) || session.turnGeneration !== gen) {
        return;
      }
      const baseErrMsg = error instanceof Error ? error.message : String(error);
      const errMsg = longSession.isQuotaExceededError(error) && !/自动继承/.test(baseErrMsg)
        ? `${baseErrMsg}（可直接切换其他网页大模型站点，系统会自动继承当前进度）`
        : baseErrMsg;
      const timestamp = new Date().toISOString();
      const systemMessage = {
        id: crypto.randomUUID(),
        sessionId,
        role: 'system',
        content: `❌ ${errMsg}`,
        timestamp,
        isDelta: false,
      };
      session.messages.push(systemMessage);
      longSession.trimMessageWindow(session.messages);
      // SessionManager listens to adapter `error` events and persists/forwards a
      // system conversation message via emitConversationMessageGuarded. Emitting
      // `conversation-message` here as well causes every Web LLM error to appear twice.
      this.emit('event', {
        sessionId,
        type: 'error',
        timestamp,
        data: { text: systemMessage.content },
      });
      session.lastActivityAt = Date.now();
      session.status = 'waiting_input';
      this.emit('status-change', sessionId, 'waiting_input');
      this.emit('event', {
        sessionId,
        type: 'turn_complete',
        timestamp: new Date().toISOString(),
        data: { exitCode: 0, final: true },
      });
    }
  }

  async abortCurrentTurn(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.abort?.abort();
    session.turnGeneration += 1;
    session.status = 'waiting_input';
    this.emit('status-change', sessionId, 'waiting_input');
  }

  async terminateSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.abort?.abort();
      session.turnGeneration += 1;
      this.sessions.delete(sessionId);
    }
    this.emit('status-change', sessionId, 'completed');
  }

  async resumeSession(sessionId, providerSessionId, config = {}) {
    const conversationUrl = /^https?:\/\//i.test(String(providerSessionId || ''))
      ? String(providerSessionId)
      : undefined;
    await this.startSession(sessionId, {
      ...config,
      initialPrompt: undefined,
      conversationUrl,
      __resumedFromPersistence: Boolean(conversationUrl),
    });
  }

  getConversation(sessionId) {
    return this.sessions.get(sessionId)?.messages || [];
  }

  hasSession(sessionId) {
    return this.sessions.has(sessionId);
  }

  supportsInPlaceModelSwitch() {
    return true;
  }

  async switchModelInPlace(sessionId, model) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    const prevModel = String(session.config.model || '').trim();
    const nextModel = String(model || '').trim();
    if (nextModel !== prevModel) {
      const summary = longSession.buildLocalDeterministicSummary(this.loadHistoryForSummary(session), {
        workingDirectory: session.config.workingDirectory,
      });
      session.config.model = nextModel;
      this.resetWebConversationTracking(session);
      session.webSubModel = undefined;
      session.webThinkingEffort = undefined;
      session.pendingHandoffSummary = summary || null;
      session.pendingHandoffReason = summary ? 'site_switch' : null;
      session.pendingHandoffPreviousSite = prevModel;
    }
  }

  cleanup() {
    this.sessions.clear();
  }
}

module.exports = { WebLlmAdapter, getActiveWebLlmAdapter };
