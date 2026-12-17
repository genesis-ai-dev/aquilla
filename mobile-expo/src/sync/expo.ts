// Starts the phone's LiveStore when the app starts (state/app.tsx).
//
// LiveStore and its Expo adapter are loaded here, inside a try, not imported at the top: if anything in them fails
// to load or open on a phone (an old Android, a runtime gap in Hermes, a full disk), the app still starts and every
// project opens on MMKV as before, rather than the whole app failing at launch.

import type { KeyValueStorage } from '../data/storage'
import { setLocalDbOpening, type LocalDb } from './projectDb'

/** Opens the database in the background; a project opened meanwhile waits for it (projectDb.ts whenLocalDb). */
export function startPhoneDb(storage: KeyValueStorage) {
  setLocalDbOpening(
    (async (): Promise<LocalDb | undefined> => {
      try {
        const { openPhoneDb } = await import('./expoOpen')
        const started = Date.now()
        const db = await openPhoneDb(storage)
        console.log(`[sync] LiveStore open in ${Date.now() - started} ms`)
        return db
      } catch (e) {
        console.warn('[sync] LiveStore did not open; projects stay on MMKV', e)
        return undefined
      }
    })(),
  )
}
