// The phone's own storage (q269): MMKV through nitro-mmkv. Kept apart from storage.ts so the data-layer tests,
// which run in bun without a phone, never load the native module.
//
// Finding 13: the session token and the project are encrypted on the phone. nitro-mmkv 0.4.0 can't open an encrypted
// store, so each value is sealed (AES-GCM, with a key the Android Keystore protects: PhoneNative's Sealer) before it
// goes into MMKV store 'aquilla.e'. Phones that kept data in the clear ('aquilla') have it copied over sealed once,
// then the clear store is emptied. A phone that can't seal (no Keystore, or iPhone for now) keeps using 'aquilla'.

import { PhoneNative } from 'app-phonenative'
import { MMKV } from 'nitro-mmkv'
import { MemoryStorage, type KeyValueStorage } from './storage'

const CLEAR_ID = 'aquilla'
const SEALED_ID = 'aquilla.e'
/** Kept in the sealed store once the clear store's old bytes were written over. */
const WIPED = 'aquilla.clearWiped'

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

/** Values sealed on the way in and opened on the way out. A value that can't be opened reads as missing. */
class SealedStorage implements KeyValueStorage {
  constructor(
    private readonly mmkv: MMKV,
    private readonly phone: PhoneNative,
  ) {}
  get(key: string) {
    const sealed = this.mmkv.getString(key)
    if (sealed === undefined) return undefined
    try {
      return this.phone.openText(sealed)
    } catch {
      return undefined
    }
  }
  set(key: string, value: string) {
    this.mmkv.set(key, this.phone.sealText(value))
  }
  remove(key: string) {
    this.mmkv.remove(key)
  }
}

function sealer(): PhoneNative | undefined {
  try {
    const phone = new PhoneNative()
    return phone.canSeal() ? phone : undefined
  } catch {
    return undefined
  }
}

/** Copies the clear store into the sealed one, then empties the clear one. Each key is copied before any is removed. */
function migrate(clear: MMKV, sealed: MMKV, phone: PhoneNative) {
  const keys = clear.getAllKeys()
  for (const key of keys) {
    // The clear store is only written while sealing isn't available, so whatever it holds is the newest copy
    const value = clear.getString(key)
    if (value !== undefined) sealed.set(key, phone.sealText(value))
  }
  if (keys.length === 0 && sealed.contains(WIPED)) return
  // MMKV's clearAll leaves the old bytes in the file's first page: write over them, then empty it again
  clear.clearAll()
  clear.set(WIPED, '0'.repeat(3900))
  clear.clearAll()
  clear.trim()
  sealed.set(WIPED, '1')
}

/** MMKV when it opens; otherwise memory, so the app still runs (work then lasts until the app closes). */
export function openDeviceStorage(): { storage: KeyValueStorage; isOnDisk: boolean } {
  let clear: MMKV
  try {
    clear = new MMKV({ id: CLEAR_ID })
  } catch {
    return { storage: new MemoryStorage(), isOnDisk: false }
  }
  const phone = sealer()
  if (phone) {
    try {
      const sealed = new MMKV({ id: SEALED_ID })
      migrate(clear, sealed, phone)
      return { storage: new SealedStorage(sealed, phone), isOnDisk: true }
    } catch {
      // Sealing failed part-way: the clear store still holds everything not yet copied, so keep using it
    }
  }
  return { storage: new MMKVStorage(clear), isOnDisk: true }
}

/**
 * Where waveforms are kept (data/peaks.ts): their own MMKV store, in the clear (a waveform is a few hundred levels
 * of loudness, nothing anyone could read back), so thousands of small writes never go through sealing. Memory when
 * MMKV can't open: waveforms then last until the app closes.
 */
export function openPeaksStorage(): KeyValueStorage {
  try {
    return new MMKVStorage(new MMKV({ id: 'aquilla.peaks' }))
  } catch {
    return new MemoryStorage()
  }
}
