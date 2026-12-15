// What LiveStore expects from the JavaScript runtime that Hermes may not give: crypto.getRandomValues (its ids come
// from nanoid). Imported before LiveStore (sync/expo.ts).
import { getRandomValues } from 'expo-crypto'

const g = globalThis as { crypto?: { getRandomValues?: <T extends ArrayBufferView | null>(a: T) => T } }
if (typeof g.crypto?.getRandomValues !== 'function') {
  g.crypto = { ...(g.crypto ?? {}), getRandomValues: ((a: Parameters<typeof getRandomValues>[0]) => getRandomValues(a)) as never }
}

// Array.prototype.toSorted / toReversed (ES2023): LiveStore's schema fingerprint sorts with toSorted when the schema
// is made (sync/schema.ts, at import), and this Hermes doesn't have it yet.
const ap = Array.prototype as unknown as Record<string, unknown>
if (typeof ap.toSorted !== 'function') {
  Object.defineProperty(Array.prototype, 'toSorted', {
    value: function <T>(this: T[], compare?: (a: T, b: T) => number) {
      return this.slice().sort(compare)
    },
    configurable: true,
    writable: true,
  })
}
if (typeof ap.toReversed !== 'function') {
  Object.defineProperty(Array.prototype, 'toReversed', {
    value: function <T>(this: T[]) {
      return this.slice().reverse()
    },
    configurable: true,
    writable: true,
  })
}
