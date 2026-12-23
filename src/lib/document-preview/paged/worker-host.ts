import { PagedPreviewEngine, type MeasureAnswer } from "./engine"
import type { PagedWorkerRequest, PagedWorkerResponse } from "./protocol"

/** The worker's side of the channel: a worker global scope, or a stand-in for one in a test. */
export interface PagedWorkerPort {
  postMessage(message: PagedWorkerResponse): void
  addEventListener(type: "message", listener: (event: MessageEvent<PagedWorkerRequest>) => void): void
}

/** Answer the page's calls on `port` with one engine, asking the page to measure text when it needs to. */
export function servePagedPreview(port: PagedWorkerPort): void {
  const waiting = new Map<number, { resolve: (answer: MeasureAnswer) => void; reject: (error: Error) => void }>()
  let asks = 0

  const engine = new PagedPreviewEngine((ask) => new Promise<MeasureAnswer>((resolve, reject) => {
    asks += 1
    waiting.set(asks, { resolve, reject })
    port.postMessage({ type: "measure", id: asks, ask })
  }))

  port.addEventListener("message", (event) => {
    const message = event.data
    if (message.type === "measured" || message.type === "measure-failed") {
      const ask = waiting.get(message.id)
      waiting.delete(message.id)
      if (message.type === "measured") ask?.resolve(message.answer)
      else ask?.reject(new Error(message.message))
      return
    }
    const work = message.method === "open"
      ? engine.open(message.bytes)
      : message.method === "compose"
        ? engine.compose(message.patches, message.fontsChanged)
        : message.method === "patch"
          ? engine.patch(message.patches)
          : message.method === "locate"
            ? engine.locate(message.key)
            : engine.pages(message.indexes)
    work.then(
      (result) => port.postMessage({ type: "result", id: message.id, result }),
      (error: unknown) => port.postMessage({
        type: "error",
        id: message.id,
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  })
}
