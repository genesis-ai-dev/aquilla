// q324: one card written in place at a time; only that card's snapshot changes while typing.
import { describe, expect, test } from 'bun:test'
import { InPlaceHub, type InPlaceActions } from '../src/components/file/inPlaceHub'
import type { LineEditing } from '../src/components/editor/useLineEditing'

const actions: InPlaceActions = { done() {}, expand() {}, next() {}, grew() {} }
const editing = (lineId: string, flushed: string[] = []) => ({ lineId, flush: () => void flushed.push(lineId) }) as unknown as LineEditing

describe('InPlaceHub', () => {
  test('only the line being written sees changes', () => {
    const hub = new InPlaceHub()
    let calls = 0
    hub.subscribe(() => calls++)
    expect(hub.snapshot('a')).toBe(-1)
    hub.set(editing('a'), actions)
    const first = hub.snapshot('a')
    expect(first).toBeGreaterThanOrEqual(0)
    expect(hub.snapshot('b')).toBe(-1)
    hub.set(editing('a'), actions)
    expect(hub.snapshot('a')).not.toBe(first)
    expect(hub.snapshot('b')).toBe(-1)
    hub.set(undefined, actions)
    expect(hub.snapshot('a')).toBe(-1)
    expect(calls).toBe(3)
  })

  test('flush saves the words held on the card (before a menu acts on the line)', () => {
    const hub = new InPlaceHub()
    const flushed: string[] = []
    hub.flush()
    hub.set(editing('a', flushed), actions)
    hub.flush()
    expect(flushed).toEqual(['a'])
  })

  test('unsubscribe stops notices', () => {
    const hub = new InPlaceHub()
    let calls = 0
    const off = hub.subscribe(() => calls++)
    off()
    hub.set(editing('a'), actions)
    expect(calls).toBe(0)
  })
})
