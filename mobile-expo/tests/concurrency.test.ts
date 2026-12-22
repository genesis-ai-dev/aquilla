// Two people, one line (Dec 14 meeting: Sam and Keean edited the same line on two phones and edits were lost).
// Two phones against a fake sync worker that keeps the real one's rules (helpers/fakeSync.ts: head compare-and-swap,
// stale siblings, votes pinned to an edit, event.applied with rows, focus locks). What must hold, as on the website:
//   - the first edit to reach the server wins; the later one made over the same words is never silently dropped:
//     its phone shows "someone else changed this" with its words kept (and in the line's one history);
//   - nobody's edit silently replaces an edit they never saw, live or offline;
//   - an edit made after seeing the other's is not a conflict;
//   - a validation of words that changed under it isn't sent as if it were of the new words;
//   - "X is editing this line" and the hold on the line the editor has open.

import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { FakeSync, restoreNet } from './helpers/fakeSync'
import { phone, until, type Phone } from './helpers/phone'
import { memoryDb } from './helpers/memoryDb'

const VERSES = [
  { cellId: 'OBA 1:1', source: 'The vision of Obadiah.', target: 'Visión de Abdías.', by: 'carol' },
  { cellId: 'OBA 1:2', source: 'Behold, I will make you small.', target: 'Mira, te haré pequeño.', by: 'carol' },
  { cellId: 'OBA 1:3', source: 'The pride of your heart.', target: '', by: 'carol' },
]

afterAll(restoreNet)

let open: Phone[] = []
afterEach(() => {
  for (const p of open) p.close()
  open = []
})

function two(opts: { live?: boolean } = {}) {
  const fake = new FakeSync('bible-es', 'file-oba', VERSES).install()
  const dev = phone(fake, 'dev', opts)
  const alice = phone(fake, 'alice', opts)
  open.push(dev, alice)
  return { fake, dev, alice }
}

const L = 'file-oba|OBA 1:1'

describe('two phones edit the same line', () => {
  test('offline, both edit the same words; the first to send wins, the second keeps its words with a note', async () => {
    const { fake, dev, alice } = two({ live: false })
    expect(dev.store.editTarget(L, 'Visión de Abdías (dev).').ok).toBe(true)
    expect(alice.store.editTarget(L, 'Visión de Abdías (alice).').ok).toBe(true)
    await dev.store.syncNow()
    await alice.store.syncNow()

    // The server kept dev's; alice's reached it and was logged as stale (in the event log, not lost)
    expect(fake.target('OBA 1:1')?.value).toBe('Visión de Abdías (dev).')
    expect(fake.log.filter((e) => e.cellId === 'OBA 1:1').map((e) => [e.author, e.outcome])).toEqual([
      ['dev', 'applied'],
      ['alice', 'stale'],
    ])
    // Alice's phone shows the winner, says so, and keeps her words on the line and in its one history
    const line = alice.store.line(L)!
    expect(line.target).toBe('Visión de Abdías (dev).')
    expect(line.conflict).toMatchObject({ kind: 'text', mine: 'Visión de Abdías (alice).', by: 'dev' })
    expect(line.history.map((h) => [h.author, h.text, !!h.lost])).toEqual([
      ['dev', 'Visión de Abdías (dev).', false],
      ['alice', 'Visión de Abdías (alice).', true],
      ['carol', 'Visión de Abdías.', false],
    ])
    expect(alice.notices.some((n) => /dev changed .* at the same moment/.test(n))).toBe(true)
    expect(alice.store.waitingCount).toBe(0)
    expect(alice.store.conflicts().map((l) => l.id)).toEqual([L])

    // "Use mine": her words go on top of his (he can see both in the history), and the note goes
    expect(alice.store.useMyVersion(L).ok).toBe(true)
    await alice.store.syncNow()
    expect(fake.target('OBA 1:1')?.value).toBe('Visión de Abdías (alice).')
    expect(alice.store.line(L)!.conflict).toBeUndefined()
    await dev.store.syncNow()
    expect(dev.store.line(L)!.target).toBe('Visión de Abdías (alice).')
    expect(dev.store.line(L)!.remoteChange?.by).toBe('alice')
  })

  test('live: the other phone’s edit lands while mine waits to send; mine is not lost and does not overwrite theirs', async () => {
    const { fake, dev, alice } = two()
    await until(() => dev.live.isOpen && alice.live.isOpen, 2000, 'sockets')
    dev.store.editTarget(L, 'Dev first.')
    // Alice types before dev's edit reaches her (her send waits 0.7 s after typing)
    alice.store.editTarget(L, 'Alice second.')
    await until(() => fake.log.length >= 2, 3000, 'both sends')
    await until(() => !!alice.store.line(L)!.conflict, 3000, 'alice’s conflict')
    expect(fake.target('OBA 1:1')?.value).toBe('Dev first.')
    expect(alice.store.line(L)!.target).toBe('Dev first.')
    expect(alice.store.line(L)!.conflict?.mine).toBe('Alice second.')
    // Dev's phone never shows alice's lost words as the line, and has nothing waiting
    await until(() => dev.store.waitingCount === 0, 3000, 'dev sent')
    expect(dev.store.line(L)!.target).toBe('Dev first.')
    expect(dev.store.line(L)!.conflict).toBeUndefined()
  })

  test('an edit made after seeing the other’s edit is not a conflict (no false alarms)', async () => {
    const { fake, dev, alice } = two()
    await until(() => dev.live.isOpen && alice.live.isOpen, 2000, 'sockets')
    dev.store.editTarget(L, 'Dev’s words.')
    await until(() => alice.store.line(L)!.target === 'Dev’s words.', 3000, 'dev’s edit on alice’s phone')
    alice.store.editTarget(L, 'Dev’s words, improved by alice.')
    await until(() => fake.target('OBA 1:1')?.value === 'Dev’s words, improved by alice.', 3000, 'alice’s edit on the server')
    expect(alice.store.line(L)!.conflict).toBeUndefined()
    expect(fake.log.every((e) => e.outcome === 'applied')).toBe(true)
    await until(() => dev.store.line(L)!.target === 'Dev’s words, improved by alice.', 3000, 'alice’s edit on dev’s phone')
  })

  test('the editor opened on the old words: a save after the other’s edit landed is a conflict, not an overwrite', async () => {
    const { fake, dev, alice } = two()
    await until(() => dev.live.isOpen && alice.live.isOpen, 2000, 'sockets')
    alice.store.beginEdit(L)
    // Dev edits it anyway (dev's phone hadn't heard about alice's hold yet)
    dev.store.editTarget(L, 'Dev changed it.')
    await until(() => alice.store.line(L)!.target === 'Dev changed it.', 3000, 'dev’s edit on alice’s phone')
    // Alice's editor still has what she typed over the old words; Done
    alice.store.editTarget(L, 'Alice typed over the old words.')
    alice.store.endEdit(L)
    await until(() => !!alice.store.line(L)!.conflict, 3000, 'alice’s conflict')
    expect(fake.target('OBA 1:1')?.value).toBe('Dev changed it.')
    expect(alice.store.line(L)!.conflict?.mine).toBe('Alice typed over the old words.')
  })

  test('after my edit goes in, the editor still open builds on it (typing on is not a conflict)', async () => {
    const { fake, dev } = two()
    await until(() => dev.live.isOpen, 2000, 'socket')
    dev.store.beginEdit(L)
    dev.store.editTarget(L, 'One.')
    await until(() => fake.target('OBA 1:1')?.value === 'One.', 3000, 'first save')
    dev.store.editTarget(L, 'One. Two.')
    await until(() => fake.target('OBA 1:1')?.value === 'One. Two.', 3000, 'second save')
    expect(dev.store.line(L)!.conflict).toBeUndefined()
    expect(fake.log.every((e) => e.outcome === 'applied')).toBe(true)
  })

  test('my validation of words that changed before it was sent is not sent; the line says to check again', async () => {
    const { fake, dev, alice } = two()
    await until(() => dev.live.isOpen && alice.live.isOpen, 2000, 'sockets')
    // Alice is on a weak signal: her validation waits on the phone
    alice.transport.setOnline(false)
    expect(alice.store.validate([L]).ok).toBe(true)
    dev.store.editTarget(L, 'New words from dev.')
    await until(() => fake.target('OBA 1:1')?.value === 'New words from dev.', 3000, 'dev’s edit')
    // Alice's phone hears of dev's edit (the rows land) while her validation still waits
    alice.store.applyLive('file-oba', fake.rows(fake.cells.get('OBA 1:1')!), 'dev')
    expect(alice.store.line(L)!.remoteChange?.by).toBe('dev')
    alice.transport.setOnline(true)
    await alice.store.syncNow()
    expect(fake.log.some((e) => e.author === 'alice' && e.kind === 'cell.validate')).toBe(false)
    expect(fake.validated('OBA 1:1')).toBe(false)
    const line = alice.store.line(L)!
    expect(line.target).toBe('New words from dev.')
    expect(line.validations.some((v) => v.by === 'alice')).toBe(false)
    expect(line.conflict).toMatchObject({ kind: 'validation', by: 'dev' })
    expect(alice.notices.some((n) => /before your validation was sent/.test(n))).toBe(true)
  })

  test('offline: a validation sent after someone else’s edit landed doesn’t count, and the line says so', async () => {
    const { fake, dev, alice } = two({ live: false })
    expect(alice.store.validate([L]).ok).toBe(true)
    dev.store.editTarget(L, 'New words from dev.')
    await dev.store.syncNow()
    await alice.store.syncNow()
    expect(fake.validated('OBA 1:1')).toBe(false)
    const line = alice.store.line(L)!
    expect(line.target).toBe('New words from dev.')
    expect(line.validations.some((v) => v.by === 'alice')).toBe(false)
    expect(line.conflict).toMatchObject({ kind: 'validation', by: 'dev' })
    // Validate again (from the note): now of the new words
    expect(alice.store.useMyVersion(L).ok).toBe(true)
    await alice.store.syncNow()
    expect(fake.validated('OBA 1:1')).toBe(true)
  })

  test('an edit and its validation that win stay validated; the other phone’s stale edit can’t undo the validation', async () => {
    const { fake, dev, alice } = two({ live: false })
    dev.store.editTarget(L, 'Checked words.')
    alice.store.editTarget(L, 'Alice’s other words.')
    await dev.store.syncNow()
    // Carol, a reviewer, validates dev's words on the server
    fake.cells.get('OBA 1:1')!.target!.votes.set('carol', fake.target('OBA 1:1')!.eventId)
    await alice.store.syncNow()
    expect(fake.target('OBA 1:1')?.value).toBe('Checked words.')
    expect(fake.validated('OBA 1:1')).toBe(true)
    expect(alice.store.line(L)!.conflict?.mine).toBe('Alice’s other words.')
  })
})

describe('who is editing', () => {
  test('the other phone shows “dev is editing” while dev’s editor is open, and its editor opens held', async () => {
    const { dev, alice } = two()
    await until(() => dev.live.isOpen && alice.live.isOpen, 2000, 'sockets')
    expect(dev.store.beginEdit(L)).toEqual({})
    await until(() => alice.store.editingBy(L) === 'dev', 2000, 'dev’s hold on alice’s phone')
    expect(alice.store.beginEdit(L)).toEqual({ heldBy: 'dev' })
    // Dev's own hold is never "someone else editing" on dev's phone
    expect(dev.store.editingBy(L)).toBeUndefined()
    dev.store.endEdit(L)
    await until(() => alice.store.editingBy(L) === undefined, 2000, 'released')
  })
})

describe('LiveStore underneath', () => {
  test('the same race with both phones on LiveStore: same outcome, and the conflict survives a restart', async () => {
    const fake = new FakeSync('bible-es', 'file-oba', VERSES).install()
    const local = await memoryDb()
    const dev = phone(fake, 'dev', { live: false, db: local.forProject('dev', 'bible-es') })
    const aliceDb = local.forProject('alice', 'bible-es')
    const alice = phone(fake, 'alice', { live: false, db: aliceDb })
    open.push(dev, alice)
    dev.store.editTarget(L, 'Dev.')
    alice.store.editTarget(L, 'Alice.')
    await dev.store.syncNow()
    await alice.store.syncNow()
    alice.store.flush()
    expect(alice.store.line(L)!.conflict?.mine).toBe('Alice.')
    const reopened = phone(fake, 'alice', { live: false, db: aliceDb })
    open.push(reopened)
    expect(reopened.store.line(L)!.conflict?.mine).toBe('Alice.')
    expect(reopened.store.line(L)!.target).toBe('Dev.')
  })
})
