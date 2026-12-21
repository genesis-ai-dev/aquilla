// AQU-2837: a long recording's download reports its bytes as they come.
import { describe, expect, it } from "vitest"
import { readCapped, TakeTooLargeError } from "./read-capped"

const streamed = (chunks: number[], declared?: number) => new Response(
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const n of chunks) c.enqueue(new Uint8Array(n))
      c.close()
    },
  }),
  declared != null ? { headers: { "Content-Length": String(declared) } } : {},
)

describe("readCapped", () => {
  it("reports the bytes so far, of the declared size", async () => {
    const seen: Array<[number, number | null]> = []
    const bytes = await readCapped(streamed([3, 4, 5], 12), undefined, (r, t) => seen.push([r, t]))
    expect(bytes.byteLength).toBe(12)
    expect(seen).toEqual([[3, 12], [7, 12], [12, 12]])
  })
  it("without a declared size, says so", async () => {
    const seen: Array<number | null> = []
    await readCapped(streamed([2, 2]), undefined, (_r, t) => seen.push(t))
    expect(seen).toEqual([null, null])
  })
  it("still refuses past its limit", async () => {
    await expect(readCapped(streamed([5, 5]), 8, () => {})).rejects.toBeInstanceOf(TakeTooLargeError)
  })
})
