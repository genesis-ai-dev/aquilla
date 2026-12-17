// App-wide state for the Expo app: the session (state/session.ts: who is signed in, the lists, the open project),
// kept in the phone's encrypted storage, with the Live socket wired in; the shared UI state of the open file
// (state/ui.ts); and the people, settings and preferences pages' state (state/admin.ts). Screens read them through
// the hooks below, which re-render on every change.
//
// Two preferences apply app-wide from the first screen: Theme (follows the phone unless overridden) and "Use phone's
// font". Data saver reads the phone's real transport (platform/network.ts).

import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { Appearance, AppState, Platform } from 'react-native'
import { Uniwind } from 'uniwind'
import { combineDataSaver, phoneData, type DataSaver } from '../data/dataSaver'
import { setSocketOpener } from '../data/live'
import type { ProjectStore } from '../data/store'
import { openDeviceStorage } from '../platform/storage'
import { setTextWork, TextWork } from './textWork'
import { openSocket } from '../platform/liveSocket'
import { watchNetwork } from '../platform/network'
import { AdminState, useAdminState } from './admin'
import { watchAppState } from './lifecycle'
import { SessionStore, TEST_UPDATE_URL } from './session'
import { UpdateStore } from '../data/selfUpdate'
import { appVersionCode, canSelfUpdate, downloadUpdate, installUpdate, updateProgress } from '../../modules/aquilla-update'
import { startPhoneDb } from '../sync/expo'
import { UiStore, type UiState } from './ui'
import type { AudioStore } from '../data/audio'
import type { FileMediaCache } from '../data/mediaSetup'
import { ListenQueue } from '../data/listen'
import { setFilePartUploader, setFileSizer, setFileUploader } from '../data/net'
import { setTranscribeGlue } from '../data/transcribe'
import { PeaksCache, peaksCache, setPeaksCache } from '../data/peaks'
import { audio as nativeAudio, clearOrphanRecording, deleteFile, fileSize, transcribeGlue, filePeaks, orphanRecording, player, recordingsDir, uploadFile, uploadFilePart } from '../platform/audio'
import { openPeaksStorage } from '../platform/storage'
import { notify } from '../components/toast'
import { linkAudioPrefs } from './audioPrefs'

export type App = {
  session: SessionStore
  ui: UiStore
  admin: AdminState
  storageKept: boolean
  /** Applies Theme and the font, and keeps them applied. Called once from the root's layout effect: applying them
   *  while the root renders would update every Text during that render. */
  start: () => void
  /** What Listen and a card's play button play in the open project (data/listen.ts); undefined with no project open. */
  readonly listen: ListenQueue | undefined
  /**
   * Reads the open project's takes from the server again (others' new takes, approvals, trims). The sync lane's Live
   * frames already call audio.pull() for a recording event (session.ts startLive); screens call this on focus and on
   * pull-to-refresh. Takes that arrive draw their waveform from the server's stored copy or the file (data/peaks.ts).
   */
  refreshTakes: () => Promise<void>
  /** Test builds' APK self-update (data/selfUpdate.ts); isEnabled is false in every other build. */
  readonly updates: UpdateStore
}

/** The fonts "Use phone's font" switches between (the expo-font plugin links Geist natively). */
const BRAND_FONT = 'Geist'
const PHONE_FONT = Platform.OS === 'ios' ? 'System' : 'sans-serif'
/** "Use phone's font" turns Literata into the phone's own serif too (as NitroUI did: titles and Bible text). */
export const PHONE_SERIF = Platform.OS === 'ios' ? 'Georgia' : 'serif'
const PHONE_SERIF_STRONG = Platform.OS === 'ios' ? 'Georgia-Bold' : 'serif'
const PHONE_SERIF_ITALIC = Platform.OS === 'ios' ? 'Georgia-Italic' : 'serif'
/** The page-title face for headers the native stack draws (it can't read the CSS variables). */
export function titleFont(systemFont: boolean | undefined): string {
  return systemFont ? PHONE_SERIF_STRONG : 'Literata-Semibold'
}

export function createApp(): App {
  setSocketOpener(openSocket)
  // The phone's LiveStore opens in the background; a project opened before it's ready waits for it (sync/projectDb.ts)
  const { storage, kept } = openDeviceStorage()
  startPhoneDb(storage)
  // Waveforms: worked out once and kept on the phone (data/peaks.ts), decoded natively a few kilobytes at a time;
  // Data saver never fetches a recording just to draw it on a metered network (the server's stored copy still is)
  const holdingBack = () => combineDataSaver(session.project?.settings.saveMobileData ?? session.prefs.saveMobileData, phoneData.get()).holdBack
  setPeaksCache(new PeaksCache(openPeaksStorage(), { decode: (source, bins) => filePeaks(source, bins), mayDownload: () => !holdingBack() }))
  // Takes' files go up through the phone's own streamed upload; long ones in resumable parts
  setFileUploader(uploadFile)
  setFilePartUploader(nativeAudio() ? (o) => uploadFilePart(o.url, o.method, o.path, o.offset, o.length, o.contentType, o.authorization) : undefined)
  setFileSizer(nativeAudio() ? fileSize : undefined)
  setTranscribeGlue(transcribeGlue())
  const session = new SessionStore(storage, { recordingsDir, deleteFile })
  // Recordings a killed app left behind come back in their project when it opens
  session.collectOrphans(orphanRecording, clearOrphanRecording)
  // A long stream whose 15-minute token ran out carries on from where it stopped, with a new token
  player.setRefresher((source) => session.audio?.refreshSource(source) ?? Promise.resolve(undefined))
  session.restorePretendOffline()
  // The Live socket closes in the background and opens again (with one full sync) on coming back
  watchAppState(session, (l) => AppState.addEventListener('change', l))
  const ui = new UiStore()
  // Test builds only: a newer APK beside expo-latest.json shows as "Update available" on Home and in Preferences.
  // EAS Update (components/UpdateBanner.tsx) stays for builds without it.
  const updates = new UpdateStore({
    url: TEST_UPDATE_URL,
    canSelfUpdate,
    currentVersion: appVersionCode,
    fetchJson: (url) => fetch(`${url}?t=${Date.now()}`).then((r) => r.json()),
    download: downloadUpdate,
    progress: updateProgress,
    install: installUpdate,
    holdsBack: () => holdingBack(),
  })
  if (updates.isEnabled) {
    void updates.maybeCheck()
    AppState.addEventListener('change', (state) => {
      if (state !== 'active') return
      // back from Android's "Allow from this source": carry on installing
      const u = updates.get()
      if (u.kind === 'ready' && u.waitingForPermission) updates.install()
      else void updates.maybeCheck()
    })
  }
  const admin = new AdminState(storage, () => session.server, () => session.canReach, () => session.me?.username ?? '')
  // Key terms, deleted files, a file's name, group and milestones (state/textWork.ts)
  setTextWork(new TextWork(storage, () => session.server, () => session.canReach, () => session.me?.username ?? ''))
  watchNetwork()

  // Preferences → Theme: the app's colours (Uniwind) and the phone's own parts (status bar, sheets, keyboard)
  let theme: string | undefined
  let font: boolean | undefined
  const applyLook = () => {
    const t = session.prefs.theme
    if (t !== theme) {
      theme = t
      Uniwind.setTheme(t)
      try {
        Appearance.setColorScheme(t === 'system' ? 'unspecified' : t)
      } catch {
        // the app's own colours still follow the choice
      }
    }
    const f = !!session.prefs.systemFont
    if (f !== font) {
      font = f
      const vars = f
        ? { '--font-sans': PHONE_FONT, '--font-serif': PHONE_SERIF, '--font-serif-text': PHONE_SERIF, '--font-serif-strong': PHONE_SERIF_STRONG, '--font-serif-italic': PHONE_SERIF_ITALIC }
        : { '--font-sans': BRAND_FONT, '--font-serif': 'Literata-Regular', '--font-serif-text': 'Literata-Text', '--font-serif-strong': 'Literata-Semibold', '--font-serif-italic': 'Literata-Italic' }
      Uniwind.updateCSSVariables('light', vars)
      Uniwind.updateCSSVariables('dark', vars)
    }
  }
  let started = false
  const start = () => {
    if (started) return
    started = true
    applyLook()
    session.subscribe(applyLook)
  }

  // Settings and preferences changed offline go out when the connection is back; signing out forgets them
  let wasOnline = session.canReach
  session.subscribe(() => {
    if (session.canReach !== wasOnline) {
      wasOnline = session.canReach
      if (wasOnline) void admin.flushAll()
    }
    if (!session.isSignedIn && admin.waitingCount === 0) admin.clear()
  })

  // The open project's audio: Listen's queue, the recorder's choices linked to the person's preferences, the
  // "recovered take" notice, and waveforms asked for again when the connection or Data saver lets go
  let wired: AudioStore | undefined
  let listen: ListenQueue | undefined
  let unlinkPrefs: (() => void) | undefined
  let held = holdingBack()
  let online = session.canReach
  session.subscribe(() => {
    const now = holdingBack()
    if ((held && !now) || (!online && session.canReach)) peaksCache().retry()
    held = now
    online = session.canReach
    const a = session.audio
    if (a === wired) return
    wired = a
    listen?.close()
    unlinkPrefs?.()
    listen = undefined
    unlinkPrefs = undefined
    if (!a || !session.project) {
      player.stop()
      return
    }
    listen = new ListenQueue(session.project, a, player, (text) => notify(text))
    unlinkPrefs = linkAudioPrefs(a, admin)
    if (session.recovered > 0) {
      notify(session.recovered === 1 ? 'A recording cut off when the app closed was saved as “Recovered take”.' : `${session.recovered} recordings cut off when the app closed were saved.`)
      session.recovered = 0
    }
  })
  phoneData.subscribe(() => {
    const now = holdingBack()
    if (held && !now) peaksCache().retry()
    held = now
  })
  if (session.isSignedIn) {
    void session.refresh()
    void admin.loadPrefs()
  }
  // Lists, progress and the Inbox stay fresh while the app is open (a cheap call; skipped offline or signed out)
  setInterval(() => {
    if (session.isSignedIn && session.canReach) void session.refresh()
  }, 120_000)
  return {
    session,
    ui,
    admin,
    storageKept: kept,
    start,
    get listen() {
      return listen
    },
    refreshTakes: async () => {
      await session.audio?.pull()
    },
    updates,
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

/** The session, re-rendering whenever it changes (sign-in, lists, the open project and its lines). */
export function useSession(): SessionStore {
  const { session } = useApp()
  useSyncExternalStore(session.subscribe, session.getRevision)
  return session
}

/** The open project's store; re-renders whenever the project changes. Throws when none is open. */
export function useProject(): ProjectStore {
  const session = useSession()
  if (!session.project) throw new Error('No project is open')
  return session.project
}

/** The open file's shared UI state. */
export function useUi(): [UiState, UiStore] {
  const { ui } = useApp()
  const state = useSyncExternalStore(ui.subscribe, ui.get)
  return [state, ui]
}

/** People, links, settings and preferences; re-renders when they change. */
export function useAdmin(): AdminState {
  return useAdminState(useApp().admin)
}

/** The open project's takes, approvals and uploads; re-renders when they change. Throws when no project is open. */
export function useAudio(): AudioStore {
  const session = useSession()
  const audio = session.audio
  if (!audio) throw new Error('No project is open')
  useSyncExternalStore(audio.subscribe, audio.getRevision)
  return audio
}

/** The open project's file media set-ups (film and tracks), re-rendering when they change; loads the file's once. */
export function useFileMedia(fileId: string | undefined): FileMediaCache | undefined {
  const session = useSession()
  const media = session.media
  useSyncExternalStore(media ? media.subscribe : noSub, media ? media.getRevision : noRev)
  useEffect(() => {
    if (media && fileId) void media.load(fileId)
  }, [media, fileId])
  return media
}
const noRev = () => 0

/** Listen's queue for the open project; re-renders when what plays changes. */
export function useListen(): ListenQueue | undefined {
  const { listen } = useApp()
  useSyncExternalStore(listen ? listen.subscribe : noSub, listen ? listen.get : noState)
  return listen
}
const noSub = () => () => {}
const noState = () => undefined

/** Data saver as it stands, from the app's switch and the phone's real network; re-renders when the network changes. */
export function useDataSaver(appOn: boolean): DataSaver {
  const phone = useSyncExternalStore(phoneData.subscribe, phoneData.get)
  return combineDataSaver(appOn, phone)
}
