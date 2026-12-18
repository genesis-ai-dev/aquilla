// Who is being written in place on a card (q324), for the cards: components/file/InPlace.tsx draws it. Plain
// TypeScript so the tests can drive it.

import type { LineEditing } from '../editor/useLineEditing'

export type InPlaceActions = {
  /** Done: save, close the keyboard, show the card as it was. */
  done(): void
  /** Expand: save, let the line go, and open the full-screen editor on it. */
  expand(): void
  /** Return: the next line, written in place. */
  next(): void
  /** The box grew a line: keep the card above the keyboard. */
  grew(): void
}

/**
 * Who is being written, for the cards. A card listens only to whether it is the one, so typing re-renders that card
 * and not the whole list.
 */
export class InPlaceHub {
  e: LineEditing | undefined
  actions: InPlaceActions | undefined
  private version = 0
  private listeners = new Set<() => void>()
  set(e: LineEditing | undefined, actions: InPlaceActions) {
    this.e = e
    this.actions = actions
    this.version++
    for (const l of this.listeners) l()
  }
  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }
  /** Changes with every keystroke for the line being written; -1 for every other line. */
  snapshot(lineId: string) {
    return this.e && this.e.lineId === lineId ? this.version : -1
  }
  /** Saves what is held now (before a menu acts on the line). */
  flush() {
    this.e?.flush()
  }
}
