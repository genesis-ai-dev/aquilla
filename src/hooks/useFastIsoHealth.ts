import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type {
  ParallelPair,
  ScoreBreakdown,
  SpanAnomalyReport,
} from "@frontierrnd/translation-consistency"
import type {
  NatSpanReport,
  NaturalnessBreakdown,
} from "@frontierrnd/translation-naturalness"
import type { CellSummary } from "./useActiveCellStore"
import type { HealthDisplaySpan } from "@/lib/richtext/rule-ranges"
import { isUnvalidatedAiDraft } from "@/lib/completion/draft-health-spans"
import {
  FASTISO_INDEX_CAP,
  FASTISO_MAX_LEXICAL_PAIRS,
  FASTISO_MIN_CORPUS_PAIRS,
  FASTNAT_INDEX_CAP,
  FASTNAT_MIN_CORPUS_LINES,
  fingerprintPairs,
  fingerprintTexts,
  mergeDualSpanReports,
  selectRepresentativePairs,
  selectRepresentativeTexts,
} from "@/lib/health/fastiso-mapping"
import {
  FastIsoWorkerClient,
  type FastIsoFitResult,
  type FastNatFitResult,
} from "@/lib/health/fastiso-worker-client"
import { useT } from "@/lib/i18n/I18nProvider"
import { fetchProjectValidatedCorpus } from "@/lib/health/fastiso-corpus"

const SCORE_CHUNK_SIZE = 400
const LOCALIZE_FLAGGED_THRESHOLD = 72
const LOCALIZE_MAX_BATCH = 60
const RESCORE_DEBOUNCE_MS = 600

export interface FastIsoHealthResult {
  healthMap: Map<string, number>
  breakdowns: Map<string, ScoreBreakdown>
  natBreakdowns: Map<string, NaturalnessBreakdown>
  spanReports: Map<string, SpanAnomalyReport>
  natSpanReports: Map<string, NatSpanReport>
  spansByCellId: Map<string, HealthDisplaySpan[]>
  corpusCount: number
}

function textHash(value: string): string {
  let h = 2166136261
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

/**
 * Combined client-side WASM translation health engine pairing:
 * - `@frontierrnd/translation-consistency` (vertical source->target consistency,
 *   1,000-cell representative echo index + up to 12,000-pair subword alignment)
 * - `@frontierrnd/translation-naturalness` (horizontal monolingual naturalness,
 *   up to 4,000 validated target lines + trust-calibrated sub-span localization)
 */
export function useFastIsoHealth(args: {
  projectId?: string
  fileId?: string
  lane?: string
  getToken?: () => Promise<string | null>
  cells: readonly CellSummary[]
  enabled: boolean
  focusedCellId?: string | null
}): FastIsoHealthResult {
  const { projectId, fileId, lane, getToken, cells, enabled, focusedCellId } = args

  const [healthMap, setHealthMap] = useState<Map<string, number>>(() => new Map())
  const [breakdowns, setBreakdowns] = useState<Map<string, ScoreBreakdown>>(() => new Map())
  const [natBreakdowns, setNatBreakdowns] = useState<Map<string, NaturalnessBreakdown>>(() => new Map())
  const [spanReports, setSpanReports] = useState<Map<string, SpanAnomalyReport>>(() => new Map())
  const [natSpanReports, setNatSpanReports] = useState<Map<string, NatSpanReport>>(() => new Map())
  const [spansByCellId, setSpansByCellId] = useState<Map<string, HealthDisplaySpan[]>>(() => new Map())
  const [corpusCount, setCorpusCount] = useState(0)
  const [remoteCorpus, setRemoteCorpus] = useState<{
    scope: string
    pairs: ParallelPair[]
  } | null>(null)

  const workerRef = useRef<FastIsoWorkerClient | null>(null)
  const getWorker = useCallback(() => {
    if (!workerRef.current) {
      workerRef.current = new FastIsoWorkerClient()
    }
    return workerRef.current
  }, [])

  useEffect(() => {
    return () => {
      workerRef.current?.dispose()
      workerRef.current = null
    }
  }, [])

  // A ref, so that a language change does not run the checks again.
  const t = useT()
  const tRef = useRef(t)

  const getTokenRef = useRef(getToken)
  useEffect(() => {
    getTokenRef.current = getToken
  }, [getToken])

  const {
    localValidatedPairs,
    localValidatedTargets,
    toScore,
    validatedIds,
    cellById,
    contentSig,
  } = useMemo(() => {
    if (!enabled) {
      return {
        localValidatedPairs: [] as ParallelPair[],
        localValidatedTargets: [] as string[],
        toScore: [] as CellSummary[],
        validatedIds: [] as string[],
        cellById: new Map<string, CellSummary>(),
        contentSig: "",
      }
    }

    const valPairs: ParallelPair[] = []
    const valTargets: string[] = []
    const scoreCells: CellSummary[] = []
    const valIds: string[] = []
    const byId = new Map<string, CellSummary>()
    let sigHash = 2166136261

    for (const cell of cells) {
      byId.set(cell.id, cell)
      const src = cell.original?.trim() ?? ""
      const tgt = cell.translated?.trim() ?? ""
      if (cell.status === "validated") {
        valIds.push(cell.id)
        if (tgt) valTargets.push(tgt)
        if (src && tgt) valPairs.push({ source: src, target: tgt })
      } else if (cell.status !== "empty" && tgt) {
        scoreCells.push(cell)
        const fp = textHash(`${cell.id}:${src}:${tgt}:${isUnvalidatedAiDraft(cell) ? 1 : 0}`)
        for (let i = 0; i < fp.length; i++) {
          sigHash ^= fp.charCodeAt(i)
          sigHash = Math.imul(sigHash, 16777619)
        }
      }
    }

    return {
      localValidatedPairs: valPairs,
      localValidatedTargets: valTargets,
      toScore: scoreCells,
      validatedIds: valIds,
      cellById: byId,
      contentSig: `${valIds.length}:${scoreCells.length}:${(sigHash >>> 0).toString(36)}`,
    }
  }, [enabled, cells])

  // Background cross-file validated corpus enrichment for synced multi-file projects.
  const projectScope = `${projectId ?? ""}|${lane ?? ""}`
  const hasTokenProvider = Boolean(getToken)
  useEffect(() => {
    if (!enabled || !projectId || !hasTokenProvider) {
      return
    }
    const ctrl = new AbortController()
    let cancelled = false

    void fetchProjectValidatedCorpus({
      projectId,
      lane,
      excludeFileId: fileId,
      getToken: () => getTokenRef.current?.() ?? Promise.resolve(null),
      signal: ctrl.signal,
    })
      .then((res) => {
        if (cancelled || ctrl.signal.aborted) return
        setRemoteCorpus({ scope: projectScope, pairs: res.pairs })
      })
      .catch(() => {
        // Non-fatal: open file's validated data still works locally.
      })

    return () => {
      cancelled = true
      ctrl.abort()
    }
  }, [enabled, projectId, fileId, lane, projectScope, hasTokenProvider])

  const effectiveRemote = enabled && projectId && hasTokenProvider && remoteCorpus?.scope === projectScope
    ? remoteCorpus
    : null

  const { isoPairs, natTexts, isoFp, natFp } = useMemo(() => {
    const remotePairs = effectiveRemote?.pairs ?? []
    const mergedValPairs = [...localValidatedPairs, ...remotePairs]
    const mergedValTargets = [...localValidatedTargets, ...remotePairs.map((p) => p.target)]

    const sampledPairs = selectRepresentativePairs(mergedValPairs, FASTISO_MAX_LEXICAL_PAIRS)
    const sampledTexts = selectRepresentativeTexts(mergedValTargets, FASTNAT_INDEX_CAP)
    return {
      isoPairs: sampledPairs,
      natTexts: sampledTexts,
      isoFp: `v:${fingerprintPairs(sampledPairs)}`,
      natFp: `v:${fingerprintTexts(sampledTexts)}`,
    }
  }, [effectiveRemote, localValidatedPairs, localValidatedTargets])

  const fittedIsoKeyRef = useRef<string | null>(null)
  const fittedIsoMetaRef = useRef<FastIsoFitResult | null>(null)
  const fittedNatKeyRef = useRef<string | null>(null)
  const fittedNatMetaRef = useRef<FastNatFitResult | null>(null)
  const localizedCacheRef = useRef<
    Map<string, { isoReport?: SpanAnomalyReport; natReport?: NatSpanReport; spans: HealthDisplaySpan[] }>
  >(new Map())
  const runGenRef = useRef(0)

  // After a language change, write the titles on screen again from the reports.
  useEffect(() => {
    if (tRef.current === t) return
    tRef.current = t
    localizedCacheRef.current.clear()
    setSpansByCellId((prev) => {
      const next = new Map(prev)
      for (const id of prev.keys()) {
        const cell = cellById.get(id)
        if (cell) next.set(id, mergeDualSpanReports(t, cell.translated, spanReports.get(id), natSpanReports.get(id)))
      }
      return next
    })
  }, [t, cellById, spanReports, natSpanReports])

  const canIso = isoPairs.length >= FASTISO_MIN_CORPUS_PAIRS
  const canNat = natTexts.length >= FASTNAT_MIN_CORPUS_LINES
  const hasCorpus = enabled && (canIso || canNat)

  // Main Fit + Score + Trust-Calibrated Span Localization pipeline
  useEffect(() => {
    if (!hasCorpus) return

    const validatedSeed = new Map<string, number>()
    for (const id of validatedIds) validatedSeed.set(id, 100)

    const gen = ++runGenRef.current
    const isoFitKey = `${projectScope}|latest|${isoFp}`
    const natFitKey = `${projectScope}|latest|${natFp}`
    const fitSig = `${canIso ? isoFitKey : "-"}|${canNat ? natFitKey : "-"}`

    const needIsoFit = canIso && (fittedIsoKeyRef.current !== isoFitKey || !fittedIsoMetaRef.current)
    const needNatFit = canNat && (fittedNatKeyRef.current !== natFitKey || !fittedNatMetaRef.current)
    const isSameFit = !needIsoFit && !needNatFit

    let timer: ReturnType<typeof setTimeout> | null = null

    const execute = async () => {
      const worker = getWorker()
      try {
        let isoMeta = fittedIsoMetaRef.current
        let natMeta = fittedNatMetaRef.current

        if (needIsoFit) {
          isoMeta = await worker.fitIso({
            version: "latest",
            pairs: isoPairs,
            indexCap: FASTISO_INDEX_CAP,
            maxLexicalPairs: FASTISO_MAX_LEXICAL_PAIRS,
            cacheKey: isoFitKey,
          })
          if (runGenRef.current !== gen) return
          fittedIsoKeyRef.current = isoFitKey
          fittedIsoMetaRef.current = isoMeta
          localizedCacheRef.current.clear()
        }

        if (needNatFit) {
          natMeta = await worker.fitNat({
            texts: natTexts,
            indexCap: FASTNAT_INDEX_CAP,
            cacheKey: natFitKey,
          })
          if (runGenRef.current !== gen) return
          fittedNatKeyRef.current = natFitKey
          fittedNatMetaRef.current = natMeta
          localizedCacheRef.current.clear()
        }

        const resolvedCorpusCount = Math.max(
          canIso ? (isoMeta?.lexicalSize ?? isoPairs.length) : 0,
          canNat ? (natMeta?.corpusSize ?? natTexts.length) : 0,
        )
        setCorpusCount(resolvedCorpusCount)

        const nextHealth = new Map<string, number>(validatedSeed)
        const nextIsoBreakdowns = new Map<string, ScoreBreakdown>()
        const nextNatBreakdowns = new Map<string, NaturalnessBreakdown>()

        for (let offset = 0; offset < toScore.length; offset += SCORE_CHUNK_SIZE) {
          if (runGenRef.current !== gen) return
          const slice = toScore.slice(offset, offset + SCORE_CHUNK_SIZE)
          const batch = await worker.scoreCells(
            slice.map((c) => ({ id: c.id, source: c.original, target: c.translated })),
            { useIso: canIso, useNat: canNat },
          )
          if (runGenRef.current !== gen) return
          for (const item of batch.scores) {
            nextHealth.set(item.id, item.health)
            if (item.isoBreakdown) nextIsoBreakdowns.set(item.id, item.isoBreakdown)
            if (item.natBreakdown) nextNatBreakdowns.set(item.id, item.natBreakdown)
          }
          if (toScore.length > SCORE_CHUNK_SIZE && offset + SCORE_CHUNK_SIZE < toScore.length) {
            setHealthMap(new Map(nextHealth))
          }
        }

        if (runGenRef.current !== gen) return
        setHealthMap(nextHealth)
        setBreakdowns(nextIsoBreakdowns)
        setNatBreakdowns(nextNatBreakdowns)

        // Prioritize trust-calibrated sub-span localization on the lowest-health
        // AI drafts no one has validated; no other cell shows highlights.
        const rankedFlagged: Array<{ cell: CellSummary; score: number }> = []
        for (const cell of toScore) {
          if (!isUnvalidatedAiDraft(cell)) continue
          const score = nextHealth.get(cell.id)
          if (score !== undefined && score < LOCALIZE_FLAGGED_THRESHOLD) {
            rankedFlagged.push({ cell, score })
          }
        }
        rankedFlagged.sort((a, b) => a.score - b.score)
        const toLocalize = rankedFlagged.slice(0, LOCALIZE_MAX_BATCH).map((r) => r.cell)

        if (toLocalize.length === 0) {
          setSpanReports(new Map())
          setNatSpanReports(new Map())
          setSpansByCellId(new Map())
          return
        }

        const nextIsoReports = new Map<string, SpanAnomalyReport>()
        const nextNatReports = new Map<string, NatSpanReport>()
        const nextSpans = new Map<string, HealthDisplaySpan[]>()
        const uncached: CellSummary[] = []

        for (const c of toLocalize) {
          const key = `${fitSig}|${c.id}|${textHash(c.original)}:${textHash(c.translated)}`
          const cached = localizedCacheRef.current.get(key)
          if (cached) {
            if (cached.isoReport) nextIsoReports.set(c.id, cached.isoReport)
            if (cached.natReport) nextNatReports.set(c.id, cached.natReport)
            if (cached.spans.length > 0) nextSpans.set(c.id, cached.spans)
          } else {
            uncached.push(c)
          }
        }

        if (uncached.length > 0) {
          const locRes = await worker.localizeCells(
            uncached.map((c) => ({ id: c.id, source: c.original, target: c.translated })),
            { useIso: canIso, useNat: canNat, maxWindow: 2 },
          )
          if (runGenRef.current !== gen) return
          for (const item of locRes.reports) {
            const c = cellById.get(item.id)
            if (!c) continue
            const spans = mergeDualSpanReports(tRef.current, c.translated, item.isoReport, item.natReport)
            const key = `${fitSig}|${c.id}|${textHash(c.original)}:${textHash(c.translated)}`
            localizedCacheRef.current.set(key, {
              isoReport: item.isoReport,
              natReport: item.natReport,
              spans,
            })
            if (item.isoReport) nextIsoReports.set(c.id, item.isoReport)
            if (item.natReport) nextNatReports.set(c.id, item.natReport)
            if (spans.length > 0) nextSpans.set(c.id, spans)
          }
        }

        if (runGenRef.current !== gen) return
        setSpanReports(nextIsoReports)
        setNatSpanReports(nextNatReports)
        setSpansByCellId(nextSpans)
      } catch (err) {
        if (runGenRef.current !== gen) return
        console.warn("[health-wasm] scoring failed:", err instanceof Error ? err.message : String(err))
      }
    }

    if (isSameFit) {
      timer = setTimeout(() => { void execute() }, RESCORE_DEBOUNCE_MS)
    } else {
      void execute()
    }

    return () => {
      if (timer !== null) clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, projectScope, fileId, isoFp, natFp, contentSig])

  // On-demand trust-calibrated span localization for the currently focused cell
  useEffect(() => {
    if (!enabled || !focusedCellId) return
    const canIso = Boolean(fittedIsoKeyRef.current)
    const canNat = Boolean(fittedNatKeyRef.current)
    if (!canIso && !canNat) return

    const cell = cellById.get(focusedCellId)
    if (!cell || !isUnvalidatedAiDraft(cell) || !cell.translated?.trim()) return

    const fitSig = `${canIso ? fittedIsoKeyRef.current : "-"}|${canNat ? fittedNatKeyRef.current : "-"}`
    const cacheKey = `${fitSig}|${cell.id}|${textHash(cell.original)}:${textHash(cell.translated)}`
    const cached = localizedCacheRef.current.get(cacheKey)
    if (cached) {
      if (cached.isoReport) {
        setSpanReports((prev) => {
          if (prev.get(cell.id) === cached.isoReport) return prev
          const next = new Map(prev)
          next.set(cell.id, cached.isoReport!)
          return next
        })
      }
      if (cached.natReport) {
        setNatSpanReports((prev) => {
          if (prev.get(cell.id) === cached.natReport) return prev
          const next = new Map(prev)
          next.set(cell.id, cached.natReport!)
          return next
        })
      }
      setSpansByCellId((prev) => {
        if (prev.get(cell.id) === cached.spans) return prev
        const next = new Map(prev)
        if (cached.spans.length > 0) next.set(cell.id, cached.spans)
        else next.delete(cell.id)
        return next
      })
      return
    }

    let cancelled = false
    const timer = setTimeout(() => {
      void getWorker()
        .localizeCells(
          [{ id: cell.id, source: cell.original, target: cell.translated }],
          { useIso: canIso, useNat: canNat, maxWindow: 2 },
        )
        .then((res) => {
          if (cancelled || res.reports.length === 0) return
          const rep = res.reports[0]
          const spans = mergeDualSpanReports(tRef.current, cell.translated, rep.isoReport, rep.natReport)
          localizedCacheRef.current.set(cacheKey, {
            isoReport: rep.isoReport,
            natReport: rep.natReport,
            spans,
          })
          if (rep.isoReport) {
            setSpanReports((prev) => {
              const next = new Map(prev)
              next.set(cell.id, rep.isoReport!)
              return next
            })
          }
          if (rep.natReport) {
            setNatSpanReports((prev) => {
              const next = new Map(prev)
              next.set(cell.id, rep.natReport!)
              return next
            })
          }
          setSpansByCellId((prev) => {
            const next = new Map(prev)
            if (spans.length > 0) next.set(cell.id, spans)
            else next.delete(cell.id)
            return next
          })
        })
        .catch(() => { /* ignore transient worker disposal */ })
    }, 250)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [enabled, focusedCellId, cellById, getWorker])

  const validatedOnlyHealthMap = useMemo(() => {
    const seed = new Map<string, number>()
    for (const id of validatedIds) seed.set(id, 100)
    return seed
  }, [validatedIds])

  return {
    healthMap: hasCorpus ? healthMap : validatedOnlyHealthMap,
    breakdowns: hasCorpus ? breakdowns : EMPTY_SCORE_MAP,
    natBreakdowns: hasCorpus ? natBreakdowns : EMPTY_NAT_SCORE_MAP,
    spanReports: hasCorpus ? spanReports : EMPTY_ISO_SPAN_MAP,
    natSpanReports: hasCorpus ? natSpanReports : EMPTY_NAT_SPAN_MAP,
    spansByCellId: hasCorpus ? spansByCellId : EMPTY_DISPLAY_SPAN_MAP,
    corpusCount: hasCorpus ? corpusCount : Math.max(isoPairs.length, natTexts.length),
  }
}

const EMPTY_SCORE_MAP = new Map<string, ScoreBreakdown>()
const EMPTY_NAT_SCORE_MAP = new Map<string, NaturalnessBreakdown>()
const EMPTY_ISO_SPAN_MAP = new Map<string, SpanAnomalyReport>()
const EMPTY_NAT_SPAN_MAP = new Map<string, NatSpanReport>()
const EMPTY_DISPLAY_SPAN_MAP = new Map<string, HealthDisplaySpan[]>()
