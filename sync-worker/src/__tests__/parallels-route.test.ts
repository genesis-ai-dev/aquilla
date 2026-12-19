// AQU-2995: POST /parallels answers, for each named cell, with the project's
// other cells whose source says nearly the same thing — read through the real
// corpus loader, so the verse address and the lane's translation come from the
// projection the way the editor will get them.

import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { handleParallelsRequest, MAX_PARALLEL_CELLS } from "../events/parallels-route"
import { makeTestDb, type TestDb } from "./helpers/pg-test-db"
import { makeTestToken } from "./helpers/auth"

const SECRET = "parallels-route-secret"
const PROJECT = "proj-parallels"
const PSA = "file-psa"
const SAM = "file-2sa"

const DISTRESS_PSA = "In my distress I called upon the LORD, and cried unto my God: he heard my voice out of his temple."
const DISTRESS_SAM = "In my distress I called upon the LORD, and cried to my God: and he did hear my voice out of his temple."
const ES = "En mi angustia invoqué al SEÑOR"
const FR = "Dans ma détresse j'ai invoqué l'Éternel"

interface Seed {
  file_id: string
  cell_id: string
  side: "source" | "target"
  value: string
  canonical_ref?: string
  validated?: number
  target_lang?: string
}

function row(c: Seed) {
  return {
    project_id: PROJECT,
    file_id: c.file_id,
    cell_id: c.cell_id,
    side: c.side,
    value: c.value,
    canonical_ref: c.canonical_ref ?? null,
    target_lang: c.target_lang ?? "",
    event_id: `ev-${c.cell_id}-${c.side}-${c.target_lang ?? ""}`,
    last_edit_at: 1700000000000,
    validated: c.validated ?? 0,
  }
}

const CELLS: Seed[] = [
  { file_id: PSA, cell_id: "psa-18-6", side: "source", value: DISTRESS_PSA, canonical_ref: "PSA 18:6" },
  { file_id: PSA, cell_id: "psa-23-1", side: "source", value: "The LORD is my shepherd; I shall not want.", canonical_ref: "PSA 23:1" },
  { file_id: SAM, cell_id: "sam-22-7", side: "source", value: DISTRESS_SAM, canonical_ref: "2SA 22:7" },
  { file_id: SAM, cell_id: "sam-22-7", side: "target", value: ES, validated: 1 },
  { file_id: SAM, cell_id: "sam-22-7", side: "target", value: FR, target_lang: "French" },
]

let t: TestDb

beforeAll(async () => {
  t = await makeTestDb({ cells: CELLS.map(row) })
})
afterAll(async () => {
  await t.close()
})

async function post(body: unknown, opts: { token?: string | null } = {}) {
  const token = opts.token === undefined
    ? await makeTestToken(SECRET, { projectId: PROJECT, fileId: PSA })
    : opts.token
  const req = new Request(`https://w/api/v1/projects/${PROJECT}/parallels`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  })
  return (await handleParallelsRequest(req, { AQUILLA_PG: t.db, SYNC_SECRET_KEY: SECRET }))!
}

describe("POST /parallels (AQU-2995)", () => {
  it("returns a verse's parallel with its address, translation and validation", async () => {
    const res = await post({ fileId: PSA, cellIds: ["psa-18-6", "psa-23-1"] })
    expect(res.status).toBe(200)
    const { parallels } = (await res.json()) as { parallels: Record<string, Array<Record<string, unknown>>> }
    expect(Object.keys(parallels)).toEqual(["psa-18-6"])
    expect(parallels["psa-18-6"]).toHaveLength(1)
    expect(parallels["psa-18-6"][0]).toMatchObject({
      cellId: "sam-22-7",
      fileId: SAM,
      sourceText: DISTRESS_SAM,
      targetText: ES,
      validated: true,
      canonicalRef: "2SA 22:7",
    })
    expect(parallels["psa-18-6"][0].similarity).toBeGreaterThan(0.75)
  })

  it("reads the translation of the lane that was asked for", async () => {
    const res = await post({ fileId: PSA, cellIds: ["psa-18-6"], targetLang: "French" })
    const { parallels } = (await res.json()) as { parallels: Record<string, Array<{ targetText: string; validated: boolean }>> }
    expect(parallels["psa-18-6"][0]).toMatchObject({ targetText: FR, validated: false })
  })

  it("refuses a request without a token, a malformed body, and too many cells", async () => {
    expect((await post({ fileId: PSA, cellIds: ["psa-18-6"] }, { token: null })).status).toBe(401)
    expect((await post({ cellIds: ["psa-18-6"] })).status).toBe(400)
    expect((await post({ fileId: PSA, cellIds: "psa-18-6" })).status).toBe(400)
    const tooMany = Array.from({ length: MAX_PARALLEL_CELLS + 1 }, (_, i) => `c${i}`)
    expect((await post({ fileId: PSA, cellIds: tooMany })).status).toBe(400)
  })

  it("leaves other paths and methods to other handlers", async () => {
    const get = new Request(`https://w/api/v1/projects/${PROJECT}/parallels`)
    expect(await handleParallelsRequest(get, { AQUILLA_PG: t.db, SYNC_SECRET_KEY: SECRET })).toBeNull()
  })
})
