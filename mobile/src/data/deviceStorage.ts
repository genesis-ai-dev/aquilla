// The phone's own storage (q269): MMKV through nitro-mmkv. Kept apart from storage.ts so the data-layer tests,
// which run in bun without a phone, never load the native module.

import { MMKV } from 'nitro-mmkv'
import { MemoryStorage, type KeyValueStorage } from './storage'

class MMKVStorage implements KeyValueStorage {
  constructor(private readonly mmkv: MMKV) {}
  get(key: string) {
    return this.mmkv.getString(key)
  }
  set(key: string, value: string) {
    this.mmkv.set(key, value)
  }
  remove(key: string) {
    this.mmkv.remove(key)
  }
}

/** MMKV when it opens; otherwise memory, so the app still runs (work then lasts until the app closes). */
export function openDeviceStorage(): { storage: KeyValueStorage; isOnDisk: boolean } {
  try {
    return { storage: new MMKVStorage(new MMKV({ id: 'aquilla' })), isOnDisk: true }
  } catch {
    return { storage: new MemoryStorage(), isOnDisk: false }
  }
}
