import { loadConfigScopes } from '../../core/config.js'
import type { DB } from '../../db/client.js'
import { fromDirectory, trustProject } from '../../project/project.js'
import { enrichProjectRiskWithGlobal, summarizeProjectRisk } from '../../project/trust.js'
import type { ServeEndpoint } from '../client/serve-client.js'
import { remoteRequest, resolveRemoteProject } from '../client/serve-client.js'
import type { CommandArgs } from '../parser.js'
import { resolveWrite } from './io.js'

type TrustCommandContext = {
  args: CommandArgs
  db?: DB
  remote?: ServeEndpoint
  cwd: string
  write?: (s: string) => void
}

async function runTrustCommand(ctx: TrustCommandContext): Promise<void> {
  const write = resolveWrite(ctx)
  const dir = ctx.args.positionals[0] ?? ctx.cwd
  const yes = ctx.args.options.yes === true

  const scopes = loadConfigScopes(dir)
  const risks = enrichProjectRiskWithGlobal(
    summarizeProjectRisk(scopes.project, dir),
    scopes.global,
  )
  if (risks.length > 0 && !yes) {
    const lines = risks.map((r) => `  - ${r.kind}: ${r.detail}`).join('\n')
    throw new Error(
      `信任「${dir}」将接受以下风险项：\n${lines}\n` +
        `确认已审查无误后执行 c0de trust ${dir !== ctx.cwd ? `${dir} ` : ''}--yes 显式信任。`,
    )
  }

  let project: { id: string; name?: string | null; worktree?: string }
  if (ctx.remote) {
    project = await resolveRemoteProject(ctx.remote, dir)
    await remoteRequest(ctx.remote, 'POST', `/api/projects/${project.id}/trust`)
  } else {
    if (!ctx.db) throw new Error('trust: 本地模式缺少数据库（内部错误）')
    const local = await fromDirectory(ctx.db, dir)
    await trustProject(ctx.db, local.id)
    project = local
  }
  const accepted = risks.length > 0 ? `（已确认 ${risks.length} 项风险）` : '（无风险项）'
  write(
    `已信任项目「${project.name ?? project.worktree}」（${project.worktree}）${accepted}。\n` +
      `该项目作用域配置（.c0de/config.json）生效，项目插件与工作流在下次启动/刷新后加载。\n`,
  )
}

export type { TrustCommandContext }
export { runTrustCommand }
