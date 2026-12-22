// [Pen test 2026-12-03] A checking link shows what its creator may read.
// A Project Lead (500) may share a link but is below the lane read wall's
// Maintainer floor; without the wall on this route a lead granted one lane
// read the others by joining their own link as a guest.
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest"
import { handleCheckingRequest, type CheckingEnv } from "../checking/route"
import { makeTestDb, type TestDb } from "./helpers/pg-test-db"
import { makeTestToken } from "./helpers/auth"
vi.mock("partyserver", () => ({ getServerByName: vi.fn() }))

const SECRET = "checking-wall-secret"
const SRC = "5c000001"
const LANE_A = "5c00000a" // the default ('') target lane: the text a link shows
const LANE_B = "5c00000b"
let data: TestDb
let env: CheckingEnv
let maintainer: string
let lead: string

async function request(path: string, token?: string, body?: unknown) {
  return (await handleCheckingRequest(new Request(`https://sync.test/checking${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env))!
}
async function create(token: string, title: string) {
  const response = await request("", token, { projectId: "w", title, role: "viewer", units: [{ fileId: "f", cellId: "c1" }] })
  expect(response.status, await response.clone().text()).toBe(201)
  return (await response.json() as { token: string }).token
}
async function read(link: string) {
  const joined = await request(`/${link}/join`, undefined, { name: "Guest" })
  expect(joined.status, await joined.clone().text()).toBe(200)
  const { session } = await joined.json() as { session: string }
  const content = await request(`/${link}/content`, session)
  expect(content.status, await content.clone().text()).toBe(200)
  const body = await content.json() as { rows: Array<{ side: string; text: string }>; audio: Array<{ audioId: string }> }
  return { session, sides: body.rows.map(row => row.side).sort(), text: body.rows.map(row => row.text).sort(),
    audio: body.audio.map(a => a.audioId).sort() }
}
const take = (audio_id: string, role: "dub" | "source", lane_id: string | null) => ({
  project_id: "w", file_id: "f", cell_id: "c1", audio_id, slot: "recording", url: `frontier-audio://${audio_id}.webm`,
  selected: 1, deleted: 0, event_id: `${audio_id}-event`, created_ts: 1, role, lane_id })

beforeAll(async () => {
  data = await makeTestDb({
    users: [{ id: 1, username: "maintainer", email: "m@example.test" }, { id: 2, username: "lead", email: "l@example.test" }],
    projects: [{ id: "w", name: "Walled", created_by: 1 }],
    project_members: [
      { project_id: "w", user_id: 1, role_level: 700, granted_by: 1 },
      { project_id: "w", user_id: 2, role_level: 500, granted_by: 1 },
    ],
    lanes: [
      { id: SRC, project_id: "w", role: "source", name: "Greek", lang_code: "el", legacy_tag: null },
      { id: LANE_A, project_id: "w", role: "target", name: "Swahili", lang_code: "sw", legacy_tag: "" },
      { id: LANE_B, project_id: "w", role: "target", name: "French", lang_code: "fr", legacy_tag: "fr" },
    ],
    project_member_lane_roles: [{ project_id: "w", user_id: 2, lane: LANE_B, role_level: 500 }],
    files: [{ id: "f", project_id: "w", name: "Mark", event_id: "f-event" }],
    cells: [
      { project_id: "w", file_id: "f", cell_id: "c1", side: "source", lane_id: SRC, value: "Source text", event_id: "s-event", last_edit_at: 1 },
      { project_id: "w", file_id: "f", cell_id: "c1", side: "target", lane_id: LANE_A, value: "Lane A text", event_id: "t-event", last_edit_at: 1 },
    ],
    cell_audio: [take("src", "source", SRC), take("dub-a", "dub", LANE_A), take("dub-b", "dub", LANE_B), take("dub-unlaned", "dub", null)],
  })
  env = { AQUILLA_PG: data.db, SYNC_SECRET_KEY: SECRET, SNAPSHOTS: {} as R2Bucket, LANE_READ_WALL: "1" }
  maintainer = await makeTestToken(SECRET, { projectId: "w", userId: 1, username: "maintainer", role: 700 })
  lead = await makeTestToken(SECRET, { projectId: "w", userId: 2, username: "lead", role: 500,
    laneGrants: [{ lane: LANE_B, level: 500 }] })
})
afterAll(async () => { await data.close() })

describe("checking links and the lane read wall", () => {
  it("shows a walled lead's guests only the lanes the lead is granted, and follows the grant", async () => {
    const link = await create(lead, "Lead link")
    const walled = await read(link)
    expect(walled.sides).toEqual(["source"])
    expect(walled.text).toEqual(["Source text"])
    // Source audio and the granted lane's take; an unlaned take is lane A's.
    expect(walled.audio).toEqual(["dub-b", "src"])
    for (const audioId of ["dub-a", "dub-unlaned"]) {
      expect((await request(`/${link}/audio?fileId=f&cellId=c1&audioId=${audioId}`, walled.session)).status).toBe(404)
    }
    await data.db.prepare("INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level) VALUES ('w', 2, ?, 500)")
      .bind(LANE_A).run()
    try {
      const granted = await read(link)
      expect(granted.text).toEqual(["Lane A text", "Source text"])
      expect(granted.audio).toEqual(["dub-a", "dub-b", "dub-unlaned", "src"])
    } finally {
      await data.db.prepare("DELETE FROM project_member_lane_roles WHERE project_id = 'w' AND user_id = 2 AND lane = ?").bind(LANE_A).run()
    }
  })
  it("leaves a Maintainer's link, and every link while the wall is off, unchanged", async () => {
    const all = { sides: ["source", "target"], audio: ["dub-a", "dub-b", "dub-unlaned", "src"] }
    expect(await read(await create(maintainer, "Maintainer link"))).toMatchObject(all)
    const link = await create(lead, "Wall off")
    env.LANE_READ_WALL = undefined
    try { expect(await read(link)).toMatchObject(all) } finally { env.LANE_READ_WALL = "1" }
  })
  it("lists a walled lead only the links they made", async () => {
    const titles = async (token: string) =>
      (await (await request("?projectId=w", token)).json() as { links: Array<{ title: string }> }).links.map(l => l.title).sort()
    expect(await titles(lead)).toEqual(["Lead link", "Wall off"])
    expect(await titles(maintainer)).toEqual(["Lead link", "Maintainer link", "Wall off"])
    env.LANE_READ_WALL = undefined
    try { expect(await titles(lead)).toEqual(["Lead link", "Maintainer link", "Wall off"]) } finally { env.LANE_READ_WALL = "1" }
  })
})
