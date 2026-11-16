// 迁移自 src/main/extensions/request-diagnostics.cjs（P1 第一个真实插件）。
//
// 迁移规矩（三个模块都要遵守）：
//   1. 旧实现不复制、不重写：插件只是它的**加载器**，行为完全由原模块决定。
//   2. 必须可卸载：注册了哪些 IPC 通道，卸载时逐个 removeHandler，否则重载会撞 "second handler" 错误。
//   3. 通道名单写死在插件里（不动态扫描），因为它是这份迁移的契约，改名必须同时改这里。
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

export const name = 'request-diagnostics'
export const inject = ['ipc']

/** 该插件拥有的 IPC 通道。卸载时按此清单回收。 */
export const channels = ['dev:request-summary']

export function apply(ctx) {
  const ipc = ctx.ipc
  if (!ipc || typeof ipc.handle !== 'function') {
    ctx.log.warn('request-diagnostics: ipc service unavailable, plugin skipped')
    return
  }
  ctx.effect(() => {
    const extension = require('../extensions/request-diagnostics.cjs')
    extension.register(ipc)
    ctx.log.info(`request-diagnostics mounted (${channels.length} channel)`)
    return () => {
      for (const channel of channels) {
        try {
          ipc.removeHandler(channel)
        } catch { /* 已被别处移除 */ }
      }
      ctx.log.info('request-diagnostics disposed')
    }
  })
}
