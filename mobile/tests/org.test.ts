import { expect, test } from 'bun:test'
import { isoTime } from '../src/data/org'

test('Postgres times become ISO the phone can read', () => {
  expect(isoTime('2026-12-09 16:15:31.82784-06')).toBe('2026-12-09T16:15:31.827-06:00')
  expect(Date.parse(isoTime('2026-12-09 16:15:31.82784-06')!)).toBe(Date.parse('2026-12-09T22:15:31.827Z'))
  expect(isoTime('2026-12-09T16:15:31Z')).toBe('2026-12-09T16:15:31Z')
  expect(isoTime('2027-01-08 16:14:24+05:30')).toBe('2027-01-08T16:14:24+05:30')
  expect(isoTime(null)).toBe(null)
})
