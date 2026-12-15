// App-wide state for the Expo app: the session (state/session.ts: who is signed in, the lists, the open project),
// kept in the phone's encrypted storage, with the Live socket wired in. Screens read it through useSession(), which
// re-renders on every change the session announces.

import { AppState } from 'react-native'
import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { setSocketOpener } from '../data/live'
import { openDeviceStorage } from '../platform/storage'
import { openSocket } from '../platform/liveSocket'
import { SessionStore } from './session'
import { startPhoneDb } from '../sync/expo'

export type App = { session: SessionStore; storageKept: boolean }

export function createApp(): App {
  setSocketOpener(openSocket)
  // The phone's LiveStore opens in the background; a project opened before it's ready waits for it (sync/projectDb.ts)
  startPhoneDb()
  const { storage, kept } = openDeviceStorage()
  const session = new SessionStore(storage)
  session.restorePretendOffline()
  // The Live socket closes in the background and opens again (with one full sync) on coming back
  AppState.addEventListener('change', (state) => session.setInBackground(state !== 'active'))
  return { session, storageKept: kept }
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

/** The session, re-rendering whenever it changes (sign-in, lists, the open project's download). */
export function useSession(): SessionStore {
  const { session } = useApp()
  useSyncExternalStore(session.subscribe, session.getRevision)
  return session
}
