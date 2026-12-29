import { describe, expect, it } from "vitest"
import { authorize } from "../events/authorize"
import { makeTestToken } from "./helpers/auth"
import { makeTestDb } from "./helpers/pg-test-db"
import type { RawEvent } from "../events/types"
import type { SyncTokenClaims } from "../auth"

const SECRET = "write-wall-secret"
const PROJECT = "proj-write"
const FILE = "file-write"
const ES = "lane-es"
const FR = "lane-fr"

function commit(targetLang: string): RawEvent<"target.cell.commit"> {
  return {
    id: "00000000-0000-7000-0000-0000000000a1",
    schemaVersion: 1,
    kind: "target.cell.commit",
    projectId: PROJECT,
    fileId: FILE,
    cellId: "cell-1",
    parentId: "00000000-0000-7000-0000-000000000000",
    author: "alice",
    payload: { value: "hola", valueHtml: "<p>hola</p>", targetLang },
    clientTs: Date.now(),
  }
}

function markup(targetLang: string, extra: Record<string, unknown> = {}): RawEvent<"source.cell.metadata.patch"> {
  return {
    ...commit(targetLang),
    schemaVersion: 2,
    kind: "source.cell.metadata.patch",
    parentId: null,
    payload: {
      version: 1,
      metadata: {},
      targetMarkup: { html: "<p>hola</p>", editEventId: "00000000-0000-7000-0000-000000000000" },
      targetLang,
      ...extra,
    },
  }
}

async function db() {
  const { db } = await makeTestDb({
    lanes: [
      { id: ES, project_id: PROJECT, role: "target", name: "Spanish", lang_code: "es", legacy_tag: "es" },
      { id: FR, project_id: PROJECT, role: "target", name: "French", lang_code: "fr", legacy_tag: "fr" },
    ],
  })
  return db
}

async function token(partial: Partial<SyncTokenClaims> = {}) {
  return makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: 400, ...partial })
}

describe("AQU-1415 write wall", () => {
  it("keeps the additive scopes path when the flag is unset", async () => {
    const res = await authorize(await token(), commit("es"), SECRET, await db(), undefined, undefined)
    expect(res.ok).toBe(true)
  })

  it("denies a contributor with no grant and allows the granted lane only", async () => {
    const database = await db()
    const denied = await authorize(
      await token(),
      commit("es"),
      SECRET,
      database,
      undefined,
      "1",
    )
    expect(denied).toMatchObject({ ok: false, status: 403 })

    const allowed = await authorize(
      await token({ laneGrants: [{ lane: ES, level: 400 }] }),
      commit("es"),
      SECRET,
      database,
      undefined,
      "1",
    )
    expect(allowed.ok).toBe(true)

    const sibling = await authorize(
      await token({ laneGrants: [{ lane: ES, level: 400 }] }),
      commit("fr"),
      SECRET,
      database,
      undefined,
      "1",
    )
    expect(sibling).toMatchObject({ ok: false, status: 403 })
  })

  it("lets a maintainer write every lane without a grant", async () => {
    const res = await authorize(
      await token({ role: 600 }),
      commit("fr"),
      SECRET,
      await db(),
      undefined,
      "1",
    )
    expect(res.ok).toBe(true)
  })

  it("elevates a commenter only inside the granted lane", async () => {
    const database = await db()
    const elevated = await authorize(
      await token({ role: 200, laneGrants: [{ lane: ES, level: 400 }] }),
      commit("es"),
      SECRET,
      database,
      undefined,
      "1",
    )
    expect(elevated.ok).toBe(true)

    const other = await authorize(
      await token({ role: 200, laneGrants: [{ lane: ES, level: 400 }] }),
      commit("fr"),
      SECRET,
      database,
      undefined,
      "1",
    )
    expect(other.ok).toBe(false)
  })

  it("still enforces file scopes while the wall is on", async () => {
    const res = await authorize(
      await token({
        laneGrants: [{ lane: ES, level: 400 }],
        scopes: [{ kind: "file", value: "other-file" }],
      }),
      commit("es"),
      SECRET,
      await db(),
      undefined,
      "1",
    )
    expect(res).toMatchObject({ ok: false, status: 403 })
  })

  it("holds one lane's target markup to that lane's grant", async () => {
    const database = await db()
    const lead = await token({ role: 500, laneGrants: [{ lane: ES, level: 500 }] })
    expect((await authorize(lead, markup("es"), SECRET, database, undefined, "1")).ok).toBe(true)
    expect(await authorize(lead, markup("fr"), SECRET, database, undefined, "1"))
      .toMatchObject({ ok: false, status: 403 })
    // Naming the lane by id is the same write.
    expect(await authorize(lead, markup("fr", { targetLang: undefined, laneId: FR }), SECRET, database, undefined, "1"))
      .toMatchObject({ ok: false, status: 403 })
  })

  it("holds target markup to a lane scope with the wall off", async () => {
    const database = await db()
    const scoped = await token({ role: 500, scopes: [{ kind: "lane", value: ES }] })
    expect((await authorize(scoped, markup("es"), SECRET, database, undefined, undefined)).ok).toBe(true)
    expect(await authorize(scoped, markup("fr"), SECRET, database, undefined, undefined))
      .toMatchObject({ ok: false, status: 403 })
  })

  it("does not let a lane grant raise a contributor to a patch of the shared source", async () => {
    const contributor = await token({ role: 400, laneGrants: [{ lane: ES, level: 500 }] })
    expect(await authorize(contributor, markup("es", { valueHtml: "<p>source</p>" }), SECRET, await db(), undefined, "1"))
      .toMatchObject({ ok: false, status: 403 })
  })
})
