// Marketing/demo seed + login bypass — a curated, polished sibling of the
// dev seed (routes/dev-seed.ts). Where the dev seed is an empty scaffold for
// tests, this one stands up a *beautiful, populated* project so screenshots
// and showcase recordings show the real product full of real content (paired
// source/target scripture, validated cells) without anyone hand-entering it.
//
// Endpoints (404 unless gated open):
//   POST /__marketing__/seed   — idempotent (re)seed of the curated demo.
//   POST /__marketing__/login  — seeds, then mints a JWT for the demo user.
//
// GATE: WRANGLER_LOCAL=1 (same hard gate as the dev seed / test reset). This
// covers local + the recording stack (e2e-up passes --var WRANGLER_LOCAL:1).
// A public demo deployment would add a dedicated DEMO_MODE flag here; we keep
// the local gate for now so the surface is invisible in real prod.
//
// Content is PUBLIC DOMAIN: source = KJV (English), target = Louis Segond 1910
// (French). No customer data, no copyright risk — anonymized by construction.

import { Hono } from "hono"
import type { AuthHonoEnv } from "../middleware/auth"
import { JWTService } from "../auth/jwt"
import { hashPasswordWerkzeugScrypt } from "../utils/password"
import { ROLE } from "../types"
import { ensureProjectLanes } from "../../../db/shared/lanes"

const M_USERNAME = "maya.lin"
const M_EMAIL = "maya.lin@example.org"
const M_PASSWORD = "demo"
const M_ORG_NAME = "Riverstone Bible Society"
const M_PROJECT_ID = "demo-john"
const M_PROJECT_NAME = "John — Plainspeak Draft"
const M_FILE_ID = "demo-john-1"
// A second, empty project in the same organization: a regional team that
// translates the French draft, not the English. The source-projects video
// links it to the demo project's French translation (a translation chain).
const M_CHAIN_ID = "demo-jean-kreyol"
const M_CHAIN_NAME = "Jean — Kreyòl Draft"
const CHAIN_TARGET_LANG = "ht"
const M_FILE_NAME = "John 1"
const M_EXTRA_FILE_ID = "demo-mark-1"
const M_EXTRA_FILE_NAME = "Mark"
const SOURCE_LANG = "en"
const TARGET_LANG = "fr"
/** Every table with a lane_id foreign key to lanes (project_member_lane_roles is cleared whole above). */
const LANE_REFERENCES = [
  "cell_audio", "cells", "cell_audio_validators", "cell_validators", "file_section_progress", "assignments",
  "artifact_bindings", "scene_briefs", "contextual_runs", "contextual_drafts", "cell_backtranslations",
] as const
const LANGUAGE_NAMES: Record<string, string> = { en: "English", fr: "French", ht: "Haitian Creole" }

/**
 * Made-up teammates, so the admin videos have people to invite, change the
 * role of, put on a language lane and remove. They cannot sign in: they have
 * no password. Every sign-in puts them back as listed here.
 */
const TEAMMATES: ReadonlyArray<{ username: string; email: string; projectRole: number | null }> = [
  { username: "amara.okafor", email: "amara.okafor@example.org", projectRole: ROLE.CONTRIBUTOR },
  { username: "lena.hartmann", email: "lena.hartmann@example.org", projectRole: ROLE.REVIEWER },
  { username: "tomas.reyes", email: "tomas.reyes@example.org", projectRole: null },
]

// John 1:1–6 — public domain. [ref, sourceKJV, targetSegond1910].
// A couple of target rows are left blank to make "in progress" honest, and
// the filled ones are marked validated so health indicators light up.
const VERSES: Array<[ref: string, source: string, target: string]> = [
  ["JHN 1:1", "In the beginning was the Word, and the Word was with God, and the Word was God.", "Au commencement était la Parole, et la Parole était avec Dieu, et la Parole était Dieu."],
  ["JHN 1:2", "The same was in the beginning with God.", "Elle était au commencement avec Dieu."],
  ["JHN 1:3", "All things were made by him; and without him was not any thing made that was made.", "Toutes choses ont été faites par elle, et rien de ce qui a été fait n’a été fait sans elle."],
  ["JHN 1:4", "In him was life; and the life was the light of men.", "En elle était la vie, et la vie était la lumière des hommes."],
  ["JHN 1:5", "And the light shineth in darkness; and the darkness comprehended it not.", "La lumière luit dans les ténèbres, et les ténèbres ne l’ont point reçue."],
  ["JHN 1:6", "There was a man sent from God, whose name was John.", ""],
]

// Mark 1:1-3 and 2:1-2 — public domain, same sources. A second file with two
// chapters, seeded only when MARKETING_DEMO_EXTRAS=1 (the tutorial videos
// set it: docs/TUTORIAL-VIDEOS.md), so every other recording and screenshot
// keeps the one-file demo it was made against.
const EXTRA_VERSES: Array<[ref: string, source: string, target: string]> = [
  ["MRK 1:1", "The beginning of the gospel of Jesus Christ, the Son of God;", "Commencement de l’Évangile de Jésus-Christ, Fils de Dieu."],
  ["MRK 1:2", "As it is written in the prophets, Behold, I send my messenger before thy face, which shall prepare thy way before thee.", "Selon ce qui est écrit dans Ésaïe, le prophète: Voici, j’envoie devant toi mon messager, Qui préparera ton chemin;"],
  ["MRK 1:3", "The voice of one crying in the wilderness, Prepare ye the way of the Lord, make his paths straight.", "C’est la voix de celui qui crie dans le désert: Préparez le chemin du Seigneur, Aplanissez ses sentiers."],
  ["MRK 2:1", "And again he entered into Capernaum after some days; and it was noised that he was in the house.", "Quelques jours après, Jésus revint à Capernaüm. On apprit qu’il était à la maison,"],
  ["MRK 2:2", "And straightway many were gathered together, insomuch that there was no room to receive them, no, not so much as about the door: and he preached the word unto them.", ""],
]

interface DemoFile {
  id: string
  name: string
  book: string
  verses: Array<[ref: string, source: string, target: string]>
}

interface IdRow { id: number }

function words(s: string): number {
  const t = s.trim()
  return t ? t.split(/\s+/).length : 0
}

/**
 * Put the demo organization's people and language lanes back as seeded, so an
 * admin video never starts from what the last one changed: projects a take
 * created are dropped, each demo project keeps only its seeded language lane
 * (renamed, archived or re-delivered ones restored), invites and scopes go,
 * and the teammates get their seeded roles again.
 */
async function resetPeopleAndLanes(db: AquillaDb, ids: { userId: number; orgId: number }): Promise<void> {
  const { userId, orgId } = ids
  const demoProjects = [M_PROJECT_ID, M_CHAIN_ID]

  const extra = await db
    .prepare("SELECT id FROM projects WHERE org_id = ? AND id NOT IN (?, ?)")
    .bind(orgId, M_PROJECT_ID, M_CHAIN_ID)
    .all<{ id: string }>()
  for (const { id } of extra.results ?? []) {
    for (const table of LANE_REFERENCES) {
      await db.prepare(`DELETE FROM ${table} WHERE lane_id IN (SELECT id FROM lanes WHERE project_id = ?)`).bind(id).run()
    }
    for (const table of ["cells", "events", "files", "lanes", "project_members", "project_member_scopes",
      "project_member_lane_roles", "project_invites", "project_settings"]) {
      await db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).bind(id).run()
    }
    await db.prepare("DELETE FROM projects WHERE id = ?").bind(id).run()
  }

  const seededLane: Record<string, string> = { [M_PROJECT_ID]: TARGET_LANG, [M_CHAIN_ID]: CHAIN_TARGET_LANG }
  for (const projectId of demoProjects) {
    const tag = seededLane[projectId]
    await db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id <> ?").bind(projectId, userId).run()
    await db.prepare("DELETE FROM project_member_scopes WHERE project_id = ?").bind(projectId).run()
    await db.prepare("DELETE FROM project_member_lane_roles WHERE project_id = ?").bind(projectId).run()
    await db.prepare("DELETE FROM project_invites WHERE project_id = ?").bind(projectId).run()
    // A language lane a take added: whatever points at it goes first (every
    // foreign key to lanes), then the lane.
    const added = "SELECT id FROM lanes WHERE project_id = ? AND role = 'target' AND COALESCE(legacy_tag, '') <> ?"
    for (const table of LANE_REFERENCES) {
      await db.prepare(`DELETE FROM ${table} WHERE lane_id IN (${added})`).bind(projectId, tag).run()
    }
    await db.prepare(`DELETE FROM lanes WHERE project_id = ? AND id IN (${added})`).bind(projectId, projectId, tag).run()
    // Languages by name, with the code beside them, as a team would set them
    // up: the admin videos show these tables, and "fr" alone reads as a glitch.
    await db
      .prepare(
        `UPDATE lanes SET language = ?, name = NULL, lang_code = ?, archived_at = NULL,
           delivers = 'text', records_audio = false, updated_at = now()
         WHERE project_id = ? AND role = 'target'`,
      )
      .bind(LANGUAGE_NAMES[tag], tag, projectId)
      .run()
    const sourceTag = projectId === M_PROJECT_ID ? SOURCE_LANG : TARGET_LANG
    await db
      .prepare("UPDATE lanes SET language = ?, lang_code = ?, updated_at = now() WHERE project_id = ? AND role = 'source'")
      .bind(LANGUAGE_NAMES[sourceTag], sourceTag, projectId)
      .run()
  }
  await db.prepare("DELETE FROM org_invites WHERE org_id = ?").bind(orgId).run()

  const lane = await db
    .prepare("SELECT id FROM lanes WHERE project_id = ? AND role = 'target' AND archived_at IS NULL ORDER BY position LIMIT 1")
    .bind(M_PROJECT_ID)
    .first<{ id: string }>()
  for (const mate of TEAMMATES) {
    await db
      .prepare(
        `INSERT INTO users (username, email, password_hash, created_at, updated_at)
         VALUES (?, ?, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT(username) DO UPDATE SET email = excluded.email, password_hash = NULL`,
      )
      .bind(mate.username, mate.email)
      .run()
    const row = await db.prepare("SELECT id FROM users WHERE username = ?").bind(mate.username).first<IdRow>()
    if (!row) throw new Error(`teammate ${mate.username} not found after upsert`)
    await db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role_level, granted_by, granted_at)
         VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(org_id, user_id) DO UPDATE SET role_level = excluded.role_level`,
      )
      .bind(orgId, row.id, ROLE.CONTRIBUTOR, userId)
      .run()
    if (mate.projectRole === null) continue
    await db
      .prepare(
        `INSERT INTO project_members (project_id, user_id, role_level, granted_by, granted_at)
         VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      )
      .bind(M_PROJECT_ID, row.id, mate.projectRole, userId)
      .run()
    if (lane) {
      await db
        .prepare(
          `INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level, granted_by, granted_at)
           VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
        )
        .bind(M_PROJECT_ID, row.id, lane.id, mate.projectRole, userId)
        .run()
    }
  }
}

async function seedMarketing(db: AquillaDb, withExtras = false): Promise<{
  userId: number
  orgId: number
  projectId: string
}> {
  const passwordHash = await hashPasswordWerkzeugScrypt(M_PASSWORD)

  await db
    .prepare(
      `INSERT INTO users (username, email, password_hash, created_at, updated_at)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(username) DO UPDATE SET
         email = excluded.email, password_hash = excluded.password_hash,
         updated_at = CURRENT_TIMESTAMP`,
    )
    .bind(M_USERNAME, M_EMAIL, passwordHash)
    .run()
  const userRow = await db.prepare("SELECT id FROM users WHERE username = ?").bind(M_USERNAME).first<IdRow>()
  if (!userRow) throw new Error("demo user not found after upsert")
  const userId = userRow.id

  let orgRow = await db
    .prepare("SELECT id FROM organizations WHERE owner_user_id = ? AND name = ?")
    .bind(userId, M_ORG_NAME)
    .first<IdRow>()
  if (!orgRow) {
    await db
      .prepare(
        `INSERT INTO organizations (name, owner_user_id, created_at, updated_at)
         VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      )
      .bind(M_ORG_NAME, userId)
      .run()
    orgRow = await db
      .prepare("SELECT id FROM organizations WHERE owner_user_id = ? AND name = ?")
      .bind(userId, M_ORG_NAME)
      .first<IdRow>()
  }
  if (!orgRow) throw new Error("demo org not found after insert")
  const orgId = orgRow.id

  await db
    .prepare(
      `INSERT INTO org_members (org_id, user_id, role_level, granted_by, granted_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(org_id, user_id) DO UPDATE SET role_level = excluded.role_level`,
    )
    .bind(orgId, userId, ROLE.OWNER, userId)
    .run()

  await db
    .prepare(
      `INSERT INTO projects (id, name, org_id, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, org_id = excluded.org_id,
         updated_at = CURRENT_TIMESTAMP`,
    )
    .bind(M_PROJECT_ID, M_PROJECT_NAME, orgId, userId)
    .run()

  await db
    .prepare(
      `INSERT INTO project_members (project_id, user_id, role_level, granted_by, granted_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(project_id, user_id) DO UPDATE SET role_level = excluded.role_level`,
    )
    .bind(M_PROJECT_ID, userId, ROLE.OWNER, userId)
    .run()

  // The chain project starts unlinked at every sign-in: the video links it.
  await db
    .prepare(
      `INSERT INTO projects (id, name, org_id, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, org_id = excluded.org_id,
         source_project_id = NULL, source_link_mode = NULL, source_link_consumes = NULL,
         source_link_gate = NULL, source_link_cursor = 0, source_link_file_ids = NULL,
         updated_at = CURRENT_TIMESTAMP`,
    )
    .bind(M_CHAIN_ID, M_CHAIN_NAME, orgId, userId)
    .run()
  await db
    .prepare(
      `INSERT INTO project_members (project_id, user_id, role_level, granted_by, granted_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(project_id, user_id) DO UPDATE SET role_level = excluded.role_level`,
    )
    .bind(M_CHAIN_ID, userId, ROLE.OWNER, userId)
    .run()
  await ensureProjectLanes(db, M_CHAIN_ID, {
    lanes: [
      { role: "source", language: TARGET_LANG },
      { role: "target", language: CHAIN_TARGET_LANG, legacyTag: CHAIN_TARGET_LANG },
    ],
  })

  // AQU-1594: the demo is a new project. Source lane plus one target lane
  // whose legacy tag is the language — not the old `''` bridge.
  await ensureProjectLanes(db, M_PROJECT_ID, {
    lanes: [
      { role: "source", language: SOURCE_LANG },
      { role: "target", language: TARGET_LANG, legacyTag: TARGET_LANG },
    ],
  })

  await resetPeopleAndLanes(db, { userId, orgId })

  // server_seq is NOT NULL + UNIQUE(project_id, server_seq) — assign a
  // monotonic per-project sequence, past the highest one the project has had.
  // Read BEFORE the old events are dropped below: read after, a re-seed starts
  // again at 1 and the file ends on the same MAX(server_seq) as last time, with
  // new cell ids. The sync-worker keys a file's cell ordering on that number
  // (cells-read-route.ts, chainCacheKey), so the second sign-in in one worker's
  // life was served the first one's ordering and the editor showed an empty
  // file. Recording several takes in one run is exactly that.
  const seqRow = await db
    .prepare("SELECT COALESCE(MAX(server_seq), 0) AS m FROM events WHERE project_id = ?")
    .bind(M_PROJECT_ID)
    .first<{ m: number }>()
  let seq = Number(seqRow?.m ?? 0)

  // Idempotent content reseed: drop every prior file in the demo project, with
  // its cells, events, comments and recordings, not only the demo file. A take
  // that imports a file or uploads recordings would otherwise leave them for the
  // next sign-in, which then opens on "No file selected" instead of John 1.
  // Order matters: cells.event_id FKs events(id), so cells before events.
  // Project-level events (no file) stay.
  const demoFiles: DemoFile[] = [{ id: M_FILE_ID, name: M_FILE_NAME, book: "JHN", verses: VERSES }]
  if (withExtras) demoFiles.push({ id: M_EXTRA_FILE_ID, name: M_EXTRA_FILE_NAME, book: "MRK", verses: EXTRA_VERSES })
  for (const projectId of [M_PROJECT_ID, M_CHAIN_ID]) {
    await db.prepare("DELETE FROM comments WHERE project_id = ? AND file_id IS NOT NULL").bind(projectId).run()
    await db.prepare("DELETE FROM cell_audio WHERE project_id = ?").bind(projectId).run()
    await db.prepare("DELETE FROM cells WHERE project_id = ?").bind(projectId).run()
    await db.prepare("DELETE FROM events WHERE project_id = ? AND file_id IS NOT NULL").bind(projectId).run()
    await db.prepare("DELETE FROM files WHERE project_id = ?").bind(projectId).run()
    // The project's own rules (settings.rules) and terms: a take that adds a
    // rule or a term would otherwise mark the next take's verses with it.
    await db.prepare("DELETE FROM project_settings WHERE project_id = ?").bind(projectId).run()
    await db.prepare("DELETE FROM concepts WHERE project_id = ?").bind(projectId).run()
  }

  const now = Date.now()

  async function insertEvent(opts: { fileId: string; id: string; cellId: string | null; kind: string; payload: unknown }): Promise<void> {
    seq += 1
    await db
      .prepare(
        `INSERT INTO events (id, schema_version, project_id, file_id, cell_id, kind, author, payload, client_ts, server_ts, parent_id, server_seq)
         VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .bind(opts.id, M_PROJECT_ID, opts.fileId, opts.cellId, opts.kind, M_USERNAME, JSON.stringify(opts.payload), now, now, seq)
      .run()
  }

  for (const file of demoFiles) {
    // File-level genesis event — files.event_id is NOT NULL (AD-2 chain head).
    const fileEventId = crypto.randomUUID()
    await insertEvent({ fileId: file.id, id: fileEventId, cellId: null, kind: "file.create", payload: { name: file.name, book: file.book } })

    let totalWords = 0
    let filled = 0
    let approved = 0
    let prevCellId: string | null = null

    // Paired source/target rows. Each cell row gets a backing event (FK), and
    // target rows pin the source event_id (AD-9 staleness basis). Column order
    // matches the sync-worker's cells read/write contract.
    for (const [ref, source, target] of file.verses) {
      // Human-readable, URL-safe id that still changes on every re-seed (seq is
      // strictly monotonic), so check/fix panels never expose raw UUIDs.
      const cellId = `${ref.replace(/\s+/g, "-")}-s${seq + 1}`

      const srcEventId = crypto.randomUUID()
      await insertEvent({ fileId: file.id, id: srcEventId, cellId, kind: "source.cell.commit", payload: { value: source, ref } })
      await db
        .prepare(
          `INSERT INTO cells (project_id, file_id, cell_id, side, value, value_html, type, canonical_ref, anchor_cell_id, event_id, source_event_id, last_editor, last_edit_at, validated, word_count, content_hash, metadata, lane_id)
           VALUES (?, ?, ?, 'source', ?, NULL, 'verse', ?, ?, ?, NULL, ?, ?, 0, ?, NULL,
                   jsonb_build_object('cellLabel', ?::text),
                   (SELECT id FROM public.lanes WHERE project_id = ? AND role = 'source'))`,
        )
        .bind(M_PROJECT_ID, file.id, cellId, source, ref, prevCellId, srcEventId, M_USERNAME, now, words(source), ref, M_PROJECT_ID)
        .run()

      const hasTarget = target.trim().length > 0
      const tgtEventId = crypto.randomUUID()
      await insertEvent({ fileId: file.id, id: tgtEventId, cellId, kind: "target.cell.commit", payload: { value: target, ref } })
      await db
        .prepare(
          `INSERT INTO cells (project_id, file_id, cell_id, side, value, value_html, type, canonical_ref, anchor_cell_id, event_id, source_event_id, last_editor, last_edit_at, validated, word_count, content_hash, lane_id)
           VALUES (?, ?, ?, 'target', ?, NULL, 'verse', ?, ?, ?, ?, ?, ?, ?, ?, NULL,
                   (SELECT id FROM public.lanes WHERE project_id = ? AND role = 'target' AND legacy_tag = ?))`,
        )
        .bind(M_PROJECT_ID, file.id, cellId, target, ref, prevCellId, tgtEventId, srcEventId, M_USERNAME, now, hasTarget ? 1 : 0, words(target), M_PROJECT_ID, TARGET_LANG)
        .run()

      totalWords += words(source) + words(target)
      if (hasTarget) { filled += 1; approved += 1 }
      prevCellId = cellId
    }

    // role and kind as a USFM import writes them (src/lib/import.ts). The
    // recordings upload only offers files whose role is "source"
    // (src/lib/audio/bulk-upload/load-targets.ts), so a demo file seeded as
    // "target" could not take a recording.
    // files: 0012 shape — no file_type/source_language columns (those live in
    // `meta`); event_id NOT NULL; meta NOT NULL. fileType is derived by the
    // read route as kind ?? role ?? 'codex'.
    const meta = JSON.stringify({ source_language: SOURCE_LANG, target_language: TARGET_LANG, import_format: "usfm" })
    await db
      .prepare(
        `INSERT INTO files (id, project_id, name, role, kind, book_code, event_id,
           cell_count, approved_count, word_count, last_edit_at, created_by, created_at, updated_at, meta, filled_count)
         VALUES (?, ?, ?, 'source', 'usfm', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(file.id, M_PROJECT_ID, file.name, file.book, fileEventId, file.verses.length, approved, totalWords, now, M_USERNAME, now, now, meta, filled)
      .run()
  }

  return { userId, orgId, projectId: M_PROJECT_ID }
}

const marketing = new Hono<AuthHonoEnv>()

function gateOpen(c: { env: AuthHonoEnv["Bindings"] }): boolean {
  return c.env.WRANGLER_LOCAL === "1"
}

marketing.post("/seed", async (c) => {
  if (!gateOpen(c)) return c.json({ error: "Not found" }, 404)
  try {
    const ids = await seedMarketing(c.env.AQUILLA_PG, c.env.MARKETING_DEMO_EXTRAS === "1")
    return c.json({ ok: true, user: { id: ids.userId, username: M_USERNAME }, org: { id: ids.orgId, name: M_ORG_NAME }, project: { id: ids.projectId, name: M_PROJECT_NAME } })
  } catch (err) {
    console.error("[marketing-seed] failed:", err)
    return c.json({ error: "seed failed", detail: err instanceof Error ? err.message : String(err) }, 500)
  }
})

marketing.post("/login", async (c) => {
  if (!gateOpen(c)) return c.json({ error: "Not found" }, 404)
  if (!c.env.SECRET_KEY || !c.env.ALGORITHM) {
    return c.json({ error: "Authentication is not configured (SECRET_KEY/ALGORITHM)" }, 503)
  }
  try {
    const ids = await seedMarketing(c.env.AQUILLA_PG, c.env.MARKETING_DEMO_EXTRAS === "1")
    const jwt = new JWTService(c.env)
    const accessToken = await jwt.createAccessToken(M_USERNAME, undefined, ids.userId)
    return c.json({
      access_token: accessToken,
      token_type: "bearer",
      username: M_USERNAME,
      user: { id: ids.userId, username: M_USERNAME, email: M_EMAIL },
      org: { id: ids.orgId, name: M_ORG_NAME },
      project: { id: ids.projectId, name: M_PROJECT_NAME },
    })
  } catch (err) {
    console.error("[marketing-login] failed:", err)
    return c.json({ error: "marketing login failed", detail: err instanceof Error ? err.message : String(err) }, 500)
  }
})

export default marketing
