import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatImagePresentation } from '../src/renderer/assets/dev-chat-image-layout.mjs';

// 一个极小的 hooks 模拟器：只实现这个组件用到的 useState / useMemo / useEffect。
// 这样能在没有 react-dom 的情况下驱动真实组件函数，验证「读不到就不渲染」。
function makeRuntime() {
  const states = [];
  let cursor = 0;
  const effects = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, ...(children.length ? { children } : {}) } }),
    Fragment: 'Fragment',
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
    },
    useMemo(factory) { return factory(); },
    useEffect(fn) { effects.push(fn); },
  };
  return { React, states, effects, reset() { cursor = 0; effects.length = 0; } };
}

// 递归收集所有节点里的文本，用来判断页面上出现了什么字。
function textsOf(node) {
  if (node == null || node === false || node === true) return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textsOf);
  const own = node.props?.children ? textsOf(node.props.children) : [];
  const alt = node.props?.alt ? [String(node.props.alt)] : [];
  return [...alt, ...own];
}
function imageSources(node, out = []) {
  if (node == null || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach(child => imageSources(child, out)); return out; }
  if (node.props?.src) out.push(node.props.src);
  if (node.props?.children) imageSources(node.props.children, out);
  return out;
}

async function renderImages(paths, readImage) {
  const runtime = makeRuntime();
  const ChatImage = () => null;
  const Preview = () => null;
  globalThis.window = { development: { chatFiles: { readImage } } };
  const { ToolResultImages } = createChatImagePresentation(runtime.React, ChatImage, Preview, {
    useSessionId: () => 'session-1',
    localPath: value => value,
    isEnglish: () => false,
    extract: () => paths,
  });
  let tree = null;
  for (let round = 0; round < 4; round += 1) {
    runtime.reset();
    tree = ToolResultImages({ paths });
    for (const effect of runtime.effects) effect();
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return tree;
}

test('images that cannot be read never reach the transcript', async () => {
  // 本次事故：命令输出里的 1.png / 2.png / a.png 都不是真图片。
  const missing = ['d:/AI/SpaceApp/中转站/1.png', 'd:/AI/SpaceApp/中转站/2.png', 'd:/AI/SpaceApp/中转站/a.png'];
  const readImage = async () => ({ kind: 'error', error: '文件路径必须是本地绝对路径。' });
  const tree = await renderImages(missing, readImage);
  assert.equal(tree, null, 'no placeholder cards, no "图片加载失败" text');
});

test('an image that reads back is rendered once, as its own data URL', async () => {
  const dataUrl = 'data:image/png;base64,aW1hZ2U=';
  const readImage = async path => (path.endsWith('ok.png')
    ? { kind: 'image', dataUrl }
    : { kind: 'error', error: 'ENOENT' });
  const tree = await renderImages(['d:/x/missing.png', 'd:/x/ok.png'], readImage);
  assert.ok(tree, 'the readable image renders');
  const sources = imageSources(tree);
  assert.deepEqual(sources, [dataUrl], 'only the readable image is passed down');
  const text = textsOf(tree).join(' ');
  assert.ok(!/加载失败/.test(text), `no failure text, got: ${text}`);
  assert.ok(!/missing\.png/.test(text), 'the broken path leaves no trace');
});

test('throwing readers are swallowed instead of breaking the message', async () => {
  const tree = await renderImages(['d:/x/a.png'], async () => { throw new Error('boom'); });
  assert.equal(tree, null);
});
