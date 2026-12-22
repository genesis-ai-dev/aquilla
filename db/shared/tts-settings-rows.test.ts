// AQU-2940: what becomes a row, what the document keeps, and how the two are
// read back as one value. The pure half of ./tts-settings-rows.ts. The half
// that talks to Postgres is pinned through the real routes in
// auth-worker/src/__tests__/project-tts-rows.test.ts.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  mergeTtsSettings,
  planTtsSave,
  rowsToTts,
  splitTtsSettings,
  ttsDocumentHoldsRows,
  ttsReadingDifference,
  type TtsRows,
  type TtsSplit,
} from './tts-settings-rows'

const narrator = { id: 'narrator', name: 'Narrator' }
const mary = { id: 'v-mary', name: 'Mary' }
const twin = { id: 'v-mary', name: 'A second Mary' }
const noId = { name: 'No id' }

const tts = {
  provider: 'inworld',
  voices: [narrator, noId, mary, twin],
  defaultVoiceId: 'narrator',
  castAssignments: { c1: 'narrator', c2: 42, c3: '' },
  laneCastAssignments: { '': { c1: 'v-mary' }, es: {}, de: { c4: 'narrator', c5: null } },
  laneDefaultVoiceId: { es: 'v-mary' },
  lineDelivery: { c1: { tags: ['whispers'] }, c2: 'loud' },
}

/** The rows a split would store, as the reader hands them back. */
function rowsOf(split: TtsSplit): TtsRows {
  return { voices: split.voices.map((row) => row.voice), groups: split.groups }
}

describe('splitTtsSettings', () => {
  it('every voice with an id is a row in its place, and one without stays in the document', () => {
    const split = splitTtsSettings(tts)!
    expect(split.voices.map((row) => row.voice)).toEqual([narrator, mary, twin])
    // Two voices with one id are two rows, under two keys.
    expect(split.voices.map((row) => row.id)).toEqual(['narrator', 'v-mary', 'v-mary'])
    expect(new Set(split.voices.map((row) => row.key)).size).toBe(3)
    expect(split.voices[1]?.key).toBe('v-mary')
    expect(split.document.voices).toEqual([noId])
  })

  it('an entry that cannot be a row stays in the document, under its own key', () => {
    const split = splitTtsSettings(tts)!
    expect(split.groups).toEqual([
      { map: 'castAssignments', lane: '', entries: [['c1', 'narrator'], ['c3', '']] },
      { map: 'laneCastAssignments', lane: '', entries: [['c1', 'v-mary']] },
      { map: 'laneCastAssignments', lane: 'de', entries: [['c4', 'narrator']] },
      { map: 'lineDelivery', lane: '', entries: [['c1', { tags: ['whispers'] }]] },
    ])
    // The document keeps every key, in the order it had them. An emptied map
    // is still there: "this lane has a cast, and it is empty" is not "none".
    expect(split.document).toEqual({
      provider: 'inworld',
      voices: [noId],
      defaultVoiceId: 'narrator',
      castAssignments: { c2: 42 },
      laneCastAssignments: { '': {}, es: {}, de: { c5: null } },
      laneDefaultVoiceId: { es: 'v-mary' },
      lineDelivery: { c2: 'loud' },
    })
    expect(Object.keys(split.document)).toEqual(Object.keys(tts))
  })

  it('leaves a value that is not an object, or a part that is not the shape it expects, alone', () => {
    expect(splitTtsSettings('broken')).toBeNull()
    expect(splitTtsSettings(null)).toBeNull()
    expect(splitTtsSettings([])).toBeNull()
    const odd = { voices: 'not a list', castAssignments: ['not', 'a', 'map'], laneCastAssignments: { es: 'nope' } }
    const split = splitTtsSettings(odd)!
    expect(split.document).toEqual(odd)
    expect(split.voices).toEqual([])
    expect(split.groups).toEqual([])
  })

  it('ttsDocumentHoldsRows tells a project that has to move from one that has', () => {
    expect(ttsDocumentHoldsRows(tts)).toBe(true)
    // What a moved project keeps in its document is never mistaken for
    // something still to move, or every edit would move it again.
    expect(ttsDocumentHoldsRows(splitTtsSettings(tts)!.document)).toBe(false)
    expect(ttsDocumentHoldsRows({ provider: 'inworld', voices: [] })).toBe(false)
    expect(ttsDocumentHoldsRows(undefined)).toBe(false)
  })
})

describe('mergeTtsSettings', () => {
  it('rows and document read back as the value that was split', () => {
    const split = splitTtsSettings(tts)!
    const read = mergeTtsSettings(split.document, rowsOf(split)) as typeof tts
    expect(ttsReadingDifference(tts, read)).toBeNull()
    // The voice with no id reads after the others; everything else is in place.
    expect(read.voices).toEqual([narrator, mary, twin, noId])
    expect(Object.keys(read)).toEqual(Object.keys(tts))
    expect(read.castAssignments).toEqual({ c1: 'narrator', c3: '', c2: 42 })
    expect(read.laneCastAssignments).toEqual(tts.laneCastAssignments)
  })

  it('a well-formed value reads back identical as JSON text, key order included', () => {
    const clean = {
      provider: 'inworld',
      voices: [mary, narrator],
      castAssignments: { z: 'narrator', a: 'v-mary' },
      laneCastAssignments: { es: { q: 'v-mary' }, '': { b: '' } },
      characterResolutions: { 'c1 c2': { name: { chose: 'subtitle' } } },
      laneDefaultVoiceId: {},
    }
    const split = splitTtsSettings(clean)!
    expect(JSON.stringify(mergeTtsSettings(split.document, rowsOf(split)))).toBe(JSON.stringify(clean))
  })

  it('with no rows, hands back the document itself', () => {
    expect(mergeTtsSettings(tts, null)).toBe(tts)
    expect(mergeTtsSettings(tts, { voices: [], groups: [] })).toBe(tts)
    expect(mergeTtsSettings(undefined, null)).toBeUndefined()
    // A stored value that is not an object is not this module's to merge.
    expect(mergeTtsSettings('broken', { voices: [narrator], groups: [] })).toBe('broken')
  })

  it('rows for a key the document does not have are read all the same', () => {
    expect(mergeTtsSettings(undefined, {
      voices: [narrator],
      groups: [{ map: 'laneCastAssignments', lane: 'es', entries: [['c1', 'narrator']] }],
    })).toEqual({ voices: [narrator], laneCastAssignments: { es: { c1: 'narrator' } } })
  })

  it('where a row and the document both answer, the row is the answer', () => {
    // A writer that read before a move and wrote after it puts the older
    // document back. Nothing is listed twice, and the rows' edits hold.
    const rows: TtsRows = {
      voices: [narrator, { ...mary, name: 'Maria' }],
      groups: [{ map: 'castAssignments', lane: '', entries: [['c1', 'v-mary']] }],
    }
    const read = mergeTtsSettings({ voices: [narrator, mary, { id: 'v-old', name: 'Not a row' }, noId], castAssignments: { c1: 'narrator', c9: 'narrator' } }, rows)
    expect(read).toEqual({
      voices: [narrator, { ...mary, name: 'Maria' }, { id: 'v-old', name: 'Not a row' }, noId],
      castAssignments: { c1: 'v-mary', c9: 'narrator' },
    })
  })
})

describe('rowsToTts', () => {
  it('reads the two aggregates, as JSON text or already parsed, and null when there is nothing', () => {
    const voices = [narrator, mary]
    const entries = [{ m: 'castAssignments', l: '', e: { c1: 'narrator' } }, { m: 'unknown', l: '', e: { x: 1 } }, { m: 'lineDelivery', l: '', e: {} }]
    const expected: TtsRows = { voices, groups: [{ map: 'castAssignments', lane: '', entries: [['c1', 'narrator']] }] }
    expect(rowsToTts(voices, entries)).toEqual(expected)
    expect(rowsToTts(JSON.stringify(voices), JSON.stringify(entries))).toEqual(expected)
    expect(rowsToTts(null, null)).toBeNull()
    expect(rowsToTts(undefined, undefined)).toBeNull()
    expect(rowsToTts('not json', '[]')).toBeNull()
  })
})

describe('planTtsSave', () => {
  const moved = splitTtsSettings(tts)!
  const read = mergeTtsSettings(moved.document, rowsOf(moved))

  it('an unchanged echo writes no row', () => {
    // The SPA sends the whole value on every save of any setting.
    const plan = planTtsSave(read, JSON.parse(JSON.stringify(read)), false)
    expect(plan).toEqual({ kind: 'rows', document: moved.document, changes: [] })
  })

  it('a renamed voice writes that voice, and a changed cast its changed entries', () => {
    const after = JSON.parse(JSON.stringify(read)) as typeof tts
    after.voices = after.voices.map((voice) => ('id' in voice && voice.id === 'narrator' ? { ...voice, name: 'The narrator' } : voice))
    after.castAssignments = { c1: 'v-mary', c2: 42, c8: 'narrator' } as typeof tts.castAssignments
    const plan = planTtsSave(read, after, false)
    expect(plan.kind).toBe('rows')
    if (plan.kind !== 'rows') return
    expect(plan.changes).toEqual([
      { kind: 'voices.put', voices: [{ key: 'narrator', id: 'narrator', voice: { ...narrator, name: 'The narrator' } }] },
      { kind: 'entries.delete', map: 'castAssignments', lane: '', keys: ['c3'] },
      { kind: 'entries.put', map: 'castAssignments', lane: '', entries: [['c1', 'v-mary'], ['c8', 'narrator']] },
    ])
  })

  it('a voice added, removed or moved rewrites the library, and a dropped map drops its rows', () => {
    const after = JSON.parse(JSON.stringify(read)) as Record<string, unknown>
    after.voices = [mary, narrator]
    delete after.lineDelivery
    const plan = planTtsSave(read, after, false)
    if (plan.kind !== 'rows') throw new Error('expected rows')
    expect(plan.changes).toEqual([
      { kind: 'voices.replace', voices: [{ key: 'v-mary', id: 'v-mary', voice: mary }, { key: 'narrator', id: 'narrator', voice: narrator }] },
      { kind: 'entries.drop', map: 'lineDelivery', lane: '' },
    ])
    expect(plan.document.voices).toEqual([])
    expect('lineDelivery' in plan.document).toBe(false)
  })

  it('a save by a project that has not moved makes the rows exactly what it holds', () => {
    const plan = planTtsSave(tts, tts, true)
    if (plan.kind !== 'rows') throw new Error('expected rows')
    expect(plan.document).toEqual(moved.document)
    expect(plan.changes.map((change) => change.kind)).toEqual([
      'voices.replace', 'entries.clear', 'entries.put', 'entries.put', 'entries.put', 'entries.put',
    ])
  })

  it('a value that is not an object, or no value at all, leaves the rows alone', () => {
    // A caller that sends a few keys must not delete a project's voices by
    // leaving this one out.
    expect(planTtsSave(read, undefined, false)).toEqual({ kind: 'untouched' })
    expect(planTtsSave(read, 'broken', true)).toEqual({ kind: 'untouched' })
  })
})

describe('ttsReadingDifference', () => {
  it('is null for the same reading, and says what differs otherwise', () => {
    expect(ttsReadingDifference(tts, JSON.parse(JSON.stringify(tts)))).toBeNull()
    expect(ttsReadingDifference(tts, { ...tts, voices: [narrator, mary, twin] })).toBe('the voices differ')
    expect(ttsReadingDifference(tts, { ...tts, voices: [mary, narrator, twin, noId] })).toBe('the voices are in a different order')
    expect(ttsReadingDifference(tts, { ...tts, castAssignments: { ...tts.castAssignments, c1: 'v-mary' } })).toBe('castAssignments reads differently for c1')
    expect(ttsReadingDifference(tts, { ...tts, castAssignments: { c1: 'narrator' } })).toBe('castAssignments has a different number of entries')
    expect(ttsReadingDifference(tts, { ...tts, laneCastAssignments: { ...tts.laneCastAssignments, de: {} } })).toContain('laneCastAssignments / de')
    expect(ttsReadingDifference(tts, { ...tts, defaultVoiceId: 'v-mary' })).toBe('defaultVoiceId differs')
    expect(ttsReadingDifference('a', 'b')).toContain('not an object')
  })

  it('does not count a lane whose cast is empty on one side only', () => {
    const { es: _empty, ...lanes } = tts.laneCastAssignments
    expect(ttsReadingDifference(tts, { ...tts, laneCastAssignments: lanes })).toBeNull()
  })
})

describe('the SQL that writes rows', () => {
  // The production driver (postgres.js) serializes a value by the type the
  // server infers for its parameter. A string bound to a `json` parameter is
  // stringified a second time and arrives as one JSON string, not the array
  // or object it holds: "cannot call json_array_elements on a scalar". The
  // test database (PGlite) sends the string as given, so no test against it
  // can see this. It was found on the local stack: the first voice rename on
  // an unmoved project answered 409 and stored nothing.
  it('binds every JSON parameter as text and casts it in SQL', () => {
    const source = readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'tts-settings-rows.ts'),
      'utf8',
    )
    expect(source.match(/\?::jsonb?\b/g)).toBeNull()
    expect(source.match(/\?::text::json\b/g)?.length).toBeGreaterThan(0)
  })
})
