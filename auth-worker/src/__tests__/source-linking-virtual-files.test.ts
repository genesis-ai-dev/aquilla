// AQU-2459: a clone of an upstream whose files are virtual (source text in an R2
// revision manifest, not in `cells`) gets the same content as a clone of a
// row-stored one. `snapshotSourceCells` read `cells` alone, so the new project
// got every file and none of its lines — or only the few lines edited since.
//
// Every case runs on both storages against the same expectations.

import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import { deterministicDownstreamFileId, snapshotSourceCells } from "../services/source-linking"
import { resetVirtualSourceCacheForTests } from "../../../db/shared/virtual-source-store"

const UP = "proj-virt-up"
const DOWN = "proj-virt-down"
type Storage = "row-stored" | "virtual"

interface Line {
  cellId: string
  text: string
  canonicalRef: string
  metadata?: Record<string, unknown>
}

const LINES: Line[] = [
  { cellId: "c1", text: "In the beginning", canonicalRef: "GEN 1:1", metadata: { aquillaImport: { milestone: "Genesis 1" } } },
  { cellId: "c2", text: "And the earth was void", canonicalRef: "GEN 1:2" },
  { cellId: "c3", text: "And God said", canonicalRef: "GEN 1:3" },
]

async function insertRow(fileId: string, line: Line, anchor: string | null, extra: { hidden?: boolean; tombstoned?: boolean } = {}) {
  await env.AQUILLA_PG.prepare(
    `INSERT INTO cells (project_id, file_id, cell_id, side, value, type, canonical_ref, anchor_cell_id,
                        event_id, last_edit_at, metadata, hidden_at, tombstoned_at)
     VALUES (?, ?, ?, 'source', ?, 'verse', ?, ?, ?, 1000, ?::text::jsonb, ?, ?)`,
  )
    .bind(
      UP, fileId, line.cellId, line.text, line.canonicalRef, anchor, `e-${fileId}-${line.cellId}`,
      line.metadata ? JSON.stringify(line.metadata) : null,
      extra.hidden ? 1700000000000 : null, extra.tombstoned ? 1700000000000 : null,
    )
    .run()
}

async function seedFile(storage: Storage, fileId: string, opts: { deleted?: boolean; manifest?: boolean } = {}) {
  const virtual = storage === "virtual"
  await env.AQUILLA_PG.prepare(
    `INSERT INTO files (id, project_id, name, kind, event_id, created_at, updated_at, source_virtual, head_revision_n, deleted_at)
     VALUES (?, ?, ?, 'text', 'e-file', 1000, 1000, ?, ?, ?)`,
  )
    .bind(fileId, UP, `${fileId}.usfm`, virtual, virtual ? 1 : null, opts.deleted ? 2000 : null)
    .run()
  if (!virtual) {
    for (const [i, line] of LINES.entries()) await insertRow(fileId, line, LINES[i - 1]?.cellId ?? null)
    return
  }
  const key = `virtual-clone-fixture/${fileId}/1`
  await env.AQUILLA_PG.prepare(
    `INSERT INTO file_revisions (project_id, file_id, revision_n, artifact_sha256, filter_stamp, options_hash,
                                 manifest_r2_key, unit_count, origin, event_id, author, created_at)
     VALUES (?, ?, 1, 'hash', 'usfm', 'opts', ?, 3, 'import', 'e-rev', 'lead', 1000)`,
  )
    .bind(UP, fileId, key)
    .run()
  if (opts.manifest === false) return
  await env.SNAPSHOTS!.put(key, JSON.stringify({
    units: LINES.map((l, i) => ({ ...l, type: "verse", sequenceIndex: i, eventId: `e-${fileId}-${l.cellId}` })),
  }))
}

/** Hide c2: on a virtual file that is what first gives the line a row. */
async function hideC2(storage: Storage, fileId: string) {
  if (storage === "virtual") return insertRow(fileId, LINES[1], "c1", { hidden: true })
  await env.AQUILLA_PG.prepare(
    "UPDATE cells SET hidden_at = 1700000000000 WHERE project_id = ? AND file_id = ? AND cell_id = 'c2'",
  ).bind(UP, fileId).run()
}

async function copied() {
  const { results } = await env.AQUILLA_PG.prepare(
    `SELECT f.name, c.cell_id, c.value, c.type, c.canonical_ref, c.anchor_cell_id, c.metadata,
            c.hidden_at IS NOT NULL AS hidden
       FROM cells c JOIN files f ON f.id = c.file_id AND f.project_id = c.project_id
      WHERE c.project_id = ? AND c.side = 'source' ORDER BY f.name, c.cell_id`,
  )
    .bind(DOWN)
    .all<Record<string, unknown>>()
  return results ?? []
}

const expected = (name: string, hidden: string[] = []) =>
  LINES.map((l, i) => ({
    name: `${name}.usfm`, cell_id: l.cellId, value: l.text, type: "verse", canonical_ref: l.canonicalRef,
    anchor_cell_id: LINES[i - 1]?.cellId ?? null, metadata: l.metadata ?? null, hidden: hidden.includes(l.cellId),
  }))

const args = { upstreamProjectId: UP, targetProjectId: DOWN, authorUsername: "lead" }

beforeEach(async () => {
  resetVirtualSourceCacheForTests()
  for (const id of [UP, DOWN]) {
    await env.AQUILLA_PG.prepare("INSERT INTO projects (id, name, created_by) VALUES (?, ?, 1)").bind(id, id).run()
  }
})

describe.each<Storage>(["row-stored", "virtual"])("snapshotSourceCells from a %s upstream", (storage) => {
  it("copies every line, with a hidden one arriving hidden", async () => {
    await seedFile(storage, "gen")
    await hideC2(storage, "gen")
    expect(await snapshotSourceCells(env, args)).toBe(3)
    expect(await copied()).toEqual(expected("gen", ["c2"]))
    // A replay of the log has to rebuild the same lines.
    const { results } = await env.AQUILLA_PG.prepare(
      "SELECT cell_id FROM events WHERE project_id = ? AND kind = 'source.cell.create' ORDER BY cell_id",
    ).bind(DOWN).all<{ cell_id: string }>()
    expect(results?.map((r) => r.cell_id)).toEqual(["c1", "c2", "c3"])
  })

  it("copies only the followed files, and never a deleted one", async () => {
    await seedFile(storage, "gen")
    await seedFile(storage, "exo")
    await seedFile(storage, "old", { deleted: true })
    expect(await snapshotSourceCells(env, { ...args, onlyUpstreamFileIds: ["exo"] })).toBe(3)
    expect(await copied()).toEqual(expected("exo"))
    expect(await snapshotSourceCells(env, args)).toBe(6)
    expect(await copied()).toEqual([...expected("exo"), ...expected("gen")])
  })

  it("detach refreshes the copy the live link made instead of adding a second one", async () => {
    await seedFile(storage, "gen")
    const mirrored = deterministicDownstreamFileId(DOWN, "gen")
    await env.AQUILLA_PG.prepare(
      `INSERT INTO files (id, project_id, name, kind, event_id, created_at, updated_at)
       VALUES (?, ?, 'gen.usfm', 'text', 'm-file', 1000, 1000)`,
    ).bind(mirrored, DOWN).run()
    await env.AQUILLA_PG.prepare(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, type, canonical_ref, event_id, last_edit_at)
       VALUES (?, ?, 'c1', 'source', 'an older wording', 'verse', 'GEN 1:1', 'm-c1', 1000)`,
    ).bind(DOWN, mirrored).run()

    expect(await snapshotSourceCells(env, args)).toBe(3)
    const cells = await copied()
    expect(cells.map((c) => c.value)).toEqual(LINES.map((l) => l.text))
    // c1 was already there, so it is an edit on its own chain, not a new line.
    const commit = await env.AQUILLA_PG.prepare(
      "SELECT parent_id FROM events WHERE project_id = ? AND kind = 'source.cell.commit' AND cell_id = 'c1'",
    ).bind(DOWN).first<{ parent_id: string }>()
    expect(commit?.parent_id).toBe("m-c1")
  })
})

it("leaves out a line deleted from a virtual file, whose row is kept as a tombstone", async () => {
  await seedFile("virtual", "gen")
  await insertRow("gen", LINES[1], "c1", { tombstoned: true })
  expect(await snapshotSourceCells(env, args)).toBe(2)
  expect((await copied()).map((c) => c.cell_id)).toEqual(["c1", "c3"])
})

it("still copies the other files when one virtual file's manifest cannot be read", async () => {
  await seedFile("virtual", "gen")
  await seedFile("virtual", "lost", { manifest: false })
  expect(await snapshotSourceCells(env, args)).toBe(3)
  expect(await copied()).toEqual(expected("gen"))
})
