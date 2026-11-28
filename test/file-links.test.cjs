const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { revealLocalPath } = require('../src/main/extensions/reveal-local-path.cjs');
const helper = fs.readFile(path.join(__dirname, '../src/renderer/assets/dev-file-links.js'), 'utf8')
  .then(source => import('data:text/javascript;base64,' + Buffer.from(source).toString('base64')));

test('chat file links preserve resolved paths and source positions inside the app', async () => {
  const { openChatFile } = await helper;
  const calls = [];
  const options = {
    path: 'docs/example.cmd',
    resolve: async () => ({ path: 'D:/workspace/docs/example.cmd', kind: 'file' }),
    files: { openFileInTab: async p => calls.push([p]), openFileAtLine: async (...args) => calls.push(args) },
    revealDirectory: () => assert.fail('a file must not open in the operating system'),
    notify: () => assert.fail('should succeed')
  };
  assert.equal((await openChatFile({ ...options, line: 2, col: 3 })).success, true);
  assert.equal((await openChatFile(options)).success, true);
  assert.deepEqual(calls, [['D:\\workspace\\docs\\example.cmd', 2, 3], ['D:\\workspace\\docs\\example.cmd']]);
});

test('chat open failures are reported and never fall back to a native launcher', async () => {
  const { openChatFile } = await helper;
  const notifications = [];
  const result = await openChatFile({
    path: 'private.txt', resolve: async p => ({ path: p }),
    files: { openFileInTab: async () => { throw new Error('Permission denied'); } },
    revealDirectory: () => assert.fail('must not fall back'),
    notify: (...args) => notifications.push(args)
  });
  assert.equal(result.success, false);
  assert.deepEqual(notifications, [['Permission denied', 'error']]);
});

test('reveal mode locates the file without opening or executing it', async () => {
  // Ctrl/Cmd+click must only select the item in the system file manager.
  // Opening the file (or a preview tab) would be a different, riskier action.
  const { openChatFile } = await helper;
  const revealed = [];
  const opened = [];
  const result = await openChatFile({
    path: 'docs/example.cmd',
    reveal: true,
    resolve: async () => ({ path: 'D:/workspace/docs/example.cmd', kind: 'file' }),
    files: { openFileInTab: async p => opened.push(p), openFileAtLine: async p => opened.push(p) },
    revealDirectory: async p => { revealed.push(p); return { success: true }; },
    notify: () => assert.fail('should succeed')
  });
  assert.equal(result.success, true);
  assert.deepEqual(revealed, ['D:\\workspace\\docs\\example.cmd']);
  assert.deepEqual(opened, [], 'reveal must not open a file tab');
});

test('reveal mode reports a locate failure instead of silently opening the file', async () => {
  const { openChatFile } = await helper;
  const notifications = [];
  const result = await openChatFile({
    path: 'docs/example.md',
    reveal: true,
    resolve: async () => ({ path: 'D:/workspace/docs/example.md', kind: 'file' }),
    files: { openFileInTab: () => assert.fail('must not open the file when locate fails') },
    revealDirectory: async () => ({ success: false, error: '资源管理器不可用' }),
    notify: (...args) => notifications.push(args)
  });
  assert.equal(result.success, false);
  assert.deepEqual(notifications, [['资源管理器不可用', 'error']]);
});

test('file links select existing files without executing them; directories open directly', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shineai-reveal-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, '中文 skill & sample.cmd');
  await fs.writeFile(file, 'DO NOT EXECUTE');
  const calls = [];
  const shell = { showItemInFolder: p => calls.push(['select', p]), openPath: async p => { calls.push(['directory', p]); return ''; } };
  assert.equal((await revealLocalPath(file, shell)).success, true);
  assert.equal((await revealLocalPath(root, shell)).success, true);
  assert.deepEqual(calls, [['select', file], ['directory', root]]);
});

test('missing, relative and URL paths report errors without opening a fallback folder', async () => {
  const shell = { showItemInFolder: () => assert.fail('must not select'), openPath: () => assert.fail('must not open') };
  for (const input of ['SKILL.md', 'https://example.com/a', '', '\0', path.join(os.tmpdir(), 'shineai-missing-'+Date.now(), 'SKILL.md')]) {
    const result = await revealLocalPath(input, shell);
    assert.equal(result.success, false);
    assert.ok(result.error);
  }
});

test('Explorer failures propagate to the renderer rather than pretending success', async () => {
  assert.deepEqual(await revealLocalPath(os.tmpdir(), { openPath: async () => 'Explorer failed' }), { success: false, error: 'Explorer failed' });
});

test('ambiguous duplicate bare filenames prompt candidate picker and honor selection or cancellation', async () => {
  const { openChatFile } = await helper;
  const opened = [];
  const candidates = [
    { path: 'D:/workspace/src/index.ts', rel: 'src/index.ts', kind: 'file' },
    { path: 'D:/workspace/packages/ui/index.ts', rel: 'packages/ui/index.ts', kind: 'file' },
  ];

  const pickedResult = await openChatFile({
    path: 'index.ts',
    resolve: async () => ({ path: 'D:/workspace/index.ts', kind: 'file' }),
    prepare: async (p, extra) => extra?.pickedCandidate
      ? { success: true, path: p, kind: 'file' }
      : { success: true, ambiguous: true, path: candidates[0].path, kind: 'file', candidates },
    pickCandidate: async (list) => {
      assert.equal(list.length, 2);
      return list[1];
    },
    files: { openFileInTab: async p => opened.push(p) },
    revealDirectory: () => assert.fail('must not open folder'),
    notify: () => assert.fail('must not notify error'),
  });
  assert.equal(pickedResult.success, true);
  assert.deepEqual(opened, ['D:\\workspace\\packages\\ui\\index.ts']);

  const canceledResult = await openChatFile({
    path: 'index.ts',
    resolve: async () => ({ path: 'D:/workspace/index.ts', kind: 'file' }),
    prepare: async () => ({ success: true, ambiguous: true, path: candidates[0].path, kind: 'file', candidates }),
    pickCandidate: async () => null,
    files: { openFileInTab: () => assert.fail('must not open when canceled') },
    revealDirectory: () => assert.fail('must not open folder'),
    notify: () => assert.fail('cancel is not an error'),
  });
  assert.deepEqual(canceledResult, { success: false, canceled: true });
});

