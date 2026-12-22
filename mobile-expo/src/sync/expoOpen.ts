// Opens the phone's LiveStore on expo-sqlite (the app's own folder, so it survives restarts). Loaded by sync/expo.ts
// only when the app starts, inside a try: the tests open the same schema in memory (tests/helpers/memoryDb.ts).

import './polyfills'
import { makePersistedAdapter } from '@livestore/adapter-expo'
import { createStorePromise } from '@livestore/livestore'
import { unstable_batchedUpdates } from 'react-native'
import type { KeyValueStorage } from '../data/storage'
import * as SQLite from 'expo-sqlite'
import { eventCount, openCompacted, stateBytes, type LogSize } from './compact'
import { LocalDb } from './projectDb'
import { schema } from './schema'

export const PHONE_STORE_ID = 'aquilla-phone'
const SUB_DIRECTORY = 'aquilla'
/** LiveStore 0.5.1's storage format (@livestore/common liveStoreStorageFormatVersion): part of its file names. */
const STORAGE_FORMAT = 6

/** LiveStore's eventlog file (adapter-expo's own path) on a second connection; undefined if it can't be read. */
function readEventlog<T>(read: (db: SQLite.SQLiteDatabase) => T): T | undefined {
  try {
    const db = SQLite.openDatabaseSync(`livestore-eventlog@${STORAGE_FORMAT}.db`, {}, `${SQLite.defaultDatabaseDirectory}/${SUB_DIRECTORY}/${PHONE_STORE_ID}`)
    try {
      return read(db)
    } finally {
      db.closeSync()
    }
  } catch {
    return undefined
  }
}

/** Rows in the eventlog (a count, nothing read into memory). */
const eventlogRows = () => readEventlog((db) => db.getFirstSync<{ n: number }>('SELECT count(*) AS n FROM eventlog')?.n)

/** The eventlog's size in use (its pages less the free ones), beside the rows it describes. */
function logSize(store: Parameters<typeof stateBytes>[0]): LogSize | undefined {
  const logBytes = readEventlog((db) => db.getFirstSync<{ b: number }>('SELECT (page_count - freelist_count) * page_size AS b FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()')?.b)
  const state = stateBytes(store)
  return logBytes === undefined || state === undefined ? undefined : { logBytes, stateBytes: state }
}

/**
 * Opens LiveStore, rebuilding its log first when it has grown long or a copy was removed (sync/compact.ts).
 * `storage` is the encrypted MMKV, where a rebuild keeps the rows while the database starts again.
 *
 * Encryption, honestly (Dec 14): this database is NOT encrypted. It lives in the app's private folder, which other
 * apps can't read, but unlike the MMKV store (platform/storage.ts) a rooted phone or a backup could read it.
 * Encrypting it needs expo-sqlite built with SQLCipher (app.json plugin `useSQLCipher: true`, a new native build)
 * and a `PRAGMA key` as the adapter opens each file (another line in patches/@livestore%2Fadapter-expo), plus two
 * things that made it too risky to do before the Dec 16 call (looked at Dec 15):
 *   - the adapter's import copies an unencrypted in-memory database into the file with SQLite's backup API, which
 *     SQLCipher refuses between a plaintext and an encrypted database: it would need sqlcipher_export instead;
 *   - phones that already have a plaintext file need it converted (sqlcipher_export) or rebuilt from the server, and
 *     changes still waiting to send must survive that.
 * The second connection in eventlogRows() above would need the key too.
 */
export async function openPhoneDb(storage: KeyValueStorage): Promise<LocalDb> {
  const open = (reset: boolean) =>
    createStorePromise({
      schema,
      storeId: PHONE_STORE_ID,
      adapter: makePersistedAdapter({ storage: { subDirectory: SUB_DIRECTORY }, resetPersistence: reset }),
      batchUpdates: (run) => unstable_batchedUpdates(() => run(), undefined),
    })
  const r = await openCompacted(open, storage, undefined, undefined, (store) => eventlogRows() ?? eventCount(store), logSize)
  const size = logSize(r.store)
  const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`
  console.log(
    `[sync] LiveStore log: ${r.did === 'nothing' ? `${r.before ?? '?'} events, kept` : `${r.did}, ${r.before ?? '?'} → ${r.after ?? '?'} events`}` +
      (size ? ` (log ${mb(size.logBytes)}, rows ${mb(size.stateBytes)})` : ''),
  )
  return new LocalDb(r.store)
}
