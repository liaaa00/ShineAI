import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('team surface counts busy members rather than idle members; online count stays separate', () => {
  const source = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');
  const surface = source.slice(source.indexOf('function TeamsSurface('));
  const expression = surface.match(/const runningCount = ([^;]+);/)[1];
  const count = new Function('activeInstance', `return (${expression});`);
  assert.equal(count({ members: [{ status: 'running' }, { status: 'idle' }, { status: 'starting' }, { status: 'completed' }] }), 1);
  assert.equal(count({ members: [{ status: 'idle' }] }), 0);
  assert.equal(count(null), 0);
  const strip = source.slice(source.indexOf('function TeamMemberStrip('), source.indexOf('function TeamMemberStrip(') + 3000);
  assert.ok(strip.includes('member.status === "running" || member.status === "idle"'), 'online members still include idle residents');
});
