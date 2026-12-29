import { useEffect, useMemo, useRef, useState } from "react"
import type { CellSummary } from "./useActiveCellStore"
import { fetchCellConfidence } from "@/lib/sync/cell-confidence-read"

// PROTOTYPE (AD-14 health-as-confidence). Derives per-cell health on read from
// FTS5 similarity to validated cells, instead of the stored endorsement_count.
// Runs alongside the endorsement path for comparison; nothing is removed.
//
// Cost is one FTS5 MATCH per translated-unvalidated cell, so we cap each file's
// read rather than treating this as an all-cells aggregate.
const MAX_QUERY_CELLS = 100

// Content changes are scored after a quiet period, not per commit: the editor
// commits on idle while the user keeps typing, and every commit used to fire a
// fresh POST scoring up to 100 cells (the abort only cancels the client side —
// the server had already started the FTS5 work).
export const CONFIDENCE_RESCORE_DEBOUNCE_MS = 1_500

function textFingerprint(value: string): string {
  // Fast FNV-1a-style signature: enough to invalidate a read when source or
  // target text changes without retaining every full string in the effect key.
  let hash = 2166136261
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

/** True when `next` differs from `prev` only in `cellId`'s entry (present in both). */
function onlyCellChanged(prev: Map<string, string>, next: Map<string, string>, cellId: string): boolean {
  if (prev.size !== next.size || !prev.has(cellId) || !next.has(cellId)) return false
  for (const [id, fp] of next) {
    if (id !== cellId && prev.get(id) !== fp) return false
  }
  return true
}

export interface CellConfidenceResult {
  /** cellId → health 0..100. Validated→100; automatic scores are server-derived. */
  healthMap: Map<string, number>
  /** cellId → the best-covering validated neighbor (observability). */
  topNeighbor: Map<string, string | null>
  /** Latency of the last server batch, for measuring. */
  lastTookMs: number | null
}

/**
 * Optimistic + lazy: validated cells read 100 immediately (local knowledge),
 * so a just-validated cell snaps up with no round-trip. Untranslated cells are
 * intentionally absent because pre-translation evidence is calculated by the
 * editor from source-side retrieval support. Server confidence for translated,
 * unvalidated cells loads in and adjusts. Refetches when source/target content,
 * the query set, or validation state changes.
 *
 * Request shaping:
 *   - A new file / enable fires immediately.
 *   - Content or validation changes fire once after a trailing debounce.
 *   - Changes confined to the cell the user is currently editing
 *     (`focusedCellId`) are NOT scored — that cell's commits land on idle while
 *     typing continues. It is scored once focus leaves it (or anything else
 *     changes alongside it).
 */
export function useCellConfidence(args: {
  projectId?: string
  fileId?: string
  /** Mints a project-scoped sync-token (NOT the raw session JWT). */
  getToken?: () => Promise<string | null>
  cells: readonly CellSummary[]
  enabled: boolean
  /** Per-hop authority decay (project setting); server defaults to 0.8. */
  perHopDecay?: number
  /**
   * AQU-2096: propagation radius from validated anchors (project setting
   * "Max hops"); server defaults to 4. Part of the refetch key, so saving a
   * new value re-scores the file without a reload.
   */
  maxHops?: number
  /** The cell being edited right now; its mid-edit commits don't trigger a re-score. */
  focusedCellId?: string | null
}): CellConfidenceResult {
  const { projectId, fileId, getToken, cells, enabled, perHopDecay, maxHops, focusedCellId } = args
  const [healthMap, setHealthMap] = useState<Map<string, number>>(new Map())
  const [topNeighbor, setTopNeighbor] = useState<Map<string, string | null>>(new Map())
  const [lastTookMs, setLastTookMs] = useState<number | null>(null)

  // CellStore publishes immutable summary snapshots. Focus, token, and server
  // response renders can reuse this preparation; edits publish a new snapshot.
  const { toQuery, validatedSig, contentMap, contentSig } = useMemo(() => {
    if (!enabled) return {
      toQuery: [] as string[], validatedSig: "", contentMap: new Map<string, string>(), contentSig: "",
    }
    // AQU-646: `status` alone no longer implies "has text" — a line carrying only
    // a recording now reads as unvalidated rather than empty. Confidence is a
    // TEXT model, so it needs the text test explicitly or every dubbed-but-
    // unwritten line would be sent to the scorer with nothing to score.
    const toQuery = cells
      .filter((c) => c.status !== "validated" && c.status !== "empty" && Boolean(c.translated?.trim()))
      .map((c) => c.id)
      .slice(0, MAX_QUERY_CELLS)

    // Refetch key: file + which cells are validated (ground-truth anchors that
    // ripple out and shift neighbors' health) + which cells still need a score.
    const validatedSig = cells
      .filter((c) => c.status === "validated")
      .map((c) => c.id)
      .join(",")
    const querySet = new Set(toQuery)
    const contentMap = new Map<string, string>()
    for (const cell of cells) {
      if (querySet.has(cell.id)) {
        contentMap.set(cell.id, `${textFingerprint(cell.original)}:${textFingerprint(cell.translated)}`)
      }
    }
    const contentSig = Array.from(contentMap, ([id, fp]) => `${id}:${fp}`).join(",")
    return { toQuery, validatedSig, contentMap, contentSig }
  }, [cells, enabled])
  const scopeKey = `${projectId}|${fileId}|${perHopDecay ?? ""}|${maxHops ?? ""}`
  const sig = `${scopeKey}|${validatedSig}|${contentSig}`

  const cellsRef = useRef(cells)
  cellsRef.current = cells
  const getTokenRef = useRef(getToken)
  getTokenRef.current = getToken
  // What the last request actually scored: the full signature, plus the
  // validated set and per-cell content it was computed from.
  const scoredRef = useRef<{
    sig: string
    scopeKey: string
    validated: string
    content: Map<string, string>
  } | null>(null)
  const focusedRef = useRef(focusedCellId)
  focusedRef.current = focusedCellId
  const contentRef = useRef(contentMap)
  contentRef.current = contentMap
  const validatedRef = useRef(validatedSig)
  validatedRef.current = validatedSig

  useEffect(() => {
    // Fully inert when disabled: local-only projects retain their local health
    // path; synced projects use this evidence map as the ribbon source.
    if (!enabled) {
      scoredRef.current = null
      return
    }

    const last = scoredRef.current
    const sameScope = last !== null && last.scopeKey === scopeKey

    // Optimistic local seed (instant, no round-trip): a just-validated cell
    // snaps to 100 immediately, then the server ripple adjusts its neighbors.
    // Untranslated cells are skipped: no target exists to score yet. Within a
    // scope, merge onto the scores already fetched so a debounced (or skipped)
    // re-score doesn't blank the overlay; a new file starts from scratch.
    setHealthMap((prev) => {
      const next = sameScope ? new Map(prev) : new Map<string, number>()
      for (const c of cellsRef.current) {
        if (c.status === "validated") next.set(c.id, 100)
      }
      // AQU-2654: this effect re-runs on every focus change and every edit,
      // and almost always writes back what the map already holds. A fresh Map
      // with the same entries is a full workspace render (and every visible
      // row with it) for nothing.
      if (next.size === prev.size) {
        let same = true
        for (const [id, score] of next) {
          if (prev.get(id) !== score) { same = false; break }
        }
        if (same) return prev
      }
      return next
    })

    if (!projectId || !fileId || toQuery.length === 0) return

    if (last?.sig === sig) return
    // Mid-edit: the only difference from what was last scored is the focused
    // cell's own text. Score it when focus moves on.
    if (
      sameScope &&
      focusedRef.current &&
      last.validated === validatedRef.current &&
      onlyCellChanged(last.content, contentRef.current, focusedRef.current)
    ) {
      return
    }

    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout> | null = null
    const run = async () => {
      timer = null
      scoredRef.current = { sig, scopeKey, validated: validatedRef.current, content: contentRef.current }
      const token = await getTokenRef.current?.()
      if (!token || ctrl.signal.aborted) return
      try {
        const res = await fetchCellConfidence({ projectId, fileId, jwt: token, cellIds: toQuery, perHopDecay, maxHops, signal: ctrl.signal })
        setHealthMap((prev) => {
          const next = new Map(prev)
          for (const [cid, conf] of Object.entries(res.confidence)) {
            next.set(cid, Math.round(conf * 100))
          }
          return next
        })
        setTopNeighbor(() => {
          const next = new Map<string, string | null>()
          for (const [cid, d] of Object.entries(res.detail)) {
            next.set(cid, d.topCellId)
          }
          return next
        })
        setLastTookMs(res.tookMs)
      } catch (e) {
        if (e instanceof Error && e.name !== "AbortError") {
          console.warn("[cell-confidence] fetch failed:", e.message)
        }
      }
    }
    // First read for this file/scope is immediate; content churn is debounced.
    if (sameScope) timer = setTimeout(() => { void run() }, CONFIDENCE_RESCORE_DEBOUNCE_MS)
    else void run()
    return () => {
      if (timer !== null) clearTimeout(timer)
      ctrl.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, enabled, focusedCellId])

  return { healthMap, topNeighbor, lastTookMs }
}
