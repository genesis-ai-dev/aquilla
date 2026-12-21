// AQU-2837: an upload's SHA-256, off the page (part-hasher.ts). Each part's
// bytes arrive transferred; the digest is asked for once, at the end.

import { Sha256Stream } from "./sha256-stream"

type Msg = { id: number; kind: "update"; bytes: ArrayBuffer } | { id: number; kind: "digest" } | { id: number; kind: "ping" }

const post = (self as unknown as { postMessage(m: unknown): void }).postMessage.bind(self)
let stream = new Sha256Stream()

self.onmessage = (event: MessageEvent<Msg>) => {
  const msg = event.data
  try {
    if (msg.kind === "update") {
      stream.update(new Uint8Array(msg.bytes))
      post({ id: msg.id, ok: true })
    } else if (msg.kind === "digest") {
      const hex = stream.digestHex()
      stream = new Sha256Stream()
      post({ id: msg.id, ok: true, hex })
    } else {
      post({ id: msg.id, ok: true })
    }
  } catch (err) {
    post({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
