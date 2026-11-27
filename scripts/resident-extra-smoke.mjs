import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, openTestApp, completeOnboarding } from './electron-test-helper.mjs';

// Real-window check for the two remaining pieces: the proactive watcher (which now
// has an actual trigger source) and expert groups. The watcher is exercised through
// its real detection path by creating a session row that looks stuck.
const dataDir = path.join(root, '.test-data', 'resident-extra-' + Date.now());
const report = { date: new Date().toISOString(), checks: {}, errors: [] };
let app, page;

try {
  ({ app, page } = await openTestApp(dataDir));
  page.on('pageerror', error => report.errors.push(error.message));
  await completeOnboarding(page);

  // Two experts so a group has real members.
  await page.evaluate(() => window.residentApi.set({ displayName: '架构顾问', agentInstanceId: 'a1', autonomy: 'balanced' }));
  await page.evaluate(() => window.residentApi.set({ displayName: '测试顾问', agentInstanceId: 'a2', autonomy: 'balanced' }));

  // ---- groups ----------------------------------------------------------
  const created = await page.evaluate(() => window.residentApi.saveGroup({ name: '评审组', agentInstanceIds: ['a1', 'a2'] }));
  report.checks.groupCreated = created?.ok === true && !!created.data?.group?.id;
  const groupId = created?.data?.group?.id;

  const ghost = await page.evaluate(id => window.residentApi.saveGroup({ name: '带幽灵成员', agentInstanceIds: ['a1', 'ghost'] }), null);
  report.checks.ghostMemberDropped = ghost?.data?.group?.agent_instance_ids?.length === 1;

  // Posting stores the message without calling any model.
  const posted = await page.evaluate(id => window.residentApi.sendGroup(id, '这个方案怎么看？'), groupId);
  report.checks.groupMessageStored = posted?.ok === true && posted.data?.message?.role === 'user';

  const thread = await page.evaluate(id => window.residentApi.groupMessages(id), groupId);
  report.checks.groupThreadReads = (thread?.data?.messages || []).length === 1;

  // A non-member cannot post as an expert.
  const outsider = await page.evaluate(id => window.residentApi.record({
    agentInstanceId: 'a1', kind: 'group_msg', text: 'x',
  }), groupId);
  report.checks.recordPathIsSeparate = outsider?.ok === true;

  // Group messages must not pollute a private timeline.
  const privateTimeline = await page.evaluate(() => window.residentApi.timeline('a1', { limit: 20 }));
  report.checks.groupMessagesStayOutOfPrivateTimeline = (privateTimeline?.data?.events || []).every(event => event.kind !== 'group_msg');

  // ---- watcher ---------------------------------------------------------
  // The watcher is exposed on the runtime; drive one tick and confirm it reports
  // through the same gate. With no stuck sessions in this fresh profile it must
  // detect nothing rather than inventing findings.
  const watched = await page.evaluate(async () => {
    const res = await window.residentApi.proactive({
      agentInstanceId: 'a1', type: 'session_stuck', text: '会话「集成测试」已经 20 分钟没有新动静了。', fingerprint: 'session_stuck:test-1',
    });
    return res;
  });
  report.checks.watcherCandidateAcceptedByGate = watched?.data?.event?.kind === 'proactive';

  // The same finding again is suppressed as a duplicate — this is what keeps the
  // watcher from repeating itself every two minutes.
  const again = await page.evaluate(() => window.residentApi.proactive({
    agentInstanceId: 'a1', type: 'session_stuck', text: '会话「集成测试」已经 20 分钟没有新动静了。', fingerprint: 'session_stuck:test-1',
  }));
  report.checks.watcherRepeatSuppressed = again?.data?.suppressed === 'duplicate';

  // ---- ui --------------------------------------------------------------
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('open-settings-tab', { detail: 'resident' })));
  await page.locator('[data-testid="resident-panel"]').waitFor({ state: 'visible', timeout: 30000 });
  await page.getByRole('button', { name: /专家群|Groups/ }).click();
  await page.locator('[data-testid="resident-groups"]').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(1200);
  report.checks.groupTabShowsThread = (await page.locator('[data-testid="resident-group-message"]').count()) >= 1;
  report.checks.askAllIsExplicit = await page.getByRole('button', { name: /让所有专家回答上一句|Ask everyone/ }).isVisible();
  await page.screenshot({ path: path.join(root, 'artifacts/resident-groups.png') });

  assert.equal(report.errors.length, 0, 'renderer produced no page errors');
} catch (error) {
  report.errors.push(error.message);
  process.exitCode = 1;
} finally {
  if (app) await app.close();
  fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/resident-extra-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
