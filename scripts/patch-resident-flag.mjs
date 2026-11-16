// 常驻/管家默认关闭（决策：留代码、默认关）。
//
// 为什么必须改产物：resident 的注册写在 `src/main/index.js` 的 `obe()` 装配函数里，
// 不走 bootstrap、也不走我们的插件宿主，所以 plugins.json 管不到它。
//
// 开关语义（刻意简单）：
//   默认 **关闭**（resident 不注册、两个 interval 都不起）；
//   `SHINEAI_RESIDENT=1` 时恢复原行为。
//
// 锚点是产物里**可读的**那一段（不是混淆代码），改动只有一处三元表达式；
// 锚点数量不等于 1 立即抛错，绝不静默降级。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundleFile = path.join(root, 'src/main/index.js');

const MARKER = '__shineaiResidentEnabled';
const ANCHOR = 'const residentRuntime=require("./extensions/resident.cjs").register(residentCtx);';
const REPLACEMENT =
  'const __shineaiResidentEnabled=process.env.SHINEAI_RESIDENT==="1";' +
  'const residentRuntime=__shineaiResidentEnabled?require("./extensions/resident.cjs").register(residentCtx):null;' +
  'if(!__shineaiResidentEnabled)console.log("[resident] disabled (set SHINEAI_RESIDENT=1 to enable)");';

export function countAnchors(source) {
  return source.split(ANCHOR).length - 1;
}

/** 纯函数：注入开关；已注入则原样返回。 */
export function injectResidentFlag(source) {
  if (source.includes(MARKER)) return { source, changed: false };
  const count = countAnchors(source);
  if (count !== 1) throw new Error(`resident 锚点数量异常：期望 1，实际 ${count}（压缩产物可能已更换版本）`);
  return { source: source.replace(ANCHOR, REPLACEMENT), changed: true };
}

export function patchResidentFlag() {
  const before = fs.readFileSync(bundleFile, 'utf8');
  const { source, changed } = injectResidentFlag(before);
  if (changed) fs.writeFileSync(bundleFile, source);
  return { changed };
}

if (process.argv[1] && process.argv[1].endsWith('patch-resident-flag.mjs')) {
  const result = patchResidentFlag();
  console.log(result.changed ? 'resident default-off flag injected' : 'resident flag already present');
}
