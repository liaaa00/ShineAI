// 迁移自 src/main/extensions/running-input.cjs（P1 第二个真实插件）。
// 这是"运行中追加输入"那条链路：撤回、恢复、结算、重试——渲染端轮询 get 直到消息被确认。
// 规矩同 request-diagnostics：插件只做加载器，通道名单写死，卸载逐个回收。
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

export const name = 'running-input'
export const inject = ['ipc']

/** 该插件拥有的 IPC 通道（与 running-input.cjs 里 handle 的名单一致）。 */
export const channels = [
  'dev:input-flow:update',
  'dev:input-flow:move',
  'dev:input-flow:clear',
  'dev:input-flow:send-now',
  'dev:input-flow:cancel',
  'dev:input-flow:resolve',
  'dev:input-flow:get',
  'dev:input-flow:settle',
  'dev:input-flow:retry',
]

export function apply(ctx) {
  const ipc = ctx.ipc
  if (!ipc || typeof ipc.handle !== 'function') {
    ctx.log.warn('running-input: ipc service unavailable, plugin skipped')
    return
  }
  ctx.effect(() => {
    const extension = require('../extensions/running-input.cjs')
    extension.register(ipc)
    ctx.log.info(`running-input mounted (${channels.length} channels)`)
    return () => {
      for (const channel of channels) {
        try {
          ipc.removeHandler(channel)
        } catch { /* 已被别处移除 */ }
      }
      ctx.log.info('running-input disposed')
    }
  })
}
