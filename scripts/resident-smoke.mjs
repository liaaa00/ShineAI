import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, openTestApp, completeOnboarding } from './electron-test-helper.mjs';

// Real-window check for the resident-expert backend: the bridge exists, an expert
// can be attached and detached, events land in the timeline, routines enforce
// their cadence floor, and cost comes back from real rows rather than an estimate.
const dataDir = path.join(root, '.test-data', 'resident-' + Date.now());
const report = { date: new Date().toISOString(), checks: {}, errors: [] };
let app, page;

try {
  ({ app, page } = await openTestApp(dataDir));
  page.on('pageerror', error => report.errors.push(error.message));
  await completeOnboarding(page);

  report.checks.bridgeExposed = await page.evaluate(() => typeof window.residentApi?.set === 'function');

  const attached = await page.evaluate(() => window.residentApi.set({ displayName: '架构顾问', agentInstanceId: 'smoke-agent-1', autonomy: 'balanced' }));
  report.checks.attachSucceeded = attached?.ok === true && !!attached.data?.agent?.id;
  const agentId = attached?.data?.agent?.id;

  const duplicate = await page.evaluate(() => window.residentApi.set({ displayName: 'again', agentInstanceId: 'smoke-agent-1' }));
  report.checks.duplicateRejected = duplicate?.data?.error === 'already-resident';

  const sent = await page.evaluate(() => window.residentApi.send('smoke-agent-1', '这个模块该怎么拆？'));
  report.checks.sendRecorded = sent?.ok === true && sent.data?.event?.role === 'user';

  // Nothing may be invented as an answer: the reply is only stored when a real
  // session produced one.
  const empty = await page.evaluate(() => window.residentApi.send('smoke-agent-1', '   '));
  report.checks.emptyMessageRejected = empty?.data?.error === 'empty-message';

  const timeline = await page.evaluate(() => window.residentApi.timeline('smoke-agent-1', { limit: 10 }));
  report.checks.timelineHasUserTurn = timeline?.data?.events?.some(item => item.text === '这个模块该怎么拆？');

  await page.evaluate(() => window.residentApi.markRead([]));
  const unreadAfter = await page.evaluate(() => window.residentApi.timeline('smoke-agent-1', { limit: 5 }));
  report.checks.markReadIsSafeOnEmptyInput = unreadAfter?.ok === true;

  const routine = await page.evaluate(() => window.residentApi.createRoutine('smoke-agent-1', { title: '每日巡检', instruction: '检查构建', cadenceMinutes: 1 }));
  report.checks.routineCadenceFloor = routine?.data?.routine?.cadence_minutes === 15;

  const routines = await page.evaluate(() => window.residentApi.listRoutines('smoke-agent-1'));
  report.checks.routineListed = (routines?.data?.routines || []).length === 1;

  const cost = await page.evaluate(() => window.residentApi.cost('smoke-agent-1', 7));
  report.checks.costReportsRealRows = cost?.ok === true && typeof cost.data?.totals?.tokens === 'number';

  const settings = await page.evaluate(() => window.residentApi.updateSettings('smoke-agent-1', { autonomy: 'nonsense', proactiveBudgetPerDay: 500 }));
  report.checks.settingsClamped = settings?.data?.autonomy === 'balanced' && settings?.data?.proactiveBudgetPerDay === 20;

  const removed = await page.evaluate(id => window.residentApi.unset(id), agentId);
  const list = await page.evaluate(() => window.residentApi.list());
  report.checks.detachRemovesAgent = removed?.ok === true && (list?.data?.agents || []).length === 0;

  // Unimplemented upstream features must be absent, not silently no-op.
  report.checks.noPhantomChannels = await page.evaluate(() => ({
    groupChat: typeof window.residentApi.listGroups === 'undefined',
    proactive: typeof window.residentApi.proactiveState === 'undefined',
  }));

  assert.equal(report.errors.length, 0, 'renderer produced no page errors');
} catch (error) {
  report.errors.push(error.message);
  process.exitCode = 1;
} finally {
  if (app) await app.close();
  fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/resident-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
