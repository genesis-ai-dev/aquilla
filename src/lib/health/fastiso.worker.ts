/// <reference lib="webworker" />
import {
  createScorer as createIsoScorer,
  deserializeScorer as deserializeIsoScorer,
  initWasm as initIsoWasm,
  type FastIsoScorer,
  type ParallelPair,
  type ScoreBreakdown,
  type SpanAnomalyReport,
} from "@frontierrnd/translation-consistency"
import isoWasmUrl from "@frontierrnd/translation-consistency/wasm?url"
import {
  createScorer as createNatScorer,
  deserializeScorer as deserializeNatScorer,
  initWasm as initNatWasm,
  type FastNatScorer,
  type NatSpanReport,
  type NaturalnessBreakdown,
} from "@frontierrnd/translation-naturalness"
import natWasmUrl from "@frontierrnd/translation-naturalness/wasm?url"
import {
  breakdownToHealthScore,
  combineIsoNatHealth,
  FASTISO_INDEX_CAP,
  FASTISO_MAX_LEXICAL_PAIRS,
  FASTNAT_INDEX_CAP,
  naturalnessToHealthScore,
  type FastIsoEngineVersion,
} from "./fastiso-mapping"

export interface FastIsoCellInput {
  id: string
  source: string
  target: string
}

export interface DualCellScore {
  id: string
  health: number
  isoHealth?: number
  natHealth?: number
  isoBreakdown?: ScoreBreakdown
  natBreakdown?: NaturalnessBreakdown
}

export interface DualCellSpanReport {
  id: string
  isoReport?: SpanAnomalyReport
  natReport?: NatSpanReport
}

export type FastIsoWorkerRequest =
  | {
      id: number
      type: "fitIso"
      version: FastIsoEngineVersion
      pairs: ParallelPair[]
      indexCap?: number | null
      maxLexicalPairs?: number
      cacheKey?: string
      bypassCache?: boolean
    }
  | {
      id: number
      type: "fitNat"
      texts: string[]
      indexCap?: number | null
      cacheKey?: string
      bypassCache?: boolean
    }
  | {
      id: number
      type: "scoreCells"
      cells: FastIsoCellInput[]
      useIso: boolean
      useNat: boolean
    }
  | {
      id: number
      type: "localizeCells"
      cells: FastIsoCellInput[]
      useIso: boolean
      useNat: boolean
      maxWindow?: number
    }
  | {
      id: number
      type: "dispose"
    }

export type FastIsoWorkerResponse =
  | {
      id: number
      ok: true
      type: "fitIso"
      engineVersion: string
      corpusSize: number
      lexicalSize: number
      fitMs: number
      fromCache: boolean
    }
  | {
      id: number
      ok: true
      type: "fitNat"
      engineVersion: string
      corpusSize: number
      fitMs: number
      fromCache: boolean
    }
  | {
      id: number
      ok: true
      type: "scoreCells"
      scores: DualCellScore[]
      tookMs: number
      isoTookMs: number
      natTookMs: number
    }
  | {
      id: number
      ok: true
      type: "localizeCells"
      reports: DualCellSpanReport[]
      tookMs: number
      isoTookMs: number
      natTookMs: number
    }
  | {
      id: number
      ok: true
      type: "dispose"
    }
  | {
      id: number
      ok: false
      error: string
    }

const CACHE_DB_NAME = "aquilla-health-wasm-index-v2"
const CACHE_STORE_NAME = "scorers"
const MAX_CACHED_ENTRIES = 20

let isoWasmReady: Promise<unknown> | null = null
let natWasmReady: Promise<unknown> | null = null
let activeIsoScorer: FastIsoScorer | null = null
let activeNatScorer: FastNatScorer | null = null

function ensureIsoWasm(): Promise<unknown> {
  if (!isoWasmReady) {
    isoWasmReady = initIsoWasm(isoWasmUrl).catch((err) => {
      isoWasmReady = null
      throw err
    })
  }
  return isoWasmReady
}

function ensureNatWasm(): Promise<unknown> {
  if (!natWasmReady) {
    natWasmReady = initNatWasm(natWasmUrl).catch((err) => {
      natWasmReady = null
      throw err
    })
  }
  return natWasmReady
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(CACHE_DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
          db.createObjectStore(CACHE_STORE_NAME, { keyPath: "key" })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function readCachedBlob(key: string): Promise<Uint8Array | null> {
  const db = await openCacheDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, "readonly")
      const req = tx.objectStore(CACHE_STORE_NAME).get(key)
      req.onsuccess = () => {
        const row = req.result as { bytes?: Uint8Array } | undefined
        resolve(row?.bytes instanceof Uint8Array ? row.bytes : null)
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function writeCachedBlob(key: string, bytes: Uint8Array): Promise<void> {
  const db = await openCacheDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, "readwrite")
      const store = tx.objectStore(CACHE_STORE_NAME)
      store.put({ key, bytes, updatedAt: Date.now() })
      const allReq = store.getAll()
      allReq.onsuccess = () => {
        const rows = (allReq.result as Array<{ key: string; updatedAt?: number }>) ?? []
        if (rows.length > MAX_CACHED_ENTRIES) {
          rows.sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))
          for (const old of rows.slice(0, rows.length - MAX_CACHED_ENTRIES)) {
            store.delete(old.key)
          }
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

async function handleRequest(req: FastIsoWorkerRequest): Promise<FastIsoWorkerResponse> {
  if (req.type === "dispose") {
    activeIsoScorer?.dispose()
    activeIsoScorer = null
    activeNatScorer?.dispose()
    activeNatScorer = null
    return { id: req.id, ok: true, type: "dispose" }
  }

  if (req.type === "fitIso") {
    await ensureIsoWasm()
    const t0 = performance.now()
    let scorer: FastIsoScorer | null = null
    let fromCache = false

    if (req.cacheKey && !req.bypassCache) {
      const cachedBytes = await readCachedBlob(`iso:${req.cacheKey}`)
      if (cachedBytes) {
        try {
          scorer = await deserializeIsoScorer(cachedBytes, { version: req.version })
          if (scorer) fromCache = true
        } catch {
          scorer = null
        }
      }
    }

    if (!scorer) {
      scorer = await createIsoScorer(req.pairs, {
        version: req.version,
        indexCap: req.indexCap === undefined ? FASTISO_INDEX_CAP : req.indexCap,
        maxLexicalPairs: req.maxLexicalPairs ?? FASTISO_MAX_LEXICAL_PAIRS,
        fitCal: true,
      })
      if (req.cacheKey) {
        try {
          void writeCachedBlob(`iso:${req.cacheKey}`, scorer.serialize())
        } catch {
          // Best-effort cache write
        }
      }
    }

    activeIsoScorer?.dispose()
    activeIsoScorer = scorer
    return {
      id: req.id,
      ok: true,
      type: "fitIso",
      engineVersion: scorer.engineVersion,
      corpusSize: scorer.corpusSize,
      lexicalSize: scorer.lexicalSize,
      fitMs: performance.now() - t0,
      fromCache,
    }
  }

  if (req.type === "fitNat") {
    await ensureNatWasm()
    const t0 = performance.now()
    let scorer: FastNatScorer | null = null
    let fromCache = false

    if (req.cacheKey && !req.bypassCache) {
      const cachedBytes = await readCachedBlob(`nat:${req.cacheKey}`)
      if (cachedBytes) {
        try {
          scorer = await deserializeNatScorer(cachedBytes, { version: "latest" })
          if (scorer) fromCache = true
        } catch {
          scorer = null
        }
      }
    }

    if (!scorer) {
      scorer = await createNatScorer(req.texts, {
        version: "latest",
        indexCap: req.indexCap === undefined ? FASTNAT_INDEX_CAP : req.indexCap,
      })
      if (req.cacheKey) {
        try {
          void writeCachedBlob(`nat:${req.cacheKey}`, scorer.serialize())
        } catch {
          // Best-effort cache write
        }
      }
    }

    activeNatScorer?.dispose()
    activeNatScorer = scorer
    return {
      id: req.id,
      ok: true,
      type: "fitNat",
      engineVersion: scorer.engineVersion,
      corpusSize: scorer.corpusSize,
      fitMs: performance.now() - t0,
      fromCache,
    }
  }

  if (req.type === "scoreCells") {
    const canIso = req.useIso && activeIsoScorer !== null
    const canNat = req.useNat && activeNatScorer !== null
    if (!canIso && !canNat) {
      return { id: req.id, ok: false, error: "No active health scorer initialized" }
    }

    const t0 = performance.now()
    let isoTookMs = 0
    let natTookMs = 0

    const isoResults: Array<ScoreBreakdown | undefined> = new Array(req.cells.length)
    if (canIso) {
      const tIso = performance.now()
      for (let i = 0; i < req.cells.length; i++) {
        const cell = req.cells[i]
        if (cell.source.trim() && cell.target.trim()) {
          isoResults[i] = activeIsoScorer!.score(cell.source, cell.target)
        }
      }
      isoTookMs = performance.now() - tIso
    }

    let natResults: NaturalnessBreakdown[] | null = null
    if (canNat) {
      const tNat = performance.now()
      natResults = activeNatScorer!.scoreBatch(req.cells.map((c) => c.target))
      natTookMs = performance.now() - tNat
    }

    const scores: DualCellScore[] = []
    for (let i = 0; i < req.cells.length; i++) {
      const isoBd = isoResults[i]
      const natBd = natResults ? natResults[i] : undefined
      const isoHealth = isoBd ? breakdownToHealthScore(isoBd) : undefined
      const natHealth = natBd ? naturalnessToHealthScore(natBd) : undefined
      const health = combineIsoNatHealth({
        isoHealth,
        natHealth,
        isoConformalP: isoBd?.conformalP,
        natConformalP: natBd?.conformalP,
      })
      if (health === undefined) continue
      scores.push({
        id: req.cells[i].id,
        health,
        ...(isoHealth !== undefined ? { isoHealth } : {}),
        ...(natHealth !== undefined ? { natHealth } : {}),
        ...(isoBd ? { isoBreakdown: isoBd } : {}),
        ...(natBd ? { natBreakdown: natBd } : {}),
      })
    }

    return {
      id: req.id,
      ok: true,
      type: "scoreCells",
      scores,
      tookMs: performance.now() - t0,
      isoTookMs,
      natTookMs,
    }
  }

  if (req.type === "localizeCells") {
    const canIso = req.useIso && activeIsoScorer !== null
    const canNat = req.useNat && activeNatScorer !== null
    if (!canIso && !canNat) {
      return { id: req.id, ok: false, error: "No active health scorer initialized" }
    }

    const t0 = performance.now()
    let isoTookMs = 0
    let natTookMs = 0
    const maxWindow = req.maxWindow ?? 2

    const reports: DualCellSpanReport[] = req.cells.map((cell) => ({ id: cell.id }))

    if (canIso) {
      const tIso = performance.now()
      for (let i = 0; i < req.cells.length; i++) {
        const cell = req.cells[i]
        if (cell.source.trim() && cell.target.trim()) {
          reports[i].isoReport = activeIsoScorer!.localizeSpans(cell.source, cell.target, maxWindow)
        }
      }
      isoTookMs = performance.now() - tIso
    }

    if (canNat) {
      const tNat = performance.now()
      for (let i = 0; i < req.cells.length; i++) {
        const cell = req.cells[i]
        if (cell.target.trim()) {
          reports[i].natReport = activeNatScorer!.localizeSpans(cell.target)
        }
      }
      natTookMs = performance.now() - tNat
    }

    return {
      id: req.id,
      ok: true,
      type: "localizeCells",
      reports,
      tookMs: performance.now() - t0,
      isoTookMs,
      natTookMs,
    }
  }

  return { id: (req as { id: number }).id, ok: false, error: "Unknown request" }
}

self.onmessage = (event: MessageEvent<FastIsoWorkerRequest>) => {
  const req = event.data
  void handleRequest(req)
    .then((res) => {
      self.postMessage(res)
    })
    .catch((err) => {
      self.postMessage({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      } satisfies FastIsoWorkerResponse)
    })
}
