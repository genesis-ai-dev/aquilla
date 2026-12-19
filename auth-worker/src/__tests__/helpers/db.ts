import { env } from "cloudflare:test"
import { sign } from "hono/jwt"
import { loadProjectSettings } from "../../../../db/shared/projects"

export async function seedUser(id: number, username: string): Promise<void> {
  await env.AQUILLA_PG.prepare(
    "INSERT INTO users (id, username, email, password_hash, preferences, created_at) VALUES (?, ?, ?, ?, '{}', '2020-01-01T00:00:00Z')",
  )
    .bind(id, username, `${username}@example.com`, "scrypt:fake$salt$hash")
    .run()
}

export async function jwtFor(username: string, iatOverride?: number): Promise<string> {
  const now = iatOverride ?? Math.floor(Date.now() / 1000)
  const user = await env.AQUILLA_PG.prepare("SELECT id FROM users WHERE LOWER(username)=LOWER(?)").bind(username).first<{id:number}>()
  return sign({ sub: username, ...(user ? {uid: String(user.id)} : {}), iat: now, exp: now + 3600 }, env.SECRET_KEY, "HS256")
}

export function authHeader(jwt: string): Record<string, string> {
  return { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" }
}

/**
 * A project's stored settings, as a test wants to assert on them: the stored
 * document, with `ttsSettings` as the project READS it.
 *
 * AQU-2940: the voice library and the cast are rows (`project_tts_voices`,
 * `project_tts_entries`), and the document keeps only the rest of
 * `ttsSettings`. A test that asks "was this voice saved?" means the project's
 * voices, wherever they are stored, so that one key comes from the reader
 * every route uses. Every other key is the document's own, untouched.
 */
export async function storedProjectSettings(projectId: string): Promise<Record<string, unknown>> {
  const row = await env.AQUILLA_PG.prepare(
    "SELECT settings FROM project_settings WHERE project_id = ?",
  )
    .bind(projectId)
    .first<{ settings: string }>()
  const document = JSON.parse(row?.settings ?? "{}") as Record<string, unknown>
  const read = (await loadProjectSettings(env.AQUILLA_PG, projectId)).settings
  return "ttsSettings" in read ? { ...document, ttsSettings: read.ttsSettings } : document
}
