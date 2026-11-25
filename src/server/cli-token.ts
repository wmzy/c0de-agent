// src/server/cli-token.ts
// 本机 CLI 凭据（新认证面）：`c0de serve` 在认证开启时把随机 token 写入
// `<数据目录>/cli-token`（0o600，仅同用户可读），CLI 子命令在检测到运行中的
// serve 时读取它，以 Bearer 头访问一组受限的 CLI 端点（会话/聊天/项目/权限/
// 工具确认/代理控制）。与浏览器设备 token 的边界：
//  - 生命周期随 serve 进程：每次启动生成新值；热更新时新实例覆盖，旧实例退出
//    只清理「内容仍等于自己 token」的文件（见 removeCliToken）。
//  - 不接受 query token、不参与终端 WebSocket / handoff 握手（更窄的权限面）。
//  - 认证关闭（security.authEnabled=false）时不发放：CLI 无需凭据即可连接本机服务。

import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 数据目录下的 CLI 凭据文件名。 */
export const CLI_TOKEN_FILE = 'cli-token'

/** 生成新的 CLI 凭据（32 字节 hex）。 */
export function newCliToken(): string {
  return randomBytes(32).toString('hex')
}

/** 落盘（best-effort：失败不影响服务运行，仅本次 CLI 客户端模式不可用）。 */
export function writeCliToken(dataDir: string, token: string): void {
  try {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(join(dataDir, CLI_TOKEN_FILE), token, { mode: 0o600 })
  } catch {
    /* best-effort */
  }
}

/** 读取 CLI 凭据：缺失/空串/不可读 → undefined。 */
export function readCliToken(dataDir: string): string | undefined {
  try {
    const token = readFileSync(join(dataDir, CLI_TOKEN_FILE), 'utf8').trim()
    return token.length > 0 ? token : undefined
  } catch {
    return undefined
  }
}

/**
 * 关闭时清理本实例写入的凭据：仅当文件内容仍等于自己的 token 才删除。
 * 热更新交接时新实例已先写入新 token——旧实例退出不得删掉它。
 */
export function removeCliToken(dataDir: string, token: string): void {
  try {
    if (readCliToken(dataDir) === token) unlinkSync(join(dataDir, CLI_TOKEN_FILE))
  } catch {
    /* best-effort */
  }
}
