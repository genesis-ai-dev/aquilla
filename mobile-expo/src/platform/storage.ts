// The phone's own storage for the data layer (data/storage.ts's KeyValueStorage): MMKV, synchronous and kept in the
// app's private folder. It is encrypted (AES-256) with a random key that lives in the phone's secure store (Android
// Keystore / iOS Keychain, through expo-secure-store). If the secure store or MMKV can't open, the app still runs on
// memory only (nothing kept).
//
// What is and isn't encrypted, honestly (Dec 15):
//   - Encrypted (this MMKV store): the session token, Home's lists, preferences, and a project's copy and outbox
//     while it is on key-value storage (the fallback when LiveStore doesn't open).
//   - NOT encrypted: the LiveStore database (sync/expoOpen.ts: a downloaded project's lines, comments and the
//     changes waiting to send, when LiveStore is open), the waveform cache (openPeaksStorage, below), and
//     recordings (takes/ in the app's folder). All sit in the app's private folder, which other apps can't read, but a
//     rooted phone or a device backup could. Encrypting LiveStore needs expo-sqlite's SQLCipher build plus a key on
//     every connection the LiveStore adapter opens; see sync/expoOpen.ts.

import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import { createMMKV, type MMKV } from 'react-native-mmkv'
import { MemoryStorage, type KeyValueStorage } from '../data/storage'

const KEY_NAME = 'aquilla.storageKey.v1'
const STORE_ID = 'aquilla.e'

function randomKey(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = new Uint8Array(32)
  Crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}

function storageKey(): string {
  const existing = SecureStore.getItem(KEY_NAME)
  if (existing) return existing
  const made = randomKey()
  SecureStore.setItem(KEY_NAME, made)
  return made
}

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

export function openDeviceStorage(): { storage: KeyValueStorage; kept: boolean } {
  try {
    const mmkv = createMMKV({ id: STORE_ID, encryptionKey: storageKey(), encryptionType: 'AES-256' })
    return { storage: new MMKVStorage(mmkv), kept: true }
  } catch {
    return { storage: new MemoryStorage(), kept: false }
  }
}

/** Waveform levels (data/peaks.ts): not private, so kept unencrypted in their own small store. */
export function openPeaksStorage(): KeyValueStorage {
  try {
    return new MMKVStorage(createMMKV({ id: 'aquilla.peaks' }))
  } catch {
    return new MemoryStorage()
  }
}
