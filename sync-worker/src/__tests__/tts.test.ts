// Tests for POST /api/v1/voice/tts — Inworld TTS 2 Flash (AQU-1189).
//
// WHY these tests matter:
//   - The route holds the Inworld API key; a bad token must never reach Inworld.
//   - WAV duration is the metering unit — misreading it means the budget
//     counter is wrong (either too lenient or too strict).
//   - The WAV must land in R2 under the file's audio path so the returned
//     audioId is a valid R2 key the client can attach or pass to /voice/convert.
//   - An Inworld failure must NOT record any seconds; recording on failure
//     would wrongly drain the user's budget for audio they never received.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest"
import { sign } from "hono/jwt"
import { audioObjectKey } from "../audio"
import { handleTtsRequest } from "../tts"
import { __setInworldBackoffSleepForTests, bytesToBase64, INWORLD_DESIGN_DEFAULT_PREVIEW_TEXT } from "../inworld-tts"
import type { SyncTokenClaims } from "../auth"
import { __resetAiSpendCeilingStateForTests } from "../../../db/shared/ai-spend-ceiling"
import { inworldTtsRawCents } from "../../../db/shared/audio-price-card"

const SECRET = "tts-tests-secret"
const INWORLD_API_KEY = "dGVzdDprZXk=" // base64("test:key")
const INWORLD_API_BASE = "https://api.inworld.ai"

function makeWav(durationSeconds: number, sampleRate = 24000): Uint8Array {
  const samples = Math.max(1, Math.round(durationSeconds * sampleRate))
  const dataSize = samples * 2
  const buf = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buf)
  const write = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }
  write(0, "RIFF")
  view.setUint32(4, 36 + dataSize, true)
  write(8, "WAVE")
  write(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  write(36, "data")
  view.setUint32(40, dataSize, true)
  return new Uint8Array(buf)
}

/**
 * A WAV whose duration cannot be read: a bare RIFF/WAVE header with no `fmt `
 * and no `data` chunk, so wavDurationSeconds() returns 0. Stands in for a
 * provider response that carries neither word timestamps nor a parseable
 * container (AQU-1872).
 */
function makeUnparseableWav(): Uint8Array {
  const buf = new ArrayBuffer(12)
  const view = new DataView(buf)
  const write = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
  }
  write(0, "RIFF")
  view.setUint32(4, 4, true)
  write(8, "WAVE")
  return new Uint8Array(buf)
}

// ── Stub R2 bucket (mirrors voice-convert.test.ts) ───────────────────────────

interface StoredObject {
  key: string
  body: ArrayBuffer
  httpMetadata?: { contentType?: string }
}

function makeStubBucket() {
  const store = new Map<string, StoredObject>()
  return {
    async get(key: string) {
      const obj = store.get(key)
      if (!obj) return null
      return {
        arrayBuffer: async () => obj.body,
        text: async () => new TextDecoder().decode(obj.body),
        httpMetadata: obj.httpMetadata,
      }
    },
    async put(
      key: string,
      value: ArrayBuffer | Uint8Array | string,
      opts?: { httpMetadata?: { contentType?: string } },
    ) {
      const body =
        typeof value === "string"
          ? new TextEncoder().encode(value).buffer
          : value instanceof Uint8Array
            ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
            : value
      store.set(key, { key, body: body as ArrayBuffer, httpMetadata: opts?.httpMetadata })
    },
    _seed(key: string, bytes: Uint8Array, contentType?: string) {
      store.set(key, {
        key,
        body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        httpMetadata: contentType ? { contentType } : undefined,
      })
    },
    _allKeys() {
      return Array.from(store.keys())
    },
    async _bytes(key: string) {
      const obj = store.get(key)
      return obj ? new Uint8Array(obj.body) : null
    },
  }
}

// ── Minimal AquillaDb stub ───────────────────────────────────────────────────

interface UsageRow {
  user_id: number
  org_id: number
  date_utc: string
  request_count: number
  audio_seconds: number
}

interface CreditRow {
  org_id: number
  user_id: number
  date_utc: string
  rail: string
  raw_cost_cents: number
  units: number
}

function makeStubDb(
  projectOrgId: number | null = 5,
  opts: {
    creditRows?: CreditRow[]
    orgSettings?: string | null
    /** AQU-1869: today's platform-wide raw spend the ceiling reads. */
    platformSpendCents?: number
  } = {},
) {
  const usageRows: UsageRow[] = []
  // AQU-1872: backs the org credit pre-check in tts.ts — resolveCreditConfig
  // reads org_settings, readOrgSpend sums org_credit_usage_daily.
  const creditRows: CreditRow[] = [...(opts.creditRows ?? [])]
  // [Pen test] API security & data exposure (2026-09-03): backs the per-user
  // throttle in tts.ts. AQU-1843: that throttle is now one atomic
  // `enforceRateLimit` upsert into rate_limit_counters (db/shared/rate-limit.ts)
  // rather than a COUNT over auth_rate_limit_events plus an INSERT, so the stub
  // keeps a counter per (kind, identifier) and returns the post-increment value
  // the way `RETURNING hits` does.
  const rateLimitHits = new Map<string, number>()

  return {
    db: {
      prepare(sql: string) {
        let boundArgs: unknown[] = []
        const stmt = {
          bind(...args: unknown[]) {
            boundArgs = args
            return stmt
          },
          async first<T = unknown>(): Promise<T | null> {
            // AQU-2065: the entitlement check resolves the org's plan. A bare
            // org row is a Free org; with the meter off nothing is reserved.
            if (sql.includes("FROM organizations o")) {
              return FREE_ORG_PLAN_ROW as unknown as T
            }
            // [Pen test 2026-12-29] Voice design/publish re-check membership
            // live. This stub models no membership tables, so it answers the
            // existence probe the way a fixture without a project row does and
            // the check falls back to the token (events/membership.ts). The
            // refusal itself is pinned on a real schema in
            // write-route-membership-2.test.ts.
            if (sql.includes("SELECT 1 AS present FROM projects")) return null
            if (sql.includes("FROM projects")) {
              return (projectOrgId != null ? { org_id: projectOrgId } : null) as unknown as T
            }
            // AQU-1869: the platform spend ceiling's single combined read.
            if (sql.includes("org_credit_usage_daily")) {
              return { credit_cents: opts.platformSpendCents ?? 0, platform_settings: null } as unknown as T
            }
            if (sql.includes("SUM(audio_seconds)")) {
              const [userId, dateUtc] = boundArgs as [number, string]
              const total = usageRows
                .filter((r) => r.user_id === userId && r.date_utc === dateUtc)
                .reduce((s, r) => s + r.audio_seconds, 0)
              return { total_seconds: total } as unknown as T
            }
            if (sql.includes("FROM org_settings")) {
              return (opts.orgSettings ? { settings: opts.orgSettings } : null) as unknown as T
            }
            if (sql.includes("INTO rate_limit_counters")) {
              const [kind, identifier] = boundArgs as [string, string]
              const cost = Number(boundArgs[4] ?? 1)
              const key = `${kind}\u0000${identifier}`
              const hits = (rateLimitHits.get(key) ?? 0) + cost
              rateLimitHits.set(key, hits)
              return { hits } as unknown as T
            }
            return null
          },
          async run() {
            if (sql.includes("INTO rate_limit_counters")) {
              const [kind, identifier] = boundArgs as [string, string]
              const cost = Number(boundArgs[4] ?? 1)
              const key = `${kind}\u0000${identifier}`
              rateLimitHits.set(key, (rateLimitHits.get(key) ?? 0) + cost)
            }
            if (sql.includes("INSERT INTO org_credit_usage_daily")) {
              const [orgId, userId, dateUtc, rail, rawCostCents, units] = boundArgs as [
                number,
                number,
                string,
                string,
                number,
                number,
              ]
              const existing = creditRows.find(
                (r) =>
                  r.org_id === orgId &&
                  r.user_id === userId &&
                  r.date_utc === dateUtc &&
                  r.rail === rail,
              )
              if (existing) {
                existing.raw_cost_cents += rawCostCents
                existing.units += units
              } else {
                creditRows.push({
                  org_id: orgId,
                  user_id: userId,
                  date_utc: dateUtc,
                  rail,
                  raw_cost_cents: rawCostCents,
                  units,
                })
              }
            }
            if (sql.includes("INSERT INTO tts_usage_daily")) {
              const [userId, orgId, dateUtc, audioSeconds] = boundArgs as [
                number,
                number,
                string,
                number,
              ]
              const existing = usageRows.find(
                (r) => r.user_id === userId && r.org_id === orgId && r.date_utc === dateUtc,
              )
              if (existing) {
                existing.request_count += 1
                existing.audio_seconds += audioSeconds
              } else {
                usageRows.push({
                  user_id: userId,
                  org_id: orgId,
                  date_utc: dateUtc,
                  request_count: 1,
                  audio_seconds: audioSeconds,
                })
              }
            }
            return { results: [], success: true as const, meta: {} as never }
          },
          async all() {
            if (sql.includes("FROM org_credit_usage_daily")) {
              const [orgId, since] = boundArgs as [number, string]
              const grouped = new Map<string, { date_utc: string; rail: string; raw_cost_cents: number }>()
              for (const row of creditRows) {
                if (row.org_id !== orgId || row.date_utc < since) continue
                const key = `${row.date_utc}|${row.rail}`
                const acc = grouped.get(key)
                if (acc) acc.raw_cost_cents += row.raw_cost_cents
                else grouped.set(key, { date_utc: row.date_utc, rail: row.rail, raw_cost_cents: row.raw_cost_cents })
              }
              return { results: [...grouped.values()], success: true as const, meta: {} as never }
            }
            return { results: [], success: true as const, meta: {} as never }
          },
          async raw() {
            return []
          },
        }
        return stmt
      },
      async batch() {
        return []
      },
      async exec() {
        return { count: 0, duration: 0 }
      },
      async close() {},
    } as unknown as AquillaDb,
    usageRows,
    /** Pre-spend a (kind, identifier) bucket, the way a flooding caller would. */
    spendRateLimit(kind: string, identifier: string, hits: number) {
      rateLimitHits.set(`${kind}\u0000${identifier}`, hits)
    },
    creditRows,
  }
}

/** The row resolveOrgPlan reads for an org with no billing state: Free. */
const FREE_ORG_PLAN_ROW = {
  created_at: "2026-01-01T00:00:00Z", tier: null, plan: null, contract_ends_at: null, weekly_allowance: null,
  offer: null, usage_anchor: null, payment_failed: null, paid_through: null, cancel_at_period_end: null,
}

// ── Env builder ──────────────────────────────────────────────────────────────

type StubEnv = {
  SNAPSHOTS: ReturnType<typeof makeStubBucket>
  SYNC_SECRET_KEY?: string
  R2_KEY_PREFIX?: string
  INWORLD_API_KEY?: string
  INWORLD_API_BASE?: string
  INWORLD_TTS_MODEL?: string
  INWORLD_DEFAULT_VOICE?: string
  TTS_USER_DAILY_SECONDS_LIMIT?: string
  TTS_BUDGET_ENFORCE?: string
  AQUILLA_PG?: AquillaDb
  AI_DAILY_SPEND_CEILING_USD?: string
  ENVIRONMENT?: string
  CREDIT_DAILY_CAP?: string
  CREDIT_WEEKLY_CAP?: string
  CREDIT_ENFORCE?: string
}

function makeEnv(
  dbStub: AquillaDb,
  overrides: Partial<StubEnv> = {},
): StubEnv {
  return {
    SNAPSHOTS: makeStubBucket(),
    SYNC_SECRET_KEY: SECRET,
    INWORLD_API_KEY,
    INWORLD_API_BASE,
    AQUILLA_PG: dbStub,
    // The spend ceiling caches its read for 15 s in-isolate; "test" bypasses
    // that so one test's verdict cannot decide the next one's.
    ENVIRONMENT: "test",
    ...overrides,
  }
}

async function makeToken(
  partial: Partial<SyncTokenClaims> = {},
  secret = SECRET,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims: SyncTokenClaims = {
    userId: 1,
    projectId: "p1",
    fileId: "f1",
    role: 400,
    aud: "sync",
    iat: now,
    exp: now + 900,
    ...partial,
  }
  return sign(claims as unknown as Record<string, unknown>, secret, "HS256")
}

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

beforeEach(() => {
  __resetAiSpendCeilingStateForTests()
})

interface InworldCallRecord {
  url: string
  headers: Record<string, string>
  body: unknown
}

function stubInworld(opts: {
  wav: Uint8Array
  status?: number
  cloneVoiceId?: string
  cloneStatus?: number
  designPreviews?: Array<{ voiceId: string; previewText?: string; previewAudio?: string }>
  designStatus?: number
  publishVoiceId?: string
  publishStatus?: number
}): InworldCallRecord[] {
  const calls: InworldCallRecord[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const bodyText = typeof init.body === "string" ? init.body : ""
    calls.push({
      url: url as string,
      headers: (init.headers ?? {}) as Record<string, string>,
      body: bodyText ? JSON.parse(bodyText) : init.body,
    })
    const path = String(url)
    if (path.includes("voices:clone")) {
      if (opts.cloneStatus && opts.cloneStatus !== 200) {
        return new Response("clone error", { status: opts.cloneStatus })
      }
      return Response.json({ voice: { voiceId: opts.cloneVoiceId ?? "cloned-1" } })
    }
    if (path.includes("voices:design")) {
      if (opts.designStatus && opts.designStatus !== 200) {
        return new Response("design error", { status: opts.designStatus })
      }
      return Response.json({
        previewVoices: opts.designPreviews ?? [
          { voiceId: "ws__design-voice-1", previewText: "Hello", previewAudio: "UklGRQ==" },
        ],
      })
    }
    if (path.includes(":publish")) {
      if (opts.publishStatus && opts.publishStatus !== 200) {
        return new Response("publish error", { status: opts.publishStatus })
      }
      return Response.json({ voice: { voiceId: opts.publishVoiceId ?? "ws__design-voice-1" } })
    }
    if (opts.status && opts.status !== 200) {
      return new Response("inworld error", { status: opts.status })
    }
    return Response.json({ audioContent: bytesToBase64(opts.wav.buffer as ArrayBuffer) })
  }) as unknown as typeof fetch
  return calls
}

function ttsReq(
  body: Record<string, unknown>,
  token?: string,
): Request {
  return new Request("https://w/api/v1/voice/tts", {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
}

function call(env: StubEnv, req: Request) {
  return handleTtsRequest(req, env as unknown as Parameters<typeof handleTtsRequest>[1])
}

// AQU-1869. TTS is the sync-worker side of the platform spend ceiling, and the
// one whose own budget guard (seconds, log-only) can never stop a first-time
// caller — so without this gate a fresh account could narrate all day on the
// shared Inworld key after the platform had already blown its dollar floor.
describe("POST /api/v1/voice/tts — platform spend ceiling", () => {
  it("503s and never calls Inworld once the platform ceiling is reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { db } = makeStubDb(5, { platformSpendCents: 1500 }) // $15 spent today
    const env = makeEnv(db, { AI_DAILY_SPEND_CEILING_USD: "10" })
    const calls = stubInworld({ wav: makeWav(1) })
    const res = (await call(env, ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, await makeToken())))!
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: "ai_spend_ceiling_reached" })
    expect(calls).toHaveLength(0)
    vi.restoreAllMocks()
  })

  it("synthesizes as usual while platform spend is below the ceiling", async () => {
    const { db } = makeStubDb(5, { platformSpendCents: 200 }) // $2 spent today
    const env = makeEnv(db, { AI_DAILY_SPEND_CEILING_USD: "10" })
    const calls = stubInworld({ wav: makeWav(1) })
    const res = (await call(env, ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, await makeToken())))!
    expect(res.status).toBe(200)
    expect(calls).toHaveLength(1)
  })
})

describe("POST /api/v1/voice/tts", () => {
  it("returns null for unrelated paths", async () => {
    const { db } = makeStubDb()
    const res = await call(makeEnv(db), new Request("https://w/audio/p1/f1/x.wav"))
    expect(res).toBeNull()
  })

  it("503 when Inworld API key is not configured", async () => {
    const { db } = makeStubDb()
    const env = makeEnv(db, { INWORLD_API_KEY: undefined })
    const res = (await call(env, ttsReq({ projectId: "p1", fileId: "f1", text: "hello" }, await makeToken())))!
    expect(res.status).toBe(503)
  })

  it("401 without a valid sync-token", async () => {
    const { db } = makeStubDb()
    const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "hello" })))!
    expect(res.status).toBe(401)
  })

  it("403 when the token fileId doesn't match the request", async () => {
    const { db } = makeStubDb()
    const token = await makeToken({ fileId: "other-file" })
    const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token)))!
    expect(res.status).toBe(403)
  })

  it("403 when the token projectId doesn't match the request", async () => {
    const { db } = makeStubDb()
    const token = await makeToken({ projectId: "other-project" })
    const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token)))!
    expect(res.status).toBe(403)
  })

  it("400 when required fields are missing", async () => {
    const { db } = makeStubDb()
    const token = await makeToken()
    const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1" }, token)))!
    expect(res.status).toBe(400)
  })

  it("400 when fileId contains a path separator", async () => {
    const { db } = makeStubDb()
    const fileId = "../other-file"
    const token = await makeToken({ fileId })
    const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId, text: "hi" }, token)))!
    expect(res.status).toBe(400)
  })

  it("400 when projectId contains a path separator", async () => {
    const { db } = makeStubDb()
    const projectId = "p1/../p2"
    const token = await makeToken({ projectId })
    const res = (await call(makeEnv(db), ttsReq({ projectId, fileId: "f1", text: "hi" }, token)))!
    expect(res.status).toBe(400)
  })

  it("calls Inworld with Basic auth and model inworld-tts-2; writes WAV to R2", async () => {
    const { db } = makeStubDb()
    const env = makeEnv(db)
    const wav = makeWav(1)
    const calls = stubInworld({ wav })
    const token = await makeToken()

    const res = (await call(env, ttsReq({ projectId: "p1", fileId: "f1", text: "Hello world", voiceId: "Sarah" }, token)))!
    expect(res.status).toBe(200)

    const body = (await res.json()) as {
      audioId: string
      durationSeconds: number
      objectName: string
      url: string
    }
    expect(body.audioId).toMatch(/^audio-tts-/)
    expect(body.durationSeconds).toBeCloseTo(1, 5)
    expect(body.url).toBe(`frontier-audio://${body.objectName}`)

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(`${INWORLD_API_BASE}/tts/v1/voice`)
    expect(calls[0].headers.Authorization).toBe(`Basic ${INWORLD_API_KEY}`)
    expect(calls[0].body).toEqual(expect.objectContaining({
      text: "Hello world",
      voiceId: "Sarah",
      modelId: "inworld-tts-2",
      deliveryMode: "STABLE",
    }))
    expect((calls[0].body as { audioConfig: { speakingRate?: number } }).audioConfig.speakingRate).toBeUndefined()

    const stored = await env.SNAPSHOTS._bytes(audioObjectKey(env, "p1", "f1", body.objectName))
    expect(stored && stored.byteLength).toBe(wav.byteLength)
  })

  it("sends Highest quality as inworld-tts-2 with deliveryMode and speakingRate", async () => {
    const { db } = makeStubDb()
    const env = makeEnv(db)
    const wav = makeWav(1)
    const calls = stubInworld({ wav })
    const token = await makeToken()

    const res = (await call(env, ttsReq({
      projectId: "p1",
      fileId: "f1",
      text: "Hello world",
      voiceId: "Sarah",
      audioQuality: "highest",
      deliveryMode: "CREATIVE",
      speakingRate: 0.95,
    }, token)))!
    expect(res.status).toBe(200)
    expect(calls[0].body).toEqual(expect.objectContaining({
      modelId: "inworld-tts-2",
      deliveryMode: "CREATIVE",
      audioConfig: expect.objectContaining({
        audioEncoding: "LINEAR16",
        speakingRate: 0.95,
      }),
    }))
  })

  it("does not send deliveryMode on Flash even if the client includes it", async () => {
    const { db } = makeStubDb()
    const calls = stubInworld({ wav: makeWav(1) })
    const token = await makeToken()
    const res = (await call(makeEnv(db), ttsReq({
      projectId: "p1",
      fileId: "f1",
      text: "hi",
      audioQuality: "standard",
      deliveryMode: "CREATIVE",
    }, token)))!
    expect(res.status).toBe(200)
    expect((calls[0].body as { modelId: string }).modelId).toBe("inworld-tts-2-flash")
    expect((calls[0].body as { deliveryMode?: string }).deliveryMode).toBeUndefined()
  })

  // [Pen test] API security & data exposure (2026-09-03): runTtsGuard's daily
  // seconds cap is log-only unless TTS_BUDGET_ENFORCE is set (never true in any
  // deployed environment), so this per-user sliding-window throttle is the
  // only thing actually blocking a flood against the hosted Inworld endpoint.
  describe("rate limiting", () => {
    it("429s a user that has flooded the window, without calling Inworld", async () => {
      const { db, spendRateLimit } = makeStubDb()
      spendRateLimit("tts_synthesize", "user:1", 200)
      const calls = stubInworld({ wav: makeWav(1) })
      const token = await makeToken({ userId: 1 })

      const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token)))!

      expect(res.status).toBe(429)
      const body = (await res.json()) as { error: string }
      expect(body.error).toBe("rate_limited")
      expect(calls).toHaveLength(0)
    })

    it("does not throttle a fresh user, even when another user has flooded the window", async () => {
      const { db, spendRateLimit } = makeStubDb()
      spendRateLimit("tts_synthesize", "user:999", 200)
      stubInworld({ wav: makeWav(1) })
      const token = await makeToken({ userId: 1 })

      const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token)))!

      expect(res.status).toBe(200)
    })
  })

  it("records durationSeconds to the budget counter after success", async () => {
    const { db, usageRows } = makeStubDb()
    stubInworld({ wav: makeWav(2) })
    const token = await makeToken()
    const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "go" }, token)))!
    expect(res.status).toBe(200)
    const userRow = usageRows.find((r) => r.user_id === 1 && r.org_id !== 0)
    expect(userRow?.audio_seconds).toBeCloseTo(2)
  })

  it("records seconds to the global sentinel row (user_id=0, org_id=0)", async () => {
    const { db, usageRows } = makeStubDb()
    stubInworld({ wav: makeWav(1) })
    const token = await makeToken()
    await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token))
    const sentinel = usageRows.find((r) => r.user_id === 0 && r.org_id === 0)
    expect(sentinel?.audio_seconds).toBeCloseTo(1)
  })

  it("does NOT record any seconds on an Inworld failure (502)", async () => {
    const { db, usageRows } = makeStubDb()
    const calls = stubInworld({ wav: makeWav(1), status: 500 })
    __setInworldBackoffSleepForTests(async () => {})
    try {
      const token = await makeToken()
      const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "fail" }, token)))!
      expect(res.status).toBe(502)
      expect(usageRows).toHaveLength(0)
      expect(calls).toHaveLength(4)
    } finally {
      __setInworldBackoffSleepForTests(null)
    }
  })

  it("attributes recorded seconds to the project's org_id", async () => {
    const { db, usageRows } = makeStubDb(42)
    stubInworld({ wav: makeWav(1) })
    const token = await makeToken()
    await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "org test" }, token))
    const userRow = usageRows.find((r) => r.user_id === 1 && r.org_id !== 0)
    expect(userRow?.org_id).toBe(42)
  })

  // AQU-1872: a clip whose duration we cannot read used to be recorded as 0s —
  // it counted toward no daily budget and no credit ledger, so a provider that
  // stops sending timestamps made the whole hosted TTS path silently free.
  describe("unknown clip duration (AQU-1872)", () => {
    it("charges a text-length estimate instead of 0 seconds", async () => {
      const { db, usageRows } = makeStubDb()
      stubInworld({ wav: makeUnparseableWav() })
      const token = await makeToken()
      // 30 chars / 15 chars-per-second = 2s.
      const text = "a".repeat(30)

      const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text }, token)))!

      expect(res.status).toBe(200)
      const body = (await res.json()) as { durationSeconds: number }
      expect(body.durationSeconds).toBeCloseTo(2)
      const userRow = usageRows.find((r) => r.user_id === 1 && r.org_id !== 0)
      expect(userRow?.audio_seconds).toBeCloseTo(2)
    })

    it("never charges less than the one-second floor", async () => {
      const { db, usageRows } = makeStubDb()
      stubInworld({ wav: makeUnparseableWav() })
      const token = await makeToken()

      const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token)))!

      expect(res.status).toBe(200)
      const userRow = usageRows.find((r) => r.user_id === 1 && r.org_id !== 0)
      expect(userRow?.audio_seconds).toBeCloseTo(1)
    })

    it("charges the credit ledger by characters sent, with the estimated seconds as units", async () => {
      const { db, creditRows } = makeStubDb(7)
      stubInworld({ wav: makeUnparseableWav() })
      const token = await makeToken()
      const text = "b".repeat(30) // → 2s estimate

      const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text }, token)))!

      expect(res.status).toBe(200)
      const row = creditRows.find((r) => r.org_id === 7 && r.rail === "tts")
      // AQU-2065: Inworld bills characters, not calls. 30 chars on the default
      // model (inworld-tts-2) at the card's rate, not the old flat 2¢.
      expect(row?.raw_cost_cents).toBeCloseTo(inworldTtsRawCents(30, "inworld-tts-2"))
      expect(row?.units).toBe(2)
    })

    it("still measures a readable clip rather than estimating", async () => {
      const { db, usageRows } = makeStubDb()
      stubInworld({ wav: makeWav(3) })
      const token = await makeToken()
      // 150 chars would estimate 10s; the real 3s clip must win.
      const text = "c".repeat(150)

      const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text }, token)))!

      expect(res.status).toBe(200)
      const userRow = usageRows.find((r) => r.user_id === 1 && r.org_id !== 0)
      expect(userRow?.audio_seconds).toBeCloseTo(3)
    })
  })

  // AQU-1872: the per-user window above is volumetric, not monetary — several
  // users batch-narrating in one org each stay under it while the org's spend
  // runs away. The pre-check must refuse BEFORE any paid Inworld call.
  describe("org credit pre-check (AQU-1872)", () => {
    const today = new Date().toISOString().slice(0, 10)
    /** 300¢ raw × 4× markup = 1200 credits — past the 1000/day default cap. */
    const exhausted = [
      { org_id: 5, user_id: 1, date_utc: today, rail: "tts", raw_cost_cents: 300, units: 10 },
    ]

    it("429s an exhausted org without calling Inworld, when enforcing", async () => {
      const { db, usageRows } = makeStubDb(5, { creditRows: exhausted })
      const calls = stubInworld({ wav: makeWav(1) })
      const token = await makeToken()

      const res = (await call(
        makeEnv(db, { CREDIT_ENFORCE: "true" }),
        ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token),
      ))!

      expect(res.status).toBe(429)
      const body = (await res.json()) as { error: string; message: string; reason: string }
      expect(body.error).toBe("credit_cap_exceeded")
      expect(body.reason).toBe("daily")
      expect(body.message).toMatch(/credit allowance/i)
      // Nothing paid for, nothing metered.
      expect(calls).toHaveLength(0)
      expect(usageRows).toHaveLength(0)
    })

    it("refuses before cloning a reference voice too", async () => {
      const { db } = makeStubDb(5, { creditRows: exhausted })
      const env = makeEnv(db, { CREDIT_ENFORCE: "true", SNAPSHOTS: makeStubBucket() })
      env.SNAPSHOTS._seed("projects/p1/voices/ref.wav", makeWav(1), "audio/wav")
      const calls = stubInworld({ wav: makeWav(1) })
      const token = await makeToken()

      const res = (await call(
        env,
        ttsReq({ projectId: "p1", fileId: "f1", text: "hi", referenceAudioId: "ref.wav" }, token),
      ))!

      expect(res.status).toBe(429)
      expect(calls).toHaveLength(0)
    })

    it("lets an exhausted org through in log-only mode (enforcement off)", async () => {
      const { db } = makeStubDb(5, { creditRows: exhausted })
      stubInworld({ wav: makeWav(1) })
      const token = await makeToken()

      const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token)))!

      expect(res.status).toBe(200)
    })

    it("does not block an org with credit left, even when enforcing", async () => {
      const { db } = makeStubDb(5, {
        creditRows: [
          { org_id: 5, user_id: 1, date_utc: today, rail: "tts", raw_cost_cents: 10, units: 1 },
        ],
      })
      stubInworld({ wav: makeWav(1) })
      const token = await makeToken()

      const res = (await call(
        makeEnv(db, { CREDIT_ENFORCE: "true" }),
        ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token),
      ))!

      expect(res.status).toBe(200)
    })

    it("counts another org's spend separately", async () => {
      const { db } = makeStubDb(5, {
        creditRows: [
          { org_id: 99, user_id: 1, date_utc: today, rail: "tts", raw_cost_cents: 9000, units: 10 },
        ],
      })
      stubInworld({ wav: makeWav(1) })
      const token = await makeToken()

      const res = (await call(
        makeEnv(db, { CREDIT_ENFORCE: "true" }),
        ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token),
      ))!

      expect(res.status).toBe(200)
    })

    it("honors a per-org cap from org_settings.credits", async () => {
      const { db } = makeStubDb(5, {
        creditRows: [
          { org_id: 5, user_id: 1, date_utc: today, rail: "tts", raw_cost_cents: 10, units: 1 },
        ],
        orgSettings: JSON.stringify({ credits: { dailyCap: 20, enforce: true } }),
      })
      const calls = stubInworld({ wav: makeWav(1) })
      const token = await makeToken()

      // 10¢ × 4 = 40 credits ≥ the org's own 20-credit cap, and the org turned
      // enforcement on itself even though the platform env has not.
      const res = (await call(makeEnv(db), ttsReq({ projectId: "p1", fileId: "f1", text: "hi" }, token)))!

      expect(res.status).toBe(429)
      expect(calls).toHaveLength(0)
    })
  })

  it("honors R2_KEY_PREFIX for the output audio write", async () => {
    const { db } = makeStubDb()
    const env = makeEnv(db, { SNAPSHOTS: makeStubBucket(), R2_KEY_PREFIX: "pr-99" })
    stubInworld({ wav: makeWav(1) })
    const token = await makeToken()
    const res = (await call(env, ttsReq({ projectId: "p1", fileId: "f1", text: "prefix" }, token)))!
    expect(res.status).toBe(200)
    const body = (await res.json()) as { objectName: string }
    expect(env.SNAPSHOTS._allKeys()).toContain(`pr-99/projects/p1/files/f1/audio/${body.objectName}`)
  })

  it("clones from referenceAudioId then synthesizes with the cloned voiceId", async () => {
    const { db } = makeStubDb()
    const env = makeEnv(db)
    const refBytes = new Uint8Array([9, 9, 9])
    env.SNAPSHOTS._seed("projects/p1/voices/ref1.wav", refBytes, "audio/wav")
    const calls = stubInworld({ wav: makeWav(1), cloneVoiceId: "ws__ref_clone" })
    const token = await makeToken()

    const res = (await call(
      env,
      ttsReq({ projectId: "p1", fileId: "f1", text: "cloned", referenceAudioId: "ref1.wav" }, token),
    ))!
    expect(res.status).toBe(200)
    expect(calls.map((c) => c.url)).toEqual([
      `${INWORLD_API_BASE}/voices/v1/voices:clone`,
      `${INWORLD_API_BASE}/tts/v1/voice`,
    ])
    expect((calls[1].body as { voiceId: string }).voiceId).toBe("ws__ref_clone")
    expect(env.SNAPSHOTS._allKeys()).toContain("projects/p1/voices/ref1.wav.inworld.json")
  })

  it("reuses a cached Inworld clone id and does not clone again", async () => {
    const { db } = makeStubDb()
    const env = makeEnv(db)
    env.SNAPSHOTS._seed(
      "projects/p1/voices/ref1.wav.inworld.json",
      new TextEncoder().encode(JSON.stringify({ voiceId: "cached-voice" })),
      "application/json",
    )
    const calls = stubInworld({ wav: makeWav(1) })
    const token = await makeToken()
    const res = (await call(
      env,
      ttsReq({ projectId: "p1", fileId: "f1", text: "cached", referenceAudioId: "ref1.wav" }, token),
    ))!
    expect(res.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(`${INWORLD_API_BASE}/tts/v1/voice`)
    expect((calls[0].body as { voiceId: string }).voiceId).toBe("cached-voice")
  })

  it("404 when referenceAudioId is given but the clip is absent from R2", async () => {
    const { db } = makeStubDb()
    stubInworld({ wav: makeWav(1) })
    const token = await makeToken()
    const res = (await call(
      makeEnv(db),
      ttsReq({ projectId: "p1", fileId: "f1", text: "missing ref", referenceAudioId: "gone.wav" }, token),
    ))!
    expect(res.status).toBe(404)
  })
})

describe("GET /api/v1/voice/tts/voices", () => {
  it("503 when Inworld API key is not configured", async () => {
    const { db } = makeStubDb()
    const env = makeEnv(db, { INWORLD_API_KEY: undefined })
    const token = await makeToken()
    const res = (await call(
      env,
      new Request("https://w/api/v1/voice/tts/voices?projectId=p1&language=en", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    ))!
    expect(res.status).toBe(503)
  })

  it("401 without a valid sync-token", async () => {
    const { db } = makeStubDb()
    const res = (await call(
      makeEnv(db),
      new Request("https://w/api/v1/voice/tts/voices?projectId=p1&language=en"),
    ))!
    expect(res.status).toBe(401)
  })

  it("lists SYSTEM voices for each requested language", async () => {
    const { db } = makeStubDb()
    const calls: string[] = []
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url))
      return Response.json({
        voices: [
          { voiceId: "Dennis", displayName: "Dennis", langCode: "EN_US" },
          { voiceId: "Diego", displayName: "Diego", langCode: "ES_ES" },
        ],
      })
    }) as unknown as typeof fetch

    const token = await makeToken()
    const res = (await call(
      makeEnv(db),
      new Request("https://w/api/v1/voice/tts/voices?projectId=p1&language=en&language=es", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    ))!
    expect(res.status).toBe(200)
    const json = await res.json() as { voices: Array<{ voiceId: string; language: string }> }
    expect(json.voices.map((v) => v.voiceId)).toEqual(["Dennis", "Diego"])
    expect(json.voices.map((v) => v.language)).toEqual(["en-US", "es-ES"])
    const listed = new URL(calls[0]!)
    expect(listed.pathname).toBe("/voices/v1/voices")
    expect(listed.searchParams.get("filter")).toContain('lang_code = "en"')
    expect(listed.searchParams.get("filter")).toContain('lang_code = "es"')
    expect(listed.searchParams.get("filter")).toContain('source = "SYSTEM"')
  })

  it("lists every SYSTEM voice when all=1", async () => {
    const { db } = makeStubDb()
    const calls: string[] = []
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url))
      return Response.json({
        voices: [
          { voiceId: "Dennis", displayName: "Dennis", langCode: "EN_US" },
          { voiceId: "Diego", displayName: "Diego", langCode: "ES_ES" },
        ],
      })
    }) as unknown as typeof fetch

    const token = await makeToken()
    const res = (await call(
      makeEnv(db),
      new Request("https://w/api/v1/voice/tts/voices?projectId=p1&all=1", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    ))!
    expect(res.status).toBe(200)
    const listed = new URL(calls[0]!)
    expect(listed.searchParams.get("filter")).toBe('source = "SYSTEM"')
    expect(listed.searchParams.get("filter")).not.toContain("lang_code")
  })
})

describe("GET /api/v1/voice/tts/supported-languages", () => {
  it("503 when Inworld API key is not configured", async () => {
    const { db } = makeStubDb()
    const env = makeEnv(db, { INWORLD_API_KEY: undefined })
    const token = await makeToken()
    const res = (await call(
      env,
      new Request("https://w/api/v1/voice/tts/supported-languages?projectId=p1", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    ))!
    expect(res.status).toBe(503)
  })

  it("401 without a valid sync-token", async () => {
    const { db } = makeStubDb()
    const res = (await call(
      makeEnv(db),
      new Request("https://w/api/v1/voice/tts/supported-languages?projectId=p1"),
    ))!
    expect(res.status).toBe(401)
  })

  it("proxies Inworld supportedLanguages and drops undetermined rows", async () => {
    const { db } = makeStubDb()
    const calls: string[] = []
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url))
      return Response.json({
        supportedLanguages: [
          {
            code: "kbt",
            familyCode: "kbt",
            familyDisplayName: "Abadi",
            accentDisplayName: "",
            displayName: "Abadi",
            creationEnabled: true,
            hasVoices: true,
          },
          {
            code: "en-US",
            familyCode: "en",
            familyDisplayName: "English",
            accentDisplayName: "American",
            displayName: "English",
            creationEnabled: true,
            hasVoices: true,
          },
          {
            code: "und",
            familyCode: "und",
            familyDisplayName: "Undetermined",
            accentDisplayName: "",
            displayName: "Undetermined",
            creationEnabled: true,
            hasVoices: true,
          },
        ],
      })
    }) as unknown as typeof fetch

    const token = await makeToken()
    const res = (await call(
      makeEnv(db),
      new Request("https://w/api/v1/voice/tts/supported-languages?projectId=p1", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    ))!
    expect(res.status).toBe(200)
    const json = await res.json() as {
      languages: Array<{ code: string; familyDisplayName: string; accentDisplayName: string }>
    }
    expect(json.languages.map((row) => row.code)).toEqual(["kbt", "en-US"])
    expect(json.languages[0]).toMatchObject({
      familyDisplayName: "Abadi",
      accentDisplayName: "",
    })
    expect(json.languages[1]).toMatchObject({
      familyDisplayName: "English",
      accentDisplayName: "American",
    })
    expect(new URL(calls[0]!).pathname).toBe("/voices/v1/supportedLanguages")
  })
})

function jsonPost(path: string, body: Record<string, unknown>, token?: string): Request {
  return new Request(`https://w${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
}

describe("POST /api/v1/voice/tts/design", () => {
  it("401 without a valid sync-token", async () => {
    const { db } = makeStubDb()
    stubInworld({ wav: makeWav(1) })
    const res = (await call(
      makeEnv(db),
      jsonPost("/api/v1/voice/tts/design", {
        projectId: "p1",
        designPrompt: "A warm middle-aged male narrator with a steady pace and a clear tone.",
      }),
    ))!
    expect(res.status).toBe(401)
  })

  it("collapses an Inworld design failure to a bare 502 after backoff (AQU-1755)", async () => {
    const { db } = makeStubDb()
    const calls = stubInworld({ wav: makeWav(1), designStatus: 500 })
    __setInworldBackoffSleepForTests(async () => {})
    try {
      const token = await makeToken()
      const res = (await call(
        makeEnv(db),
        jsonPost("/api/v1/voice/tts/design", {
          projectId: "p1",
          designPrompt: "A warm middle-aged male narrator with a steady pace and a clear tone.",
        }, token),
      ))!
      expect(res.status).toBe(502)
      expect(await res.text()).toBe("voice provider request failed")
      expect(calls).toHaveLength(4)
    } finally {
      __setInworldBackoffSleepForTests(null)
    }
  })

  it("400 when the design prompt is too short", async () => {
    const { db } = makeStubDb()
    stubInworld({ wav: makeWav(1) })
    const token = await makeToken()
    const res = (await call(
      makeEnv(db),
      jsonPost("/api/v1/voice/tts/design", { projectId: "p1", designPrompt: "too short" }, token),
    ))!
    expect(res.status).toBe(400)
  })

  it("posts languageCode and three samples to Inworld Voice Design", async () => {
    const { db } = makeStubDb()
    const calls = stubInworld({
      wav: makeWav(1),
      designPreviews: [
        { voiceId: "ws__design-voice-a", previewText: "Hello", previewAudio: "UklGRQ==" },
        { voiceId: "ws__design-voice-b", previewText: "Hello", previewAudio: "UklGRQ==" },
        { voiceId: "ws__design-voice-c", previewText: "Hello", previewAudio: "UklGRQ==" },
      ],
    })
    const token = await makeToken()
    const prompt = "A middle-aged male voice with a clear British accent speaking at a steady pace."
    const res = (await call(
      makeEnv(db),
      jsonPost("/api/v1/voice/tts/design", {
        projectId: "p1",
        designPrompt: prompt,
        language: "en-GB",
      }, token),
    ))!
    expect(res.status).toBe(200)
    const json = await res.json() as { previewVoices: Array<{ voiceId: string }> }
    expect(json.previewVoices.map((v) => v.voiceId)).toEqual([
      "ws__design-voice-a",
      "ws__design-voice-b",
      "ws__design-voice-c",
    ])
    expect(calls[0]!.url).toBe(`${INWORLD_API_BASE}/voices/v1/voices:design`)
    expect(calls[0]!.body).toEqual({
      designPrompt: prompt,
      previewText: INWORLD_DESIGN_DEFAULT_PREVIEW_TEXT,
      voiceDesignConfig: { numberOfSamples: 3 },
      languageCode: "en-GB",
    })
  })

  it("forwards DESIGN_PROMPT_MODE_VERBATIM for a structured profile", async () => {
    const { db } = makeStubDb()
    const calls = stubInworld({
      wav: makeWav(1),
      designPreviews: [
        { voiceId: "ws__design-voice-a", previewText: "Hello", previewAudio: "UklGRQ==" },
      ],
    })
    const token = await makeToken()
    const prompt = [
      "dialect: British English",
      "gender: male",
      "age: middle-aged",
      "emotion:",
      "tone: warm, neutral",
      "pitch:",
      "volume:",
      "speed: steady",
      "clarity:",
      "fluency:",
      "personality:",
      "texture:",
      "environment:",
    ].join("\n")
    const res = (await call(
      makeEnv(db),
      jsonPost("/api/v1/voice/tts/design", {
        projectId: "p1",
        designPrompt: prompt,
        designPromptMode: "DESIGN_PROMPT_MODE_VERBATIM",
        language: "en-GB",
      }, token),
    ))!
    expect(res.status).toBe(200)
    expect(calls[0]!.body).toEqual({
      designPrompt: prompt,
      previewText: INWORLD_DESIGN_DEFAULT_PREVIEW_TEXT,
      voiceDesignConfig: { numberOfSamples: 3 },
      languageCode: "en-GB",
      designPromptMode: "DESIGN_PROMPT_MODE_VERBATIM",
    })
  })
})

describe("voice design/publish role floor", () => {
  it("403s a viewer-role token on design and never reaches Inworld", async () => {
    const { db } = makeStubDb()
    const calls = stubInworld({ wav: makeWav(1) })
    const token = await makeToken({ role: 100 })
    const res = (await call(
      makeEnv(db),
      jsonPost("/api/v1/voice/tts/design", {
        projectId: "p1",
        designPrompt: "A warm middle-aged male narrator with a steady pace and a clear tone.",
      }, token),
    ))!
    expect(res.status).toBe(403)
    expect(calls).toHaveLength(0)
  })

  it("403s a viewer-role token on publish and never reaches Inworld", async () => {
    const { db } = makeStubDb()
    const calls = stubInworld({ wav: makeWav(1) })
    const token = await makeToken({ role: 100 })
    const res = (await call(
      makeEnv(db),
      jsonPost("/api/v1/voice/tts/publish", { projectId: "p1", voiceId: "ws__design-voice-a" }, token),
    ))!
    expect(res.status).toBe(403)
    expect(calls).toHaveLength(0)
  })
})

describe("POST /api/v1/voice/tts/publish", () => {
  it("401 without a valid sync-token", async () => {
    const { db } = makeStubDb()
    stubInworld({ wav: makeWav(1) })
    const res = (await call(
      makeEnv(db),
      jsonPost("/api/v1/voice/tts/publish", { projectId: "p1", voiceId: "ws__design-voice-a" }),
    ))!
    expect(res.status).toBe(401)
  })

  it("publishes the chosen preview id with a display name", async () => {
    const { db } = makeStubDb()
    const calls = stubInworld({ wav: makeWav(1), publishVoiceId: "ws__design-voice-a" })
    const token = await makeToken()
    const res = (await call(
      makeEnv(db),
      jsonPost("/api/v1/voice/tts/publish", {
        projectId: "p1",
        voiceId: "ws__design-voice-a",
        displayName: "British narrator",
      }, token),
    ))!
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ voiceId: "ws__design-voice-a" })
    expect(calls[0]!.url).toBe(`${INWORLD_API_BASE}/voices/v1/voices/ws__design-voice-a:publish`)
    expect(calls[0]!.body).toEqual({ displayName: "British narrator" })
  })
})
