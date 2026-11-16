// sessions 服务验证插件（只读）：确认管理器就绪、并报告写能力是否齐备。
// 刻意不建真实会话——验证不该往用户库里写东西。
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
        ctx.log.info(`sessions-bridge: manager ready, ${list.length} live session(s), writable=${sessions.writable}`)
      } catch (error) {
        ctx.log.warn(`sessions-bridge: probe failed (${error && error.message})`)
      }
    })
    return () => { disposed = true }
  })
}
