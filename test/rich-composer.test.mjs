import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseInlineTokens,
  chipTokenText,
  serializeEditorDom,
  domPositionToOffset,
  offsetToDomPosition,
} from '../src/renderer/assets/dev-rich-composer.mjs';

function textNode(value) {
  return { nodeType: 3, nodeValue: value };
}

function elNode(tagName, dataset = {}, childNodes = []) {
  return {
    nodeType: 1,
    tagName,
    dataset,
    childNodes,
    contains(target) {
      if (this === target) return true;
      return this.childNodes.some(c => c === target || (c.nodeType === 1 && c.contains?.(target)));
    },
  };
}

test('parseInlineTokens splits prose, file chips, and image chips with exact bounds', () => {
  const input = '[文件: D:/docs/《1988》 (2).docx] 甲方反馈： [图片: D:/shot.png] 后续调整';
  const tokens = parseInlineTokens(input);
  assert.equal(tokens.length, 4);
  assert.equal(tokens[0].type, 'chip');
  assert.equal(tokens[0].kind, 'file');
  assert.equal(tokens[0].name, '《1988》 (2).docx');
  assert.equal(tokens[1].value, ' 甲方反馈： ');
  assert.equal(tokens[2].kind, 'image');
  assert.equal(tokens[2].name, 'shot.png');
  assert.equal(tokens[3].value, ' 后续调整');
});

test('serializeEditorDom ignores pill remove buttons and preserves canonical tags', () => {
  const chip = elNode('SPAN', {
    chipKind: 'file',
    chipPath: 'D:/work/plan.md',
    chipRaw: '[文件: D:/work/plan.md]',
  }, [
    elNode('SPAN', {}, [textNode('plan.md')]),
    elNode('BUTTON', { chipIgnore: 'true' }, [textNode('×')]),
  ]);
  const br = elNode('BR');
  const root = elNode('DIV', {}, [textNode('请对比 '), chip, br, textNode('说明差异')]);
  assert.equal(serializeEditorDom(root), '请对比 [文件: D:/work/plan.md]\n说明差异');

  const offsetEnd = domPositionToOffset(root, root.childNodes[3], 4);
  assert.equal(offsetEnd, '请对比 [文件: D:/work/plan.md]\n说明差异'.length);
  const back = offsetToDomPosition(root, '请对比 [文件: D:/work/plan.md]'.length);
  assert.equal(back.node, root);
  assert.equal(back.offset, 2);
  assert.equal(chipTokenText('image', 'C:\\a\\b.png'), '[图片: C:\\a\\b.png]');
});
