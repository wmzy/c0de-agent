/**
 * 数据库驱动：只有 PGLite（进程内 WASM Postgres）。单写者架构——同一数据
 * 目录只允许一个 c0de 进程（serve/CLI 互斥），见 server.ts 的 acquireDevDbLock。
 */
type DBDriver = 'pglite'

/** Configuration for creating a database connection. */
type DBConfig = { driver: 'pglite'; dataDir?: string }

export type { DBConfig, DBDriver }
