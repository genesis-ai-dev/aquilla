import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handleCorsPreflight, withCors } from "../cors"
import { handlePublishedRequest, type PublishedEnv } from "../published/route"
import { makeTestToken } from "./helpers/auth"
import { makeTestDb, type TestDb } from "./helpers/pg-test-db"

const SECRET = "published-test-secret"
const MALAY = "aaaa0001"
const THAI = "aaaa0002"
let data: TestDb
let env: PublishedEnv
let owner: string

async function call(path: string, token?: string, body?: unknown, as: PublishedEnv = env) {
  return (await handlePublishedRequest(new Request(`https://sync.test/published${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), as, "/sync"))!
}
const publish = (token = owner, fileId = "f", laneId = MALAY) =>
  call("", token, { projectId: "p", fileId, laneId, name: "Pattani Bible" })
async function publishedToken() {
  const response = await publish()
  expect(response.status, await response.clone().text()).toBe(201)
  return (await response.json() as { token: string }).token
}
const catalog = (token: string) => call(`/${token}/api/available_translations.json`)
const sql = (text: string) => data.db.prepare(text).run()

const setOptIn = (value: unknown) => data.db.prepare(`INSERT INTO project_settings (project_id, settings) VALUES ('p', ?)
  ON CONFLICT (project_id) DO UPDATE SET settings = EXCLUDED.settings`)
  .bind(JSON.stringify(value === undefined ? {} : { publishedBiblesEnabled: value })).run()

const cell = (cell_id: string, side: string, value: string, ref: string, anchor: string | null, extra: object = {}) =>
  ({ project_id: "p", file_id: "f", cell_id, side, lane_id: side === "source" ? "aaaa0000" : MALAY, value, canonical_ref: ref,
    anchor_cell_id: anchor, event_id: `${cell_id}-${side}`, last_edit_at: 1, ...extra })

beforeAll(async () => {
  data = await makeTestDb({
    users: [{ id: 1, username: "owner", email: "owner@example.test" }, { id: 2, username: "lead", email: "lead@example.test" }],
    projects: [{ id: "p", name: "Pattani", created_by: 1 }],
    project_members: [
      { project_id: "p", user_id: 1, role_level: 700, granted_by: 1 },
      { project_id: "p", user_id: 2, role_level: 500, granted_by: 1 },
    ],
    files: [
      { id: "f", project_id: "p", name: "Mark", event_id: "f-event" },
      { id: "notes", project_id: "p", name: "Notes", event_id: "n-event" },
    ],
    // Languages added today carry their own name as the tag, never "".
    lanes: [
      { id: "aaaa0000", project_id: "p", role: "source", language: "English", position: 0 },
      { id: MALAY, project_id: "p", role: "target", language: "Pattani Malay", legacy_tag: "Pattani Malay", position: 1 },
      { id: THAI, project_id: "p", role: "target", language: "Thai", legacy_tag: "Thai", position: 2 },
    ],
    // Ids sort c, b, a: only the anchor chain gives the document's order.
    cells: [
      cell("c", "source", "SOURCE ONE", "MRK 1:1", null), cell("c", "target", "Verse one.", "MRK 1:1", null),
      cell("b", "source", "SOURCE TWO", "MRK 1:2", "c"),
      cell("a", "source", "SOURCE THREE", "MRK 1:3", "b"), cell("a", "target", "Verse three.", "MRK 1:3", "b"),
      cell("h", "source", "SOURCE HIDDEN", "MRK 1:4", "a", { hidden_at: 5 }), cell("h", "target", "Hidden words", "MRK 1:4", "a"),
      cell("b", "target", "Thai verse two.", "MRK 1:2", "c", { lane_id: THAI, event_id: "b-thai" }),
    ],
  })
  env = { AQUILLA_PG: data.db, SYNC_SECRET_KEY: SECRET, PUBLISHED_BIBLES_ENABLED: "true" }
  owner = await makeTestToken(SECRET, { projectId: "p", userId: 1, username: "owner", role: 700 })
})
afterAll(async () => { await data.close() })
beforeEach(async () => {
  await sql("UPDATE projects SET archived_at = NULL, is_active = TRUE, org_id = NULL WHERE id = 'p'")
  await sql("UPDATE project_members SET role_level = 700 WHERE project_id = 'p' AND user_id = 1")
  await setOptIn(true)
})

describe("published Bibles", () => {
  it("is absent everywhere unless the deployment turns it on", async () => {
    const token = await publishedToken()
    const off = { ...env, PUBLISHED_BIBLES_ENABLED: undefined }
    expect((await call(`/${token}/api/available_translations.json`, undefined, undefined, off)).status).toBe(404)
    expect((await call("", owner, { projectId: "p", fileId: "f", laneId: MALAY, name: "X" }, off)).status).toBe(404)
  })
  it("needs the project's own opt-in, for new links and existing ones", async () => {
    const token = await publishedToken()
    for (const off of [undefined, false, "true"]) {
      await setOptIn(off)
      expect((await publish()).status).toBe(403)
      expect((await catalog(token)).status).toBe(404)
    }
    expect((await call(`/${token}/revoke`, owner, {})).status).toBe(200) // stopping never needs it
  })
  it("lets a reader with no account follow the links from catalog to chapter, in document order", async () => {
    const token = await publishedToken()
    const { translations: [translation] } = await (await catalog(token)).json() as { translations: Array<{ listOfBooksApiLink: string }> }
    const strip = (link: string) => link.replace("/sync/published", "")
    const { books } = await (await call(strip(translation.listOfBooksApiLink))).json() as { books: Array<{ firstChapterApiLink: string }> }
    const chapter = await (await call(strip(books[0].firstChapterApiLink))).json() as { chapter: { content: unknown } }
    expect(chapter.chapter.content).toEqual([
      { type: "verse", number: 1, content: ["Verse one."] }, { type: "verse", number: 3, content: ["Verse three."] },
    ])
  })
  it("never serves source text or hidden lines, even where the translation is missing", async () => {
    const token = await publishedToken()
    for (const path of ["available_translations", `aq_${token.slice(0, 8)}/books`, `aq_${token.slice(0, 8)}/MRK/1`]) {
      const response = await call(`/${token}/api/${path}.json`)
      expect(response.status).toBe(200)
      expect(await response.text()).not.toMatch(/SOURCE|Hidden words/)
    }
  })
  it("serves one language only, and stops when that language is archived", async () => {
    const response = await publish(owner, "f", THAI)
    const { token } = await response.json() as { token: string }
    const text = await (await call(`/${token}/api/aq_${token.slice(0, 8)}/MRK/1.json`)).text()
    expect(text).toContain("Thai verse two.")
    expect(text).not.toContain("Verse one.")
    expect(JSON.parse(text)).toMatchObject({ translation: { languageName: "Thai", language: "tha" } })
    await sql(`UPDATE lanes SET archived_at = now() WHERE id = '${THAI}'`)
    expect((await catalog(token)).status).toBe(404)
    await sql(`UPDATE lanes SET archived_at = NULL WHERE id = '${THAI}'`)
    expect((await publish(owner, "f", "aaaa0000")).status).toBe(404) // the source is not a choice
  })
  it("is an export: a Project Lead below the floor cannot publish, whatever their token claims", async () => {
    const lead = await makeTestToken(SECRET, { projectId: "p", userId: 2, username: "lead", role: 700 })
    expect((await publish(lead)).status).toBe(403)
    expect((await call("?projectId=p", lead)).status).toBe(403)
    expect((await publish("not-a-token")).status).toBe(401)
  })
  it("honours an org that reserves export to Owners, for new links and existing ones", async () => {
    await sql("UPDATE project_members SET role_level = 600 WHERE project_id = 'p' AND user_id = 1")
    const token = await publishedToken()
    await sql("INSERT INTO organizations (id, name, owner_user_id) VALUES (92, 'Strict org', 2)")
    await sql(`INSERT INTO org_settings (org_id, settings) VALUES (92, '{"exportMinRole":700}')`)
    await sql("UPDATE projects SET org_id = 92 WHERE id = 'p'")
    expect((await publish()).status).toBe(403)
    expect((await catalog(token)).status).toBe(404)
  })
  it("stops serving when the creator is demoted or the project is archived", async () => {
    const token = await publishedToken()
    await sql("UPDATE project_members SET role_level = 400 WHERE project_id = 'p' AND user_id = 1")
    expect((await catalog(token)).status).toBe(404)
    await sql("UPDATE project_members SET role_level = 700 WHERE project_id = 'p' AND user_id = 1")
    expect((await catalog(token)).status).toBe(200)
    await sql("UPDATE projects SET archived_at = now() WHERE id = 'p'")
    expect((await catalog(token)).status).toBe(404)
  })
  it("stops serving at once when publishing is stopped, and only a member may stop it", async () => {
    const token = await publishedToken()
    expect((await call(`/${token}/revoke`, undefined, {})).status).toBe(404)
    expect((await catalog(token)).status).toBe(200)
    expect((await call(`/${token}/revoke`, owner, {})).status).toBe(200)
    expect((await catalog(token)).status).toBe(404)
    const { published } = await (await call("?projectId=p", owner)).json() as { published: Array<{ token: string }> }
    expect(published.map((row) => row.token)).not.toContain(token)
  })
  it("refuses a file with no translated verses instead of handing out an empty Bible", async () => {
    expect((await publish(owner, "notes")).status).toBe(400)
    expect((await publish(owner, "foreign")).status).toBe(404)
  })
  it("answers other websites, which is where Seed Bible runs", () => {
    const request = new Request("https://sync.test/published/x/api/available_translations.json", { method: "OPTIONS" })
    expect(handleCorsPreflight(request)?.status).toBe(204)
    expect(withCors(Response.json({}), request).headers.get("Access-Control-Allow-Origin")).toBe("*")
  })
})

it("keeps the URL on upgrade, follows new files and counts only delivered verses", async () => {
  const token = await publishedToken()
  const path = "/" + token
  const api = path + "/api/aq_" + token.slice(0, 8)
  const load = () => call(api + "/MRK/1.json")
  const create = (selection: string[] | null) =>
    call("", owner, { projectId: "p", selection, laneId: MALAY, name: "Bible" })
  expect(await (await call("?projectId=p", owner)).json()).toMatchObject({
    files: [{ fileId: "f", name: "Mark" }],
  })
  expect((await create([])).status).toBe(400)
  expect((await create(["f", "foreign"])).status).toBe(404)
  expect((await create(["f"])).status).toBe(201)
  expect((await create(null)).status).toBe(201)
  expect((await call(path + "/upgrade", undefined, {})).status).toBe(404)
  expect((await load()).status).toBe(200)
  expect((await call(path + "/upgrade", owner, {})).status).toBe(200)
  await sql("INSERT INTO files (project_id,id,event_id,name) VALUES ('p','gen','g','Genesis')")
  await sql(`INSERT INTO cells
    (project_id,file_id,cell_id,side,lane_id,value,canonical_ref,event_id,last_edit_at)
    VALUES ('p','gen','g1','source','aaaa0000','Private','GEN 1:1','gs',1),
           ('p','gen','g1','target','aaaa0001','Beginning','GEN 1:1','gt',1),
           ('p','f','b','target','aaaa0001','Two','MRK 1:2','bt',1)`)
  const books = await (await call(api + "/books.json")).json() as { books: { id: string }[] }
  expect(books.books.map(b => b.id)).toEqual(["GEN", "MRK"])
  expect(await (await load()).json()).toMatchObject({
    previousChapterApiLink: "/sync/published" + api + "/GEN/1.json", numberOfVerses: 3,
  })
  expect((await call(api + "/MRK/9.json")).status).toBe(404)
  expect((await call(path + "/loads")).status).toBe(404)
  const stats = await (await call(path + "/loads", owner)).json()
  expect(stats).toEqual([
    { book: "MRK", chapter: 1, verses: "[1,2,3]", loads: expect.anything() },
    { book: "MRK", chapter: 1, verses: "[1,3]", loads: expect.anything() },
  ])
  await sql("DELETE FROM cells WHERE file_id = 'gen' OR (cell_id = 'b' AND event_id = 'bt')")
  await sql("DELETE FROM files WHERE id = 'gen'")
})

it("isolates the shared review key and maps only notes on this translation to visible cells", async () => {
  const token = await publishedToken()
  const path = "/" + token
  const key = "vRK2.dGVhbQ==.cmV2aWV3.subjectless"
  const note = (id: string, verseNumber: number, translationId = "aq_" + token.slice(0, 8)) => ({
    address: id, data: { id, verseNumber, translationId, bookId: "MRK", chapterNumber: 1,
      data: { type: "comment", html: "<p>Check wording</p>" } },
  })
  const remote = vi.fn()
    .mockResolvedValueOnce(Response.json({ success: true, items: [
      note("x", 1), note("y", 4), note("z", 3, "other"),
    ] }))
    .mockResolvedValueOnce(Response.json({ success: true, items: [] }))
  vi.stubGlobal("fetch", remote)
  try {
    expect((await call(path + "/review", undefined, { key })).status).toBe(404)
    expect((await call(path + "/review", owner, { key: "session" })).status).toBe(400)
    for (let i = 0; i < 2; i++) {
      expect(await (await call(path + "/review", owner, i ? {} : { key })).json()).toEqual({ key })
    }
    expect(await (await catalog(token)).text()).not.toContain(key)
    const notes = await call(path + "/notes", owner, {})
    expect(await notes.json()).toEqual([{
      id: "x", ref: "MRK 1:1", fileId: "f", cellId: "c", replyTo: null, html: "<p>Check wording</p>",
    }])
    expect(remote).toHaveBeenCalledTimes(2)
    expect(remote.mock.calls[0][1].headers).not.toHaveProperty("Authorization")
  } finally {
    vi.unstubAllGlobals()
  }
})
