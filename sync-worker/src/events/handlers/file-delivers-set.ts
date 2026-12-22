// Pure handler for AuthorizedEvent<'file.delivers.set'>. (COMEANDSEE slice 2)
//
// Sets (or clears) a file's own Delivers, which overrides its language's
// for that file (question 276, Sam, Dec 10: any file, as a project overrides
// its organization's defaults). Lives in
// files.meta JSON beside timingMode; null clears the key. Writes the canonical
// event row PLUS a files UPDATE (shared SQL with the rebuild projection —
// buildFileDeliversSetStmt). Non-chain-mutating; project lead floor.

import type { AuthorizedEvent } from '../authorize'
import type { RealtimeMessage, ProjectionTable } from '../realtime'
import { buildEventInsertStmt } from '../event-insert'
import { buildFileDeliversSetStmt } from '../event-projection'
import type { DispatchResult } from './types'

export function handleFileDeliversSet(
  db: AquillaDb,
  authed: AuthorizedEvent<'file.delivers.set'>,
  serverTs: number,
  /** Pre-allocated server_seq for this event (AQU-1005: allocation happens
   *  once per request via allocateSeqRange, outside the write transaction). */
  serverSeq: number,
): DispatchResult {
  const { event, claims } = authed

  if (!event.fileId) {
    throw new Error(`file.delivers.set event ${event.id} is missing fileId`)
  }
  const delivers = event.payload.delivers
  if (delivers !== 'text' && delivers !== 'audio' && delivers !== 'text_and_audio' && delivers !== null) {
    throw new Error(`file.delivers.set event ${event.id} carries an unknown value: ${String(delivers)}`)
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

  const fileUpdate = buildFileDeliversSetStmt(
    db,
    event.projectId,
    event.fileId,
    event.id,
    delivers,
  )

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
