// team 服务的验证插件：证明插件能通过 host 的 team 服务读到真实的团队与任务板。
// 只读：只枚举定义与实例数量，不创建/不修改任何团队。
export const name = 'team-service'
export const inject = ['log', 'team']

export function apply(ctx) {
  ctx.effect(() => {
    let disposed = false
    ctx.team.whenAvailable({ timeoutMs: 15000 }).then((ready) => {
      if (disposed) return
      if (!ready) {
        ctx.log.warn('team-service: teamManager 未出现')
        return
      }
      try {
        const definitions = ctx.team.definitions()
        const idle = ctx.team.idleStates()
        const instanceIds = Object.keys(idle ?? {})
        const first = instanceIds[0]
        const tasks = first ? ctx.team.tasks(first) : []
        ctx.log.info(`team-service: ${definitions.length} definition(s), ${instanceIds.length} instance(s)` +
          (first ? `, instance ${first} has ${tasks.length} task(s)` : ''))
      } catch (error) {
        ctx.log.warn(`team-service: probe failed (${error && error.message})`)
      }
    })
    return () => { disposed = true }
  })
}
