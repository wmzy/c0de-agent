import { isAbsolute } from 'node:path'
import { type Context, Hono } from 'hono'
import {
  ASSIST_DEADLINE_MS,
  ASSIST_MAX_TOKENS,
  buildPredictionPrompt,
  buildRecapPrompt,
  recentTranscript,
  sanitizePrediction,
  sanitizeRecap,
} from '../../core/assist.js'
import { createSummarizerWithFallback } from '../../core/compact.js'
import type { Config } from '../../core/config.js'
import { createLlmUsageListener } from '../../core/side-usage.js'
import { fromDirectory, getByDirectory } from '../../project/index.js'
import { archiveOriginalEntries, listArchives } from '../../session/archive.js'
import {
  BranchPointOutOfRangeError,
  forkSession,
  getBranches,
  getTree,
} from '../../session/branch.js'
import { compactSession } from '../../session/compaction.js'
import { importSessionData, parseTimestampMs } from '../../session/import.js'
import { getMessages, getSteeringAsMessages, updateEntryContent } from '../../session/message.js'
import { getLLMSegments } from '../../session/segments.js'
import {
  createSession,
  getSession,
  listAllSessions,
  listSessions,
  listSessionsByProject,
  sanitizePermissionMetadata,
  searchSessions,
  touchLastOpened,
  updateSessionMetadata,
  updateSessionTitle,
} from '../../session/session.js'
import {
  applyShakeRegions,
  collectShakeRegions,
  DEFAULT_SHAKE_CONFIG,
  toRegionViews,
} from '../../session/shake.js'
import { estimateMessageTokens } from '../../session/token.js'
import {
  emptyTrash,
  listDeletedSessions,
  listOrphanDeletedSessions,
  permanentlyDeleteSession,
  purgeEmptySession,
  rebindSession,
  resolveRestoreOwnership,
  restoreSessionCore,
  softDeleteSession,
  touchTrashSeen,
} from '../../session/trash.js'
import type { Summarizer } from '../../session/types.js'
import { generateId } from '../../shared/index.js'
import type { Session } from '../../shared/types/message.js'
import { errorMessage } from '../../shared/utils/string.js'
import { apiError } from '../middleware/error.js'
import { uuidParamGuard } from '../middleware/uuid-param.js'
import {
  getLiveSessionOr404,
  guardSessionNotBusy,
  guardSessionNotStarting,
  hasBusySession,
  resolveAgentCwd,
  workflowRunIdFor,
} from '../runtime/session-guards.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'
import { getProjectOr404 } from '../util/project-guard.js'
import { resolveSessionScope } from '../util/session-scope.js'

/** 会话资源本体 404 的中文口径文案：uuid 参数守卫与 GET/messages/llm-details
 *  等端点共用；DELETE 的 softDeleteSession、fork 的「源会话不存在」形态与
 *  rebind 失败分支此前各自手抄英文 'Session not found'，属同资源双口径漂移，
 * 已对齐到同一常量。todo/permissions 路由守卫会话资源 404 时引用同一导出。 */
export const SESSION_NOT_FOUND_MESSAGE = '会话不存在或已删除'

function createSessionRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  // 会话导入：GET /:id/export 的逆操作（数据备份/迁移闭环）。
  // 消息/归档重新生成 id（保留内容与时间戳），同库复制、重复导入均安全。
  // 绑定 projectId 后立即出现在对应项目视图。
  // P1-2：projectId 必填——无归属会话在任何项目视图都不可见，导入即孤儿。
  app.post('/import', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    if (body.version !== 1 || !body.session || !Array.isArray(body.messages)) {
      return apiError(
        c,
        400,
        'INVALID_EXPORT',
        '无效的会话导出 JSON：需要 version/session/messages 字段',
      )
    }
    const srcSession = body.session as { title?: unknown; parentId?: unknown; metadata?: unknown }
    // P3：导入体积上限——导出文件可任意大，无上限的数组会让服务端
    // 逐条插入时 OOM/长事务。上限按合理会话规模取 20 倍余量。
    const MAX_IMPORT_MESSAGES = 20000
    const MAX_IMPORT_ARCHIVES = 2000
    if (body.messages.length > MAX_IMPORT_MESSAGES) {
      return apiError(
        c,
        400,
        'IMPORT_TOO_LARGE',
        `导入消息数 ${body.messages.length} 超过上限 ${MAX_IMPORT_MESSAGES}`,
      )
    }
    if (Array.isArray(body.archives) && body.archives.length > MAX_IMPORT_ARCHIVES) {
      return apiError(
        c,
        400,
        'IMPORT_TOO_LARGE',
        `导入归档数 ${body.archives.length} 超过上限 ${MAX_IMPORT_ARCHIVES}`,
      )
    }
    const projectId = typeof body.projectId === 'string' && body.projectId ? body.projectId : ''
    if (!projectId) {
      return apiError(c, 400, 'PROJECT_REQUIRED', '导入会话必须指定目标项目（projectId）')
    }
    const target = await getProjectOr404(ctx.db, c, projectId, '目标项目不存在')
    if (!target.ok) return target.response
    const title =
      typeof srcSession.title === 'string' && srcSession.title ? srcSession.title : '导入的会话'
    // P0：权限态仅当调用方显式确认（importPermissions=true，body 字段）时随迁。
    // 默认剥离——用户在导出会话中建立的授权信任不应跨机器静默生效。
    const importPermissions = body.importPermissions === true
    const metadata: Record<string, unknown> = {}
    if (importPermissions) {
      Object.assign(metadata, sanitizePermissionMetadata(srcSession.metadata))
    }
    // P2：携带用量 segments（会话信息面板/徽标显示历史成本与 token）。
    // 与权限态不同，segments 是纯统计数据无安全含义，默认随迁。
    // 宽松校验形状：非法调用静默丢弃，不阻塞导入。
    // P0-1：导入的调用从未对本机 API key 计费——剥离 calls[].id 使
    // backfillUsageEvents 自然跳过它们（要求 id 非空），成本账本保持
    // 「本机真实消费」语义；cost/usage 字段保留，展示继承成本不受影响。
    // P2-7：calls 按导入消息时间窗裁剪——导出后原会话新增的调用不属于本副本。
    const importedMsgs = body.messages as Array<{ createdAt?: unknown }>
    let maxMsgTs = 0
    for (const m of importedMsgs) {
      const raw = m?.createdAt
      const ts = typeof raw === 'number' || typeof raw === 'string' ? parseTimestampMs(raw) : null
      if (ts !== null && ts > 0 && ts > maxMsgTs) maxMsgTs = ts
    }
    const srcMetaAny = srcSession.metadata as { segments?: unknown } | undefined
    if (maxMsgTs > 0 && Array.isArray(srcMetaAny?.segments)) {
      metadata.segments = srcMetaAny.segments
        .filter(
          (seg): seg is Record<string, unknown> =>
            !!seg &&
            typeof seg === 'object' &&
            !Array.isArray(seg) &&
            typeof (seg as { provider?: unknown }).provider === 'string' &&
            typeof (seg as { model?: unknown }).model === 'string' &&
            Array.isArray((seg as { calls?: unknown }).calls),
        )
        .map((seg) => ({
          ...seg,
          calls: (seg.calls as Array<Record<string, unknown>>)
            .filter((c) => {
              const ts = c?.timestamp
              return typeof ts === 'number' && ts > 0 && ts <= maxMsgTs
            })
            .map(({ id: _stripped, ...rest }) => rest),
        }))
    }
    // P2：导出含分支树结构（parentId），导入为独立根会话——告知前端提示扁平化。
    const flattened = typeof srcSession.parentId === 'string' && srcSession.parentId.length > 0
    const result = await importSessionData(ctx.db, {
      title,
      projectId,
      messages: body.messages as Parameters<typeof importSessionData>[1]['messages'],
      archives: Array.isArray(body.archives)
        ? (body.archives as Parameters<typeof importSessionData>[1]['archives'])
        : [],
      metadata,
    })
    return c.json({ ok: true, ...result, flattened, permissionsMigrated: importPermissions })
  })

  // 创建会话
  app.post('/', async (c) => {
    // 畸形 JSON / null / 非对象 body → 400（此前 null body 在 body.title 处 500）。
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    // 非字符串字段（数字 title/directory/projectId）此前经 as 断言进 fromDirectory/
    // createSession：path.resolve 与 text 列参数对非字符串抛错 → 500。按缺省处理。
    const title = typeof body.title === 'string' ? body.title : 'New Session'
    const directory = typeof body.directory === 'string' ? body.directory : undefined
    const explicitProjectId = typeof body.projectId === 'string' ? body.projectId : undefined
    // CLI 客户端模式：白名单化来源/临时标记（'workflow' 等由服务端自建）——
    // source='cli' 用于展示；agentType='print' 参与 30 天临时清理，只对 CLI 会话
    // 开放（否则可造出「树里可见却被临时清理扫走」的会话）。worktreePath 是工具
    // 执行目录（与本地 print/acp 落盘 deps.cwd 同口径）：CLI 会话必填、须为绝对
    // 路径；非 CLI 会话的工作目录恒为项目 worktree，不接受该字段。
    const source = body.source === 'cli' ? 'cli' : undefined
    const agentType = source === 'cli' && body.agentType === 'print' ? 'print' : undefined
    const worktreePath =
      typeof body.worktreePath === 'string' && isAbsolute(body.worktreePath)
        ? body.worktreePath
        : undefined
    if (source !== 'cli' && body.worktreePath !== undefined) {
      return apiError(c, 400, 'BAD_REQUEST', 'worktreePath 仅 source=cli 会话可指定')
    }
    if (source === 'cli' && !worktreePath) {
      return apiError(
        c,
        400,
        'WORKTREE_PATH_REQUIRED',
        'CLI 会话必须指定工作目录 worktreePath（绝对路径）',
      )
    }
    let projectId: string | undefined
    if (directory) {
      const project = await fromDirectory(ctx.db, directory)
      projectId = project.id
    } else if (explicitProjectId) {
      projectId = explicitProjectId
    } else if (source === 'cli' && worktreePath) {
      // cwd 已注册为项目才绑定（与本地 getByDirectory 同口径）：CLI 不替用户注册
      // 项目——`cd ~ && c0de chat` 不得把 home 变成侧栏项目。未注册目录得到无归属
      // 会话：工具按 worktreePath 执行，项目绑定工具由 chat 路由剔除。
      projectId = (await getByDirectory(ctx.db, worktreePath))?.id
    }
    // P2 修复：web 会话 projectId 必填——无归属 web 会话在任何项目视图都不可见，
    // 且非删除孤儿无任何 UI 入口，API 直调会创建不可达会话。
    if (!projectId && source !== 'cli') {
      return apiError(
        c,
        400,
        'PROJECT_REQUIRED',
        '创建会话必须指定项目：传 directory（自动解析）或 projectId',
      )
    }
    // 显式 projectId 指向 sessions.projectId 外键：不存在的项目此前直接穿透
    // createSession 的 insert，PG 侧 FK violation（23503）击穿 500 并回显 SQL
    // 错误细节——先校验存在性，统一 404（与 kanban guardProject、import/rebind
    // 的目标项目校验同口径）。directory 路径经 fromDirectory 自动 upsert，恒有效。
    if (explicitProjectId) {
      const target = await getProjectOr404(ctx.db, c, explicitProjectId, '目标项目不存在')
      if (!target.ok) return target.response
    }
    const session = await createSession(
      ctx.db,
      title,
      projectId,
      agentType,
      source,
      undefined,
      worktreePath,
      undefined,
      ctx.hookRunner,
    )
    return c.json(session, 201)
  })

  // 列出会话
  app.get('/', async (c) => {
    const projectId = c.req.query('projectId')
    // CLI 客户端模式需要与本地 `c0de sessions list` 同集合（含 CLI 来源的
    // print/workflow 会话）；Web 树口径仍是默认（webVisibleSessionCondition）。
    const all = c.req.query('all') === '1' || c.req.query('all') === 'true'
    if (all) {
      const sessions = await listAllSessions(ctx.db)
      return c.json(projectId ? sessions.filter((s) => s.projectId === projectId) : sessions)
    }
    const sessions = projectId
      ? await listSessionsByProject(ctx.db, projectId)
      : await listSessions(ctx.db)
    return c.json(sessions)
  })

  // 会话树
  app.get('/tree', async (c) => {
    const tree = await getTree(ctx.db)
    return c.json(tree)
  })

  // 跨会话搜索（P2-6）：标题 + 消息内容匹配；?q= 关键词，?projectId= 限定项目。
  // P3：?includeDeleted=1 搜索回收站（配合回收站搜索框）。
  // 注册在 /:id 之前避免被参数路由吞掉。
  app.get('/search', async (c) => {
    const q = c.req.query('q') ?? ''
    const projectId = c.req.query('projectId')
    const includeDeleted =
      c.req.query('includeDeleted') === '1' || c.req.query('includeDeleted') === 'true'
    if (!q.trim()) return c.json({ results: [] })
    const results = await searchSessions(ctx.db, q, projectId, { includeDeleted })
    return c.json({ results })
  })

  // 回收站：已软删除的会话列表（必须注册在 /:id 之前，避免被参数路由吞掉）。
  // ?projectId= 过滤本项目（P1-7：回收站此前全库共享，跨项目可见可清空）。
  // ?orphan=1 → 仅列出未归属项目的已删会话（删除项目后 FK set null 导致的孤儿，F1）。
  // A3：孤儿列表查询不再自动标记「已看到」——标记改为用户展开分组时显式调用
  // POST /deleted/orphans/seen，避免打开任意项目回收站连带启动无关孤儿倒计时。
  app.get('/deleted', async (c) => {
    const projectId = c.req.query('projectId')
    if (c.req.query('orphan') === '1') {
      return c.json(await listOrphanDeletedSessions(ctx.db))
    }
    await touchTrashSeen(ctx.db, projectId ? { projectId } : {})
    return c.json(await listDeletedSessions(ctx.db, projectId))
  })

  // A3：孤儿条目计数（不标记 seen；分组折叠时展示「N 条」用）。
  app.get('/deleted/orphans/count', async (c) => {
    const orphans = await listOrphanDeletedSessions(ctx.db)
    return c.json({ count: orphans.length })
  })

  // A3：用户展开「未归属项目」分组时显式标记孤儿已看到（保留期自此刻起算）。
  app.post('/deleted/orphans/seen', async (c) => {
    const touched = await touchTrashSeen(ctx.db, { orphan: true })
    return c.json({ ok: true, touched })
  })

  // 清空回收站：物理删除所有软删除会话（不可恢复）。?projectId= 仅清空该项目。
  app.delete('/deleted', async (c) => {
    const projectId = c.req.query('projectId')
    const count = await emptyTrash(ctx.db, projectId)
    return c.json({ ok: true, deleted: count })
  })

  // 路径参数 id 是 sessions.id（uuid 列）：非 UUID 直接 404（守卫语义收敛到
  // middleware/uuid-param.ts）。必须注册在上方全部静态路径（/import、/tree、
  // /search、/deleted*）之后：Hono 按注册序分派，静态路由先命中即返回，
  // 不会被本守卫拦截。
  const guardSessionId = uuidParamGuard('id', 'NOT_FOUND', SESSION_NOT_FOUND_MESSAGE)
  app.use('/:id', guardSessionId)
  app.use('/:id/*', guardSessionId)

  // 获取会话详情
  app.get('/:id', async (c) => {
    const live = await getLiveSessionOr404(ctx, c, c.req.param('id'), {
      notFoundMessage: SESSION_NOT_FOUND_MESSAGE,
    })
    if (!live.ok) return live.response
    return c.json(live.session)
  })

  // P2-5：会话重命名（此前标题只能由 LLM 自动生成，用户无法修改）
  app.patch('/:id', async (c) => {
    const id = c.req.param('id')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const title = typeof parsed.body.title === 'string' ? parsed.body.title.trim() : ''
    if (!title) return apiError(c, 400, 'BAD_REQUEST', 'title is required')
    if (title.length > 120) {
      return apiError(c, 400, 'BAD_REQUEST', 'title must be at most 120 characters')
    }
    // P3 口径统一：回收站会话不可改名（与 GET /:id、/messages 的 404 语义一致）。
    const live = await getLiveSessionOr404(ctx, c, id)
    if (!live.ok) return live.response
    await updateSessionTitle(ctx.db, id, title)
    return c.json({ ok: true, title })
  })

  // 分支会话：未指定 messageIndex 时默认在最新一条消息处分叉（fork=完整副本语义）
  app.post('/:id/fork', async (c) => {
    const id = c.req.param('id')
    // P3：回收站会话不可分支——与 GET /:id、PATCH /:id 的 404 口径一致，
    // 否则 API 直调 fork 已删除会话即可复活其内容、绕过回收站语义。
    const existing = await getLiveSessionOr404(ctx, c, id)
    if (!existing.ok) return existing.response
    // P3：fork 复制消息树，与正在写库的活跃 run 存在竞态——先拒绝。
    // 守卫与斜杠 /fork 同口径（guardSessionNotBusy → hasBusySession）：此前只查
    // get()，漏 tryAcquire→register 占位窗口与工作流运行期。
    const busy = guardSessionNotBusy(ctx, c, id, '分支')
    if (busy) return busy
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const rawIndex = parsed.body.messageIndex
    let messageIndex =
      typeof rawIndex === 'number' && Number.isFinite(rawIndex) ? rawIndex : undefined
    if (messageIndex === undefined || !Number.isFinite(messageIndex)) {
      const messages = await getMessages(ctx.db, id)
      if (messages.length === 0) {
        return apiError(c, 400, 'EMPTY_SESSION', '空会话无法分支')
      }
      messageIndex = messages.length - 1
    }
    try {
      const forked = await forkSession(ctx.db, id, messageIndex, ctx.hookRunner)
      return c.json(forked, 201)
    } catch (error) {
      // 分支点越界是客户端索引/分页 bug → 400 并透出明确语义；归 404 会误导排查
      if (error instanceof BranchPointOutOfRangeError) {
        return apiError(c, 400, 'BRANCH_POINT_OUT_OF_RANGE', error.message)
      }
      // 只有「源会话不存在」形态（forkSession 的 Session not found）映射 404；
      // 其余（事务失败、创建后校验等内部错误）如实 500——此前一律折叠成 404
      // 会吞掉 DB 故障，误导排查方向。
      const message = errorMessage(error)
      if (message.startsWith('Session not found')) {
        return apiError(c, 404, 'NOT_FOUND', SESSION_NOT_FOUND_MESSAGE)
      }
      return apiError(c, 500, 'FORK_FAILED', message)
    }
  })

  // 删除会话（软删除：级联其 fork 后代进入回收站，60 天后物理清除）。
  // P2 修复：删除运行中的会话前先中止其活跃 run（含子 agent）——
  // 否则 run 继续向已删除会话写入消息，用户以为已删除而 agent 仍在执行。
  // P1 工作流路由：发起会话有进行中的工作流时一并中止 workflow run
  //（此前仅中止会话自身 run + 子 agent，工作流继续后台执行且 busy 映射悬挂）。
  app.delete('/:id', async (c) => {
    const id = c.req.param('id')
    // starting 占位无法 abort（尚无 run）——删除会让随后 register 的 run 写入
    // 已软删除会话。与控制端点同口径：占位期 409，稍后重试。
    const starting = guardSessionNotStarting(ctx, c, id)
    if (starting) return starting
    const busyWorkflowId = workflowRunIdFor(ctx, id)
    if (busyWorkflowId) {
      ctx.agentManager.abortCascade(busyWorkflowId)
    }
    ctx.agentManager.abortCascade(id)
    const ok = await softDeleteSession(ctx.db, id)
    if (!ok) return apiError(c, 404, 'NOT_FOUND', SESSION_NOT_FOUND_MESSAGE)
    return c.body(null, 204)
  })

  // 彻底删除回收站会话（不可恢复）：会话 + 全部后代物理清除
  app.delete('/:id/forever', async (c) => {
    let count: number
    try {
      count = await permanentlyDeleteSession(ctx.db, c.req.param('id'))
    } catch {
      return apiError(c, 404, 'NOT_FOUND', '会话不存在或不在回收站')
    }
    if (count === 0) return apiError(c, 404, 'NOT_FOUND', '会话不存在或不在回收站')
    return c.json({ ok: true, deleted: count })
  })

  // P3-9：物理删除真空会话（无消息且无子会话）——首条消息发送失败后的前端
  // 清理路径。此前走 DELETE /:id 软删除，空壳进回收站污染列表；非空会话 409，
  // 物理删除不绕过回收站语义。
  app.delete('/:id/empty', async (c) => {
    const ok = await purgeEmptySession(ctx.db, c.req.param('id'))
    if (!ok) {
      return apiError(c, 409, 'SESSION_NOT_EMPTY', '会话不存在或非空（请使用常规删除，移入回收站）')
    }
    return c.json({ ok: true })
  })

  // 会话归档列表（compaction/squash/shake/clear 的原始内容）；?q= 搜索归档文本
  app.get('/:id/archives', async (c) => {
    const id = c.req.param('id')
    // 历史口径：归档查询不拒绝回收站会话（requireLive: false 显式声明）。
    const live = await getLiveSessionOr404(ctx, c, id, { requireLive: false })
    if (!live.ok) return live.response
    const q = c.req.query('q')
    const archives = await listArchives(ctx.db, id, q)
    return c.json({ archives })
  })

  // 会话导出：元数据 + 消息 + 全部归档（JSON 下载，数据可迁移）
  app.get('/:id/export', async (c) => {
    const id = c.req.param('id')
    // P3 口径统一：回收站会话不可导出——与 GET /:id、PATCH /:id、/messages、
    // /llm-details 的 404 语义一致。回收站内容经「恢复」后即可导出。
    const live = await getLiveSessionOr404(ctx, c, id)
    if (!live.ok) return live.response
    const session = live.session
    const messages = await getMessages(ctx.db, id)
    const archives = await listArchives(ctx.db, id)
    // P2-6：归档的 fileSnapshots 含被压缩进上下文的文件内容——导出 JSON 常被
    // 分享/迁移，默认剥离（隐私优先）；显式 ?includeSnapshots=1 才携带。
    const includeSnapshots = c.req.query('includeSnapshots') === '1'
    // P2-1：权限态（permissionMode/alwaysAllow）与 fileSnapshots 同口径默认剥离。
    // 导出 JSON 被分享时不应携带用户的工具授权白名单结构；显式
    // ?includePermissions=1 才保留（配合导入侧 importPermissions=true 完成
    // 同机备份/迁移的权限态闭环——两开关对称）。
    const includePermissions = c.req.query('includePermissions') === '1'
    const exportSession = includePermissions
      ? session
      : {
          ...session,
          metadata: (() => {
            const m = { ...((session.metadata ?? {}) as Record<string, unknown>) }
            delete m.permissionMode
            delete m.alwaysAllow
            return m
          })(),
        }
    return c.json({
      version: 1,
      exportedAt: new Date().toISOString(),
      session: exportSession,
      messages,
      archives: includeSnapshots
        ? archives
        : archives.map((a) => ({ ...a, fileSnapshots: undefined })),
    })
  })

  // 恢复会话（从回收站还原；仅还原该会话本身）。
  // P1 可达性修复：会话所属项目已被删除时（FK set null），按 worktreePath 重建
  // 项目记录并重新归属——否则恢复成功但会话不属于任何项目视图，UI 不可达。
  // P1-2：body.projectId 提供时（当前项目视图），目录失效无法重建归属的孤儿
  // 会话直接归属到该请求项目，恢复即可达。
  // P1-3：静默重建项目改为明示——响应带 recreatedProject（重建的项目信息），
  // 前端据此展示「已重新创建项目 X」；同时支持 restoreMode='current-project'
  // 显式跳过重建、直接归属到请求项目（用户在确认框中二选一）。
  app.post('/:id/restore', async (c) => {
    const id = c.req.param('id')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    const requestProjectId =
      typeof body.projectId === 'string' && body.projectId ? body.projectId : undefined
    const preferCurrentProject = body.restoreMode === 'current-project'
    const result = await restoreSessionCore(ctx.db, id)
    if (!result.restored) return apiError(c, 404, 'NOT_FOUND', '会话不存在或未删除')
    const session = await getSession(ctx.db, id)
    // P2-2：归属决策树（目录重建/orphaned 回落/反查/连带收养）收敛在
    // resolveRestoreOwnership（CLI sessions restore 同源），此处只做 HTTP 响应
    // 字段映射。preferCurrentProject 跳过目录自动重建；requestProjectId 是
    // 目录失效时的回落归属（两者均为 server 特有的产品差异）。
    const ownership = await resolveRestoreOwnership(ctx.db, result.restoredIds, session, {
      fallbackProjectId: requestProjectId,
      skipRebuild: preferCurrentProject,
    })
    return c.json({
      ok: true,
      rebound: ownership.status === 'rebuilt' || ownership.status === 'assigned',
      orphaned: ownership.status === 'unowned',
      recreatedProject:
        ownership.status === 'rebuilt'
          ? { id: ownership.project.id, name: ownership.project.name }
          : null,
      restoredAncestorCount: result.restoredAncestorCount,
      crossedBatchAncestor: result.crossedBatchAncestor,
      // A2：批次不同的已删后代滞留在回收站，显式告知数量供前端提示单独恢复。
      leftBehindDescendantCount: result.leftBehindDescendantCount,
      // P2-2：连带还原且一并归属到本次恢复项目的会话数量（不含目标会话）。
      adoptedCount: ownership.adoptedCount,
    })
  })

  // 会话归属变更（P1-2）：孤儿会话归属到指定项目，恢复后即可达。
  app.post('/:id/rebind', async (c) => {
    const id = c.req.param('id')
    // P3 口径统一：归属变更与 fork/compact/shake 同用 busy 守卫——
    // 活跃 run 的 cwd 在启动时解析，rebind 会改变后续轮次的工作目录语义。
    const busy = guardSessionNotBusy(ctx, c, id, '更改归属')
    if (busy) return busy
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const projectId =
      typeof parsed.body.projectId === 'string' && parsed.body.projectId
        ? parsed.body.projectId
        : ''
    if (!projectId) return apiError(c, 400, 'PROJECT_REQUIRED', 'projectId is required')
    const target = await getProjectOr404(ctx.db, c, projectId, '目标项目不存在')
    if (!target.ok) return target.response
    const project = target.project
    const ok = await rebindSession(ctx.db, id, project)
    if (!ok) return apiError(c, 404, 'NOT_FOUND', SESSION_NOT_FOUND_MESSAGE)
    return c.json({ ok: true, projectId: project.id })
  })

  // 获取消息列表（含 steering 条目：P0 追加指令持久化后需在时间线可见）
  app.get('/:id/messages', async (c) => {
    const id = c.req.param('id')
    const live = await getLiveSessionOr404(ctx, c, id, {
      notFoundMessage: SESSION_NOT_FOUND_MESSAGE,
    })
    if (!live.ok) return live.response
    const [messages, steering] = await Promise.all([
      getMessages(ctx.db, id),
      getSteeringAsMessages(ctx.db, id),
    ])
    if (steering.length === 0) return c.json(messages)
    // 按 createdAt 交错合并（steering 与消息时间序一致）
    return c.json([...messages, ...steering].sort((a, b) => a.createdAt - b.createdAt))
  })

  // 获取 LLM 调用分段（段首快照 + 段内轻量 calls）：优先取活跃 run 的内存记录（实时），回退 DB 持久化
  app.get('/:id/llm-details', async (c) => {
    const run = ctx.agentManager.get(c.req.param('id'))
    if (run) return c.json(run.state.segments)
    // P3 口径统一：回收站会话的持久化分段不再下发（会话本身已 404）。
    const live = await getLiveSessionOr404(ctx, c, c.req.param('id'), {
      notFoundMessage: SESSION_NOT_FOUND_MESSAGE,
    })
    if (!live.ok) return live.response
    const persisted = await getLLMSegments(ctx.db, c.req.param('id'))
    return c.json(persisted)
  })

  /** 会话级 summarizer 组装骨架（POST /:id/compact 与 assist side-turn 此前
   *  两处逐字同构，收敛为单点）：会话级配置/注册表按会话 cwd 解析（cwd 解析
   *  失败回退服务级配置——压缩/辅助优于报错），绑定项目的会话按 projectId
   *  复用项目级注册表缓存；provider/model 取会话最后一段 LLM 调用，无分段时
   *  回退会话级默认值。返回 sessionConfig 供调用方读会话级参数（compact 的
   *  keepRecentTokens）。files.ts git-commit 是变体（commitModel 优先级不同），
   *  刻意不并入。 */
  const resolveSessionSummarizer = async (
    session: Session,
    opts?: { maxTokens?: number; signal?: AbortSignal; domain?: 'compaction' | 'assist' },
  ): Promise<{ summarizer: Summarizer; sessionConfig: Config }> => {
    let sessionConfig = ctx.config
    let sessionRegistry = ctx.llmRegistry
    try {
      const sessionCwd = await resolveAgentCwd(ctx, session)
      const resolved = resolveSessionScope(ctx, {
        cwd: sessionCwd,
        registryKey: session.projectId ?? undefined,
        buildWithoutKey: true,
      })
      sessionConfig = resolved.config
      sessionRegistry = resolved.registry
    } catch {
      // cwd 解析失败不阻塞：回退服务级配置（压缩/辅助优于报错）
    }
    const segs = await getLLMSegments(ctx.db, session.id)
    const lastSeg = segs[segs.length - 1]
    const provider = lastSeg?.provider ?? sessionConfig.defaultProvider
    const model = lastSeg?.model ?? sessionConfig.defaultModel
    // createSummarizer + fallback 接线收敛在 createSummarizerWithFallback
    //（opts 透传 assist 的 maxTokens/signal，compact 不传）。
    // domain 只进日志（账本无 kind 列）；其余 opts 原样透传。
    const { domain, ...summarizerOpts } = opts ?? {}
    const onUsage = createLlmUsageListener({
      db: ctx.db,
      sessionId: session.id,
      projectId: session.projectId ?? null,
      registry: sessionRegistry,
      domain: domain ?? 'compaction',
    })
    const summarizer = createSummarizerWithFallback(
      sessionRegistry,
      sessionConfig,
      provider,
      model,
      { ...summarizerOpts, ...(onUsage ? { onUsage } : {}) },
    )
    return { summarizer, sessionConfig }
  }

  // 手动触发会话压缩（段切换确认弹窗「顺便压缩」调用）。用末段的 provider/model 构建摘要器。
  // P1 多项目：keepRecentTokens 按会话项目配置解析（此前用启动目录配置）。
  app.post('/:id/compact', async (c) => {
    const id = c.req.param('id')
    // P2-5 修复：守卫收敛 busy 守卫（与斜杠 /compact、REST fork 同口径）——
    // 此前只查 get()，漏 tryAcquire→register 占位窗口与工作流运行期两态。
    const busy = guardSessionNotBusy(ctx, c, id, '压缩')
    if (busy) return busy
    // 历史口径：压缩不拒绝回收站会话（requireLive: false 显式声明）。
    const live = await getLiveSessionOr404(ctx, c, id, { requireLive: false })
    if (!live.ok) return live.response
    const { summarizer, sessionConfig } = await resolveSessionSummarizer(live.session)
    try {
      const result = await compactSession(ctx.db, id, summarizer, {
        keepRecentTokens: sessionConfig.compaction.keepRecentTokens,
      })
      return c.json(result)
    } catch (e) {
      // 刻意的固定 fallback（非 errorMessage 骨架）：非 Error 抛出物没有可用
      // message，此处钉死 'Compaction failed' 与错误码文案一致，勿改成 String(e)。
      return apiError(
        c,
        500,
        'COMPACTION_FAILED',
        e instanceof Error ? e.message : 'Compaction failed',
      )
    }
  })

  /** 「lastRun 断言 running/paused 但无活跃 run」判定（GET /:id/status 与 assist
   *  settled 守卫共用）：此刻 agent 内存态已丢失（服务重启/热更新中断），status
   *  端点按 interrupted 展示，assist 拒绝 side-turn。busy 判定的另两条件（活跃
   *  run / 工作流运行期）两处返回形态不同（run status 对象 vs 409 RUN_ACTIVE），
   *  不强行合并成谓词。 */
  const isInterruptedLastRun = (status: string | undefined): boolean =>
    status === 'running' || status === 'paused'

  // 获取会话状态：内存有活跃 run → 返回其 status；否则查 DB lastRun。
  // P1 工作流路由：发起会话在 workflowBusyBySession 中时状态取实际 workflow run
  //（此前工作流运行期间状态栏显示 idle）。
  // lastRun.status='running' 且无活跃 run → 服务重启被中断。
  // lastRun.status='paused' 但无活跃 run（热更新/重启后 run 状态未迁移）→ 同样按中断处理：
  // agent 内存态已丢失，resume 端点无法恢复，唯一可行路径是重发上一条消息。
  app.get('/:id/status', async (c) => {
    const busyWorkflowId = workflowRunIdFor(ctx, c.req.param('id'))
    if (busyWorkflowId) {
      const wfRun = ctx.agentManager.get(busyWorkflowId)
      if (wfRun) return c.json(wfRun.state.status)
    }
    const run = ctx.agentManager.get(c.req.param('id'))
    if (run) return c.json(run.state.status)
    const session = await getSession(ctx.db, c.req.param('id'))
    if (isInterruptedLastRun(session?.metadata.lastRun?.status)) {
      return c.json({ _tag: 'interrupted' })
    }
    return c.json({ _tag: 'idle' })
  })

  // ── 交互辅助（assist.*，oh-my-pi composer-prediction / idle-recap 口径迁移）──
  // 预测与回顾共享同一套 side-turn 接线：settled 守卫（/:id/status 同口径——
  // 活跃 run / 工作流 / lastRun running|paused 一律拒绝，运行中的会话没有
  // 「下一步」可言）+ 最近消息裁剪 + createSummarizerWithFallback（compaction
  // 同款通道，provider/model 取会话最后一段）。两者都是显式计费请求，入口
  // 各自检查 config.assist.* 开关（默认关）。

  /** assist side-turn 公共前置：未启用/会话不存在/未 settled/无对话时返回
   *  可直接 return 的 Response；否则返回 live session（runAssistTurn/recap
   *  复用，不再二次 getSession）与裁剪好的对话视图。settled 守卫与
   *  GET /:id/status 同口径：活跃 run/工作流运行期走 hasBusySession 单点
   *  （'starting' 占位历史不拦 assist，维持原口径），lastRun 断态走
   *  isInterruptedLastRun。 */
  const assistPrereq = async (
    c: Context,
    id: string,
    feature: 'prediction' | 'recap',
  ): Promise<
    | { ok: true; session: Session; transcript: string; lastMessageId: string }
    | { ok: false; response: Response }
  > => {
    const assist = ctx.config.assist
    const enabled = feature === 'prediction' ? assist?.predictionEnabled : assist?.recapEnabled
    if (!enabled) return { ok: false, response: apiError(c, 404, 'NOT_FOUND', 'Feature disabled') }
    const busy = hasBusySession(ctx, id)
    if (busy === 'run' || busy === 'workflow') {
      return { ok: false, response: apiError(c, 409, 'RUN_ACTIVE', 'Session has an active run') }
    }
    const live = await getLiveSessionOr404(ctx, c, id)
    if (!live.ok) return { ok: false, response: live.response }
    const { session } = live
    if (isInterruptedLastRun(session.metadata.lastRun?.status)) {
      return { ok: false, response: apiError(c, 409, 'RUN_ACTIVE', 'Session has an active run') }
    }
    const messages = await getMessages(ctx.db, id)
    const transcript = recentTranscript(messages)
    const last = messages[messages.length - 1]
    if (!transcript || !last) {
      return { ok: false, response: apiError(c, 409, 'EMPTY_SESSION', 'Session has no messages') }
    }
    return { ok: true, session, transcript, lastMessageId: last.id }
  }

  /** assist side-turn 的模型调用：summarizer 组装走 resolveSessionSummarizer
   *  单点（compaction 同款骨架 + 限时）。session 由 assistPrereq 透传——
   *  此处此前重复 getSession 且 !session 分支不可达（prereq 已守卫过存在性）。 */
  const runAssistTurn = async (session: Session, prompt: string): Promise<string> => {
    const { summarizer } = await resolveSessionSummarizer(session, {
      maxTokens: ASSIST_MAX_TOKENS,
      signal: AbortSignal.timeout(ASSIST_DEADLINE_MS),
      domain: 'assist',
    })
    return summarizer(prompt)
  }

  // 预测用户下一条消息：Web 空输入框的 ghost 文本来源。
  app.post('/:id/predict-prompt', async (c) => {
    const id = c.req.param('id')
    const prereq = await assistPrereq(c, id, 'prediction')
    if (!prereq.ok) return prereq.response
    try {
      const reply = await runAssistTurn(prereq.session, buildPredictionPrompt(prereq.transcript))
      return c.json({ prediction: sanitizePrediction(reply) })
    } catch {
      // 预测失败静默为 null：ghost 文本是纯增强，不值得打断用户。
      return c.json({ prediction: null })
    }
  })

  // 离场回顾：按最后一条消息幂等（metadata.lastRecap 缓存命中不重算）。
  app.get('/:id/recap', async (c) => {
    const id = c.req.param('id')
    const prereq = await assistPrereq(c, id, 'recap')
    if (!prereq.ok) return prereq.response
    // prereq 已带 live session（守卫过存在性），lastRecap 缓存判定不再二次 getSession。
    const cached = prereq.session.metadata.lastRecap
    if (cached && cached.anchorId === prereq.lastMessageId) {
      return c.json({ recap: cached.text, cached: true })
    }
    try {
      const reply = await runAssistTurn(prereq.session, buildRecapPrompt(prereq.transcript))
      const recap = sanitizeRecap(reply)
      if (recap) {
        // 缓存写入失败不影响返回（下一次请求重算即可）。
        await updateSessionMetadata(ctx.db, id, (meta) => {
          meta.lastRecap = { anchorId: prereq.lastMessageId, text: recap, createdAt: Date.now() }
          return meta
        })
      }
      return c.json({ recap, cached: false })
    } catch (e) {
      return apiError(c, 500, 'RECAP_FAILED', e instanceof Error ? e.message : 'Recap failed')
    }
  })

  // shake preview：返回可 shake 的区域列表
  app.post('/:id/shake/preview', async (c) => {
    const id = c.req.param('id')
    // 历史口径：shake 预览不拒绝回收站会话（requireLive: false 显式声明）。
    const live = await getLiveSessionOr404(ctx, c, id, { requireLive: false })
    if (!live.ok) return live.response
    const messages = await getMessages(ctx.db, id)
    // Manual shake: show ALL candidates (protectTokens=0, minSavings=0).
    // toRegionViews still marks isAfterProtectWindow using the real config.
    const manualConfig = { ...DEFAULT_SHAKE_CONFIG, protectTokens: 0, minSavings: 0 }
    const regions = collectShakeRegions(messages, manualConfig)
    const views = toRegionViews(regions, DEFAULT_SHAKE_CONFIG, messages)
    return c.json({ regions: views })
  })

  // shake apply：归档原始内容 + 原位替换
  app.post('/:id/shake/apply', async (c) => {
    const id = c.req.param('id')
    // P2-5 修复：守卫收敛 busy 守卫（与 compact/fork 同口径），
    // 补 starting 占位与工作流运行期两态。（verb 前导空格保留历史文案。）
    const busy = guardSessionNotBusy(ctx, c, id, ' Shake')
    if (busy) return busy
    // 历史口径：shake 应用不拒绝回收站会话（requireLive: false 显式声明）。
    const live = await getLiveSessionOr404(ctx, c, id, { requireLive: false })
    if (!live.ok) return live.response

    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    // regionIds 非数组（字符串等）会让后续 .filter 抛 TypeError 500——
    // 显式 400（与 regionIds 不匹配同口径）。
    if (body.regionIds !== undefined && !Array.isArray(body.regionIds)) {
      return apiError(c, 400, 'INVALID_REGIONS', 'regionIds 必须是数组')
    }
    const regionIds = (body.regionIds as string[] | undefined) ?? []

    const messages = await getMessages(ctx.db, id)
    const manualConfig = { ...DEFAULT_SHAKE_CONFIG, protectTokens: 0, minSavings: 0 }
    const regions = collectShakeRegions(messages, manualConfig)

    // 校验：所有 regionIds 必须命中当前 preview 结果（原子性）
    const availableIds = new Set(regions.map((r) => r.id))
    const unknownIds = regionIds.filter((rid) => !availableIds.has(rid))
    if (unknownIds.length > 0) {
      return apiError(c, 400, 'INVALID_REGIONS', '消息已变化，请重新预览')
    }

    const selectedSet = new Set(regionIds)
    const selected = regions.filter((r) => selectedSet.has(r.id))
    if (selected.length === 0) {
      return c.json({ shaken: 0, archiveId: '' })
    }

    const affectedIds = [...new Set(selected.map((r) => r.messageId))]
    const originalMessages = messages.filter((m) => affectedIds.includes(m.id))

    const archiveId = generateId()
    const totalTokens = selected.reduce((sum, r) => sum + r.tokens, 0)
    await archiveOriginalEntries(
      ctx.db,
      id,
      originalMessages,
      'shake',
      `Shaken ${selected.length} regions, saved ${totalTokens} tokens`,
      archiveId,
    )

    const shakenMessages = applyShakeRegions(messages, selected)

    // 就地改写受影响条目（此前「删除 + 原时间戳重插」）：重插的行落到物理末尾，
    // 时间戳并列的会话（fork 复制/跨机导入的历史数据）里被 shake 的早期消息会
    // 跳到时间线最后——内容替换不应改变条目位置。
    for (const msg of shakenMessages) {
      if (!affectedIds.includes(msg.id)) continue
      await updateEntryContent(ctx.db, msg.id, msg.content, estimateMessageTokens(msg.content))
    }

    return c.json({ shaken: selected.length, archiveId })
  })

  // 记录会话打开（更新 metadata.lastOpenedAt，用于会话列表按最近打开排序）
  app.post('/:id/open', async (c) => {
    const id = c.req.param('id')
    // P3 口径统一：不存在/回收站会话不再静默返回成功（与 GET /:id 404 一致）。
    const live = await getLiveSessionOr404(ctx, c, id, {
      notFoundMessage: SESSION_NOT_FOUND_MESSAGE,
    })
    if (!live.ok) return live.response
    await touchLastOpened(ctx.db, id)
    return c.json({ ok: true })
  })

  // 获取分支
  app.get('/:id/branches', async (c) => {
    const branches = await getBranches(ctx.db, c.req.param('id'))
    return c.json(branches)
  })

  return app
}

export { createSessionRoute }
