// Project invites that were emailed and not accepted yet (AQU-2966). Shared by
// sync-worker (the connector's roster and its invite check) and auth-worker
// (which sends the invite), so both agree on what "pending" means.

import type { AquillaDb } from "../shim/postgres"

export interface PendingProjectInvite {
  email: string
  role: number
  invitedAt: string | null
  /** null = the invite does not expire. */
  expiresAt: string | null
}

interface Row {
  email: string
  role_level: number
  created_at: string | Date | null
  expires_at: string | Date | null
}

const PENDING_SQL = `SELECT email, role_level, created_at, expires_at
    FROM project_invites
   WHERE project_id = ?
     AND email IS NOT NULL
     AND used_at IS NULL
     AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`

function iso(value: string | Date | null): string | null {
  return value === null ? null : new Date(value).toISOString()
}

function toInvite(row: Row): PendingProjectInvite {
  return {
    email: row.email,
    role: Number(row.role_level),
    invitedAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
  }
}

/** Pending emailed invites, newest first. Link invites with no address are left out. */
export async function listPendingProjectInvites(
  db: AquillaDb,
  projectId: string,
  limit: number,
): Promise<PendingProjectInvite[]> {
  const rows = await db
    .prepare(`${PENDING_SQL} ORDER BY created_at DESC, token LIMIT ?`)
    .bind(projectId, limit)
    .all<Row>()
  return (rows.results ?? []).map(toInvite)
}

/** The newest pending invite for one address, or null. */
export async function findPendingProjectInvite(
  db: AquillaDb,
  projectId: string,
  email: string,
): Promise<PendingProjectInvite | null> {
  const row = await db
    .prepare(`${PENDING_SQL} AND lower(email) = lower(?) ORDER BY created_at DESC, token LIMIT 1`)
    .bind(projectId, email)
    .first<Row>()
  return row ? toInvite(row) : null
}
