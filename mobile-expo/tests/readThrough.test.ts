import { describe, expect, test } from 'bun:test'
import { levelsBetween, moveMark, piecesOf, zoomWindow } from '../src/components/readThrough/marks'

describe('Record the chapter marks', () => {
  test('a mark moves 0.1 s and stays 0.2 s from its neighbours', () => {
    expect(moveMark([0, 2, 4, 6], 1, 0.1)).toEqual([0, 2.1, 4, 6])
    expect(moveMark([0, 2, 4, 6], 1, -5)).toEqual([0, 0.2, 4, 6])
    expect(moveMark([0, 2, 4, 6], 2, 5)).toEqual([0, 2, 5.8, 6])
  })

  test('the take start and end never move', () => {
    const b = [0, 2, 4]
    expect(moveMark(b, 0, 1)).toBe(b)
    expect(moveMark(b, 2, 1)).toBe(b)
  })

  test('zoom centres on the mark and stays inside the take', () => {
    expect(zoomWindow(40, 'whole', 10)).toEqual({ start: 0, span: 40 })
    expect(zoomWindow(40, 'x2', 20)).toEqual({ start: 10, span: 20 })
    expect(zoomWindow(40, 'x4', 1)).toEqual({ start: 0, span: 10 })
    expect(zoomWindow(40, 'x4', 39)).toEqual({ start: 30, span: 10 })
  })

  test('levels between two moments', () => {
    const levels = Array.from({ length: 100 }, (_, i) => i)
    expect(levelsBetween(levels, 10, 2, 3)).toEqual(levels.slice(20, 30))
  })

  test('pieces stop at the verses actually reached', () => {
    expect(piecesOf(['a', 'b', 'c'], [0, 3, 7])).toEqual([
      { line: 'a', a: 0, b: 3 },
      { line: 'b', a: 3, b: 7 },
    ])
    expect(piecesOf(['a'], [0, 3, 7])).toEqual([{ line: 'a', a: 0, b: 3 }])
  })
})
