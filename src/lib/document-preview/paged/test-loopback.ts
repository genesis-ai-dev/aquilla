// For tests: the real worker code in the test's own thread, and a stand-in for
// the one thing a test environment cannot do, which is measure type.

import { makeFacingPagesIdml } from "../../../../packages/idml-roundtrip/src/test-helpers/layout-fixture"
import type { MeasureFn } from "./engine"
import type { PagedWorkerRequest, PagedWorkerResponse } from "./protocol"
import { servePagedPreview } from "./worker-host"

type Listener<Message> = (event: MessageEvent<Message>) => void

/** Both ends of a worker channel in one thread. Messages are cloned and delivered later, as a worker's are. */
export function loopbackWorker(): Worker {
  const toPage: Listener<PagedWorkerResponse>[] = []
  const toWorker: Listener<PagedWorkerRequest>[] = []
  const deliver = <Message>(listeners: Listener<Message>[], message: Message): void => {
    const copy = structuredClone(message)
    queueMicrotask(() => listeners.forEach((listener) => listener({ data: copy } as MessageEvent<Message>)))
  }
  servePagedPreview({
    postMessage: (message) => deliver(toPage, message),
    addEventListener: (_type, listener) => toWorker.push(listener),
  })
  return {
    postMessage: (message: PagedWorkerRequest) => deliver(toWorker, message),
    addEventListener: (type: string, listener: Listener<PagedWorkerResponse>) => {
      if (type === "message") toPage.push(listener)
    },
    removeEventListener: () => undefined,
    terminate: () => undefined,
  } as unknown as Worker
}

/** Every character is half its point size wide. */
export const flatMeasure: MeasureFn = async (ask) => ({
  widths: ask.requests.map((request) => Float64Array.from(request.texts, (text) => text.length * 0.5)),
  metrics: ask.metrics.map(() => ({ ascent: 0.7, descent: 0.2, capHeight: 0.65, xHeight: 0.45 })),
})

/** A real package: two facing pages, a threaded story, a master with a running header. */
export async function facingPagesPackage(): Promise<ArrayBuffer> {
  const bytes = await makeFacingPagesIdml()
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}
