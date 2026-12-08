// Where the downloaded project, its outbox and the phone's settings are kept between launches.
//
// NitroUI 0.3.0 ships no on-device key-value store, so the app uses MemoryStorage for now: the project survives
// moving between screens but not a restart. A disk-backed store (nitro-mmkv, or an app-local Nitro module over
// SharedPreferences/UserDefaults) only needs to implement this interface.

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
