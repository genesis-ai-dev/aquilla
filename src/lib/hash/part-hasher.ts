// AQU-2837: an upload's SHA-256, hashed in a Worker while the parts upload.
//
// A film's parts are 16 MB each. Hashed with JavaScript SHA-256 on the page,
// each froze an old iPad for about half a second, some 128 times for 2 GB. The
// multipart upload (multipart-upload.ts) now hands each part to this hasher
// as it starts uploading that part, so the hash runs beside the upload, off
// the page.
//
// Fallback: where there is no Worker, or the worker fails or goes quiet, the
// hash is done on the page as before. A worker that fails part way loses its
// running state, so the page re-reads the parts already given (the file is on
// this device: no network) and carries on.

import { Sha256Stream } from "./sha256-stream"

export interface PartHasher {
  /** Add the next part, in order. Resolves once it is hashed. */
  add(part: Blob): Promise<void>
  /** The whole object's digest, once every part is added. */
  digestHex(): Promise<string>
  /** Which path hashed it: off the page, or on it. */
  path(): "worker" | "page"
  dispose(): void
}

/** The slice of a Worker this uses (a stand-in in tests). */
export interface HashWorkerLike {
  postMessage(message: unknown, transfer?: unknown[]): void
  terminate(): void
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
}

export interface PartHasherOptions {
  makeWorker?: () => HashWorkerLike | null
  /** A part's hash taking longer than this means the worker is gone. */
  replyTimeoutMs?: number
}

// Kept free of DOM-only types: build scripts reach this through the audio
// upload (and have no Worker: they hash on the page).
type WorkerCtor = new (url: URL, options: { type: "module" }) => HashWorkerLike

function defaultWorker(): HashWorkerLike | null {
  const WorkerClass = (globalThis as { Worker?: WorkerCtor }).Worker
  if (!WorkerClass || import.meta.env?.MODE === "test") return null
  try {
    return new WorkerClass(new URL("./part-hash.worker.ts", import.meta.url), { type: "module" })
  } catch {
    return null
  }
}

export function createPartHasher(opts: PartHasherOptions = {}): PartHasher {
  const replyTimeoutMs = opts.replyTimeoutMs ?? 30_000
  const given: Blob[] = []
  let worker: HashWorkerLike | null = (opts.makeWorker ?? defaultWorker)()
  let page: Sha256Stream | null = worker ? null : new Sha256Stream()
  let nextId = 1
  const waiting = new Map<number, { resolve: (v: { hex?: string }) => void; reject: (e: Error) => void }>()
  // One step at a time, in order.
  let chain: Promise<unknown> = Promise.resolve()

  const failAll = (why: string) => {
    for (const w of waiting.values()) w.reject(new Error(why))
    waiting.clear()
  }
  if (worker) {
    worker.onmessage = (event) => {
      const data = event.data as { id: number; ok: boolean; hex?: string; error?: string }
      const w = waiting.get(data.id)
      if (!w) return
      waiting.delete(data.id)
      if (data.ok) w.resolve({ ...(data.hex ? { hex: data.hex } : {}) })
      else w.reject(new Error(data.error ?? "hash failed"))
    }
    worker.onerror = () => failAll("hash worker failed")
  }

  const ask = (msg: Record<string, unknown>, transfer?: unknown[]) =>
    new Promise<{ hex?: string }>((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error("hash worker went quiet"))
      }, replyTimeoutMs)
      waiting.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      worker!.postMessage({ ...msg, id }, transfer)
    })

  /** The worker failed: hash what it was given on the page, and carry on there. */
  const toPage = async (upTo: number) => {
    worker?.terminate()
    worker = null
    failAll("hash worker stopped")
    page = new Sha256Stream()
    for (let i = 0; i < upTo; i++) page.update(new Uint8Array(await given[i]!.arrayBuffer()))
  }

  const step = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

  return {
    add(part) {
      const index = given.length
      given.push(part)
      return step(async () => {
        const bytes = await part.arrayBuffer()
        if (worker) {
          try {
            await ask({ kind: "update", bytes }, [bytes])
            return
          } catch {
            // `bytes` may be transferred already: the page re-reads every part,
            // this one included.
            await toPage(index + 1)
            return
          }
        }
        page!.update(new Uint8Array(bytes))
      })
    },
    digestHex() {
      return step(async () => {
        if (worker) {
          try {
            const { hex } = await ask({ kind: "digest" })
            if (hex) return hex
          } catch {
            /* the page does it */
          }
          await toPage(given.length)
        }
        return page!.digestHex()
      })
    },
    path() {
      return worker ? "worker" : "page"
    },
    dispose() {
      worker?.terminate()
      worker = null
      failAll("disposed")
    },
  }
}
