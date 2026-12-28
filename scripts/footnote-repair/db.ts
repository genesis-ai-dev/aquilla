// Database access for the footnote repair.
// The target is chosen only by DATABASE_URL. The value is never printed.
// Scan and snapshot force a read-only session. Writes use a second connection,
// opened only after the endpoint guard matches.

import { makeMaintenancePostgres, type AquillaDb } from "../../db/shim/postgres"

export function redactSecrets(text: string): string {
  return text
    .replace(/(?:postgre(?:s|sql)):\/\/\S+/gi, "[redacted-dsn]")
    .replace(/(pass(?:wd|word)|pwd|PGPASS(?:WD)?|PGURL|DATABASE_URL|AQUILLA_EXPECTED_ENDPOINT|HOSTADDR)\s*[=:]\s*\S+/gi, "[redacted]")
}

export function rethrowRedacted(err: unknown): never {
  const message = err instanceof Error ? err.message : String(err)
  throw new Error(redactSecrets(message).slice(0, 500))
}

/** DATABASE_URL only. PGURL is ignored on purpose. */
export function databaseUrl(): string {
  const raw = process.env.DATABASE_URL?.trim()
  if (!raw) throw new Error("set DATABASE_URL in the environment (this tool does not read PGURL or credential files)")
  if (/[\r\n\s]/.test(raw)) throw new Error("DATABASE_URL must be a single token")
  let url = raw.replaceAll("&amp;", "&")
  const hostaddr = process.env.HOSTADDR?.trim()
  if (hostaddr) {
    if (!/^[A-Za-z0-9.:]+$/.test(hostaddr)) throw new Error("HOSTADDR must be a host or address")
    url += (url.includes("?") ? "&" : "?") + "hostaddr=" + encodeURIComponent(hostaddr)
  }
  return url
}

export function openDatabase(): AquillaDb {
  return makeMaintenancePostgres(databaseUrl(), 1)
}

export async function openReadOnly(): Promise<AquillaDb> {
  const db = openDatabase()
  try {
    await db.exec("SET default_transaction_read_only = on")
    const ro = await db.prepare("SELECT current_setting('default_transaction_read_only') AS ro").bind().first<string>("ro")
    if (ro !== "on") throw new Error("refusing to continue: the session is not read-only")
    return db
  } catch (err) {
    await db.close().catch(() => undefined)
    rethrowRedacted(err)
  }
}

export async function readEndpoint(db: AquillaDb): Promise<string | null> {
  const value = await db
    .prepare("SELECT current_setting('neon.endpoint_id', true) AS endpoint_id")
    .bind()
    .first<string | null>("endpoint_id")
  return value == null ? null : String(value)
}
