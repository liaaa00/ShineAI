import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const renderer = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');

test('file links distinguish plain click from a modifier click', () => {
  // 普通点击在侧边栏标签打开；Ctrl/Cmd 点击只在文件管理器中定位，不打开文件。
  assert.ok(renderer.includes('const fileLinkModifier = event => !!event && (event.ctrlKey || event.metaKey);'), 'modifier reader');
  assert.match(renderer, /async function openChatLocation\(filePath, line, col, directory = false, reveal = false\)/);
  assert.ok(
    renderer.includes('openChatLocation(filePath, line2, col, false, fileLinkModifier(event))'),
    'inline path link passes the modifier through'
  );
  // Markdown 链接曾经把 modifier 写死成 false，导致按住 Ctrl 点击毫无反应。
  assert.ok(renderer.includes('const reveal = fileLinkModifier(event2);'), 'markdown anchor reads the modifier');
  assert.ok(!renderer.includes('        modifier: false,'), 'markdown anchor must not hard-code the modifier');
  assert.ok(renderer.includes('modifier: reveal,'), 'markdown anchor forwards the modifier');
});

test('tool row file names honour the same modifier as prose', () => {
  assert.ok(
    renderer.includes('if (fileLinkModifier(event2)) { void window.shineAI.fileManager.showInFolder(filePath, getCurrentFileManagerContext()); return; }'),
    'tool row reveals instead of opening a tab'
  );
});

test('the hint text names the platform modifier and stays reachable', () => {
  assert.ok(renderer.includes('const fileLinkModifierLabel = () =>'), 'platform label');
  assert.ok(renderer.includes('点击在侧边栏打开；按住 ${fileLinkModifierLabel()} 点击在文件管理器中定位'), 'inline path hint');
  assert.ok(renderer.includes('点击在侧边栏打开；按住 ${fileLinkModifierLabel()} 点击在文件管理器中定位` : void 0'), 'markdown link hint');
});
