// @vitest-environment node
//
// COMEANDSEE slice 2, row 77.D. The plan on 207-like shapes (pure), the
// grouped reads and the `file.rename` write against real Postgres (PGlite).
import { PGlite } from "@electric-sql/pglite"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { loadProjectSettings, updateProjectSettingsShared } from "../db/shared/projects"
import { TEST_PG_SESSION_SQL, testPgTemplate } from "../db/shared/test-pg-harness"
import { migrateProjectTts, writeTtsOps } from "../db/shared/tts-settings-rows"
import type { TtsOp } from "../db/shared/tts-ops"
import { PostgresDb, type AquillaDb, type PgExecutor } from "../db/shim/postgres"
import {
  dubTargetName,
  episodeBaseName,
  episodeFileIds,
  formatProjectPlan,
  listConversionCandidates,
  loadProjectFiles,
  loadProjectHoldings,
  planProjectConversion,
  renameEvent,
  renameEventId,
  episodePairs,
  loadConvertedDubs,
  loadInheritedCharacters,
  loadLineVoices,
  planLineVoices,
  writeLineVoices,
  writeInheritedCharacters,
  subtitlesTargetName,
  writeReferences,
  writeRenames,
  type ProjectFileRow,
} from "./dub-conversion"

const EP = "The Chosen 207 - Reckoning"
// UUIDv7-shaped ids: lexical order = creation order.
const SUB = "0190a000-0000-7000-8000-000000000001"
const CUE = "0190a000-0000-7000-8000-000000000002"
const CUE_NEWER = "0190a000-0000-7000-8000-000000000009"

function file(id: string, name: string, extra: Partial<ProjectFileRow> = {}): ProjectFileRow {
  return { id, name, role: null, anchor_file_id: null, deleted_at: null, cell_count: 0, filled_count: 0, approved_count: 0, ...extra }
}
function cue(id: string, name: string, anchor: string | null, extra: Partial<ProjectFileRow> = {}): ProjectFileRow {
  return file(id, name, { role: "audio-cues", anchor_file_id: anchor, ...extra })
}
const P = { projectId: "p207", projectName: "The Chosen · Arabic" }

describe("names", () => {
  it("strips a trailing · Subtitles once and adds each suffix", () => {
    expect(episodeBaseName(`${EP} · Subtitles`)).toBe(EP)
    expect(episodeBaseName(EP)).toBe(EP)
    expect(subtitlesTargetName(EP)).toBe(`${EP} · Subtitles`)
    expect(subtitlesTargetName(`${EP} · Subtitles`)).toBe(`${EP} · Subtitles`)
    expect(dubTargetName(`${EP} · Subtitles`)).toBe(`${EP} · Dub`)
  })
})

describe("planProjectConversion", () => {
  it("renames the 207 pair and keeps every count", () => {
    const files = [
      file(SUB, EP, { cell_count: 805, filled_count: 790, approved_count: 700 }),
      cue(CUE, `${EP} · audio cues`, SUB, { cell_count: 670 }),
      file("0190a000-0000-7000-8000-0000000000aa", "The Chosen 206"),
    ]
    const holdings = {
      byFile: new Map([
        [SUB, { takes: 0, approvedTakes: 0, castLines: 805 }],
        [CUE, { takes: 640, approvedTakes: 600, castLines: 670 }],
      ]),
      pairings: new Map([[`${SUB}→${CUE}`, 650]]),
    }
    const plan = planProjectConversion(P, files, holdings)
    expect(plan.refused).toEqual([])
    expect(plan.renames).toEqual([
      { fileId: SUB, from: EP, to: `${EP} · Subtitles` },
      { fileId: CUE, from: `${EP} · audio cues`, to: `${EP} · Dub` },
    ])
    expect(plan.episodes).toHaveLength(1)
    expect(plan.episodes[0]).toMatchObject({
      status: "convert",
      subtitles: { lines: 805, translated: 790, approved: 700, castLines: 805, becomes: `${EP} · Subtitles` },
      dub: { heardLines: 670, takes: 640, approvedTakes: 600, castLines: 670, becomes: `${EP} · Dub` },
      pairings: 650,
    })
    const text = formatProjectPlan(plan)
    expect(text).toContain(`"${EP}" (805 subtitle lines, 790 translated, 700 approved`)
    expect(text).toContain(`→ "${EP} · Dub"`)
    expect(text).toContain("650 → the link, Subtitles → Dub, one way")
    // Each file gets the other as a reference, keeping what it had.
    expect(plan.references).toEqual([
      { fileId: CUE, from: [], to: [SUB] },
      { fileId: SUB, from: [], to: [CUE] },
    ])
    expect(text).toContain("References      → 2 references added, so each file shows the other")
    expect(text).toContain("Nothing changes until the deploy runs it for real (2 renames, 0 character writes, 2 reference lists planned)")
  })

  it("skips an episode already converted, and renames only the half that is not", () => {
    const done = planProjectConversion(P, [
      file(SUB, `${EP} · Subtitles`, { references: ["other", CUE] }),
      cue(CUE, `${EP} · Dub`, SUB, { references: [SUB] }),
    ])
    expect(done.references).toEqual([])
    expect(done.renames).toEqual([])
    expect(done.episodes[0].status).toBe("already-converted")
    expect(formatProjectPlan(done)).toContain("already converted, skipped")

    const half = planProjectConversion(P, [file(SUB, `${EP} · Subtitles`, { references: ["other"] }), cue(CUE, `${EP} · audio cues`, SUB)])
    expect(half.renames).toEqual([{ fileId: CUE, from: `${EP} · audio cues`, to: `${EP} · Dub` }])
    // A file's own references are kept; only the other file is added.
    expect(half.references).toEqual([
      { fileId: CUE, from: [], to: [SUB] },
      { fileId: SUB, from: ["other"], to: ["other", CUE] },
    ])
  })

  it("converts the newest cue file and reports the older one it replaced, untouched", () => {
    const plan = planProjectConversion(P, [
      file(SUB, EP),
      cue(CUE, `${EP} · audio cues`, SUB),
      cue(CUE_NEWER, `${EP} · audio cues`, SUB),
    ])
    expect(plan.renames.map((r) => r.fileId)).toEqual([SUB, CUE_NEWER])
    expect(plan.refused).toEqual([expect.objectContaining({ fileId: CUE, reason: "replaced" })])
    expect(formatProjectPlan(plan)).toContain(`CANNOT CONVERT "${EP} · audio cues" (${CUE}): an older cue file`)
  })

  it("refuses an episode whose lines are kept in file storage, before any rename", () => {
    for (const [sub, dub] of [[true, false], [false, true]]) {
      const plan = planProjectConversion(P, [
        file(SUB, EP, { source_virtual: sub }),
        cue(CUE, `${EP} · audio cues`, SUB, { source_virtual: dub }),
      ])
      expect([plan.episodes, plan.renames, plan.references]).toEqual([[], [], []])
      expect(plan.refused).toMatchObject([{ fileId: CUE, reason: "lines-in-storage" }])
      expect(formatProjectPlan(plan)).toContain(`the lines of "${sub ? EP : `${EP} · audio cues`}" are kept in file storage`)
    }
  })

  it("reports a new-shape Dub as not checked when its lines are kept in file storage", () => {
    const stored = { source_virtual: true }
    const shapes: [string, string, Set<string>][] = [
      // As the app names a new Dub, and the same one renamed by a person since.
      [EP, `${EP} · Dub`, new Set()],
      ["Another title", "Another dub", new Set([CUE])],
    ]
    for (const [subtitles, dub, converted] of shapes) {
      const files = [file(SUB, subtitles, stored), cue(CUE, dub, SUB, stored)]
      const plan = planProjectConversion(P, files, { byFile: new Map(), pairings: new Map(), converted })
      expect([plan.refused, plan.episodes, plan.renames, plan.references, plan.characters, plan.voices])
        .toEqual([[], [], [], [], [], []])
      const text = formatProjectPlan(plan)
      expect(text).toContain(`"${dub}" (${CUE}): already looks like a Dub; its characters, references and voices were not checked`)
      expect(text).not.toMatch(/CANNOT CONVERT|nothing to do|no dubbing files|Nothing changes until/)
    }
  })

  it("ignores a deleted cue file entirely", () => {
    const plan = planProjectConversion(P, [
      file(SUB, EP),
      cue(CUE, `${EP} · audio cues`, SUB),
      cue(CUE_NEWER, `${EP} · audio cues`, SUB, { deleted_at: 1 }),
    ])
    expect(plan.renames.map((r) => r.fileId)).toEqual([SUB, CUE])
    expect(plan.refused).toEqual([])
  })

  it("refuses a cue file whose Subtitles file is deleted or missing", () => {
    const deleted = planProjectConversion(P, [file(SUB, EP, { deleted_at: 5 }), cue(CUE, `${EP} · audio cues`, SUB)])
    expect(deleted.renames).toEqual([])
    expect(deleted.refused).toEqual([expect.objectContaining({ fileId: CUE, reason: "anchor-deleted" })])
    expect(deleted.refused[0].detail).toContain("is deleted")

    const missing = planProjectConversion(P, [cue(CUE, `${EP} · audio cues`, "gone"), cue(CUE_NEWER, "orphan", null)])
    expect(missing.renames).toEqual([])
    expect(missing.refused.map((r) => r.reason)).toEqual(["anchor-missing", "anchor-missing"])
  })

  it("refuses a name another live file already has, and never hands one name out twice", () => {
    const taken = planProjectConversion(P, [
      file(SUB, EP),
      cue(CUE, `${EP} · audio cues`, SUB),
      file("0190a000-0000-7000-8000-0000000000bb", `${EP} · Dub`),
    ])
    expect(taken.renames).toEqual([])
    expect(taken.refused).toEqual([expect.objectContaining({ fileId: CUE, reason: "name-taken" })])
    expect(taken.refused[0].detail).toContain(`"${EP} · Dub" is already taken by another file`)

    // A deleted file does not hold its name.
    const freed = planProjectConversion(P, [
      file(SUB, EP),
      cue(CUE, `${EP} · audio cues`, SUB),
      file("0190a000-0000-7000-8000-0000000000bb", `${EP} · Dub`, { deleted_at: 3 }),
    ])
    expect(freed.renames).toHaveLength(2)

    // Two episodes with the same subtitle name: the first converts, the second is refused.
    const SUB2 = "0190a000-0000-7000-8000-000000000003"
    const CUE2 = "0190a000-0000-7000-8000-000000000004"
    const twins = planProjectConversion(P, [
      file(SUB, EP),
      cue(CUE, `${EP} · audio cues`, SUB),
      file(SUB2, EP),
      cue(CUE2, `${EP} · audio cues`, SUB2),
    ])
    expect(twins.renames.map((r) => r.fileId)).toEqual([SUB, CUE])
    expect(twins.refused).toEqual([expect.objectContaining({ fileId: CUE2, reason: "name-taken" })])
    expect(twins.refused[0].detail).toContain("a file this run renames")
  })

  it("asks holdings only for each live newest cue file and its anchor", () => {
    expect(episodeFileIds([file(SUB, EP), cue(CUE, "a", SUB), cue(CUE_NEWER, "b", SUB), file("x", "x")])).toEqual([CUE_NEWER, SUB])
  })
})

describe("the file.rename event", () => {
  it("has the app's payload and an id unique to its server_seq", () => {
    const e = renameEvent("p207", { fileId: CUE, from: `${EP} · audio cues`, to: `${EP} · Dub` }, "maintenance", 10, 7)
    expect(e).toEqual({
      id: renameEventId("p207", CUE, `${EP} · Dub`, 7),
      schemaVersion: 1,
      projectId: "p207",
      fileId: CUE,
      cellId: null,
      parentId: null,
      kind: "file.rename",
      author: "maintenance",
      payload: { name: `${EP} · Dub` },
      clientTs: 10,
      serverTs: 10,
      serverSeq: 7,
    })
    expect(renameEventId("p207", CUE, `${EP} · Dub`, 7)).toBe(e.id)
    expect(e.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(renameEventId("p207", CUE, `${EP} · Subtitles`, 7)).not.toBe(e.id)
    expect(renameEventId("p207", CUE, `${EP} · Dub`, 8)).not.toBe(e.id)
  })
})

describe("planLineVoices: a voice picked for one subtitle line", () => {
  type Line = { id: string; metadata?: { cast_name: string } }
  const line = (id: string, name?: string): Line => ({ id, ...(name ? { metadata: { cast_name: name } } : {}) })
  const library = ["v-baker", "v-pick", "v-a", "v-b", "v-default", "v-es", "v-own", "v-miller"].map((id) => ({ id, name: id }))
  /** One heard line `d`, the subtitles `subs` it performs, and a cast. */
  const plan = (
    tts: Parameters<typeof planLineVoices>[0],
    subs: Line[],
    dub: Line = line("d", "BAKER"),
    lanes: Parameters<typeof planLineVoices>[3] = [],
  ) => planLineVoices(tts && { voices: library, ...tts }, {
    dubLines: [dub],
    textForCue: new Map([["d", subs.map((s) => s.id)]]),
    subtitles: new Map(subs.map((s) => [s.id, s])),
  }, [], lanes)
  const put = (voiceId: string, lane: string | null = null) => ({ cellId: "d", lane, voiceId })

  it("carries the pick, and adds nothing where the character already says it", () => {
    const cast = { "character:BAKER": "v-baker" }
    expect(plan({ castAssignments: { ...cast, s: "v-pick" } }, [line("s", "BAKER")]).entries).toEqual([put("v-pick")])
    // Cast by character: the name is enough. Also when the line repeats it.
    expect(plan({ castAssignments: cast }, [line("s", "BAKER")])).toMatchObject({ entries: [], voicedBefore: 1, voicedAfter: 1 })
    expect(plan({ castAssignments: { ...cast, s: "v-baker" } }, [line("s", "BAKER")]).entries).toEqual([])
    // No cast at all, and a line with no subtitle.
    expect(plan(undefined, [line("s", "BAKER")]).entries).toEqual([])
    expect(plan({ castAssignments: { s: "v-pick" } }, []).entries).toEqual([])
  })

  it("counts a line voiced only through the carried pick", () => {
    expect(plan({ castAssignments: { s: "v-pick" } }, [line("s", "BAKER")])).toMatchObject({ voicedBefore: 0, voicedAfter: 1 })
  })

  it("keeps the Dub line's own voice, its own 'no voice' included", () => {
    expect(plan({ castAssignments: { s: "v-pick", d: "v-own" } }, [line("s", "BAKER")])).toMatchObject({ entries: [], keptOwn: 1 })
    expect(plan({ castAssignments: { s: "v-pick", d: "" } }, [line("s", "BAKER")])).toMatchObject({ entries: [], keptOwn: 1 })
    // A project-wide choice on the Dub line also stands against one language's pick.
    expect(plan({ castAssignments: { d: "v-own" }, laneCastAssignments: { es: { s: "v-es" } } }, [line("s", "BAKER")]).entries).toEqual([])
  })

  it("carries a deliberate 'no voice' so the character does not take the line back", () => {
    expect(plan({ castAssignments: { "character:BAKER": "v-baker", s: "" } }, [line("s", "BAKER")]))
      .toMatchObject({ entries: [put("")], voicedBefore: 1, voicedAfter: 0 })
  })

  it("keeps each language's pick in that language", () => {
    const tts = {
      castAssignments: { "character:BAKER": "v-baker" },
      laneCastAssignments: { "": { s: "v-default" }, es: { s: "v-es" }, fr: {} },
    }
    expect(plan(tts, [line("s", "BAKER")]).entries).toEqual([put("v-default", ""), put("v-es", "es")])
    // Own voice in one language: the other language still takes its pick.
    const own = { ...tts, laneCastAssignments: { ...tts.laneCastAssignments, es: { s: "v-es", d: "v-own" } } }
    expect(plan(own, [line("s", "BAKER")]).entries).toEqual([put("v-default", "")])
    // A language that recasts the character does not recast a project-wide line pick, on either file.
    const recast = { castAssignments: { s: "v-baker", "character:BAKER": "v-baker" }, laneCastAssignments: { es: { "character:BAKER": "v-new" } } }
    expect(plan(recast, [line("s", "BAKER")]).entries).toEqual([put("v-baker", "es")])
    // A language sent back to its default on a line with a project-wide pick.
    expect(plan({ castAssignments: { s: "v-pick" }, laneCastAssignments: { es: { s: "" } } }, [line("s", "BAKER")]).entries)
      .toEqual([put("v-pick"), put("", "es")])
  })

  describe("voices a language does not have", () => {
    const lanes = [{ id: "L-ar", legacyTag: "ar" }, { id: "L-es", legacyTag: "es" }]
    const voices = [
      { id: "v-ar", name: "Arabic only", laneId: "L-ar" },
      { id: "v-es", name: "Spanish only", laneId: "L-es" },
      { id: "v-all", name: "Everyone" },
    ]

    it("does not take a line to the narrator because of another language's voice", () => {
      // Spanish has no v-ar, so there its character speaks the subtitle.
      const tts = {
        voices,
        castAssignments: { s: "v-ar", "character:BAKER": "v-ar" },
        laneCastAssignments: { es: { "character:BAKER": "v-es" } },
      }
      expect(plan(tts, [line("s", "BAKER")], undefined, lanes).entries).toEqual([])
    })

    it("carries a pick only where it is heard", () => {
      const tts = {
        voices,
        castAssignments: { s: "v-ar", "character:BAKER": "v-all" },
        laneCastAssignments: { es: { s: "v-es" } },
      }
      expect(plan(tts, [line("s", "BAKER")], undefined, lanes).entries).toEqual([put("v-ar"), put("v-es", "es")])
    })

    it("gives a line its subtitles disagree on in one language their shared project-wide voice, unless it has one", () => {
      const subs = [line("s1", "BAKER"), line("s2", "BAKER")]
      const tts = { voices, castAssignments: { s1: "v-all", s2: "v-all" }, laneCastAssignments: { es: { s1: "v-es" } } }
      expect(plan(tts, subs, undefined, lanes)).toMatchObject({ entries: [put("v-all")], mixed: ["d"] })
      const cast = { ...tts, laneCastAssignments: { es: { s1: "v-all", s2: "v-es", "character:BAKER": "v-es" } } }
      expect(plan(cast, subs, undefined, lanes)).toMatchObject({ entries: [put("v-all", "ar")], mixed: ["d"] })
    })

    it("never copies a voice that no longer exists", () => {
      const tts = { voices, castAssignments: { s: "v-gone", "character:BAKER": "v-all" } }
      expect(plan(tts, [line("s", "BAKER")], undefined, lanes).entries).toEqual([])
    })
  })

  it("takes a voice from several subtitles only when they all have it", () => {
    const subs = [line("s1", "BAKER"), line("s2", "BAKER")]
    expect(plan({ castAssignments: { s1: "v-a", s2: "v-a" } }, subs).entries).toEqual([put("v-a")])
    expect(plan({ castAssignments: { s1: "v-a", s2: "v-b" } }, subs)).toMatchObject({ entries: [], mixed: ["d"] })
    // One of them unvoiced is also a disagreement.
    expect(plan({ castAssignments: { s1: "v-a" } }, subs)).toMatchObject({ entries: [], mixed: ["d"] })
    // Two characters, so the heard line has no name, but one voice for both.
    const two = { castAssignments: { "character:BAKER": "v-a", "character:MILLER": "v-a" } }
    expect(plan(two, [line("s1", "BAKER"), line("s2", "MILLER")], line("d")).entries).toEqual([put("v-a")])
  })

  it("leaves a Dub line that names another character with its own character", () => {
    const tts = { castAssignments: { s: "v-pick", "character:MILLER": "v-miller" } }
    expect(plan(tts, [line("s", "BAKER")], line("d", "MILLER")).entries).toEqual([])
    expect(plan(tts, [line("s")], line("d", "MILLER")).entries).toEqual([])
    // Only the Dub line is named and its character has no voice: the pick is all there is.
    const picks = { castAssignments: { s: "v-pick" }, laneCastAssignments: { es: { s: "v-es" } } }
    expect(plan(picks, [line("s")], line("d", "MILLER")).entries).toEqual([put("v-pick"), put("v-es", "es")])
  })
})

// ---------------------------------------------------------------------------
// Against Postgres

const SCHEMA = `
  CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE files (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, role TEXT, anchor_file_id TEXT,
    event_id TEXT NOT NULL DEFAULT 'seed', deleted_at BIGINT, updated_at BIGINT,
    cell_count INTEGER NOT NULL DEFAULT 0, filled_count INTEGER NOT NULL DEFAULT 0,
    approved_count INTEGER NOT NULL DEFAULT 0, meta TEXT NOT NULL DEFAULT '{}',
    source_virtual BOOLEAN NOT NULL DEFAULT FALSE
  );
  CREATE TABLE cells (
    project_id TEXT NOT NULL, file_id TEXT NOT NULL, cell_id TEXT NOT NULL, side TEXT NOT NULL,
    lane_id TEXT NOT NULL, metadata JSONB, tombstoned_at BIGINT, start_ms BIGINT, camera_state TEXT,
    PRIMARY KEY (project_id, file_id, cell_id, lane_id)
  );
  CREATE TABLE cell_audio (
    project_id TEXT NOT NULL, file_id TEXT NOT NULL, cell_id TEXT NOT NULL, audio_id TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0, role TEXT NOT NULL DEFAULT 'dub',
    validator_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, file_id, cell_id, audio_id)
  );
  CREATE TABLE cell_links (
    project_id TEXT NOT NULL, kind TEXT NOT NULL, from_file_id TEXT NOT NULL, from_cell_id TEXT NOT NULL,
    to_file_id TEXT NOT NULL, to_cell_id TEXT NOT NULL, linked INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (project_id, kind, from_file_id, from_cell_id, to_file_id, to_cell_id)
  );
  CREATE TABLE events (
    id TEXT PRIMARY KEY, schema_version INTEGER, project_id TEXT, file_id TEXT, cell_id TEXT,
    kind TEXT, author TEXT, payload TEXT, client_ts BIGINT, server_ts BIGINT, parent_id TEXT,
    server_seq BIGINT, provenance JSONB
  );
  CREATE TABLE project_seq_counters (project_id TEXT PRIMARY KEY, last_seq BIGINT NOT NULL);
  CREATE TABLE seq_allocations (
    project_id TEXT NOT NULL, first_seq BIGINT NOT NULL, last_seq BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`

function pgliteExecutor(pg: PGlite): PgExecutor {
  const wrap = (q: Pick<PGlite, "query" | "exec">): PgExecutor => ({
    async run(sql, params) {
      if (params.length === 0) {
        const last = (await q.exec(sql)).at(-1)
        return {
          rows: (last?.rows ?? []) as Record<string, unknown>[],
          rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
        }
      }
      const r = await q.query<Record<string, unknown>>(sql, params as unknown[])
      return { rows: r.rows, rowCount: (r as { affectedRows?: number }).affectedRows ?? r.rows.length }
    },
    begin: (fn) => pg.transaction((tx) => fn(wrap(tx as unknown as PGlite))) as Promise<never>,
  })
  return wrap(pg)
}

let pg: PGlite
let db: AquillaDb

async function seedFile(f: ProjectFileRow, projectId = "p207"): Promise<void> {
  await pg.query(
    `INSERT INTO files (id, project_id, name, role, anchor_file_id, deleted_at, cell_count, filled_count, approved_count)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [f.id, projectId, f.name, f.role, f.anchor_file_id, f.deleted_at, f.cell_count, f.filled_count, f.approved_count],
  )
}

beforeEach(async () => {
  pg = new PGlite({ parsers: { 20: (v: string) => Number(v), 1700: (v: string) => Number(v) } })
  await pg.exec(SCHEMA)
  db = new PostgresDb(pgliteExecutor(pg)) as unknown as AquillaDb
  await pg.query(`INSERT INTO projects (id, name) VALUES ('p207', 'The Chosen · Arabic'), ('plain', 'Tagalog NT')`)
  await seedFile(file(SUB, EP, { cell_count: 4, filled_count: 3, approved_count: 2 }))
  await seedFile(cue(CUE, `${EP} · audio cues`, SUB, { cell_count: 3 }))
  await seedFile(file("plain-1", "Genesis"), "plain")
  for (let i = 0; i < 4; i++) {
    await pg.query(`INSERT INTO cells VALUES ('p207', $1, $2, 'source', 'src', $3, NULL)`, [SUB, `s${i}`, JSON.stringify({ cast_name: "JESUS" })])
    await pg.query(`INSERT INTO cells VALUES ('p207', $1, $2, 'target', 'ar', NULL, NULL)`, [SUB, `s${i}`])
  }
  for (let i = 0; i < 3; i++) {
    await pg.query(`INSERT INTO cells VALUES ('p207', $1, $2, 'source', 'src', $3, NULL)`, [CUE, `c${i}`, JSON.stringify({ cast_name: "SIMON" })])
    await pg.query(`INSERT INTO cell_audio (project_id, file_id, cell_id, audio_id, validator_count) VALUES ('p207', $1, $2, $3, $4)`, [CUE, `c${i}`, `a${i}`, i === 0 ? 1 : 0])
    await pg.query(`INSERT INTO cell_links (project_id, kind, from_file_id, from_cell_id, to_file_id, to_cell_id) VALUES ('p207', 'performs', $1, $2, $3, $4)`, [CUE, `c${i}`, SUB, `s${i}`])
  }
  // Not counted: a deleted take, the programme audio, an unlinked pairing, a tombstoned cast line.
  await pg.query(`INSERT INTO cell_audio (project_id, file_id, cell_id, audio_id, deleted) VALUES ('p207', $1, 'c0', 'gone', 1)`, [CUE])
  await pg.query(`INSERT INTO cell_audio (project_id, file_id, cell_id, audio_id, role) VALUES ('p207', $1, 'c0', 'prog', 'source')`, [CUE])
  await pg.query(`INSERT INTO cell_links (project_id, kind, from_file_id, from_cell_id, to_file_id, to_cell_id, linked) VALUES ('p207', 'performs', $1, 'c0', $2, 's3', 0)`, [CUE, SUB])
  await pg.query(`INSERT INTO cells VALUES ('p207', $1, 'c9', 'source', 'src', '{"cast_name":"X"}', 5)`, [CUE])
})

afterEach(async () => {
  await pg.close()
})

describe("against Postgres", () => {
  it("leaves every unrelated file alone: other projects, other episodes, other audio files", async () => {
    // Same project: another episode with no cue file, and an ordinary audio file (no cue role).
    await seedFile(file("0190a000-0000-7000-8000-0000000000aa", "The Chosen 206"))
    await seedFile(file("0190a000-0000-7000-8000-0000000000bb", "Sermon audio", { role: "audio" }))
    await pg.query(`INSERT INTO cells VALUES ('p207', '0190a000-0000-7000-8000-0000000000bb', 'x0', 'source', 'src', '{"cast_name":""}', NULL)`)
    const snapshot = async () => ({
      files: (await pg.query(`SELECT * FROM files WHERE id NOT IN ($1, $2) ORDER BY id`, [SUB, CUE])).rows,
      cells: (await pg.query(`SELECT * FROM cells WHERE file_id NOT IN ($1, $2) ORDER BY file_id, cell_id`, [SUB, CUE])).rows,
    })
    const before = await snapshot()
    const files = await loadProjectFiles(db, "p207")
    const plan = planProjectConversion({ projectId: "p207", projectName: null }, files)
    await writeRenames(db, "p207", plan.renames, "maintenance")
    const pairs = episodePairs(files)
    await writeInheritedCharacters(db, "p207", pairs, "maintenance")
    expect(await snapshot()).toEqual(before)
    const touched = await pg.query<{ file_id: string }>(`SELECT DISTINCT file_id FROM events ORDER BY file_id`)
    expect(touched.rows.every((r) => r.file_id === SUB || r.file_id === CUE)).toBe(true)
  })

  it("lists only projects with a live cue file", async () => {
    expect(await listConversionCandidates(db)).toEqual([{ project_id: "p207", project_name: "The Chosen · Arabic", cue_files: 1 }])
    expect(await listConversionCandidates(db, { onlyProject: "plain" })).toEqual([])
  })

  it("counts what each file holds, grouped per file", async () => {
    const files = await loadProjectFiles(db, "p207")
    const holdings = await loadProjectHoldings(db, "p207", episodeFileIds(files))
    const plan = planProjectConversion({ projectId: "p207", projectName: null }, files, holdings)
    expect(plan.episodes[0]).toMatchObject({
      subtitles: { lines: 4, translated: 3, approved: 2, takes: 0, castLines: 4 },
      dub: { heardLines: 3, takes: 3, approvedTakes: 1, castLines: 3 },
      pairings: 3,
    })
  })

  it("writes file.rename events with a server_seq, renames the files, and a re-run finds nothing", async () => {
    const files = await loadProjectFiles(db, "p207")
    const plan = planProjectConversion({ projectId: "p207", projectName: null }, files)
    expect(await writeRenames(db, "p207", plan.renames, "maintenance")).toBe(2)

    const events = await pg.query<{ id: string; kind: string; file_id: string; payload: string; server_seq: number; author: string }>(
      `SELECT id, kind, file_id, payload, server_seq, author FROM events ORDER BY server_seq`,
    )
    expect(events.rows).toEqual([
      { id: renameEventId("p207", SUB, `${EP} · Subtitles`, 1), kind: "file.rename", file_id: SUB, payload: JSON.stringify({ name: `${EP} · Subtitles` }), server_seq: 1, author: "maintenance" },
      { id: renameEventId("p207", CUE, `${EP} · Dub`, 2), kind: "file.rename", file_id: CUE, payload: JSON.stringify({ name: `${EP} · Dub` }), server_seq: 2, author: "maintenance" },
    ])
    const names = await pg.query<{ id: string; name: string; event_id: string }>(`SELECT id, name, event_id FROM files WHERE project_id = 'p207' ORDER BY id`)
    expect(names.rows.map((r) => r.name)).toEqual([`${EP} · Subtitles`, `${EP} · Dub`])
    expect(names.rows[1].event_id).toBe(renameEventId("p207", CUE, `${EP} · Dub`, 2))
    expect((await pg.query(`SELECT * FROM seq_allocations`)).rows).toHaveLength(0)

    // Replaying the same renames writes no second copy.
    await writeRenames(db, "p207", plan.renames, "maintenance")
    expect((await pg.query(`SELECT count(*)::int AS n FROM events WHERE kind = 'file.rename'`)).rows[0]).toEqual({ n: 2 })
    // The references, both ways, as file.references.set events; a second
    // write and a re-plan find nothing to do.
    expect(await writeReferences(db, "p207", plan.references, "maintenance")).toBe(2)
    const metas = await pg.query<{ id: string; meta: string }>(`SELECT id, meta FROM files WHERE project_id = 'p207' ORDER BY id`)
    expect(metas.rows.map((r) => JSON.parse(r.meta).references)).toEqual([[CUE], [SUB]])
    expect((await pg.query(`SELECT count(*)::int AS n FROM events WHERE kind = 'file.references.set'`)).rows[0]).toEqual({ n: 2 })
    expect(await writeReferences(db, "p207", plan.references, "maintenance")).toBe(0)
    // And a re-plan finds nothing left to rename or add.
    const again = planProjectConversion({ projectId: "p207", projectName: null }, await loadProjectFiles(db, "p207"))
    expect(again.renames).toEqual([])
    expect(again.references).toEqual([])
    expect(again.episodes[0].status).toBe("already-converted")

    // Renamed back by hand, then converted again: a NEW event, in History.
    await pg.query(`UPDATE files SET name = $1 WHERE id = $2`, [EP, SUB])
    const back = planProjectConversion({ projectId: "p207", projectName: null }, await loadProjectFiles(db, "p207"))
    expect(await writeRenames(db, "p207", back.renames, "maintenance")).toBe(back.renames.length)
    expect(back.renames.length).toBeGreaterThan(0)
    expect((await pg.query(`SELECT count(*)::int AS n FROM events WHERE kind = 'file.rename'`)).rows[0]).toEqual({ n: 2 + back.renames.length })
    expect((await pg.query(`SELECT name FROM files WHERE id = $1`, [SUB])).rows[0]).toEqual({ name: `${EP} · Subtitles` })
  })

  // COMEANDSEE batch 2 (M3; Q106, board 82 E): a converted Dub's heard lines
  // take the character and camera of the subtitles they are paired with.
  it("fills each heard line's empty character/camera from its paired subtitles, once", async () => {
    await pg.query(`UPDATE cells SET camera_state = 'on', start_ms = 1000 WHERE file_id = $1 AND cell_id = 's0' AND side = 'source'`, [SUB])
    await pg.query(`UPDATE cells SET camera_state = 'off', start_ms = 2000 WHERE file_id = $1 AND cell_id = 's1' AND side = 'source'`, [SUB])
    await pg.query(`UPDATE cells SET metadata = NULL WHERE file_id = $1 AND cell_id = 'c1' AND side = 'source'`, [CUE])
    for (const [from, to] of [["s0", "c0"], ["s1", "c1"]]) {
      await pg.query(`INSERT INTO cell_links (project_id, kind, from_file_id, from_cell_id, to_file_id, to_cell_id) VALUES ('p207', 'text-audio', $1, $2, $3, $4)`, [SUB, from, CUE, to])
    }
    const files = await loadProjectFiles(db, "p207")
    const holdings = await loadProjectHoldings(db, "p207", episodeFileIds(files))
    holdings.inherited = await loadInheritedCharacters(db, "p207", episodePairs(files))
    const plan = planProjectConversion({ projectId: "p207", projectName: null }, files, holdings)
    expect(plan.episodes[0]!.inherits).toBe(2)
    expect(plan.characters).toEqual([{ fileId: CUE, changes: [
      { cellId: "c0", castName: "SIMON", cameraState: "on" },
      { cellId: "c1", castName: "JESUS", cameraState: "off" },
    ] }])
    expect(formatProjectPlan(plan)).toContain("2 heard lines take the character/camera of their paired subtitles")

    expect(await writeInheritedCharacters(db, "p207", episodePairs(files), "maintenance")).toBe(2)
    const rows = await pg.query<{ cell_id: string; cast: string | null; camera_state: string | null }>(
      `SELECT cell_id, metadata ->> 'cast_name' AS cast, camera_state FROM cells WHERE file_id = $1 AND side = 'source' AND cell_id IN ('c0','c1','c2') ORDER BY cell_id`, [CUE])
    expect(rows.rows).toEqual([
      { cell_id: "c0", cast: "SIMON", camera_state: "on" },
      { cell_id: "c1", cast: "JESUS", camera_state: "off" },
      { cell_id: "c2", cast: "SIMON", camera_state: null },
    ])
    const kinds = await pg.query<{ kind: string }>(`SELECT kind FROM events ORDER BY server_seq`)
    expect(kinds.rows.map((r) => r.kind)).toEqual(["cast.assign", "cast.assign"])
    // A re-run finds nothing left to fill.
    expect(await writeInheritedCharacters(db, "p207", episodePairs(files), "maintenance")).toBe(0)
  })

  describe("line voices", () => {
    const settingsDoc = {
      other: "kept",
      ttsSettings: {
        voices: [{ id: "v-baker", name: "BAKER" }, { id: "v-pick", name: "Second" }, { id: "v-mine", name: "Third" }],
        castAssignments: { "character:BAKER": "v-baker", s0: "v-pick", s1: "" },
        laneCastAssignments: { es: { s2: "v-pick" } },
      },
    }

    beforeEach(async () => {
      // A settings write touches many tables, so this runs on the real schema
      // (db/shared/test-pg-harness.ts) and not on the short copy above.
      await pg.close()
      pg = new PGlite({
        loadDataDir: await testPgTemplate(() => new PGlite()),
        parsers: { 20: (v: string) => Number(v), 1700: (v: string) => Number(v) },
      })
      await pg.exec(TEST_PG_SESSION_SQL)
      db = new PostgresDb(pgliteExecutor(pg)) as unknown as AquillaDb
      await pg.query(`INSERT INTO projects (id, name, created_by) VALUES ('p207', 'Made-up series', 1)`)
      await pg.query(
        `INSERT INTO files (id, project_id, name, role, anchor_file_id, event_id)
         VALUES ($1, 'p207', $3, 'source', NULL, 'seed'), ($2, 'p207', $4, 'audio-cues', $1, 'seed')`,
        [SUB, CUE, EP, `${EP} · audio cues`],
      )
      for (let i = 0; i < 3; i++) {
        await pg.query(
          `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, last_edit_at, metadata)
           VALUES ('p207', $1, $3, 'source', 'made-up words', 'seed', 0, '{"cast_name":"BAKER"}'),
                  ('p207', $2, $4, 'source', 'made-up words', 'seed', 0, NULL)`,
          [SUB, CUE, `s${i}`, `c${i}`],
        )
        await pg.query(
          `INSERT INTO cell_links (project_id, kind, from_file_id, from_cell_id, to_file_id, to_cell_id, origin, event_id, created_ts)
           VALUES ('p207', 'text-audio', $1, $2, $3, $4, 'auto', 'seed', 0)`,
          [SUB, `s${i}`, CUE, `c${i}`],
        )
      }
      await pg.query(`INSERT INTO project_settings (project_id, settings, version) VALUES ('p207', $1, 7)`, [JSON.stringify(settingsDoc)])
    })

    const planNow = async (voicesForConverted = false) => {
      const files = await loadProjectFiles(db, "p207")
      const holdings = await loadProjectHoldings(db, "p207", episodeFileIds(files))
      holdings.converted = await loadConvertedDubs(db, "p207", episodePairs(files))
      holdings.voices = await loadLineVoices(db, "p207", episodePairs(files))
      return { files, plan: planProjectConversion({ projectId: "p207", projectName: null }, files, holdings, { voicesForConverted }) }
    }

    it("writes them once and keeps every other setting", async () => {
      const { files, plan } = await planNow()
      expect(plan.voices).toEqual([{ fileId: CUE, entries: [
        { cellId: "c0", lane: null, voiceId: "v-pick" },
        { cellId: "c1", lane: null, voiceId: "" },
        { cellId: "c2", lane: "es", voiceId: "v-pick" },
      ] }])
      const text = formatProjectPlan(plan)
      expect(text).toContain('3 heard lines take the voice picked on their subtitles (3 entries: 2 project-wide, 1 for one language, 1 of them "no voice")')
      expect(text).toContain("heard lines with a voice: 0 now, 2 after")
      expect(text).toContain("3 voice entries")

      expect(await writeLineVoices(db, "p207", episodePairs(files))).toBe(3)
      const { settings, version } = await loadProjectSettings(db, "p207")
      expect(version).toBe(9)
      expect(settings).toEqual({
        ...settingsDoc,
        ttsSettings: {
          ...settingsDoc.ttsSettings,
          castAssignments: { ...settingsDoc.ttsSettings.castAssignments, c0: "v-pick", c1: "" },
          laneCastAssignments: { es: { s2: "v-pick", c2: "v-pick" } },
        },
      })
      // Again: no entry, no version.
      expect(await writeLineVoices(db, "p207", episodePairs(files))).toBe(0)
      expect((await loadProjectSettings(db, "p207")).version).toBe(9)
    })

    const pick = (key: string, value: string): TtsOp => ({ op: "entry.put", map: "castAssignments", key, value })
    const cast = async () =>
      ((await loadProjectSettings(db, "p207")).settings.ttsSettings as typeof settingsDoc.ttsSettings).castAssignments
    /** `db`, with `first` run just before its first call of `method`. */
    const racing = (method: "transaction" | "batch", first: () => Promise<unknown>) => {
      let raced = false
      return new Proxy(db, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key, target)
          if (typeof value !== "function") return value
          const call = value.bind(target) as (...args: unknown[]) => unknown
          if (key !== method || raced) return call
          return async (...args: unknown[]) => {
            raced = true
            await first()
            return call(...args)
          }
        },
      })
    }

    // The app's own pick: the version moves and the settings JSON does not.
    it.each([["already in rows", true], ["still in the document", false]])(
      "keeps a voice picked in the app after the plan was read (cast %s)", async (_, inRows) => {
        if (inRows) await migrateProjectTts(db, "p207")
        const pairs = episodePairs(await loadProjectFiles(db, "p207"))
        const raced = racing("transaction", () => writeTtsOps(db, {
          projectId: "p207", updatedBy: 1, ops: [pick("c0", "v-mine"), pick("unrelated", "v-mine")],
        }))
        expect(await writeLineVoices(raced, "p207", pairs)).toBe(2)
        expect(await cast()).toMatchObject({ c0: "v-mine", c1: "", unrelated: "v-mine" })
      },
    )

    it("is not undone by a whole-settings save that read the project before it", async () => {
      await migrateProjectTts(db, "p207")
      const pairs = episodePairs(await loadProjectFiles(db, "p207"))
      const before = await loadProjectSettings(db, "p207")
      const settings = structuredClone(before.settings)
      const theirs = (settings.ttsSettings as typeof settingsDoc.ttsSettings).castAssignments as Record<string, string>
      theirs.c0 = "v-mine"
      const stale = racing("batch", () => writeLineVoices(db, "p207", pairs))
      const saved = await updateProjectSettingsShared(stale, {
        projectId: "p207", settings, ifMatchVersion: before.version, updatedBy: "1",
      })
      expect(saved.status).toBe("conflict")
      expect(await cast()).toMatchObject({ c0: "v-pick", c1: "" })
    })

    it("does not read the episodes while it holds the lock", async () => {
      const [pair] = episodePairs(await loadProjectFiles(db, "p207"))
      let statements = 0
      const counting = new Proxy(db, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key, target)
          if (key !== "transaction") return typeof value === "function" ? value.bind(target) as unknown : value
          return (fn: (tx: AquillaDb) => Promise<number>) => target.transaction!((tx) => fn(new Proxy(tx, {
            get(inner, name) {
              if (name === "prepare") statements += 1
              const own: unknown = Reflect.get(inner, name, inner)
              return typeof own === "function" ? own.bind(inner) as unknown : own
            },
          })))
        },
      })
      const others = Array.from({ length: 49 }, (_, i) => ({ ...pair, dubId: `other-${i}` }))
      expect(await writeLineVoices(counting, "p207", [pair, ...others])).toBe(3)
      // The lock, the settings (two), the languages, the version, and one
      // insert per map written.
      expect(statements).toBe(7)
    })

    it("writes none of them when one fails", async () => {
      await pg.exec(`ALTER TABLE project_tts_entries ADD CONSTRAINT made_up CHECK (NOT (entry_key = 'c2'))`)
      const pairs = episodePairs(await loadProjectFiles(db, "p207"))
      await expect(writeLineVoices(db, "p207", pairs)).rejects.toThrow()
      expect(await cast()).toEqual(settingsDoc.ttsSettings.castAssignments)
      expect((await loadProjectSettings(db, "p207")).version).toBe(7)
    })

    it("still knows a converted episode after either file is renamed", async () => {
      const first = await planNow()
      expect(first.plan.voices).toHaveLength(1)
      await writeRenames(db, "p207", first.plan.renames, "maintenance")
      const rename = (id: string, name: string) => pg.query(`UPDATE files SET name = $1 WHERE id = $2`, [name, id])
      for (const [id, name] of [[SUB, "Another title"], [CUE, "Another dub"]]) {
        await rename(id, name)
        const { plan } = await planNow()
        expect(plan.renames.length).toBeGreaterThan(0)
        expect(plan.voices).toEqual([])
        expect(formatProjectPlan(plan)).toContain("not written, add --voices to write them")
      }
      expect((await planNow(true)).plan.voices).toHaveLength(1)
    })

    it("only reports them on an episode already converted, unless asked", async () => {
      await pg.query(`UPDATE files SET name = $1 WHERE id = $2`, [`${EP} · Subtitles`, SUB])
      await pg.query(`UPDATE files SET name = $1 WHERE id = $2`, [`${EP} · Dub`, CUE])
      const held = (await planNow()).plan
      expect(held.voices).toEqual([])
      expect(formatProjectPlan(held)).toContain("not written, add --voices to write them")
      const asked = (await planNow(true)).plan
      expect(asked.voices[0]?.entries).toHaveLength(3)
      expect(formatProjectPlan(asked)).toContain("heard lines with a voice: 0 now, 2 after")
    })
  })
})
