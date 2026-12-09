// App-wide state: the project store (data/store.ts) and a small UI store for what several screens share — the
// open chapter, the ticked lines, the card half a sheet was opened from, and the message at the bottom (toast).

import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { makeSampleProject, orrinOldVersion, SAMPLE_ME } from '../data/sample'
import { openDeviceStorage } from '../data/deviceStorage'
import { ProjectStore } from '../data/store'
import { SampleAudioTransport, SampleTransport } from '../data/transport'
import { AudioStore } from '../data/audio'
import { makeSampleAudio } from '../data/sampleAudio'
import { deleteFile, player, recordingsDir } from '../native/audio'
import { ListenQueue, type ListenState } from '../data/listen'

export type Toast = { id: number; text: string; action?: { label: string; run: () => void } }

export type UiState = {
  fileId: string
  chapterId: string
  /** Ticked lines while selecting; undefined when not selecting. */
  selection?: ReadonlySet<string>
  /** The card half outlined in blue while its ⋯ sheet is open. */
  focus?: { lineId: string; half: 'source' | 'target' }
  /** A line to bring into view (after Search, Next unfinished, or the editor's Done). */
  reveal?: { lineId: string; nonce: number }
  /** The card swiped open to show Comment and More. */
  swipedOpen?: string
  toast?: Toast
}

class UiStore {
  private state: UiState
  private listeners = new Set<() => void>()
  private toastTimer: ReturnType<typeof setTimeout> | undefined
  private toastId = 0

  constructor(initial: UiState) {
    this.state = initial
  }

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

  /** Shows a message at the bottom for a few seconds, with an optional action such as Undo. */
  toast(text: string, action?: Toast['action']) {
    this.toastId += 1
    const id = this.toastId
    this.set({ toast: { id, text, action } })
    if (this.toastTimer !== undefined) clearTimeout(this.toastTimer)
    this.toastTimer = setTimeout(() => {
      if (this.state.toast?.id === id) this.set({ toast: undefined })
    }, action ? 5000 : 3200)
  }

  hideToast() {
    this.set({ toast: undefined })
  }

  startSelecting(first?: string) {
    this.set({ selection: new Set(first ? [first] : []), swipedOpen: undefined })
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

const PRETEND_OFFLINE_KEY = 'aquilla.sample.pretendOffline'

export type App = {
  store: ProjectStore
  ui: UiStore
  transport: SampleTransport
  /** Takes, approvals and uploads (data/audio.ts). */
  audio: AudioStore
  /** What Listen and the slim player play (data/listen.ts). */
  listen: ListenQueue
  /** False when the phone's storage couldn't open: work then lasts only until the app closes. */
  isOnDisk: boolean
}

/** The sample project with a pretend server. A real build swaps SampleTransport for the sync API's transport. */
export function createSampleApp(): App {
  const data = makeSampleProject()
  const { storage, isOnDisk } = openDeviceStorage()
  const transport = new SampleTransport(data, { remoteEditLineId: 'ps1.3', bibles: { 'orrin-old': orrinOldVersion(data) } })
  // "Pretend there is no signal" lasts across a restart too, so waiting edits stay waiting until it is switched off
  if (storage.get(PRETEND_OFFLINE_KEY) === '1') transport.setOnline(false)
  transport.onConnectivityChange((isOnline) => (isOnline ? storage.remove(PRETEND_OFFLINE_KEY) : storage.set(PRETEND_OFFLINE_KEY, '1')))
  const store = new ProjectStore(data, SAMPLE_ME, transport, storage)
  const ui = new UiStore({ fileId: 'psalms', chapterId: 'ps1' })
  store.onNotice((text) => ui.toast(text))
  const audio = new AudioStore(makeSampleAudio(recordingsDir()), SAMPLE_ME, () => store.me.role, new SampleAudioTransport(transport), storage, { deleteFile })
  const listen = new ListenQueue(store, audio, player, (text) => ui.toast(text))
  return { store, ui, transport, audio, listen, isOnDisk }
}

const AppContext = createContext<App | undefined>(undefined)

export function AppProvider({ app, children }: { app: App; children: ReactNode }) {
  return <AppContext.Provider value={app}>{children}</AppContext.Provider>
}

export function useApp(): App {
  const app = useContext(AppContext)
  if (!app) throw new Error('useApp outside AppProvider')
  return app
}

/** The project store; the component re-renders whenever the project changes. */
export function useProject(): ProjectStore {
  const { store } = useApp()
  useSyncExternalStore(store.subscribe, store.getRevision)
  return store
}

/** The audio store; the component re-renders whenever takes, approvals or uploads change. */
export function useAudio(): AudioStore {
  const { audio } = useApp()
  useSyncExternalStore(audio.subscribe, audio.getRevision)
  return audio
}

/** Listen's queue; re-renders when the line, mode or Repeat change. */
export function useListen(): [ListenState, ListenQueue] {
  const { listen } = useApp()
  const state = useSyncExternalStore(listen.subscribe, listen.get)
  return [state, listen]
}

export function useUi(): [UiState, UiStore] {
  const { ui } = useApp()
  const state = useSyncExternalStore(ui.subscribe, ui.get)
  return [state, ui]
}

export type { UiStore }
