// AQU-2868: a project whose target lane is tagged (no '' lane) used to score
// that tag as no cells, because an unnamed rollup asked for legacy tag ''.

import { describe, expect, it } from "vitest"
import { handleHealthRollupRequest } from "../events/health-rollup-route"
import { makeTestDb } from "./helpers/pg-test-db"
import { makeTestToken } from "./helpers/auth"

const SECRET = "test-secret"
const PROJECT = "proj-test-123"

function cell(
  id: string,
  side: "source" | "target",
  tag: string,
  value: string,
  validated: number,
) {
  return {
    project_id: PROJECT,
    file_id: "file-gen",
    cell_id: id,
    side,
    value,
    target_lang: tag,
    event_id: `${side}-${id}-${tag}`,
    last_editor: "x",
    last_edit_at: 1,
    validated,
    word_count: 1,
  }
}

async function rollup(search: string, db: Awaited<ReturnType<typeof makeTestDb>>["db"]) {
  const token = await makeTestToken(SECRET, {
    projectId: PROJECT,
    fileId: "__project__",
    role: 700,
  })
  const res = await handleHealthRollupRequest(
    new Request(`https://example.com/api/v1/projects/${PROJECT}/health-rollup${search}`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
    { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET },
  )
  expect(res?.status).toBe(200)
  return (await res!.json()) as {
    projectHealth: number
    totalCells: number
    fileHealth: Record<string, number>
  }
}

describe("health rollup lane (AQU-2868)", () => {
  it("scores a tagged lane's translated cells, by tag or by id", async () => {
    const { db } = await makeTestDb({
      lanes: [
        { id: "eslane01", project_id: PROJECT, role: "target", name: "Spanish", legacy_tag: "es", position: 1 },
        { id: "frlane01", project_id: PROJECT, role: "target", name: "French", legacy_tag: "fr", position: 2 },
      ],
      cells: [
        cell("c1", "source", "", "one", 0),
        cell("c2", "source", "", "two", 0),
        cell("c3", "source", "", "three", 0),
        cell("c4", "source", "", "four", 0),
        cell("c1", "target", "es", "uno", 1),
        cell("c2", "target", "es", "dos", 1),
        cell("c3", "target", "es", "", 1),
        cell("c4", "target", "fr", "quatre", 1),
      ],
    })

    const spanish = { projectHealth: 100, totalCells: 2, fileHealth: { "file-gen": 100 } }
    expect(await rollup("", db)).toMatchObject(spanish)
    expect(await rollup("?lane=es", db)).toMatchObject(spanish)
    expect(await rollup("?lane=eslane01", db)).toMatchObject(spanish)

    const french = await rollup("?lane=fr", db)
    expect(french.totalCells).toBe(1)
    expect(french.projectHealth).toBe(100)
    expect(french.fileHealth["file-gen"]).toBe(100)
  })

  it("keeps an unnamed read on the blank lane when the project still has one", async () => {
    const { db } = await makeTestDb({
      lanes: [
        { id: "deflane1", project_id: PROJECT, role: "target", name: "Default", legacy_tag: "", position: 1 },
        { id: "frlane01", project_id: PROJECT, role: "target", name: "French", legacy_tag: "fr", position: 2 },
      ],
      cells: [
        cell("c1", "source", "", "one", 0),
        cell("c2", "source", "", "two", 0),
        cell("c1", "target", "", "default line", 1),
        cell("c2", "target", "fr", "ligne", 1),
      ],
    })
    const body = await rollup("", db)
    expect(body.totalCells).toBe(1)
    expect(body.projectHealth).toBe(100)
    expect(body.fileHealth["file-gen"]).toBe(100)
  })
})
