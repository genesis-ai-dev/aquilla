// AQU-2835: every export of `@/lib/audio/bytes-cache`, inert, for a test's
// vi.mock to spread before its own overrides. A mock that lists only the
// functions its test reads breaks the day the code under test calls another
// one (take-bytes.ts began calling audioCachePut and Join's tests failed).
//
//   vi.mock("@/lib/audio/bytes-cache", async () => ({
//     ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub,
//     audioCacheGet: vi.fn(async () => null),
//   }))
//
// The type check below fails when bytes-cache gains an export this lacks.

import type * as BytesCache from "@/lib/audio/bytes-cache"

export const bytesCacheStub: typeof BytesCache = {
  AUDIO_BYTES_DIR: "/audio-bytes",
  audioCacheBudget: async () => 0,
  __setBudgetForTests: () => {},
  __setRootForTests: () => {},
  audioCacheAvailable: async () => false,
  __resetAudioCacheMemo: () => {},
  __flushAudioCacheForTests: async () => {},
  audioCacheGet: async () => null,
  audioCacheGetRange: async () => null,
  audioCachePut: async () => {},
  audioCachePutBlob: async () => {},
  audioCacheHas: async () => false,
  audioCacheUsage: async () => 0,
  audioCacheEvict: async () => {},
}
