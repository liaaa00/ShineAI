// ChatV2 渲染层的构建配置。
//
// 为什么依赖装在 .chatv2-build/：README 明确「不要用根目录 npm install 替换发布快照」，
// 根 node_modules 是从 official-1.0.6.asar 恢复的 ABI 149 快照。
// 源码在 src/next/，产物落到 src/renderer/assets/next/（会被 npm run build 拷进 out/）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const nm = fileURLToPath(new URL('../../../../.chatv2-build/node_modules/', import.meta.url)).replaceAll('\\', '/');

// 源码里直接 import 的裸包。它们自己的传递依赖会从 .chatv2-build/node_modules 向上解析。
const DIRECT_PACKAGES = [
  'react', 'react-dom', 'scheduler', 'clsx', 'katex', 'shiki', '@shikijs/langs',
  'micromark-core-commonmark', 'micromark-extension-gfm', 'micromark-extension-math', 'micromark-factory-space',
  'micromark-util-character', 'micromark-util-classify-character', 'micromark-util-decode-string',
  'micromark-util-sanitize-uri', 'micromark-util-symbol', 'micromark-util-types',
  'mdast-util-from-markdown', 'mdast-util-gfm', 'mdast-util-math', 'simple-icons',
];
const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
// 只映射包根本身；子路径一律交给下面的 exports 插件，否则 "shiki/core" 会被拼成目录路径。
const alias = DIRECT_PACKAGES.map((name) => ({ find: new RegExp(`^${escapeRe(name)}$`), replacement: `${nm}${name}` }));

// 子路径（shiki/core、@shikijs/langs/ruby、katex/dist/katex.min.css…）必须按 package.json 的
// exports map 解析：直接拼目录会拼出 engine/javascript 这种不存在的路径，通配条目（"./*"）也要展开。
const exportsCache = new Map();
function exportsOf(pkg) {
  if (!exportsCache.has(pkg)) {
    const file = path.join(nm, pkg, 'package.json');
    exportsCache.set(pkg, fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')).exports ?? null) : null);
  }
  return exportsCache.get(pkg);
}
function pickTarget(entry) {
  if (typeof entry === 'string') return entry;
  if (!entry || typeof entry !== 'object') return null;
  return pickTarget(entry.import ?? entry.default ?? entry.module ?? null);
}
function resolveSubpath(pkg, subpath) {
  const exportsMap = exportsOf(pkg);
  if (!exportsMap) return `${nm}${pkg}/${subpath}`; // 老式包（katex 的 dist 路径等）
  const direct = exportsMap[`./${subpath}`] ?? exportsMap[subpath];
  if (direct) return `${nm}${pkg}/${pickTarget(direct)}`;
  // 通配条目："./*": "./dist/*" 这类
  for (const [key, entry] of Object.entries(exportsMap)) {
    const star = key.indexOf('*');
    if (star < 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!key.startsWith('./') || !subpath.startsWith(prefix.slice(2)) || !subpath.endsWith(suffix)) continue;
    const middle = subpath.slice(prefix.length - 2, subpath.length - suffix.length);
    const target = pickTarget(entry);
    if (target) return `${nm}${pkg}/${target.replace('*', middle)}`;
  }
  return `${nm}${pkg}/${subpath}`;
}

const nestedNodeModules = {
  name: 'chatv2-nested-node-modules',
  enforce: 'pre',
  resolveId(source) {
    if (!source || source.startsWith('.') || source.startsWith('\0') || source.startsWith('node:')) return null;
    if (path.isAbsolute(source)) return null;
    for (const pkg of DIRECT_PACKAGES) {
      if (source === pkg) return path.join(nm, pkg); // 包根也由插件解析，避免 alias 顺序问题
      if (source.startsWith(`${pkg}/`)) return resolveSubpath(pkg, source.slice(pkg.length + 1));
    }
    return null;
  },
};

// mdast 只有 import type（esbuild 会擦除），但如果真被引用给个空实现兜底。
const mdastTypesStub = {
  name: 'mdast-types-stub',
  enforce: 'pre',
  resolveId(source) {
    return source === 'mdast' && !fs.existsSync(path.join(nm, 'mdast')) ? '\0mdast-types-stub' : null;
  },
  load(id) {
    return id === '\0mdast-types-stub' ? 'export default {}' : null;
  },
};

export default {
  root: here,
  base: './',
  plugins: [mdastTypesStub, nestedNodeModules],
  build: {
    outDir: fileURLToPath(new URL('../../../renderer/assets/next', import.meta.url)),
    emptyOutDir: true,
    target: 'chrome124',
    sourcemap: false,
    chunkSizeWarningLimit: 4096,
    rollupOptions: {
      // 两个入口：
      //   preview —— 离线预览页（浏览器里直接看，喂夹具）
      //   mount   —— 挂到真实 renderer 上的覆盖层入口（文件名固定，patch 脚本按它注入）
      input: {
        preview: fileURLToPath(new URL('./index.html', import.meta.url)),
        mount: fileURLToPath(new URL('./mount.html', import.meta.url)),
      },
      output: {
        // mount 入口文件名固定：patch 脚本只认 ./assets/next/chatv2-mount.js。
        // 其余（chunk/CSS）保留 hash —— 注入时由 patch 脚本从 mount.html 里读真实文件名，
        // 所以这里不硬编码任何 hash 产物名。
        entryFileNames: (chunk) => (chunk.name === 'mount' ? 'chatv2-mount.js' : 'chatv2-[hash].js'),
        chunkFileNames: 'chatv2-[hash].js',
        assetFileNames: 'chatv2-[hash][extname]',
      },
    },
  },
  resolve: { alias },
  css: {
    // 所有 CSS 合一个文件：注入只需一个 <link>，不用跟踪 hash
    cssCodeSplit: false,
    modules: {
      // dsh 的 CSS Modules 用 camelCase 访问（css.openChevron），保留原样生成
      localsConvention: 'camelCaseOnly',
    },
  },
  esbuild: { jsx: 'automatic', jsxImportSource: 'react' },
};
