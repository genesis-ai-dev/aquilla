// Dec 12 phone notes (lane A): the dock's short chapter name, the editor's line reference, and the own-work rules
// reading "absent = allowed" as the server does.
import { describe, expect, test } from 'bun:test'
import { shortChapterName, titleRef, type Chapter, type Line } from '../src/data/types'
import { rulesFrom } from '../src/data/httpServer'

const chapter = (title: string) => ({ id: 'c', fileId: 'f', number: 1, title }) as unknown as Chapter
const verse = (n: number) => ({ id: 'l', chapterId: 'c', kind: 'verse', verse: n }) as unknown as Line

describe('short names (the dock and the editor bar)', () => {
  test('a scripture chapter keeps its name', () => {
    expect(shortChapterName('Mark 1')).toBe('Mark 1')
    expect(titleRef(chapter('Mark 1'), verse(4))).toBe('Mark 1:4')
  })
  test('an episode keeps the numbers of its parts', () => {
    expect(shortChapterName('Season 1 · Episode 7')).toBe('S1 · E7')
  })
  test('a long name with no numbered parts stays whole (the caller lets it shrink)', () => {
    expect(shortChapterName('I Will Not Worry - Psalm 23')).toBe('I Will Not Worry - Psalm 23')
  })
  test('a long book name keeps its reference', () => {
    expect(titleRef(chapter('1 Thessalonians 3'), verse(4))).toBe('1 Thessalonians 3:4')
    expect(shortChapterName('Song of Solomon 2')).toBe('Song of Solomon 2')
  })
  test('a long chapter name gives the line its number, not "Season 1 · Ep…:4"', () => {
    expect(titleRef(chapter('Season 1 · Episode 1'), verse(4))).toBe('Line 4')
  })
})

describe('own-work rules: absent means allowed', () => {
  test('a project that never set the audio rule lets people approve their own recordings', () => {
    const r = rulesFrom({}, {})
    expect(r.audio.allowSelf).toBe(true)
    expect(r.policy.allowSelfValidation).toBeUndefined()
  })
  test('an explicit false is kept', () => {
    const r = rulesFrom({}, { allowSelfValidationAudio: false, allowSelfValidation: false })
    expect(r.audio.allowSelf).toBe(false)
    expect(r.policy.allowSelfValidation).toBe(false)
  })
})
