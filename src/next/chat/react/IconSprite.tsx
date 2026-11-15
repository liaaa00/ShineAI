// 文档级图标 sprite —— 照 dsh packages/client/ui-theme/src/client/icon-sprite.ts 的做法，
// 去掉 cordis 依赖：一次性把所有 symbol 挂到 body，图标用 <use href="#dsw-icon-..."> 引用。
// 不挂这个，搬运来的图标组件渲染出来是全空的（它们只吐一个 <use>）。
import { useEffect } from 'react';
import { ICON_SYMBOLS } from '../vendor/dsh/primitives/icons/index.tsx';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** 只属于单次渲染、不属于可复用图形的根属性（与 dsh 一致）。 */
const DROPPED_ATTRIBUTES = new Set(['width', 'height', 'xmlns', 'class', 'aria-hidden']);

function toSymbol(id, markup) {
  const root = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
  const symbol = document.createElementNS(SVG_NS, 'symbol');
  for (const { name, value } of root.attributes) if (!DROPPED_ATTRIBUTES.has(name)) symbol.setAttribute(name, value);
  symbol.id = id;
  symbol.append(...[...root.childNodes].map((node) => document.importNode(node, true)));
  return symbol;
}

export function IconSprite() {
  useEffect(() => {
    const sprite = document.createElementNS(SVG_NS, 'svg');
    sprite.setAttribute('aria-hidden', 'true');
    sprite.setAttribute('data-dsh-icon-sprite', '');
    sprite.style.cssText = 'position: absolute; width: 0; height: 0; overflow: hidden';
    for (const [id, markup] of Object.entries(ICON_SYMBOLS)) sprite.append(toSymbol(id, markup));
    document.body.prepend(sprite);
    return () => { sprite.remove(); };
  }, []);
  return null;
}
