// Array.prototype.toSorted / toReversed (ES2023): LiveStore's schema fingerprint sorts with toSorted when the schema
// is made (sync/schema.ts, at import), and this Hermes doesn't have it yet.
export {}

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
