import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, openTestApp, completeOnboarding } from './electron-test-helper.mjs';

// Real-window check for the proactive pipeline: an alert is gated by budget,
// duplicates and snooze; a blocked alert records its reason instead of vanishing;
// delivering an alert to a real session reports the real session state.
const dataDir = path.join(root, '.test-data', 'resident-proactive-' + Date.now());
const report = { date: new Date().toISOString(), checks: {}, errors: [] };
let app, page;

const agent = 'proactive-agent-1';

try {
  ({ app, page } = await openTestApp(dataDir));
  page.on('pageerror', error => report.errors.push(error.message));
  await completeOnboarding(page);

  await page.evaluate(id => window.residentApi.set({ displayName: '巡检专家', agentInstanceId: id, autonomy: 'balanced' }), agent);
  // A tight budget makes the second alert hit the limit deterministically.
  await page.evaluate(id => window.residentApi.updateSettings(id, { proactiveBudgetPerDay: 1, enabledTypes: ['session_stuck', 'session_error'] }), agent);

  const first = await page.evaluate(id => window.residentApi.proactive({ agentInstanceId: id, type: 'session_stuck', text: '构建卡住了，需要你看一下', fingerprint: 'stuck:s1' }), agent);
  report.checks.firstAlertDelivered = first?.ok === true && !!first.data?.event && !first.data?.suppressed;

  const duplicate = await page.evaluate(id => window.residentApi.proactive({ agentInstanceId: id, type: 'session_stuck', text: '构建卡住了，需要你看一下', fingerprint: 'stuck:s1' }), agent);
  report.checks.duplicateSuppressed = duplicate?.data?.suppressed === 'duplicate';

  const overBudget = await page.evaluate(id => window.residentApi.proactive({ agentInstanceId: id, type: 'session_error', text: '另一个会话出错了', fingerprint: 'error:s2' }), agent);
  report.checks.budgetEnforced = overBudget?.data?.suppressed === 'budget_limit';

  const disabledType = await page.evaluate(id => window.residentApi.proactive({ agentInstanceId: id, type: 'daily_followup', text: '跟进', fingerprint: 'follow:s3' }), agent);
  report.checks.disabledTypeRejected = disabledType?.data?.error === 'type_disabled';

  // Suppressed alerts keep their reason and do not spend the budget.
  const timeline = await page.evaluate(id => window.residentApi.timeline(id, { limit: 20 }), agent);
  const events = timeline?.data?.events || [];
  report.checks.suppressedReasonStored = events.some(event => event.payload?.suppressed === 'duplicate');
  const settingsAfter = await page.evaluate(id => window.residentApi.getSettings(id), agent);
  report.checks.suppressedDoNotSpendBudget = settingsAfter?.data?.alertsToday === 1;

  // Snooze blocks the next alert as snoozed rather than as budget.
  await page.evaluate(id => window.residentApi.updateSettings(id, { proactiveBudgetPerDay: 5 }), agent);
  await page.evaluate(id => window.residentApi.snooze(id), agent);
  const snoozed = await page.evaluate(id => window.residentApi.proactive({ agentInstanceId: id, type: 'session_error', text: 'x', fingerprint: 'error:s9' }), agent);
  report.checks.snoozeSuppresses = snoozed?.data?.suppressed === 'snoozed';
  await page.evaluate(id => window.residentApi.updateSettings(id, { snoozedUntil: null }), agent);

  // Cautious autonomy never interrupts.
  await page.evaluate(id => window.residentApi.update(id, { autonomy: 'cautious' }), agent);
  const cautious = await page.evaluate(id => window.residentApi.proactive({ agentInstanceId: id, type: 'session_error', text: 'y', fingerprint: 'error:s10' }), agent);
  report.checks.cautiousDoesNotInterrupt = cautious?.data?.suppressed === 'type_demoted';

  // Delivering an alert with no target session reports the real reason.
  const firstEventId = first?.data?.event?.id;
  const delivered = await page.evaluate(id => window.residentApi.deliver(id), firstEventId);
  report.checks.deliverReportsNoTarget = ['no_target_session', 'session_not_found'].includes(delivered?.data?.error);

  // Non-proactive events cannot be delivered.
  const userEvent = await page.evaluate(id => window.residentApi.record({ agentInstanceId: id, kind: 'consulted', role: 'user', text: 'hello' }), agent);
  const badDeliver = await page.evaluate(id => window.residentApi.deliver(id), userEvent?.data?.event?.id);
  report.checks.deliverRejectsNonAlert = badDeliver?.data?.error === 'not_proactive_event';

  assert.equal(report.errors.length, 0, 'renderer produced no page errors');
} catch (error) {
  report.errors.push(error.message);
  process.exitCode = 1;
} finally {
  if (app) await app.close();
  fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/resident-proactive-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
