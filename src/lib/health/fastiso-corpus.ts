import type { ParallelPair } from "@frontierrnd/translation-consistency"
import { fetchFileCells, fetchProjectFiles } from "@/lib/sync/cells-read"
import type { CellRow, FileSummary } from "@/lib/sync/cells-read-types"
import { selectRepresentativePairs } from "./fastiso-mapping"

export interface ProjectCorpusResult {
  pairs: ParallelPair[]
  filesFetched: number
  totalValidatedFiles: number
  fetchMs: number
}

const MAX_FILES_TO_FETCH = 24
const MAX_PAGES_PER_FILE = 3
const MAX_FETCHED_PAIRS = 8000
const CONCURRENCY = 4

// In-memory cache per project+lane so switching files inside a project
// reuses the already-fetched cross-file validated corpus immediately.
const corpusCache = new Map<string, ProjectCorpusResult>()

function extractValidatedPairsFromRows(rows: readonly CellRow[]): ParallelPair[] {
  const sources = new Map<string, string>()
  const validatedTargets = new Map<string, string>()

  for (const row of rows) {
    if (row.side === "source") {
      if (row.value && row.value.trim()) sources.set(row.cellId, row.value)
    } else if (row.side === "target" && row.validated) {
      if (row.value && row.value.trim()) validatedTargets.set(row.cellId, row.value)
    }
  }

  const pairs: ParallelPair[] = []
  for (const [cellId, target] of validatedTargets) {
    const source = sources.get(cellId)
    if (source) pairs.push({ source, target })
  }
  return pairs
}

/** Evenly select up to `limit` files across sorted validated files for corpus spread. */
export function selectSpreadFiles(
  files: readonly FileSummary[],
  limit = MAX_FILES_TO_FETCH,
): FileSummary[] {
  const validated = files
    .filter((f) => !f.deletedAt && f.approvedCount > 0 && !f.anchorFileId)
    .sort((a, b) => a.name.localeCompare(b.name))

  if (validated.length <= limit) return validated
  const out: FileSummary[] = []
  const step = validated.length / limit
  for (let i = 0; i < limit; i++) {
    out.push(validated[Math.min(validated.length - 1, Math.floor(i * step))])
  }
  return out
}

export function clearProjectCorpusCache(projectId?: string): void {
  if (!projectId) {
    corpusCache.clear()
    return
  }
  for (const key of corpusCache.keys()) {
    if (key.startsWith(`${projectId}|`)) corpusCache.delete(key)
  }
}

/**
 * Fetch a representative cross-file validated corpus for `projectId` using the
 * existing deployed sync-worker read API (`GET /files` + `GET /files/:id/cells`).
 * Evenly samples across files with `approvedCount > 0` so FastIso's 1,000-cell
 * echo index and 12,000-pair IBM1 aligner span the entire project.
 */
export async function fetchProjectValidatedCorpus(args: {
  projectId: string
  lane?: string
  excludeFileId?: string
  getToken: () => Promise<string | null>
  signal?: AbortSignal
  forceRefresh?: boolean
}): Promise<ProjectCorpusResult> {
  const cacheKey = `${args.projectId}|${args.lane ?? ""}`
  if (!args.forceRefresh) {
    const cached = corpusCache.get(cacheKey)
    if (cached) return cached
  }

  const t0 = performance.now()
  const jwt = await args.getToken()
  if (!jwt || args.signal?.aborted) {
    return { pairs: [], filesFetched: 0, totalValidatedFiles: 0, fetchMs: performance.now() - t0 }
  }

  const allFiles = await fetchProjectFiles(args.projectId, jwt, {
    lane: args.lane || undefined,
  })
  if (args.signal?.aborted) {
    return { pairs: [], filesFetched: 0, totalValidatedFiles: 0, fetchMs: performance.now() - t0 }
  }

  const allValidated = allFiles.filter(
    (f) => !f.deletedAt && f.approvedCount > 0 && !f.anchorFileId,
  )
  const candidates = selectSpreadFiles(
    allValidated.filter((f) => f.fileId !== args.excludeFileId),
    MAX_FILES_TO_FETCH,
  )

  if (candidates.length === 0) {
    const emptyRes: ProjectCorpusResult = {
      pairs: [],
      filesFetched: 0,
      totalValidatedFiles: allValidated.length,
      fetchMs: performance.now() - t0,
    }
    corpusCache.set(cacheKey, emptyRes)
    return emptyRes
  }

  const collected: ParallelPair[] = []
  let filesFetched = 0
  let cursorIdx = 0

  async function workerLoop(): Promise<void> {
    while (cursorIdx < candidates.length) {
      if (args.signal?.aborted || collected.length >= MAX_FETCHED_PAIRS) return
      const file = candidates[cursorIdx++]
      let cursor: string | undefined
      let pages = 0
      const fileRows: CellRow[] = []
      try {
        do {
          if (args.signal?.aborted) return
          const page = await fetchFileCells(
            args.projectId,
            file.fileId,
            {
              paired: true,
              limit: 2000,
              cursor,
              lane: args.lane || undefined,
            },
            jwt!,
          )
          fileRows.push(...page.cells)
          cursor = page.nextCursor ?? undefined
          pages += 1
        } while (cursor && pages < MAX_PAGES_PER_FILE)
        const filePairs = extractValidatedPairsFromRows(fileRows)
        collected.push(...filePairs)
        filesFetched += 1
      } catch {
        // Best-effort cross-file enrichment: skip any unreadable file cleanly.
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, () => workerLoop()))

  const result: ProjectCorpusResult = {
    pairs: selectRepresentativePairs(collected, MAX_FETCHED_PAIRS),
    filesFetched,
    totalValidatedFiles: allValidated.length,
    fetchMs: performance.now() - t0,
  }
  if (!args.signal?.aborted) {
    corpusCache.set(cacheKey, result)
  }
  return result
}
