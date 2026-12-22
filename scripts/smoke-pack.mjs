#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'pipe', encoding: 'utf8', ...opts })
  if (res.status !== 0) {
    const out = `${res.stdout ?? ''}${res.stderr ?? ''}`
    throw new Error(`${cmd} ${args.join(' ')} failed (exit ${res.status})\n${out.slice(-2000)}`)
  }
  return res.stdout ?? ''
}

function freePort() {
  return new Promise((resolveFn, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolveFn(port))
    })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  console.log('[smoke] building dist + dist-web')
  run('pnpm', ['build'])
  run('pnpm', ['build:web'])
  const tmp = mkdtempSync(join(tmpdir(), 'c0de-smoke-'))
  let child
  let log = ''
  try {
    const packOut = run('npm', ['pack', '--ignore-scripts', '--pack-destination', tmp])
    const tgz = readdirSync(tmp).find((f) => f.endsWith('.tgz'))
    if (!tgz) throw new Error(`npm pack produced no tarball: ${packOut}`)
    const appDir = join(tmp, 'app')
    mkdirSync(appDir, { recursive: true })
    writeFileSync(
      join(appDir, 'package.json'),
      JSON.stringify({ name: 'c0de-smoke', private: true }),
    )
    console.log('[smoke] installing tarball into temp project')
    run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', join(tmp, tgz)], {
      cwd: appDir,
    })
    const bin = join(
      appDir,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'c0de.cmd' : 'c0de',
    )
    if (!existsSync(bin)) throw new Error(`installed binary not found: ${bin}`)
    const port = await freePort()
    const dataDir = join(tmp, 'data')
    const configDir = join(tmp, 'config')
    child = spawn(bin, ['serve', '--port', String(port), '--host', '127.0.0.1'], {
      cwd: appDir,
      env: { ...process.env, C0DE_DB_DIR: dataDir, C0DE_CONFIG_DIR: configDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (d) => {
      log += d.toString()
    })
    child.stderr.on('data', (d) => {
      log += d.toString()
    })
    let exited = false
    child.on('exit', () => {
      exited = true
    })
    const base = `http://127.0.0.1:${port}`
    let health
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      if (exited) throw new Error(`serve exited before health check\n${log.slice(-2000)}`)
      try {
        const res = await fetch(`${base}/api/health`)
        if (res.ok) {
          health = await res.json()
          break
        }
      } catch {}
      await sleep(200)
    }
    if (!health) throw new Error(`health check timed out on ${base}\n${log.slice(-2000)}`)
    if (health.status !== 'ok') {
      throw new Error(`unexpected health status: ${JSON.stringify(health)}`)
    }
    if (health.version !== pkg.version) {
      throw new Error(`version mismatch: health=${health.version} package=${pkg.version}`)
    }
    const rootRes = await fetch(`${base}/`)
    if (!rootRes.ok) throw new Error(`GET / returned ${rootRes.status}`)
    const html = await rootRes.text()
    if (!/<html/i.test(html) && !/id="root"/.test(html)) {
      throw new Error(`GET / did not return the HTML shell: ${html.slice(0, 200)}`)
    }
    console.log(`[smoke] ok: c0de ${pkg.version} serve health + web shell verified`)
  } catch (err) {
    if (log) console.error(`[smoke] server log tail:\n${log.slice(-2000)}`)
    throw err
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM')
      const stopBy = Date.now() + 5000
      while (child.exitCode === null && Date.now() < stopBy) await sleep(50)
      if (child.exitCode === null) child.kill('SIGKILL')
    }
    rmSync(tmp, { recursive: true, force: true })
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`[smoke] FAILED: ${err?.message ?? err}`)
    process.exit(1)
  })
