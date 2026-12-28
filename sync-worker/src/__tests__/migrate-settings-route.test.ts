// /migrate/settings and the voice rows (AQU-2940).
//
// The Codex migration reads a project's settings from this route, merges the
// cast it migrated into `ttsSettings`, and posts the result back. The voices
// and the cast are stored as rows now, not in the settings document. Left as
// it was, the route would hand the migration an empty cast to merge into and
// then store a second copy of it in the document, beside the rows, where the
// rows would hide it. So the GET returns `ttsSettings` as the project reads
// it, and the POST splits the value back into rows.
//
// Runs on PGlite (real Postgres): the row statements are set-based SQL.
import { describe, expect, it } from 'vitest'

import { handleMigrateSettingsRequest } from '../events/migrate-settings-route'
import { loadProjectSettings } from '../../../db/shared/projects'
import { migrateProjectTts } from '../../../db/shared/tts-settings-rows'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'

const SECRET = 'test-secret'
const P = 'proj-migrate-settings'

const narrator = { id: 'narrator', name: 'Narrator' }
const jesus = { id: 'v-jesus', name: 'JESUS' }
const tts = {
  provider: 'inworld',
  voices: [narrator, jesus],
  defaultVoiceId: 'narrator',
  castAssignments: { c1: 'narrator', c2: 'v-jesus' },
}
const OTHER = { systemPrompt: 'Keep it plain.', validationCount: 2 }

function env(t: TestDb) {
  return { AQUILLA_PG: t.db, SYNC_SECRET_KEY: SECRET }
}

async function get(t: TestDb): Promise<Record<string, unknown>> {
  const res = await handleMigrateSettingsRequest(
    new Request(`https://worker/migrate/settings?projectId=${P}`, { headers: { Authorization: `Bearer ${SECRET}` } }),
    env(t),
  )
  expect(res?.status).toBe(200)
  return ((await res!.json()) as { settings: Record<string, unknown> }).settings
}

async function post(t: TestDb, settings: Record<string, unknown>): Promise<Response> {
  const res = await handleMigrateSettingsRequest(
    new Request('https://worker/migrate/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
      body: JSON.stringify({ projectId: P, settings }),
    }),
    env(t),
  )
  return res!
}

async function document(t: TestDb): Promise<{ settings: Record<string, unknown>; version: number }> {
  const [row] = await t.rows<{ settings: string; version: number }>('project_settings')
  return { settings: JSON.parse(row?.settings ?? '{}') as Record<string, unknown>, version: Number(row?.version ?? 0) }
}

async function seeded(settings: Record<string, unknown>): Promise<TestDb> {
  return makeTestDb({ project_settings: [{ project_id: P, settings: JSON.stringify(settings), version: 3 }] })
}

/** What the migration does: read, merge its cast into what it read, post. */
async function migrationPush(t: TestDb, voice: Record<string, unknown>, lines: Record<string, string>) {
  const settings = await get(t)
  const current = (settings.ttsSettings ?? {}) as { voices?: unknown[]; castAssignments?: Record<string, string> }
  const merged = {
    ...current,
    voices: [...(current.voices ?? []), voice],
    castAssignments: { ...(current.castAssignments ?? {}), ...lines },
  }
  return post(t, { ...settings, ttsSettings: merged })
}

describe('/migrate/settings with voices and cast stored as rows (AQU-2940)', () => {
  it('a migration push onto a moved project keeps every voice and line it had', async () => {
    const t = await seeded({ ...OTHER, ttsSettings: tts })
    await migrateProjectTts(t.db, P)
    // The document no longer holds the cast. The migration must still see it.
    expect((await document(t)).settings.ttsSettings).toMatchObject({ voices: [], castAssignments: {} })
    expect((await get(t)).ttsSettings).toEqual(tts)

    const mary = { id: 'v-mary', name: 'MARY' }
    const res = await migrationPush(t, mary, { c3: 'v-mary', c1: 'v-mary' })
    expect(res.status).toBe(200)

    const read = (await loadProjectSettings(t.db, P)).settings
    expect(read.ttsSettings).toEqual({
      ...tts,
      voices: [narrator, jesus, mary],
      castAssignments: { c1: 'v-mary', c2: 'v-jesus', c3: 'v-mary' },
    })
    expect(read.systemPrompt).toBe(OTHER.systemPrompt)
    // Stored as rows, not as a second copy in the document.
    const stored = await document(t)
    expect(stored.settings.ttsSettings).toEqual({
      provider: 'inworld', voices: [], defaultVoiceId: 'narrator', castAssignments: {},
    })
    expect(stored.version).toBe(4)
    expect(await t.rows('project_tts_voices')).toHaveLength(3)
    expect(await t.rows('project_tts_entries')).toHaveLength(3)
  })

  it('a push that changes nothing rewrites no row, and a re-run converges', async () => {
    const t = await seeded({ ...OTHER, ttsSettings: tts })
    await migrateProjectTts(t.db, P)
    const stamps = async () => (await t.pg.query<{ k: string; x: string }>(
      `SELECT 'v/' || voice_id AS k, xmin::text AS x FROM project_tts_voices
       UNION ALL SELECT 'e/' || entry_key, xmin::text FROM project_tts_entries ORDER BY 1`,
    )).rows
    const before = await stamps()
    expect((await post(t, await get(t))).status).toBe(200)
    expect(await stamps()).toEqual(before)
    expect((await get(t)).ttsSettings).toEqual(tts)
  })

  it('a push onto a project that has not moved is its move', async () => {
    const t = await seeded({ ...OTHER, ttsSettings: tts })
    expect((await get(t)).ttsSettings).toEqual(tts)
    const mary = { id: 'v-mary', name: 'MARY' }
    expect((await migrationPush(t, mary, { c3: 'v-mary' })).status).toBe(200)
    expect((await loadProjectSettings(t.db, P)).settings.ttsSettings).toEqual({
      ...tts,
      voices: [narrator, jesus, mary],
      castAssignments: { ...tts.castAssignments, c3: 'v-mary' },
    })
    expect((await document(t)).settings.ttsSettings).toMatchObject({ voices: [], castAssignments: {} })
  })

  it('creates the settings row of a project that has none, and removes what the posted value dropped', async () => {
    const t = await makeTestDb()
    expect(await get(t)).toEqual({})
    expect((await post(t, { ...OTHER, ttsSettings: tts })).status).toBe(200)
    expect((await document(t)).version).toBe(1)
    expect((await get(t)).ttsSettings).toEqual(tts)
    // The route stores the value it is given: a voice and a line left out of
    // the next post are gone, as they were when the value was one document.
    expect((await post(t, { ...OTHER, ttsSettings: { ...tts, voices: [narrator], castAssignments: { c1: 'narrator' } } })).status).toBe(200)
    expect((await get(t)).ttsSettings).toEqual({ ...tts, voices: [narrator], castAssignments: { c1: 'narrator' } })
    expect(await t.rows('project_tts_voices')).toHaveLength(1)
    expect(await t.rows('project_tts_entries')).toHaveLength(1)
  })

  it('a post with no ttsSettings leaves a project\'s voices alone', async () => {
    const t = await seeded({ ...OTHER, ttsSettings: tts })
    await migrateProjectTts(t.db, P)
    expect((await post(t, { systemPrompt: 'Changed.' })).status).toBe(200)
    const read = (await loadProjectSettings(t.db, P)).settings
    expect(read.systemPrompt).toBe('Changed.')
    expect(read.ttsSettings).toMatchObject({ voices: tts.voices, castAssignments: tts.castAssignments })
  })

  it('still refuses a caller without the secret', async () => {
    const t = await seeded({ ttsSettings: tts })
    const res = await handleMigrateSettingsRequest(
      new Request(`https://worker/migrate/settings?projectId=${P}`, { headers: { Authorization: 'Bearer wrong' } }),
      env(t),
    )
    expect(res?.status).toBe(401)
  })
})
