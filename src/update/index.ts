// 热更新 + 会话迁移包（spec §18）。

export type { HandoffServer } from './ipc.js'
export { confirmHandoff, createHandoffServer, requestHandoff } from './ipc.js'
export type { UpdateScheduler, UpdateSchedulerOptions } from './scheduler.js'
export { createUpdateScheduler } from './scheduler.js'
export type {
  SerializedEntry,
  SerializedSession,
  SerializedTerminal,
  SessionSnapshot,
} from './snapshot.js'
export { restoreSessions, serializeSessions } from './snapshot.js'
export type {
  HotUpdateOptions,
  HotUpdateResult,
  InstallMethod,
  InstallOnlyResult,
  SpawnFn,
} from './updater.js'
export {
  cleanupSnapshot,
  manualInstallCommand,
  performHandoff,
  performHotUpdate,
  performInstall,
} from './updater.js'
export type { UpdateCheckResult } from './version.js'
export { checkForUpdate, compareSemver, getCurrentVersion } from './version.js'
