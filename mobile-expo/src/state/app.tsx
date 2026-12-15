// App-wide state for the Expo app: the session (state/session.ts: who is signed in, the lists, the open project),
// kept in the phone's encrypted storage, with the Live socket wired in; the shared UI state of the open file
// (state/ui.ts); and the people, settings and preferences pages' state (state/admin.ts). Screens read them through
// the hooks below, which re-render on every change.
//
// Two preferences apply app-wide from the first screen: Theme (follows the phone unless overridden) and "Use phone's
// font". Data saver reads the phone's real transport (platform/network.ts).

import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { Appearance, AppState, Platform } from 'react-native'
import { Uniwind } from 'uniwind'
import { combineDataSaver, phoneData, type DataSaver } from '../data/dataSaver'
import { setSocketOpener } from '../data/live'
import type { ProjectStore } from '../data/store'
import { openDeviceStorage } from '../platform/storage'
import { openSocket } from '../platform/liveSocket'
import { watchNetwork } from '../platform/network'
import { AdminState, useAdminState } from './admin'
import { SessionStore } from './session'
import { startPhoneDb } from '../sync/expo'
import { UiStore, type UiState } from './ui'

export type App = {
  session: SessionStore
  ui: UiStore
  admin: AdminState
  storageKept: boolean
  /** Applies Theme and the font, and keeps them applied. Called once from the root's layout effect: applying them
   *  while the root renders would update every Text during that render. */
  start: () => void
}

/** The fonts "Use phone's font" switches between (the expo-font plugin links Geist natively). */
const BRAND_FONT = 'Geist'
const PHONE_FONT = Platform.OS === 'ios' ? 'System' : 'sans-serif'

export function createApp(): App {
  setSocketOpener(openSocket)
  // The phone's LiveStore opens in the background; a project opened before it's ready waits for it (sync/projectDb.ts)
  startPhoneDb()
  const { storage, kept } = openDeviceStorage()
  const session = new SessionStore(storage)
  session.restorePretendOffline()
  // The Live socket closes in the background and opens again (with one full sync) on coming back
  AppState.addEventListener('change', (state) => session.setInBackground(state !== 'active'))
  const ui = new UiStore()
  const admin = new AdminState(storage, () => session.server, () => session.canReach, () => session.me?.username ?? '')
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
      const vars = { '--font-sans': f ? PHONE_FONT : BRAND_FONT }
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
  if (session.isSignedIn) {
    void session.refresh()
    void admin.loadPrefs()
  }
  // Lists, progress and the Inbox stay fresh while the app is open (a cheap call; skipped offline or signed out)
  setInterval(() => {
    if (session.isSignedIn && session.canReach) void session.refresh()
  }, 120_000)
  return { session, ui, admin, storageKept: kept, start }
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

/** Data saver as it stands, from the app's switch and the phone's real network; re-renders when the network changes. */
export function useDataSaver(appOn: boolean): DataSaver {
  const phone = useSyncExternalStore(phoneData.subscribe, phoneData.get)
  return combineDataSaver(appOn, phone)
}
