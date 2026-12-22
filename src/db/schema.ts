import { sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

export const projects = pgTable('projects', {
  id: text('id').primaryKey(),
  worktree: text('worktree').notNull(),
  vcs: text('vcs'),
  name: text('name'),
  gitRemote: text('git_remote'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  trustedAt: timestamp('trusted_at', { withTimezone: true }).default(sql`null`),
  riskFingerprint: text('risk_fingerprint').default(sql`null`),
})

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => sessions.id),
    projectId: text('project_id').references((): AnyPgColumn => projects.id, {
      onDelete: 'set null',
    }),
    branchPoint: integer('branch_point'),
    metadata: jsonb('metadata').notNull().default({}),
    agentType: text('agent_type'),
    worktreePath: text('worktree_path'),
    source: text('source').default(sql`null`),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).default(sql`null`),
    deletedBatchId: uuid('deleted_batch_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_sessions_parent').on(table.parentId),
    index('idx_sessions_project').on(table.projectId),
  ],
)

export const sessionEntries = pgTable(
  'session_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    tag: text('tag').notNull(),
    role: text('role'),
    content: jsonb('content').notNull(),
    toolName: text('tool_name'),
    tokenCount: integer('token_count').default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_entries_session').on(table.sessionId, table.createdAt)],
)

export const compactionArchives = pgTable(
  'compaction_archives',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    compactionId: uuid('compaction_id').notNull(),
    archiveType: text('archive_type').notNull(),
    originalEntries: jsonb('original_entries').notNull(),
    fileSnapshots: jsonb('file_snapshots').default([]),
    summary: text('summary').notNull(),
    tokenCount: integer('token_count'),
    searchableText: text('searchable_text'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_archives_session').on(table.sessionId),
    sql`CREATE INDEX IF NOT EXISTS "idx_archives_search" ON "compaction_archives" USING gin(to_tsvector('english', coalesce(${table.searchableText}, '')))`,
  ],
)

export const fileSnapshots = pgTable(
  'file_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    entryId: uuid('entry_id'),
    filePath: text('file_path').notNull(),
    content: text('content').notNull(),
    contentHash: text('content_hash').notNull(),
    tokenCount: integer('token_count').default(0),
    version: integer('version').default(1),
    mtimeMs: bigint('mtime_ms', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_snapshots_session_path').on(table.sessionId, table.filePath),
    uniqueIndex('idx_snapshots_latest').on(table.sessionId, table.filePath, table.version),
  ],
)

export const toolMetrics = pgTable(
  'tool_metrics',
  {
    model: text('model').notNull(),
    tool: text('tool').notNull(),
    mode: text('mode').notNull(),
    attempts: integer('attempts').notNull().default(0),
    successes: integer('successes').notNull().default(0),
    failures: integer('failures').notNull().default(0),
    avgLatencyMs: real('avg_latency_ms').notNull().default(0),
    lastUsed: timestamp('last_used', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_tool_metrics_model_tool_mode').on(table.model, table.tool, table.mode),
  ],
)

export const kanbanBoards = pgTable(
  'kanban_boards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    columns: jsonb('columns').notNull(),
    labels: jsonb('labels').notNull().default([]),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).default(sql`null`),
    deletedProjectName: text('deleted_project_name'),
    deletedProjectWorktree: text('deleted_project_worktree'),
    purgePendingAt: timestamp('purge_pending_at', { withTimezone: true }).default(sql`null`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('uq_kanban_boards_project').on(table.projectId)],
)

export const kanbanCards = pgTable(
  'kanban_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => kanbanBoards.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    columnId: text('column_id').notNull(),
    priority: text('priority').notNull().default('medium'),
    position: real('position').notNull().default(0),
    labels: jsonb('labels').notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_kanban_cards_board').on(table.boardId, table.columnId, table.position)],
)

export const usageEvents = pgTable(
  'usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    callId: uuid('call_id').notNull(),
    sessionId: uuid('session_id'),
    projectId: text('project_id'),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    inputTokens: bigint('input_tokens', { mode: 'number' }).notNull().default(0),
    outputTokens: bigint('output_tokens', { mode: 'number' }).notNull().default(0),
    cacheRead: bigint('cache_read', { mode: 'number' }).default(0),
    cost: real('cost'),
    timestamp: bigint('timestamp', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_usage_events_call').on(table.callId),
    index('idx_usage_events_project_ts').on(table.projectId, table.timestamp),
    index('idx_usage_events_ts').on(table.timestamp),
  ],
)

export const appMeta = pgTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})

export type ProjectRow = typeof projects.$inferSelect
export type ProjectInsert = typeof projects.$inferInsert
export type SessionRow = typeof sessions.$inferSelect
export type SessionInsert = typeof sessions.$inferInsert
export type SessionEntryRow = typeof sessionEntries.$inferSelect
export type SessionEntryInsert = typeof sessionEntries.$inferInsert
export type CompactionArchiveRow = typeof compactionArchives.$inferSelect
export type CompactionArchiveInsert = typeof compactionArchives.$inferInsert
export type FileSnapshotRow = typeof fileSnapshots.$inferSelect
export type FileSnapshotInsert = typeof fileSnapshots.$inferInsert
export type ToolMetricRow = typeof toolMetrics.$inferSelect
export type ToolMetricInsert = typeof toolMetrics.$inferInsert
export type KanbanBoardRow = typeof kanbanBoards.$inferSelect
export type KanbanBoardInsert = typeof kanbanBoards.$inferInsert
export type KanbanCardRow = typeof kanbanCards.$inferSelect
export type KanbanCardInsert = typeof kanbanCards.$inferInsert
export type UsageEventRow = typeof usageEvents.$inferSelect
export type UsageEventInsert = typeof usageEvents.$inferInsert
export type AppMetaRow = typeof appMeta.$inferSelect
export type AppMetaInsert = typeof appMeta.$inferInsert
