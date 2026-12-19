// Importing recordings (data/importAudio.ts): each file finds its line by its name, says how, and two on one line
// ask which one plays.

import { describe, expect, test } from 'bun:test'
import { clashes, matchRecordings, type RecLine } from '../src/data/importAudio'

const ruth: RecLine[] = [8, 9, 10].map((v) => ({ id: `rut|RUT 1:${v}`, chapter: 1, verse: v, label: `Ruth 1:${v}` }))
const two: RecLine[] = [...ruth, { id: 'rut|RUT 2:1', chapter: 2, verse: 1, label: 'Ruth 2:1' }]

describe('matching recordings to lines', () => {
  test('chapter and verse in the name, in the shapes people use', () => {
    const m = matchRecordings(['Ruth 1-8.mp3', 'RUT_01_09.wav', 'Ruth 1-10.m4a', 'Prayer for the week.mp3'], two)
    expect(m.map((x) => x.lineId)).toEqual(['rut|RUT 1:8', 'rut|RUT 1:9', 'rut|RUT 1:10', undefined])
    expect(m.map((x) => x.how)).toEqual(['name', 'name', 'name', 'none'])
  })

  test('a lone number is the verse of the only chapter', () => {
    const m = matchRecordings(['verse 9.m4a', '10.mp3'], ruth)
    expect(m.map((x) => x.lineId)).toEqual(['rut|RUT 1:9', 'rut|RUT 1:10'])
    expect(m[0]!.how).toBe('number')
  })

  test('“take 2” is another take of the same line; the plain one plays', () => {
    const m = matchRecordings(['Ruth 1-9 take 2.mp3', 'Ruth 1-9.mp3'], ruth)
    expect(m.map((x) => x.lineId)).toEqual(['rut|RUT 1:9', 'rut|RUT 1:9'])
    expect(m[0]!.takeNo).toBe(2)
    expect(clashes(m)).toEqual([{ lineId: 'rut|RUT 1:9', items: [0, 1], plays: 1 }])
  })
})
