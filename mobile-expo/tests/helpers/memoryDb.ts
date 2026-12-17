// The phone's LiveStore schema in memory (or in a folder, to test a restart), for tests.
import { makeAdapter } from '@livestore/adapter-node'
import { createStorePromise } from '@livestore/livestore'
import { LocalDb } from '../../src/sync/projectDb'
import { schema } from '../../src/sync/schema'

let n = 0
export async function memoryDb(): Promise<LocalDb> {
  const store = await createStorePromise({ schema, storeId: `test-${Date.now()}-${n++}`, adapter: makeAdapter({ storage: { type: 'in-memory' } }) })
  return new LocalDb(store)
}

export async function folderDb(dir: string, storeId = 'phone-test'): Promise<LocalDb> {
  const store = await createStorePromise({ schema, storeId, adapter: makeAdapter({ storage: { type: 'fs', baseDirectory: dir } }) })
  return new LocalDb(store)
}
