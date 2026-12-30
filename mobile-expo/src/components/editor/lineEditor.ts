// The line editor's rules, without React, so the tests can drive them (src/app/editor/[lineId].tsx draws them).
//   - Typing saves 400 ms after the last key. Anything that acts on the line from outside the text box (the ⋯ sheet,
//     moving to another line, Draft, Undo, closing) saves the held words FIRST, so a validation or a restore made
//     there is never wiped by a save that lands after it.
//   - The words shown follow the store: when the line's translation changes from outside the editor (Restore this
//     version, someone else's live change, Use mine), the editor shows the new words. `lastWritten` is what the editor
//     itself last saved or showed, so its own saves aren't mistaken for an outside change.
//   - Someone else's edit winning over mine (a conflict note appears): a keystroke still held is dropped, so it can't
//     be saved over the winner; the line, the list and the editor all show the winning words with the note.
//   - Someone else holding the line locks it: every way of changing the words (typing, Words that fit, the grey
//     suggestion, Draft, Line break, Undo) goes through `canEdit`, which includes the lock, and `change()` refuses
//     when it is false. The lock is read from the store each time, so it lifts when they let go, and the editor
//     then claims the line itself.

import type { Action } from '../../data/permissions'

export const SAVE_DELAY_MS = 400

/** The part of the project store the editor uses. */
export interface EditorStore {
  line(lineId: string): { target: string; source: string; conflict?: { at: number } } | undefined
  can(action: Action): boolean
  editingBy(lineId: string): string | undefined
  beginEdit(lineId: string): { heldBy?: string }
  endEdit(lineId?: string): void
  editTarget(lineId: string, text: string): unknown
  editSource(lineId: string, text: string): unknown
}

export type Timers = {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

export class LineEditor {
  /** The translation as shown in the box. */
  text = ''
  /** The source as shown, when editing the source. */
  sourceText = ''
  /** What the editor last saved to, or read from, the store, per half: its own saves aren't an outside change. */
  private lastWritten = { target: '', source: '' }
  private pending: { lineId: string; text: string } | undefined
  private pendingSource: { lineId: string; text: string } | undefined
  private timer: unknown
  private wasLocked = false
  /** The conflict note last seen on the line (its time), to notice a new one. */
  private seenConflict: number | undefined
  private opened = false

  constructor(
    private store: EditorStore,
    public lineId: string,
    private isSource = false,
    private timers: Timers = realTimers,
  ) {
    this.readLine()
  }

  /** Someone else holds the line (read fresh every time, so it lifts when they let go). */
  get lockedBy(): string | undefined {
    return this.store.editingBy(this.lineId)
  }

  get locked() {
    return this.lockedBy !== undefined
  }

  /** May the translation be changed here right now: the role allows it, it isn't the source, and nobody holds it. */
  get canEdit() {
    return this.store.can('editTranslation') && !this.isSource && !this.locked
  }

  get canEditSource() {
    return this.isSource && this.store.can('editSource') && !this.locked
  }

  get canDraft() {
    return this.canEdit && this.store.can('draftAI')
  }

  /** The editor opened (or moved to this line): hold it, unless someone else does. */
  open() {
    this.opened = true
    const { heldBy } = this.store.beginEdit(this.lineId)
    this.wasLocked = heldBy !== undefined
  }

  close() {
    this.flush()
    if (this.opened) this.store.endEdit(this.lineId)
    this.opened = false
  }

  /** Another line, from ‹ › or Return: saves this one, lets it go, and holds the next. */
  moveTo(lineId: string, isSource = false) {
    this.close()
    this.lineId = lineId
    this.isSource = isSource
    this.readLine()
    this.open()
  }

  private readLine() {
    const l = this.store.line(this.lineId)
    this.text = l?.target ?? ''
    this.sourceText = l?.source ?? ''
    this.lastWritten = { target: this.text, source: this.sourceText }
    this.seenConflict = l?.conflict?.at
  }

  /**
   * Called on every render (the store changed): picks up an outside change to the words and the lock lifting.
   * Returns true when the words shown changed.
   */
  refresh(): boolean {
    let changed = false
    const l = this.store.line(this.lineId)
    if (l) {
      // Someone else's edit won over mine (the note shows my words): a keystroke still held would be saved on top of
      // theirs and silently replace them, so it is dropped and the editor shows the winner, as the list does
      const conflictAt = l.conflict?.at
      if (conflictAt !== undefined && conflictAt !== this.seenConflict) {
        if (this.timer !== undefined) this.timers.clear(this.timer)
        this.timer = undefined
        this.pending = undefined
      }
      this.seenConflict = conflictAt
      // Words the person is still typing (not saved yet) win; they save over whatever arrived
      if (!this.pending && l.target !== this.lastWritten.target) {
        this.text = l.target
        this.lastWritten.target = l.target
        changed = true
      }
      if (!this.pendingSource && l.source !== this.lastWritten.source) {
        this.sourceText = l.source
        this.lastWritten.source = l.source
        changed = true
      }
    }
    const locked = this.locked
    if (this.opened && this.wasLocked && !locked) {
      // They let go: hold it myself, opening on the words as they are now
      this.store.beginEdit(this.lineId)
    }
    this.wasLocked = locked
    return changed
  }

  /** Typed words (and Words that fit, the suggestion, Line break): refused while the line can't be edited here. */
  change(value: string): boolean {
    if (!this.canEdit) return false
    this.text = value
    this.pending = { lineId: this.lineId, text: value }
    this.schedule()
    return true
  }

  changeSource(value: string): boolean {
    if (!this.canEditSource) return false
    this.sourceText = value
    this.pendingSource = { lineId: this.lineId, text: value }
    this.schedule()
    return true
  }

  private schedule() {
    if (this.timer !== undefined) this.timers.clear(this.timer)
    this.timer = this.timers.set(() => this.flush(), SAVE_DELAY_MS)
  }

  /** Saves what is held now. */
  flush() {
    // a conflict that landed since the last render drops a held keystroke before it can be saved
    this.refresh()
    if (this.timer !== undefined) this.timers.clear(this.timer)
    this.timer = undefined
    const t = this.pending
    const s = this.pendingSource
    this.pending = undefined
    this.pendingSource = undefined
    if (s) {
      this.store.editSource(s.lineId, s.text)
      if (s.lineId === this.lineId) this.lastWritten.source = s.text
    }
    if (t) {
      this.store.editTarget(t.lineId, t.text)
      if (t.lineId === this.lineId) this.lastWritten.target = t.text
    }
    // A refused save (read only) leaves the store as it was: show that
    this.refresh()
  }

  /** The ⋯ sheet is opening: anything done there acts on the saved words. */
  beforeMenu() {
    this.flush()
  }

  get hasUnsaved() {
    return this.pending !== undefined || this.pendingSource !== undefined
  }
}
