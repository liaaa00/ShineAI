// ChatV2 注入脚本的纯函数测试：只测标签抽取与幂等替换，不碰真实 index.html。
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectMountTags, injectIntoRenderer, removeFromRenderer } from '../scripts/patch-chat-v2-mount.mjs';

const MOUNT_HTML = `<!doctype html><html><head>
  <script type="module" crossorigin src="./chatv2-mount.js"></script>
  <link rel="modulepreload" crossorigin href="./chatv2-AAA.js">
  <link rel="stylesheet" crossorigin href="./chatv2-BBB.css">
</head><body><div id="chatv2-root"></div></body></html>`;

test('collectMountTags: CSS/预载在前、入口脚本最后，且路径补上 assets/next/', () => {
  const tags = collectMountTags(MOUNT_HTML);
  assert.equal(tags.length, 3);
  assert.ok(tags[0].includes('./assets/next/chatv2-AAA.js'));
  assert.ok(tags[1].includes('./assets/next/chatv2-BBB.css'));
  assert.ok(tags[2].includes('./assets/next/chatv2-mount.js'));
  assert.ok(tags[2].startsWith('<script'));
});

test('collectMountTags: 找不到入口就报错，不静默注入半套', () => {
  assert.throws(() => collectMountTags('<html><head></head></html>'), /chatv2-mount\.js/);
});

test('injectIntoRenderer: 首次注入在 </head> 之前，重建后整体替换旧块', () => {
  const renderer = '<html><head>\n  <script src="./assets/index-old.js"></script>\n  </head><body></body></html>';
  const first = injectIntoRenderer(renderer, ['<link href="./assets/next/a.css">']);
  assert.ok(first.includes('<!-- chatv2-mount -->'));
  assert.ok(first.indexOf('chatv2-mount') < first.indexOf('</head>'));
  assert.ok(first.includes('index-old.js'), '旧脚本必须保留');

  const rebuilt = injectIntoRenderer(first, ['<link href="./assets/next/b.css">']);
  assert.equal((rebuilt.match(/<!-- chatv2-mount -->/g) ?? []).length, 1, '标记只能有一个');
  assert.ok(rebuilt.includes('b.css'));
  assert.ok(!rebuilt.includes('a.css'), '旧 hash 必须被替换掉');

  assert.equal(injectIntoRenderer(rebuilt, ['<link href="./assets/next/b.css">']), rebuilt, '同输入应幂等');
});

test('removeFromRenderer: 摘干净注入块且不动其他脚本（收缩后的默认行为）', () => {
  const renderer = '<html><head>\n  <script src="./assets/index-old.js"></script>\n  </head><body></body></html>';
  const injected = injectIntoRenderer(renderer, ['<link href="./assets/next/a.css">', '<script src="./assets/next/x.js"></script>']);
  const cleaned = removeFromRenderer(injected);
  assert.equal(cleaned, renderer, '摘除后应还原成注入前的样子');
  assert.equal(removeFromRenderer(renderer), renderer, '没有注入块时幂等');
});
