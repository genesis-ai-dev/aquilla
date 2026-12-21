// The phone's LiveStore schema: the project copy, the outbox and what the server has, in SQLite on the phone.
//
// Same approach as the desktop app (../src/lib/offline/schema.ts): LiveStore is the local database only. Every
// event here is client-only and materializes rows; nothing goes through LiveStore's own sync protocol. Talking to
// the server stays Aquilla's own: the outbox is sent through POST /events and others' changes come back through the
// project's WebSocket and the cells delta (data/httpServer.ts, data/live.ts), exactly as the desktop and website do.
//
// Why 0.5.1 and not the desktop's 0.4.0: the two never share an eventlog (each device's events stay on that device),
// so nothing on the wire depends on LiveStore's version; what must match the desktop is the wire (POST /events,
// event.applied, the cells delta), and it does. 0.5.1 is the release the Expo adapter is maintained on (Effect 4,
// the rewritten leader sync loop); 0.4.0 would pin Effect 3 and a dozen @effect peers in the app for nothing.
// Effect 4's Schema spells a choice of literals Schema.Literals([...]) where 0.4's wrote Schema.Literal(a, b).
//
// Every row is scoped to one signed-in person's copy of one project (`scope` = "<username>:<projectId>"), as the
// key-value storage was ("p:<username>:<projectId>:"), so two people on one phone never share an outbox.

import './arrayPolyfills' // before LiveStore: makeState below needs Array.prototype.toSorted (no imports, so tests load it too)
import { Events, Schema, State, makeSchema } from '@livestore/livestore'

/** Bump when an event below changes shape; old events must still decode (add v2.*, keep v1.*). */
export const PHONE_DATA_GENERATION = 1

const scoped = (scope: string, key: string) => `${scope}|${key}`
export const rowId = scoped

const projects = State.SQLite.table({
  name: 'projects',
  columns: {
    scope: State.SQLite.text({ primaryKey: true }),
    projectId: State.SQLite.text(),
    /** Everything in ProjectData but the lines: files, chapters, people, rules, other Bibles. */
    meta: State.SQLite.json(),
    savedAt: State.SQLite.integer(),
  },
})

const lines = State.SQLite.table({
  name: 'lines',
  columns: {
    id: State.SQLite.text({ primaryKey: true }),
    scope: State.SQLite.text(),
    lineId: State.SQLite.text(),
    /** The line as the phone shows it (data/types.ts Line). */
    data: State.SQLite.json(),
  },
  indexes: [{ name: 'idx_lines_scope', columns: ['scope'] }],
})

/** Changes waiting to be sent, one row per line (data/types.ts OutboxEntry). The desktop's event_queue. */
const outbox = State.SQLite.table({
  name: 'outbox',
  columns: {
    id: State.SQLite.text({ primaryKey: true }),
    scope: State.SQLite.text(),
    lineId: State.SQLite.text(),
    entry: State.SQLite.json(),
    queuedAt: State.SQLite.integer(),
  },
  indexes: [{ name: 'idx_outbox_scope', columns: ['scope'] }],
})

/** What the server has for each line (data/cells.ts ServerCell): the chain heads every change is built on. */
const serverCells = State.SQLite.table({
  name: 'server_cells',
  columns: {
    id: State.SQLite.text({ primaryKey: true }),
    scope: State.SQLite.text(),
    lineId: State.SQLite.text(),
    data: State.SQLite.json(),
  },
  indexes: [{ name: 'idx_server_cells_scope', columns: ['scope'] }],
})

/** The cells delta's cursor per file (the desktop's sync_cursors): ?since=<serverSeq>&epoch=<projectEpoch>. */
const syncCursors = State.SQLite.table({
  name: 'sync_cursors',
  columns: {
    id: State.SQLite.text({ primaryKey: true }),
    scope: State.SQLite.text(),
    fileId: State.SQLite.text(),
    serverSeq: State.SQLite.integer(),
    /** The server sends a number or a string; kept as JSON text so it goes back exactly as it came. */
    projectEpoch: State.SQLite.text(),
  },
  indexes: [{ name: 'idx_sync_cursors_scope', columns: ['scope'] }],
})

/** Small records kept with a project copy: its settings, the agent's chat, which files are on the phone. */
const kv = State.SQLite.table({
  name: 'kv',
  columns: {
    id: State.SQLite.text({ primaryKey: true }),
    scope: State.SQLite.text(),
    key: State.SQLite.text(),
    value: State.SQLite.text(),
  },
  indexes: [{ name: 'idx_kv_scope', columns: ['scope'] }],
})

export const tables = { projects, lines, outbox, serverCells, syncCursors, kv }

const LineRow = Schema.Struct({ lineId: Schema.String, data: Schema.Unknown })

export const events = {
  projectSaved: Events.clientOnly({
    name: 'v1.ProjectSaved',
    schema: Schema.Struct({ scope: Schema.String, projectId: Schema.String, meta: Schema.Unknown, savedAt: Schema.Number }),
  }),
  // One event per save of many lines (a download page, a sync round), never one per line: each commit costs the
  // leader a write, and a 30k-line file one at a time took minutes on the desktop.
  linesSaved: Events.clientOnly({
    name: 'v1.LinesSaved',
    schema: Schema.Struct({ scope: Schema.String, rows: Schema.Array(LineRow) }),
  }),
  linesRemoved: Events.clientOnly({
    name: 'v1.LinesRemoved',
    schema: Schema.Struct({ scope: Schema.String, lineIds: Schema.Array(Schema.String) }),
  }),
  outboxSet: Events.clientOnly({
    name: 'v1.OutboxSet',
    schema: Schema.Struct({
      scope: Schema.String,
      rows: Schema.Array(Schema.Struct({ lineId: Schema.String, entry: Schema.Unknown, queuedAt: Schema.Number })),
    }),
  }),
  outboxRemoved: Events.clientOnly({
    name: 'v1.OutboxRemoved',
    schema: Schema.Struct({ scope: Schema.String, lineIds: Schema.Array(Schema.String) }),
  }),
  serverCellsSet: Events.clientOnly({
    name: 'v1.ServerCellsSet',
    schema: Schema.Struct({ scope: Schema.String, rows: Schema.Array(LineRow) }),
  }),
  serverCellsRemoved: Events.clientOnly({
    name: 'v1.ServerCellsRemoved',
    schema: Schema.Struct({ scope: Schema.String, lineIds: Schema.Array(Schema.String) }),
  }),
  syncCursorSet: Events.clientOnly({
    name: 'v1.SyncCursorSet',
    schema: Schema.Struct({ scope: Schema.String, fileId: Schema.String, serverSeq: Schema.Number, projectEpoch: Schema.String }),
  }),
  kvSet: Events.clientOnly({
    name: 'v1.KvSet',
    schema: Schema.Struct({ scope: Schema.String, key: Schema.String, value: Schema.String }),
  }),
  kvRemoved: Events.clientOnly({
    name: 'v1.KvRemoved',
    schema: Schema.Struct({ scope: Schema.String, key: Schema.String }),
  }),
  /** Keep on this phone → off: the whole copy in one event (one row at a time froze the desktop for minutes). */
  copyRemoved: Events.clientOnly({
    name: 'v1.CopyRemoved',
    schema: Schema.Struct({ scope: Schema.String }),
  }),
}

const materializers = State.SQLite.materializers(events, {
  'v1.ProjectSaved': ({ scope, projectId, meta, savedAt }) =>
    projects.insert({ scope, projectId, meta, savedAt }).onConflict('scope', 'replace'),
  'v1.LinesSaved': ({ scope, rows }) =>
    rows.map((r) => lines.insert({ id: scoped(scope, r.lineId), scope, lineId: r.lineId, data: r.data }).onConflict('id', 'replace')),
  'v1.LinesRemoved': ({ scope, lineIds }) => lineIds.map((lineId) => lines.delete().where({ id: scoped(scope, lineId) })),
  'v1.OutboxSet': ({ scope, rows }) =>
    rows.map((r) =>
      outbox.insert({ id: scoped(scope, r.lineId), scope, lineId: r.lineId, entry: r.entry, queuedAt: r.queuedAt }).onConflict('id', 'replace'),
    ),
  'v1.OutboxRemoved': ({ scope, lineIds }) => lineIds.map((lineId) => outbox.delete().where({ id: scoped(scope, lineId) })),
  'v1.ServerCellsSet': ({ scope, rows }) =>
    rows.map((r) => serverCells.insert({ id: scoped(scope, r.lineId), scope, lineId: r.lineId, data: r.data }).onConflict('id', 'replace')),
  'v1.ServerCellsRemoved': ({ scope, lineIds }) => lineIds.map((lineId) => serverCells.delete().where({ id: scoped(scope, lineId) })),
  'v1.SyncCursorSet': ({ scope, fileId, serverSeq, projectEpoch }) =>
    syncCursors.insert({ id: scoped(scope, fileId), scope, fileId, serverSeq, projectEpoch }).onConflict('id', 'replace'),
  'v1.KvSet': ({ scope, key, value }) => kv.insert({ id: scoped(scope, key), scope, key, value }).onConflict('id', 'replace'),
  'v1.KvRemoved': ({ scope, key }) => kv.delete().where({ id: scoped(scope, key) }),
  'v1.CopyRemoved': ({ scope }) => [
    projects.delete().where({ scope }),
    lines.delete().where({ scope }),
    outbox.delete().where({ scope }),
    serverCells.delete().where({ scope }),
    syncCursors.delete().where({ scope }),
    kv.delete().where({ scope }),
  ],
})

export const schema = makeSchema({ events, state: State.SQLite.makeState({ tables, materializers }) })
export type PhoneSchema = typeof schema
