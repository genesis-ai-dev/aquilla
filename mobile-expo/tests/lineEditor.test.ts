// The line editor's rules (src/components/editor/lineEditor.ts), from the independent review of Dec 14:
//   - type, then ⋯ → Validate: the held 400 ms save landed after the validation and wiped it;
//   - Restore this version was overwritten by the next keystroke (the editor kept its own stale words);
//   - someone else holding the line could be bypassed (Draft, Words that fit, the suggestion, Line break);
//   - the lock never lifted once it was on.

import { describe, expect, test } from 'bun:test'
import { LineEditor, SAVE_DELAY_MS } from '../src/components/editor/lineEditor'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { SampleTransport } from '../src/data/transport'

function setup() {
  const data = makeSampleProject(1_000_000)
  const transport = new SampleTransport(data, { latencyMs: 1 })
  const store = new ProjectStore(data, SAMPLE_ME, transport, new MemoryStorage())
  return { store }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const LINE = 'ps1.6' // translated, not validated

describe('line editor', () => {
  test('type, then ⋯ → Validate: the validation survives the held save', async () => {
    const { store } = setup()
    const ed = new LineEditor(store, LINE)
    ed.open()
    expect(ed.change(`${ed.text} more`)).toBe(true)
    ed.beforeMenu() // the ⋯ sheet opens
    expect(store.validate([LINE]).ok).toBe(true)
    await wait(SAVE_DELAY_MS + 100)
    expect(store.line(LINE)!.validations.some((v) => v.by === SAMPLE_ME)).toBe(true)
    expect(store.line(LINE)!.target.endsWith(' more')).toBe(true)
    ed.close()
  })

  test('Restore this version shows in the editor, and the next keystroke builds on it', async () => {
    const { store } = setup()
    const ed = new LineEditor(store, LINE)
    ed.open()
    const original = ed.text
    ed.change('first wording')
    ed.flush()
    ed.change('second wording')
    ed.beforeMenu()
    const v = store.line(LINE)!.history.find((h) => h.text === original)!
    expect(store.restoreVersion(LINE, v.id).ok).toBe(true)
    expect(ed.refresh()).toBe(true)
    expect(ed.text).toBe(original)
    ed.change(`${ed.text}!`)
    ed.flush()
    expect(store.line(LINE)!.target).toBe(`${original}!`)
    ed.close()
  })

  test('its own saves are not taken for an outside change', () => {
    const { store } = setup()
    const ed = new LineEditor(store, LINE)
    ed.open()
    ed.change('mine')
    ed.flush()
    expect(ed.refresh()).toBe(false)
    expect(ed.text).toBe('mine')
    ed.close()
  })

  test('a live change from someone else shows when nothing is waiting to save', () => {
    const { store } = setup()
    const ed = new LineEditor(store, LINE)
    ed.open()
    // another path changes the line (the card's swipe, Use mine, a live row): the store has new words
    store.editTarget(LINE, 'from outside')
    expect(ed.refresh()).toBe(true)
    expect(ed.text).toBe('from outside')
    ed.close()
  })

  test('someone else holding the line blocks every change', async () => {
    const { store } = setup()
    store.setOthersEditing({ [LINE]: 'anna' })
    const ed = new LineEditor(store, LINE)
    ed.open()
    const before = store.line(LINE)!.target
    expect(ed.locked).toBe(true)
    expect(ed.canEdit).toBe(false)
    expect(ed.canDraft).toBe(false)
    expect(ed.change(`${before} chip`)).toBe(false) // Words that fit, the suggestion, Line break all call change()
    await wait(SAVE_DELAY_MS + 50)
    expect(store.line(LINE)!.target).toBe(before)
    ed.close()
  })

  test('the lock lifts when they let go, and the editor then holds the line', () => {
    const { store } = setup()
    const claims: string[] = []
    const begin = store.beginEdit.bind(store)
    store.beginEdit = (id: string) => {
      claims.push(id)
      return begin(id)
    }
    store.setOthersEditing({ [LINE]: 'anna' })
    const ed = new LineEditor(store, LINE)
    ed.open()
    expect(ed.canEdit).toBe(false)
    store.setOthersEditing({})
    ed.refresh()
    expect(ed.canEdit).toBe(true)
    expect(claims).toEqual([LINE, LINE])
    // no more claims once held
    ed.refresh()
    expect(claims.length).toBe(2)
    expect(ed.change('now mine')).toBe(true)
    ed.close()
  })

  test('moving to another line saves the one left', () => {
    const { store } = setup()
    const ed = new LineEditor(store, LINE)
    ed.open()
    ed.change('left behind')
    ed.moveTo('ps1.5')
    expect(store.line(LINE)!.target).toBe('left behind')
    expect(ed.text).toBe(store.line('ps1.5')!.target)
    ed.close()
  })
})
