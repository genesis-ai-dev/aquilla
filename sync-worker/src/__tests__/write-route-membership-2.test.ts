// [Pen test 2026-12-29] The second half of write-route-membership.test.ts.
//
// The 2026-12-14 review put the live membership re-check on bulk import,
// source upload, audio and attachments. These routes were left on the token
// alone, so a member removed from a project (or lowered below the route's
// floor) kept them for the rest of the token's 15 minutes:
//
//   Project Lead floor  file revisions, import reconcile, morph import,
//                       merge-sibling (host side; the fold cannot be undone)
//   Maintainer floor    source word alignment, custom-voice training
//   Contributor floor   diarization start, voice design, voice reference
//                       upload (and voice convert, voice publish and the
//                       ElevenLabs routes, which make the same helper call)
//
// Each test names a route, a removed or demoted caller with a still-valid
// token, and what must not have happened afterwards.

import { describe, it, expect, vi, afterEach } from "vitest"
import { handleRevisionsRequest } from "../events/revisions-route"
import { handleImportReconcileRequest } from "../events/import-reconcile-route"
import { handleBulkMorphImportRequest } from "../events/import-morph-route"
import { handleMergeSiblingRequest } from "../events/merge-sibling-route"
import { handleSourceWordAlignmentRequest } from "../events/source-word-alignment-route"
import { handleDiarizationRequest } from "../diarization"
import { handleCustomVoiceRequest } from "../custom-voice"
import { handleVoiceReferenceRequest } from "../voice-convert"
import { handleTtsRequest } from "../tts"
import { makeTestDb } from "./helpers/pg-test-db"
import { makeTestToken } from "./helpers/auth"

const SECRET = "test-secret"
const PROJECT = "p-removed"
const DONOR = "p-donor"
const FILE = "f-removed"

async function dbWithMember(roleLevel: number | null) {
  const { db } = await makeTestDb({
    projects: [
      { id: PROJECT, name: "Removed", created_by: 99 },
      { id: DONOR, name: "Donor", created_by: 99 },
    ],
    files: [{ id: FILE, project_id: PROJECT, name: "Genesis", event_id: "ev-f" }],
    project_members: [
      // The caller is still a lead of the donor: only the HOST grant is in question.
      { project_id: DONOR, user_id: 1, role_level: 500, granted_by: 99 },
      ...(roleLevel === null
        ? []
        : [{ project_id: PROJECT, user_id: 1, role_level: roleLevel, granted_by: 99 }]),
    ],
  })
  return db
}

function post(path: string, token: string, body: unknown, method = "POST"): Request {
  return new Request(`https://worker${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

const leadToken = (extra: Record<string, unknown> = {}) =>
  makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: 500, ...extra })

type Db = Awaited<ReturnType<typeof dbWithMember>>
type Route = {
  name: string
  floor: number
  call: (db: Db, token: string) => Promise<Response | null>
}

const reconcileBody = {
  projectId: PROJECT,
  fileId: FILE,
  file: { id: "ev-reimport", name: "Genesis" },
  cells: [],
}

const ROUTES: Route[] = [
  {
    name: "POST /files/:id/revisions",
    floor: 500,
    call: (db, token) =>
      handleRevisionsRequest(post(`/api/v1/projects/${PROJECT}/files/${FILE}/revisions`, token, {}), {
        AQUILLA_PG: db,
        SYNC_SECRET_KEY: SECRET,
      } as Parameters<typeof handleRevisionsRequest>[1]),
  },
  {
    name: "POST /import/reconcile",
    floor: 500,
    call: (db, token) =>
      handleImportReconcileRequest(post("/import/reconcile", token, reconcileBody), {
        AQUILLA_PG: db,
        SYNC_SECRET_KEY: SECRET,
      } as Parameters<typeof handleImportReconcileRequest>[1]),
  },
  {
    name: "POST /import-morph",
    floor: 500,
    call: (db, token) =>
      handleBulkMorphImportRequest(
        post("/import-morph", token, {
          projectId: PROJECT,
          fileId: FILE,
          rows: [{ cell_id: "c1", word_seq: 0, surface: "λόγος" }],
        }),
        { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET } as Parameters<typeof handleBulkMorphImportRequest>[1],
      ),
  },
  {
    name: "POST /merge-sibling (host)",
    floor: 500,
    call: (db, token) =>
      handleMergeSiblingRequest(
        post(`/api/v1/projects/${PROJECT}/merge-sibling`, token, { donorProjectId: DONOR, lane: "fr" }),
        { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET } as Parameters<typeof handleMergeSiblingRequest>[1],
      ),
  },
  {
    name: "POST /source-word-alignment",
    floor: 600,
    call: (db, token) =>
      handleSourceWordAlignmentRequest(
        post(`/api/v1/projects/${PROJECT}/files/${FILE}/source-word-alignment`, token, {}),
        { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET } as Parameters<typeof handleSourceWordAlignmentRequest>[1],
      ),
  },
  {
    name: "POST /diarization/start",
    floor: 400,
    call: (db, token) =>
      handleDiarizationRequest(
        post("/api/v1/diarization/start", token, { projectId: PROJECT, fileId: FILE, audioObject: "take-1" }),
        {
          AQUILLA_PG: db,
          SYNC_SECRET_KEY: SECRET,
          DIARIZATION_MODAL_URL: "https://modal.invalid/diarize",
          DIARIZATION_SHARED_SECRET: "s",
          DIARIZATION_PUBLIC_BASE: "https://sync.invalid",
        } as Parameters<typeof handleDiarizationRequest>[1],
      ),
  },
  {
    name: "POST /voice/custom/:project",
    floor: 600,
    call: (db, token) =>
      handleCustomVoiceRequest(post(`/api/v1/voice/custom/${PROJECT}`, token, {}), {
        AQUILLA_PG: db,
        SYNC_SECRET_KEY: SECRET,
        VOICE_FORGE_URL: "https://forge.invalid/convert",
        VOICE_FORGE_TOKEN: "t",
      } as Parameters<typeof handleCustomVoiceRequest>[1]),
  },
  {
    name: "POST /voice/tts/design",
    floor: 400,
    call: (db, token) =>
      handleTtsRequest(
        post("/api/v1/voice/tts/design", token, {
          projectId: PROJECT,
          designPrompt: "A warm, unhurried narrator with a low and steady voice.",
        }),
        { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET, INWORLD_API_KEY: "k" } as Parameters<typeof handleTtsRequest>[1],
      ),
  },
  {
    name: "PUT /voice/reference/:project/:clip",
    floor: 400,
    call: (db, token) =>
      handleVoiceReferenceRequest(
        post(`/api/v1/voice/reference/${PROJECT}/clip-1`, token, "RIFF", "PUT"),
        {
          AQUILLA_PG: db,
          SYNC_SECRET_KEY: SECRET,
          SNAPSHOTS: { put: async () => undefined },
        } as unknown as Parameters<typeof handleVoiceReferenceRequest>[1],
      ),
  },
]

afterEach(() => vi.unstubAllGlobals())

describe("[Pen test 2026-12-29] the remaining write routes re-check membership live", () => {
  for (const route of ROUTES) {
    it(`${route.name} refuses a removed member whose token is still valid`, async () => {
      // No paid upstream may be reached on the strength of a dead grant.
      const upstream = vi.fn(async () => new Response("{}", { status: 200 }))
      vi.stubGlobal("fetch", upstream)
      const db = await dbWithMember(null)
      const res = await route.call(db, await leadToken({ role: 600 }))
      expect(res?.status).toBe(403)
      expect(await res?.text()).toBe("membership revoked")
      expect(upstream).not.toHaveBeenCalled()
      const events = await db.prepare(`SELECT id FROM events WHERE project_id = ?`).bind(PROJECT).all()
      expect(events.results).toHaveLength(0)
    })

    it(`${route.name} refuses a member lowered below its floor`, async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })))
      const db = await dbWithMember(route.floor - 100)
      const res = await route.call(db, await leadToken({ role: 600 }))
      expect(res?.status).toBe(403)
      expect(await res?.text()).toBe("role downgraded since token was issued")
    })

    it(`${route.name} does not turn away a member still at its floor`, async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })))
      // Lowered from Maintainer (the token's claim) to exactly the floor.
      const db = await dbWithMember(route.floor)
      const res = await route.call(db, await leadToken({ role: 600 }))
      expect(res).not.toBeNull()
      const text = (await res?.text()) ?? ""
      expect(text).not.toBe("membership revoked")
      expect(text).not.toBe("role downgraded since token was issued")
    })

    it(`${route.name} exempts a platform token, which has no membership row`, async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })))
      const db = await dbWithMember(null)
      const res = await route.call(db, await leadToken({ role: 700, src: "platform" }))
      expect(res).not.toBeNull()
      const text = (await res?.text()) ?? ""
      expect(text).not.toBe("membership revoked")
    })
  }

  it("a removed lead's merge-sibling folds nothing into the host", async () => {
    const db = await dbWithMember(null)
    const before = await db.prepare(`SELECT COUNT(*) AS n FROM cells WHERE project_id = ?`).bind(PROJECT).first<{ n: number }>()
    const res = await ROUTES[3].call(db, await leadToken())
    expect(res?.status).toBe(403)
    const after = await db.prepare(`SELECT COUNT(*) AS n FROM cells WHERE project_id = ?`).bind(PROJECT).first<{ n: number }>()
    expect(Number(after?.n)).toBe(Number(before?.n))
  })
})
