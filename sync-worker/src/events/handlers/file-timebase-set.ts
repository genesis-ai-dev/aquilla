// Pure handler for AuthorizedEvent<'file.timebase.set'>. (Sam, Dec 11)
//
// Records (or removes) the timebase correction a file's line times carry —
// the 24-against-23.976 fix "Import an audio VTT" recorded at import, now
// also made when a file is linked with a reference. Lives at
// files.meta.aquillaImport.audioVtt.timebase, where the import put it, so
// the files route reads both the same way. Writes the canonical event row
// PLUS a files UPDATE (shared SQL with the rebuild projection —
// buildFileTimebaseSetStmt). Non-chain-mutating; the floor of a line retime.

import type { AuthorizedEvent } from '../authorize'
import type { RealtimeMessage, ProjectionTable } from '../realtime'
import { buildEventInsertStmt } from '../event-insert'
import { buildFileTimebaseSetStmt, cleanFileTimebase } from '../event-projection'
import type { DispatchResult } from './types'

export function handleFileTimebaseSet(
  db: AquillaDb,
  authed: AuthorizedEvent<'file.timebase.set'>,
  serverTs: number,
  /** Pre-allocated server_seq for this event (AQU-1005). */
  serverSeq: number,
): DispatchResult {
  const { event, claims } = authed

  if (!event.fileId) {
    throw new Error(`file.timebase.set event ${event.id} is missing fileId`)
  }
  const timebase: unknown = event.payload?.timebase
  if (timebase !== null && cleanFileTimebase(timebase) == null) {
    throw new Error(`file.timebase.set event ${event.id} needs a positive scale, or null`)
  }

  const eventInsert = buildEventInsertStmt(db, {
    id: event.id,
    schemaVersion: event.schemaVersion,
    projectId: event.projectId,
    fileId: event.fileId,
    cellId: null,
    parentId: event.parentId ?? null,
    kind: event.kind,
    author: claims.username,
    payloadJson: JSON.stringify(event.payload),
    clientTs: event.clientTs,
    serverTs,
    serverSeq,
  })

  const fileUpdate = buildFileTimebaseSetStmt(db, event.projectId, event.fileId, event.id, timebase)

  const eventFrame: Extract<RealtimeMessage, { t: 'event' }> = {
    v: 1,
    t: 'event',
    id: event.id,
    kind: event.kind,
    project: event.projectId,
    file: event.fileId,
    ts: serverTs,
  }

  return {
    stmts: [eventInsert, fileUpdate],
    eventFrame,
    dirtyTables: ['events', 'files'] as ProjectionTable[],
  }
}
