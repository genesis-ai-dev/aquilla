// App-wide state: the session (session.ts: who is signed in, the lists, the open project's store) and a small UI store for what several screens share — the
// open chapter, the ticked lines, the card half a sheet was opened from, and the message at the bottom (toast).

import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { openDeviceStorage, openPeaksStorage } from '../data/deviceStorage'
import { PeaksCache, peaksCache, setPeaksCache } from '../data/peaks'
import { combineDataSaver, phoneData, type DataSaver } from '../data/dataSaver'
import { fontMode } from '../design/type'
import { themeMode } from '../design/colors'
import { Appearance } from 'nitro-ui-renderer'
import { appVersionCode, canSelfUpdate, downloadUpdate, installUpdate, updateProgress, watchAppState, watchForeground, watchPhoneData } from '../native/phone'
import { setSocketOpener } from '../data/live'
import { openNitroSocket } from '../native/liveSocket'
import { UpdateStore } from '../data/selfUpdate'
import type { ProjectStore } from '../data/store'
import type { AudioStore } from '../data/audio'
import { ListenQueue, type ListenState } from '../data/listen'
import { audio as nativeAudio, clearOrphanRecording, deleteFile, filePeaks, orphanRecording, player, recordingsDir, uploadFile, uploadFilePart } from '../native/audio'
import { setFilePartUploader, setFileSizer, setFileUploader } from '../data/net'
import { PRETEND_OFFLINE_KEY, SessionStore, TEST_UPDATE_URL } from './session'
import { linkAudioPrefs } from './audioPrefs'
import { AdminState, useAdminState } from './admin'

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
  /** A comment being edited in place (its ⋯ → Edit). */
  editingComment?: string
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

export type App = {
  session: SessionStore
  ui: UiStore
  /** People, links, settings and preferences (area 8). */
  admin: AdminState
  /** The open project's takes, approvals and uploads (data/audio.ts). Throws when no project is open. */
  readonly audio: AudioStore
  /** What Listen and the slim player play in the open project (data/listen.ts). Throws when none is open. */
  readonly listen: ListenQueue
  /** Test builds' self-update (data/selfUpdate.ts); isEnabled is false everywhere else. */
  updates: UpdateStore
  /** False when the phone's storage couldn't open: work then lasts only until the app closes. */
  isOnDisk: boolean
  /** The open project's store (one project at a time, q199). Throws when none is open. */
  readonly store: ProjectStore
}

/** The whole app: the signed-in session (real server or the sample) and the open project. */
export function createApp(): App {
  const { storage, isOnDisk } = openDeviceStorage()
  // Waveforms: worked out once and kept on the phone (data/peaks.ts); decoded natively, a few kilobytes at a time
  setPeaksCache(
    new PeaksCache(openPeaksStorage(), {
      decode: (source, bins) => filePeaks(source, bins),
      // Data saver never fetches a recording just to draw it on a metered network (the server's stored copy is
      // still read); on Wi-Fi it does
      mayDownload: () => !holdingBack(),
    }),
  )
  const holdingBack = () => combineDataSaver(session.project?.settings.saveMobileData ?? session.prefs.saveMobileData, phoneData.get()).holdBack
  // The phone's own Data Saver and network, live (Android ConnectivityManager)
  phoneData.set(watchPhoneData((state) => phoneData.set(state)))
  // Takes' files go up through the phone's own streamed upload (Modules/AudioNative)
  setFileUploader(uploadFile)
  // Long takes go up in resumable parts; the real size of a file decides (a take's recorded size can be stale)
  setFilePartUploader(nativeAudio() ? (o) => uploadFilePart(o.url, o.method, o.path, o.offset, o.length, o.contentType, o.authorization) : undefined)
  setFileSizer((path) => nativeAudio()?.fileSize(path) ?? 0)
  // Live: the open project's socket to the sync server (data/live.ts), closed in the background
  setSocketOpener(openNitroSocket)
  const session = new SessionStore(storage, { recordingsDir, deleteFile })
  watchAppState((isFront) => session.setInBackground(!isFront))
  // "Use phone's font" applies from the first screen (sign-in too) and live when it changes
  const applyFont = () => fontMode.set(!!session.prefs.systemFont)
  applyFont()
  session.subscribe(applyFont)
  // Preferences → Theme, from the first screen and live: the app's colours (design/colors.ts useScheme), and the
  // phone's own parts (status bar icons, sheets, keyboard) through NitroUI's Appearance
  const applyTheme = () => {
    const choice = session.prefs.theme
    if (choice === themeMode.get() && themeApplied) return
    themeApplied = true
    themeMode.set(choice)
    try {
      Appearance.setColorScheme(choice === 'system' ? 'auto' : choice)
    } catch {
      // the app's own colours still follow the choice
    }
  }
  let themeApplied = false
  applyTheme()
  session.subscribe(applyTheme)
  // Recordings a killed app left behind come back in their project when it opens
  session.collectOrphans(orphanRecording, clearOrphanRecording)
  // A long stream whose 15-minute token ran out carries on from where it stopped, with a new token
  player.setRefresher((source) => session.audio?.refreshSource(source) ?? Promise.resolve(undefined))
  // Data saver lets go (Wi-Fi, the phone's Data Saver off, the switch off): waveforms that waited are asked for again
  let held = holdingBack()
  const recheckDataSaver = () => {
    const now = holdingBack()
    if (held && !now) peaksCache().retry()
    held = now
  }
  session.subscribe(recheckDataSaver)
  phoneData.subscribe(recheckDataSaver)
  const ui = new UiStore({ fileId: '', chapterId: '' })
  // Test builds only: a newer build on the test page shows as "Update available" in Preferences (data/selfUpdate.ts)
  const updates = new UpdateStore({
    url: TEST_UPDATE_URL,
    canSelfUpdate,
    currentVersion: appVersionCode,
    fetchJson: (url) => fetch(`${url}?t=${Date.now()}`).then((r) => r.json()),
    download: downloadUpdate,
    progress: updateProgress,
    install: installUpdate,
    holdsBack: holdingBack,
  })
  if (updates.isEnabled) {
    void updates.maybeCheck()
    watchForeground(() => {
      // back from Android's "Allow from this source": carry on installing
      const s = updates.get()
      if (s.kind === 'ready' && s.waitingForPermission) updates.install()
      else void updates.maybeCheck()
    })
  }
  const admin = new AdminState(storage, () => session.server, () => session.canReach, () => session.me?.username ?? '')
  let wasOnline = session.canReach
  // "Pretend there is no signal" lasts across a restart in a test build; a build for other people drops it
  session.restorePretendOffline()
  let pretend = session.pretendOffline
  let wired: ProjectStore | undefined
  let listen: ListenQueue | undefined
  let unlinkPrefs: (() => void) | undefined
  session.subscribe(() => {
    if (session.pretendOffline !== pretend) {
      pretend = session.pretendOffline
      if (pretend) storage.set(PRETEND_OFFLINE_KEY, '1')
      else storage.remove(PRETEND_OFFLINE_KEY)
    }
    // Settings and preferences changed offline go out when the connection is back; signing out forgets them
    if (session.canReach !== wasOnline) {
      wasOnline = session.canReach
      if (wasOnline) void admin.flushAll()
      // back online: waveforms that had nothing to give offline are asked for again
      if (wasOnline) peaksCache().retry()
    }
    if (!session.isSignedIn && admin.waitingCount === 0) admin.clear()
    if (!session.project && wired) {
      // The project was closed: its Listen queue stops with it
      wired = undefined
      listen?.close()
      listen = undefined
      unlinkPrefs?.()
      unlinkPrefs = undefined
    }
    if (session.project && session.project !== wired) {
      wired = session.project
      wired.onNotice((text) => ui.toast(text))
      // Listen's queue belongs to the open project's lines and takes; a new project stops the last one's playing
      listen?.close()
      listen = session.audio ? new ListenQueue(wired, session.audio, player, (text) => ui.toast(text)) : undefined
      // The recorder's choices are the person's preferences on every device
      unlinkPrefs?.()
      unlinkPrefs = session.audio ? linkAudioPrefs(session.audio, admin) : undefined
      if (session.isSignedIn) void admin.loadPrefs()
      if (session.recovered > 0) {
        ui.toast(session.recovered === 1 ? 'A recording cut off when the app closed was saved as “Recovered take”.' : `${session.recovered} recordings cut off when the app closed were saved.`)
        session.recovered = 0
      }
    }
  })
  if (session.isSignedIn) void session.refresh()
  // Lists, progress and the Inbox stay fresh while the app is open (a cheap call; skipped offline or signed out)
  setInterval(() => {
    if (session.isSignedIn && session.canReach) void session.refresh()
  }, 120_000)
  return {
    session,
    ui,
    admin,
    updates,
    isOnDisk,
    get store() {
      if (!session.project) throw new Error('No project is open')
      return session.project
    },
    get audio() {
      if (!session.audio) throw new Error('No project is open')
      return session.audio
    },
    get listen() {
      if (!listen || !session.project) throw new Error('No project is open')
      return listen
    },
  }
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

/** The session; the component re-renders whenever it (or the open project) changes. */
export function useSession(): SessionStore {
  const { session } = useApp()
  useSyncExternalStore(session.subscribe, session.getRevision)
  return session
}

/** Test builds' update state; re-renders when it changes. */
export function useUpdates(): UpdateStore {
  const { updates } = useApp()
  useSyncExternalStore(updates.subscribe, updates.getRevision)
  return updates
}

/** Data saver as it stands (data/dataSaver.ts), from the app's switch and the phone; re-renders when the phone's changes.
 *  The phone's value comes from the hook, not phoneData.get() in the body: the React Compiler memoizes this hook on its
 *  inputs, and a module read is not one, so an open screen kept the old answer. */
export function useDataSaver(appOn: boolean): DataSaver {
  const phone = useSyncExternalStore(phoneData.subscribe, phoneData.get)
  return combineDataSaver(appOn, phone)
}

/** The open project's store; the component re-renders whenever the project changes. */
export function useProject(): ProjectStore {
  const { session } = useApp()
  useSyncExternalStore(session.subscribe, session.getRevision)
  if (!session.project) throw new Error('No project is open')
  return session.project
}

/** Area 8's people, links, settings and preferences; re-renders when they change. */
export function useAdmin(): AdminState {
  return useAdminState(useApp().admin)
}

/** The audio store; the component re-renders whenever takes, approvals or uploads change. */
export function useAudio(): AudioStore {
  const { audio } = useApp()
  useSyncExternalStore(audio.subscribe, audio.getRevision)
  return audio
}

/** The open project's audio store when one is open (pages that also show without a project); re-renders on changes. */
export function useOpenAudio(): AudioStore | undefined {
  const { session } = useApp()
  useSyncExternalStore(session.subscribe, session.getRevision)
  const audio = session.audio
  useSyncExternalStore(audio?.subscribe ?? noSubscribe, audio?.getRevision ?? zero)
  return audio
}
const noSubscribe = () => () => {}
const zero = () => 0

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
