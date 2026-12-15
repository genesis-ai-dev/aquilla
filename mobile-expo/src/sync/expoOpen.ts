// Opens the phone's LiveStore on expo-sqlite (the app's own folder, so it survives restarts). Loaded by sync/expo.ts
// only when the app starts, inside a try: the tests open the same schema in memory (tests/helpers/memoryDb.ts).

import './polyfills'
import { makePersistedAdapter } from '@livestore/adapter-expo'
import { createStorePromise } from '@livestore/livestore'
import { unstable_batchedUpdates } from 'react-native'
import { LocalDb } from './projectDb'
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
