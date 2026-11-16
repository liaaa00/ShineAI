// 外观与 MCP 服务的验证插件：只读，证明门面能拿到真实数据。
export const name = 'services-probe'
export const inject = ['log', 'appearance', 'mcp']

export function apply(ctx) {
  ctx.effect(() => {
    try {
      const appearance = ctx.appearance.available ? ctx.appearance.defaults() : null
      const mcps = ctx.mcp.available ? ctx.mcp.list() : []
      ctx.log.info(`services-probe: appearance=${appearance ? 'ok' : 'missing'}, mcp entries=${mcps.length}`)
    } catch (error) {
      ctx.log.warn(`services-probe: failed (${error && error.message})`)
    }
    return () => {}
  })
}
