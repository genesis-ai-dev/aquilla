// Opens the phone's LiveStore on expo-sqlite (the app's own folder, so it survives restarts). Loaded by sync/expo.ts
// only when the app starts, inside a try: the tests open the same schema in memory (tests/helpers/memoryDb.ts).

import './polyfills'
import { makePersistedAdapter } from '@livestore/adapter-expo'
import { createStorePromise } from '@livestore/livestore'
import { unstable_batchedUpdates } from 'react-native'
import type { KeyValueStorage } from '../data/storage'
import { openCompacted } from './compact'
import { LocalDb } from './projectDb'
import { schema } from './schema'

export const PHONE_STORE_ID = 'aquilla-phone'

/**
 * Opens LiveStore, rebuilding its log first when it has grown long or a copy was removed (sync/compact.ts).
 * `storage` is the encrypted MMKV, where a rebuild keeps the rows while the database starts again.
 *
 * Encryption, honestly (Dec 14): this database is NOT encrypted. It lives in the app's private folder, which other
 * apps can't read, but unlike the MMKV store (platform/storage.ts) a rooted phone or a backup could read it.
 * Encrypting it needs expo-sqlite built with SQLCipher (app.json plugin `useSQLCipher: true`, a new native build)
 * and a `PRAGMA key` as the adapter opens each file (another line in patches/@livestore%2Fadapter-expo).
 */
export async function openPhoneDb(storage: KeyValueStorage): Promise<LocalDb> {
  const open = (reset: boolean) =>
    createStorePromise({
      schema,
      storeId: PHONE_STORE_ID,
      adapter: makePersistedAdapter({ storage: { subDirectory: 'aquilla' }, resetPersistence: reset }),
      batchUpdates: (run) => unstable_batchedUpdates(() => run(), undefined),
    })
  const r = await openCompacted(open, storage)
  if (r.did !== 'nothing') console.log(`[sync] LiveStore log ${r.did}: ${r.before ?? '?'} → ${r.after ?? '?'} events`)
  return new LocalDb(r.store)
}
