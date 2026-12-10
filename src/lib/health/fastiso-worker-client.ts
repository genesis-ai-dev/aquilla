import type { ParallelPair } from "@frontierrnd/translation-consistency"
import type { FastIsoEngineVersion } from "./fastiso-mapping"
import type {
  DualCellScore,
  DualCellSpanReport,
  FastIsoCellInput,
  FastIsoWorkerRequest,
  FastIsoWorkerResponse,
} from "./fastiso.worker"

export interface FastIsoFitResult {
  engineVersion: string
  corpusSize: number
  lexicalSize: number
  fitMs: number
  fromCache: boolean
}

export interface FastNatFitResult {
  engineVersion: string
  corpusSize: number
  fitMs: number
  fromCache: boolean
}

export interface FastIsoScoreBatchResult {
  scores: DualCellScore[]
  tookMs: number
  isoTookMs: number
  natTookMs: number
}

export interface FastIsoLocalizeBatchResult {
  reports: DualCellSpanReport[]
  tookMs: number
  isoTookMs: number
  natTookMs: number
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

interface PendingCall {
  resolve: (value: FastIsoWorkerResponse) => void
  reject: (err: Error) => void
}

/**
 * Persistent Web Worker RPC client running BOTH `@frontierrnd/translation-consistency`
 * (`FastIso v2.1`) and `@frontierrnd/translation-naturalness` (`FastNat v1.0`) off the main thread.
 */
export class FastIsoWorkerClient {
  private worker: Worker | null = null
  private nextId = 1
  private pending = new Map<number, PendingCall>()

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(new URL("./fastiso.worker.ts", import.meta.url), {
      type: "module",
    })
    worker.onmessage = (event: MessageEvent<FastIsoWorkerResponse>) => {
      const msg = event.data
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      if (msg.ok) {
        entry.resolve(msg)
      } else {
        entry.reject(new Error(msg.error))
      }
    }
    worker.onerror = (event) => {
      const err = new Error(event.message || "FastIso/FastNat worker crashed")
      this.failAll(err)
      this.worker = null
    }
    worker.onmessageerror = () => {
      const err = new Error("FastIso/FastNat worker message deserialization failed")
      this.failAll(err)
      this.worker = null
    }
    this.worker = worker
    return worker
  }

  private failAll(err: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(err)
    }
    this.pending.clear()
  }

  private call(req: DistributiveOmit<FastIsoWorkerRequest, "id">): Promise<FastIsoWorkerResponse> {
    const worker = this.ensureWorker()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      worker.postMessage({ ...req, id })
    })
  }

  async fitIso(args: {
    version: FastIsoEngineVersion
    pairs: ParallelPair[]
    indexCap?: number | null
    maxLexicalPairs?: number
    cacheKey?: string
    bypassCache?: boolean
  }): Promise<FastIsoFitResult> {
    const res = await this.call({
      type: "fitIso",
      version: args.version,
      pairs: args.pairs,
      indexCap: args.indexCap,
      maxLexicalPairs: args.maxLexicalPairs,
      cacheKey: args.cacheKey,
      bypassCache: args.bypassCache,
    })
    if (!res.ok || res.type !== "fitIso") {
      throw new Error("Unexpected FastIso fit response")
    }
    return {
      engineVersion: res.engineVersion,
      corpusSize: res.corpusSize,
      lexicalSize: res.lexicalSize,
      fitMs: res.fitMs,
      fromCache: res.fromCache,
    }
  }

  async fitNat(args: {
    texts: string[]
    indexCap?: number | null
    cacheKey?: string
    bypassCache?: boolean
  }): Promise<FastNatFitResult> {
    const res = await this.call({
      type: "fitNat",
      texts: args.texts,
      indexCap: args.indexCap,
      cacheKey: args.cacheKey,
      bypassCache: args.bypassCache,
    })
    if (!res.ok || res.type !== "fitNat") {
      throw new Error("Unexpected FastNat fit response")
    }
    return {
      engineVersion: res.engineVersion,
      corpusSize: res.corpusSize,
      fitMs: res.fitMs,
      fromCache: res.fromCache,
    }
  }

  async scoreCells(
    cells: FastIsoCellInput[],
    opts: { useIso: boolean; useNat: boolean },
  ): Promise<FastIsoScoreBatchResult> {
    if (cells.length === 0) return { scores: [], tookMs: 0, isoTookMs: 0, natTookMs: 0 }
    const res = await this.call({
      type: "scoreCells",
      cells,
      useIso: opts.useIso,
      useNat: opts.useNat,
    })
    if (!res.ok || res.type !== "scoreCells") {
      throw new Error("Unexpected scoreCells response")
    }
    return {
      scores: res.scores,
      tookMs: res.tookMs,
      isoTookMs: res.isoTookMs,
      natTookMs: res.natTookMs,
    }
  }

  async localizeCells(
    cells: FastIsoCellInput[],
    opts: { useIso: boolean; useNat: boolean; maxWindow?: number },
  ): Promise<FastIsoLocalizeBatchResult> {
    if (cells.length === 0) return { reports: [], tookMs: 0, isoTookMs: 0, natTookMs: 0 }
    const res = await this.call({
      type: "localizeCells",
      cells,
      useIso: opts.useIso,
      useNat: opts.useNat,
      maxWindow: opts.maxWindow,
    })
    if (!res.ok || res.type !== "localizeCells") {
      throw new Error("Unexpected localizeCells response")
    }
    return {
      reports: res.reports,
      tookMs: res.tookMs,
      isoTookMs: res.isoTookMs,
      natTookMs: res.natTookMs,
    }
  }

  dispose(): void {
    if (!this.worker) return
    this.failAll(new Error("FastIso/FastNat worker disposed"))
    this.worker.terminate()
    this.worker = null
  }
}
