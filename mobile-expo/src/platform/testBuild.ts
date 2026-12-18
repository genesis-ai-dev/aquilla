// Is this a build made for testing? Test builds show the You tab's Testing group; a build for other people doesn't.
// Every build opens Sign in on Aquilla (q326, Dec 18). A test build is: a development build (__DEV__), a build made
// with EXPO_PUBLIC_TEST_BUILD=1 (Expo inlines it at build time, so no patch is needed), or one whose patch turns
// PRETEND_OFFLINE_SWITCH on (the Tailscale test build's patch, _scratch-keep/phone-test).
//
// An admin's server choice (Preferences → Admin → Server) is kept here too: it makes Sign in open on that server, on
// any build. Choosing Aquilla again forgets it, and so does a choice that is no longer a server (the sample, q326).

import { createMMKV, type MMKV } from 'react-native-mmkv'
import { PRETEND_OFFLINE_SWITCH } from '../state/testBuild'
import type { ServerId } from '../components/signInServers'

declare const __DEV__: boolean | undefined

export const TEST_BUILD: boolean =
  (typeof __DEV__ !== 'undefined' && !!__DEV__) || process.env.EXPO_PUBLIC_TEST_BUILD === '1' || PRETEND_OFFLINE_SWITCH

const KEY = 'adminServer'
let mmkv: MMKV | undefined | null
function store(): MMKV | undefined {
  if (mmkv === undefined) {
    try {
      mmkv = createMMKV({ id: 'aquilla.admin' })
    } catch {
      mmkv = null
    }
  }
  return mmkv ?? undefined
}

const CHOOSABLE: readonly string[] = ['dev', 'local'] satisfies ServerId[]

/** The server an admin chose in Preferences, if any (Aquilla, the default, is never kept). */
export function adminServerChoice(): ServerId | undefined {
  const s = store()
  const id = s?.getString(KEY)
  if (!id) return undefined
  if (CHOOSABLE.includes(id)) return id as ServerId
  // "sample", kept before Dec 18: Sign in opens on Aquilla again
  s?.remove(KEY)
  return undefined
}

export function setAdminServerChoice(id: ServerId) {
  const s = store()
  if (!s) return
  if (id === 'aquilla') s.remove(KEY)
  else s.set(KEY, id)
}
