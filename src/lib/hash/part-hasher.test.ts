// AQU-2837: an upload's hash off the page, and on it when the worker fails.
import { describe, expect, it } from "vitest"
import { createPartHasher, type HashWorkerLike } from "./part-hasher"
import { Sha256Stream, sha256Hex } from "./sha256-stream"

const bytes = new Uint8Array(Array.from({ length: 100 }, (_, i) => i))
const parts = () => [bytes.slice(0, 40), bytes.slice(40, 80), bytes.slice(80)].map((p) => new Blob([p]))

/** A worker in the page's own thread, as the real one behaves; it can be told to fail. */
function fakeWorker(failAfter = Infinity): HashWorkerLike & { used: number } {
  let stream = new Sha256Stream()
  const w: HashWorkerLike & { used: number } = {
    used: 0,
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const m = message as { id: number; kind: string; bytes?: ArrayBuffer }
      w.used += 1
      setTimeout(() => {
        if (w.used > failAfter) {
          w.onerror?.(new Error("worker crashed"))
          return
        }
        if (m.kind === "update") stream.update(new Uint8Array(m.bytes!))
        const hex = m.kind === "digest" ? stream.digestHex() : undefined
        if (m.kind === "digest") stream = new Sha256Stream()
        w.onmessage?.({ data: { id: m.id, ok: true, ...(hex ? { hex } : {}) } })
      }, 0)
    },
    terminate() {},
  }
  return w
}

describe("createPartHasher", () => {
  it("hashes in the worker: the whole object's digest", async () => {
    const worker = fakeWorker()
    const h = createPartHasher({ makeWorker: () => worker })
    for (const p of parts()) await h.add(p)
    expect(await h.digestHex()).toBe(sha256Hex(bytes))
    expect(h.path()).toBe("worker")
  })

  it("a worker that fails part way: the page hashes again what it was given, and the digest is still right", async () => {
    const h = createPartHasher({ makeWorker: () => fakeWorker(2) })
    for (const p of parts()) await h.add(p)
    expect(await h.digestHex()).toBe(sha256Hex(bytes))
    expect(h.path()).toBe("page")
  })

  it("no worker at all: on the page", async () => {
    const h = createPartHasher({ makeWorker: () => null })
    const all = parts()
    await Promise.all(all.map((p) => h.add(p)))
    expect(await h.digestHex()).toBe(sha256Hex(bytes))
    expect(h.path()).toBe("page")
  })
})
