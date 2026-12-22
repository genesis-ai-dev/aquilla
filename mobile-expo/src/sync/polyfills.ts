// What LiveStore expects from the JavaScript runtime that Hermes may not give: crypto.getRandomValues (its ids come
// from nanoid). Imported before LiveStore (sync/expo.ts).
import { getRandomValues } from 'expo-crypto'

const g = globalThis as { crypto?: { getRandomValues?: <T extends ArrayBufferView | null>(a: T) => T } }
if (typeof g.crypto?.getRandomValues !== 'function') {
  g.crypto = { ...(g.crypto ?? {}), getRandomValues: ((a: Parameters<typeof getRandomValues>[0]) => getRandomValues(a)) as never }
}


import './arrayPolyfills'
