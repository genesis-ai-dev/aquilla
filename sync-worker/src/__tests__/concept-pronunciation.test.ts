// A concept's pronunciation (a phonetic spelling and/or a recorded clip)
// through the term.* projection and back out of the concepts read route, on
// PGlite built from schema.sql, plus the route that stores and serves the clip.
//
// WHY THE ROUND TRIP: a voice actor plays the clip to learn how to say a Greek
// or Hebrew term before recording. So each test runs the real producer (the
// projector) into the real consumer (the read route the SPA calls): a clip
// must survive every edit that does not name it, a clear must really clear,
// and nothing malformed may reach an R2 key.

import { describe, it, expect, beforeEach } from 'vitest'
import { buildEventProjectionStmts, type PersistedEvent } from '../events/event-projection'
import { handleConceptsReadRequest } from '../events/concepts-read-route'
import type { EventKind, EventPayloads } from '../events/types'
import {
  handleTermPronunciationRequest,
  termAudioObjectKey,
  type TermPronunciationEnv,
} from '../term-pronunciation'
import { MAX_PRONUNCIATION_AUDIO_BYTES } from '../../../src/lib/terminology/pronunciation'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'

const SECRET = 'test-secret'
const PROJECT = 'p1'
const CLIP = '0198abc1-2345-7def-89ab-0123456789ab.wav'

let testDb: TestDb
let seq = 0

beforeEach(async () => {
  testDb = await makeTestDb()
  seq = 0
})

async function apply<K extends EventKind>(kind: K, payload: EventPayloads[K]): Promise<void> {
  seq += 1
  const event = {
    id: `evt-${seq}`,
    schemaVersion: 1,
    projectId: PROJECT,
    fileId: null,
    cellId: null,
    parentId: null,
    kind,
    author: 'alice',
    payload,
    clientTs: 1000 + seq,
    serverTs: 2000 + seq,
    serverSeq: seq,
  } as PersistedEvent<K>
  const stmts: AquillaStatement[] = []
  buildEventProjectionStmts(testDb.db, event, stmts)
  await testDb.db.batch(stmts)
}

async function readPronunciation(conceptId: string): Promise<unknown> {
  const token = await makeTestToken(SECRET, { projectId: PROJECT })
  const res = await handleConceptsReadRequest(
    new Request(`https://worker/api/v1/projects/${PROJECT}/concepts`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
    { AQUILLA_PG: testDb.db, SYNC_SECRET_KEY: SECRET },
  )
  expect(res?.status).toBe(200)
  const body = (await res!.json()) as { concepts: Array<{ conceptId: string; pronunciation: unknown }> }
  return body.concepts.find((c) => c.conceptId === conceptId)?.pronunciation
}

type Pronunciation = EventPayloads['term.create']['pronunciation']

const create = (pronunciation?: unknown) =>
  apply('term.create', {
    conceptId: 'c1',
    sourceTerm: 'ἐξήγησις',
    renderings: [{ rendering: 'exegesis', status: 'preferred' }],
    status: 'active',
    ...(pronunciation === undefined ? {} : { pronunciation: pronunciation as Pronunciation }),
  })

describe("a concept's pronunciation", () => {
  it('reads back the spelling and clip a term.create stored', async () => {
    await create({ phonetic: 'eks-AY-gay-sis', audioId: CLIP })
    expect(await readPronunciation('c1')).toEqual({ phonetic: 'eks-AY-gay-sis', audioId: CLIP })
  })

  it('reads back none for a concept created without one', async () => {
    await create()
    expect(await readPronunciation('c1')).toBeNull()
  })

  it('keeps its clip through an edit that does not name it', async () => {
    // Two people: one records the clip, the other edits the notes from a
    // snapshot taken before it. The notes edit must not remove the clip.
    await create({ audioId: CLIP })
    await apply('term.update', { conceptId: 'c1', notes: 'checked with the consultant' })
    expect(await readPronunciation('c1')).toEqual({ audioId: CLIP })
  })

  it('replaces the pronunciation whole, so removing the clip keeps only what was sent', async () => {
    await create({ phonetic: 'eks-AY-gay-sis', audioId: CLIP })
    await apply('term.update', { conceptId: 'c1', pronunciation: { phonetic: 'eks-AY-gay-sis' } })
    expect(await readPronunciation('c1')).toEqual({ phonetic: 'eks-AY-gay-sis' })
  })

  it('`{}` really clears it', async () => {
    await create({ phonetic: 'eks-AY-gay-sis', audioId: CLIP })
    await apply('term.update', { conceptId: 'c1', pronunciation: {} })
    expect(await readPronunciation('c1')).toBeNull()
  })

  it('never stores a clip name that could act as a path, and a malformed update changes nothing', async () => {
    // Nothing validates an app-pushed payload before the projector, and the
    // name becomes part of an R2 key.
    await create({ audioId: '../../p2/term-audio/x.wav' })
    expect(await readPronunciation('c1')).toBeNull()
    await apply('term.update', { conceptId: 'c1', pronunciation: { audioId: CLIP } })
    await apply('term.update', { conceptId: 'c1', pronunciation: { audioId: 'a/b.wav' } })
    await apply('term.update', { conceptId: 'c1', pronunciation: { phonetic: 42 } as unknown as Pronunciation })
    expect(await readPronunciation('c1')).toEqual({ audioId: CLIP })
  })
})

// ─── the clip's bytes ────────────────────────────────────────────────────────

function makeStubBucket() {
  const store = new Map<string, { body: ArrayBuffer; contentType?: string }>()
  return {
    async head(key: string) {
      return store.has(key) ? { size: store.get(key)!.body.byteLength } : null
    },
    async get(key: string) {
      const obj = store.get(key)
      if (!obj) return null
      return {
        size: obj.body.byteLength,
        body: new Response(obj.body).body,
        httpMetadata: { contentType: obj.contentType },
      }
    },
    async put(key: string, value: ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }) {
      store.set(key, { body: value, contentType: opts?.httpMetadata?.contentType })
    },
    keys: () => Array.from(store.keys()),
  }
}

type Bucket = ReturnType<typeof makeStubBucket>
// The stub implements only the R2 methods the route calls. A subscriber's read
// is the only one that touches Postgres, so the handle is passed too.
const envOf = (bucket: Bucket, db?: TestDb['db']) =>
  ({ SNAPSHOTS: bucket, SYNC_SECRET_KEY: SECRET, ...(db ? { AQUILLA_PG: db } : {}) }) as unknown as TermPronunciationEnv

const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4])
const clipUrl = (project = PROJECT, name = CLIP) => `https://worker/api/v1/projects/${project}/term-audio/${name}`

async function put(
  bucket: Bucket,
  opts: { role?: number; body?: Uint8Array; contentType?: string; tokenProject?: string; name?: string } = {},
): Promise<Response> {
  const token = await makeTestToken(SECRET, { projectId: opts.tokenProject ?? PROJECT, role: opts.role ?? 400 })
  const res = await handleTermPronunciationRequest(
    new Request(clipUrl(PROJECT, opts.name), {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': opts.contentType ?? 'audio/wav' },
      body: opts.body ?? WAV,
    }),
    envOf(bucket),
  )
  return res!
}

async function get(bucket: Bucket, opts: { role?: number; tokenProject?: string } = {}): Promise<Response> {
  const token = await makeTestToken(SECRET, { projectId: opts.tokenProject ?? PROJECT, role: opts.role ?? 100 })
  const res = await handleTermPronunciationRequest(
    new Request(clipUrl(), { headers: { Authorization: `Bearer ${token}` } }),
    envOf(bucket),
  )
  return res!
}

describe('the pronunciation clip route', () => {
  it('a viewer plays back exactly the bytes a contributor stored', async () => {
    // The voice actor is often a viewer of the translation project.
    const bucket = makeStubBucket()
    expect((await put(bucket)).status).toBe(200)
    expect(bucket.keys()).toEqual([termAudioObjectKey({}, PROJECT, CLIP)])
    const res = await get(bucket, { role: 100 })
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('audio/wav')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(WAV)
  })

  it('refuses a viewer who tries to store a clip', async () => {
    const bucket = makeStubBucket()
    expect((await put(bucket, { role: 100 })).status).toBe(403)
    expect(bucket.keys()).toEqual([])
  })

  it("refuses another project's token for both storing and reading", async () => {
    const bucket = makeStubBucket()
    expect((await put(bucket, { tokenProject: 'p2' })).status).toBe(403)
    await put(bucket)
    expect((await get(bucket, { tokenProject: 'p2' })).status).toBe(403)
  })

  it('never overwrites a clip, so a name a concept carries keeps playing what was saved', async () => {
    const bucket = makeStubBucket()
    await put(bucket)
    expect((await put(bucket, { body: new Uint8Array([9, 9, 9]) })).status).toBe(409)
    expect(new Uint8Array(await (await get(bucket)).arrayBuffer())).toEqual(WAV)
  })

  it('refuses a clip over the size limit and an empty one', async () => {
    const bucket = makeStubBucket()
    expect((await put(bucket, { body: new Uint8Array(MAX_PRONUNCIATION_AUDIO_BYTES + 1) })).status).toBe(413)
    expect((await put(bucket, { body: new Uint8Array(0) })).status).toBe(400)
    expect(bucket.keys()).toEqual([])
  })

  it('refuses a name that is not a plain file name', async () => {
    const bucket = makeStubBucket()
    expect((await put(bucket, { name: encodeURIComponent('../x.wav') })).status).toBe(400)
    expect(bucket.keys()).toEqual([])
  })

  it('serves a clip declared as a page as plain bytes', async () => {
    // A contributor must not be able to host HTML on the API origin.
    const bucket = makeStubBucket()
    await put(bucket, { contentType: 'text/html' })
    const res = await get(bucket)
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })

  it('answers 404 for a clip that was never stored', async () => {
    expect((await get(makeStubBucket())).status).toBe(404)
  })
})

// ─── a subscribed termbase's clip ────────────────────────────────────────────
//
// AQU-2825: BibleProject's Greek and Hebrew terms reach a translation project
// through an org termbase subscription, and the voice actor reading that
// project is no member of the termbase. The clip is stored under the TERMBASE's
// project, so the subscriber's own token can never name it: the read names the
// termbase in the path, the subscriber in the query, and the SUBSCRIPTION is
// what licenses it. These tests drive the real gate
// (db/shared/termbase-subscription.ts) against real rows in PGlite, because the
// failure that matters is a clip reachable on terms its own concept is not.

const TERMBASE = 'tb'

/** Org 1 owns the termbase and the subscriber. `published`/`sameOrg`/`subscribed`
 *  each switch off one leg of the grant so its absence can be asserted. */
async function seedTermbase(
  db: TestDb['db'],
  opts: { published?: boolean; subscribed?: boolean; sameOrg?: boolean; archived?: boolean } = {},
): Promise<void> {
  const published = opts.published ?? true
  const subscribed = opts.subscribed ?? true
  const sameOrg = opts.sameOrg ?? true
  await db.prepare("INSERT INTO users (id, username, email) VALUES (1, 'anna', 'anna@example.com')").run()
  await db
    .prepare("INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Come and See', 1), (2, 'Elsewhere', 1)")
    .run()
  await db
    .prepare('INSERT INTO projects (id, name, org_id, created_by) VALUES (?, ?, ?, 1)')
    .bind(PROJECT, 'Subscriber', 1)
    .run()
  await db
    .prepare(
      `INSERT INTO projects (id, name, org_id, created_by, org_published_termbase, archived_at)
       VALUES (?, ?, ?, 1, ?, ?)`,
    )
    .bind(TERMBASE, 'Greek termbase', sameOrg ? 1 : 2, published ? 1 : 0, opts.archived ? Date.now() : null)
    .run()
  if (subscribed) {
    await db
      .prepare(
        'INSERT INTO project_termbase_subscriptions (project_id, termbase_project_id, priority) VALUES (?, ?, 0)',
      )
      .bind(PROJECT, TERMBASE)
      .run()
  }
}

/** Stores a clip under the TERMBASE project, as its own maintainer would. */
async function putOnTermbase(bucket: Bucket, db: TestDb['db']): Promise<void> {
  const token = await makeTestToken(SECRET, { projectId: TERMBASE, role: 400 })
  const res = await handleTermPronunciationRequest(
    new Request(clipUrl(TERMBASE), {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'audio/wav' },
      body: WAV,
    }),
    envOf(bucket, db),
  )
  expect(res!.status).toBe(200)
}

/** The subscriber's read: the termbase in the path, its own token and project. */
async function getAsSubscriber(
  bucket: Bucket,
  db: TestDb['db'],
  opts: { subscriber?: string; role?: number } = {},
): Promise<Response> {
  const subscriber = opts.subscriber ?? PROJECT
  const token = await makeTestToken(SECRET, { projectId: subscriber, role: opts.role ?? 100 })
  const res = await handleTermPronunciationRequest(
    new Request(`${clipUrl(TERMBASE)}?subscriberProjectId=${subscriber}`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
    envOf(bucket, db),
  )
  return res!
}

describe("a subscriber's read of a termbase clip", () => {
  it('plays the termbase\'s bytes for a viewer who is no member of the termbase', async () => {
    const bucket = makeStubBucket()
    await seedTermbase(testDb.db)
    await putOnTermbase(bucket, testDb.db)
    // The token names only the subscriber — the voice actor holds nothing on
    // the termbase project, which is exactly the case that used to 404.
    const res = await getAsSubscriber(bucket, testDb.db)
    expect(res.status).toBe(200)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(WAV)
  })

  it('refuses a project with no subscription to that termbase', async () => {
    const bucket = makeStubBucket()
    await seedTermbase(testDb.db, { subscribed: false })
    await putOnTermbase(bucket, testDb.db)
    expect((await getAsSubscriber(bucket, testDb.db)).status).toBe(403)
  })

  it('refuses once the termbase is unpublished, archived, or in another org', async () => {
    // Publishing is the org's consent; each of these withdraws it, and the
    // clip must go dark with the concept that names it.
    for (const off of [{ published: false }, { archived: true }, { sameOrg: false }]) {
      testDb = await makeTestDb()
      const bucket = makeStubBucket()
      await seedTermbase(testDb.db, off)
      await putOnTermbase(bucket, testDb.db)
      expect((await getAsSubscriber(bucket, testDb.db)).status).toBe(403)
    }
  })

  it('refuses a token that names a project other than the stated subscriber', async () => {
    const bucket = makeStubBucket()
    await seedTermbase(testDb.db)
    await putOnTermbase(bucket, testDb.db)
    const token = await makeTestToken(SECRET, { projectId: 'someone-else', role: 100 })
    const res = await handleTermPronunciationRequest(
      new Request(`${clipUrl(TERMBASE)}?subscriberProjectId=${PROJECT}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      envOf(bucket, testDb.db),
    )
    expect(res!.status).toBe(403)
  })

  it('refuses a project that names ITSELF as the subscriber of its own termbase', async () => {
    // Otherwise any token would read any project's clips by naming that
    // project twice.
    const bucket = makeStubBucket()
    await seedTermbase(testDb.db)
    await putOnTermbase(bucket, testDb.db)
    expect((await getAsSubscriber(bucket, testDb.db, { subscriber: TERMBASE })).status).toBe(403)
  })

  it('refuses to STORE through the subscription, whatever the clip is called', async () => {
    // The subscription is a read. Editing a subscribed term's pronunciation
    // from the subscriber is a different feature and is not this one.
    const bucket = makeStubBucket()
    await seedTermbase(testDb.db)
    const token = await makeTestToken(SECRET, { projectId: PROJECT, role: 700 })
    const res = await handleTermPronunciationRequest(
      new Request(`${clipUrl(TERMBASE)}?subscriberProjectId=${PROJECT}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'audio/wav' },
        body: WAV,
      }),
      envOf(bucket, testDb.db),
    )
    expect(res!.status).toBe(400)
    expect(bucket.keys()).toEqual([])
  })
})
