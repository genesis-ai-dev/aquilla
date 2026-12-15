// Opens the phone's LiveStore on expo-sqlite (the app's own folder, so it survives restarts). Imported by the app
// only: the tests open the same schema in memory (tests/helpers/memoryDb.ts).

import './polyfills'
import { makePersistedAdapter } from '@livestore/adapter-expo'
import { createStorePromise } from '@livestore/livestore'
import { unstable_batchedUpdates } from 'react-native'
import { LocalDb, setLocalDbOpening } from './projectDb'
import { schema } from './schema'

export const PHONE_STORE_ID = 'aquilla-phone'

export async function openPhoneDb(): Promise<LocalDb> {
  const store = await createStorePromise({
    schema,
    storeId: PHONE_STORE_ID,
    adapter: makePersistedAdapter({ storage: { subDirectory: 'aquilla' } }),
    batchUpdates: (run) => unstable_batchedUpdates(() => run(), undefined),
  })
  return new LocalDb(store)
}

/**
 * At app start: opens the database in the background. A project opened meanwhile waits for it (whenLocalDb); if it
 * can't open (an old phone, a full disk), projects open on the key-value storage instead and the app says nothing.
 */
export function startPhoneDb() {
  setLocalDbOpening(
    openPhoneDb().catch((e: unknown) => {
      console.warn('[sync] LiveStore did not open; projects stay on key-value storage', e)
      return undefined
    }),
  )
}
