import type { Context } from 'hono'
import { Hono } from 'hono'
import {
  applyScopedPatch,
  collectConfigMigrationWarnings,
  collectUnknownConfigKeys,
  GLOBAL_ONLY_USAGE_KEYS,
  KNOWN_CONFIG_KEYS,
  loadConfigScopes,
  loadProjectRawScope,
  mergeConfig,
  projectGlobalOnlyUsageKeys,
  projectSecurityKeys,
  saveConfigScoped,
} from '../../core/config.js'
import { isValidProviderEntry } from '../../core/provider-registry.js'
import { containsSecrets } from '../../core/redact.js'
import { decryptSecret, encryptSecret, isEncryptedSecret } from '../../core/secret.js'
import { findGitRoot, refreshProjectFingerprintBestEffort } from '../../project/index.js'
import type { Config } from '../../shared/types/config.js'
import { errorMessage } from '../../shared/utils/string.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'
import { rebuildServerConfig } from '../util/config-sync.js'
import { readJsonObject } from '../util/json-body.js'
import { getProjectOr404 } from '../util/project-guard.js'
import { invalidateProjectRegistries } from '../util/session-scope.js'

function providerApiKeyWarnings(providers: Config['providers']): string[] {
  const warnings: string[] = []
  for (const entry of providers) {
    if (!isValidProviderEntry(entry)) continue
    const apiKey = entry.apiKey
    if (typeof apiKey !== 'string' || apiKey.length === 0 || !isEncryptedSecret(apiKey)) continue
    try {
      decryptSecret(apiKey)
    } catch {
      warnings.push(
        `provider "${(typeof entry.name === 'string' ? entry.name : '') || ''}" 的 apiKey 无法在本机解密（配置来自其他机器），请重新设置`,
      )
    }
  }
  return warnings
}

function projectConfigGitWarning(project: Partial<Config> | undefined, cwd: string): string | null {
  if (!project || !containsSecrets(project)) return null
  if (!findGitRoot(cwd)) return null
  return (
    '项目级配置（.c0de/config.json）含 API Key/Token 且位于 git 仓库内，' +
    '建议将 .c0de/ 加入 .gitignore，防止密钥被误提交。'
  )
}

async function resolveConfigDir(
  ctx: ServerContext,
  c: Context,
  projectId: string | undefined,
): Promise<{ dir: string; isProjectScoped: boolean } | Response> {
  if (projectId) {
    const target = await getProjectOr404(ctx.db, c, projectId)
    if (!target.ok) return target.response
    return { dir: target.project.worktree, isProjectScoped: true }
  }
  return { dir: ctx.cwd, isProjectScoped: false }
}

function createConfigRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  app.get('/', async (c) => {
    const projectId = c.req.query('projectId')
    const target = await resolveConfigDir(ctx, c, projectId)
    if (target instanceof Response) return target
    const scopes = loadConfigScopes(target.dir)
    const config = projectId ? mergeConfig(scopes.global, scopes.project) : ctx.config
    const unknownWarnings = [
      ...collectUnknownConfigKeys(scopes.global).map((k) => `全局配置含未知键 "${k}"，不会生效`),
      ...collectUnknownConfigKeys(scopes.project).map((k) => `项目配置含未知键 "${k}"，不会生效`),
    ]
    const strippedGlobalKeys = projectGlobalOnlyUsageKeys(target.dir)
    const globalBudgetWarnings = strippedGlobalKeys.map(
      (k) =>
        `项目配置含全局口径预算键 "${k}"，已忽略（该键仅在全局作用域生效，请改在全局配置设置）`,
    )
    const strippedSecurityKeys = projectSecurityKeys(target.dir)
    const securityWarnings =
      strippedSecurityKeys.length > 0
        ? [
            `项目配置含 security 键（${strippedSecurityKeys.join('、')}，服务端全局参数），已忽略——` +
              '请在设置页切换到「全局」作用域修改安全设置。',
          ]
        : []
    const budgetScopeWarnings: string[] = []
    const hasProjectBudget =
      (config.usage.monthlyBudgetUsd ?? 0) > 0 || (config.usage.monthlyTokenBudget ?? 0) > 0
    const hasGlobalBudget =
      (config.usage.globalMonthlyBudgetUsd ?? 0) > 0 ||
      (config.usage.globalMonthlyTokenBudget ?? 0) > 0
    if (hasProjectBudget && !hasGlobalBudget) {
      budgetScopeWarnings.push(
        '已设置项目预算但未设置全局预算：CLI（c0de chat）与未归属项目的调用不受任何预算护栏约束。' +
          '建议在设置页切换到「全局」作用域补充全局月度预算。',
      )
    }
    const migrationWarnings = [
      ...collectConfigMigrationWarnings('global', scopes.global),
      ...collectConfigMigrationWarnings('project', scopes.project),
    ]
    const providerWarnings: string[] = []
    if (config.providers.length === 0) {
      providerWarnings.push(
        '尚未配置任何 AI 服务（providers 为空）。请到「设置 → Provider」添加并测试连接，否则无法发起对话。',
      )
    }
    const projProviders = scopes.project?.providers
    const globalProviders = scopes.global?.providers
    if (
      Array.isArray(projProviders) &&
      projProviders.length === 0 &&
      Array.isArray(globalProviders) &&
      globalProviders.length > 0
    ) {
      providerWarnings.push(
        `项目配置的 providers 为空数组，会整体替换本机全局 providers（${globalProviders.length} 项），` +
          '导致无可用服务。请删除项目配置中的 providers 键，或在项目配置中显式填写服务。',
      )
    }
    return c.json({
      config,
      scopes: {
        global: scopes.global ?? null,
        project: scopes.project ?? null,
      },
      warnings: [
        ...providerApiKeyWarnings(config.providers),
        ...globalBudgetWarnings,
        ...securityWarnings,
        ...unknownWarnings,
        ...migrationWarnings,
        ...providerWarnings,
        ...budgetScopeWarnings,
      ],
      gitWarning: projectConfigGitWarning(loadProjectRawScope(target.dir), target.dir),
      projectDir: target.isProjectScoped ? target.dir : undefined,
    })
  })

  app.patch('/', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const body = parsed.body as Record<string, unknown> & {
      scope?: 'global' | 'project'
      projectId?: string
    }
    const scope = body.scope === 'global' ? 'global' : 'project'
    const { scope: _omit, projectId, ...patch } = body
    const unknown = collectUnknownConfigKeys(patch)
    if (unknown.length > 0) {
      return apiError(
        c,
        400,
        'UNKNOWN_CONFIG_KEYS',
        `未知配置键：${unknown.join(', ')}。有效顶层键：${[...KNOWN_CONFIG_KEYS].join(', ')}`,
      )
    }
    if (scope === 'project' && patch.security !== undefined) {
      return apiError(
        c,
        400,
        'SECURITY_IN_PROJECT_SCOPE',
        'security 是服务端全局参数，仅在全局作用域生效。请在设置页切换到「全局」作用域后再修改。',
      )
    }
    if (
      scope === 'project' &&
      typeof patch.usage === 'object' &&
      patch.usage !== null &&
      !Array.isArray(patch.usage)
    ) {
      const offending = GLOBAL_ONLY_USAGE_KEYS.filter(
        (k) => k in (patch.usage as Record<string, unknown>),
      )
      if (offending.length > 0) {
        return apiError(
          c,
          400,
          'GLOBAL_BUDGET_IN_PROJECT_SCOPE',
          `「${offending.join(' / ')}」是全局口径预算，仅在全局作用域生效。请在设置页切换到「全局」作用域后再修改。`,
        )
      }
    }
    if (Array.isArray(patch.providers)) {
      patch.providers = (patch.providers as unknown[]).map((entry) => {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry
        const p = entry as Record<string, unknown>
        return typeof p.apiKey === 'string' && p.apiKey.length > 0 && !isEncryptedSecret(p.apiKey)
          ? { ...p, apiKey: encryptSecret(p.apiKey) }
          : entry
      })
    }
    const target = await resolveConfigDir(ctx, c, projectId)
    if (target instanceof Response) return target
    const scopes = loadConfigScopes(target.dir)
    let nextScoped: Record<string, unknown>
    try {
      nextScoped =
        scope === 'global'
          ? applyScopedPatch(scopes.global ?? {}, patch)
          : applyScopedPatch(scopes.project ?? {}, patch)
    } catch (err) {
      return apiError(c, 400, 'INVALID_CONFIG_VALUE', errorMessage(err))
    }

    try {
      await saveConfigScoped(scope, target.dir, nextScoped)
    } catch (err) {
      return apiError(c, 500, 'CONFIG_SAVE_FAILED', `配置保存失败：${errorMessage(err)}`)
    }

    if (scope === 'project') {
      await refreshProjectFingerprintBestEffort(ctx.db, target.dir)
    }

    const isServerCwdProject = target.dir === ctx.cwd
    if (isServerCwdProject || scope === 'global') {
      await rebuildServerConfig(ctx)
    } else if (projectId) {
      invalidateProjectRegistries(ctx, projectId)
    }

    const freshScopes = loadConfigScopes(target.dir)
    const merged = mergeConfig(freshScopes.global, freshScopes.project)
    const permissionPatch =
      typeof patch.permission === 'object' &&
      patch.permission !== null &&
      !Array.isArray(patch.permission)
        ? (patch.permission as Record<string, unknown>)
        : null
    const permissionNeedsRestart =
      patch.permission === null ||
      (permissionPatch !== null &&
        ('timeoutMs' in permissionPatch || 'expireGraceMs' in permissionPatch))
    const needsRestart =
      (isServerCwdProject || scope === 'global') &&
      (patch.security !== undefined ||
        patch.update !== undefined ||
        patch.plugins !== undefined ||
        patch.mcpServers !== undefined ||
        permissionNeedsRestart)
    return c.json({
      config: merged,
      scopes: {
        global: freshScopes.global ?? null,
        project: freshScopes.project ?? null,
      },
      warnings: providerApiKeyWarnings(merged.providers),
      needsRestart,
      projectDir: target.isProjectScoped ? target.dir : undefined,
    })
  })

  return app
}

export { createConfigRoute }
