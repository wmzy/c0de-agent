import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/**
 * 各处目录遍历统一跳过的目录名：依赖与构建产物噪音（单一来源，消费方：
 * tools/builtin/walk 的 glob/grep 遍历、server/routes/filesystem 的目录搜索、
 * project/detect 的语言推断）。点开头目录里只跳 .git——workflows 侧的
 * walkTree 是「跳过全部点开头条目」的更严口径，勿混用。
 */
const IGNORED_DIR_NAMES: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  'dist',
  '.next',
  'build',
  '.turbo',
  '.cache',
])

/**
 * 安全路径解析：确保 requestPath 解析后落在 root 内，防止路径穿越
 * （如 `../etc/passwd`、绝对路径 `/etc/passwd`）。
 *
 * - `resolve(root, requestPath)` 解析后，若结果不在 root 子树内则返回 null。
 * - 判定逻辑：`relative(root, resolved)` 为 `..` 或以 `..` 开头的**路径段**即越界；
 *   再用 `resolve(root, rel) === resolved` 兜底，防止相对段恰好名为 root 的边角情况。
 *   越界判定必须按组件边界比较（`..` 整段 / `..<sep>` 前缀）——按字符串前缀
 *   `rel.startsWith('..')` 会把以 `..` 开头的**合法文件名**（..foo、...、..bar/x）
 *   一并拒绝：工作区内的真实文件/目录对工具与 /api/files 全部 403。
 * - symlink 防逃逸（P2-5）：root 与目标（或其最近已存在祖先）经 realpath 解析后，
 *   目标必须仍落在 root 实路径内；否则返回 null。
 *
 * 返回解析后的绝对路径；越界返回 null。
 */
function safeResolve(root: string, requestPath: string): string | null {
  const resolved = resolve(root, requestPath)
  const rel = relative(root, resolved)
  if (rel === '..' || rel.startsWith(`..${sep}`) || resolve(root, rel) !== resolved) {
    return null
  }

  try {
    const rootReal = realpathSync(root)
    const probeReal = realpathOfNearestExisting(resolved)
    if (probeReal !== rootReal && !probeReal.startsWith(rootReal + sep)) return null
  } catch {
    // realpath 失败（root 不存在等）：保持原有 relative 判定结果
  }

  return resolved
}

/**
 * 真实路径：目标（或其最近已存在祖先）经 realpath，再把尚不存在的尾段接回——
 * 写目标常是尚不存在的文件，但其中间目录可以是 symlink。工具路径的防逃逸判定
 * （safeResolve）与参数级路径规则（permission-rules）共用。悬空 symlink
 * （`x -> .env` 而 .env 尚不存在）按链接文本解析目标：写入经它会创建目标文件，
 * 安全判定必须按目标路径进行。链接循环有深度上限，超限回退词法路径。
 */
function realpathOfNearestExisting(absPath: string, depth = 0): string {
  const tail: string[] = []
  let probe = absPath
  for (;;) {
    try {
      lstatSync(probe)
      break
    } catch {
      const parent = dirname(probe)
      if (parent === probe) return absPath
      tail.unshift(basename(probe))
      probe = parent
    }
  }
  try {
    const real = realpathSync(probe)
    return tail.length > 0 ? join(real, ...tail) : real
  } catch {
    if (depth >= 8) return absPath
    try {
      const target = resolve(dirname(probe), readlinkSync(probe))
      return realpathOfNearestExisting(tail.length > 0 ? join(target, ...tail) : target, depth + 1)
    } catch {
      return absPath
    }
  }
}

/** 绝对路径按 cwd 展示为相对路径（越界或恰为 cwd 本身时回退绝对路径——
 *  空 rel 若返回空串会产出 `:12:5` 这类畸形输出）。 */
function displayPath(absolutePath: string, cwd: string): string {
  const rel = relative(cwd, absolutePath)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel : absolutePath
}

export { displayPath, IGNORED_DIR_NAMES, realpathOfNearestExisting, safeResolve }
