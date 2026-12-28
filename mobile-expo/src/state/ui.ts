// What several screens share about the open file, kept outside the data layer: the open file and chapter, the
// ticked lines while selecting, the card outlined while its ⋯ sheet is open, and a line to bring into view.
// Logic as the NitroUI app's UiStore (app/state.tsx); the toast is HeroUI's (components/toast.ts).

export type UiState = {
  fileId: string
  chapterId: string
  /** Ticked lines while selecting; undefined when not selecting. */
  selection?: ReadonlySet<string>
  /** The card half outlined while its ⋯ sheet is open. */
  focus?: { lineId: string; half: 'source' | 'target' }
  /** A line to bring into view (after Search, Next unfinished, or the editor's Done). */
  reveal?: { lineId: string; nonce: number }
}

export class UiStore {
  private state: UiState = { fileId: '', chapterId: '' }
  private listeners = new Set<() => void>()

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }

  get = () => this.state

  set(patch: Partial<UiState>) {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l()
  }

  startSelecting(first?: string) {
    this.set({ selection: new Set(first ? [first] : []) })
  }

  toggleTick(lineId: string) {
    const next = new Set(this.state.selection ?? [])
    if (next.has(lineId)) next.delete(lineId)
    else next.add(lineId)
    this.set({ selection: next })
  }

  tickAll(lineIds: string[]) {
    this.set({ selection: new Set(lineIds) })
  }

  stopSelecting() {
    this.set({ selection: undefined })
  }

  reveal(lineId: string) {
    this.set({ reveal: { lineId, nonce: Date.now() } })
  }
}
