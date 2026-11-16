// Claude Code 适配器插件（外提的第一步）。
//
// 现在它做的不是"实现一个适配器"，而是**证明插件有能力用服务开出一个真会话**：
// 这是 P2 的最后一道验证，也是之后真正接管发消息的前提。
//
// 安全约束（三条，缺一不可）：
//   1. 默认**待命**：不给 SHINEAI_ADAPTER_SMOKE=1 就什么都不做，绝不悄悄建会话。
//   2. 只在临时目录里建，不碰用户工作区。
//   3. 无论成功失败，finally 里一定 terminate，不留残余会话。
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

export const name = 'adapter-claude-code'
export const inject = ['log', 'sessions']

export function apply(ctx) {
  ctx.effect(() => {
    const enabled = process.env.SHINEAI_ADAPTER_SMOKE === '1'
    if (!enabled) {
      ctx.log.info('adapter-claude-code: standby (set SHINEAI_ADAPTER_SMOKE=1 to run the smoke)')
      return () => {}
    }

    let disposed = false
    let createdId = null
    let workspace = null
    // createSession 不保证返回 id（实测返回 undefined），所以用"前后比对"定位新会话：
    // 既不会误杀别人的会话，也不依赖返回值形状。
    const knownIds = () => new Set((ctx.sessions.list() ?? []).map((item) => item.id).filter(Boolean))

    ctx.sessions.whenAvailable({ timeoutMs: 15000 }).then(async (ready) => {
      if (disposed) return
      if (!ready || !ctx.sessions.writable) {
        ctx.log.warn('adapter-claude-code: sessions service not writable, smoke skipped')
        return
      }
      const before = knownIds()
      try {
        workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-adapter-smoke-'))
        const session = await ctx.sessions.create({
          name: 'adapter smoke (temp)',
          workingDirectory: workspace,
          providerId: 'claude-code',
          initialPromptVisibility: 'hidden',
        })
        createdId = session?.id ?? session?.sessionId ?? null
        if (!createdId) {
          const fresh = [...knownIds()].filter((id) => !before.has(id))
          createdId = fresh[0] ?? null
        }
        ctx.log.info(`adapter-claude-code: created session ${createdId ?? '(id not resolvable)'}${createdId ? '' : ' — 无法定位，可能留下残余'}`)
      } catch (error) {
        ctx.log.warn(`adapter-claude-code: create failed (${error && error.message})`)
      } finally {
        if (createdId) {
          try {
            await ctx.sessions.terminate(createdId)
            ctx.log.info(`adapter-claude-code: terminated ${createdId} (no residue)`)
          } catch (error) {
            ctx.log.warn(`adapter-claude-code: terminate failed for ${createdId} (${error && error.message})`)
          }
        }
        if (workspace) {
          try { fs.rmSync(workspace, { recursive: true, force: true }) } catch {}
        }
      }
    })

    return () => { disposed = true }
  })
}
