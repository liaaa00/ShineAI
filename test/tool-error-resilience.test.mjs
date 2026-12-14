import test from 'node:test';
import assert from 'node:assert/strict';

const { formatToolResultSummary } = await import(
  new URL('../src/renderer/assets/dev-tool-summary.mjs', import.meta.url).href
);

test('formatToolResultSummary strips raw SDK tool_use_error XML and summarizes InputValidationError', () => {
  const sdkError = '<tool_use_error>InputValidationError: Read was called with input that could not be parsed as JSON. Common causes: unescaped backslashes</tool_use_error>';
  const zh = formatToolResultSummary(sdkError, true);
  assert.doesNotMatch(zh, /<tool_use_error>/);
  assert.match(zh, /JSON 格式异常/);

  const en = formatToolResultSummary(sdkError, false);
  assert.doesNotMatch(en, /<tool_use_error>/);
  assert.match(en, /Invalid tool JSON/);

  const missing = '<tool_use_error>InputValidationError: Write did not run. Missing required arguments: content. Call it again with all of them.</tool_use_error>';
  assert.equal(formatToolResultSummary(missing, true), '缺少必填参数：content');
});
