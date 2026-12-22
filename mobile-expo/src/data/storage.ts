// Where the downloaded project, its outbox and the phone's settings are kept between launches.
//
// On the phone this is MMKV (nitro-mmkv, data/deviceStorage.ts): synchronous, memory-mapped, written to the app's
// private folder, so it survives closing the app and a restart. MemoryStorage is the stand-in for tests, and the
// fallback if MMKV can't open on a phone (nitro-mmkv supports iOS and 64-bit Android).

export interface KeyValueStorage {
  get(key: string): string | undefined
  set(key: string, value: string): void
  remove(key: string): void
}

export class MemoryStorage implements KeyValueStorage {
  private readonly map = new Map<string, string>()
  get(key: string) {
    return this.map.get(key)
  }
  set(key: string, value: string) {
    this.map.set(key, value)
  }
  remove(key: string) {
    this.map.delete(key)
  }
}
