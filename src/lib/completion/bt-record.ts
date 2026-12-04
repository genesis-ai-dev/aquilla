/**
 * Back-translation of record — the persisted reading of a cell's translation.
 *
 * A reading is only trustworthy when the user can see:
 *   1. what produced it (AI vs a human correction)
 *   2. whether it still describes the text on screen
 *
 * The server pins each row to `targetEventId`. The client also stores `forText`
 * (the exact target string that was read) so unsaved drafts and event-id lag
 * cannot silently present an old reading as current.
 */

import { ownerScopedLocalStorageKey } from "@/lib/frontier/client-local-storage"

/**
 * What asked for a BT to be persisted: an explicit user action, or "live" —
 * the project turned on live back-translation and this browser just saved the
 * translation (see live-bt.ts). Never implied by a commit otherwise.
 */
export type BacktranslationActionSource = "read-back" | "refresh" | "regenerate" | "live"

export interface BacktranslationRecord {
  cellId: string
  btText: string
  /** Target commit this reading was pinned to. Empty when unknown. */
  targetEventId: string
  /**
   * Exact target text this reading describes. Empty only for server-hydrated
   * rows whose pin we have not yet compared to the live cell.
   */
  forText: string
  /** true = model-produced; false = a human corrected the reading. */
  polished: boolean
  author?: string
  createdAt: number
}

export interface BtFewShotExample {
  target: string
  backtranslation: string
}

const LS_PREFIX = "bt:"

/** Query string for the back-translations read. Absent lane is the default lane. */
export function backtranslationsReadQuery(lane: string): string {
  return lane ? `?lane=${encodeURIComponent(lane)}` : ""
}

function collapseWs(s: string): string {
  return s.trim().replace(/\s+/g, " ")
}

export function sameTargetText(a: string, b: string): boolean {
  return collapseWs(a) === collapseWs(b)
}

export function normalizeReading(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
}

/**
 * True when the AI reading and the project's statistical gloss disagree
 * enough to be worth showing. Agreement is quiet; disagreement is the clue.
 */
export function readingsDisagree(aiReading: string, statisticalGloss: string): boolean {
  const a = normalizeReading(aiReading)
  const b = normalizeReading(statisticalGloss)
  if (!a || !b) return false
  return a !== b
}

/**
 * AQU-2736: would this action replace a reading a person wrote? Refresh and
 * Regenerate ask first when it would; nothing else replaces one (live runs
 * skip it, see live-bt.ts).
 */
export function replacesHandCorrectedReading(
  cell: { backtranslation?: string; backtranslationPolished?: boolean },
  source: BacktranslationActionSource,
): boolean {
  return (source === "refresh" || source === "regenerate")
    && Boolean(cell.backtranslation?.trim())
    && cell.backtranslationPolished === false
}

/**
 * AQU-2736: what a tool's back-translation run (the extension bridge's
 * `backtranslation.run`) does for one line. A reading a translator wrote or
 * corrected by hand is never replaced by a tool: there is no one to ask, so it
 * is skipped. Otherwise: regenerate a reading the editor holds, read back a
 * line with none. The cached record is newer than the cell view when both
 * exist.
 */
export function toolBacktranslationRun(args: {
  cell: { backtranslation?: string; backtranslationPolished?: boolean }
  record: Pick<BacktranslationRecord, "btText" | "polished"> | undefined
}): "read-back" | "regenerate" | "skip" {
  if (holdsTranslatorReading(args)) return "skip"
  return args.record ? "regenerate" : "read-back"
}

/**
 * AQU-2736 review: what a tool's `backtranslation.save` does for one line. A
 * tool is not a translator: what it saves is stored as machine text
 * (`polished: true`, headed as the AI's), and it never replaces a reading a
 * translator wrote or corrected by hand — that is skipped, as a run is.
 */
export function toolBacktranslationSave(args: {
  cell: { backtranslation?: string; backtranslationPolished?: boolean }
  record: Pick<BacktranslationRecord, "btText" | "polished"> | undefined
}): { polished: true } | "skip" {
  return holdsTranslatorReading(args) ? "skip" : { polished: true }
}

/** The line's reading is a translator's. The cached record is newer than the
 *  cell view when both exist. */
function holdsTranslatorReading(args: {
  cell: { backtranslation?: string; backtranslationPolished?: boolean }
  record: Pick<BacktranslationRecord, "btText" | "polished"> | undefined
}): boolean {
  const reading = args.record
    ? { backtranslation: args.record.btText, backtranslationPolished: args.record.polished }
    : args.cell
  return replacesHandCorrectedReading(reading, "regenerate")
}

export function isBacktranslationStale(args: {
  record: BacktranslationRecord | undefined
  committedTranslated: string
  committedTargetEventId: string | undefined
  visibleTranslated: string
}): boolean {
  const { record, committedTranslated, committedTargetEventId, visibleTranslated } = args
  if (!record?.btText.trim()) return false

  const described = record.forText
    || (record.targetEventId
      && committedTargetEventId
      && record.targetEventId === committedTargetEventId
      ? committedTranslated
      : "")

  if (described) return !sameTargetText(described, visibleTranslated)

  // Server row with no forText and a pin that does not match the live head.
  if (record.targetEventId && committedTargetEventId) {
    return record.targetEventId !== committedTargetEventId
  }
  return true
}

export function overlayBacktranslation<T extends {
  id: string
  translated: string
  targetEventId?: string
}>(
  cell: T,
  record: BacktranslationRecord | undefined,
  projectId?: string | null,
  lane = "",
): T & {
  backtranslation?: string
  backtranslationForText?: string
  backtranslationTargetEventId?: string
  backtranslationPolished?: boolean
  backtranslationAuthor?: string
} {
  const resolved = record ?? (projectId ? readLocalBacktranslation(projectId, cell.id, lane) : undefined)
  if (!resolved?.btText) return cell

  const forText = resolved.forText
    || (resolved.targetEventId && cell.targetEventId && resolved.targetEventId === cell.targetEventId
      ? cell.translated
      : "")

  return {
    ...cell,
    backtranslation: resolved.btText,
    backtranslationForText: forText,
    backtranslationTargetEventId: resolved.targetEventId || undefined,
    backtranslationPolished: resolved.polished,
    backtranslationAuthor: resolved.author,
  }
}

export function localStorageKey(projectId: string, cellId: string, lane = ""): string {
  // The default lane keeps the original key so readings saved before lanes
  // still load. A named lane must not read or write that key.
  const lanePart = lane ? `${encodeURIComponent(lane)}:` : ""
  return ownerScopedLocalStorageKey(`${LS_PREFIX}${projectId}:${lanePart}${cellId}`)
}

export function readLocalBacktranslation(
  projectId: string,
  cellId: string,
  lane = "",
): BacktranslationRecord | undefined {
  if (typeof localStorage === "undefined") return undefined
  try {
    const raw = localStorage.getItem(localStorageKey(projectId, cellId, lane))
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Partial<BacktranslationRecord> & { btText?: string }
    if (!parsed.btText) return undefined
    return {
      cellId,
      btText: parsed.btText,
      targetEventId: parsed.targetEventId ?? "",
      forText: parsed.forText ?? "",
      polished: Boolean(parsed.polished),
      author: parsed.author,
      createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : 0,
    }
  } catch {
    return undefined
  }
}

export function writeLocalBacktranslation(
  projectId: string,
  record: BacktranslationRecord,
  lane = "",
): void {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(localStorageKey(projectId, record.cellId, lane), JSON.stringify(record))
  } catch {
    // quota / private browsing — the in-memory cache still holds the reading
  }
}

export function recordFromHydrationRow(row: {
  cellId: string
  targetEventId: string
  btText: string
  polished: boolean
  author: string
  createdAt: number
}): BacktranslationRecord {
  return {
    cellId: row.cellId,
    btText: row.btText,
    targetEventId: row.targetEventId,
    forText: "",
    polished: row.polished,
    author: row.author,
    createdAt: row.createdAt,
  }
}

/**
 * Few-shot examples for the LLM path. Human-corrected readings are the
 * statistical clue the model was missing — they teach project wording.
 * Stale rows (pin no longer matches the live target head) are skipped so
 * we never train the next reading on an outdated pair.
 */
export function selectBtFewShotExamples(args: {
  records: Iterable<BacktranslationRecord>
  corpusByCellId: ReadonlyMap<string, { translated?: string; targetEventId?: string }>
  currentCellId: string
  limit?: number
}): BtFewShotExample[] {
  const limit = args.limit ?? 4
  const corrected: BtFewShotExample[] = []
  const generated: BtFewShotExample[] = []

  for (const record of args.records) {
    if (record.cellId === args.currentCellId) continue
    if (!record.btText.trim()) continue
    const cell = args.corpusByCellId.get(record.cellId)
    const target = (record.forText || cell?.translated || "").trim()
    if (!target) continue
    if (record.targetEventId && cell?.targetEventId && record.targetEventId !== cell.targetEventId) {
      continue
    }
    const example = { target, backtranslation: record.btText.trim() }
    if (record.polished === false) corrected.push(example)
    else generated.push(example)
  }

  return [...corrected, ...generated].slice(0, limit)
}
