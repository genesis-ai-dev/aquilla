// AQU-1943 — the TTS settings ceiling. The numbers are the contract (both
// workers and the SPA refuse by them), so they are asserted at the boundary,
// not near it.
import { describe, it, expect } from 'vitest'
import {
  MAX_TTS_CAST_ASSIGNMENTS,
  MAX_TTS_LINE_ENTRIES,
  MAX_TTS_SETTINGS_BYTES,
  MAX_TTS_VOICES,
  measureTtsSettings,
  ttsSettingsCapProblem,
  ttsSettingsGrowthProblem,
} from './tts-settings-caps'

const voices = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `v${i}`, name: `Voice ${i}` }))

const assignments = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`c${i}`, 'v0']))

describe('ttsSettingsCapProblem', () => {
  it('passes a library at exactly the cap and refuses the next voice', () => {
    expect(ttsSettingsCapProblem({ voices: voices(MAX_TTS_VOICES) })).toBeNull()
    const over = ttsSettingsCapProblem({ voices: voices(MAX_TTS_VOICES + 1) })
    expect(over?.size.voices).toBe(MAX_TTS_VOICES + 1)
    // The message has to carry both numbers: a person who cannot see how far
    // over they are cannot act on the refusal.
    expect(over?.message).toContain(String(MAX_TTS_VOICES))
    expect(over?.message).toContain(String(MAX_TTS_VOICES + 1))
  })

  it('refuses one cast assignment over the cap, by that count', () => {
    // With realistic (uuid) cell ids the serialized-size cap bites long before
    // this one; it is here so a short-id project cannot slip past on bytes.
    const over = ttsSettingsCapProblem({ castAssignments: assignments(MAX_TTS_CAST_ASSIGNMENTS + 1) })
    expect(over?.message).toContain('castAssignments')
    expect(over?.message).toContain(String(MAX_TTS_CAST_ASSIGNMENTS))
    expect(over?.size.assignments).toBe(MAX_TTS_CAST_ASSIGNMENTS + 1)
    expect(ttsSettingsCapProblem({ castAssignments: assignments(10) })).toBeNull()
  })

  it('counts the per-lane casts toward the same assignment cap', () => {
    // AQU-2038 added a cast per target lane. Counting only the project-wide map
    // would leave one lane per language free to carry a full cast each — the
    // multi-megabyte blob this cap exists to refuse.
    const half = Math.ceil(MAX_TTS_CAST_ASSIGNMENTS / 2)
    const split = {
      castAssignments: assignments(half),
      laneCastAssignments: { sm: assignments(half), ar: assignments(2) },
    }
    const over = ttsSettingsCapProblem(split)
    expect(over?.size.assignments).toBe(half * 2 + 2)
    expect(over?.message).toContain(String(MAX_TTS_CAST_ASSIGNMENTS))
    // A real cast, spread over lanes, still fits.
    expect(measureTtsSettings({
      castAssignments: assignments(3),
      laneCastAssignments: { sm: assignments(4), ar: assignments(5) },
    }).assignments).toBe(12)
  })

  it('refuses one byte over the serialized-size cap', () => {
    const padded = { voices: [{ id: 'v0', name: 'x'.repeat(MAX_TTS_SETTINGS_BYTES) }] }
    const over = ttsSettingsCapProblem(padded)
    expect(over?.message).toContain(String(MAX_TTS_SETTINGS_BYTES))
    expect(over?.size.bytes).toBeGreaterThan(MAX_TTS_SETTINGS_BYTES)
  })

  it('measures a multi-byte name by its UTF-8 bytes, not its characters', () => {
    // "é" is two bytes. A cap counted in characters would let a blob 2× the
    // ceiling through for a non-Latin cast.
    const size = measureTtsSettings({ voices: [{ id: 'v0', name: 'é' }] })
    expect(size.bytes).toBe(JSON.stringify({ voices: [{ id: 'v0', name: 'é' }] }).length + 1)
  })

  it('treats an absent or non-object value as empty', () => {
    expect(ttsSettingsCapProblem(undefined)).toBeNull()
    expect(ttsSettingsCapProblem(null)).toBeNull()
    expect(ttsSettingsCapProblem('voices')).toBeNull()
    expect(measureTtsSettings([])).toEqual({ voices: 0, assignments: 0, lineEntries: 0, bytes: 0 })
  })

  it('ignores a voices/castAssignments value of the wrong shape — that is a shape refusal, not a size one', () => {
    expect(measureTtsSettings({ voices: 'many', castAssignments: [] }))
      .toMatchObject({ voices: 0, assignments: 0 })
  })
})

// AQU-2940: the cast and the per-line settings are rows, one per line. They
// no longer count toward the size of the value, which is what locked a
// project with 31,000 cast lines out of saving a voice. Their counts are
// still limited, so a runaway writer is still stopped.
describe('the size limit does not count what is stored as rows (AQU-2940)', () => {
  const cellId = (i: number) => `0193a7c2-0000-7abc-8def-${String(i).padStart(12, '0')}`
  const cast = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [cellId(i), 'v0']))

  it('a 31,000-line cast is over 1 MB as JSON and is not over any limit', () => {
    const value = {
      voices: voices(40),
      castAssignments: cast(31_000),
      laneCastAssignments: { es: cast(2_000) },
      lineDelivery: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [cellId(i), { tags: ['whispers'] }])),
    }
    expect(JSON.stringify(value).length).toBeGreaterThan(MAX_TTS_SETTINGS_BYTES)
    expect(ttsSettingsCapProblem(value)).toBeNull()
    const size = measureTtsSettings(value)
    expect(size.assignments).toBe(33_000)
    expect(size.lineEntries).toBe(500)
    expect(size.bytes).toBeLessThan(10_000)
  })

  it('an entry that cannot be a row stays in the document, and still counts toward its size', () => {
    // A cast value that is not a voice id is kept where it was. If it did not
    // count, the size limit could be walked around with malformed entries.
    const value = { voices: voices(1), castAssignments: { c1: 'v0', c2: { blob: 'x'.repeat(MAX_TTS_SETTINGS_BYTES) } } }
    const over = ttsSettingsCapProblem(value)
    expect(over?.message).toContain(String(MAX_TTS_SETTINGS_BYTES))
    expect(over?.size.assignments).toBe(2)
  })

  it('refuses one per-line entry over its own limit', () => {
    const entries = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`c${i}`, {}]))
    expect(ttsSettingsCapProblem({ lineDelivery: entries(MAX_TTS_LINE_ENTRIES) })).toBeNull()
    const over = ttsSettingsCapProblem({
      lineDelivery: entries(MAX_TTS_LINE_ENTRIES),
      characterResolutions: { 'c1 c2': {} },
    })
    expect(over?.size.lineEntries).toBe(MAX_TTS_LINE_ENTRIES + 1)
    expect(over?.message).toContain(String(MAX_TTS_LINE_ENTRIES))
  })
})

describe('ttsSettingsGrowthProblem: the limit for an edit to one item (AQU-2940)', () => {
  const over = { voices: voices(MAX_TTS_VOICES + 5), castAssignments: { c1: 'v0' } }

  it('refuses an edit that makes an over-limit part larger', () => {
    const grown = { ...over, voices: [...over.voices, { id: 'one-more', name: 'One more' }] }
    const problem = ttsSettingsGrowthProblem(over, grown)
    expect(problem?.message).toContain(String(MAX_TTS_VOICES))
    expect(problem?.size.voices).toBe(MAX_TTS_VOICES + 6)
    // And the edit that first crosses a limit.
    expect(ttsSettingsGrowthProblem({ voices: voices(MAX_TTS_VOICES) }, { voices: voices(MAX_TTS_VOICES + 1) })).not.toBeNull()
  })

  it('lets a project that is already over rename, delete, and edit its other parts', () => {
    const renamed = { ...over, voices: over.voices.map((voice, i) => (i === 3 ? { ...voice, name: 'R' } : voice)) }
    expect(ttsSettingsGrowthProblem(over, renamed)).toBeNull()
    expect(ttsSettingsGrowthProblem(over, { ...over, voices: over.voices.slice(1) })).toBeNull()
    // The cast is under its own limit, so it may grow while the voices are over theirs.
    expect(ttsSettingsGrowthProblem(over, { ...over, castAssignments: { c1: 'v0', c2: 'v1' } })).toBeNull()
  })

  it('is null for an ordinary edit to an ordinary project', () => {
    const before = { voices: voices(3), castAssignments: { c1: 'v0' } }
    expect(ttsSettingsGrowthProblem(before, { ...before, voices: voices(4) })).toBeNull()
    expect(ttsSettingsGrowthProblem(undefined, before)).toBeNull()
  })
})
