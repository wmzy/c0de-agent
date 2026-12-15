// src/server/token-file.ts
// token 文件原语（auth-token / cli-token 共用）：读取此前是 auth-manager.ts 的
// readTokenFile 单源，cli-token 落地时又手抄了一份；写入（mkdir + 0o600）在
// server.ts 的 persistToken 闭包里是第三份。收敛到这个零仓库依赖的模块。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** 读取 token 文件内容：缺失/空白/读失败 → undefined。 */
export function readTokenFile(path: string): string | undefined {
  try {
    const token = readFileSync(path, 'utf8').trim()
    return token.length > 0 ? token : undefined
  } catch {
    return undefined
  }
}

/** 落盘 token（0o600，仅同用户可读），父目录不存在则创建。写失败如实上抛——
 *  吞错与否是调用方语义（serve 的 auth-token 落盘失败仍可用内存 token）。 */
export function writeTokenFile(path: string, token: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, token, { mode: 0o600 })
}
