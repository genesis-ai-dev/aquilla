// The AI drafting examples setting (`draftingSettings.exampleValidation`) has
// three levels, and the search corpus is where they are told apart:
//
//   all              any translated cell
//   validated        at least one validation of the cell's current text
//   fully-validated  the project's validation count is met (cells.validated)
//
// The project below requires TWO validations, the only kind of project where
// the last two differ: a cell one reviewer approved is "validated" but not
// "fully validated". A team that asked for fully validated examples must
// never be handed that cell, and a team that asked for validated ones must.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"
import { handleBranchingSearchRequest } from "../events/branching-search-route"
import { handleBranchingSearchPassagesRequest } from "../events/branching-search-passages-route"
import { hashQueryParams } from "../lib/branching-search/cache"
import { loadCorpus } from "../lib/branching-search/corpus"
import type { LoadedVirtualFile } from "../../../db/shared/virtual-source-store"
import { makeTestDb, type TestDb } from "./helpers/pg-test-db"
import { makeTestToken } from "./helpers/auth"

const SECRET = "branching-search-validation-secret"
const PROJECT = "proj-val"
const FILE = "file-gen"
const QUERY = "God called the light"

const FULL = "cell-full" // two validators: meets the project's count
const ONCE = "cell-once" // one validator: validated, not fully
const STALE = "cell-stale" // one validator, of text that was since edited
const DRAFT = "cell-draft" // translated, nobody validated it
const EMPTY = "cell-empty" // no translation

// A virtual source file (AQU-2459) keeps its source cells in R2, not in
// `cells`, so the corpus pairs them with their translations in code instead
// of in the SQL join. The same four kinds of cell, in a file of that kind.
const VFILE = "file-virtual"
const V_CELLS = [FULL, ONCE, DRAFT, EMPTY].map((id) => `v-${id}`)

vi.mock("../../../db/shared/virtual-source-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../db/shared/virtual-source-store")>()),
  loadProjectVirtualSourceFiles: async () => [
    {
      head: { fileId: "file-virtual", revisionEventId: "ev-virtual-revision" },
      rows: ["cell-full", "cell-once", "cell-draft", "cell-empty"].map((id) => ({
        cell_id: `v-${id}`, anchor_cell_id: null, value: `God called the light v-${id}`, event_id: `ev-v-${id}-source`,
      })),
    } as unknown as LoadedVirtualFile,
  ],
}))

const head = (cellId: string) => `ev-${cellId}-target`

function source(cellId: string) {
  return {
    project_id: PROJECT, file_id: FILE, cell_id: cellId, side: "source",
    value: `${QUERY} ${cellId}`, target_lang: "", event_id: `ev-${cellId}-source`,
    last_edit_at: 1700000000000, validated: 0,
  }
}

function target(cellId: string, value: string, validated: number, fileId = FILE) {
  return {
    project_id: PROJECT, file_id: fileId, cell_id: cellId, side: "target",
    value, target_lang: "", event_id: head(cellId), last_edit_at: 1700000000000, validated,
  }
}

function validator(cellId: string, username: string, eventId = head(cellId), fileId = FILE) {
  return {
    project_id: PROJECT, file_id: fileId, cell_id: cellId, target_lang: "",
    event_id: eventId, username, decided_ts: 1700000000000,
  }
}

let t: TestDb

beforeAll(async () => {
  t = await makeTestDb({
    cells: [
      ...[FULL, ONCE, STALE, DRAFT, EMPTY].map(source),
      target(FULL, "traducción completa", 1),
      target(ONCE, "traducción revisada una vez", 0),
      target(STALE, "traducción editada después", 0),
      target(DRAFT, "borrador sin revisar", 0),
      target(`v-${FULL}`, "traducción completa", 1, VFILE),
      target(`v-${ONCE}`, "traducción revisada una vez", 0, VFILE),
      target(`v-${DRAFT}`, "borrador sin revisar", 0, VFILE),
    ],
    cell_validators: [
      validator(FULL, "ana"),
      validator(FULL, "ben"),
      validator(ONCE, "ana"),
      validator(STALE, "ana", "ev-an-older-commit"),
      validator(`v-${FULL}`, "ana", undefined, VFILE),
      validator(`v-${FULL}`, "ben", undefined, VFILE),
      validator(`v-${ONCE}`, "ana", undefined, VFILE),
    ],
  })
})
afterAll(async () => {
  await t.close()
})

async function searchIds(qs: string): Promise<string[]> {
  const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE })
  const req = new Request(
    `https://w/api/v1/projects/${PROJECT}/branching-search?q=${encodeURIComponent(QUERY)}&topK=20${qs}`,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  const res = (await handleBranchingSearchRequest(req, { AQUILLA_PG: t.db, SYNC_SECRET_KEY: SECRET }))!
  expect(res.status).toBe(200)
  const body = (await res.json()) as { results: Array<{ cellId: string }> }
  return body.results.map((r) => r.cellId).sort()
}

describe("GET /branching-search validation levels", () => {
  it("fully-validated returns only cells that met the project's validation count", async () => {
    expect(await searchIds("&validation=fully-validated")).toEqual([FULL])
  })

  it("validated adds cells with one validation of their current text, and no others", async () => {
    // STALE's only validation was of an earlier text, so it is not a
    // validation of what the cell says now.
    expect(await searchIds("&validation=validated")).toEqual([FULL, ONCE].sort())
  })

  it("all returns every translated cell and never an untranslated one", async () => {
    expect(await searchIds("&validation=all")).toEqual([DRAFT, FULL, ONCE, STALE].sort())
  })

  it("a client from before the three levels (validatedOnly=true) still gets fully validated cells", async () => {
    expect(await searchIds("&validatedOnly=true")).toEqual([FULL])
  })

  it("validation wins over the legacy flag a new client sends beside it", async () => {
    expect(await searchIds("&validation=validated&validatedOnly=true")).toEqual([FULL, ONCE].sort())
  })

  it("an unknown level falls back to the legacy flag rather than opening the corpus", async () => {
    expect(await searchIds("&validation=everything&validatedOnly=true")).toEqual([FULL])
  })
})

describe("GET /branching-search/passages validation levels", () => {
  it("anchors passages only on cells the level admits", async () => {
    const hits = async (level: string) => {
      const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE })
      const req = new Request(
        `https://w/api/v1/projects/${PROJECT}/branching-search/passages` +
          `?q=${encodeURIComponent(QUERY)}&topK=20&radius=0&validation=${level}`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
      const res = (await handleBranchingSearchPassagesRequest(req, { AQUILLA_PG: t.db, SYNC_SECRET_KEY: SECRET }))!
      expect(res.status).toBe(200)
      const body = (await res.json()) as { passages: Array<{ cells: Array<{ cellId: string; hit: boolean }> }> }
      return body.passages.flatMap((p) => p.cells.filter((c) => c.hit).map((c) => c.cellId)).sort()
    }
    expect(await hits("fully-validated")).toEqual([FULL])
    expect(await hits("validated")).toEqual([FULL, ONCE].sort())
  })
})

describe("validation levels over a virtual source file", () => {
  const virtualIds = async (validation?: "all" | "validated" | "fully-validated") => {
    const corpus = await loadCorpus(
      { AQUILLA_PG: t.db, SNAPSHOTS: {} as R2Bucket },
      { projectId: PROJECT, validation },
    )
    return corpus.cells.filter((c) => c.fileId === VFILE).map((c) => c.cellId).sort()
  }
  const v = (...ids: string[]) => ids.map((id) => `v-${id}`).sort()

  it("admits the same cells at each level as a file whose source is stored in Postgres", async () => {
    expect(await virtualIds("fully-validated")).toEqual(v(FULL))
    expect(await virtualIds("validated")).toEqual(v(FULL, ONCE))
    expect(await virtualIds("all")).toEqual(v(FULL, ONCE, DRAFT))
  })

  it("with no level asked for, keeps every source cell (plain search, not drafting)", async () => {
    expect(await virtualIds()).toEqual(V_CELLS.slice().sort())
  })
})

describe("hashQueryParams validation level", () => {
  it("keys each level apart, so one level's cached results never answer another's", async () => {
    const base = { q: QUERY, topK: 5, excludeCellId: null, targetLang: "" }
    const hashes = await Promise.all(
      [undefined, "all", "validated", "fully-validated"].map((validation) =>
        hashQueryParams({ ...base, validation }),
      ),
    )
    expect(new Set(hashes).size).toBe(4)
  })
})
