import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseVerdict, resolveJudgeConfig, buildPrompt, judge, askModel } = require('../src/main/extensions/resident-judge.cjs');
const direct = require('../src/main/extensions/direct-image.cjs');

// ---- judge verdict parsing -------------------------------------------------

test('a clear YES is an interruption with its reason', () => {
  const verdict = parseVerdict('YES 构建卡住了，用户在等结果');
  assert.equal(verdict.usable, true);
  assert.equal(verdict.interrupt, true);
  assert.match(verdict.reason, /构建卡住/);
});

test('a clear NO is respected', () => {
  const verdict = parseVerdict('NO 正常的长构建，用户已知');
  assert.equal(verdict.interrupt, false);
});

test('answer parsing tolerates punctuation but not ambiguity', () => {
  assert.equal(parseVerdict('YES, worth it').interrupt, true);
  assert.equal(parseVerdict('no：可以忽略').interrupt, false);
  assert.equal(parseVerdict('maybe').usable, false);
  assert.equal(parseVerdict('').usable, false);
  assert.equal(parseVerdict(null).usable, false);
});

test('only the first line is read, so trailing prose cannot flip the verdict', () => {
  const verdict = parseVerdict('NO 不值得\nYES 其实也不是');
  assert.equal(verdict.interrupt, false);
});

test('the judge is skipped unless it is explicitly enabled', () => {
  assert.equal(resolveJudgeConfig({}, []), null);
  assert.equal(resolveJudgeConfig({ proactiveJudge: { enabled: false, providerId: 'p1' } }, [{ id: 'p1' }]), null);
  assert.equal(resolveJudgeConfig({ proactiveJudge: { enabled: true } }, [{ id: 'p1' }]), null);
  assert.equal(resolveJudgeConfig({ proactiveJudge: { enabled: true, providerId: 'missing' } }, [{ id: 'p1' }]), null);
});

test('a configured judge resolves its model from the provider when unset', () => {
  const config = resolveJudgeConfig(
    { proactiveJudge: { enabled: true, providerId: 'p1' } },
    [{ id: 'p1', apiBaseUrl: 'https://x/v1', apiKey: 'k', defaultModel: 'm1' }]
  );
  assert.equal(config.model, 'm1');
  assert.equal(config.apiKey, 'k');
});

test('the prompt states the signal and truncates context', () => {
  const prompt = buildPrompt({ type: 'session_stuck', text: '会话 X 卡住了' }, 'x'.repeat(5000));
  assert.match(prompt, /session_stuck/);
  assert.ok(prompt.length < 2000);
});

test('an unconfigured judge falls back instead of interrupting', async () => {
  const result = await judge({ type: 'session_stuck', text: 'x' }, '', { settings: {}, providers: [] });
  assert.deepEqual(result, { skipped: 'not-configured' });
});

test('a failing judge call falls back rather than assuming yes', async () => {
  const result = await judge({ type: 'session_stuck', text: 'x' }, '', {
    settings: { proactiveJudge: { enabled: true, providerId: 'p1' } },
    providers: [{ id: 'p1', apiBaseUrl: 'https://x/v1', apiKey: 'k', defaultModel: 'm' }],
    fetchImpl: async () => { throw new Error('boom'); },
  });
  assert.equal(result.skipped, 'network');
  assert.equal(result.interrupt, undefined);
});

test('an http error from the judge falls back', async () => {
  const result = await judge({ type: 'session_stuck', text: 'x' }, '', {
    settings: { proactiveJudge: { enabled: true, providerId: 'p1' } },
    providers: [{ id: 'p1', apiBaseUrl: 'https://x/v1', apiKey: 'k', defaultModel: 'm' }],
    fetchImpl: async () => ({ ok: false, status: 401, text: async () => 'no' }),
  });
  assert.equal(result.skipped, 'http-401');
});

test('a usable model answer becomes a verdict', async () => {
  const result = await judge({ type: 'session_error', text: '会话失败' }, '', {
    settings: { proactiveJudge: { enabled: true, providerId: 'p1' } },
    providers: [{ id: 'p1', apiBaseUrl: 'https://x/v1', apiKey: 'k', defaultModel: 'm' }],
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: 'YES 退出码 2，需要处理' } }] }),
    }),
  });
  assert.equal(result.interrupt, true);
  assert.equal(result.model, 'm');
});

// ---- direct image channel --------------------------------------------------

test('the endpoint is appended, never double-prefixed', () => {
  assert.equal(direct.endpointFor('https://x.xyz/v1'), 'https://x.xyz/v1/images/generations');
  assert.equal(direct.endpointFor('https://x.xyz/v1/'), 'https://x.xyz/v1/images/generations');
  assert.equal(direct.endpointFor('https://x.xyz'), 'https://x.xyz/v1/images/generations');
  assert.equal(direct.endpointFor('https://x.xyz/v1/images/generations'), 'https://x.xyz/v1/images/generations');
  assert.equal(direct.endpointFor(''), '');
});

test('an unconfigured channel says so instead of failing vaguely', async () => {
  // 只看这份设置：本机装过并配过生图时，磁盘上会有 _state/live-credentials.json，
  // 允许回退会把「未配置」误判成已配置，这个用例要测的恰好是前者。
  const result = await direct.generate({ settings: {}, prompt: 'x', allowLiveFileFallback: false });
  assert.equal(result.success, false);
  assert.equal(result.code, 'not-configured');
});

test('a missing key is named explicitly', async () => {
  const result = await direct.generate({
    settings: { imageGeneration: { apiBaseUrl: 'https://x.xyz/v1' } },
    prompt: 'x',
    allowLiveFileFallback: false,
  });
  assert.equal(result.code, 'missing-key');
});

test('upstream auth errors are reported with their status and detail', () => {
  const message = direct.describeError(401, '{"error":{"message":"Invalid API key"}}');
  assert.match(message, /鉴权失败/);
  assert.match(message, /Invalid API key/);
});

test('a 404 hints at the wrong endpoint shape', () => {
  assert.match(direct.describeError(404, '404 page not found'), /接口不存在/);
});
