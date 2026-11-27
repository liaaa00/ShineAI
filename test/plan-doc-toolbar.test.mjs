import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { patchPlanDocToolbar } from '../scripts/patch-plan-doc-toolbar.mjs';

const source = () => fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');

// 上游把入口做成 fixed right-6 bottom-24 的胶囊，本版 composer 比上游高，
// 于是它压住输入框右上角。这里改成 composer 工具条里的一个同排图标按钮。
test('the floating plan pill no longer exists', () => {
  const s = source();
  assert.equal(s.split('fixed right-6 bottom-24 z-40').length - 1, 0, 'no fixed plan button may remain');
  assert.ok(
    !s.includes('(!!latestPlanDocumentInfo.path || !!session2?.config?.planModeEnabled)'),
    'the viewport-anchored conditional is gone',
  );
});

test('the plan entry sits in the composer chip row', () => {
  const s = source();
  const anchor = 'renderSessionModeChip(),\n    !draft && shineShowPlanDoc &&';
  assert.ok(s.includes(anchor), 'button is appended to the same chip array');
  const chips = s.indexOf('renderSessionModeChip(),');
  const button = s.indexOf('"data-shine-plan-doc"');
  assert.ok(chips > 0 && button > chips, 'button follows the memory/directory/mode chips');
  const block = s.slice(chips, s.indexOf('dispatchPoolOpen && showAgentDispatchPool', chips));
  assert.ok(!block.includes('fixed '), 'the toolbar button must not be positioned against the viewport');
  assert.ok(block.includes('COMPOSER_CHIP_CLASS'), 'it reuses the shared chip styling');
  assert.ok(block.includes('jsxRuntimeExports.jsx(FileText'), 'it is an icon button');
});

test('the entry is shown exactly when the session has a plan', () => {
  const s = source();
  const start = s.indexOf('const shinePlanDocPath =');
  const body = s.slice(start, s.indexOf('const showMemoryEntry = !!sessionId;', start));
  assert.ok(body.includes('currentSession?.config?.planDocumentPath'), 'reads the plan document path');
  assert.ok(body.includes('currentSession?.config?.planModeEnabled'), 'plan mode also exposes the entry');
  assert.ok(
    body.includes('!!shinePlanDocPath || !!currentSession?.config?.planModeEnabled'),
    'either condition is enough',
  );
  assert.ok(body.includes('useEffect(() => {\n    setShinePlanDocOpen(false);\n  }, [sid]);'), 'closing on session switch');
});

test('the button opens the shared plan drawer', () => {
  const s = source();
  const start = s.indexOf('"data-shine-plan-doc"');
  const block = s.slice(start, s.indexOf('dispatchPoolOpen && showAgentDispatchPool', start));
  assert.ok(block.includes('onClick: () => setShinePlanDocOpen((open) => !open)'), 'toggles the drawer');
  assert.ok(block.includes('disabled: !shinePlanDocPath'), 'disabled until plan.md exists');
  assert.ok(block.includes('jsxRuntimeExports.jsx(PlanPreviewDrawer'), 'renders the existing drawer');
  assert.ok(block.includes('open: shinePlanDocOpen'), 'drawer follows the local state');
  assert.ok(block.includes('documentPath: shinePlanDocPath || void 0'), 'reads the same path');
});

// 工具条在会话页、侧边聊天、草稿页复用；草稿页没有 sessionId，不能长出这个入口。
test('the entry stays out of the draft composer', () => {
  const s = source();
  assert.ok(
    s.includes('renderSessionModeChip(),\n    !draft && shineShowPlanDoc &&'),
    'the chip row guards it with !draft',
  );
});

test('patching is idempotent and adds nothing on a patched bundle', () => {
  const s = source();
  assert.equal(patchPlanDocToolbar(s), s);
});
