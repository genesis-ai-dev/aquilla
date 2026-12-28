// Semantic tools (read / examples / search / draft) — the recipes-as-code
// layer. WHY: these encode what the old prompt taught the model to derive by
// hand; each behavior pinned here (display order, ref scoping, status
// classification, validated-first retrieval, draft staging through the same
// lint path as a hand emit) is one the model can no longer get wrong.

import { env } from "cloudflare:test"
import { createDoc } from "../../../db/shared/knowledge"
import { knowledgeBlock } from "../../../db/shared/prompt-blocks"
import { describe, it, expect, afterEach, vi } from "vitest"
import { seedUser } from "./helpers/db"
import { AliasMap } from "../lib/agent/compress"
import type { EmitStageContext } from "../lib/agent/emit-stage"
import { parseRefRange, orderPairs, selectCellPairs, statusOf, type CellPair } from "../lib/agent/tools/select-cells"
import { executeRead, resolveScope } from "../lib/agent/tools/read"
import { executeExamples, orTsquery } from "../lib/agent/tools/examples"
import { executeSearch } from "../lib/agent/tools/search"
import { executeDraft } from "../lib/agent/tools/draft"
import { _test as agentRouteTest } from "../routes/agent"
import { migrateProjectConcepts } from "../../../sync-worker/src/events/migrate-concepts"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const FILE = "22222222-2222-4222-8222-222222222222"

const CELLS = [
  // cell_id suffix, ref, source, target, validated, seq
  { id: "c1", ref: "MRK 4:1", source: "And he began again to teach", target: "Y comenzó otra vez a enseñar", validated: 1 },
  { id: "c2", ref: "MRK 4:2", source: "And he taught them many things", target: "Y les enseñaba muchas cosas", validated: 0 },
  { id: "c3", ref: "MRK 4:3", source: "Listen! Behold, a sower went out to sow", target: "", validated: 0 },
  { id: "c10", ref: "MRK 4:10", source: "And when he was alone", target: "", validated: 0 },
] as const

function cellId(suffix: string): string {
  return `33333333-3333-4333-8333-${suffix.padStart(12, "0")}`
}

async function seedWorld() {
  await seedUser(1, "alice")
  await env.AQUILLA_PG.prepare(`INSERT INTO projects (id, name, created_by) VALUES (?, 'P', 1)`).bind(PROJECT).run()
  await env.AQUILLA_PG.prepare(
    `INSERT INTO files (id, project_id, name, book_code, event_id) VALUES (?, ?, 'Mark', 'MRK', ?)`,
  )
    .bind(FILE, PROJECT, crypto.randomUUID())
    .run()
  for (const c of CELLS) {
    const id = cellId(c.id)
    await env.AQUILLA_PG.prepare(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, canonical_ref, event_id, last_edit_at)
       VALUES (?, ?, ?, 'source', ?, ?, ?, 0)`,
    )
      .bind(PROJECT, FILE, id, c.source, c.ref, crypto.randomUUID())
      .run()
    await env.AQUILLA_PG.prepare(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, canonical_ref, event_id, validated, last_edit_at)
       VALUES (?, ?, ?, 'target', ?, ?, ?, ?, 0)`,
    )
      .bind(PROJECT, FILE, id, c.target, c.ref, crypto.randomUUID(), c.validated)
      .run()
  }
}

function toolCtx(lane: string = "") {
  return { projectId: PROJECT, focusedFileId: FILE, lane, aliases: new AliasMap() }
}

afterEach(() => vi.restoreAllMocks())

describe("parseRefRange / orderPairs / statusOf (pure)", () => {
  it("parses book / chapter / verse-range refs", () => {
    expect(parseRefRange("MRK")).toEqual({ book: "MRK" })
    expect(parseRefRange("mrk 4")).toEqual({ book: "MRK", chapter: 4 })
    expect(parseRefRange("MRK 4:5")).toEqual({ book: "MRK", chapter: 4, verseFrom: 5, verseTo: 5 })
    expect(parseRefRange("MRK 4:1-20")).toEqual({ book: "MRK", chapter: 4, verseFrom: 1, verseTo: 20 })
    expect(parseRefRange("1CO 13")).toEqual({ book: "1CO", chapter: 13 })
    expect(parseRefRange("garbage!!")).toBeNull()
  })

  it("orders scripture numerically (4:10 after 4:2, not lexically)", () => {
    const pair = (ref: string): CellPair => ({
      cellId: ref, canonicalRef: ref, sequenceIndex: null, anchorCellId: null,
      source: "s", target: "", validated: false, aiDrafted: false,
      sourceHead: null, targetBasedOn: null, hasTargetRow: false,
    })
    const ordered = orderPairs([pair("MRK 4:10"), pair("MRK 4:2"), pair("MRK 4:1")])
    expect(ordered.map((p) => p.canonicalRef)).toEqual(["MRK 4:1", "MRK 4:2", "MRK 4:10"])
  })

  it("classifies status: stale when the source head moved past the commit base", () => {
    const base: CellPair = {
      cellId: "x", canonicalRef: null, sequenceIndex: null, anchorCellId: null,
      source: "s", target: "t", validated: false, aiDrafted: false,
      sourceHead: "e2", targetBasedOn: "e1", hasTargetRow: true,
    }
    expect(statusOf(base)).toBe("stale")
    expect(statusOf({ ...base, targetBasedOn: "e2" })).toBe("translated")
    expect(statusOf({ ...base, target: "" })).toBe("untranslated")
    expect(statusOf({ ...base, validated: true })).toBe("validated")
    expect(statusOf({ ...base, targetBasedOn: "e2", aiDrafted: true })).toBe("drafted")
  })
})

describe("executeRead", () => {
  it("returns display-ordered rows with status, aliases in text, real ids in data", async () => {
    await seedWorld()
    const ctx = toolCtx()
    const out = await executeRead(env.AQUILLA_PG, { ref: "MRK 4" }, ctx)
    expect(out.ok).toBe(true)
    expect(out.data?.cells?.map((c) => c.ref)).toEqual(["MRK 4:1", "MRK 4:2", "MRK 4:3", "MRK 4:10"])
    expect(out.data?.cells?.[0]).toMatchObject({ cellId: cellId("c1"), status: "validated" })
    expect(out.data?.cells?.[2]).toMatchObject({ status: "untranslated" })
    // Model text carries aliases, never raw UUIDs.
    expect(out.text).toContain("#c1")
    expect(out.text).not.toContain(cellId("c1"))
  })

  it("scopes by verse range and filters by status", async () => {
    await seedWorld()
    const out = await executeRead(
      env.AQUILLA_PG,
      { ref: "MRK 4:1-5", filter: "untranslated" },
      toolCtx(),
    )
    expect(out.data?.cells).toHaveLength(1) // 4:10 outside range; only 4:3 untranslated
    expect(out.data?.cells?.[0].ref).toBe("MRK 4:3")
  })

  it("resolves the file by book code when no file is focused", async () => {
    await seedWorld()
    const out = await executeRead(env.AQUILLA_PG, { ref: "MRK 4:1" }, {
      projectId: PROJECT,
      lane: "",
      aliases: new AliasMap(),
    })
    expect(out.ok).toBe(true)
    expect(out.data?.cells?.[0].ref).toBe("MRK 4:1")
  })

  // The import pipeline never populates files.book_code (file.create projects
  // it as NULL), so ref-scope resolution MUST work without it: fall back to a
  // book-code-shaped file name, then to the file whose cells carry "MRK …"
  // canonical refs.
  it("resolves by file name when book_code is null (name = book code)", async () => {
    await seedWorld()
    await env.AQUILLA_PG.prepare(`UPDATE files SET book_code = NULL, name = 'MRK.usfm' WHERE id = ?`)
      .bind(FILE)
      .run()
    const out = await executeRead(env.AQUILLA_PG, { ref: "MRK 4:1" }, {
      projectId: PROJECT,
      lane: "",
      aliases: new AliasMap(),
    })
    expect(out.ok).toBe(true)
    expect(out.data?.cells?.[0].ref).toBe("MRK 4:1")
  })

  it("resolves by cells' canonical refs when neither book_code nor name match", async () => {
    await seedWorld()
    await env.AQUILLA_PG.prepare(`UPDATE files SET book_code = NULL, name = 'Gospel of Mark' WHERE id = ?`)
      .bind(FILE)
      .run()
    const out = await executeRead(env.AQUILLA_PG, { ref: "MRK 4" }, {
      projectId: PROJECT,
      lane: "",
      aliases: new AliasMap(),
    })
    expect(out.ok).toBe(true)
    expect(out.data?.cells?.map((c) => c.ref)).toEqual(["MRK 4:1", "MRK 4:2", "MRK 4:3", "MRK 4:10"])
  })
})

// The QA-sweep playbook (docs-playbooks.ts) has the agent call
// read({filter:'flagged'}) to find rule violations, then waive the false
// positives. statusOf never produced "flagged", so that read always came back
// empty and the sweep skipped every violation without saying so.
describe("read filter:'flagged' — rule violations for the QA sweep", () => {
  it("lists drafted cells that break an enabled rule, names the rule, and drops a waived one", async () => {
    await seedWorld()
    // c2 is an unreviewed AI draft: the work the sweep exists to check.
    await env.AQUILLA_PG.prepare(
      `UPDATE cells SET ai_drafted = 1 WHERE project_id = ? AND cell_id = ? AND side = 'target'`,
    )
      .bind(PROJECT, cellId("c2"))
      .run()
    // Shaped like the SPA's TranslationRule (src/lib/parsers/types.ts).
    const rules = [
      { id: "rule-ensenaba", name: "Avoid enseñaba", scope: "project", enabled: true, check: { type: "target-forbids", targetPattern: "enseñaba" } },
      // c1 breaks this one too, but a person validated c1: an endorsement
      // outranks a lint flag, the same way it outranks stale.
      { id: "rule-comenzo", name: "Avoid comenzó", scope: "project", enabled: true, check: { type: "target-forbids", targetPattern: "comenzó" } },
      // c2 breaks this one too, but it is pinned to another lane (AQU-609).
      { id: "rule-fr-only", name: "Avoid muchas", scope: "lane", lane: "fr", enabled: true, check: { type: "target-forbids", targetPattern: "muchas" } },
    ]
    await env.AQUILLA_PG.prepare(
      `INSERT INTO project_settings (project_id, settings, version, updated_by) VALUES (?, ?, 1, 1)`,
    )
      .bind(PROJECT, JSON.stringify({ rules }))
      .run()

    const flagged = await executeRead(env.AQUILLA_PG, { ref: "MRK 4", filter: "flagged" }, toolCtx())
    expect(flagged.data?.cells?.map((c) => [c.ref, c.status])).toEqual([["MRK 4:2", "flagged"]])
    // The playbook's next step waives by rule id, so the row must name the rule.
    expect(flagged.text).toContain("rule-ensenaba")
    expect(flagged.text).not.toContain("rule-fr-only")

    // AQU-1740: a waiver that accepted ONE occurrence must not silence the rule
    // for the agent's whole-cell lint — `lintDraft` tests patterns and never
    // collects the matched text, so it has no finding to compare against and
    // the conservative read is to keep flagging.
    await env.AQUILLA_PG.prepare(
      `INSERT INTO cell_waivers (project_id, file_id, cell_id, rule_id, match_hash, reason, waived_by, waived_ts)
       VALUES (?, ?, ?, 'rule-ensenaba', 'abc123', 'this one occurrence is fine', 'alice', 0)`,
    )
      .bind(PROJECT, FILE, cellId("c2"))
      .run()
    const afterPerFinding = await executeRead(env.AQUILLA_PG, { ref: "MRK 4", filter: "flagged" }, toolCtx())
    expect(afterPerFinding.data?.cells?.map((c) => c.ref)).toEqual(["MRK 4:2"])
    await env.AQUILLA_PG.prepare(
      `DELETE FROM cell_waivers WHERE project_id = ? AND match_hash = 'abc123'`,
    )
      .bind(PROJECT)
      .run()

    // A cell-wide waiver (match_hash '') is how the sweep clears a false
    // positive, so it must drop the cell.
    await env.AQUILLA_PG.prepare(
      `INSERT INTO cell_waivers (project_id, file_id, cell_id, rule_id, match_hash, reason, waived_by, waived_ts)
       VALUES (?, ?, ?, 'rule-ensenaba', '', 'correct in this context', 'alice', 0)`,
    )
      .bind(PROJECT, FILE, cellId("c2"))
      .run()
    const afterWaive = await executeRead(env.AQUILLA_PG, { ref: "MRK 4", filter: "flagged" }, toolCtx())
    expect(afterWaive.data?.cells).toEqual([])
  })


  // AQU-609: a lane-pinned rule applies only in its own lane. The test above
  // runs in the default lane, so it still passes if read.ts hands rulesForLane
  // '' instead of ctx.lane. This one runs in lane "es".
  it("applies a rule pinned to the run's lane, never one pinned to another lane", async () => {
    await seedWorld()
    for (const c of CELLS) {
      await env.AQUILLA_PG.prepare(
        `INSERT INTO cells (project_id, file_id, cell_id, side, value, canonical_ref, event_id, last_edit_at, lane_id) VALUES (?, ?, ?, 'target', ?, ?, ?, 0, (SELECT aquilla_test_resolve_target_lane(?, 'es')))`,
      )
        .bind(PROJECT, FILE, cellId(c.id), c.target, c.ref, crypto.randomUUID(), PROJECT)
        .run()
    }
    const rules = [
      { id: "rule-es-only", name: "Avoid enseñaba", scope: "lane", lane: "es", enabled: true, check: { type: "target-forbids", targetPattern: "enseñaba" } },
      // c1 says "comenzó": it shows up if the French lane's rule leaks in.
      { id: "rule-fr-only", name: "Avoid comenzó", scope: "lane", lane: "fr", enabled: true, check: { type: "target-forbids", targetPattern: "comenzó" } },
    ]
    await env.AQUILLA_PG.prepare(
      `INSERT INTO project_settings (project_id, settings) VALUES (?, ?)
       ON CONFLICT (project_id) DO UPDATE SET settings = EXCLUDED.settings`,
    )
      .bind(PROJECT, JSON.stringify({ rules }))
      .run()

    const flagged = await executeRead(env.AQUILLA_PG, { ref: "MRK 4", filter: "flagged" }, toolCtx("es"))
    expect(flagged.data?.cells?.map((c) => [c.ref, c.status])).toEqual([["MRK 4:2", "flagged"]])
    expect(flagged.text).toContain("rule-es-only")
    expect(flagged.text).not.toContain("rule-fr-only")

    // Production passes lanes.id. The rule stays pinned to the tag "es".
    const laneRow = await env.AQUILLA_PG.prepare(
      `SELECT id FROM lanes WHERE project_id = ? AND role = 'target' AND legacy_tag = 'es'`,
    )
      .bind(PROJECT)
      .first<{ id: string }>()
    expect(laneRow?.id).toBeTruthy()
    expect(laneRow!.id).not.toBe("es")
    const byId = await executeRead(env.AQUILLA_PG, { ref: "MRK 4", filter: "flagged" }, toolCtx(laneRow!.id))
    expect(byId.data?.cells?.map((c) => [c.ref, c.status])).toEqual([["MRK 4:2", "flagged"]])
    expect(byId.text).toContain("rule-es-only")
    expect(byId.text).not.toContain("rule-fr-only")
  })
})

// AQU-1727: `flagged` shipped dead. The read schema offered it and the QA-sweep
// playbook told the agent to use it, but it never matched a cell. To the agent,
// an empty read looks like a clean file ("0 of N cells match"), so it cannot
// tell a dead filter from a done one. This test runs every filter the schema
// offers against a file with one cell of each kind. If you add a filter, add a
// cell here that it matches. If a filter can never match a cell, do not offer it.
describe("read filters — every filter the schema offers can return a cell", () => {
  function advertisedReadFilters(): string[] {
    const read = agentRouteTest
      .buildTools(false)
      .map((t) => (t.function ?? {}) as { name?: string; parameters?: { properties?: { filter?: { enum?: string[] } } } })
      .find((f) => f.name === "read")
    return read?.parameters?.properties?.filter?.enum ?? []
  }

  it("returns cells for every advertised filter, and only cells with that status", async () => {
    await seedWorld()
    // MRK 4 becomes: c1 validated, c2 drafted (and breaks a rule), c3 untranslated, c10 stale.
    await env.AQUILLA_PG.prepare(
      `UPDATE cells SET ai_drafted = 1 WHERE project_id = ? AND cell_id = ? AND side = 'target'`,
    )
      .bind(PROJECT, cellId("c2"))
      .run()
    // Stale: c10's translation was made against an older revision of its source.
    await env.AQUILLA_PG.prepare(
      `UPDATE cells SET value = 'Y cuando estuvo solo', source_event_id = ?
       WHERE project_id = ? AND cell_id = ? AND side = 'target'`,
    )
      .bind(crypto.randomUUID(), PROJECT, cellId("c10"))
      .run()
    const rules = [
      { id: "rule-ensenaba", name: "Avoid enseñaba", scope: "project", enabled: true, check: { type: "target-forbids", targetPattern: "enseñaba" } },
    ]
    await env.AQUILLA_PG.prepare(`INSERT INTO project_settings (project_id, settings) VALUES (?, ?)`)
      .bind(PROJECT, JSON.stringify({ rules }))
      .run()

    const filters = advertisedReadFilters()
    // An empty list would make this test check nothing.
    expect(filters.length).toBeGreaterThan(0)

    const dead: string[] = []
    for (const filter of filters) {
      const out = await executeRead(env.AQUILLA_PG, { ref: "MRK 4", filter }, toolCtx())
      const statuses = out.data?.cells?.map((c) => c.status) ?? []
      const works =
        filter === "all"
          ? out.ok && statuses.length === CELLS.length
          : out.ok && statuses.length > 0 && statuses.every((s) => s === filter)
      if (!works) dead.push(`${filter}: ${out.ok ? `[${statuses.join(", ")}]` : out.text}`)
    }
    expect(dead).toEqual([])
  })
})

// AQU-846 — the agent drafted five verses into Mark while the user had Genesis
// open, then the approval card never said where they were going. These pin the
// resolution half: the open file wins, an explicitly named file still wins over
// it, and an unanchored request must ask rather than pick.
describe("resolveScope — target-file resolution (AQU-846)", () => {
  const GEN_FILE = "44444444-4444-4444-8444-444444444444"

  async function seedGenesis() {
    await env.AQUILLA_PG.prepare(
      `INSERT INTO files (id, project_id, name, book_code, event_id) VALUES (?, ?, 'Genesis', 'GEN', ?)`,
    )
      .bind(GEN_FILE, PROJECT, crypto.randomUUID())
      .run()
    const id = "55555555-5555-4555-8555-555555555555"
    for (const side of ["source", "target"] as const) {
      await env.AQUILLA_PG.prepare(
        `INSERT INTO cells (project_id, file_id, cell_id, side, value, canonical_ref, event_id, last_edit_at)
         VALUES (?, ?, ?, ?, ?, 'GEN 1:1', ?, 0)`,
      )
        .bind(PROJECT, GEN_FILE, id, side, side === "source" ? "In the beginning" : "", crypto.randomUUID())
        .run()
    }
  }

  it("keeps a same-book ref in the OPEN file instead of re-resolving by book code", async () => {
    await seedWorld()
    await seedGenesis()
    // A second Genesis file the book-code lookup could land on instead.
    await env.AQUILLA_PG.prepare(
      `INSERT INTO files (id, project_id, name, book_code, event_id) VALUES (?, ?, 'Genesis (draft)', 'GEN', ?)`,
    )
      .bind("66666666-6666-4666-8666-666666666666", PROJECT, crypto.randomUUID())
      .run()

    const scope = await resolveScope(env.AQUILLA_PG, { ref: "GEN 1" }, {
      projectId: PROJECT,
      focusedFileId: GEN_FILE,
      lane: "",
      aliases: new AliasMap(),
    })
    expect(scope.ok).toBe(true)
    expect(scope.ok && scope.fileId).toBe(GEN_FILE)
  })

  it("still honours a ref that names a DIFFERENT book than the open file", async () => {
    await seedWorld()
    await seedGenesis()
    const scope = await resolveScope(env.AQUILLA_PG, { ref: "MRK 4" }, {
      projectId: PROJECT,
      focusedFileId: GEN_FILE, // Genesis is open, but the user said Mark
      lane: "",
      aliases: new AliasMap(),
    })
    expect(scope.ok).toBe(true)
    expect(scope.ok && scope.fileId).toBe(FILE)
  })

  it("uses the open file when the request names no scope at all", async () => {
    await seedWorld()
    await seedGenesis()
    const scope = await resolveScope(env.AQUILLA_PG, {}, {
      projectId: PROJECT,
      focusedFileId: GEN_FILE,
      lane: "",
      aliases: new AliasMap(),
    })
    expect(scope.ok).toBe(true)
    expect(scope.ok && scope.fileId).toBe(GEN_FILE)
  })

  it("refuses to pick a file — and names the candidates — when nothing is focused", async () => {
    await seedWorld()
    await seedGenesis()
    const scope = await resolveScope(env.AQUILLA_PG, {}, {
      projectId: PROJECT,
      lane: "",
      aliases: new AliasMap(),
    })
    expect(scope.ok).toBe(false)
    expect(scope.ok === false && scope.error).toContain("ASK THE USER")
    expect(scope.ok === false && scope.error).toContain("Genesis")
    expect(scope.ok === false && scope.error).toContain("Mark")
  })

  it("auto-picks only when the project has a single candidate document", async () => {
    await seedWorld() // Mark alone
    const scope = await resolveScope(env.AQUILLA_PG, {}, {
      projectId: PROJECT,
      lane: "",
      aliases: new AliasMap(),
    })
    expect(scope.ok).toBe(true)
    expect(scope.ok && scope.fileId).toBe(FILE)
  })
})

// AQU-1455 — "translate the first 20 cells of the project" asked which file on
// a one-file project (the hidden audio-cues sibling counted as a second
// document), "practise1 file" could not be named, and a non-Bible book made the
// agent guess MRK. These pin the server half of the fix.
describe("resolveScope — file names and non-canonical books (AQU-1455)", () => {
  const noFocus = () => ({ projectId: PROJECT, aliases: new AliasMap(), lane: "" })
  const XXB_FILE = "77777777-7777-4777-8777-777777777777"

  async function addFile(id: string, name: string, bookCode: string | null, extra = "", binds: unknown[] = []) {
    await env.AQUILLA_PG.prepare(
      `INSERT INTO files (id, project_id, name, book_code, event_id${extra ? ", " + extra.split("=")[0] : ""}) VALUES (?, ?, ?, ?, ?${extra ? ", ?" : ""})`,
    )
      .bind(id, PROJECT, name, bookCode, crypto.randomUUID(), ...binds)
      .run()
  }

  async function seedProject() {
    await seedUser(1, "alice")
    await env.AQUILLA_PG.prepare(`INSERT INTO projects (id, name, created_by) VALUES (?, 'P', 1)`).bind(PROJECT).run()
  }

  it("ignores the hidden audio-cues sibling when counting documents", async () => {
    await seedProject()
    await addFile(FILE, "Story", null)
    await addFile("88888888-8888-4888-8888-888888888888", "Story (cues)", null, "role", ["audio-cues"])
    const scope = await resolveScope(env.AQUILLA_PG, {}, noFocus())
    expect(scope.ok && scope.fileId).toBe(FILE)
  })

  it("treats a source file and its target sibling as one document", async () => {
    await seedProject()
    await addFile(FILE, "Story", null)
    await addFile("99999999-9999-4999-8999-999999999999", "Story (target)", null, "source_file_id", [FILE])
    const scope = await resolveScope(env.AQUILLA_PG, {}, noFocus())
    expect(scope.ok).toBe(true)
  })

  it("still asks when two real documents exist and nothing is focused", async () => {
    await seedProject()
    await addFile(FILE, "Story One", null)
    await addFile(XXB_FILE, "Story Two", null)
    const scope = await resolveScope(env.AQUILLA_PG, {}, noFocus())
    expect(scope.ok).toBe(false)
    expect(scope.ok === false && scope.error).toContain("ASK THE USER")
    expect(scope.ok === false && scope.error).toContain('"Story Two"')
  })

  // AQU-1468: the unfocused ask carries every document as a button candidate,
  // and still never auto-picks (AQU-846).
  it("returns every document as a candidate when it asks, and picks none", async () => {
    await seedProject()
    await addFile(FILE, "Story One", null)
    await addFile(XXB_FILE, "Story Two", null)
    const scope = await resolveScope(env.AQUILLA_PG, {}, noFocus())
    expect(scope.ok).toBe(false)
    const candidates = scope.ok === false ? scope.candidates : undefined
    expect([...(candidates ?? [])].sort((x, y) => x.name.localeCompare(y.name))).toEqual([
      { id: FILE, name: "Story One" },
      { id: XXB_FILE, name: "Story Two" },
    ])
  })

  it("surfaces the unfocused candidates through executeRead's data", async () => {
    await seedProject()
    await addFile(FILE, "Story One", null)
    await addFile(XXB_FILE, "Story Two", null)
    const out = await executeRead(env.AQUILLA_PG, {}, noFocus())
    expect(out.ok).toBe(false)
    expect(out.text).toContain("ASK THE USER which file to work in and stop")
    expect(out.data?.candidates).toHaveLength(2)
  })

  // The model passes fileId ":file" out of habit with nothing open. That used
  // to end in ":file is not bound", which carries no candidates, so the chat
  // asked "which file?" with no buttons and a one-document project never
  // resolved.
  it("treats an unbound :file as no file named: one document resolves", async () => {
    await seedProject()
    await addFile(FILE, "Story", null)
    const scope = await resolveScope(env.AQUILLA_PG, { fileId: ":file" }, noFocus())
    expect(scope.ok && scope.fileId).toBe(FILE)
  })

  // Seen live: the model sent fileId "" on a one-file project and was told
  // `no file … is named like ""`, so it asked which file anyway.
  it.each([[""], ["  "], [null]])("treats a blank fileId (%j) as no file named", async (blank) => {
    await seedProject()
    await addFile(FILE, "Story", null)
    const scope = await resolveScope(env.AQUILLA_PG, { fileId: blank, ref: blank }, noFocus())
    expect(scope.ok && scope.fileId).toBe(FILE)
    expect(scope.ok && scope.notice).toBeUndefined()
  })

  it("treats an unbound :file as no file named: several documents return the candidates", async () => {
    await seedProject()
    await addFile(FILE, "Story One", null)
    await addFile(XXB_FILE, "Story Two", null)
    const out = await executeRead(env.AQUILLA_PG, { fileId: ":file" }, noFocus())
    expect(out.ok).toBe(false)
    expect(out.text).toContain("ASK THE USER which file to work in and stop")
    expect(out.data?.candidates).toHaveLength(2)
  })

  describe("name lookup", () => {
    const PRACTICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    async function seedNamed() {
      await seedProject()
      await addFile(PRACTICE, "Practice1_Come_Before_God_Today", null)
      await addFile(FILE, "Practice_Notes", null)
      await addFile(XXB_FILE, "Genesis_Intro", null)
    }

    it("matches by prefix, ignoring case", async () => {
      await seedNamed()
      const scope = await resolveScope(env.AQUILLA_PG, { fileId: "practice1_come" }, noFocus())
      expect(scope.ok && scope.fileId).toBe(PRACTICE)
    })

    it("matches by substring", async () => {
      await seedNamed()
      const scope = await resolveScope(env.AQUILLA_PG, { fileId: "before god" }, noFocus())
      expect(scope.ok && scope.fileId).toBe(PRACTICE)
    })

    it("tolerates a typo and filler words ('practise1 file')", async () => {
      await seedNamed()
      const scope = await resolveScope(env.AQUILLA_PG, { fileId: "practise1 file" }, noFocus())
      expect(scope.ok && scope.fileId).toBe(PRACTICE)
    })

    it("lists candidates by exact name and id when several match", async () => {
      await seedNamed()
      const scope = await resolveScope(env.AQUILLA_PG, { fileId: "practice" }, noFocus())
      expect(scope.ok).toBe(false)
      const error = scope.ok === false ? scope.error : ""
      expect(error).toContain('"Practice1_Come_Before_God_Today"')
      expect(error).toContain('"Practice_Notes"')
      expect(error).toContain(PRACTICE)
    })

    it("returns only the matching files as candidates when several match", async () => {
      await seedNamed()
      const scope = await resolveScope(env.AQUILLA_PG, { fileId: "practice" }, noFocus())
      const candidates = scope.ok === false ? scope.candidates : undefined
      expect(candidates).toHaveLength(2)
      expect(candidates).toContainEqual({ id: PRACTICE, name: "Practice1_Come_Before_God_Today" })
      expect(candidates).toContainEqual({ id: FILE, name: "Practice_Notes" })
      const out = await executeRead(env.AQUILLA_PG, { fileId: "practice" }, noFocus())
      expect(out.ok).toBe(false)
      expect(out.text).toContain('matches more than one file — ASK THE USER which one, quoting these exact names, and stop.')
      expect(out.data?.candidates).toHaveLength(2)
    })

    it("returns the project's real files as candidates when nothing matches", async () => {
      await seedNamed()
      const scope = await resolveScope(env.AQUILLA_PG, { fileId: "zzzzzz" }, noFocus())
      const candidates = scope.ok === false ? scope.candidates : undefined
      expect([...(candidates ?? [])].map((c) => c.name).sort()).toEqual([
        "Genesis_Intro",
        "Practice1_Come_Before_God_Today",
        "Practice_Notes",
      ])
      expect(candidates).toContainEqual({ id: XXB_FILE, name: "Genesis_Intro" })
    })

    it("lists every file when nothing matches", async () => {
      await seedNamed()
      const scope = await resolveScope(env.AQUILLA_PG, { fileId: "zzzzzz" }, noFocus())
      expect(scope.ok).toBe(false)
      const error = scope.ok === false ? scope.error : ""
      expect(error).toContain('"Practice1_Come_Before_God_Today"')
      expect(error).toContain('"Genesis_Intro"')
      expect(error).toContain('"Practice_Notes"')
    })

    it("still resolves a real file id", async () => {
      await seedNamed()
      const scope = await resolveScope(env.AQUILLA_PG, { fileId: XXB_FILE }, noFocus())
      expect(scope.ok && scope.fileId).toBe(XXB_FILE)
    })
  })

  describe("non-canonical book codes", () => {
    const XX_CELLS = [
      // sequence order deliberately differs from insert order
      { id: "a1", ref: "XXB:h:1", seq: 3, source: "Third" },
      { id: "a2", ref: "XXB 1:1", seq: 1, source: "First" },
      { id: "a3", ref: "XXB 1:2", seq: 2, source: "Second" },
    ]
    async function seedXxb() {
      await seedProject()
      await addFile(XXB_FILE, "Appendix", "XXB")
      for (const c of XX_CELLS) {
        await env.AQUILLA_PG.prepare(
          `INSERT INTO cells (project_id, file_id, cell_id, side, value, canonical_ref, sequence_index, event_id, last_edit_at)
           VALUES (?, ?, ?, 'source', ?, ?, ?, ?, 0)`,
        )
          .bind(PROJECT, XXB_FILE, cellId(c.id), c.source, c.ref, c.seq, crypto.randomUUID())
          .run()
      }
    }

    it("parses a marker ref as a whole-book scope", () => {
      expect(parseRefRange("XXB:h:1")).toEqual({ book: "XXB" })
      expect(parseRefRange("FRT")).toEqual({ book: "FRT" })
    })

    it("reads the whole file in sequence order for a book-only and a marker ref", async () => {
      await seedXxb()
      for (const ref of ["XXB", "XXB:h:1"]) {
        const out = await executeRead(env.AQUILLA_PG, { ref, filter: "untranslated" }, noFocus())
        expect(out.data?.cells?.map((c) => c.source)).toEqual(["First", "Second", "Third"])
      }
    })

    it("errors, listing the files and their codes, when the project lacks the requested book", async () => {
      await seedXxb()
      await addFile(FILE, "Second file", "XXC")
      const scope = await resolveScope(env.AQUILLA_PG, { ref: "MRK 4" }, noFocus())
      expect(scope.ok).toBe(false)
      const error = scope.ok === false ? scope.error : ""
      expect(error).toContain('"Appendix"')
      expect(error).toContain('"Second file"')
      expect(error).toContain("XXB")
      expect(error).toContain("omit ref")
      expect(error.replace("book code MRK", "")).not.toContain("MRK")
    })

    it("returns the project's files as candidates when the requested book is missing", async () => {
      await seedXxb()
      await addFile(FILE, "Second file", "XXC")
      const scope = await resolveScope(env.AQUILLA_PG, { ref: "MRK 4" }, noFocus())
      const candidates = scope.ok === false ? scope.candidates : undefined
      expect([...(candidates ?? [])].sort((x, y) => x.name.localeCompare(y.name))).toEqual([
        { id: XXB_FILE, name: "Appendix" },
        { id: FILE, name: "Second file" },
      ])
    })

    it("does not fall back to the focused file when the requested book is absent", async () => {
      await seedWorld() // Mark
      await env.AQUILLA_PG.prepare(
        `INSERT INTO files (id, project_id, name, book_code, event_id) VALUES (?, ?, 'Genesis', 'GEN', ?)`,
      )
        .bind(XXB_FILE, PROJECT, crypto.randomUUID())
        .run()
      await env.AQUILLA_PG.prepare(`DELETE FROM files WHERE id = ?`).bind(FILE).run()
      const scope = await resolveScope(env.AQUILLA_PG, { ref: "MRK 4" }, {
        projectId: PROJECT,
        focusedFileId: XXB_FILE,
        aliases: new AliasMap(),
        lane: "",
      })
      expect(scope.ok).toBe(false)
      expect(scope.ok === false && scope.error).toContain('"Genesis"')
    })

    it("does not auto-pick the only document when the requested book is absent", async () => {
      await seedProject()
      await addFile(XXB_FILE, "Genesis", "GEN")
      const scope = await resolveScope(env.AQUILLA_PG, { ref: "MRK 4" }, noFocus())
      expect(scope.ok).toBe(false)
      expect(scope.ok === false && scope.error).toContain('"Genesis"')
      expect(scope.ok === false && scope.error).toContain("GEN")
    })

    it("falls back to a NAMED file with a notice when its cells never carry the ref's book", async () => {
      await seedXxb()
      const scope = await resolveScope(env.AQUILLA_PG, { fileId: XXB_FILE, ref: "MRK 4" }, noFocus())
      expect(scope.ok && scope.fileId).toBe(XXB_FILE)
      expect(scope.ok && scope.range).toBeUndefined()
      expect(scope.ok && scope.notice).toContain('"Appendix"')
      expect(scope.ok && scope.notice).toContain('"MRK 4"')
      // read prints the notice first and reads in sequence order.
      const out = await executeRead(env.AQUILLA_PG, { fileId: "Appendix", ref: "MRK 4", limit: 5 }, noFocus())
      expect(out.ok).toBe(true)
      expect(out.text.split("\n")[0]).toContain("notice:")
      expect(out.data?.cells?.map((c) => c.source)).toEqual(["First", "Second", "Third"])
    })

    it("treats an unparseable ref as the whole file when the file is known", async () => {
      await seedXxb()
      const scope = await resolveScope(env.AQUILLA_PG, { fileId: XXB_FILE, ref: "the first bit!" }, noFocus())
      expect(scope.ok && scope.fileId).toBe(XXB_FILE)
      expect(scope.ok && scope.range).toBeUndefined()
      expect(scope.ok && scope.notice).toContain('"the first bit!"')
      expect(scope.ok && scope.notice).toContain('"Appendix"')
    })
  })
})

describe("executeExamples", () => {
  it("returns only approved pairs with stable retrieval ids", async () => {
    await seedWorld()
    const out = await executeExamples(
      env.AQUILLA_PG,
      { text: "he began to teach them" },
      toolCtx(),
    )
    expect(out.ok).toBe(true)
    const pairs = out.data?.examples ?? []
    expect(pairs.length).toBeGreaterThan(0)
    expect(pairs[0]).toMatchObject({ ref: "MRK 4:1", validated: true })
    expect(pairs.every((p) => typeof p.cellId === "string")).toBe(true)
    expect(pairs.every((p) => p.validated === true)).toBe(true)
    expect(pairs.every((p) => p.target !== "")).toBe(true) // untranslated rows never appear
  })

  it("orTsquery builds an OR query and survives hostile input", () => {
    expect(orTsquery("He began, to teach!")).toBe("'he' | 'began' | 'to' | 'teach'")
    expect(orTsquery("x")).toBeNull()
    expect(orTsquery("don't o'clock")).toBe("'dont' | 'oclock'")
  })
})

describe("executeSearch", () => {
  it("finds cells by websearch text with side filtering", async () => {
    await seedWorld()
    const out = await executeSearch(env.AQUILLA_PG, { q: "sower", side: "source" }, toolCtx())
    expect(out.ok).toBe(true)
    expect(out.data?.hits).toHaveLength(1)
    expect(out.data?.hits?.[0]).toMatchObject({ side: "source", ref: "MRK 4:3" })
    const none = await executeSearch(env.AQUILLA_PG, { q: "sower", side: "target" }, toolCtx())
    expect(none.data?.hits).toHaveLength(0)
  })
})

// AQU-1714: side "terms" read `settings.terminology.concepts`. No writer ever
// produced that path (the legacy key held a bare Concept[]), and since
// 2026-09-04 the termbase lives in the `concepts` table, whose migration
// deletes the key. So the search never found a term, and the agent could tell
// a user that the team had not decided a term it had decided.
describe("executeSearch side: terms (AQU-1714)", () => {
  const GRACE = "44444444-4444-4444-8444-000000000001"

  async function termSnippets(q: string): Promise<string[]> {
    const out = await executeSearch(env.AQUILLA_PG, { q, side: "terms" }, toolCtx())
    expect(out.ok).toBe(true)
    return out.data?.hits?.map((h) => h.snippet) ?? []
  }

  /** One `concepts` row, written the way the term.* projection writes it. */
  async function seedConcept(row: {
    id: string
    term: string
    rendering: string
    status: string
    createdAt: number
    deletedAt?: number
  }) {
    await env.AQUILLA_PG.prepare(
      `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?::text::jsonb, ?, ?, ?, ?)`,
    )
      .bind(
        row.id,
        PROJECT,
        row.term,
        JSON.stringify([{ rendering: row.rendering, status: "preferred" }]),
        row.status,
        row.createdAt,
        row.createdAt,
        row.deletedAt ?? null,
      )
      .run()
  }

  /** The legacy termbase: a bare Concept[] under the `terminology` key. */
  async function seedLegacyTermbase(concepts: unknown[]) {
    await env.AQUILLA_PG.prepare(`INSERT INTO project_settings (project_id, settings) VALUES (?, ?)`)
      .bind(PROJECT, JSON.stringify({ targetLanguage: "es", terminology: concepts }))
      .run()
  }

  it("finds the same term before and after the concepts migration deletes the settings key", async () => {
    await seedWorld()
    await seedLegacyTermbase([
      {
        id: GRACE,
        sourceTerm: "grace",
        renderings: [
          { rendering: "gracia", status: "preferred" },
          { rendering: "suerte", status: "forbidden" },
        ],
        notes: "Unearned favour, never luck",
        status: "active",
        createdAt: "2026-08-01T00:00:00.000Z",
      },
    ])
    const grace = "[active] grace → gracia (preferred), suerte (forbidden) — Unearned favour, never luck"

    // Not migrated yet: the legacy array is the whole termbase, as in the editor.
    expect(await termSnippets("grace")).toEqual([grace])

    // The real migration copies the term into `concepts` and deletes the key.
    await migrateProjectConcepts(env.AQUILLA_PG, PROJECT)
    const row = await env.AQUILLA_PG.prepare(`SELECT settings FROM project_settings WHERE project_id = ?`)
      .bind(PROJECT)
      .first<{ settings: string }>()
    expect(JSON.parse(row?.settings ?? "{}")).not.toHaveProperty("terminology")

    expect(await termSnippets("grace")).toEqual([grace])
    expect(await termSnippets("GRACIA")).toEqual([grace]) // a rendering, in any case
    expect(await termSnippets("favour")).toEqual([grace]) // the notes
    // A rendering status is a label, not text the team wrote.
    expect(await termSnippets("preferred")).toEqual([])
  })

  it("finds draft and deprecated terms, marked as not enforced, but never a deleted term", async () => {
    await seedWorld()
    await seedConcept({ id: "c-old", term: "old covenant", rendering: "antiguo pacto", status: "deprecated", createdAt: 1 })
    await seedConcept({ id: "c-cov", term: "covenant", rendering: "pacto", status: "active", createdAt: 2 })
    await seedConcept({ id: "c-new", term: "new covenant", rendering: "nuevo pacto", status: "draft", createdAt: 3 })
    await seedConcept({ id: "c-meal", term: "covenant meal", rendering: "comida del pacto", status: "active", createdAt: 4, deletedAt: 5 })

    expect(await termSnippets("covenant")).toEqual([
      "[deprecated, not enforced] old covenant → antiguo pacto (preferred)",
      "[active] covenant → pacto (preferred)",
      "[draft, not enforced] new covenant → nuevo pacto (preferred)",
    ])
  })

  it("ignores a leftover settings key once the table has live terms, so a deleted term stays deleted", async () => {
    await seedWorld()
    await seedConcept({ id: "c-grace", term: "grace", rendering: "gracia", status: "active", createdAt: 1 })
    await seedConcept({ id: "c-mercy", term: "mercy", rendering: "misericordia", status: "active", createdAt: 2, deletedAt: 3 })
    // For example, a migration that stopped before it deleted the key.
    await seedLegacyTermbase([
      {
        id: "c-mercy",
        sourceTerm: "mercy",
        renderings: [{ rendering: "misericordia", status: "preferred" }],
        status: "active",
        createdAt: "2026-08-01T00:00:00.000Z",
      },
    ])

    expect(await termSnippets("mercy")).toEqual([])
    expect(await termSnippets("grace")).toEqual(["[active] grace → gracia (preferred)"])
  })
})

describe("executeDraft", () => {
  function draftCtx(aliases = new AliasMap(), lane: string = "") {
    const stageCtx: EmitStageContext = {
      runId: "run-1",
      projectId: PROJECT,
      roleLevel: 400,
      fileId: FILE,
      lane,
      aliases,
    }
    const progress: { label: string; done?: number; total?: number }[] = []
    const usage: unknown[] = []
    return {
      ctx: {
        projectId: PROJECT,
        focusedFileId: FILE,
        lane,
        aliases,
        stageCtx,
        sourceLanguage: "English",
        targetLanguage: "Spanish",
        translationInstructions: "A clear, natural Spanish translation.",
        signal: new AbortController().signal,
        sendProgress: (label: string, done?: number, total?: number) => progress.push({ label, done, total }),
        addUsage: (u: unknown) => usage.push(u),
      },
      progress,
      usage,
    }
  }

  // AQU-2342 phase 2: the draft tool (and so DraftCells) carries the same
  // checks hint and per-segment matching terms as the copilot and Autopilot —
  // it used to get neither and could only be told about them by the lint.
  it("carries the checks hint and the terms matching THIS work list, in the one section order", async () => {
    await seedWorld()
    await env.AQUILLA_PG.prepare(
      `INSERT INTO project_settings (project_id, settings) VALUES (?, ?)
       ON CONFLICT (project_id) DO UPDATE SET settings = EXCLUDED.settings`,
    )
      .bind(
        PROJECT,
        JSON.stringify({
          rules: [{ id: "r1", name: "No slang", description: "Never use slang.", enabled: true, check: { type: "target-forbids", targetPattern: "tío" } }],
          languageProfile: { measures: "convert" },
        }),
      )
      .run()
    for (const [id, term, rendering, notes] of [
      ["c-sower", "sower", "sembrador", "The farmer, not a seed drill."],
      ["c-absent", "Pharisee", "fariseo", null],
    ] as const) {
      await env.AQUILLA_PG.prepare(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, notes, status, created_at, updated_at)
         VALUES (?, ?, ?, ?::text::jsonb, ?, 'active', 1, 1)`,
      )
        .bind(id, PROJECT, term, JSON.stringify([{ rendering, status: "preferred" }]), notes)
        .run()
    }
    const draftRequests: { messages: { role: string; content: string }[] }[] = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      draftRequests.push(JSON.parse(String(init?.body)))
      const content = draftRequests.length === 1 ? "evidence [E1]" : '[{"i":1,"t":"uno"},{"i":2,"t":"dos"}]'
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    })

    const { ctx } = draftCtx()
    await executeDraft(env.AQUILLA_PG, { ref: "MRK 4", instructions: "Use vosotros." }, ctx, {
      model: "test/drafter",
      apiKey: "k",
      url: "https://mock/chat/completions",
    })
    expect(draftRequests).toHaveLength(2)
    for (const req of draftRequests) {
      const system = req.messages[0].content
      const at = (needle: string) => {
        const i = system.indexOf(needle)
        expect(i, needle).toBeGreaterThanOrEqual(0)
        return i
      }
      const order = [
        at("You draft for a scripture translation project."),
        at("Project instructions (follow these):"),
        at("Checks (verified automatically after drafting — the draft must pass each one):\n- Never use slang.\n- Measures"),
        at('Terminology for this text (use an approved rendering for each term; never a forbidden one):\n- "sower" → "sembrador". Note: The farmer, not a seed drill.'),
        at("Translation pairs from this project"),
        at("This run's directions"),
      ]
      expect([...order].sort((a, b) => a - b)).toEqual(order)
      expect(system).not.toContain("Pharisee")
    }
  })

  it("quotes a matching uploaded document in both passes only while the project's setting is on", async () => {
    await seedWorld()
    await createDoc(env.AQUILLA_PG, {
      id: "77777777-7777-7777-7777-777777777777", scope: { projectId: PROJECT }, name: "farming.md",
      contentType: "text/markdown", sizeBytes: 1, sha256: "x", r2Key: "kb/x", createdBy: "u",
      extractedText: "A sower casts seed by hand.",
    })
    const run = async (settings: object) => {
      await env.AQUILLA_PG.prepare(
        `INSERT INTO project_settings (project_id, settings) VALUES (?, ?)
         ON CONFLICT (project_id) DO UPDATE SET settings = EXCLUDED.settings`,
      ).bind(PROJECT, JSON.stringify(settings)).run()
      const systems: string[] = []
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        systems.push(JSON.parse(String(init?.body)).messages[0].content)
        const content = systems.length === 1 ? "evidence" : '[{"i":1,"t":"uno"},{"i":2,"t":"dos"}]'
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
          status: 200, headers: { "Content-Type": "application/json" },
        })
      })
      await executeDraft(env.AQUILLA_PG, { ref: "MRK 4" }, draftCtx().ctx, {
        model: "test/drafter", apiKey: "k", url: "https://mock/chat/completions",
      })
      return systems
    }
    const off = await run({})
    const on = await run({ knowledgeBaseEnabled: true })
    const block = knowledgeBlock([{ docName: "farming.md", snippet: "A sower casts seed by hand." }])
    expect(off).toHaveLength(2)
    expect(on).toHaveLength(2)
    on.forEach((system, i) => {
      expect(system).toContain(block)
      expect(system.replace(`${block}\n\n`, "")).toBe(off[i])
    })
  })

  it("drafts untranslated cells via the model and stages them through emit-stage", async () => {
    await seedWorld()
    const draftRequests: { messages: { role: string; content: string }[] }[] = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      draftRequests.push(JSON.parse(String(init?.body)))
      const isResearch = draftRequests.length === 1
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: isResearch
                  ? "MRK 4:3: preserve command, sower, departure, and purpose; attested teaching register [E1]. MRK 4:10: preserve temporal relation and solitude."
                  : '[{"i":1,"t":"¡Oíd! He aquí, el sembrador salió a sembrar"},{"i":2,"t":"Y cuando estuvo solo"}]',
              },
            },
          ],
          usage: { prompt_tokens: 500, completion_tokens: 60, cost: 0.0002 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    })

    const { ctx, progress, usage } = draftCtx()
    const out = await executeDraft(
      env.AQUILLA_PG,
      { ref: "MRK 4", instructions: "Use vosotros." },
      ctx,
      { model: "test/drafter", apiKey: "k", url: "https://mock/chat/completions" },
    )

    expect(out.ok).toBe(true)
    expect(out.proposal).toBeDefined()
    expect(out.proposal!.events).toHaveLength(2)
    expect(out.proposal!.events[0]).toMatchObject({
      kind: "target.cell.commit",
      cellId: cellId("c3"),
      payload: {
        ai_suggestion: true,
        agent_run_id: "run-1",
        ai_draft: {
          model: "test/drafter",
          provider: "platform",
          promptVersion: "agent-draft-v6-knowledge",
          mode: "agent",
          projectState: {
            sourceLanguage: "English",
            targetLanguage: "Spanish",
          },
        },
      },
    })
    // Rows report the CURRENT committed state — the drafted values ride the
    // proposal overlay only. Echoing them into `target` duplicated the text
    // in the working set (crossed-out new value above the identical proposal).
    expect(out.data?.cells?.map((c) => c.status)).toEqual(["untranslated", "untranslated"])
    expect(out.data?.cells?.every((c) => c.target === "")).toBe(true)
    // AQU-1536: each pass is one batched model call, so no cell finishes
    // before the pass returns. The frames are stage labels with NO counter —
    // a `0/N` that can only jump to `N/N` reads as a stalled run in the dock.
    expect(progress).toEqual([
      { label: "Researching 2 cells (pass 1 of 2)", done: undefined, total: undefined },
      { label: "Drafting 2 cells (pass 2 of 2)", done: undefined, total: undefined },
    ])
    expect(usage).toHaveLength(2)

    // Research is genuinely a separate call, and only its compact evidence
    // record crosses into generation. Both passes carry approved project data.
    expect(draftRequests).toHaveLength(2)
    const researchSystem = draftRequests[0].messages[0].content
    expect(researchSystem).toContain("RESEARCH pass")
    expect(researchSystem).toContain("directly attested")
    expect(researchSystem).toContain("into Spanish")
    expect(researchSystem).toContain("Y comenzó otra vez a enseñar")
    expect(researchSystem).not.toContain("Y les enseñaba muchas cosas") // unapproved target never becomes context
    expect(draftRequests[0].messages[1].content).toContain("Research these 2 source segments")

    const generationSystem = draftRequests[1].messages[0].content
    expect(generationSystem).toContain("GENERATION pass")
    expect(generationSystem).toContain("semantic role")
    expect(draftRequests[1].messages[1].content).toContain("Evidence record from the completed research pass")
    expect(draftRequests[1].messages[1].content).toContain("preserve command, sower")
    expect(draftRequests[1].messages[1].content).toContain("1. [MRK 4:3]")

    // AQU-2342: both passes carry the ONE instructions block right after the
    // role line (before the example pairs), no separate brief line, and the
    // per-call argument is labelled as this run's directions.
    const block = "Project instructions (follow these):\nA clear, natural Spanish translation."
    for (const req of draftRequests) {
      const system = req.messages[0].content
      expect(system.indexOf("You draft for a scripture translation project.")).toBeLessThan(system.indexOf(block))
      expect(system.indexOf(block)).toBeLessThan(system.indexOf("Translation pairs from this project"))
      expect(system).not.toContain("Project brief")
      // AQU-2342: this run's directions close the guidance, after the examples.
      expect(system).toContain("This run's directions")
      expect(system.indexOf("Translation pairs from this project")).toBeLessThan(system.indexOf("- Use vosotros."))
      expect(req.messages[1].content).not.toContain("Use vosotros.")
    }
  })

  it("strips trailing bare markers from prompt source and from the model reply (AQU-1465)", async () => {
    await seedWorld()
    await env.AQUILLA_PG.prepare(
      `UPDATE cells SET value = value || ? WHERE project_id = ? AND side = 'source' AND cell_id = ?`,
    )
      .bind("\n\\p", PROJECT, cellId("c3"))
      .run()
    const requests: { messages: { role: string; content: string }[] }[] = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      const content =
        requests.length === 1
          ? "compact evidence"
          : JSON.stringify([
              { i: 1, t: "Primer verso.\n\\p" },
              { i: 2, t: "Segundo verso\n\\q1 con texto" },
            ])
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    })
    const { ctx } = draftCtx()
    const out = await executeDraft(
      env.AQUILLA_PG,
      { ref: "MRK 4" },
      ctx,
      { model: "m", apiKey: "k", url: "https://mock/x" },
    )
    expect(out.ok).toBe(true)
    for (const req of requests) {
      expect(req.messages.map((m) => m.content).join("\n")).not.toContain("\\p")
    }
    const values = out.proposal!.events.map((e) => (e.payload as { value: string }).value)
    expect(values).toEqual(["Primer verso.", "Segundo verso\n\\q1 con texto"])
  })

  it("reports scope exhaustion and remaining work honestly", async () => {
    await seedWorld()
    let calls = 0
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      calls++
      return new Response(
        JSON.stringify({ choices: [{ message: { content: calls % 2 === 1 ? "compact evidence" : '[{"i":1,"t":"borrador"}]' } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    })
    const { ctx } = draftCtx()
    const out = await executeDraft(
      env.AQUILLA_PG,
      { ref: "MRK 4", limit: 1 },
      ctx,
      { model: "m", apiKey: "k", url: "https://mock/x" },
    )
    expect(out.ok).toBe(true)
    expect(out.text).toContain("1 more untranslated cells remain")

    const done = await executeDraft(
      env.AQUILLA_PG,
      { ref: "MRK 4:1-2" }, // both already translated
      ctx,
      { model: "m", apiKey: "k", url: "https://mock/x" },
    )
    expect(done.text).toContain("Nothing to draft")
    // The empty reply must hand the model a next step to relay — a bare
    // "nothing here" reads as a dead end (2026-08-28 transcript).
    expect(done.text).toContain("Suggest a next step")
  })

  // AQU-1455: draft prints the same widening notice as read, as its first line.
  it("prints the ref-widening notice first when a named file's ref matches nothing", async () => {
    await seedWorld() // Mark: every MRK cell with a target is translated; c3/c10 are not
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '[{"i":1,"t":"borrador"}]' } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    })
    const { ctx } = draftCtx()
    const out = await executeDraft(
      env.AQUILLA_PG,
      { fileId: FILE, ref: "GEN 1", limit: 1 },
      ctx,
      { model: "m", apiKey: "k", url: "https://mock/x" },
    )
    expect(out.text.split("\n")[0]).toContain('notice: ref "GEN 1" matched nothing in file "Mark"')
  })

  // AQU-2217: the drafting model can wrap a refusal in a well-formed {i,t}
  // entry. A refusal is not a translation, so it must never be staged as a
  // reviewable changeset entry — it joins `missed` like an absent entry.
  it("never stages a refusal as a draft, and reports the cell as missed", async () => {
    await seedWorld()
    let calls = 0
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      calls++
      const content = calls === 1
        ? "compact evidence"
        : JSON.stringify([
            { i: 1, t: "I'm sorry, but I cannot assist with that request." },
            { i: 2, t: "Y cuando estuvo solo" },
          ])
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    })
    const { ctx } = draftCtx()
    const out = await executeDraft(
      env.AQUILLA_PG,
      { ref: "MRK 4" },
      ctx,
      { model: "m", apiKey: "k", url: "https://mock/x" },
    )

    expect(out.ok).toBe(true)
    const values = out.proposal!.events.map((e) => (e.payload as { value: string }).value)
    expect(values).toEqual(["Y cuando estuvo solo"])
    expect(values.join("\n")).not.toContain("cannot assist")
    // The refused cell is reported so the orchestrator re-runs it, and it is
    // not listed among the drafted rows.
    expect(out.text).toContain("No draft returned for: MRK 4:3")
    expect(out.data?.cells?.map((c) => c.ref)).toEqual(["MRK 4:10"])
  })

  // AQU-1468: a failed draft that asks "which file?" carries the candidates so
  // the client can render buttons; the error text is unchanged.
  it("passes the file candidates through when the draft scope is ambiguous", async () => {
    await seedWorld()
    const other = "abababab-abab-4bab-8bab-abababababab"
    await env.AQUILLA_PG.prepare(
      `INSERT INTO files (id, project_id, name, book_code, event_id) VALUES (?, ?, 'Mark (copy)', NULL, ?)`,
    )
      .bind(other, PROJECT, crypto.randomUUID())
      .run()
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    const { ctx } = draftCtx()
    const out = await executeDraft(
      env.AQUILLA_PG,
      { fileId: "mar" },
      ctx,
      { model: "m", apiKey: "k", url: "https://mock/x" },
    )
    expect(out.ok).toBe(false)
    expect(out.text).toContain('"mar" matches more than one file — ASK THE USER which one, quoting these exact names, and stop. Matches: ')
    expect(out.data?.candidates?.map((c) => c.name).sort()).toEqual(["Mark", "Mark (copy)"])
    expect(out.data?.candidates).toContainEqual({ id: FILE, name: "Mark" })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  // AQU-2398: N wordings of ONE cell, for the translator to compare. A
  // different shape of work from one wording of N cells, and it must not
  // disturb that path.
  describe("alternatives", () => {
    /** Research reply, then whatever the generation pass should answer. */
    function mockDraftModel(generation: string) {
      const requests: { messages: { role: string; content: string }[] }[] = []
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)))
        const content = requests.length === 1 ? "compact evidence [E1]" : generation
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      })
      return requests
    }

    it("stages N distinct wordings of the one named cell and flags the proposal as a choice", async () => {
      await seedWorld()
      const requests = mockDraftModel(
        JSON.stringify([
          { i: 1, t: "¡Escuchad! Un sembrador salió a sembrar" },
          { i: 2, t: "¡Oíd! He aquí, el sembrador salió a sembrar" },
          { i: 3, t: "Presten atención: un sembrador fue a sembrar" },
        ]),
      )
      const { ctx } = draftCtx()
      const out = await executeDraft(
        env.AQUILLA_PG,
        { cellIds: [cellId("c3")], alternatives: 3 },
        ctx,
        { model: "m", apiKey: "k", url: "https://mock/x" },
      )

      expect(out.ok).toBe(true)
      expect(out.proposal!.alternatives).toBe(true)
      // Three commits, all on the SAME cell: mutually exclusive by
      // construction, since each pins the same current head.
      expect(out.proposal!.events).toHaveLength(3)
      expect(new Set(out.proposal!.events.map((e) => e.cellId))).toEqual(new Set([cellId("c3")]))
      expect(out.proposal!.events.every((e) => e.kind === "target.cell.commit")).toBe(true)
      expect(out.proposal!.events.map((e) => (e.payload as { value: string }).value)).toEqual([
        "¡Escuchad! Un sembrador salió a sembrar",
        "¡Oíd! He aquí, el sembrador salió a sembrar",
        "Presten atención: un sembrador fue a sembrar",
      ])
      // Each option records which one it was, so the picked draft's
      // provenance says it came out of a choice of three.
      expect(
        out.proposal!.events.map((e) => (e.payload as { ai_draft: { alternative?: unknown } }).ai_draft.alternative),
      ).toEqual([{ index: 1, of: 3 }, { index: 2, of: 3 }, { index: 3, of: 3 }])
      // Nothing is validated by drafting: a choice of wording asserts nothing.
      expect(out.proposal!.events.some((e) => e.kind === "cell.validate")).toBe(false)
      // The orchestrator must not report the cell as drafted — the user still
      // has to pick.
      expect(out.text).toContain("alternative wordings")
      expect(out.text).toContain("discarded unwritten")
      // The generation pass asked for a choice; the research pass is unchanged.
      expect(requests).toHaveLength(2)
      expect(requests[1].messages[0].content).toContain("exactly 3 alternative translations")
      expect(requests[1].messages[1].content).toContain("Give exactly 3 alternative translations")
    })

    it("drops a repeated wording rather than offering the same text twice", async () => {
      await seedWorld()
      mockDraftModel(
        JSON.stringify([
          { i: 1, t: "Un sembrador salió a sembrar" },
          { i: 2, t: "Un sembrador salió a sembrar" },
          { i: 3, t: "Un labrador fue a sembrar" },
        ]),
      )
      const { ctx } = draftCtx()
      const out = await executeDraft(
        env.AQUILLA_PG,
        { cellIds: [cellId("c3")], alternatives: 3 },
        ctx,
        { model: "m", apiKey: "k", url: "https://mock/x" },
      )
      expect(out.proposal!.events.map((e) => (e.payload as { value: string }).value)).toEqual([
        "Un sembrador salió a sembrar",
        "Un labrador fue a sembrar",
      ])
      expect(
        out.proposal!.events.map((e) => (e.payload as { ai_draft: { alternative?: unknown } }).ai_draft.alternative),
      ).toEqual([{ index: 1, of: 2 }, { index: 2, of: 2 }])
    })

    it("one surviving wording is an ordinary draft, not a choice of one", async () => {
      await seedWorld()
      mockDraftModel(JSON.stringify([{ i: 1, t: "Un sembrador salió a sembrar" }, { i: 2, t: "   " }]))
      const { ctx } = draftCtx()
      const out = await executeDraft(
        env.AQUILLA_PG,
        { cellIds: [cellId("c3")], alternatives: 2 },
        ctx,
        { model: "m", apiKey: "k", url: "https://mock/x" },
      )
      expect(out.ok).toBe(true)
      expect(out.proposal!.events).toHaveLength(1)
      expect(out.proposal!.alternatives).toBeUndefined()
      expect((out.proposal!.events[0].payload as { ai_draft: { alternative?: unknown } }).ai_draft.alternative).toBeUndefined()
    })

    it("refuses an ambiguous scope instead of offering wordings of a cell the user did not name", async () => {
      await seedWorld()
      const fetchSpy = vi.spyOn(globalThis, "fetch")
      const { ctx } = draftCtx()
      // MRK 4 has two untranslated cells (c3, c10) — which one is a choice
      // only the user can make, and it must cost no model call to say so.
      const out = await executeDraft(
        env.AQUILLA_PG,
        { ref: "MRK 4", alternatives: 3 },
        ctx,
        { model: "m", apiKey: "k", url: "https://mock/x" },
      )
      expect(out.ok).toBe(false)
      expect(out.text).toContain("alternatives drafts several wordings of ONE cell")
      expect(out.text).toContain("2 cells")
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it("leaves the single-draft path alone for an absent, non-numeric or 1 alternatives arg", async () => {
      await seedWorld()
      for (const args of [
        { ref: "MRK 4" },
        { ref: "MRK 4", alternatives: 1 },
        { ref: "MRK 4", alternatives: "three" },
      ] as const) {
        vi.restoreAllMocks()
        const requests = mockDraftModel('[{"i":1,"t":"uno"},{"i":2,"t":"dos"}]')
        const { ctx } = draftCtx()
        const out = await executeDraft(
          env.AQUILLA_PG,
          args,
          ctx,
          { model: "m", apiKey: "k", url: "https://mock/x" },
        )
        expect(out.ok, JSON.stringify(args)).toBe(true)
        expect(out.proposal!.alternatives, JSON.stringify(args)).toBeUndefined()
        // Both untranslated cells drafted once each — the batch path.
        expect(out.proposal!.events.map((e) => e.cellId), JSON.stringify(args)).toEqual([
          cellId("c3"),
          cellId("c10"),
        ])
        expect(requests[1].messages[1].content, JSON.stringify(args)).toContain("Translate these 2 segments")
      }
    })

    it("caps the ask at 5 wordings", async () => {
      await seedWorld()
      const requests = mockDraftModel(
        JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((i) => ({ i, t: `wording ${i}` }))),
      )
      const { ctx } = draftCtx()
      const out = await executeDraft(
        env.AQUILLA_PG,
        { cellIds: [cellId("c3")], alternatives: 12 },
        ctx,
        { model: "m", apiKey: "k", url: "https://mock/x" },
      )
      expect(requests[1].messages[0].content).toContain("exactly 5 alternative translations")
      expect(out.proposal!.events).toHaveLength(5)
    })
  })
})

describe("Lane plumbing (AQU-1447)", () => {
  it("isolates work lists by lane: fresh lane B shows untranslated work, lane A untouched", async () => {
    await seedWorld()
    const laneB = crypto.randomUUID()

    // Add target rows on lane B (empty translations)
    for (const c of CELLS) {
      const id = cellId(c.id)
      await env.AQUILLA_PG.prepare(
        `INSERT INTO cells (project_id, file_id, cell_id, side, value, canonical_ref, event_id, last_edit_at, lane_id) VALUES (?, ?, ?, 'target', '', ?, ?, 0, (SELECT aquilla_test_resolve_target_lane(?, ?)))`,
      )
        .bind(PROJECT, FILE, id, c.ref, crypto.randomUUID(), PROJECT, laneB)
        .run()
    }

    // Lane '' (default) should see the original translations
    const defaultLane = await executeRead(env.AQUILLA_PG, { ref: "MRK 4" }, toolCtx(""))
    const defaultUntranslated = defaultLane.data?.cells?.filter((c) => c.status === "untranslated")
    expect(defaultUntranslated).toHaveLength(2) // c3, c10 originally untranslated

    // Lane B should see ALL as untranslated
    const laneB_Read = await executeRead(env.AQUILLA_PG, { ref: "MRK 4" }, toolCtx(laneB))
    const laneBUntranslated = laneB_Read.data?.cells?.filter((c) => c.status === "untranslated")
    expect(laneBUntranslated).toHaveLength(4) // all untranslated on lane B
  })

  it("pairs source with exactly one target per lane", async () => {
    await seedWorld()
    const laneB = crypto.randomUUID()

    // Add empty lane B targets for first two cells
    for (const c of CELLS.slice(0, 2)) {
      const id = cellId(c.id)
      await env.AQUILLA_PG.prepare(
        `INSERT INTO cells (project_id, file_id, cell_id, side, value, canonical_ref, event_id, last_edit_at, lane_id) VALUES (?, ?, ?, 'target', '', ?, ?, 0, (SELECT aquilla_test_resolve_target_lane(?, ?)))`,
      )
        .bind(PROJECT, FILE, id, c.ref, crypto.randomUUID(), PROJECT, laneB)
        .run()
    }

    // Lane '' pairs should exclude lane B rows
    const defaultPairs = await executeRead(env.AQUILLA_PG, { ref: "MRK 4:1-2" }, toolCtx(""))
    expect(defaultPairs.data?.cells).toHaveLength(2)
    defaultPairs.data?.cells?.forEach((c) => {
      expect(c.cellId).toMatch(/c1|c2/)
      expect(c.ref).toMatch(/4:1|4:2/)
    })

    // Lane B should show exactly one pair per source
    const laneBPairs = await executeRead(env.AQUILLA_PG, { ref: "MRK 4:1-2" }, toolCtx(laneB))
    expect(laneBPairs.data?.cells).toHaveLength(2)
    laneBPairs.data?.cells?.forEach((c) => {
      expect(c.target).toBe("") // empty lane B targets
    })
  })

  it("default lane behavior unchanged (single-lane projects)", async () => {
    await seedWorld()
    // No additional lanes created; read from default lane
    const out = await executeRead(env.AQUILLA_PG, { ref: "MRK 4" }, toolCtx(""))
    expect(out.ok).toBe(true)
    expect(out.data?.cells).toHaveLength(4)
    expect(out.data?.cells?.[0]).toMatchObject({ ref: "MRK 4:1", status: "validated" })
  })

  it("examples filters to the active lane only", async () => {
    await seedWorld()
    const laneB = crypto.randomUUID()

    // A validated lane-B translation of c1 (its source matches "teach")
    await env.AQUILLA_PG.prepare(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, canonical_ref, event_id, validated, last_edit_at, lane_id) VALUES (?, ?, ?, 'target', 'Lane B taught', ?, ?, 1, 0, (SELECT aquilla_test_resolve_target_lane(?, ?)))`,
    )
      .bind(PROJECT, FILE, cellId("c1"), "MRK 4:1", crypto.randomUUID(), PROJECT, laneB)
      .run()

    // Default lane: sees its own validated c1 only
    const defaultExamples = await executeExamples(env.AQUILLA_PG, { text: "teach" }, toolCtx(""))
    expect(defaultExamples.ok).toBe(true)
    expect(defaultExamples.text).toContain("Y comenzó otra vez a enseñar")
    expect(defaultExamples.text).not.toContain("Lane B taught")

    // Lane B: only its own validated pair, never the default lane's text
    const laneBExamples = await executeExamples(env.AQUILLA_PG, { text: "teach" }, toolCtx(laneB))
    expect(laneBExamples.text).toContain("Lane B taught")
    expect(laneBExamples.text).not.toContain("Y comenzó otra vez a enseñar")
  })

  it("search filters target cells to the active lane", async () => {
    await seedWorld()
    const laneB = crypto.randomUUID()

    await env.AQUILLA_PG.prepare(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, canonical_ref, event_id, last_edit_at, lane_id) VALUES (?, ?, ?, 'target', 'Carril B unico', ?, ?, 0, (SELECT aquilla_test_resolve_target_lane(?, ?)))`,
    )
      .bind(PROJECT, FILE, cellId("c1"), "MRK 4:1", crypto.randomUUID(), PROJECT, laneB)
      .run()

    const hitIds = (out: Awaited<ReturnType<typeof executeSearch>>) => out.data?.hits?.map((h) => h.cellId) ?? []

    // The lane-B wording is invisible from the default lane, and vice versa
    expect(hitIds(await executeSearch(env.AQUILLA_PG, { q: "Carril", side: "target" }, toolCtx("")))).toEqual([])
    expect(hitIds(await executeSearch(env.AQUILLA_PG, { q: "Carril", side: "target" }, toolCtx(laneB)))).toEqual([cellId("c1")])
    expect(hitIds(await executeSearch(env.AQUILLA_PG, { q: "cosas", side: "target" }, toolCtx(laneB)))).toEqual([])
    expect(hitIds(await executeSearch(env.AQUILLA_PG, { q: "cosas", side: "target" }, toolCtx("")))).toEqual([cellId("c2")])
  })

  it("search side cells keeps source hits in a non-default lane", async () => {
    await seedWorld()
    const laneB = crypto.randomUUID()

    await env.AQUILLA_PG.prepare(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, canonical_ref, event_id, last_edit_at, lane_id) VALUES (?, ?, ?, 'target', 'Carril B unico', ?, ?, 0, (SELECT aquilla_test_resolve_target_lane(?, ?)))`,
    )
      .bind(PROJECT, FILE, cellId("c1"), "MRK 4:1", crypto.randomUUID(), PROJECT, laneB)
      .run()

    const hits = async (q: string) =>
      (await executeSearch(env.AQUILLA_PG, { q, side: "cells" }, toolCtx(laneB))).data?.hits?.map((h) => [h.side, h.ref]) ?? []

    // Source text is shared by every lane; target text is this lane's only
    expect(await hits("sower")).toEqual([["source", "MRK 4:3"]])
    expect(await hits("Carril")).toEqual([["target", "MRK 4:1"]])
    expect(await hits("cosas")).toEqual([])
  })

  it("selectCellPairs requires an explicit lane (compile-time) and scopes to it (runtime)", async () => {
    await seedWorld()
    // @ts-expect-error a lane is required: no caller may leave it out (AQU-1610)
    const untyped = selectCellPairs(env.AQUILLA_PG, PROJECT, { fileId: FILE })
    await untyped.catch(() => undefined)
    const pairs = await selectCellPairs(env.AQUILLA_PG, PROJECT, { fileId: FILE, targetLang: "no-such-lane" })
    expect(pairs).toHaveLength(4)
    expect(pairs.every((p) => !p.hasTargetRow && p.target === "")).toBe(true)
  })
})
