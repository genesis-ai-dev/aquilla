// Project settings' pickers (src/components/settings/pick.ts): the deadline's exact day, and "Only these people
// validate / approve".

import { describe, expect, test } from 'bun:test'
import { dayFrom, isoDay, namedChoices, toggleName } from '../src/components/settings/pick'

describe('deadline day', () => {
  test('a picked day is stored as the phone’s own calendar day, not shifted by the time zone', () => {
    expect(isoDay(new Date(2027, 2, 4, 23, 30))).toBe('2027-03-04')
    expect(isoDay(new Date(2027, 0, 1, 0, 5))).toBe('2027-01-01')
  })
  test('a stored day opens the picker on that day; a full ISO time keeps its date part', () => {
    expect(isoDay(dayFrom('2027-03-04'))).toBe('2027-03-04')
    expect(isoDay(dayFrom('2027-03-04T00:00:00.000Z'))).toBe('2027-03-04')
  })
  test('no deadline opens on today', () => {
    expect(isoDay(dayFrom(null))).toBe(isoDay(new Date()))
  })
})

describe('only these people', () => {
  test('members first, then saved names that left the project, no repeats', () => {
    expect(namedChoices(['ana', 'bob'], ['bob', 'zed'])).toEqual(['ana', 'bob', 'zed'])
  })
  test('ticking adds once; unticking removes', () => {
    expect(toggleName(['ana'], 'bob', true)).toEqual(['ana', 'bob'])
    expect(toggleName(['ana', 'bob'], 'bob', true)).toEqual(['ana', 'bob'])
    expect(toggleName(['ana', 'bob'], 'ana', false)).toEqual(['bob'])
  })
})
