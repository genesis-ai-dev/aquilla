// After a conflict (Dec 14): someone else's edit won, the editor showed the note, but the line list kept showing my
// losing words until the line was reopened. The line (what the list draws) must show the winning words, with the note.

import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { LineEditor } from '../src/components/editor/lineEditor'
import { FakeSync, restoreNet } from './helpers/fakeSync'
import { phone, until, type Phone } from './helpers/phone'

const VERSES = [
  { cellId: 'OBA 1:1', source: 'The vision of Obadiah.', target: 'Visión de Abdías.', by: 'carol' },
  { cellId: 'OBA 1:2', source: 'Behold, I will make you small.', target: 'Mira.', by: 'carol' },
]
const L = 'file-oba|OBA 1:1'
afterAll(restoreNet)
let open: Phone[] = []
afterEach(() => {
  for (const p of open) p.close()
  open = []
})

describe('the line after a conflict', () => {
  test('typing on after the losing save: the line ends on the winner, with the note', async () => {
    const fake = new FakeSync('bible-es', 'file-oba', VERSES).install()
    const dev = phone(fake, 'dev')
    const alice = phone(fake, 'alice')
    open.push(dev, alice)
    await until(() => dev.live.isOpen && alice.live.isOpen, 2000, 'sockets')
    const ed = new LineEditor(alice.store, L)
    ed.open()
    ed.change('Alice one.')
    // dev's edit reaches the server first
    dev.store.editTarget(L, 'Dev wins.')
    await until(() => fake.target('OBA 1:1')?.value === 'Dev wins.', 3000, 'dev on the server')
    ed.flush()
    // alice keeps typing while hers is on its way
    ed.change('Alice one, two.')
    ed.flush()
    await until(() => !!alice.store.line(L)!.conflict && alice.store.waitingCount === 0, 5000, 'alice’s conflict settles')
    ed.refresh()
    expect(fake.target('OBA 1:1')?.value).toBe('Dev wins.')
    expect(alice.store.line(L)!.target).toBe('Dev wins.')
    expect(alice.store.line(L)!.conflict?.mine).toBe('Alice one, two.')
    expect(ed.text).toBe('Dev wins.')
    ed.close()
  })

  test('a keystroke still held when the conflict lands doesn’t write over the winner', async () => {
    const fake = new FakeSync('bible-es', 'file-oba', VERSES).install()
    const dev = phone(fake, 'dev')
    const alice = phone(fake, 'alice')
    open.push(dev, alice)
    await until(() => dev.live.isOpen && alice.live.isOpen, 2000, 'sockets')
    // the editor's 400 ms timer never fires here: only flush() saves
    const ed = new LineEditor(alice.store, L, false, { set: () => 0, clear: () => {} })
    ed.open()
    dev.store.editTarget(L, 'Dev wins.')
    await until(() => fake.target('OBA 1:1')?.value === 'Dev wins.', 3000, 'dev on the server')
    ed.change('Alice one.')
    ed.flush()
    ed.change('Alice one, held') // not saved yet when the conflict lands
    await until(() => !!alice.store.line(L)!.conflict, 5000, 'alice’s conflict')
    ed.refresh()
    ed.close()
    await until(() => alice.store.waitingCount === 0, 3000, 'nothing waiting')
    await new Promise((r) => setTimeout(r, 300))
    expect(fake.target('OBA 1:1')?.value).toBe('Dev wins.')
    expect(alice.store.line(L)!.target).toBe('Dev wins.')
    expect(alice.store.line(L)!.conflict).toBeDefined()
  })
})
