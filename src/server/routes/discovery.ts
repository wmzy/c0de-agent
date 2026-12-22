import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import { discoverProjectMCPFile } from '../../core/discovery/mcp.js'
import { discoverSkills } from '../../core/skills.js'
import { resolveCwdProjectTrusted } from '../../project/index.js'
import type { ServerContext } from '../types.js'
import { getProjectOr404 } from '../util/project-guard.js'

function createDiscoveryRoute(ctx: ServerContext) {
  const app = new Hono()

  app.get('/', async (c) => {
    const projectId = c.req.query('projectId')
    let cwd = ctx.cwd
    if (projectId) {
      const found = await getProjectOr404(ctx.db, c, projectId)
      if (!found.ok) return found.response
      cwd = found.project.worktree
    }
    const projectTrusted = await resolveCwdProjectTrusted(ctx.db, cwd)
    const skills = discoverSkills(cwd, { projectTrusted })
    const present = existsSync(join(cwd, '.mcp.json'))
    const externalServers = projectTrusted ? discoverProjectMCPFile(cwd) : []
    return c.json({
      cwd,
      projectTrusted,
      skills,
      mcpJson: {
        present,
        servers: externalServers,
      },
    })
  })

  return app
}

export { createDiscoveryRoute }
