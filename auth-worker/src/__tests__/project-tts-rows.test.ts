// AQU-2940 — the voice library and the cast are stored as ROWS, a client
// reading the settings cannot tell, and an edit writes only what it names.
//
// Before this, `ttsSettings` was one value inside the settings document:
// renaming a voice re-sent the library and every cast line, the save was
// judged on the size of the whole value, and three projects with about 31,000
// cast lines (1.6 to 2.4 MB against a 1 MB cap) could not save a voice at all.
//
// Pinned here, against real Postgres through the real routes:
//   1. A project reads the same before and after the move: the same voices,
//      and every line resolves to the same voice. On a real document shape,
//      with a 31,000-entry cast that is over the old cap, and with entries
//      that cannot be rows.
//   2. Renaming a voice writes that voice and nothing else, and is stored on
//      the over-cap project.
//   3. Casting one line, or one character, writes that entry and nothing else.
//   4. Two people casting different lines at the same moment both keep their
//      change, and a whole-document save made from an older read answers 409
//      instead of writing the older cast back.
//   5. An unrelated settings save rewrites no voice row and no cast row.
//   6. The lane read wall still hides a walled-off lane's voices, cast and
//      default voice, on the read and on the per-item write (AQU-2043).
//   7. The count limits still refuse a runaway write, and a project that is
//      over one can still rename and delete.
//   8. A linked project inherits the same settings before and after, and its
//      own voices are neither copied nor disturbed.
//   9. The R2 sweep still sees every clip a voice points at.
//  10. A worker that is live before the migration keeps saving as before.
import { env } from "cloudflare:test"
import { afterEach, describe, expect, it } from "vitest"
import app from "../index"
import { authHeader, jwtFor, seedUser } from "./helpers/db"
import { loadVoiceRefs } from "../../../db/shared/media-refs"
import { loadProjectSettings, updateProjectSettingsShared } from "../../../db/shared/projects"
import { MAX_TTS_SETTINGS_BYTES, MAX_TTS_VOICES } from "../../../db/shared/tts-settings-caps"
import type { TtsOp } from "../../../db/shared/tts-ops"
import {
  migrateProjectTts,
  projectsWithDocumentTts,
  storeSettingsDocument,
  ttsReadingDifference,
  writeTtsOps,
} from "../../../db/shared/tts-settings-rows"
import type { AquillaDb } from "../../../db/shim/postgres"
import { emptyInheritedFromLink } from "../../../src/lib/sync/inherited-settings"

type Json = Record<string, unknown>

/** Cell ids are uuids in real projects; the size of the cast depends on it. */
const cellId = (i: number) => `0193a7c2-${String(i).padStart(4, "0")}-7abc-8def-${String(i).padStart(12, "0")}`

const VOICES = [
  { id: "narrator", name: "Narrator", provider: "inworld", providerVoiceId: "Ashley" },
  { id: "v-jesus", name: "Jesus", provider: "elevenlabs", providerVoiceId: "abc", designPreviewAudioId: "clip-preview" },
  { id: "v-mary", name: "Mary", provider: "inworld", providerVoiceId: "Olivia", referenceAudioId: "clip-reference" },
  { id: "es-1", name: "Spanish", laneId: "ln-es" },
  { id: "de-1", name: "German", laneId: "ln-de" },
]

/** The cast of a dubbing project cast line by line: 31,000 entries. */
function bigCast(count = 31_000): Record<string, string> {
  const cast: Record<string, string> = { "character:JESUS": "v-jesus" }
  for (let i = 0; i < count - 1; i++) cast[cellId(i)] = i % 3 === 0 ? "v-jesus" : i % 3 === 1 ? "v-mary" : "narrator"
  return cast
}

function realShape(cast: Record<string, unknown>): Json {
  return {
    provider: "inworld",
    voices: VOICES,
    defaultVoiceId: "narrator",
    castAssignments: cast,
    laneCastAssignments: {
      "": { [cellId(1)]: "v-mary", [cellId(2)]: "" },
      es: { guide: "es-1", "character:MARY": "es-1" },
      de: { hero: "de-1" },
    },
    laneDefaultVoiceId: { es: "es-1", de: "de-1" },
    characterResolutions: {
      [`${cellId(5)} ${cellId(6)}`]: { name: { chose: "subtitle", rejected: "PETER" }, at: 1_700_000_000_000 },
    },
    lineDelivery: { [cellId(7)]: { settings: { stability: 0.4 }, tags: ["whispers"] } },
  }
}

const OTHER_SETTINGS = {
  systemPrompt: "Keep the register formal.",
  validationCount: 2,
  translationBrief: { audience: "village readers" },
}

async function seed(tts: unknown, extra: Json = {}): Promise<void> {
  await seedUser(1, "alice")
  await seedUser(2, "bob")
  await seedUser(3, "carla")
  await seedUser(4, "dan")
  await env.AQUILLA_PG.prepare(
    "INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'TestOrg', 1)",
  ).run()
  await env.AQUILLA_PG.prepare(
    "INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (1, 1, 700, 1)",
  ).run()
  await env.AQUILLA_PG.prepare(
    "INSERT INTO org_settings (org_id, settings, version, updated_by) VALUES (1, '{}', 0, 1)",
  ).run()
  await env.AQUILLA_PG.prepare(
    "INSERT INTO projects (id, name, org_id, created_by) VALUES ('p1', 'Voices', 1, 1)",
  ).run()
  // bob maintains, dan leads, carla contributes.
  await env.AQUILLA_PG.prepare(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by)
     VALUES ('p1', 2, 600, 1), ('p1', 4, 500, 1), ('p1', 3, 400, 1)`,
  ).run()
  await env.AQUILLA_PG.prepare(
    `INSERT INTO lanes (id, project_id, role, name, lang_code, legacy_tag, position) VALUES
      ('ln-de', 'p1', 'target', 'German', 'de', 'de', 1),
      ('ln-es', 'p1', 'target', 'Spanish', 'es', 'es', 2)`,
  ).run()
  // dan and carla are granted Spanish only. German is behind the read wall.
  await env.AQUILLA_PG.prepare(
    `INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level)
     VALUES ('p1', 4, 'ln-es', 500), ('p1', 3, 'ln-es', 400)`,
  ).run()
  await env.AQUILLA_PG.prepare(
    "INSERT INTO project_settings (project_id, settings, version, updated_by) VALUES ('p1', ?, 1, 1)",
  )
    .bind(JSON.stringify({ ...OTHER_SETTINGS, ...extra, ...(tts === undefined ? {} : { ttsSettings: tts }) }))
    .run()
}

/** What a client reads: the settings GET, as the SPA calls it. */
async function clientRead(username = "alice"): Promise<{ version: number; settings: Json }> {
  const res = await app.request(
    "/api/v2/projects/p1/settings",
    { headers: authHeader(await jwtFor(username)) },
    env,
  )
  expect(res.status).toBe(200)
  return (await res.json()) as { version: number; settings: Json }
}

async function save(settings: Json, ifMatchVersion: number, username = "alice"): Promise<Response> {
  return app.request(
    "/api/v2/projects/p1/settings",
    {
      method: "PATCH",
      headers: authHeader(await jwtFor(username)),
      body: JSON.stringify({ settings, ifMatchVersion }),
    },
    env,
  )
}

/** The per-item route. */
async function edit(ops: unknown[], username = "alice"): Promise<Response> {
  return app.request(
    "/api/v2/projects/p1/settings/tts",
    { method: "POST", headers: authHeader(await jwtFor(username)), body: JSON.stringify({ ops }) },
    env,
  )
}

/** The stored document: what every unrelated settings read has to parse. */
async function storedDocument(): Promise<{ text: string; settings: Json; version: number }> {
  const row = await env.AQUILLA_PG.prepare(
    "SELECT settings, version FROM project_settings WHERE project_id = 'p1'",
  ).first<{ settings: string; version: number }>()
  return { text: row?.settings ?? "{}", settings: JSON.parse(row?.settings ?? "{}") as Json, version: row?.version ?? 0 }
}

async function count(table: "project_tts_voices" | "project_tts_entries"): Promise<number> {
  const row = await env.AQUILLA_PG.prepare(
    `SELECT COUNT(*)::int AS n FROM ${table} WHERE project_id = 'p1'`,
  ).first<{ n: number }>()
  return row?.n ?? 0
}

/**
 * Every row as Postgres last wrote it. `xmin` is the transaction that wrote
 * this version of the row, so a row whose stamp changed was rewritten and one
 * whose stamp did not was left alone. That is the "writes only that voice"
 * claim, observed rather than inferred.
 */
async function stamps(): Promise<{ voices: Map<string, string>; entries: Map<string, string> }> {
  const voices = await env.AQUILLA_PG.prepare(
    "SELECT voice_id AS k, xmin::text AS x FROM project_tts_voices WHERE project_id = 'p1'",
  ).all<{ k: string; x: string }>()
  const entries = await env.AQUILLA_PG.prepare(
    `SELECT map || '/' || lane_tag || '/' || entry_key AS k, xmin::text AS x
       FROM project_tts_entries WHERE project_id = 'p1'`,
  ).all<{ k: string; x: string }>()
  return {
    voices: new Map(voices.results.map((row) => [row.k, row.x])),
    entries: new Map(entries.results.map((row) => [row.k, row.x])),
  }
}

/** The rows written between two snapshots: new, or rewritten. */
function written(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...after].filter(([key, stamp]) => before.get(key) !== stamp).map(([key]) => key).sort()
}

const tts = (settings: Json) => settings.ttsSettings as Json
const voicesOf = (settings: Json) => tts(settings).voices as { id?: string; name?: string }[]
const castOf = (settings: Json) => tts(settings).castAssignments as Record<string, unknown>

afterEach(() => {
  env.LANE_READ_WALL = undefined
})

describe("AQU-2940: voices and cast move to rows", () => {
  it("a project over the old cap reads the same before and after the move", async () => {
    const cast = bigCast()
    await seed(realShape(cast))

    const before = await clientRead()
    // The project the ticket is about: its cast alone is over the old limit.
    expect(Object.keys(castOf(before.settings))).toHaveLength(31_000)
    expect(JSON.stringify(before.settings.ttsSettings).length).toBeGreaterThan(MAX_TTS_SETTINGS_BYTES)
    // What the operator's backfill would look at.
    expect(await projectsWithDocumentTts(env.AQUILLA_PG)).toEqual(["p1"])

    const result = await migrateProjectTts(env.AQUILLA_PG, "p1")
    expect(result).toEqual({ migrated: true, voices: 5, entries: 31_000 + 5 + 1 + 1, retained: 0 })
    // Moved, so no longer listed: the lane tags it keeps, each with an empty
    // map under it, hold nothing.
    expect(await projectsWithDocumentTts(env.AQUILLA_PG)).toEqual([])

    const after = await clientRead()
    // The whole safety case. `toEqual` compares every one of the 31,000 lines.
    expect(after.settings).toEqual(before.settings)
    // And the order is kept too: the voices as they were listed, the keys of
    // `ttsSettings` and every map's entries as they were stored. The voice
    // wall and the role carve-outs compare this value as JSON text.
    expect(JSON.stringify(after.settings.ttsSettings)).toBe(JSON.stringify(before.settings.ttsSettings))
    expect(ttsReadingDifference(before.settings.ttsSettings, after.settings.ttsSettings)).toBeNull()

    // The point of the exercise: the document no longer carries them.
    const document = await storedDocument()
    expect(document.text.length).toBeLessThan(2_000)
    expect(tts(document.settings)).toEqual({
      provider: "inworld",
      voices: [],
      defaultVoiceId: "narrator",
      castAssignments: {},
      laneCastAssignments: { "": {}, es: {}, de: {} },
      laneDefaultVoiceId: { es: "es-1", de: "de-1" },
      characterResolutions: {},
      lineDelivery: {},
    })
    expect(document.settings.systemPrompt).toBe(OTHER_SETTINGS.systemPrompt)
    expect(await count("project_tts_voices")).toBe(5)
    expect(await count("project_tts_entries")).toBe(31_007)
    // A storage move is not an edit: the version must not move, or a save in
    // flight would answer 409 for no reason.
    expect(document.version).toBe(1)
  })

  it("keeps what cannot be a row in the document, and keeps reading it", async () => {
    const noId = { name: "A voice with no id" }
    const twin = { id: "v-jesus", name: "A second voice with the same id" }
    await seed({
      ...realShape({ [cellId(1)]: "v-jesus", [cellId(2)]: 42, [cellId(3)]: null }),
      voices: [VOICES[0], noId, VOICES[1], twin, VOICES[2]],
      lineDelivery: { [cellId(7)]: { tags: ["whispers"] }, [cellId(8)]: "not an object" },
    })
    const before = await clientRead()

    const result = await migrateProjectTts(env.AQUILLA_PG, "p1")
    expect(result.migrated).toBe(true)
    expect(result.voices).toBe(4)
    expect(result.retained).toBe(4)

    const after = await clientRead()
    expect(ttsReadingDifference(before.settings.ttsSettings, after.settings.ttsSettings)).toBeNull()
    // Every line resolves to what it resolved to, the malformed ones included.
    expect(castOf(after.settings)).toEqual(castOf(before.settings))
    expect(tts(after.settings).lineDelivery).toEqual(tts(before.settings).lineDelivery)
    // Every voice with an id is a row and keeps its place, the second voice
    // with a taken id included. The one with no id is still read, after them.
    expect(voicesOf(after.settings)).toEqual([VOICES[0], VOICES[1], twin, VOICES[2], noId])

    const document = tts((await storedDocument()).settings)
    expect(document.voices).toEqual([noId])
    // What is left in the document is not mistaken for a project that has
    // still to move: a second run finds nothing to do and drops nothing.
    expect((await migrateProjectTts(env.AQUILLA_PG, "p1")).migrated).toBe(false)
    expect((await clientRead()).settings).toEqual(after.settings)
    expect(document.castAssignments).toEqual({ [cellId(2)]: 42, [cellId(3)]: null })
    expect(document.lineDelivery).toEqual({ [cellId(8)]: "not an object" })
  })

  it("is idempotent, and leaves a value that is not an object where it is", async () => {
    await seed(realShape({ [cellId(1)]: "v-jesus" }))
    await migrateProjectTts(env.AQUILLA_PG, "p1")
    const first = await clientRead()
    expect(await migrateProjectTts(env.AQUILLA_PG, "p1")).toEqual({ migrated: false, voices: 0, entries: 0, retained: 0 })
    expect(await clientRead()).toEqual(first)

    await env.AQUILLA_PG.prepare("DELETE FROM project_tts_voices").run()
    await env.AQUILLA_PG.prepare("DELETE FROM project_tts_entries").run()
    await env.AQUILLA_PG.prepare(
      "UPDATE project_settings SET settings = ? WHERE project_id = 'p1'",
    ).bind(JSON.stringify({ ttsSettings: "broken" })).run()
    expect((await migrateProjectTts(env.AQUILLA_PG, "p1")).migrated).toBe(false)
    expect((await clientRead()).settings.ttsSettings).toBe("broken")
  })

  it("a read never moves a project", async () => {
    await seed(realShape({ [cellId(1)]: "v-jesus" }))
    await clientRead()
    await loadProjectSettings(env.AQUILLA_PG, "p1")
    expect(await count("project_tts_voices")).toBe(0)
    expect(await count("project_tts_entries")).toBe(0)
  })
})

describe("AQU-2940: an edit writes only what it names", () => {
  it("renaming a voice on the over-cap project is stored, and writes that voice alone", async () => {
    await seed(realShape(bigCast()))
    // Before this change the same rename, sent whole, was refused at the cap.
    const seen = await clientRead()
    const renamedWhole = {
      ...seen.settings,
      ttsSettings: {
        ...tts(seen.settings),
        voices: voicesOf(seen.settings).map((voice) => (voice.id === "v-mary" ? { ...voice, name: "Maria" } : voice)),
      },
    }
    expect(JSON.stringify(renamedWhole.ttsSettings).length).toBeGreaterThan(MAX_TTS_SETTINGS_BYTES)

    // The project's first per-item edit is also its move.
    const first = await edit([{ op: "voice.put", voice: { ...VOICES[2], name: "Maria" } }])
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ version: 2, changed: true })
    expect(await count("project_tts_entries")).toBe(31_007)

    // Now the claim itself, on a project that has moved: one voice, no cast.
    const before = await stamps()
    const document = await storedDocument()
    const second = await edit([{ op: "voice.put", voice: { ...VOICES[2], name: "Miriam" } }])
    expect(second.status).toBe(200)
    const after = await stamps()
    expect(written(before.voices, after.voices)).toEqual(["v-mary"])
    expect(written(before.entries, after.entries)).toEqual([])
    // The settings document is not rewritten either: only its version moves.
    const now = await storedDocument()
    expect(now.text).toBe(document.text)
    expect(now.version).toBe(document.version + 1)

    const read = await clientRead()
    expect(voicesOf(read.settings).map((voice) => voice.name)).toEqual(["Narrator", "Jesus", "Miriam", "Spanish", "German"])
    expect(Object.keys(castOf(read.settings))).toHaveLength(31_000)
    // The old door still works for this project too: the same rename sent
    // whole is no longer judged on the cast it does not touch.
    const whole = await save(
      { ...read.settings, ttsSettings: { ...tts(read.settings), voices: voicesOf(read.settings).map((v) => (v.id === "v-mary" ? { ...v, name: "Maria" } : v)) } },
      read.version,
    )
    expect(whole.status).toBe(200)
    expect(voicesOf((await clientRead()).settings)[2]?.name).toBe("Maria")
  })

  it("casting one line, and one character, writes that entry alone", async () => {
    await seed(realShape(bigCast(2_000)))
    await migrateProjectTts(env.AQUILLA_PG, "p1")

    let before = await stamps()
    // Line 10 is cast with Mary. Casting it with the narrator is a change.
    expect((await edit([{ op: "entry.put", map: "castAssignments", key: cellId(10), value: "narrator" }])).status).toBe(200)
    let after = await stamps()
    expect(written(before.entries, after.entries)).toEqual([`castAssignments//${cellId(10)}`])
    expect(written(before.voices, after.voices)).toEqual([])

    before = after
    expect((await edit([{ op: "entry.put", map: "castAssignments", key: "character:PETER", value: "narrator" }])).status).toBe(200)
    after = await stamps()
    expect(written(before.entries, after.entries)).toEqual(["castAssignments//character:PETER"])

    // A lane's cast, and un-casting a line.
    before = after
    expect((await edit([
      { op: "entry.put", map: "laneCastAssignments", lane: "es", key: cellId(11), value: "es-1" },
      { op: "entry.delete", map: "castAssignments", key: cellId(12) },
    ])).status).toBe(200)
    after = await stamps()
    expect(written(before.entries, after.entries)).toEqual([`laneCastAssignments/es/${cellId(11)}`])
    expect(after.entries.has(`castAssignments//${cellId(12)}`)).toBe(false)
    expect(after.entries.size).toBe(before.entries.size)

    const read = (await clientRead()).settings
    expect(castOf(read)[cellId(10)]).toBe("narrator")
    expect(castOf(read)["character:PETER"]).toBe("narrator")
    expect(castOf(read)[cellId(12)]).toBeUndefined()
    expect((tts(read).laneCastAssignments as Record<string, Json>).es[cellId(11)]).toBe("es-1")
    // A new entry reads last and a changed one keeps its place, as in the
    // object a client holds.
    expect(Object.keys(castOf(read)).at(-1)).toBe("character:PETER")
    expect(Object.keys(castOf(read)).indexOf(cellId(10))).toBe(11)
  })

  it("adds, reorders and deletes voices, and sets the values the document keeps", async () => {
    await seed(realShape({ [cellId(1)]: "v-jesus" }))
    const res = await edit([
      { op: "voice.put", voice: { id: "v-new", name: "Peter" } },
      { op: "voice.delete", id: "v-mary" },
      { op: "voices.order", ids: ["v-new", "narrator"] },
      { op: "doc.set", key: "provider", value: "elevenlabs" },
      { op: "doc.set", key: "laneDefaultVoiceId", sub: "es", value: "v-new" },
      { op: "doc.unset", key: "defaultVoiceId" },
    ])
    expect(res.status).toBe(200)
    const read = tts((await clientRead()).settings)
    expect((read.voices as { id: string }[]).map((voice) => voice.id)).toEqual(["v-new", "narrator", "v-jesus", "es-1", "de-1"])
    expect(read.provider).toBe("elevenlabs")
    expect(read.laneDefaultVoiceId).toEqual({ es: "v-new", de: "de-1" })
    expect("defaultVoiceId" in read).toBe(false)
    // An edit that changes nothing is not a write: no version is spent on it.
    const version = (await storedDocument()).version
    const noop = await edit([{ op: "doc.set", key: "provider", value: "elevenlabs" }])
    expect(await noop.json()).toEqual({ version, changed: false })
    expect((await storedDocument()).version).toBe(version)
  })

  it("the first voice and the first cast line of a project with no TTS settings", async () => {
    await seed(undefined)
    expect((await edit([
      { op: "voice.put", voice: { id: "v1", name: "First" } },
      { op: "entry.put", map: "laneCastAssignments", lane: "es", key: cellId(1), value: "v1" },
    ])).status).toBe(200)
    expect((await clientRead()).settings.ttsSettings).toEqual({
      voices: [{ id: "v1", name: "First" }],
      laneCastAssignments: { es: { [cellId(1)]: "v1" } },
    })
    // Nothing was put in the document for it.
    expect("ttsSettings" in (await storedDocument()).settings).toBe(false)
  })

  it("an edit to a voice id is the answer for that id, and for a leftover entry", async () => {
    const twin = { id: "v-jesus", name: "Second voice, same id" }
    const maryTwin = { id: "v-mary", name: "Second Mary" }
    await seed({ ...realShape({}), voices: [...VOICES, twin, maryTwin], castAssignments: { [cellId(2)]: 42, [cellId(3)]: 7 } })
    expect((await edit([
      // Deleting a voice deletes its twin: a delete stays deleted.
      { op: "voice.delete", id: "v-jesus" },
      // Renaming one leaves the renamed voice and not a second copy.
      { op: "voice.put", voice: { ...VOICES[2], name: "Maria" } },
      // An entry that could not be a row is replaced, or removed, by its key.
      { op: "entry.delete", map: "castAssignments", key: cellId(2) },
      { op: "entry.put", map: "castAssignments", key: cellId(3), value: "narrator" },
    ])).status).toBe(200)
    const read = (await clientRead()).settings
    expect(voicesOf(read).map((voice) => voice.name)).toEqual(["Narrator", "Maria", "Spanish", "German"])
    expect(castOf(read)).toEqual({ [cellId(3)]: "narrator" })
    expect(tts((await storedDocument()).settings).castAssignments).toEqual({})
  })

  it("an older copy of the document written back over a moved project changes nothing", async () => {
    // A writer with its own read-modify-write of the settings row can read
    // before a move and write after it. The rows are then the newer answer.
    await seed(realShape(bigCast(40)))
    const unmoved = (await storedDocument()).text
    await migrateProjectTts(env.AQUILLA_PG, "p1")
    expect((await edit([
      { op: "voice.put", voice: { ...VOICES[2], name: "Maria" } },
      { op: "voice.delete", id: "es-1" },
      { op: "entry.put", map: "castAssignments", key: cellId(4), value: "narrator" },
    ])).status).toBe(200)
    const before = await clientRead()

    await env.AQUILLA_PG.prepare(
      "UPDATE project_settings SET settings = ? WHERE project_id = 'p1'",
    ).bind(unmoved).run()

    // The rename and the cast hold. Nothing is listed twice. (The deleted
    // voice is back: the union cannot tell a voice that was deleted from one
    // that has still to move, which is why writers go through the shared save.)
    const read = (await clientRead()).settings
    expect(voicesOf(read).map((voice) => voice.name)).toEqual(["Narrator", "Jesus", "Maria", "German", "Spanish"])
    expect(castOf(read)).toEqual(castOf(before.settings))
    // The next edit strips the copy out of the document again.
    expect((await edit([{ op: "voice.delete", id: "es-1" }])).status).toBe(200)
    expect((await clientRead()).settings.ttsSettings).toEqual(before.settings.ttsSettings)
    expect(tts((await storedDocument()).settings).voices).toEqual([])
  })

  it("refuses an op it cannot apply, naming which one", async () => {
    await seed(realShape({}))
    const cases: [unknown, string][] = [
      [{ op: "voice.put", voice: { name: "no id" } }, "voice.put needs a voice object with an id"],
      [{ op: "entry.put", map: "castAssignments", key: cellId(1), value: 7 }, "needs a voice id"],
      [{ op: "entry.put", map: "castAssignments", lane: "es", key: cellId(1), value: "v" }, "takes a lane only on"],
      [{ op: "entry.put", map: "lineDelivery", key: cellId(1), value: { tags: ["x".repeat(3_000)] } }, "at most 2048 bytes"],
      // The Gemini key is device-local. It must never reach a document every member reads.
      [{ op: "doc.set", key: "apiKey", value: "secret" }, 'cannot write "apiKey"'],
      [{ op: "doc.set", key: "voices", value: [] }, 'cannot write "voices"'],
      [{ op: "nonsense" }, 'unknown op "nonsense"'],
    ]
    for (const [op, message] of cases) {
      const res = await edit([{ op: "doc.set", key: "provider", value: "gemini" }, op])
      expect(res.status).toBe(400)
      const { error } = (await res.json()) as { error: string }
      // The index says which op of the request it was, and the rest says why.
      expect(error).toContain("ops[1]: ")
      expect(error).toContain(message)
    }
    // Nothing was written by any of them.
    expect((await storedDocument()).version).toBe(1)
    expect(tts((await clientRead()).settings).provider).toBe("inworld")
  })
})

describe("AQU-2940: concurrent edits", () => {
  it("two people casting different lines at the same moment both keep their change", async () => {
    await seed(realShape(bigCast(500)))
    await migrateProjectTts(env.AQUILLA_PG, "p1")
    const [a, b] = await Promise.all([
      edit([{ op: "entry.put", map: "castAssignments", key: cellId(20), value: "v-mary" }], "alice"),
      edit([{ op: "entry.put", map: "castAssignments", key: cellId(21), value: "narrator" }], "bob"),
    ])
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    const cast = castOf((await clientRead()).settings)
    expect(cast[cellId(20)]).toBe("v-mary")
    expect(cast[cellId(21)]).toBe("narrator")
    // Each was a write, so each spent a version.
    expect((await storedDocument()).version).toBe(3)
  })

  it("the same holds on a project that has not moved yet", async () => {
    await seed(realShape(bigCast(500)))
    const [a, b] = await Promise.all([
      edit([{ op: "entry.put", map: "castAssignments", key: cellId(20), value: "v-mary" }], "alice"),
      edit([{ op: "voice.put", voice: { ...VOICES[1], name: "Yeshua" } }], "bob"),
    ])
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    const read = (await clientRead()).settings
    expect(castOf(read)[cellId(20)]).toBe("v-mary")
    expect(voicesOf(read)[1]?.name).toBe("Yeshua")
    expect(Object.keys(castOf(read))).toHaveLength(500)
  })

  it("a whole-document save from an older read answers 409 and does not write the older cast back", async () => {
    await seed(realShape(bigCast(500)))
    await migrateProjectTts(env.AQUILLA_PG, "p1")
    // alice reads; bob casts a line; alice saves an unrelated setting, echoing
    // the cast she read, which does not have bob's line.
    const stale = await clientRead("alice")
    expect((await edit([{ op: "entry.put", map: "castAssignments", key: cellId(30), value: "v-mary" }], "bob")).status).toBe(200)
    const res = await save({ ...stale.settings, validationCount: 5 }, stale.version, "alice")
    expect(res.status).toBe(409)
    expect(castOf((await clientRead()).settings)[cellId(30)]).toBe("v-mary")
    // She rebases on the row the 409 hands back, as the client does.
    const current = ((await res.json()) as { current: { version: number; settings: Json } }).current
    expect((await save({ ...current.settings, validationCount: 5 }, current.version, "alice")).status).toBe(200)
    const read = (await clientRead()).settings
    expect(read.validationCount).toBe(5)
    expect(castOf(read)[cellId(30)]).toBe("v-mary")
  })
})

describe("a save refused as a conflict writes nothing", () => {
  const db = env.AQUILLA_PG as unknown as AquillaDb
  const put = (key: string, value: string): TtsOp => ({ op: "entry.put", map: "castAssignments", key, value })
  /** Bob casts line 30 in the app: the version moves, the settings JSON does not. */
  const bobCasts = () => writeTtsOps(db, { projectId: "p1", updatedBy: 2, ops: [put(cellId(30), "v-mary")] })
  /** The database as a save sees it when `first` commits just before its write. */
  const beforeEachWrite = (first: () => Promise<unknown>) => new Proxy(db, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target)
      if (typeof value !== "function") return value
      const call = value.bind(target) as (...args: unknown[]) => unknown
      if (key !== "batch") return call
      return async (...args: unknown[]) => {
        await first()
        return call(...args)
      }
    },
  })
  /** Alice's copy: line 31 recast, one voice renamed, one line dropped. */
  const alicesCopy = (settings: Json): Json => {
    const cast: Json = { ...castOf(settings), [cellId(31)]: "narrator" }
    delete cast[cellId(32)]
    const voices = voicesOf(settings).map((v) => (v.id === "v-jesus" ? { ...v, name: "Renamed" } : v))
    return { ...settings, ttsSettings: { ...tts(settings), voices, castAssignments: cast } }
  }

  it("updateProjectSettingsShared: a save that changes only voices, racing a voice edit", async () => {
    await seed(realShape(bigCast(100)))
    await migrateProjectTts(db, "p1")
    const read = await loadProjectSettings(db, "p1")
    const saved = await updateProjectSettingsShared(beforeEachWrite(bobCasts), {
      projectId: "p1", settings: alicesCopy(read.settings), ifMatchVersion: read.version, updatedBy: 1,
    })
    expect(saved.status).toBe("conflict")
    const after = await loadProjectSettings(db, "p1")
    expect(after.version).toBe(read.version + 1)
    expect(after.settings.ttsSettings).toEqual({
      ...tts(read.settings), castAssignments: { ...castOf(read.settings), [cellId(30)]: "v-mary" },
    })
    // The answer carries what is stored, and saving again on it goes through.
    if (saved.status !== "conflict") return
    expect(saved.current).toEqual(after)
    const again = await updateProjectSettingsShared(db, {
      projectId: "p1", settings: alicesCopy(after.settings), ifMatchVersion: after.version, updatedBy: 1,
    })
    expect(again.status).toBe("ok")
    const final = await loadProjectSettings(db, "p1")
    expect(final.version).toBe(read.version + 2)
    expect(final.settings).toEqual(alicesCopy(after.settings))
  })

  it("storeSettingsDocument: a store that loses every attempt", async () => {
    await seed(realShape(bigCast(100)))
    await migrateProjectTts(db, "p1")
    const read = await loadProjectSettings(db, "p1")
    const document = alicesCopy(JSON.parse((await storedDocument()).text) as Json)
    document.ttsSettings = tts(alicesCopy(read.settings))
    const stored = await storeSettingsDocument(beforeEachWrite(bobCasts), { projectId: "p1", settings: document })
    expect(stored.status).toBe("conflict")
    expect((await loadProjectSettings(db, "p1")).settings.ttsSettings).toEqual({
      ...tts(read.settings), castAssignments: { ...castOf(read.settings), [cellId(30)]: "v-mary" },
    })
    expect((await storeSettingsDocument(db, { projectId: "p1", settings: document })).status).toBe("ok")
    expect((await loadProjectSettings(db, "p1")).settings.ttsSettings).toEqual(document.ttsSettings)
  })

  it("writeTtsOps: an edit that also sets a value the document holds, losing every attempt", async () => {
    await seed(realShape(bigCast(100)))
    await migrateProjectTts(db, "p1")
    const read = await loadProjectSettings(db, "p1")
    const ops: TtsOp[] = [put(cellId(31), "narrator"), { op: "doc.set", key: "defaultVoiceId", value: "narrator" }]
    const result = await writeTtsOps(beforeEachWrite(bobCasts), { projectId: "p1", updatedBy: 1, ops })
    expect(result.status).toBe("conflict")
    expect(castOf((await loadProjectSettings(db, "p1")).settings)).toEqual({ ...castOf(read.settings), [cellId(30)]: "v-mary" })
  })

  it("a save that wins its race is the move from the document, its own changes included", async () => {
    await seed(realShape(bigCast(100)))
    const read = await loadProjectSettings(db, "p1")
    const saved = await updateProjectSettingsShared(db, {
      projectId: "p1", settings: alicesCopy(read.settings), ifMatchVersion: read.version, updatedBy: 1,
    })
    expect(saved.status).toBe("ok")
    expect(await count("project_tts_voices")).toBe(5)
    expect((await loadProjectSettings(db, "p1")).settings.ttsSettings).toEqual(tts(alicesCopy(read.settings)))
  })
})

describe("AQU-2940: the whole-document save still works", () => {
  it("an unrelated settings save rewrites no voice row and no cast row", async () => {
    await seed(realShape(bigCast(2_000)))
    await migrateProjectTts(env.AQUILLA_PG, "p1")
    const echoed = await clientRead()
    const before = await stamps()

    expect((await save({ ...echoed.settings, validationCount: 3 }, echoed.version)).status).toBe(200)

    const after = await stamps()
    expect(written(before.voices, after.voices)).toEqual([])
    expect(written(before.entries, after.entries)).toEqual([])
    expect(after.entries.size).toBe(before.entries.size)
    const read = await clientRead()
    expect(read.settings.validationCount).toBe(3)
    expect(read.settings.ttsSettings).toEqual(echoed.settings.ttsSettings)
  })

  it("a save by a project that has not moved is its move", async () => {
    await seed(realShape(bigCast(300)))
    const echoed = await clientRead()
    expect((await save({ ...echoed.settings, systemPrompt: "Be terse." }, echoed.version)).status).toBe(200)
    const read = await clientRead()
    expect(read.settings.ttsSettings).toEqual(echoed.settings.ttsSettings)
    expect(JSON.stringify(read.settings.ttsSettings)).toBe(JSON.stringify(echoed.settings.ttsSettings))
    expect(await count("project_tts_voices")).toBe(5)
    expect(await count("project_tts_entries")).toBe(307)
    expect(tts((await storedDocument()).settings).castAssignments).toEqual({})
  })

  it("a save that changes the cast writes the changed entries, and removing everything leaves the keys", async () => {
    await seed(realShape(bigCast(300)))
    await migrateProjectTts(env.AQUILLA_PG, "p1")
    const echoed = await clientRead()
    const before = await stamps()
    const cast = { ...castOf(echoed.settings), [cellId(5)]: "v-jesus", [cellId(900)]: "v-mary" }
    delete cast[cellId(6)]
    expect((await save({ ...echoed.settings, ttsSettings: { ...tts(echoed.settings), castAssignments: cast } }, echoed.version)).status).toBe(200)
    const after = await stamps()
    expect(written(before.entries, after.entries)).toEqual([`castAssignments//${cellId(5)}`, `castAssignments//${cellId(900)}`])
    expect(after.entries.has(`castAssignments//${cellId(6)}`)).toBe(false)
    expect(written(before.voices, after.voices)).toEqual([])

    const next = await clientRead()
    expect(castOf(next.settings)).toEqual(cast)
    // Deleting every voice and every line leaves the keys present and empty.
    // An absent key is ignored by the client overlay, which would go on
    // showing the voices the person just deleted.
    expect((await save({ ...next.settings, ttsSettings: { ...tts(next.settings), voices: [], castAssignments: {} } }, next.version)).status).toBe(200)
    const emptied = tts((await clientRead()).settings)
    expect(emptied.voices).toEqual([])
    expect(emptied.castAssignments).toEqual({})
    expect(await count("project_tts_voices")).toBe(0)
  })

  it("a save that does not carry ttsSettings leaves the voices alone", async () => {
    // A script or an older caller that sends a few keys must not delete a
    // project's voices by leaving the key out.
    await seed(realShape(bigCast(50)))
    await migrateProjectTts(env.AQUILLA_PG, "p1")
    const before = await clientRead()
    const result = await updateProjectSettingsShared(env.AQUILLA_PG, {
      projectId: "p1",
      settings: { ...OTHER_SETTINGS, validationCount: 4 },
      ifMatchVersion: before.version,
      updatedBy: 1,
    })
    expect(result.status).toBe("ok")
    const after = await clientRead()
    expect(after.settings.validationCount).toBe(4)
    expect(voicesOf(after.settings)).toEqual(VOICES)
    expect(Object.keys(castOf(after.settings))).toHaveLength(50)
  })
})

describe("AQU-2940: the lane read wall (AQU-2043) and who may edit", () => {
  const WALLED = { projectLeadsManageVoices: true }

  it("still hides a walled-off lane's voices, cast and default voice", async () => {
    await seed(realShape(bigCast(100)), WALLED)
    env.LANE_READ_WALL = "1"
    const unmoved = await clientRead("dan")
    await migrateProjectTts(env.AQUILLA_PG, "p1")
    const moved = await clientRead("dan")
    for (const seen of [unmoved, moved]) {
      const text = JSON.stringify(seen.settings.ttsSettings)
      expect(text).not.toContain("de-1")
      expect(text).not.toContain("hero")
      expect(Object.keys(tts(seen.settings).laneCastAssignments as Json)).toEqual(["", "es"])
      expect(tts(seen.settings).laneDefaultVoiceId).toEqual({ es: "es-1" })
      expect(voicesOf(seen.settings).map((voice) => voice.id)).toEqual(["narrator", "v-jesus", "v-mary", "es-1"])
    }
    // The move changed nothing about what dan is shown.
    expect(JSON.stringify(moved.settings.ttsSettings)).toBe(JSON.stringify(unmoved.settings.ttsSettings))
    // A maintainer is not behind the wall.
    expect(JSON.stringify((await clientRead("bob")).settings.ttsSettings)).toContain("de-1")
  })

  it("a lead edits voices and cast on a lane they can write, and nothing else", async () => {
    await seed(realShape(bigCast(100)), WALLED)
    env.LANE_READ_WALL = "1"
    // Allowed: the lead's own lane.
    expect((await edit([
      { op: "voice.put", voice: { id: "es-1", name: "Español", laneId: "ln-es" } },
      { op: "voice.put", voice: { id: "es-2", name: "Otra", laneId: "ln-es" } },
      { op: "entry.put", map: "laneCastAssignments", lane: "es", key: "guide", value: "es-2" },
      { op: "doc.set", key: "laneDefaultVoiceId", sub: "es", value: "es-2" },
    ], "dan")).status).toBe(200)

    // Refused: the hidden lane, a voice with no lane, the project-wide cast
    // and default, and any other voice setting.
    const refused: TtsOp[][] = [
      [{ op: "voice.put", voice: { id: "de-1", name: "Deutsch", laneId: "ln-de" } }],
      [{ op: "voice.delete", id: "de-1" }],
      [{ op: "voice.put", voice: { id: "de-2", name: "Neu", laneId: "ln-de" } }],
      [{ op: "entry.put", map: "laneCastAssignments", lane: "de", key: "hero", value: "es-1" }],
      [{ op: "entry.delete", map: "laneCastAssignments", lane: "de", key: "hero" }],
      [{ op: "doc.set", key: "laneDefaultVoiceId", sub: "de", value: "es-1" }],
      [{ op: "voice.put", voice: { id: "narrator", name: "Renamed" } }],
      [{ op: "entry.put", map: "castAssignments", key: cellId(1), value: "es-1" }],
      [{ op: "doc.set", key: "defaultVoiceId", value: "es-1" }],
      [{ op: "doc.set", key: "provider", value: "gemini" }],
      [{ op: "entry.put", map: "lineDelivery", key: cellId(1), value: { tags: ["shouts"] } }],
      // One allowed op does not carry a refused one through.
      [
        { op: "voice.put", voice: { id: "es-1", name: "Again", laneId: "ln-es" } },
        { op: "voice.delete", id: "de-1" },
      ],
    ]
    for (const ops of refused) expect((await edit(ops, "dan")).status).toBe(403)

    const read = tts((await clientRead("alice")).settings)
    const voices = read.voices as { id: string; name: string }[]
    expect(voices.find((voice) => voice.id === "es-1")?.name).toBe("Español")
    expect(voices.find((voice) => voice.id === "de-1")?.name).toBe("German")
    expect(voices.find((voice) => voice.id === "narrator")?.name).toBe("Narrator")
    expect(read.laneCastAssignments).toMatchObject({ es: { guide: "es-2" }, de: { hero: "de-1" } })
    expect(read.laneDefaultVoiceId).toEqual({ es: "es-2", de: "de-1" })
    expect(read.provider).toBe("inworld")
  })

  it("refuses a lead while the switch is off, and a contributor always", async () => {
    await seed(realShape({}))
    const ops = [{ op: "voice.put", voice: { id: "es-1", name: "Español", laneId: "ln-es" } }]
    expect((await edit(ops, "dan")).status).toBe(403)
    expect((await edit(ops, "carla")).status).toBe(403)
    expect((await edit(ops, "bob")).status).toBe(200)
    await env.AQUILLA_PG.prepare(
      "UPDATE project_settings SET settings = (settings::jsonb || '{\"projectLeadsManageVoices\":true}'::jsonb)::text WHERE project_id = 'p1'",
    ).run()
    expect((await edit(ops.map((op) => ({ ...op, voice: { ...op.voice, name: "Otra vez" } })), "carla")).status).toBe(403)
    expect((await edit(ops.map((op) => ({ ...op, voice: { ...op.voice, name: "Otra vez" } })), "dan")).status).toBe(200)
  })

  it("refuses someone who is not on the project", async () => {
    await seed(realShape({}))
    await seedUser(9, "mallory")
    expect((await edit([{ op: "voice.delete", id: "narrator" }], "mallory")).status).toBe(403)
    expect(await count("project_tts_voices")).toBe(0)
    expect(voicesOf((await clientRead()).settings)).toHaveLength(5)
  })
})

describe("AQU-2940: the limits that are left (AQU-1943)", () => {
  const manyVoices = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `v${i}`, name: `Voice ${i}` }))

  it("refuses another voice past the voice limit, and still lets that project rename and delete", async () => {
    await seed({ voices: manyVoices(MAX_TTS_VOICES + 5) })
    const grow = await edit([{ op: "voice.put", voice: { id: "one-more", name: "One more" } }])
    expect(grow.status).toBe(422)
    expect(((await grow.json()) as { error: string }).error).toContain(String(MAX_TTS_VOICES))
    expect(await count("project_tts_voices")).toBe(0)

    expect((await edit([{ op: "voice.put", voice: { id: "v3", name: "Renamed" } }])).status).toBe(200)
    expect((await edit([{ op: "voice.delete", id: "v4" }, { op: "voice.delete", id: "v5" }])).status).toBe(200)
    const voices = voicesOf((await clientRead()).settings)
    expect(voices).toHaveLength(MAX_TTS_VOICES + 3)
    expect(voices[3]?.name).toBe("Renamed")
  })

  it("a whole-document save is still refused for too many voices, and for a document over the size limit", async () => {
    await seed({ voices: manyVoices(3) })
    const seen = await clientRead()
    const tooMany = await save({ ...seen.settings, ttsSettings: { voices: manyVoices(MAX_TTS_VOICES + 1) } }, seen.version)
    expect(tooMany.status).toBe(422)
    // The size limit no longer counts the cast, but a voice is not a line.
    const fat = await save(
      { ...seen.settings, ttsSettings: { voices: [{ id: "v0", name: "x".repeat(MAX_TTS_SETTINGS_BYTES) }] } },
      seen.version,
    )
    expect(fat.status).toBe(422)
    // 31,000 cast lines, sent whole, are no longer over any limit.
    const cast = await save({ ...seen.settings, ttsSettings: { voices: manyVoices(3), castAssignments: bigCast() } }, seen.version)
    expect(cast.status).toBe(200)
    expect(await count("project_tts_entries")).toBe(31_000)
  })
})

describe("AQU-2940: readers with their own view of the settings", () => {
  it("a linked project inherits the same settings before and after, and voices are never copied", async () => {
    await seed(realShape(bigCast(200)))
    await env.AQUILLA_PG.prepare(
      "INSERT INTO projects (id, name, org_id, created_by, source_project_id, source_link_mode, source_link_consumes) VALUES ('p2', 'Downstream', 1, 1, 'p1', 'live', 'target')",
    ).run()
    const ownVoices = { voices: [{ id: "down-1", name: "Downstream voice" }], castAssignments: { [cellId(1)]: "down-1" } }
    await env.AQUILLA_PG.prepare(
      "INSERT INTO project_settings (project_id, settings, version, updated_by) VALUES ('p2', ?, 1, 1)",
    )
      .bind(JSON.stringify({ systemPrompt: "mine", inheritedFromLink: emptyInheritedFromLink(), ttsSettings: ownVoices }))
      .run()
    const upstreamSave = async (brief: string) => {
      const seen = await clientRead()
      expect((await save({ ...seen.settings, translationBrief: { summary: brief } }, seen.version)).status).toBe(200)
    }
    const downstream = async () => (await loadProjectSettings(env.AQUILLA_PG, "p2")).settings

    // Before: both projects hold their voices in the document. (The upstream's
    // save is its own move, so the downstream is the one read "before".)
    await env.AQUILLA_PG.prepare("UPDATE project_settings SET settings = settings WHERE project_id = 'p2'").run()
    const before = await downstream()
    expect(before.ttsSettings).toEqual(ownVoices)

    await upstreamSave("one")
    const inherited = await downstream()
    expect(inherited.translationBrief).toEqual({ summary: "one" })
    // The upstream's voices are this project's own business (INHERIT_NEVER).
    expect(inherited.ttsSettings).toEqual(ownVoices)

    await migrateProjectTts(env.AQUILLA_PG, "p2")
    expect(await downstream()).toEqual(inherited)

    await upstreamSave("two")
    const after = await downstream()
    expect(after.translationBrief).toEqual({ summary: "two" })
    expect(after.ttsSettings).toEqual(ownVoices)
    expect({ ...after, translationBrief: null }).toEqual({ ...inherited, translationBrief: null })
    const rows = await env.AQUILLA_PG.prepare(
      "SELECT voice_id FROM project_tts_voices WHERE project_id = 'p2'",
    ).all<{ voice_id: string }>()
    expect(rows.results.map((row) => row.voice_id)).toEqual(["down-1"])
  })

  it("the R2 sweep sees the same voice clips before and after the move", async () => {
    await seed({ ...realShape({}), voices: [...VOICES, { name: "no id", referenceAudioId: "clip-leftover" }] })
    const before = await loadVoiceRefs(env.AQUILLA_PG, "p1")
    expect([...before].sort()).toEqual(["clip-leftover", "clip-preview", "clip-reference"])
    await migrateProjectTts(env.AQUILLA_PG, "p1")
    expect([...(await loadVoiceRefs(env.AQUILLA_PG, "p1"))].sort()).toEqual([...before].sort())
    // A clip put on a voice through the per-item route is seen too.
    expect((await edit([{ op: "voice.put", voice: { id: "v-new", name: "New", designPreviewAudioId: "clip-new" } }])).status).toBe(200)
    expect((await loadVoiceRefs(env.AQUILLA_PG, "p1")).has("clip-new")).toBe(true)
  })
})

describe("AQU-2940: a worker that is live before migration 0226", () => {
  it("keeps saving into the document, and tells the client to send the whole value", async () => {
    await seed(realShape(bigCast(20)))
    await env.AQUILLA_PG.prepare("ALTER TABLE project_tts_voices RENAME TO project_tts_voices_absent").run()
    await env.AQUILLA_PG.prepare("ALTER TABLE project_tts_entries RENAME TO project_tts_entries_absent").run()
    try {
      const seen = await clientRead()
      expect(Object.keys(castOf(seen.settings))).toHaveLength(20)
      expect((await edit([{ op: "voice.delete", id: "v-mary" }])).status).toBe(501)
      const renamed = voicesOf(seen.settings).map((voice) => (voice.id === "v-mary" ? { ...voice, name: "Maria" } : voice))
      expect((await save({ ...seen.settings, ttsSettings: { ...tts(seen.settings), voices: renamed } }, seen.version)).status).toBe(200)
      // Stored where it always was.
      expect(voicesOf((await storedDocument()).settings)[2]?.name).toBe("Maria")
      expect(await loadVoiceRefs(env.AQUILLA_PG, "p1")).toEqual(new Set(["clip-preview", "clip-reference"]))
    } finally {
      await env.AQUILLA_PG.prepare("ALTER TABLE project_tts_voices_absent RENAME TO project_tts_voices").run()
      await env.AQUILLA_PG.prepare("ALTER TABLE project_tts_entries_absent RENAME TO project_tts_entries").run()
    }
    // Once the tables are there the same project moves on its next edit.
    expect((await edit([{ op: "voice.delete", id: "v-jesus" }])).status).toBe(200)
    expect(voicesOf((await clientRead()).settings).map((voice) => voice.name)).toEqual(["Narrator", "Maria", "Spanish", "German"])
  })
})
