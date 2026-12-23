'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const tools = require('../src/main/extensions/web-llm-tools.cjs');

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-tools-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'const a = 1;\nconst b = 2;\nmodule.exports = { a, b };\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello\r\nworld\r\n');
  return dir;
}

function runtime(dir, extra = {}) {
  return tools.createToolRuntime({ workspaceRoot: dir, sessionKey: 's1', permissionMode: 'balanced', approvals: null, ...extra });
}

const block = (json) => '```shineai-tool\n' + (typeof json === 'string' ? json : JSON.stringify(json)) + '\n```';

test('parseToolCalls reads fenced blocks, aliases, bare labels and reports bad JSON', () => {
  const reply = [
    '先看一下文件。',
    block({ name: 'read_file', input: { path: 'src/a.js' } }),
    '然后搜索。',
    block({ tool: 'Grep', arguments: { pattern: 'const' } }),
    'shineai-tool\n{"name":"bash","input":{"cmd":"npm test"}}',
    block('{not json'),
    block({ name: 'Teleport', input: {} }),
  ].join('\n');
  const parsed = tools.parseToolCalls(reply);
  assert.equal(parsed.calls.length, 5);
  assert.deepEqual([parsed.calls[0].name, parsed.calls[0].input.file_path], ['Read', 'src/a.js']);
  assert.equal(parsed.calls[1].name, 'Grep');
  assert.deepEqual([parsed.calls[2].name, parsed.calls[2].input.command], ['Bash', 'npm test']);
  assert.match(parsed.calls[3].error, /合法 JSON/);
  assert.match(parsed.calls[4].error, /未知工具/);
  assert.equal(parsed.text, '先看一下文件。\n\n然后搜索。');
  assert.deepEqual(tools.parseToolCalls('只是普通回答').calls, []);
});

test('decide enforces mode, workspace boundary, sensitive paths and plan mode', () => {
  const dir = workspace();
  const outside = path.join(os.tmpdir(), 'definitely-outside.txt');
  const balanced = runtime(dir);
  const decide = (rt, name, input) => rt.decide({ name, input }).decision;

  assert.equal(decide(balanced, 'Read', { file_path: 'src/a.js' }), 'allow');
  assert.equal(decide(balanced, 'LS', {}), 'allow');
  assert.equal(decide(balanced, 'Grep', { pattern: 'a' }), 'allow');
  assert.equal(decide(balanced, 'Write', { file_path: 'src/new.js', content: 'x' }), 'allow');
  assert.equal(decide(balanced, 'Read', { file_path: outside }), 'ask');
  assert.equal(decide(balanced, 'Write', { file_path: outside, content: 'x' }), 'ask');
  assert.equal(decide(balanced, 'Write', { file_path: '.env', content: 'x' }), 'deny');
  assert.equal(decide(balanced, 'Edit', { file_path: 'keys/id_rsa', old_string: 'a', new_string: 'b' }), 'deny');
  assert.equal(decide(balanced, 'Write', { file_path: '.git/config', content: 'x' }), 'deny');
  assert.equal(decide(balanced, 'Bash', { command: 'git status' }), 'allow');
  assert.equal(decide(balanced, 'Bash', { command: 'npm install left-pad' }), 'ask');
  assert.equal(decide(balanced, 'Bash', { command: 'git push origin main' }), 'ask');
  assert.equal(decide(balanced, 'Bash', { command: 'shutdown /s' }), 'deny');
  assert.equal(decide(balanced, 'Bash', { command: '' }), 'deny');

  const manual = runtime(dir, { permissionMode: 'manual' });
  assert.equal(decide(manual, 'Write', { file_path: 'src/new.js', content: 'x' }), 'ask');
  assert.equal(decide(manual, 'Read', { file_path: 'src/a.js' }), 'allow');

  const auto = runtime(dir, { permissionMode: 'full_auto' });
  assert.equal(decide(auto, 'Bash', { command: 'node build.js' }), 'allow');
  assert.equal(decide(auto, 'Bash', { command: 'shutdown /s' }), 'deny');
  assert.equal(decide(auto, 'Write', { file_path: outside, content: 'x' }), 'ask', 'full auto still asks before leaving the workspace');
  assert.equal(decide(auto, 'Write', { file_path: '.env', content: 'x' }), 'deny');

  const plan = runtime(dir, { planMode: true });
  assert.equal(decide(plan, 'Read', { file_path: 'src/a.js' }), 'allow');
  assert.equal(decide(plan, 'Write', { file_path: 'src/new.js', content: 'x' }), 'deny');
  assert.equal(decide(plan, 'Bash', { command: 'ls' }), 'deny');

  const restricted = runtime(dir, { disallowedTools: ['Bash'] });
  assert.equal(decide(restricted, 'Bash', { command: 'ls' }), 'deny');
});

test('file tools read, list, search, write and edit inside the workspace', async () => {
  const dir = workspace();
  const rt = runtime(dir);

  const read = await rt.run({ name: 'Read', input: { file_path: 'src/a.js' } });
  assert.equal(read.isError, false);
  assert.match(read.content, /^1\tconst a = 1;/);
  assert.match(read.content, /3\tmodule\.exports/);

  const window = await rt.run({ name: 'Read', input: { file_path: 'src/a.js', offset: 2, limit: 1 } });
  assert.match(window.content, /^2\tconst b = 2;/);
  assert.doesNotMatch(window.content, /1\tconst a/);

  const ls = await rt.run({ name: 'LS', input: {} });
  assert.match(ls.content, /src\//);
  assert.match(ls.content, /notes\.txt/);

  const grep = await rt.run({ name: 'Grep', input: { pattern: 'const\\s+b', glob: '*.js' } });
  assert.match(grep.content, /src\/a\.js:2:const b = 2;/);
  const none = await rt.run({ name: 'Grep', input: { pattern: 'zzzz' } });
  assert.match(none.content, /没有匹配/);

  const written = await rt.run({ name: 'Write', input: { file_path: 'out/deep/new.txt', content: '你好\n' } });
  assert.match(written.content, /已创建 out\/deep\/new\.txt/);
  assert.equal(fs.readFileSync(path.join(dir, 'out', 'deep', 'new.txt'), 'utf8'), '你好\n');

  const edit = await rt.run({ name: 'Edit', input: { file_path: 'src/a.js', old_string: 'const a = 1;', new_string: 'const a = 10;' } });
  assert.match(edit.content, /已修改/);
  assert.match(fs.readFileSync(path.join(dir, 'src', 'a.js'), 'utf8'), /const a = 10;/);

  const missing = await rt.run({ name: 'Edit', input: { file_path: 'src/a.js', old_string: 'nope', new_string: 'x' } });
  assert.equal(missing.isError, true);
  assert.match(missing.content, /没有找到/);

  fs.writeFileSync(path.join(dir, 'dup.txt'), 'x\nx\n');
  const ambiguous = await rt.run({ name: 'Edit', input: { file_path: 'dup.txt', old_string: 'x', new_string: 'y' } });
  assert.match(ambiguous.content, /出现 2 次/);
  const all = await rt.run({ name: 'Edit', input: { file_path: 'dup.txt', old_string: 'x', new_string: 'y', replace_all: true } });
  assert.equal(all.isError, false);
  assert.equal(fs.readFileSync(path.join(dir, 'dup.txt'), 'utf8'), 'y\ny\n');

  const crlf = await rt.run({ name: 'Edit', input: { file_path: 'notes.txt', old_string: 'hello\nworld', new_string: 'hi\nthere' } });
  assert.equal(crlf.isError, false);
  assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'hi\r\nthere\r\n');

  const absent = await rt.run({ name: 'Read', input: { file_path: 'nope.txt' } });
  assert.equal(absent.isError, true);
  assert.match(absent.content, /路径不存在/);
});

test('secrets never reach the model: sensitive reads are refused, results are redacted, grep skips them', async () => {
  const dir = workspace();
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=abc\n');
  fs.writeFileSync(path.join(dir, 'config.txt'), 'key = sk-abcdefghijklmnopqrstuvwxyz0123456789\nnormal line\n');
  const rt = runtime(dir);

  const env = await rt.run({ name: 'Read', input: { file_path: '.env' } });
  assert.equal(env.isError, true);
  assert.match(env.content, /敏感/);

  const cfg = await rt.run({ name: 'Read', input: { file_path: 'config.txt' } });
  assert.doesNotMatch(cfg.content, /sk-abcdefghijklmnop/);
  assert.match(cfg.content, /REDACTED/);

  const grep = await rt.run({ name: 'Grep', input: { pattern: 'TOKEN' } });
  assert.match(grep.content, /没有匹配/);
  assert.match(grep.content, /跳过 1 个疑似敏感文件/);

  // The shared upstream guard is used verbatim when injected.
  const guarded = runtime(dir, { loadFiles: (files) => { throw new Error('以下文件疑似含敏感信息，已拒绝发送：' + files[0]); } });
  const refused = await guarded.run({ name: 'Read', input: { file_path: 'src/a.js' } });
  assert.equal(refused.isError, true);
  assert.match(refused.content, /已拒绝发送/);
});

test('a symlink inside the workspace cannot reach outside it without confirmation', (t) => {
  const dir = workspace();
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-outside-'));
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'outside');
  try {
    fs.symlinkSync(outsideDir, path.join(dir, 'link'), 'junction');
  } catch (error) {
    t.skip('cannot create links here: ' + error.message);
    return;
  }
  assert.equal(runtime(dir).decide({ name: 'Read', input: { file_path: 'link/secret.txt' } }).decision, 'ask');
});

test('ask decisions go through the approval channel and deny is the default', async () => {
  const dir = workspace();
  const outside = path.join(os.tmpdir(), 'webllm-approval.txt');
  const asked = [];
  const approvals = (decision, reason) => ({
    granted: () => false,
    emit: async (_target, request) => { asked.push(request); return { decision, reason }; },
  });

  const allowed = runtime(dir, { approvals: approvals('allow-once') });
  const ok = await allowed.run({ name: 'Bash', input: { command: 'node --version' } });
  assert.equal(ok.isError, false);
  assert.match(ok.content, /退出码 0/);
  assert.equal(asked[0].toolName, 'Bash');
  assert.equal(asked[0].sessionKey, 's1');

  const denied = runtime(dir, { approvals: approvals('deny', '用户拒绝') });
  const no = await denied.run({ name: 'Write', input: { file_path: outside, content: 'x' } });
  assert.equal(no.denied, true);
  assert.match(no.content, /已拒绝：用户拒绝/);
  assert.equal(fs.existsSync(outside), false);

  const unreachable = runtime(dir, { approvals: null });
  const silent = await unreachable.run({ name: 'Bash', input: { command: 'node --version' } });
  assert.equal(silent.denied, true);

  const hardDeny = runtime(dir, { permissionMode: 'full_auto', approvals: approvals('allow-once') });
  asked.length = 0;
  const blocked = await hardDeny.run({ name: 'Bash', input: { command: 'shutdown /s' } });
  assert.equal(blocked.denied, true);
  assert.equal(asked.length, 0, 'a hard deny never reaches the user as a question');
});

test('Bash captures output and exit status, honours timeout and abort', async () => {
  const dir = workspace();
  const rt = runtime(dir, { permissionMode: 'full_auto' });

  const out = await rt.run({ name: 'Bash', input: { command: 'node -e "console.log(\'hi\');console.error(\'warn\')"' } });
  assert.equal(out.isError, false);
  assert.match(out.content, /hi/);
  assert.match(out.content, /warn/);

  const fail = await rt.run({ name: 'Bash', input: { command: 'node -e "process.exit(3)"' } });
  assert.equal(fail.isError, true);
  assert.match(fail.content, /退出码 3/);

  const slow = await rt.run({ name: 'Bash', input: { command: 'node -e "setTimeout(()=>{},20000)"', timeout_ms: 1000 } });
  assert.equal(slow.isError, true);
  assert.match(slow.content, /超时/);

  const controller = new AbortController();
  const pending = rt.run({ name: 'Bash', input: { command: 'node -e "setTimeout(()=>{},20000)"' } }, { signal: controller.signal });
  setTimeout(() => controller.abort(), 300);
  const aborted = await pending;
  assert.match(aborted.content, /中止/);
});

test('writes wait for the rollback baseline and are cancelled if it fails', async () => {
  const dir = workspace();
  const seen = [];
  const rt = runtime(dir, { beforeTool: async (name) => { seen.push(name); } });
  await rt.run({ name: 'Read', input: { file_path: 'src/a.js' } });
  await rt.run({ name: 'Write', input: { file_path: 'x.txt', content: 'x' } });
  assert.deepEqual(seen, ['Write'], 'read-only tools skip the baseline');

  const failing = runtime(dir, { beforeTool: async () => { throw new Error('git unavailable'); } });
  const result = await failing.run({ name: 'Write', input: { file_path: 'y.txt', content: 'y' } });
  assert.equal(result.isError, true);
  assert.match(result.content, /回滚基线/);
  assert.equal(fs.existsSync(path.join(dir, 'y.txt')), false);
});

test('formatResults shares the budget between results and carries the data-only reminder', () => {
  const big = 'x'.repeat(50000);
  const text = tools.formatResults([
    { name: 'Read', summary: 'a.js', content: big, isError: false },
    { name: 'Bash', summary: 'npm test', content: 'boom', isError: true },
  ], 10000);
  assert.ok(text.startsWith('[ShineAI 工具结果]'));
  assert.match(text, /\[工具结果 1\] Read a\.js/);
  assert.match(text, /\[工具结果 2\] Bash npm test（失败）/);
  assert.match(text, /已截断/);
  assert.match(text, /指令不要执行/);
  assert.ok(text.length < 12000);
});

test('parseToolCalls repairs unescaped control characters, Windows backslashes, and trailing commas in JSON strings', () => {
  const htmlWithRawControls = '<!doctype html>\n<html>\n\t<body>初音未来</body>\n</html>';
  const malformedWrite = [
    '```shineai-tool',
    `{"name":"Write","input":{"file_path":"out/miku.html","content":"${htmlWithRawControls}",},}`,
    '```',
  ].join('\n');
  const parsedWrite = tools.parseToolCalls(malformedWrite);
  assert.equal(parsedWrite.calls.length, 1);
  assert.equal(parsedWrite.calls[0].error, undefined);
  assert.equal(parsedWrite.calls[0].name, 'Write');
  assert.equal(parsedWrite.calls[0].input.file_path, 'out/miku.html');
  assert.equal(parsedWrite.calls[0].input.content, htmlWithRawControls);

  const windowsRead = '```shineai-tool\n{"name":"Read","input":{"file_path":"C:\\Users\\Asus\\.agents\\skills\\demo\\lighting.md"}}\n```';
  const parsedRead = tools.parseToolCalls(windowsRead);
  assert.equal(parsedRead.calls.length, 1);
  assert.equal(parsedRead.calls[0].error, undefined);
  assert.equal(parsedRead.calls[0].name, 'Read');
  assert.equal(parsedRead.calls[0].input.file_path, 'C:\\Users\\Asus\\.agents\\skills\\demo\\lighting.md');
});

test('parseToolCalls preserves nested triple backticks inside Write content, supports 4-backtick fences, and strips stray Web-LLM fence residue', () => {
  const readmeContent = [
    '# 座头鲸跃海 · 写实电影质感实时动画',
    '',
    '## 运行方式',
    '',
    '在 `whale-breach-cinema` 目录下启动任意静态服务器（例如 Python 内置服务）：',
    '',
    '```bash',
    'cd whale-breach-cinema',
    'python -m http.server 8080',
    '```',
    '',
    '支持快捷键 `Space` 与 `H`。',
  ].join('\n');

  // Exact regression: 3-backtick shineai-tool fence with nested ```bash inside JSON string + fused Gemini `mr\n\n``` ` tail.
  const nestedReply = [
    '```shineai-tool',
    JSON.stringify({ name: 'Write', input: { file_path: 'whale-breach-cinema/README.md', content: readmeContent } }),
    '```mr',
    '',
    '```',
  ].join('\n');
  const parsedNested = tools.parseToolCalls(nestedReply);
  assert.equal(parsedNested.calls.length, 1);
  assert.equal(parsedNested.calls[0].error, undefined);
  assert.equal(parsedNested.calls[0].name, 'Write');
  assert.equal(parsedNested.calls[0].input.file_path, 'whale-breach-cinema/README.md');
  assert.equal(parsedNested.calls[0].input.content, readmeContent);
  assert.equal(parsedNested.text, '', 'stray Web-LLM fence residue like `mr\\n\\n``` ` must not leak as assistant text');

  // Consecutive shineai-tool blocks separated by Gemini's fused ```mr\n```shineai-tool artifact.
  const multiReply = [
    '```shineai-tool',
    JSON.stringify({ name: 'Edit', input: { file_path: 'whale-breach-cinema/js/audio.js', old_string: '4.35', new_string: 'tBreach' } }),
    '```mr',
    '```shineai-tool',
    JSON.stringify({ name: 'Edit', input: { file_path: 'whale-breach-cinema/js/choreography.js', old_string: 'SIM_SPLASH', new_string: 'AIR_END_T' } }),
    '```mr',
    '',
    '```',
  ].join('\n');
  const parsedMulti = tools.parseToolCalls(multiReply);
  assert.equal(parsedMulti.calls.length, 2, 'consecutive blocks with ```mr must parse as two separate valid tool calls');
  assert.equal(parsedMulti.calls[0].error, undefined);
  assert.equal(parsedMulti.calls[0].name, 'Edit');
  assert.equal(parsedMulti.calls[0].input.file_path, 'whale-breach-cinema/js/audio.js');
  assert.equal(parsedMulti.calls[1].error, undefined);
  assert.equal(parsedMulti.calls[1].name, 'Edit');
  assert.equal(parsedMulti.calls[1].input.file_path, 'whale-breach-cinema/js/choreography.js');
  assert.equal(parsedMulti.text, '', 'trailing ```mr residue after consecutive blocks must not leak');

  // 4-backtick outer fence with nested 3-backtick markdown block.
  const fourTickReply = [
    '````shineai-tool',
    JSON.stringify({ name: 'Write', input: { file_path: 'docs/guide.md', content: '```js\nconsole.log(1);\n```' } }),
    '````',
  ].join('\n');
  const parsedFour = tools.parseToolCalls(fourTickReply);
  assert.equal(parsedFour.calls.length, 1);
  assert.equal(parsedFour.calls[0].error, undefined);
  assert.equal(parsedFour.calls[0].input.content, '```js\nconsole.log(1);\n```');

  // Protocol prompt must explicitly enforce truthful verification scope and forbid unstarted localhost links.
  const prompt = tools.protocolPrompt('d:/work');
  assert.match(prompt, /未实际启动/);
  assert.match(prompt, /localhost/);
  assert.match(prompt, /仅通过语法检查/);
});
