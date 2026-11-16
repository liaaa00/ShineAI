// 把会话库的真实路径打进启动日志。
// 为什么值得单独一个插件：库位置曾经让我整整几轮都以为"通道返回空是 bug"，
// 实际是库在 <userData>/dev/ 子目录里。以后换版本、换平台，先看这一行。
export const name = 'db-path'
export const inject = ['log', 'sessions']

export function apply(ctx) {
  ctx.effect(() => {
    let disposed = false
    ctx.sessions.whenAvailable({ timeoutMs: 15000 }).then((ready) => {
      if (disposed || !ready) return
      try {
        const db = globalThis.__shineaiAppContext?.database?.getDb?.()
        if (!db) {
          ctx.log.warn('db-path: database handle unavailable')
          return
        }
        let files = []
        try {
          files = (db.pragma?.('database_list') ?? []).map((row) => row.file).filter(Boolean)
        } catch { /* pragma 不支持就退回目录信息 */ }
        const userData = globalThis.__shineaiAppContext?.app?.getPath?.('userData')
          ?? process.env.SHINEAI_USER_DATA_DIR
          ?? '(unknown)'
        ctx.log.info(`db-path: userData=${userData} files=${JSON.stringify(files)}`)
      } catch (error) {
        ctx.log.warn(`db-path: probe failed (${error && error.message})`)
      }
    })
    return () => { disposed = true }
  })
}
