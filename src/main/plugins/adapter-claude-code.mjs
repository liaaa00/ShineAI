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
import crypto from 'node:crypto'

export const name = 'adapter-claude-code'
export const inject = ['log', 'sessions']

function normalizeDir(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  const normalized = path.resolve(value.trim())
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * 仅凭唯一归属特征（本次生成的 smokeToken 或唯一临时目录）从新增会话中识别自测会话，
 * 绝不把同期由用户创建的其它会话当成自测会话终止。
 */
export function findOwnedSmokeSessionId(sessionsList, beforeIds, { smokeToken, workspace }) {
  const targetDir = normalizeDir(workspace)
  const matches = (Array.isArray(sessionsList) ? sessionsList : []).filter((item) => {
    if (!item || !item.id || beforeIds.has(item.id)) return false
    const byName = typeof item.name === 'string' && smokeToken && item.name.includes(smokeToken)
    const byDir = Boolean(targetDir && normalizeDir(item.workingDirectory) === targetDir)
    return byName || byDir
  })
  return matches.length === 1 ? matches[0].id : null
}

export async function runAdapterSmoke(ctx, { timeoutMs = 15000, isDisposed = () => false } = {}) {
  let createdId = null
  let workspace = null
  const smokeToken = `adapter-smoke-${crypto.randomUUID()}`
  const knownIds = () => new Set((ctx.sessions.list() ?? []).map((item) => item.id).filter(Boolean))

  const ready = await ctx.sessions.whenAvailable({ timeoutMs })
  if (isDisposed()) return { status: 'disposed', createdId: null, terminated: false }
  if (!ready || !ctx.sessions.writable) {
    ctx.log.warn('adapter-claude-code: sessions service not writable, smoke skipped')
    return { status: 'skipped', createdId: null, terminated: false }
  }

  const before = knownIds()
  let status = 'error'
  let terminated = false
  try {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-adapter-smoke-'))
    const config = {
      name: `adapter smoke (${smokeToken})`,
      workingDirectory: workspace,
      providerId: 'claude-code',
      initialPromptVisibility: 'hidden',
      smokeToken,
    }
    const callResult = typeof ctx.sessions.invoke === 'function'
      ? await ctx.sessions.invoke('createSession', config)
      : { ok: true, status: 'ok', value: await ctx.sessions.create(config) }

    if (!callResult.ok) {
      ctx.log.warn(`adapter-claude-code: createSession ${callResult.status} (${callResult.error})`)
      status = callResult.status
    } else {
      const session = callResult.value
      const directId = typeof session === 'string' ? session : (session?.id ?? session?.sessionId ?? null)
      if (directId && !before.has(directId)) {
        createdId = directId
      } else {
        createdId = findOwnedSmokeSessionId(ctx.sessions.list(), before, { smokeToken, workspace })
      }
      ctx.log.info(
        `adapter-claude-code: created session ${createdId ?? '(id not uniquely resolvable)'}` +
        `${createdId ? '' : ' — 未能确认归属，跳过清理以防误杀其他会话'}`
      )
      status = createdId ? 'ok' : 'unverified-id'
    }
  } catch (error) {
    ctx.log.warn(`adapter-claude-code: create failed (${error && error.message})`)
    status = 'error'
  } finally {
    if (createdId) {
      try {
        const termResult = typeof ctx.sessions.invoke === 'function'
          ? await ctx.sessions.invoke('terminateSession', createdId)
          : { ok: true, status: 'ok', value: await ctx.sessions.terminate(createdId) }
        if (termResult.ok) {
          terminated = true
          ctx.log.info(`adapter-claude-code: terminated ${createdId} (no residue)`)
        } else {
          ctx.log.warn(`adapter-claude-code: terminate ${termResult.status} for ${createdId} (${termResult.error})`)
        }
      } catch (error) {
        ctx.log.warn(`adapter-claude-code: terminate failed for ${createdId} (${error && error.message})`)
      }
    }
    if (workspace) {
      try { fs.rmSync(workspace, { recursive: true, force: true }) } catch {}
    }
  }
  return { status, createdId, terminated }
}

export function apply(ctx) {
  ctx.effect(() => {
    const enabled = process.env.SHINEAI_ADAPTER_SMOKE === '1'
    if (!enabled) {
      ctx.log.info('adapter-claude-code: standby (set SHINEAI_ADAPTER_SMOKE=1 to run the smoke)')
      return () => {}
    }

    let disposed = false
    void runAdapterSmoke(ctx, { isDisposed: () => disposed })
    return () => { disposed = true }
  })
}
