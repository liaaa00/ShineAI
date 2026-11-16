// P2 验证插件：证明宿主能通过注入的全局句柄摸到真实的会话管理器。
// 只读：只统计会话数量，不改任何状态。
// 注意时序：压缩产物的异步初始化晚于插件加载，所以必须先 await whenAvailable()，
// 否则会在空窗期读到"未就绪"并得出错误结论（这一条曾经真的发生过）。
export const name = 'sessions-bridge'
export const inject = ['log', 'sessions']

export function apply(ctx) {
  ctx.effect(() => {
    let disposed = false
    const sessions = ctx.sessions
    sessions.whenAvailable({ timeoutMs: 15000 }).then((ready) => {
      if (disposed) return
      if (!ready) {
        ctx.log.warn('sessions-bridge: manager handle never appeared (patch-session-service.mjs 未生效?)')
        return
      }
      try {
        const list = sessions.list()
        ctx.log.info(`sessions-bridge: manager ready, ${list.length} live session(s)`)
      } catch (error) {
        ctx.log.warn(`sessions-bridge: probe failed (${error && error.message})`)
      }
    })
    return () => {
      disposed = true
    }
  })
}
