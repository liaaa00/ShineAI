// 侧边聊天上下文继承的机制验证。
//
// UI 端到端（点按钮 → 副栏出现第二个会话）在隔离 profile 里跑不通：
// 复制出来的库在 dev 实例里读不到会话列表（getAll 返回空），所以这里改测
// 真正有风险的那一环 —— 继承来的 systemPromptAppend 会不会落库、会不会
// 真的进入会话系统提示。至于「按钮是否接到 handleNewSideChat」由
// test/derived-session-nav.test.mjs 静态断言保证。
//
// 绝不写 E:\AI\claudeops.db：用 VACUUM INTO 导一份快照到临时目录。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { openTestApp } from './electron-test-helper.mjs';

const dataDir = path.join(os.tmpdir(), `shineai-side-chat-${Date.now()}`);
fs.mkdirSync(dataDir, { recursive: true });
const dbPath = path.join(dataDir, 'claudeops.db');
execFileSync('python', ['-c', `
import sqlite3
src = sqlite3.connect('file:E:/AI/claudeops.db?mode=ro', uri=True)
src.execute("VACUUM INTO '${dbPath.replace(/\\/g, '/')}'")
src.close()
`], { stdio: 'inherit' });

// 用真实会话的配置发一份，避免 provider 为空导致 create 直接被拒。
const seed = JSON.parse(execFileSync('python', ['-c', `
import sqlite3, json
con = sqlite3.connect('file:E:/AI/claudeops.db?mode=ro', uri=True)
row = con.execute("select config from sessions where name like '%批量开票%' limit 1").fetchone()
cfg = json.loads(row[0]) if row else {}
print(json.dumps({k: cfg.get(k) for k in ('workingDirectory','workspaceId','providerId','model','builtinModelId','permissionMode','directoryAccessMode')}, ensure_ascii=False))
`]).toString().trim());

const MARK = `SHINE-SIDE-CHAT-CONTEXT-${Date.now()}`;
const NAME = `SMOKE-CTX-${Date.now()}`;
const result = { dataDir, mark: MARK, seed, ok: false };
let app;
try {
  const opened = await openTestApp(dataDir, { auth: 19512, meeting: 18292 }, undefined, { SHINEAI_TEST_LANGUAGE: 'zh-CN' });
  app = opened.app;
  const page = opened.page;

  const created = await page.evaluate(async ({ name, mark, seed }) => {
    try {
      const res = await window.shineAI.session.create({
        name,
        workingDirectory: seed.workingDirectory || '',
        workspaceId: seed.workspaceId,
        providerId: seed.providerId,
        model: seed.model,
        builtinModelId: seed.builtinModelId,
        permissionMode: seed.permissionMode,
        directoryAccessMode: seed.directoryAccessMode,
        worktreeEnabled: false,
        systemPromptAppend: mark,
      });
      return res;
    } catch (error) {
      return { threw: String(error && error.message || error) };
    }
  }, { name: NAME, mark: MARK, seed });
  result.created = created;

  if (created && created.success && created.sessionId) {
    result.sessionId = created.sessionId;
    await page.waitForTimeout(2500);
    result.systemPrompt = await page.evaluate(async (id) => {
      try {
        const prompt = await window.shineAI.session.getSystemPrompt(id);
        const text = typeof prompt === 'string' ? prompt : JSON.stringify(prompt);
        return { carriesMark: text.includes('SHINE-SIDE-CHAT-CONTEXT'), head: text.slice(0, 400) };
      } catch (error) {
        return { error: String(error && error.message || error) };
      }
    }, created.sessionId);
  }

  result.ok = !!(result.systemPrompt && result.systemPrompt.carriesMark);
  console.log('[result]', JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
} catch (error) {
  console.error('[fail]', error?.message || error);
  console.log('[result]', JSON.stringify(result, null, 2));
  process.exitCode = 1;
} finally {
  if (app) await app.close().catch(() => {});
}
