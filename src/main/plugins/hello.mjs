// P0 验证插件：只证明三件事——依赖就绪、apply 被调用、卸载时副作用被清掉。
// 它不注册任何 IPC、不碰会话、不改界面。被删掉也不影响应用。
export const name = 'hello'
export const inject = ['log', 'paths']

export function apply(ctx) {
  ctx.effect(() => {
    ctx.log.info(`hello plugin mounted (plugins: ${ctx.paths.pluginDir})`)
    return () => ctx.log.info('hello plugin disposed')
  })
}
