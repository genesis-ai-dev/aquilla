// q308 (Sam, Dec 17): a project's files must not show 0% before their numbers are known. The project list carries
// line counts only; the sync worker's per-file counts make them known.

import { describe, expect, test } from 'bun:test'
import { fileFromWire, projectFromWire } from '../src/data/httpServer'
import { numbersState } from '../src/data/server'

describe('progress known only from the real counts', () => {
  const listed = projectFromWire({ id: 'p', orgId: 1, name: 'P', files: [{ id: 'f', name: 'Mark.usfm', cellCount: 40 }] } as Parameters<typeof projectFromWire>[0])

  test('the project list’s files are not counted yet', () => {
    expect(listed.files[0]!.counted).toBe(false)
    expect(numbersState(listed.files, false)).toBe('loading')
  })
  test('a failed ask says so instead of a skeleton for ever', () => {
    expect(numbersState(listed.files, true)).toBe('failed')
  })
  test('the sync worker’s counts are known, even at 0', () => {
    const counted = fileFromWire({ fileId: 'f', name: 'Mark.usfm', cellCount: 40, approvedCount: 0, filledCount: 0 } as Parameters<typeof fileFromWire>[0])
    expect(counted.counted).toBeUndefined()
    expect(numbersState([counted], false)).toBe('known')
  })
  test('a project with no files has nothing to wait for', () => {
    expect(numbersState([], false)).toBe('known')
  })
})
