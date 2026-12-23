// AQU-2459: a virtual file keeps its source text in an R2 revision manifest, and
// `cells` holds a source row only for a line edited since the import. Readers
// that took `side = 'source'` rows as the whole file skipped such a file, or saw
// only its edited lines.
//
// Every case runs on both storages against the same expectations.

import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import app from "../index"
import { authHeader, jwtFor, seedUser } from "./helpers/db"
import { sqlStatements } from "./helpers/cookbook-sql"
import { AliasMap } from "../lib/agent/compress"
import { getCookbook } from "../lib/agent/docs"
import { runGuardedSql } from "../lib/agent/sql-guard"
import { selectCellPairs } from "../lib/agent/tools/select-cells"
import { loadCellDisplayIndex } from "../lib/contextual/activity-labels"
import { clearContextualReadCache } from "../lib/contextual/read-cache"
import { resolveSpanSeeds } from "../lib/contextual/tick"
import { getOrgPortfolios } from "../services/org-permissions"
import { listAutopilotCandidateFiles } from "../../../db/shared/contextual-runs"
import { resetVirtualSourceCacheForTests } from "../../../db/shared/virtual-source-store"
import type { AquillaStatement } from "../../../db/shim/postgres"
import { fileCountersRecomputeStmt } from "../../../sync-worker/src/events/event-projection"
import { fullProgressRecomputeStmts } from "../../../sync-worker/src/events/progress-projection"
import { buildVirtualFileProgressStmts } from "../../../sync-worker/src/events/virtual-progress"
import type { Env } from "../types"

type Storage = "row-stored" | "virtual"
const STORAGES: Storage[] = ["row-stored", "virtual"]

const P = "11111111-1111-4111-8111-111111111111"
const UP = "proj-vread-up"
const SRC_LANE = "vrsrc001"
const DEF_LANE = "vrdef001"
const FR_LANE = "vrfr0001"

interface Line {
  id: string
  text: string
  ref?: string
  type?: string
  paragraphStart?: boolean
}

const db = env.AQUILLA_PG
const run = (sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds).run()

async function insertSourceRow(projectId: string, fileId: string, lines: Line[], i: number) {
  const line = lines[i]
  await run(
    `INSERT INTO cells (project_id, file_id, cell_id, side, value, type, canonical_ref, anchor_cell_id,
                        sequence_index, event_id, last_edit_at, metadata)
     VALUES (?, ?, ?, 'source', ?, ?, ?, ?, ?, ?, 1000, ?::text::jsonb)`,
    projectId, fileId, line.id, line.text, line.type ?? "verse", line.ref ?? null, lines[i - 1]?.id ?? null,
    i, `e-${fileId}-${line.id}`, line.paragraphStart ? JSON.stringify({ paragraphStart: true }) : null,
  )
}

/** `edited`: a line somebody touched after the import, the case that gives a
 *  virtual file its first source row. */
async function seedFile(
  storage: Storage,
  fileId: string,
  lines: Line[],
  opts: { projectId?: string; kind?: string; edited?: string } = {},
) {
  const projectId = opts.projectId ?? P
  const virtual = storage === "virtual"
  await run(
    `INSERT INTO files (id, project_id, name, kind, event_id, created_at, updated_at, source_virtual, head_revision_n)
     VALUES (?, ?, ?, ?, 'e-file', 1000, 1000, ?, ?)`,
    fileId, projectId, fileId, opts.kind ?? "usfm", virtual, virtual ? 1 : null,
  )
  if (virtual) {
    const key = `vread/${projectId}/${fileId}/1`
    await run(
      `INSERT INTO file_revisions (project_id, file_id, revision_n, artifact_sha256, filter_stamp, options_hash,
                                   manifest_r2_key, unit_count, origin, event_id, author, created_at)
       VALUES (?, ?, 1, 'hash', 'usfm', 'opts', ?, ?, 'import', 'e-rev', 'lead', 1000)`,
      projectId, fileId, key, lines.length,
    )
    await env.SNAPSHOTS!.put(key, JSON.stringify({
      units: lines.map((l, i) => ({
        cellId: l.id, text: l.text, type: l.type ?? "verse", sequenceIndex: i, eventId: `e-${fileId}-${l.id}`,
        ...(l.ref ? { canonicalRef: l.ref } : {}),
        ...(l.paragraphStart ? { paragraphStart: true } : {}),
      })),
    }))
  }
  for (let i = 0; i < lines.length; i++) {
    if (!virtual || lines[i].id === opts.edited) await insertSourceRow(projectId, fileId, lines, i)
  }
  await recount(storage, projectId, fileId)
}

/** What the sync worker leaves on the file and progress rows after a write. */
async function recount(storage: Storage, projectId: string, fileId: string) {
  const stmts: AquillaStatement[] = storage === "virtual"
    ? (await buildVirtualFileProgressStmts(db, env.SNAPSHOTS!, { projectId, fileId, updatedAt: 2000 }))!
    : [fileCountersRecomputeStmt(db, projectId, fileId, 2000), ...fullProgressRecomputeStmts(db, projectId, fileId, 2000)]
  for (const stmt of stmts) await stmt.run()
}

async function translate(
  fileId: string,
  cellId: string,
  opts: { lane?: string; validated?: boolean; aiDrafted?: boolean } = {},
) {
  await run(
    `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, source_event_id, last_edit_at, validated, ai_drafted, lane_id)
     VALUES (?, ?, ?, 'target', 'traduit', ?, ?, 1500, ?, ?, ?)`,
    P, fileId, cellId, `t-${fileId}-${cellId}-${opts.lane ?? DEF_LANE}`, `e-${fileId}-${cellId}`,
    opts.validated ? 1 : 0, opts.aiDrafted ? 1 : 0, opts.lane ?? DEF_LANE,
  )
}

const VERSES: Line[] = [
  { id: "v1", text: "In the beginning was the Word", ref: "JHN 1:1" },
  { id: "v2", text: "He was with God", ref: "JHN 1:2" },
  { id: "v3", text: "All things were made through him", ref: "JHN 1:3" },
]
const PROSE: Line[] = Array.from({ length: 20 }, (_, i) => ({
  id: `p${i + 1}`, text: `Sentence ${i + 1}.`, type: "text", paragraphStart: i % 5 === 0,
}))

beforeEach(async () => {
  resetVirtualSourceCacheForTests()
  clearContextualReadCache()
  await seedUser(1, "lead")
  await seedUser(2, "translator")
  await run("INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Org', 1)")
  await run("INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (1, 1, 700, 1), (1, 2, 400, 1)")
  for (const id of [P, UP]) {
    await run("INSERT INTO projects (id, name, org_id, created_by) VALUES (?, ?, 1, 1)", id, id)
    await run("INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES (?, 1, 700, 1)", id)
  }
  await run(
    `INSERT INTO lanes (id, project_id, role, name, legacy_tag) VALUES
       (?, ?, 'source', 'English', NULL), (?, ?, 'target', 'French', '')`,
    SRC_LANE, P, DEF_LANE, P,
  )
})

const addSecondLanguage = () =>
  run("INSERT INTO lanes (id, project_id, role, name, legacy_tag) VALUES (?, ?, 'target', 'Spanish', 'es')", FR_LANE, P)

describe.each(STORAGES)("project-wide Autopilot on %s files", (storage) => {
  it("offers the files with work left in the lane, biggest first", async () => {
    await addSecondLanguage()
    await seedFile(storage, "f-one-left", VERSES)
    await seedFile(storage, "f-untouched", VERSES, { edited: "v2" })
    await seedFile(storage, "f-done", VERSES)
    for (const id of ["v1", "v2"]) await translate("f-one-left", id)
    for (const id of ["v1", "v2", "v3"]) await translate("f-done", id)
    for (const f of ["f-one-left", "f-done"]) await recount(storage, P, f)

    const left = async (laneId: string) =>
      (await listAutopilotCandidateFiles(db, P, { laneId })).map((f) => [f.fileId, f.untranslatedCells])
    expect(await left(DEF_LANE)).toEqual([["f-untouched", 3], ["f-one-left", 1]])
    // Another language's work says nothing about this one's.
    expect(await left(FR_LANE)).toEqual([["f-done", 3], ["f-one-left", 3], ["f-untouched", 3]])
  })

  it("offers a language added after the import, before anything is written in it", async () => {
    await seedFile(storage, "f-new-lane", VERSES)
    await addSecondLanguage()
    expect(await listAutopilotCandidateFiles(db, P, { laneId: FR_LANE })).toMatchObject([
      { fileId: "f-new-lane", untranslatedCells: 3 },
    ])
  })

  it("offers a spreadsheet only when its rows carry references, and never a catalog", async () => {
    await seedFile(storage, "f-scripture-sheet", VERSES, { kind: "xlsx" })
    await seedFile(storage, "f-plain-sheet", VERSES.map(({ id, text }) => ({ id, text })), { kind: "xlsx" })
    await seedFile(storage, "f-catalog", VERSES, { kind: "json" })
    expect((await listAutopilotCandidateFiles(db, P, { laneId: DEF_LANE })).map((f) => f.fileId)).toEqual([
      "f-scripture-sheet",
    ])
  })
})

describe.each(STORAGES)("the numbers before linking onto an existing file, from a %s upstream", (upstream) => {
  it.each(STORAGES)("to a %s file", async (own) => {
    await seedFile(upstream, "up-jhn", VERSES.map((l) => ({ ...l, id: `up-${l.id}` })), { projectId: UP, edited: "up-v2" })
    await seedFile(own, "own-jhn", VERSES)
    const res = await app.request(
      `/api/v2/projects/${P}/link-source/match`,
      {
        method: "POST",
        headers: authHeader(await jwtFor("lead")),
        body: JSON.stringify({ sourceProjectId: UP, files: [{ upstreamFileId: "up-jhn", fileId: "own-jhn" }] }),
      },
      env,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      files: [{ upstreamLines: 3, localLines: 3, same: 3, added: 0, kept: 0, canReplace: true }],
    })
  })
})

describe.each(STORAGES)("a project that leaves headings out, with %s files", (storage) => {
  const CHAPTER: Line[] = [
    { id: "h1", text: "The Word Became Flesh", type: "heading" },
    { id: "h2", text: "John the Baptist", type: "heading" },
    ...VERSES,
  ]
  const setCounting = (count: boolean) =>
    run(
      `INSERT INTO project_settings (project_id, settings, version) VALUES (?, ?, 1)
       ON CONFLICT (project_id) DO UPDATE SET settings = excluded.settings`,
      P, JSON.stringify({ countStructuralCells: count }),
    )

  async function record(cellId: string, votes: number) {
    await run(
      `INSERT INTO cell_audio (project_id, file_id, cell_id, audio_id, slot, url, duration_ms, selected, deleted,
                               event_id, created_ts, role, validator_count)
       VALUES (?, 'f1', ?, ?, 'recording', 'frontier-audio://a.wav', 1000, 1, 0, 'e', 1, 'dub', ?)`,
      P, cellId, `a-${cellId}`, votes,
    )
  }

  // h2 is edited, so on a virtual file one heading has a row and one does not.
  it("takes recorded headings off the audio totals", async () => {
    await seedFile(storage, "f1", CHAPTER, { edited: "h2" })
    for (const [id, votes] of [["h1", 1], ["h2", 0], ["v1", 1], ["v2", 0]] as const) await record(id, votes)
    await recount(storage, P, "f1")

    const totals = async () => {
      const row = (await getOrgPortfolios(env as unknown as Env, [1], { userId: 1, isAdmin: false })).find((p) => p.id === P)!
      return [row.audioCells, row.validatedAudioCells]
    }
    await setCounting(true)
    expect(await totals()).toEqual([4, 2])
    await setCounting(false)
    expect(await totals()).toEqual([2, 1])
  })

  it("takes machine-drafted headings off what a translator is shown", async () => {
    await run("INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 2, 400)", P)
    await run("INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level) VALUES (?, 2, ?, 400)", P, DEF_LANE)
    await seedFile(storage, "f1", CHAPTER, { edited: "h2" })
    for (const id of ["h1", "h2", "v1"]) await translate("f1", id, { aiDrafted: true })
    await recount(storage, P, "f1")

    env.LANE_READ_WALL = "1"
    try {
      const drafted = async () =>
        (await getOrgPortfolios(env as unknown as Env, [1], { userId: 2, isAdmin: false })).find((p) => p.id === P)!.aiDraftedCells
      await setCounting(true)
      expect(await drafted()).toBe(3)
      await setCounting(false)
      expect(await drafted()).toBe(1)
    } finally {
      env.LANE_READ_WALL = undefined
    }
  })
})

describe.each(STORAGES)("Autopilot on a %s file with one edited line", (storage) => {
  it("labels every line of the run's activity", async () => {
    await seedFile(storage, "f1", VERSES, { edited: "v2" })
    const index = await loadCellDisplayIndex(db, P, "f1", env.SNAPSHOTS)
    expect(VERSES.map((l) => index.tag(l.id))).toEqual(["JHN 1:1", "JHN 1:2", "JHN 1:3"])
  })

  it("cuts passages at every paragraph", async () => {
    await seedFile(storage, "f1", PROSE, { kind: "docx", edited: "p6" })
    const pairs = await selectCellPairs(db, P, { fileId: "f1", laneId: DEF_LANE, r2: env.SNAPSHOTS })
    const seeds = await resolveSpanSeeds(db, P, "f1", pairs, undefined, env.SNAPSHOTS)
    expect(seeds.map((s) => [s.startCellId, s.endCellId])).toEqual([["p1", "p10"], ["p11", "p20"]])
  })

  it("counts each line once when it says how ready the project is", async () => {
    await seedFile(storage, "f1", VERSES, { edited: "v2" })
    for (const id of ["v1", "v2"]) await translate("f1", id, { validated: true })
    await recount(storage, P, "f1")
    const res = await app.request(`/api/v2/projects/${P}/contextual/overview`, { headers: authHeader(await jwtFor("lead")) }, env)
    const { readiness } = (await res.json()) as { readiness: { items: Array<{ id: string; detail: string }> } }
    expect(readiness.items.find((i) => i.id === "examples")?.detail).toMatch(/^2 validated translations /)
  })
})

// The agent copies these queries as written, so one that joins on a source row
// tells it a virtual file has no work left, no examples and nothing stale.
describe("the agent's SQL recipes", () => {
  it.each(["drafting", "checking", "terminology"])("%s: every query finds the same lines on both storages", async (topic) => {
    // Drafting has none left: its two steps are the read and examples tools.
    const statements = sqlStatements(getCookbook(topic).text)
    const rows: Record<Storage, unknown[]> = { "row-stored": [], virtual: [] }
    for (const storage of STORAGES) {
      await run("DELETE FROM cells WHERE project_id = ?", P)
      await run("DELETE FROM files WHERE project_id = ?", P)
      await run("DELETE FROM file_revisions WHERE project_id = ?", P)
      await run("DELETE FROM cell_word_morph WHERE project_id = ?", P)
      resetVirtualSourceCacheForTests()
      await seedFile(storage, "f1", VERSES, { edited: "v2" })
      await translate("f1", "v1", { validated: true })
      await translate("f1", "v2")
      await run("UPDATE cells SET source_event_id = 'e-older' WHERE project_id = ? AND cell_id = 'v2' AND side = 'target'", P)
      await translate("f1", "v3")
      await run("UPDATE cells SET value = '' WHERE project_id = ? AND cell_id = 'v3' AND side = 'target'", P)
      await run(
        `INSERT INTO cell_word_morph (project_id, file_id, cell_id, word_seq, surface, lemma)
         VALUES (?, 'f1', 'v1', 1, 'λόγος', 'λόγος')`,
        P,
      )
      for (const sql of statements) {
        const asked = sql
          .replaceAll("<BOOK> 4:", "JHN 1:").replaceAll("word1 | word2", "beginning | word")
          .replaceAll("phrase & words", "traduit").replaceAll("stem:*", "tradui:*")
        const r = await runGuardedSql(db, asked, { projectId: P, fileId: "f1", userId: 1 }, new AliasMap())
        if (!r.ok) throw new Error(`${sql}\n${JSON.stringify(r)}`)
        rows[storage].push({ sql, rows: r.rows })
      }
    }
    expect(rows.virtual).toEqual(rows["row-stored"])
  })
})
