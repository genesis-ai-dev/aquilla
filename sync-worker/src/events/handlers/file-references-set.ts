// Pure handler for AuthorizedEvent<'file.references.set'>.
//
// Sets a file's added references: the other files of its project it shows
// beside its own lines, as read-only rows (the References panel's "Add a
// reference" and Remove). The whole list lives in files.meta.references; an
// empty list removes the key. Writes the canonical event row PLUS a files
// UPDATE (shared SQL with the rebuild projection —
// buildFileReferencesSetStmt). Non-chain-mutating; project lead floor.
//
// The ids are not checked against the project here (handlers do not read):
// the app resolves them only among the project's own listed files, so an id
// from elsewhere, or of a deleted file, simply shows nothing.

import type { AuthorizedEvent } from '../authorize'
import type { RealtimeMessage, ProjectionTable } from '../realtime'
import { buildEventInsertStmt } from '../event-insert'
import { buildFileReferencesSetStmt } from '../event-projection'
import type { DispatchResult } from './types'

export function handleFileReferencesSet(
  db: AquillaDb,
  authed: AuthorizedEvent<'file.references.set'>,
  serverTs: number,
  /** Pre-allocated server_seq for this event (AQU-1005). */
  serverSeq: number,
): DispatchResult {
  const { event, claims } = authed

  if (!event.fileId) {
    throw new Error(`file.references.set event ${event.id} is missing fileId`)
  }
  const references: unknown = event.payload.references
  if (!Array.isArray(references) || references.some((id) => typeof id !== 'string' || !id)) {
    throw new Error(`file.references.set event ${event.id} needs a list of file ids`)
  }
  if (references.includes(event.fileId)) {
    throw new Error(`file.references.set event ${event.id}: a file cannot refer to itself`)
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

  const fileUpdate = buildFileReferencesSetStmt(db, event.projectId, event.fileId, event.id, references)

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
