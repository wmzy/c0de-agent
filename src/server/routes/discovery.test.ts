import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { fromDirectory, trustProject } from '../../project/project.js'
import { createServerContext } from '../context.js'
import { createDiscoveryRoute } from './discovery.js'

let dbHandle: DB
const prevConfigDir = process.env.C0DE_CONFIG_DIR
const dirs: string[] = []

beforeAll(async () => {
  dbHandle = await createTestDB()
})
afterAll(async () => {
  await dbHandle.close()
})
afterEach(async () => {
  await resetTestDB(dbHandle)
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  if (prevConfigDir === undefined) delete process.env.C0DE_CONFIG_DIR
  else process.env.C0DE_CONFIG_DIR = prevConfigDir
})

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function writeSkill(path: string): void {
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'SKILL.md'), '---\nname: discovered-skill\n---\n')
}

describe('discovery route', () => {
  it('returns discovered skills and .mcp.json servers only for trusted projects', async () => {
    const configDir = tmp('discovery-route-config-')
    process.env.C0DE_CONFIG_DIR = configDir
    const cwd = tmp('discovery-route-project-')
    writeSkill(join(cwd, '.claude', 'skills', 'alpha'))
    writeFileSync(
      join(cwd, '.mcp.json'),
      JSON.stringify({ mcpServers: { ext: { command: 'npx', args: ['-y', 'demo'] } } }),
    )
    const db = dbHandle
    const project = await fromDirectory(db, cwd)
    const projectId = project.id
    const ctx = createServerContext({ db, llmRegistry: {} as never, cwd })
    const app = createDiscoveryRoute(ctx)

    const untrusted = await app.request(`/?projectId=${projectId}`)
    expect(untrusted.status).toBe(200)
    const untrustedBody = (await untrusted.json()) as {
      projectTrusted: boolean
      skills: unknown[]
      mcpJson: { present: boolean; servers: unknown[] }
    }
    expect(untrustedBody.projectTrusted).toBe(false)
    expect(untrustedBody.skills).toEqual([])
    expect(untrustedBody.mcpJson).toEqual({ present: true, servers: [] })

    await trustProject(db, projectId)
    const trusted = await app.request(`/?projectId=${projectId}`)
    const trustedBody = (await trusted.json()) as {
      projectTrusted: boolean
      skills: Array<{ name: string; source: string }>
      mcpJson: { present: boolean; servers: Array<{ name: string; _source: string }> }
    }
    expect(trustedBody.projectTrusted).toBe(true)
    expect(trustedBody.skills).toEqual([{ name: 'discovered-skill', source: 'project:.claude' }])
    expect(trustedBody.mcpJson.servers).toEqual([
      {
        name: 'ext',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'demo'],
        _source: 'project:.mcp.json',
      },
    ])
  })
})
