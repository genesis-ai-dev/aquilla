import type { PagedPatch } from "./document"
import type { MeasureFn, PagedChanged, PagedLayout, PagedOpened, PagedPages } from "./engine"
import type { PagedWorkerCall, PagedWorkerRequest, PagedWorkerResponse, PagedWorkerResults } from "./protocol"

export type PagedWorkerFactory = () => Worker | Promise<Worker>

export interface CreatePagedPreviewClientOptions {
  /** Measures text with the fonts of the document the pages are drawn in. */
  measure: MeasureFn
  /** Injection seam for protocol tests. Production uses the bundled worker entry. */
  createWorker?: PagedWorkerFactory
}

export interface PagedPreviewClient {
  /** Read a package. `bytes` is transferred: the caller's buffer is detached. */
  open(bytes: ArrayBuffer): Promise<PagedOpened>
  compose(patches: readonly PagedPatch[], fontsChanged?: boolean): Promise<PagedLayout>
  patch(patches: readonly PagedPatch[]): Promise<PagedChanged>
  pages(indexes: readonly number[]): Promise<PagedPages>
  /** The page a paragraph range starts on, or -1 when it is on none. */
  locate(key: string): Promise<number>
  dispose(): void
}

const defaultCreateWorker: PagedWorkerFactory = async () => {
  if (typeof Worker === "undefined") throw new Error("The paged preview needs a Web Worker in this runtime")
  const module = await import("./paged.worker?worker")
  const WorkerConstructor = module.default as new () => Worker
  return new WorkerConstructor()
}

interface Pending {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
}

/** One worker, one package: the client of a preview that is open. */
export function createPagedPreviewClient(options: CreatePagedPreviewClientOptions): PagedPreviewClient {
  const createWorker = options.createWorker ?? defaultCreateWorker
  const pending = new Map<number, Pending>()
  let calls = 0
  let disposed = false
  let worker: Worker | undefined
  let starting: Promise<Worker> | undefined

  const failAll = (error: Error): void => {
    for (const call of pending.values()) call.reject(error)
    pending.clear()
  }

  const onMessage = (event: MessageEvent<PagedWorkerResponse>): void => {
    const message = event.data
    if (message.type === "measure") {
      const reply = (answer: PagedWorkerRequest): void => {
        if (!disposed) worker?.postMessage(answer)
      }
      options.measure(message.ask).then(
        (answer) => reply({ type: "measured", id: message.id, answer }),
        (error: unknown) => reply({
          type: "measure-failed",
          id: message.id,
          message: error instanceof Error ? error.message : String(error),
        }),
      )
      return
    }
    const call = pending.get(message.id)
    if (!call) return
    pending.delete(message.id)
    if (message.type === "result") call.resolve(message.result)
    else call.reject(new Error(message.message))
  }

  const onError = (event: ErrorEvent): void => {
    failAll(new Error(event.message || "The paged preview worker stopped"))
  }

  const start = (): Promise<Worker> => {
    starting ??= Promise.resolve(createWorker()).then((created) => {
      if (disposed) {
        created.terminate()
        throw new Error("The paged preview was closed")
      }
      worker = created
      created.addEventListener("message", onMessage as EventListener)
      created.addEventListener("error", onError as EventListener)
      return created
    })
    return starting
  }

  const call = async <Method extends PagedWorkerCall["method"]>(
    request: Extract<PagedWorkerCall, { method: Method }>,
    transfer: Transferable[] = [],
  ): Promise<PagedWorkerResults[Method]> => {
    if (disposed) throw new Error("The paged preview was closed")
    const endpoint = await start()
    calls += 1
    const id = calls
    return new Promise<PagedWorkerResults[Method]>((resolve, reject) => {
      pending.set(id, { resolve: (result) => resolve(result as PagedWorkerResults[Method]), reject })
      try {
        endpoint.postMessage({ type: "call", id, ...request } as PagedWorkerRequest, transfer)
      } catch (error) {
        pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  return {
    open: (bytes) => call({ method: "open", bytes }, [bytes]),
    compose: (patches, fontsChanged = false) => call({ method: "compose", patches, fontsChanged }),
    patch: (patches) => call({ method: "patch", patches }),
    pages: (indexes) => call({ method: "pages", indexes }),
    locate: (key) => call({ method: "locate", key }),
    dispose: () => {
      if (disposed) return
      disposed = true
      failAll(new Error("The paged preview was closed"))
      if (worker) {
        worker.removeEventListener("message", onMessage as EventListener)
        worker.removeEventListener("error", onError as EventListener)
        worker.terminate()
      }
    },
  }
}
