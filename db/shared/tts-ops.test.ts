// AQU-2940: one voice or cast edit as a value. The rules both workers and the
// SPA share, so they are pinned once, here, without a database.
import { describe, expect, it } from 'vitest'
import {
  MAX_TTS_ENTRY_KEY_CHARS,
  MAX_TTS_ID_CHARS,
  applyTtsOps,
  carriableEntry,
  carriableVoiceId,
  compactTtsOps,
  diffTtsSettings,
  plainRowKey,
  ttsOpProblem,
  ttsOpsCover,
  type TtsOp,
} from './tts-ops'

const narrator = { id: 'narrator', name: 'Narrator' }
const mary = { id: 'v-mary', name: 'Mary', provider: 'inworld' }
const base = {
  provider: 'inworld',
  voices: [narrator, mary],
  defaultVoiceId: 'narrator',
  castAssignments: { c1: 'narrator', c2: 'v-mary', 'character:MARY': 'v-mary' },
  laneCastAssignments: { es: { c1: 'v-mary' } },
  laneDefaultVoiceId: { es: 'v-mary' },
  lineDelivery: { c1: { tags: ['whispers'] } },
}

/** A control character, built here so no escape has to survive an editor. */
const NUL = String.fromCharCode(0)
const LONE_SURROGATE = String.fromCharCode(0xd83d)

describe('what can be a row', () => {
  it('a voice needs a usable id', () => {
    expect(carriableVoiceId(mary)).toBe('v-mary')
    for (const bad of [null, 'v', [], {}, { id: 7 }, { id: '' }, { id: 'x'.repeat(MAX_TTS_ID_CHARS + 1) }, { id: `a${NUL}b` }]) {
      expect(carriableVoiceId(bad)).toBeNull()
    }
  })

  it('a cast entry is a voice id, and the stored "no voice" answer counts', () => {
    expect(carriableEntry('castAssignments', 'c1', 'v-mary')).toBe(true)
    expect(carriableEntry('castAssignments', 'c1', '')).toBe(true)
    expect(carriableEntry('castAssignments', 'c1', 42)).toBe(false)
    expect(carriableEntry('castAssignments', 'c1', null)).toBe(false)
    expect(carriableEntry('lineDelivery', 'c1', { tags: [] })).toBe(true)
    expect(carriableEntry('lineDelivery', 'c1', 'loud')).toBe(false)
    expect(carriableEntry('lineDelivery', 'c1', { tags: ['x'.repeat(3_000)] })).toBe(false)
  })

  it('a key Postgres would refuse, or that could set a prototype, is not one', () => {
    expect(plainRowKey('character:MARY')).toBe(true)
    expect(plainRowKey('emoji 🎙 is a whole pair')).toBe(true)
    expect(plainRowKey(`a${NUL}b`)).toBe(false)
    expect(plainRowKey('tab\there')).toBe(false)
    expect(plainRowKey(`half ${LONE_SURROGATE}`)).toBe(false)
    for (const key of ['', '__proto__', `a${NUL}`, 'k'.repeat(MAX_TTS_ENTRY_KEY_CHARS + 1)]) {
      expect(carriableEntry('castAssignments', key, 'v')).toBe(false)
    }
  })
})

describe('ttsOpProblem', () => {
  it('accepts every op the diff produces', () => {
    const ok: TtsOp[] = [
      { op: 'voice.put', voice: mary },
      { op: 'voice.delete', id: 'v-mary' },
      { op: 'voices.order', ids: ['v-mary', 'narrator'] },
      { op: 'entry.put', map: 'castAssignments', key: 'c1', value: 'v-mary' },
      { op: 'entry.put', map: 'laneCastAssignments', lane: '', key: 'c1', value: '' },
      { op: 'entry.delete', map: 'lineDelivery', key: 'c1' },
      { op: 'doc.set', key: 'provider', value: 'gemini' },
      { op: 'doc.set', key: 'laneDefaultVoiceId', sub: 'es', value: 'v-mary' },
      { op: 'doc.unset', key: 'defaultVoiceId' },
    ]
    for (const op of ok) expect(ttsOpProblem(op)).toBeNull()
  })

  it('refuses the device-local key, the parts that are rows, and a malformed op', () => {
    expect(ttsOpProblem({ op: 'doc.set', key: 'apiKey', value: 'secret' })).toContain('apiKey')
    expect(ttsOpProblem({ op: 'doc.set', key: 'voices', value: [] })).toContain('voices')
    expect(ttsOpProblem({ op: 'doc.unset', key: 'castAssignments' })).toContain('castAssignments')
    expect(ttsOpProblem({ op: 'doc.set', key: 'provider', sub: 'es', value: 'x' })).toContain('sub-key')
    expect(ttsOpProblem({ op: 'entry.put', map: 'laneCastAssignments', key: 'c1', value: 'v' })).toContain('lane')
    expect(ttsOpProblem({ op: 'entry.put', map: 'castAssignments', lane: 'es', key: 'c1', value: 'v' })).toContain('lane')
    expect(ttsOpProblem({ op: 'entry.put', map: 'nope', key: 'c1', value: 'v' })).toContain('needs a map')
    expect(ttsOpProblem({ op: 'entry.delete', map: 'castAssignments', key: '__proto__' })).toContain('key')
    expect(ttsOpProblem({ op: 'voice.put', voice: { name: 'no id' } })).toContain('id')
    expect(ttsOpProblem({ op: 'voice.delete', id: `a${NUL}` })).toContain('id')
    expect(ttsOpProblem(null)).toContain('op')
    expect(ttsOpProblem({ op: 'drop.table' })).toContain('unknown op')
  })
})

describe('applyTtsOps', () => {
  it('never mutates what it is given', () => {
    const frozen = JSON.stringify(base)
    applyTtsOps(base, [
      { op: 'voice.delete', id: 'v-mary' },
      { op: 'entry.put', map: 'castAssignments', key: 'c9', value: 'narrator' },
      { op: 'entry.delete', map: 'laneCastAssignments', lane: 'es', key: 'c1' },
      { op: 'doc.unset', key: 'laneDefaultVoiceId', sub: 'es' },
    ])
    expect(JSON.stringify(base)).toBe(frozen)
  })

  it('a changed key keeps its place and a new key goes last, as in the object a client holds', () => {
    const next = applyTtsOps(base, [
      { op: 'entry.put', map: 'castAssignments', key: 'c1', value: 'v-mary' },
      { op: 'entry.put', map: 'castAssignments', key: 'c0', value: 'narrator' },
      { op: 'voice.put', voice: { ...narrator, name: 'The narrator' } },
      { op: 'voice.put', voice: { id: 'v-new', name: 'New' } },
      { op: 'doc.set', key: 'provider', value: 'gemini' },
      { op: 'doc.set', key: 'speed', value: 1.1 },
    ])
    expect(Object.keys(next.castAssignments as object)).toEqual(['c1', 'c2', 'character:MARY', 'c0'])
    expect((next.voices as { id: string }[]).map((voice) => voice.id)).toEqual(['narrator', 'v-mary', 'v-new'])
    expect((next.voices as { name: string }[])[0]?.name).toBe('The narrator')
    expect(Object.keys(next)).toEqual([...Object.keys(base), 'speed'])
  })

  it('makes the map, the lane and the library an op needs, and none a delete does not find', () => {
    expect(applyTtsOps(undefined, [
      { op: 'entry.put', map: 'laneCastAssignments', lane: 'fr', key: 'c1', value: 'v' },
      { op: 'voice.put', voice: narrator },
      { op: 'doc.set', key: 'laneDefaultVoiceId', sub: 'fr', value: 'narrator' },
    ])).toEqual({
      laneCastAssignments: { fr: { c1: 'v' } },
      voices: [narrator],
      laneDefaultVoiceId: { fr: 'narrator' },
    })
    expect(applyTtsOps({}, [
      { op: 'entry.delete', map: 'castAssignments', key: 'c1' },
      { op: 'entry.delete', map: 'laneCastAssignments', lane: 'fr', key: 'c1' },
      { op: 'voice.delete', id: 'gone' },
      { op: 'voices.order', ids: ['gone'] },
      { op: 'doc.unset', key: 'defaultVoiceId' },
    ])).toEqual({})
  })

  it('orders the named voices first and leaves the rest as they were', () => {
    const voices = [narrator, mary, { id: 'a', name: 'A' }, { name: 'no id' }, { id: 'b', name: 'B' }]
    const next = applyTtsOps({ voices }, [{ op: 'voices.order', ids: ['b', 'missing', 'narrator'] }])
    expect((next.voices as { id?: string; name: string }[]).map((voice) => voice.id ?? voice.name)).toEqual([
      'b', 'narrator', 'v-mary', 'a', 'no id',
    ])
  })

  it('an op on a voice id is the answer for that id, where two voices share one', () => {
    const twin = { id: 'v-mary', name: 'A second Mary' }
    const voices = [narrator, mary, twin]
    expect(applyTtsOps({ voices }, [{ op: 'voice.put', voice: { ...mary, name: 'Maria' } }]).voices).toEqual([
      narrator,
      { ...mary, name: 'Maria' },
    ])
    expect(applyTtsOps({ voices }, [{ op: 'voice.delete', id: 'v-mary' }]).voices).toEqual([narrator])
  })

  it('applies thousands of cast edits to a large cast without copying it per edit', () => {
    const cast: Record<string, string> = {}
    for (let i = 0; i < 31_000; i++) cast[`cell-${i}`] = 'narrator'
    const ops: TtsOp[] = []
    for (let i = 0; i < 5_000; i++) ops.push({ op: 'entry.put', map: 'castAssignments', key: `cell-${i * 6}`, value: 'v-mary' })
    const started = performance.now()
    const next = applyTtsOps({ castAssignments: cast }, ops)
    // Copying 31,000 entries for each of 5,000 ops takes many seconds. Once
    // for the map takes a few milliseconds; the bound only has to tell those apart.
    expect(performance.now() - started).toBeLessThan(1_500)
    const after = next.castAssignments as Record<string, string>
    expect(Object.keys(after)).toHaveLength(31_000)
    expect(after['cell-6']).toBe('v-mary')
    expect(after['cell-7']).toBe('narrator')
    expect(cast['cell-6']).toBe('narrator')
  })
})

describe('compactTtsOps', () => {
  it('keeps the last op for each voice, line and setting, in the order they were last made', () => {
    expect(compactTtsOps([
      { op: 'voice.put', voice: { ...mary, name: 'M' } },
      { op: 'entry.put', map: 'castAssignments', key: 'c1', value: 'a' },
      { op: 'entry.put', map: 'laneCastAssignments', lane: 'es', key: 'c1', value: 'a' },
      { op: 'voice.put', voice: { ...mary, name: 'Maria' } },
      { op: 'entry.delete', map: 'castAssignments', key: 'c1' },
      { op: 'voice.delete', id: 'narrator' },
    ])).toEqual([
      { op: 'entry.put', map: 'laneCastAssignments', lane: 'es', key: 'c1', value: 'a' },
      { op: 'voice.put', voice: { ...mary, name: 'Maria' } },
      { op: 'entry.delete', map: 'castAssignments', key: 'c1' },
      { op: 'voice.delete', id: 'narrator' },
    ])
  })

  it('a whole-key setting replaces the sub-key edits made before it, and not the ones after', () => {
    expect(compactTtsOps([
      { op: 'doc.set', key: 'laneDefaultVoiceId', sub: 'es', value: 'a' },
      { op: 'doc.set', key: 'laneDefaultVoiceId', value: { de: 'b' } },
      { op: 'doc.set', key: 'laneDefaultVoiceId', sub: 'fr', value: 'c' },
    ])).toEqual([
      { op: 'doc.set', key: 'laneDefaultVoiceId', value: { de: 'b' } },
      { op: 'doc.set', key: 'laneDefaultVoiceId', sub: 'fr', value: 'c' },
    ])
  })

  it('compacting never changes what the ops do', () => {
    const ops: TtsOp[] = [
      { op: 'voice.put', voice: { id: 'x', name: '1' } },
      { op: 'entry.put', map: 'castAssignments', key: 'c1', value: 'x' },
      { op: 'voice.delete', id: 'x' },
      { op: 'voice.put', voice: { id: 'x', name: '2' } },
      { op: 'entry.delete', map: 'castAssignments', key: 'c2' },
      { op: 'doc.set', key: 'defaultVoiceId', value: 'x' },
      { op: 'entry.put', map: 'castAssignments', key: 'c1', value: 'narrator' },
    ]
    expect(applyTtsOps(base, compactTtsOps(ops))).toEqual(applyTtsOps(base, ops))
  })
})

describe('diffTtsSettings', () => {
  const roundTrip = (after: unknown) => {
    const ops = diffTtsSettings(base, after)
    expect(JSON.stringify(applyTtsOps(base, ops))).toBe(JSON.stringify(after))
    return ops
  }

  it('a rename is one op, however large the cast', () => {
    const cast: Record<string, string> = {}
    for (let i = 0; i < 31_000; i++) cast[`cell-${i}`] = 'narrator'
    const before = { ...base, castAssignments: cast }
    const after = { ...before, voices: [narrator, { ...mary, name: 'Maria' }] }
    expect(diffTtsSettings(before, after)).toEqual([{ op: 'voice.put', voice: { ...mary, name: 'Maria' } }])
  })

  it('casting one line, one character and one lane line are one op each', () => {
    expect(roundTrip({ ...base, castAssignments: { ...base.castAssignments, c2: 'narrator' } })).toEqual([
      { op: 'entry.put', map: 'castAssignments', key: 'c2', value: 'narrator' },
    ])
    expect(roundTrip({ ...base, castAssignments: { ...base.castAssignments, 'character:PETER': 'narrator' } })).toEqual([
      { op: 'entry.put', map: 'castAssignments', key: 'character:PETER', value: 'narrator' },
    ])
    expect(roundTrip({ ...base, laneCastAssignments: { es: { c1: 'v-mary', c2: 'narrator' } } })).toEqual([
      { op: 'entry.put', map: 'laneCastAssignments', lane: 'es', key: 'c2', value: 'narrator' },
    ])
  })

  it('says a delete, a new voice, a reorder and a default, and nothing for no change', () => {
    expect(diffTtsSettings(base, base)).toEqual([])
    expect(diffTtsSettings(base, JSON.parse(JSON.stringify(base)))).toEqual([])
    const peter = { id: 'v-peter', name: 'Peter' }
    expect(roundTrip({ ...base, voices: [peter, narrator] })).toEqual([
      { op: 'voice.delete', id: 'v-mary' },
      { op: 'voice.put', voice: peter },
      { op: 'voices.order', ids: ['v-peter', 'narrator'] },
    ])
    // Adding at the end is not a reorder.
    expect(roundTrip({ ...base, voices: [narrator, mary, peter] })).toEqual([{ op: 'voice.put', voice: peter }])
    expect(roundTrip({ ...base, defaultVoiceId: 'v-mary', laneDefaultVoiceId: { es: 'narrator', de: 'v-mary' } })).toEqual([
      { op: 'doc.set', key: 'defaultVoiceId', value: 'v-mary' },
      { op: 'doc.set', key: 'laneDefaultVoiceId', sub: 'es', value: 'narrator' },
      { op: 'doc.set', key: 'laneDefaultVoiceId', sub: 'de', value: 'v-mary' },
    ])
    const { lineDelivery: _gone, ...without } = base
    expect(diffTtsSettings(base, { ...without, lineDelivery: {} })).toEqual([
      { op: 'entry.delete', map: 'lineDelivery', key: 'c1' },
    ])
  })

  it('never sends the Gemini key, which stays on the device', () => {
    expect(diffTtsSettings({ ...base, apiKey: 'old' }, { ...base, apiKey: 'new' })).toEqual([])
    expect(diffTtsSettings(base, { ...base, apiKey: 'new' })).toEqual([])
  })
})

describe('ttsOpsCover', () => {
  const covered = (before: unknown, after: unknown) => ttsOpsCover(before, after, diffTtsSettings(before, after))

  it('is true for the edits the app makes', () => {
    expect(covered(base, { ...base, voices: [narrator, { ...mary, name: 'Maria' }] })).toBe(true)
    expect(covered(base, { ...base, castAssignments: { c1: 'narrator' } })).toBe(true)
    expect(covered(undefined, { voices: [narrator], castAssignments: { c1: 'narrator' } })).toBe(true)
    // The order of keys is not data, and a key set to `undefined` is not sent.
    expect(covered(base, { defaultVoiceId: 'v-mary', ...base, defaultVoiceId2: undefined })).toBe(true)
    // A changed device-local key is nothing to send, so nothing is uncovered.
    expect(covered({ ...base, apiKey: 'a' }, { ...base, apiKey: 'b' })).toBe(true)
  })

  it('is false for an edit no op can name, so the whole value is saved instead', () => {
    // A voice that has no id.
    expect(covered(base, { ...base, voices: [narrator, mary, { name: 'no id' }] })).toBe(false)
    // An entry that is not a voice id.
    expect(covered(base, { ...base, castAssignments: { ...base.castAssignments, c7: 42 } })).toBe(false)
    // A second voice with a taken id.
    expect(covered(base, { ...base, voices: [narrator, mary, { id: 'v-mary', name: 'Twin' }] })).toBe(false)
    // A map that was added, or removed, while empty.
    expect(covered(base, { ...base, characterResolutions: {} })).toBe(false)
    const { lineDelivery: _gone, ...without } = base
    expect(covered(base, without)).toBe(false)
    // And ops that are simply not the edit.
    expect(ttsOpsCover(base, { ...base, provider: 'gemini' }, [])).toBe(false)
  })
})
