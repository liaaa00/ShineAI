'use strict';

const fs = require('node:fs');
const path = require('node:path');
let electron = null;
try {
  electron = require('electron');
} catch {}
const upstream = require('../upstream108/features.cjs');
const presets = require('../upstream108/presets.cjs');
const {
  importCookies
} = require('./browser-cookies.cjs');
const {
  installWebLlmState
} = require('./web-llm-state.cjs');
const {
  syncWebLlmProvider: syncWebLlmProviderCore
} = require('./web-llm-provider.cjs');
const webControls = require('./web-llm-controls.cjs');
const { getActiveWebLlmAdapter } = require('./web-llm-adapter.cjs');
const MCP_ID = 'shineai-web-llm';
let activeWebLlmRuntime = null;
function getWebLlmRuntime() {
  return activeWebLlmRuntime;
}
function syncWebLlmProvider(database, storePath, driver = presets) {
  return syncWebLlmProviderCore(database, storePath, driver, payload => broadcast('web-llm:provider-synced', payload));
}
function broadcast(channel, data) {
  for (const w of electron?.BrowserWindow?.getAllWindows?.() || []) if (!w.isDestroyed() && w.webContents.getURL().includes('/renderer/')) w.webContents.send(channel, data);
}
function configureSchema(db, directory) {
  if (!db?.prepare) throw Error('本地数据库尚未就绪。');
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='daily_board_runs'").get();
  if (!exists) {
    const backups = path.join(directory, 'backups');
    fs.mkdirSync(backups, {
      recursive: true
    });
    db.prepare('VACUUM INTO ?').run(path.join(backups, 'before-local108-' + Date.now() + '.sqlite'));
  }
  db.transaction(() => {
    db.exec(fs.readFileSync(path.join(__dirname, '../upstream108/schema.sql'), 'utf8'));
    for (const [table, column, type] of [['daily_board_items', 'ai_state', 'TEXT'], ['daily_board_runs', 'coverage_json', 'TEXT']]) {
      if (!db.prepare('PRAGMA table_info(' + table + ')').all().some(c => c.name === column)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + type);
    }
    db.exec('CREATE TABLE IF NOT EXISTS shineai_workspace_order(workspace_id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL)');
  })();
}
function installWorkspaceOrder(database) {
  const original = database.getAllWorkspaces.bind(database),
    db = database.getDb();
  database.getAllWorkspaces = () => {
    const rows = original(),
      order = new Map(db.prepare('SELECT workspace_id,sort_order FROM shineai_workspace_order').all().map(r => [r.workspace_id, r.sort_order]));
    return rows.sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  };
  return ids => {
    if (!Array.isArray(ids) || ids.length > 1000 || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) throw Error('工作区顺序无效。');
    const all = database.getAllWorkspaces(),
      known = new Set(all.map(w => w.id));
    if (ids.some(id => !known.has(id))) throw Error('工作区不存在，请刷新。');
    const next = [...ids, ...all.map(w => w.id).filter(id => !ids.includes(id))];
    db.transaction(() => {
      db.prepare('DELETE FROM shineai_workspace_order').run();
      const write = db.prepare('INSERT INTO shineai_workspace_order VALUES(?,?)');
      next.forEach((id, i) => write.run(id, i));
    })();
    return {
      success: true
    };
  };
}
const htmlEscape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
})[c]);
function renderReport(day, hidePaths) {
  const scrub = value => htmlEscape(hidePaths ? upstream.redact(String(value ?? '')).replace(/(?:[A-Z]:[\\/]|\/(?:home|Users|mnt|var|tmp)\/)[^\s<>"']+/gi, '[本地路径]') : value);
  return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>ShineAI 工作日报</title><style>body{font:15px/1.7 system-ui,sans-serif;color:#243247;background:#fff;margin:48px;max-width:1100px}h1{font-size:30px}article{padding:18px 0;border-top:1px solid #dce2e9;break-inside:avoid}p{white-space:pre-wrap;overflow-wrap:anywhere}small{color:#627187}.status{font-weight:600}</style><h1>ShineAI 工作日报 · ' + htmlEscape(day.date) + '</h1><p>' + scrub(day.digest?.summary || '') + '</p>' + day.items.map(item => '<article><small>' + scrub(item.laneName || '其他') + '</small><h2>' + scrub(item.title) + '</h2><span class="status">' + ({
    done: '已完成',
    doing: '进行中',
    wait: '待决策'
  }[item.status] || '待核对') + '</span><p>' + scrub(item.summary) + '</p></article>').join('');
}
async function exportReport(service, request, automatic = false) {
  if (!request || !/^\d{4}-\d{2}-\d{2}$/.test(request.date) || !['html', 'png', 'pdf'].includes(request.format)) throw Error('导出格式或日期无效。');
  const owner = electron.BrowserWindow.getFocusedWindow(),
    options = {
      defaultPath: 'ShineAI-' + request.date + '.' + request.format,
      filters: [{
        name: request.format.toUpperCase(),
        extensions: [request.format]
      }]
    };
  let selected;
  if (automatic) {
    const folder = path.join(electron.app.getPath('documents'), 'ShineAI', 'Daily reports');
    await fs.promises.mkdir(folder, {
      recursive: true
    });
    selected = {
      filePath: path.join(folder, options.defaultPath)
    };
  } else selected = await (owner ? electron.dialog.showSaveDialog(owner, options) : electron.dialog.showSaveDialog(options));
  if (selected.canceled || !selected.filePath) throw Error('canceled');
  const day = await service.getDay(request.date),
    html = renderReport(day, request.hideLocalPaths);
  if (request.format === 'html') {
    await fs.promises.writeFile(selected.filePath, html, 'utf8');
    return {
      filePaths: [selected.filePath]
    };
  }
  const window = new electron.BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      offscreen: true
    }
  });
  try {
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    if (request.format === 'pdf') await fs.promises.writeFile(selected.filePath, await window.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4'
    }));else {
      const height = await window.webContents.executeJavaScript('Math.max(900,document.documentElement.scrollHeight)');
      if (height > 16000) throw Error('日报过长，无法完整导出为单张图片，请选择 PDF 或 HTML。');
      window.setContentSize(1280, height);
      await new Promise(resolve => setTimeout(resolve, 100));
      await fs.promises.writeFile(selected.filePath, (await window.webContents.capturePage()).toPNG());
    }
  } finally {
    window.destroy();
  }
  return {
    filePaths: [selected.filePath]
  };
}
function register(deps, bridge) {
  const database = deps.database,
    db = database.getDb(),
    directory = electron.app.getPath('userData');
  configureSchema(db, directory);
  const handle = (channel, action) => electron.ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await action(event, ...args);
    } catch (error) {
      return {
        ok: false,
        success: false,
        error: error.message
      };
    }
  });
  const reorder = installWorkspaceOrder(database);
  handle('workspace:reorder', (_e, ids) => reorder(ids));
  // Separate assignment for these helpers; preserve all existing memory/provider routing.
  const featureDb = new Proxy(database, {
    get(target, key) {
      if (key === 'getAppSettings') return () => {
        const s = target.getAppSettings();
        return {
          ...s,
          remoteControlProviderId: s.dailyBoardProviderId || s.summaryProviderId || s.remoteControlProviderId,
          remoteControlModelId: s.dailyBoardModelId || s.summaryModelId || s.remoteControlModelId
        };
      };
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
  let daily;
  const overlay = new upstream.DailyBoardOverlay({
    getDb: () => db,
    assignGroup: (ids, group) => database.workGroupRepository?.assign(ids, group),
    fallbackFingerprint: (...args) => daily?.liveFingerprint(...args)
  });
  daily = new upstream.DailyBoardService({
    database: featureDb,
    overlay,
    getSettings: () => upstream.readDailySettings(database.getAppSettings()),
    onUpdated: data => broadcast('dailyBoard:updated', data),
    onProgress: data => broadcast('dailyBoard:progress', data),
    ai: {
      hasModel: () => upstream.hasModel(featureDb),
      chat: bridge.createChat(featureDb, 'daily-board'),
      handoffDailyLimit: 0,
      generateHandoff: async () => ({
        error: 'automatic_handoff_disabled'
      }),
      redact: upstream.redact,
      lang: () => electron.app.getLocale().startsWith('zh') ? 'zh' : 'en'
    }
  });
  const scheduler = new upstream.DailyBoardScheduler({
    getSettings: () => upstream.readDailySettings(database.getAppSettings()),
    listRuns: dates => daily.listSchedulerRuns(dates),
    recordSlotRun: job => daily.recordSlotRun(job),
    isGenerating: date => daily.isGeneratingDay(date),
    hasActivity: (date, since) => daily.hasNewActivity(date, since),
    generate: async (date, options) => {
      const result = await daily.generate(date, options.trigger, options);
      const settings = upstream.readDailySettings(database.getAppSettings());
      if (settings.autoExport && result.run.status !== 'failed') await exportReport(daily, {
        date,
        format: settings.autoExport,
        hideLocalPaths: settings.hideLocalPaths
      }, true);
      return {
        runId: result.run.id,
        status: result.run.status
      };
    },
    notify: notice => broadcast('dailyBoard:scheduled-ready', notice),
    log: (...args) => console.warn(...args)
  });
  upstream.registerDailyBoard({
    database,
    dailyBoardService: daily,
    dailyBoardOverlay: overlay,
    dailyBoardSchedule: scheduler,
    dailyBoardExport: request => exportReport(daily, request),
    dailyBoardChannelProbe: () => ({
      feishuConfigured: false,
      telegramConfigured: false,
      dingtalkConfigured: false,
      mobileReady: false
    })
  });
  // Daily report auto-scheduling disabled per workspace preference.
  handle('dailyBoard:model', (_e, input) => {
    if (input) {
      const id = String(input.providerId || '');
      if (id && !database.getProvider(id)) throw Error('模型服务不存在。');
      database.updateAppSetting('dailyBoardProviderId', id);
      database.updateAppSetting('dailyBoardModelId', String(input.model || ''));
    }
    const s = database.getAppSettings();
    return {
      ok: true,
      providerId: s.dailyBoardProviderId || '',
      model: s.dailyBoardModelId || '',
      fallbackProviderId: s.summaryProviderId || s.remoteControlProviderId || ''
    };
  });
  const storePath = path.join(directory, 'web-llm.json'),
    portFile = path.join(directory, 'web-llm-connection.json');
  async function ensurePort() {
    const port = await bridge.facades()?.ensure('web-llm-settings');
    if (!port) throw Error('内置浏览器通道未开启，请在设置中开启并重启。');
    fs.writeFileSync(portFile, JSON.stringify({
      port
    }));
    return port;
  }
  const mcp = {
    id: MCP_ID,
    name: '网页大模型',
    category: 'builtin',
    source: 'builtin',
    transport: 'stdio',
    command: process.execPath,
    args: [path.join(__dirname, 'web-llm-mcp.cjs')],
    envVars: {
      ELECTRON_RUN_AS_NODE: '1',
      WEB_LLM_STORE_PATH: storePath,
      WEB_LLM_CONNECTION_PATH: portFile
    },
    compatibleProviders: 'all',
    fallbackMode: 'disabled',
    installMethod: 'builtin',
    isInstalled: true,
    isGlobalEnabled: false
  };
  const old = database.getMcp(MCP_ID);
  if (old) database.updateMcp(MCP_ID, {
    ...mcp,
    isGlobalEnabled: old.isGlobalEnabled
  });else database.createMcp(mcp);
  installWebLlmState(database, presets, storePath, MCP_ID);
  const closeIdleConversationTab = (targetUrl) => {
    const manager = deps.browserWindowManager;
    if (!manager?.tabs || typeof manager.closeTab !== 'function') return false;
    if (manager.tabs.size <= 1) return false;
    const norm = (u) => {
      try {
        const parsed = new URL(String(u || ''));
        return `${parsed.origin.toLowerCase()}${parsed.pathname.replace(/\/+$/, '') || '/'}${parsed.search}`;
      } catch {
        return '';
      }
    };
    const want = norm(targetUrl);
    if (!want) return false;
    const tabCal = require('./web-llm-calibration.cjs');
    for (const [tabId, entry] of manager.tabs.entries()) {
      if (tabId === manager.activeTabId) continue;
      if (tabCal.activeWebLlmTabIds.has(String(tabId))) continue;
      const wc = entry?.view?.webContents;
      if (!wc || wc.isDestroyed()) continue;
      const curUrl = wc.getURL?.() || entry?.info?.url || '';
      if (norm(curUrl) === want) {
        try {
          manager.closeTab(tabId);
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  };
  activeWebLlmRuntime = {
    storePath,
    portFile,
    ensurePort,
    presets,
    closeIdleConversationTab
  };
  syncWebLlmProvider(database, storePath);
  const web = new upstream.WebLlmService({
    storePath,
    driver: presets,
    ensureSettingsPort: ensurePort,
    isBrowserAvailable: () => !!bridge.facades(),
    revealBrowserPane: () => deps.browserWindowManager?.openWindow({}),
    emitProgress: data => broadcast('web-llm:progress', data),
    mcp: {
      isEnabled: () => !!database.getMcp(MCP_ID)?.isGlobalEnabled,
      setEnabled: enabled => {
        database.toggleMcp(MCP_ID, enabled);
        presets.updateStore(storePath, store => ({
          ...store,
          enabled
        }));
        syncWebLlmProvider(database, storePath);
        bridge.syncMcp(deps, enabled ? 'add' : 'remove', enabled ? database.getMcp(MCP_ID) : MCP_ID);
        if (enabled) ensurePort().catch(error => console.warn('[web-llm] ' + error.message));
      }
    },
    fetchPresetsJson: async () => ({
      version: 1,
      presets: presets.BUNDLED_WEB_LLM_PRESETS
    }),
    telemetry: {
      isEnabled: () => false,
      send: async () => false
    }
  });
  const syncAfterIpc = new Set(['save-site', 'delete-site', 'set-default', 'set-enabled']);
  for (const [channel, method, key] of [['list', 'list'], ['save-site', 'saveSite'], ['delete-site', 'deleteSite', 'siteId'], ['set-default', 'setDefault', 'siteId'], ['test', 'test', 'siteId'], ['open-login', 'openLogin', 'siteId'], ['stop-login-watch', 'stopLoginWatch', 'siteId'], ['set-enabled', 'setEnabled'], ['set-sensitive-allowlist', 'setSensitiveAllowlist', 'paths'], ['refresh-presets', 'refreshPresets']]) handle('web-llm:' + channel, async (_e, input) => {
    const result = await web[method](key ? input?.[key] : input);
    if (syncAfterIpc.has(channel)) syncWebLlmProvider(database, storePath);
    return result;
  });
  handle('web-llm:pick', (_e, input) => web.pick(input?.siteId, input?.field));
  const buildControlsPayload = (siteId, sessionId) => {
    const store = presets.readStore(storePath) || {};
    const sites = Array.isArray(store.sites) ? store.sites : [];
    const adapter = getActiveWebLlmAdapter();
    const sessionState = sessionId ? adapter?.getSessionWebControls?.(sessionId) : null;
    const views = sites.map((site) => {
      const override = sessionState && (!siteId || sessionState.siteId === site.id) && sessionState.siteId === site.id
        ? { subModel: sessionState.subModel, thinkingEffort: sessionState.thinkingEffort }
        : null;
      return webControls.buildSiteControlView(storePath, site, override);
    });
    const reqId = String(siteId || sessionState?.siteId || '').trim().toLowerCase();
    const current = reqId
      ? (views.find((v) => v.siteId === reqId) || webControls.buildSiteControlView(storePath, reqId, sessionState))
      : (views[0] || null);
    return {
      ok: true,
      thinkingOptions: current?.thinkingOptions || webControls.THINKING_EFFORT_OPTIONS,
      sites: views,
      current,
    };
  };
  const withExistingSiteTabs = async (port, site, preferredUrl, fn) => {
    if (typeof presets.listCdpPages !== 'function' || typeof presets.connectCdpPage !== 'function') {
      return { found: false, busy: false, result: null };
    }
    const tabCal = require('./web-llm-calibration.cjs');
    const allTabs = await presets.listCdpPages(port).catch(() => []);
    const sameHost = allTabs.filter((tab) => {
      if (!tab?.webSocketDebuggerUrl || !tab?.url) return false;
      try { return new URL(tab.url).host === site.host; } catch { return false; }
    });
    if (sameHost.length === 0) return { found: false, busy: false, result: null };
    const idleTabs = sameHost.filter((tab) => !tabCal.activeWebLlmTabIds.has(String(tab.id)));
    if (idleTabs.length === 0) return { found: true, busy: true, result: null };
    const normUrl = (u) => {
      try {
        const p = new URL(String(u || ''));
        return `${p.origin.toLowerCase()}${p.pathname.replace(/\/+$/, '') || '/'}${p.search}`;
      } catch {
        return '';
      }
    };
    const prefNorm = preferredUrl ? normUrl(preferredUrl) : '';
    const landingNorm = normUrl(site.url);
    const ranked = [...idleTabs].sort((a, b) => {
      const aNorm = normUrl(a.url);
      const bNorm = normUrl(b.url);
      const score = (n) => {
        if (prefNorm && n === prefNorm) return 3;
        if (n && n !== landingNorm) return 2;
        return 1;
      };
      return score(bNorm) - score(aNorm);
    });
    for (const tab of ranked) {
      tabCal.acquireWebLlmTab(tab.id);
      let page;
      try {
        page = await presets.connectCdpPage(tab.webSocketDebuggerUrl);
        const out = await fn({ page, tab });
        if (out && out.__tryNextTab) continue;
        return { found: true, busy: false, tabUrl: tab.url, result: out };
      } catch {
        // Try next candidate tab if this one closed or wasn't ready.
      } finally {
        try { page?.close?.(); } catch {}
        tabCal.releaseWebLlmTab(tab.id);
      }
    }
    return { found: true, busy: false, result: null };
  };
  handle('web-llm:get-controls', (_e, input) => buildControlsPayload(input?.siteId, input?.sessionId));
  handle('web-llm:set-controls', async (_e, input) => {
    const siteId = String(input?.siteId || '').trim();
    if (!siteId) throw Error('缺少网页大模型站点 ID。');
    const saved = webControls.saveSiteControl(storePath, siteId, {
      ...(input?.subModel !== undefined ? { subModel: input.subModel } : {}),
      ...(input?.thinkingEffort !== undefined ? { thinkingEffort: input.thinkingEffort } : {}),
    });
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
    const adapter = getActiveWebLlmAdapter();
    const sessionState = sessionId ? adapter?.getSessionWebControls?.(sessionId) : null;
    if (sessionId) {
      adapter?.setSessionWebControls?.(sessionId, {
        ...(input?.subModel !== undefined ? { subModel: saved.subModel } : {}),
        ...(input?.thinkingEffort !== undefined ? { thinkingEffort: saved.thinkingEffort } : {}),
      });
    }
    let liveSync = { attempted: false, synced: false, busy: false, notes: [] };
    if (input?.skipLiveSync !== true && (saved.subModel || saved.thinkingEffort)) {
      try {
        const store = presets.readStore(storePath) || {};
        const rawSite = (store.sites || []).find((s) => s && s.id === siteId.toLowerCase());
        if (rawSite && !sessionState?.busy) {
          const site = presets.withPresetDefaults(storePath, rawSite);
          const port = await ensurePort();
          const preferredUrl = sessionState?.siteId === site.id ? sessionState.conversationUrl : '';
          const run = await withExistingSiteTabs(port, site, preferredUrl, async ({ page }) => {
            const res = await webControls.applyPageControls(page, site, {
              subModel: saved.subModel,
              thinkingEffort: saved.thinkingEffort,
              modelDetails: saved.modelDetails,
            });
            if (!res.modelMatched && !res.thinkingMatched && !res.currentModel) {
              return { __tryNextTab: true };
            }
            return res;
          });
          if (run.busy) {
            liveSync = { attempted: false, synced: false, busy: true, notes: ['网页正在生成回复，已保存并将在下轮生效'] };
          } else if (run.found && run.result) {
            const r = run.result;
            if (r.currentModel || r.currentThinkingLevel) {
              webControls.saveSiteControl(storePath, site.id, {
                ...(r.currentModel ? { currentModel: r.currentModel } : {}),
                ...(r.currentThinkingLevel ? { currentThinkingLevel: r.currentThinkingLevel } : {}),
              });
            }
            liveSync = {
              attempted: true,
              synced: Boolean(r.modelMatched || r.thinkingMatched),
              busy: false,
              modelChanged: Boolean(r.modelChanged),
              thinkingChanged: Boolean(r.thinkingChanged),
              appliedModel: r.appliedModel || '',
              appliedThinkingLevel: r.appliedThinkingLevel || '',
              currentModel: r.currentModel || '',
              currentThinkingLevel: r.currentThinkingLevel || '',
              notes: Array.isArray(r.notes) ? r.notes : [],
            };
          }
        }
      } catch {
        // Non-blocking: settings are still persisted and will apply before next send.
      }
    }
    const payload = buildControlsPayload(siteId, sessionId);
    broadcast('web-llm:controls-changed', { siteId: siteId.toLowerCase(), sessionId: sessionId || null, control: payload.current });
    return {
      ...payload,
      liveSync,
    };
  });
  handle('web-llm:inspect-controls', async (_e, input) => {
    const siteId = String(input?.siteId || '').trim();
    if (!siteId) throw Error('缺少网页大模型站点 ID。');
    const store = presets.readStore(storePath) || {};
    const rawSite = (store.sites || []).find((s) => s && s.id === siteId);
    if (!rawSite) throw Error('找不到该网页大模型站点。');
    const site = presets.withPresetDefaults(storePath, rawSite);
    const port = await ensurePort();
    if (typeof presets.withSitePage !== 'function') throw Error('浏览器页面驱动尚未就绪。');
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
    const sessionState = sessionId ? getActiveWebLlmAdapter()?.getSessionWebControls?.(sessionId) : null;
    const preferredUrl = sessionState?.siteId === site.id ? sessionState.conversationUrl : '';

    let inspected = null;
    const existing = await withExistingSiteTabs(port, site, preferredUrl, async ({ page }) => {
      const res = await webControls.inspectPageControls(page, site);
      if (!res.hasModelPicker && !res.hasThinkingToggle && res.models.length === 0) {
        return { __tryNextTab: true };
      }
      return res;
    });
    if (existing.result) {
      inspected = existing.result;
    } else if (!existing.busy) {
      inspected = await presets.withSitePage(port, site, undefined, async ({ page }) => {
        const currentUrl = await page.url().catch(() => '');
        let hostMatches = false;
        try { hostMatches = new URL(currentUrl).host === site.host; } catch {}
        if (!hostMatches) {
          await page.send('Page.navigate', { url: site.url });
        }
        let latest = null;
        for (let attempt = 0; attempt < 8; attempt += 1) {
          latest = await webControls.inspectPageControls(page, site);
          if (latest.hasModelPicker || latest.hasThinkingToggle || latest.models.length > 0) break;
          await new Promise((r) => setTimeout(r, 600));
        }
        return latest;
      });
    } else {
      throw Error('该站点标签页正在生成回复，请稍后再读取。');
    }

    const mergedDetected = inspected.models.length > 0
      ? inspected.models
      : (inspected.currentModel ? [inspected.currentModel] : []);
    const prevSaved = webControls.getSiteControl(storePath, site.id);
    let normalizedSavedSubModel = prevSaved.subModel;
    if (normalizedSavedSubModel && Array.isArray(inspected.modelDetails)) {
      const lowPrev = normalizedSavedSubModel.toLowerCase();
      const matchedDetail = inspected.modelDetails.find((d) => d.subtitle && d.subtitle.toLowerCase() === lowPrev);
      if (matchedDetail?.label) {
        normalizedSavedSubModel = matchedDetail.label;
      } else if (lowPrev === 'thinking level' || /code\s*&\s*complex/i.test(lowPrev)) {
        normalizedSavedSubModel = '';
      }
    }
    webControls.saveSiteControl(storePath, site.id, {
      ...(normalizedSavedSubModel !== prevSaved.subModel ? { subModel: normalizedSavedSubModel } : {}),
      detectedModels: mergedDetected,
      modelDetails: inspected.modelDetails || [],
      detectedThinkingLevels: inspected.thinkingLevels || [],
      currentModel: inspected.currentModel || '',
      currentThinkingLevel: inspected.currentThinkingLevel || '',
      detectedAt: new Date().toISOString(),
      hasThinkingToggle: inspected.hasThinkingToggle,
      hasThinkingSubmenu: inspected.hasThinkingSubmenu,
    });
    const payload = buildControlsPayload(site.id, sessionId);
    broadcast('web-llm:controls-changed', { siteId: site.id.toLowerCase(), sessionId: null, control: payload.current });
    return {
      ...payload,
      inspected,
    };
  });
  handle('browser:cookies:import', (event, input) => importCookies(electron, event, input));
  handle('browser:page-context', async (_event, tabId) => {
    const manager = deps.browserWindowManager,
      tab = manager?.tabs?.get(tabId || manager.activeTabId),
      contents = tab?.view?.webContents;
    if (!contents || contents.isDestroyed()) throw Error('请先在内置浏览器打开网页。');
    const url = contents.getURL();
    if (!/^(?:https?|shineai-html):\/\//i.test(url)) throw Error('只能将普通网页或本地 HTML 预览交给 AI。');
    const content = await contents.executeJavaScript('(()=>{const root=document.querySelector("article,main,[role=main]")||document.body;return(root?.innerText||"").slice(0,24000)})()');
    return {
      ok: true,
      title: contents.getTitle(),
      url,
      text: String(content).slice(0, 24000)
    };
  });
  if (old?.isGlobalEnabled) ensurePort().catch(error => console.warn('[web-llm] ' + error.message));
  electron.app.once('before-quit', () => {
    web.stop();
    scheduler.stop();
  });
}
module.exports = {
  register,
  configureSchema,
  installWorkspaceOrder,
  renderReport,
  getWebLlmRuntime,
  syncWebLlmProvider
};
