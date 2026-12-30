import { verifyTokenForProject } from '../auth'
import { canReadRequestedLane, visibleLanesForRead } from './lane-read-wall'
import { takeSoundsOnItsTrackSql } from '../../../db/shared/audio-progress'
import { planKeysJoinSql } from '../../../db/shared/plan-keys'
import { readLaneTag } from '../../../db/shared/lane-ref'
import { targetLaneDualReadBinds, targetLaneDualReadSql } from './lane-id-sql'
import { readCountStructuralCells, structuralPredicateSql } from './structural-cells'
import { visibleSourceSql } from './hidden-cells-scope'
import { liveSourceSql } from './tombstoned-cells-scope'
import { walkAnchorChain } from './cells-read-route'
import { loadEffectiveThreshold } from '../../../db/shared/validation-threshold'
import { bothApprovedFromHistogram } from '../../../src/lib/lanes/lane-delivers'
import { loadVirtualSourceFile, type ManifestR2Bucket } from '../../../db/shared/virtual-source-store'
import { resolveVirtualPlanKeys } from './virtual-progress'
import { STRUCTURAL_CELL_TYPES } from './structural-cells'

export interface ProgressReadEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  /** AQU-730: "1" enforces lane grants on this read. Unset = every lane (today). */
  LANE_READ_WALL?: string
  /** AQU-2459 Phase B: R2 bucket holding revision manifests for virtual source files. */
  SNAPSHOTS?: R2Bucket
}

interface ProgressRow {
  scope: 'file' | 'section' | 'book'
  section_key: string
  total_count: number | string
  filled_count: number | string
  validator_histogram: Record<string, number> | string | null
  // AQU-1083: the structural subset of the three above, recorded by the
  // projection whatever the policy says, so excluding headings is a
  // subtraction here rather than a reprojection over there. Optional because
  // plan-route builds rows by hand; absent reads as nothing to subtract.
  structural_count?: number | string | null
  structural_filled_count?: number | string | null
  structural_validator_histogram?: Record<string, number> | string | null
  revision: number | string | bigint
  // AQU-1098: written by the projection since 0088. Optional for the same
  // reason the structural trio is — a caller may build a row by hand.
  audio_count?: number | string | null
  audio_validated_count?: number | string | null
  // AQU-1278: the structural share of the audio pair (0094), subtracted by the
  // same policy that subtracts the text one. Absent on a row the backfill has
  // not reached yet, which reads as nothing to subtract — today's behaviour.
  structural_audio_count?: number | string | null
  structural_audio_validated_count?: number | string | null
  // AQU-490: buckets of the per-cell MINIMUM vote count across that cell's
  // selected dub takes. Optional for the same reason as the pair above — a row
  // the backfill has not reached reads as '{}', which is "nothing validated",
  // today's behaviour exactly.
  audio_validator_histogram?: ProgressRow['validator_histogram']
  structural_audio_validator_histogram?: ProgressRow['validator_histogram']
  /**
   * Media redesign slice 1: the joint text × audio histogram (migration 0187)
   * and its structural share, for `bothValidatedCount`. Optional like the
   * pairs above; absent reads as nothing done on both halves.
   */
  text_audio_validator_histogram?: ProgressRow['validator_histogram']
  structural_text_audio_validator_histogram?: ProgressRow['validator_histogram']
  /**
   * When the projection last rewrote this row — the ETag's backfill clock.
   *
   * `revision` cannot serve: it tracks the event sequence, and a BACKFILL
   * rewrites counts without emitting an event, so a client holding the
   * pre-backfill body revalidates its unchanged ETag and is handed a 304
   * forever. plan-route.ts has carried this second clock since AQU-1092 and
   * its comment names the failure; this route is the sibling that never got
   * it, which is how a filled-in audio column stayed invisible on the chapter
   * grid while the (uncached) book row showed it immediately.
   *
   * Optional, like the rest: a caller building a row by hand has no clock, and
   * absent reads as 0, which is the behaviour this route had before.
   */
  updated_at?: number | string | bigint | null
}

export interface ProgressCounts {
  totalCount: number
  filledCount: number
  validatedCount: number
  validationLevels: number[]
  /**
   * AQU-1098: source cells carrying a live dub take, and those where every
   * selected dub take has reached the project's required validator count.
   * Same rule the org portfolio counts by, so a chapter's audio and the
   * project's audio can never disagree.
   *
   * AQU-490 narrowed "carrying a take" to a selected DUB take — an imported
   * media file attaches the shared programme audio to every cell, which used
   * to make the whole file read as fully recorded — and turned "validated"
   * from a boolean stamp into a count against a threshold.
   */
  audioCount: number
  audioValidatedCount: number
  /**
   * The audio twin of validationLevels: how many cells have at least 1, 2, …
   * validators on every one of their selected dub takes. Cumulative, so a
   * reader can show a project's answer at any threshold without refetching.
   */
  audioValidationLevels: number[]
  /**
   * Media redesign slice 2: lines whose text has the required text validators
   * AND whose recording has the required audio validators — what a "Text and
   * audio" language counts as done (src/lib/lanes/lane-delivers.ts). Optional
   * so a body cached before it existed still parses; absent reads as 0.
   */
  bothValidatedCount?: number
}

export interface FileProgressResponse {
  fileId: string
  revision: number
  validationCount: number
  file: ProgressCounts
  sections: Array<{ key: string } & ProgressCounts>
  /** Present only while an additive migration has not yet been backfilled. */
  source?: 'projection' | 'file-counter-fallback'
}

export interface SectionProgressDetailResponse {
  fileId: string
  sectionKey: string
  revision: number
  validationCount: number
  verses: Array<{
    /**
     * AQU-1278: the SOURCE cell's id, so the plan board can deep-link the
     * editor (?cellId=<id>) at the first outstanding cell of a unit. It has to
     * come from the source row: the target join is a LEFT JOIN, so `t.cell_id`
     * is NULL for exactly the untranslated verses the link exists to reach.
     */
    cellId: string
    ref: string
    filled: boolean
    validated: boolean
    /**
     * AQU-1278, round 5: the verse's own takes, so the chapter card can list the
     * unrecorded verses the way it lists the unvalidated ones. Own cells only —
     * a dubbing project's takes live on its cue sheet, and a subtitle file has
     * no chapter card to draw them on.
     */
    recorded: boolean
    audioValidated: boolean
    /**
     * AQU-1493: a line added in the editor, with no verse reference of its
     * own, listed in the chapter it is counted with: the chapter of the line
     * above it (see inheritedKeysSql). Its `ref` is ''. Absent on every other
     * verse, and on a heading, which carries `structural` instead (`s6`).
     */
    unnumbered?: boolean
    /**
     * AQU-1493: a heading or title line (a `heading`/`paratext` cell, with or
     * without a reference of its own), so the chapter card can label its chip
     * "Heading" rather than "Unnumbered line" or a USFM id like "1:s1:1".
     * Absent on every other verse, and on every body before ETag shape `s6`.
     */
    structural?: boolean
  }>
}

/**
 * The four queues a plan link can point at, in the order the board names them:
 * text before audio, and within each, the job that unblocks the other first.
 * Mirrors `planOpenKind` on the client.
 */
export const PLAN_OPEN_KINDS = ['untranslated', 'unvalidated', 'unrecorded', 'unsigned'] as const
export type PlanOpenKind = (typeof PLAN_OPEN_KINDS)[number]
/**
 * Everywhere a plan link can land: the four queues, plus `first` — the unit's
 * first cell in document order, outstanding or not. That one exists for a
 * BOOK inside a Scripture file (Sam, 2026-09-17): the editor deep-links to a
 * cell and nothing else, so "open Revelation" can only mean "open the Bible
 * file at Revelation's first verse", and only the server knows which cell
 * that is.
 */
export const PLAN_LANDING_KINDS = [...PLAN_OPEN_KINDS, 'first'] as const
export type PlanLandingKind = (typeof PLAN_LANDING_KINDS)[number]

export interface PlanFirstOpenResponse {
  fileId: string
  /** The unit's section key: a book code, or '' for a whole file. */
  unit: string
  kind: PlanLandingKind
  /** The SOURCE cell to land on, or null when nothing in the unit is outstanding in that queue. */
  cellId: string | null
}

const PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/files\/([^/]+)\/progress$/
const SECTION_PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/files\/([^/]+)\/progress\/sections\/([^/]+)$/
const FIRST_OPEN_PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/files\/([^/]+)\/progress\/first-open$/
const MAX_VALIDATION_LEVELS = 15
const BOOK_ORDER = [
  'GEN','EXO','LEV','NUM','DEU','JOS','JDG','RUT','1SA','2SA','1KI','2KI','1CH','2CH','EZR','NEH','EST','JOB','PSA','PRO','ECC','SNG','ISA','JER','LAM','EZK','DAN','HOS','JOL','AMO','OBA','JON','MIC','NAM','HAB','ZEP','HAG','ZEC','MAL',
  'MAT','MRK','LUK','JHN','ACT','ROM','1CO','2CO','GAL','EPH','PHP','COL','1TH','2TH','1TI','2TI','TIT','PHM','HEB','JAS','1PE','2PE','1JN','2JN','3JN','JUD','REV',
]
export const BOOK_INDEX = new Map(BOOK_ORDER.map((book, index) => [book, index]))

function parseHistogram(raw: ProgressRow['validator_histogram']): Map<number, number> {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { value = null }
  }
  const out = new Map<number, number>()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [key, count] of Object.entries(value as Record<string, unknown>)) {
    const bucket = Number(key)
    const amount = Number(count)
    if (Number.isInteger(bucket) && bucket >= 0 && Number.isFinite(amount) && amount > 0) {
      out.set(bucket, amount)
    }
  }
  return out
}

/**
 * Cumulative "how many cells have at least N validators", from a histogram of
 * exact counts. Shared by the text and audio halves because the arithmetic is
 * the same; only the histogram and the threshold differ.
 */
function levelsFrom(histogram: Map<number, number>, count: number): number[] {
  const levelCap = Math.min(MAX_VALIDATION_LEVELS, Math.max(1, count))
  return Array.from({ length: levelCap }, (_, index) => {
    const threshold = index + 1
    let total = 0
    for (const [bucket, amount] of histogram) if (bucket >= threshold) total += amount
    return total
  })
}

/** Subtract one histogram from another bucket-wise, dropping empties. */
function subtractHistogram(from: Map<number, number>, take: Map<number, number>): void {
  for (const [bucket, amount] of take) {
    const remaining = (from.get(bucket) ?? 0) - amount
    if (remaining > 0) from.set(bucket, remaining)
    else from.delete(bucket)
  }
}

/**
 * The numbers a row reports, with the policy applied.
 *
 * Both thresholds are REQUIRED, and `countStructural` lost its default to make
 * them so. That is deliberate: the text side shipped a rebuild that replayed
 * at the default threshold and quietly un-validated every cell on a project
 * that required two reviewers, precisely because the count had somewhere safe
 * to fall back to. Here the compiler names every caller instead.
 */
export function counts(
  row: ProgressRow,
  validationCount: number,
  countStructural: boolean,
  validationCountAudio: number,
): ProgressCounts {
  const histogram = parseHistogram(row.validator_histogram)
  const audioHistogram = parseHistogram(row.audio_validator_histogram ?? null)
  if (!countStructural) {
    // Bucket-wise, because the levels are cumulative on read: a validated
    // chapter title would otherwise still be counted at every level below it.
    subtractHistogram(histogram, parseHistogram(row.structural_validator_histogram ?? null))
    subtractHistogram(
      audioHistogram,
      parseHistogram(row.structural_audio_validator_histogram ?? null),
    )
  }
  const levelCap = Math.min(MAX_VALIDATION_LEVELS, Math.max(1, validationCount))
  const audioLevelCap = Math.min(MAX_VALIDATION_LEVELS, Math.max(1, validationCountAudio))
  const validationLevels = levelsFrom(histogram, validationCount)
  const audioValidationLevels = levelsFrom(audioHistogram, validationCountAudio)
  const structuralTotal = countStructural ? 0 : Number(row.structural_count) || 0
  const structuralFilled = countStructural ? 0 : Number(row.structural_filled_count) || 0
  // AQU-1278: recorded headings leave the audio numbers with the headings
  // themselves. Before this the policy shrank the denominator and left the
  // numerator alone, so a book whose chapter headings were voiced reported
  // more audio than it had cells.
  const structuralAudio = countStructural ? 0 : Number(row.structural_audio_count) || 0
  const bothValidated = bothApprovedFromHistogram(
    row.text_audio_validator_histogram ?? null, validationCount, validationCountAudio,
  ) - (countStructural ? 0 : bothApprovedFromHistogram(
    row.structural_text_audio_validator_histogram ?? null, validationCount, validationCountAudio,
  ))
  return {
    // Clamped at zero: an un-backfilled row has structural counts of 0, but a
    // partially backfilled one must never report a negative denominator.
    totalCount: Math.max(0, (Number(row.total_count) || 0) - structuralTotal),
    filledCount: Math.max(0, (Number(row.filled_count) || 0) - structuralFilled),
    validatedCount: validationLevels[Math.min(levelCap, validationCount) - 1] ?? 0,
    validationLevels,
    audioCount: Math.max(0, (Number(row.audio_count) || 0) - structuralAudio),
    // AQU-490: read from the histogram at the project's threshold, NOT from
    // the stored audio_validated_count. That column is fixed at "one vote",
    // so on a project that asks for two it would report cells as validated
    // that the board and the gutter both call outstanding. It stays written
    // for readers that have not moved yet; nothing here consults it.
    audioValidatedCount:
      audioValidationLevels[Math.min(audioLevelCap, validationCountAudio) - 1] ?? 0,
    audioValidationLevels,
    bothValidatedCount: Math.max(0, bothValidated),
  }
}

/**
 * Book order, then chapter order. A key with no chapter number — a book's
 * front matter section ("GEN"), or a cell reference the importer shaped as
 * "GEN:h:1" — belongs to its BOOK and sorts BEFORE chapter 1, which is where
 * the editor shows it and where the file put it. It used to sort after the
 * last chapter, and with the whole value taken as the book name, after every
 * known book: "Go to first untranslated" walked past an untranslated title to
 * land on 1:1, or found nothing at all.
 */
export function compareSections(a: string, b: string): number {
  const parse = (value: string) => {
    const trimmed = value.trim()
    const match = /^(\S+)\s+(\d+)/.exec(trimmed)
    return match
      ? { book: match[1].toUpperCase(), chapter: Number(match[2]) }
      : { book: (trimmed.split(/[\s:]/)[0] ?? trimmed).toUpperCase(), chapter: -1 }
  }
  const left = parse(a)
  const right = parse(b)
  const leftBook = BOOK_INDEX.get(left.book)
  const rightBook = BOOK_INDEX.get(right.book)
  if (leftBook != null || rightBook != null) {
    if (leftBook == null) return 1
    if (rightBook == null) return -1
    if (leftBook !== rightBook) return leftBook - rightBook
  } else {
    const bookOrder = left.book.localeCompare(right.book)
    if (bookOrder !== 0) return bookOrder
  }
  return left.chapter - right.chapter || a.localeCompare(b)
}

/**
 * Document order for cells, as their references describe it. Verses sort by
 * number inside their chapter. Anything a chapter carries that is NOT a verse
 * — a heading ("GEN 1:0"), text before the first verse ("GEN 2"), a book's
 * front matter ("GEN:h:1") — sorts to the FRONT of its chapter or book, not
 * the back: that is where the file has it and where the editor draws it.
 * A one-chapter book's "TIT:4" is verse 4 of its only chapter.
 */
function compareCanonicalRefs(a: string, b: string): number {
  const parse = (value: string) => {
    const match = /^([^\s:]+)(?:\s+(\d+))?:(\d+)(?:-(\d+))?/.exec(value.trim())
    return match
      ? {
          section: match[2] != null ? `${match[1]} ${match[2]}` : match[1],
          verse: Number(match[3]),
          end: Number(match[4] ?? match[3]),
        }
      : { section: value, verse: -1, end: -1 }
  }
  const left = parse(a)
  const right = parse(b)
  return compareSections(left.section, right.section)
    || left.verse - right.verse
    || left.end - right.end
    || a.localeCompare(b)
}

/**
 * AQU-1771: project → org → 1, clamped to 1..15. Read through the STORED
 * generated columns on both settings tables, never the multi-MB blob.
 */
async function readSettingsCount(
  db: AquillaDb,
  projectId: string,
  key: 'validationCount' | 'validationCountAudio',
): Promise<number> {
  try {
    return Math.min(MAX_VALIDATION_LEVELS, await loadEffectiveThreshold(db, projectId, key))
  } catch {
    return 1
  }
}

export function readValidationCount(db: AquillaDb, projectId: string): Promise<number> {
  return readSettingsCount(db, projectId, 'validationCount')
}

/**
 * AQU-490: how many people must validate a TAKE. A separate setting from the
 * text count by Sam's ruling — a project can want two ears on a recording and
 * one on a translation — and clamped identically, because the same blob is
 * written by clients that do not clamp (a `999` reaches it today).
 */
export function readValidationCountAudio(db: AquillaDb, projectId: string): Promise<number> {
  return readSettingsCount(db, projectId, 'validationCountAudio')
}

/**
 * A cell's chapter key, as the projection derives it: everything before the
 * ':' of `canonical_ref` ("GEN 12" from "GEN 12:4"), or the whole ref where
 * there is no ':' (a bare "GEN"), or '' where there is no ref at all.
 */
function chapterKeySql(alias: string): string {
  return `BTRIM(CASE
                  WHEN POSITION(':' IN COALESCE(${alias}.canonical_ref, '')) > 0
                    THEN SPLIT_PART(${alias}.canonical_ref, ':', 1)
                  ELSE COALESCE(${alias}.canonical_ref, '')
                END)`
}

/**
 * Does the cell at (`fileExpr`, `cellExpr`) carry a live dub take — or, with
 * `signed`, one where EVERY selected dub take has reached the project's
 * required number of validators?
 *
 * The definitions are the projection's (`AUDIO_CTE_SQL`) and must stay in step
 * with it, or a queue sends somebody to a cell the board calls finished.
 * AQU-490 moved both: "recorded" excludes the imported source clip that sits
 * selected on every cell of a media file, and "signed" is a vote count against
 * a threshold rather than the `approved` boolean nothing ever wrote.
 *
 * `signed` is NOT EXISTS over the takes that fall short, not EXISTS over the
 * ones that pass: with two tracks on a line, "some take is validated" would
 * call the line done while a whole track went unheard.
 *
 * `threshold` is INTERPOLATED rather than bound. These fragments are spliced
 * into a column list whose binds are positional, and a `?` here would consume
 * whichever bind happened to be next. It is a clamped integer from
 * readValidationCountAudio, never user text.
 *
 * `laneSql` (AQU-1591) is interpolated for that same reason, and is why the
 * caller resolves the lane to its `lanes.id` with a query of its own rather than
 * binding the tag here: the id is an opaque value READ BACK FROM THE DATABASE
 * and re-checked against its character class, never the caller's `?lane=` text.
 * Without it this queue sent "go to the next unrecorded line" past every line
 * some OTHER language had voiced.
 */
function liveTakeSql(
  fileExpr: string,
  cellExpr: string,
  signed: boolean,
  threshold = 1,
  laneSql = '',
): string {
  const dubTake = `a.project_id = s.project_id AND a.file_id = ${fileExpr}
                     AND a.cell_id = ${cellExpr} AND a.deleted = 0
                     AND a.selected = 1 AND a.role = 'dub'${laneSql}`
  if (!signed) return `EXISTS (SELECT 1 FROM cell_audio a WHERE ${dubTake})`
  // ONE TAKE PER TRACK, the same rule AUDIO_CTE_SQL applies — and this is the
  // second of three readers that did not have it. A leftover generated voice
  // beside a real recording is silent, so nobody can judge it; counting it
  // here kept sending "go to the next unsigned recording" to lines the board
  // already called finished, which is the exact disagreement this function's
  // docstring warns about. Found by an adversarial review, 2026-09-22.
  return `(EXISTS (SELECT 1 FROM cell_audio a WHERE ${dubTake})
           AND NOT EXISTS (SELECT 1 FROM cell_audio a
                            WHERE ${dubTake}
                              AND ${takeSoundsOnItsTrackSql('a')}
                              AND a.validator_count < ${Math.max(1, Math.floor(threshold))}))`
}

/**
 * AQU-1591: the `laneSql` fragment {@link liveTakeSql} splices in, resolved
 * once per request.
 *
 * It is a FRAGMENT rather than a bind because its callers interpolate the take
 * expressions into column lists whose binds are positional — see liveTakeSql's
 * note. So the lane tag off the wire is never spliced; it is bound HERE, in a
 * point lookup on the lanes primary key, and only the opaque id that comes back
 * (re-checked against the 8-hex class src/lib/lanes/lane-id.ts generates) ever
 * reaches the SQL string.
 *
 * A NULL `lane_id` belongs to the DEFAULT lane, which is the batch backfill's
 * rule for an un-backfilled dub (AQU-1616) and the rule the per-file audio read
 * applies, so a take answers these queues the same before and after that PR.
 *
 * No lanes row: the project was never laned, so it has exactly one lane and
 * there is nothing to filter — the empty fragment, i.e. pre-1591 behavior.
 *
 * AQU-1977: a laned project asked for a tag none of its lanes carries reads NO
 * takes. Dropping the filter there counted every other language's takes as
 * this one's — the shape a request for '' had on every project made since
 * AQU-1594, which has no '' lane.
 */
async function takeLaneFilterSql(
  db: AquillaDb,
  projectId: string,
  lane: string,
): Promise<string> {
  const row = await db
    .prepare(
      `SELECT (SELECT id FROM lanes WHERE project_id = ? AND role = 'target' AND legacy_tag = ?) AS id,
              EXISTS (SELECT 1 FROM lanes WHERE project_id = ? AND role = 'target') AS laned`,
    )
    .bind(projectId, lane, projectId)
    .first<{ id: string | null; laned: boolean }>()
  const id = row?.id ?? ''
  if (!id) return row?.laned ? `
                     AND FALSE` : ''
  if (!/^[0-9a-f]{1,32}$/.test(id)) return ''
  return `
                     AND (a.lane_id = '${id}'${lane === '' ? ' OR a.lane_id IS NULL' : ''})`
}

interface FirstOpenRow {
  cell_id: string
  canonical_ref: string | null
  anchor_cell_id: string | null
  event_id: string
  start_ms: number | string | null
  // The queue-specific columns are selected ONLY for the queue that reads
  // them — see readFirstOpenCell. Absent means "this kind never asks".
  target_value?: string
  endorsement_count?: number | string
  has_take?: boolean
  take_signed?: boolean
  cues_unrecorded?: number | string
  cues_unsigned?: number | string
  // AQU-1493: where a line with no reference is counted, and where it sits.
  inherited_key?: string | null
  place_ref?: string | null
  inherited_depth?: number | string | null
}

/**
 * AQU-1493: where each line with no reference counts, as the full progress
 * recompute last stored it (`cell_plan_keys`), joined onto source cell `s` as
 * `ik`. Stored rather than walked here: on a whole Bible the walk alone took
 * longer than the rest of either read below.
 */
const PLAN_KEYS_JOIN = planKeysJoinSql('s', 'ik')
const INHERITED_COLUMNS = `ik.section_key AS inherited_key, ik.place_ref AS place_ref, ik.depth AS inherited_depth`

/**
 * AQU-1493: a row's place in a Scripture file. A referenced line sorts by its
 * own reference; a line with none by the reference it is placed against and
 * its signed depth from it (see `inheritedKeysSql`): a line counted with the
 * line above sits that many lines after it, a heading counted with the verse
 * below that many lines BEFORE it, so "The Seventh Day" lists right before
 * 2:1. One at the top of the file, counted as front matter, sorts first.
 */
function compareInFileOrder(
  a: { canonical_ref: string | null; place_ref?: string | null; inherited_depth?: number | string | null },
  b: { canonical_ref: string | null; place_ref?: string | null; inherited_depth?: number | string | null },
): number {
  const key = (r: typeof a) => r.canonical_ref
    ? { ref: r.canonical_ref, depth: 0 }
    : { ref: r.place_ref ?? '', depth: Number(r.inherited_depth ?? 0) }
  const ka = key(a)
  const kb = key(b)
  if (ka.ref !== kb.ref) {
    if (ka.ref === '') return -1
    if (kb.ref === '') return 1
    const byRef = compareCanonicalRefs(ka.ref, kb.ref)
    if (byRef !== 0) return byRef
  }
  return ka.depth - kb.depth
}

/**
 * The cells of one unit in DOCUMENT ORDER, decided the way the editor decides
 * it: Scripture by canonical reference, a timed file by its start times, and
 * anything else by walking the anchor chain. One rule per shape, and the
 * shape is read off the rows rather than off `files.kind`, which falls back
 * through `role` to 'codex' and cannot be trusted to say what a file is.
 */
function inDocumentOrder<T extends FirstOpenRow>(rows: T[]): T[] {
  if (rows.some((r) => r.canonical_ref)) {
    // AQU-1493: a line with no reference that the projection counts in a
    // chapter is walked where it sits, not after everything else.
    const placed = (r: T) => Boolean(r.canonical_ref) || r.inherited_key != null
    const withRef = rows.filter(placed).sort(compareInFileOrder)
    return [...withRef, ...rows.filter((r) => !placed(r))]
  }
  if (rows.some((r) => r.start_ms != null)) {
    const at = (r: T) => (r.start_ms == null ? Number.POSITIVE_INFINITY : Number(r.start_ms))
    return [...rows].sort((a, b) => at(a) - at(b))
  }
  return walkAnchorChain(rows)
}

/**
 * AQU-1278, round 5: the first cell of a unit that is outstanding in one
 * queue — where "Go to first untranslated / unvalidated / unrecorded /
 * take to sign off" lands.
 *
 * Server-side because only the server can answer it for every shape at once.
 * The client used to walk a book's chapters and read one chapter's verses,
 * which worked for Scripture and for nothing else: a Word document has no
 * chapters to walk and a subtitle file's sections are time buckets nobody
 * plans by, so on both the link opened the file and stopped. And audio could
 * never be asked at all — the verse detail carried no take state, and on a
 * dubbing project the takes are not even on this file.
 *
 * `unit` is the unit's section key: '' for a whole file, a book code for a
 * book inside a Scripture file (its scope is every chapter of that book plus
 * its bare front-matter key). THE CUE SHEET: where the file has an anchored
 * `audio-cues` sibling, a subtitle cell is "unrecorded" when a cue it links
 * to has no live take, and "unsigned" when a linked cue's take is not yet
 * selected and approved — the link lands on the subtitle cell, which is the
 * one the editor can open, and the cue is a click away from it. Newest sheet
 * wins, as everywhere. A subtitle cell with no linked cue has nothing to
 * record and is never a target.
 *
 * The structural policy applies: a heading the project does not count is not
 * a cell to be sent to.
 */
export async function readFirstOpenCell(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  unit: string,
  kind: PlanLandingKind,
  lane: string,
  r2?: ManifestR2Bucket,
): Promise<string | null> {
  // EACH QUEUE PAYS ONLY FOR ITS OWN QUESTION. This query walks every source
  // cell of the unit, so anything computed per row is multiplied by the file:
  // on a whole Bible that is tens of thousands of rows, and this runs on a
  // click. The text queues never read the audio columns, the audio queues
  // never read the target join, and `first` reads neither — so each column
  // and join below is included only for the queue that asks it. Measured on
  // the fixture Bible this took the common text-queue click from ~12ms to a
  // fraction of it; production files are twenty times that size.
  const wantsText = kind === 'untranslated' || kind === 'unvalidated'
  const wantsAudio = kind === 'unrecorded' || kind === 'unsigned'
  const [countStructural, validationCount, validationCountAudio, sheet, takeLaneSql, virtualFile] = await Promise.all([
    readCountStructuralCells(db, projectId),
    // Only the unvalidated queue compares endorsements against the threshold.
    kind === 'unvalidated' ? readValidationCount(db, projectId) : Promise.resolve(1),
    // ...and only `unsigned` compares take votes against the audio one.
    kind === 'unsigned' ? readValidationCountAudio(db, projectId) : Promise.resolve(1),
    // The cue sheet can only matter to the audio queues, and looking it up IS
    // the direct test for whether this unit records against one — no need to
    // guess from the file's kind.
    wantsAudio
      ? db.prepare(
          `SELECT id FROM files
            WHERE project_id = ? AND anchor_file_id = ? AND role = 'audio-cues' AND deleted_at IS NULL
            ORDER BY id DESC LIMIT 1`,
        ).bind(projectId, fileId).first<{ id: string }>()
      : Promise.resolve(null),
    // AQU-1591: this lane's take filter, interpolated into the fragments below.
    // Only the audio queues ask, and it is one point lookup on the lanes PK.
    wantsAudio ? takeLaneFilterSql(db, projectId, lane) : Promise.resolve(''),
    r2 ? loadVirtualSourceFile(db, r2, projectId, fileId) : Promise.resolve(null),
  ])
  const sheetId = sheet?.id ?? ''
  const onSheet = sheetId !== ''

  // AQU-2459 Phase B: virtual source file fast path.
  if (virtualFile) {
    const structuralSet = new Set<string>(STRUCTURAL_CELL_TYPES)
    const visible = virtualFile.rows.filter((r) => r.hidden_at == null && r.tombstoned_at == null)
    const { keys } = resolveVirtualPlanKeys(visible)
    const scoped = visible.filter((r) => {
      if (!countStructural && structuralSet.has(r.type ?? '')) return false
      if (!unit) return true
      const pk = keys.get(r.cell_id)
      const sec = pk?.sectionKey ?? ''
      return sec === unit || sec.startsWith(`${unit} `) || pk?.bookKey === unit
    })
    if (scoped.length === 0) return null
    if (kind === 'first') return scoped[0].cell_id

    const targetsByCell = new Map<string, { value: string; endorsements: number }>()
    if (wantsText) {
      const tRes = await db
        .prepare(
          `SELECT cell_id, value, endorsement_count FROM cells
            WHERE project_id = ? AND file_id = ? AND side = 'target' AND ${targetLaneDualReadSql()}`,
        )
        .bind(projectId, fileId, ...targetLaneDualReadBinds(projectId, lane))
        .all<{ cell_id: string; value: string; endorsement_count: number | string }>()
      for (const r of tRes.results ?? []) {
        targetsByCell.set(r.cell_id, { value: r.value, endorsements: Number(r.endorsement_count ?? 0) })
      }
    }
    const audioByCell = new Map<string, { hasTake: boolean; signed: boolean }>()
    if (wantsAudio && !onSheet) {
      const aRes = await db
        .prepare(
          `SELECT a.cell_id,
                  MAX(CASE WHEN a.deleted = 0 AND a.selected = 1 AND a.role = 'dub' THEN 1 ELSE 0 END) AS has_take,
                  MIN(CASE WHEN a.deleted = 0 AND a.selected = 1 AND a.role = 'dub' AND ${takeSoundsOnItsTrackSql('a')}
                           THEN a.validator_count END) AS min_votes
             FROM cell_audio a
            WHERE a.project_id = ? AND a.file_id = ? ${takeLaneSql}
            GROUP BY a.cell_id`,
        )
        .bind(projectId, fileId)
        .all<{ cell_id: string; has_take: number | string; min_votes: number | string | null }>()
      for (const r of aRes.results ?? []) {
        audioByCell.set(r.cell_id, {
          hasTake: Number(r.has_take) === 1,
          signed: r.min_votes != null && Number(r.min_votes) >= validationCountAudio,
        })
      }
    }
    for (const r of scoped) {
      const t = targetsByCell.get(r.cell_id)
      const filled = (t?.value ?? '').trim().length > 0
      const a = audioByCell.get(r.cell_id)
      if (kind === 'untranslated' && !filled) return r.cell_id
      if (kind === 'unvalidated' && filled && (t?.endorsements ?? 0) < validationCount) return r.cell_id
      if (kind === 'unrecorded' && !a?.hasTake) return r.cell_id
      if (kind === 'unsigned' && a?.hasTake && !a.signed) return r.cell_id
    }
    return null
  }
  const key = chapterKeySql('s')
  const linkedCues = (predicate: string) =>
    `(SELECT COUNT(*) FROM cell_links l
       WHERE l.project_id = s.project_id AND l.kind = 'text-audio' AND l.linked = 1
         AND l.from_file_id = s.file_id AND l.from_cell_id = s.cell_id AND l.to_file_id = ?
         AND ${predicate})`
  const cueTake = liveTakeSql('l.to_file_id', 'l.to_cell_id', false, 1, takeLaneSql)
  const cueSigned = liveTakeSql('l.to_file_id', 'l.to_cell_id', true, validationCountAudio, takeLaneSql)

  const columns = [`s.cell_id, s.canonical_ref, s.anchor_cell_id, s.event_id, s.start_ms`, INHERITED_COLUMNS]
  const binds: unknown[] = []
  if (wantsText) {
    columns.push(`COALESCE(t.value, '') AS target_value`,
      `COALESCE(t.endorsement_count, 0) AS endorsement_count`)
  }
  if (wantsAudio) {
    if (onSheet) {
      // On a cue-linked unit the takes live on the SHEET's cells; the unit's
      // own take state is meaningless and is not asked for.
      columns.push(`${linkedCues(`NOT ${cueTake}`)} AS cues_unrecorded`,
        `${linkedCues(`${cueTake} AND NOT ${cueSigned}`)} AS cues_unsigned`)
      binds.push(sheetId, sheetId)
    } else {
      columns.push(`${liveTakeSql('s.file_id', 's.cell_id', false, 1, takeLaneSql)} AS has_take`,
        `${liveTakeSql('s.file_id', 's.cell_id', true, validationCountAudio, takeLaneSql)} AS take_signed`)
    }
  }
  // AQU-1240 slice 7: the lane join dual-reads (lane_id once backfilled,
  // target_lang while it is still NULL) like every other hot read here.
  const targetJoin = wantsText
    ? `LEFT JOIN cells t
         ON t.project_id = s.project_id AND t.file_id = s.file_id
        AND t.cell_id = s.cell_id AND t.side = 'target' AND ${targetLaneDualReadSql('t')}`
    : ''
  if (wantsText) binds.push(...targetLaneDualReadBinds(projectId, lane))
  binds.push(projectId, fileId)
  if (unit) binds.push(unit, `${unit} %`, unit)

  const { results } = await db.prepare(
    `SELECT ${columns.join(`,
            `)}
       FROM cells s
       ${targetJoin}
       ${PLAN_KEYS_JOIN}
      WHERE s.project_id = ? AND s.file_id = ? AND s.side = 'source'
        ${unit
          // AQU-1493: a line with no reference belongs to the book it is counted
          // in (the line above it's; a heading's, the verse below it's), as the
          // projection counts it (`unitBookKeyExpr`). Without this the board
          // said "3 cells to translate" and its link found none.
          ? `AND (${key} = ? OR ${key} LIKE ? OR (${key} = '' AND SPLIT_PART(ik.section_key, ' ', 1) = ?))`
          : ''}
        ${countStructural ? '' : `AND NOT (${structuralPredicateSql('s')})`}
        -- AQU-1424: a parked cell is never the NEXT THING TO WORK ON, whatever
        -- state it is in. Unconditional, unlike the structural clause above it:
        -- that one is project policy, this one is a person taking the row out of
        -- the work, so no setting brings it back into this walk.
        AND ${visibleSourceSql('s')}
        -- Nor is a line the upstream deleted from a live link: progress no longer
        -- counts it, so a link sent there would land on work that is not there.
        AND ${liveSourceSql('s')}`,
  ).bind(...binds).all<FirstOpenRow>()

  const outstanding = (r: FirstOpenRow): boolean => {
    const filled = (r.target_value ?? '').trim().length > 0
    switch (kind) {
      case 'untranslated': return !filled
      case 'unvalidated': return filled && Number(r.endorsement_count ?? 0) < validationCount
      case 'unrecorded': return onSheet ? Number(r.cues_unrecorded ?? 0) > 0 : !r.has_take
      case 'unsigned': return onSheet ? Number(r.cues_unsigned ?? 0) > 0 : r.has_take === true && !r.take_signed
      // The unit's first cell, whatever its state — still in document order,
      // still under the structural policy, so a book opens at its first
      // COUNTED cell and not on a heading the project does not count.
      case 'first': return true
    }
  }
  return inDocumentOrder(results ?? []).find(outstanding)?.cell_id ?? null
}

export async function handleProgressReadRequest(
  request: Request,
  env: ProgressReadEnv,
): Promise<Response | null> {
  const url = new URL(request.url)
  const pathname = url.pathname
  const match = pathname.match(PATH_RE)
  const sectionMatch = pathname.match(SECTION_PATH_RE)
  const firstOpenMatch = pathname.match(FIRST_OPEN_PATH_RE)
  if ((!match && !sectionMatch && !firstOpenMatch) || request.method !== 'GET') return null
  if (!env.SYNC_SECRET_KEY) return new Response('SYNC_SECRET_KEY not configured', { status: 500 })
  if (!env.AQUILLA_PG) return new Response('AQUILLA_PG binding not configured', { status: 500 })

  const routeMatch = firstOpenMatch ?? sectionMatch ?? match!
  const projectId = decodeURIComponent(routeMatch[1])
  const fileId = decodeURIComponent(routeMatch[2])
  const authHeader = request.headers.get('Authorization') ?? ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null
  if (!token) return new Response('missing Authorization header', { status: 401 })
  const auth = await verifyTokenForProject(token, projectId, env.SYNC_SECRET_KEY)
  if (!auth.ok) return new Response(auth.reason, { status: auth.status })

  // AQU-538: progress is materialized per target-language lane; an explicit
  // ?lane=<tag> selects that lane's rows. AQU-1977: with none named, the
  // project's own default — its '' lane on an old project (byte-identical to
  // before), its first language on one made since AQU-1594, which has no ''.
  const lane = await readLaneTag(env.AQUILLA_PG, projectId, url.searchParams.get('lane'))

  // AQU-730: a restricted caller may read only a lane they were granted.
  // The file-counter fallback below answers a granted lane that has no
  // progress rows yet. It is the wrong body for a lane this caller cannot
  // see. 600+ stays unrestricted (visible === null).
  const visibleLanes = visibleLanesForRead(env.LANE_READ_WALL, auth.claims)
  const laneAllowed = await canReadRequestedLane(env.AQUILLA_PG, projectId, visibleLanes, lane)
  if (!laneAllowed) {
    const hiddenHeaders = { 'Cache-Control': 'private, no-store' }
    if (firstOpenMatch) {
      const kindParam = url.searchParams.get('kind') ?? ''
      const kind = (PLAN_LANDING_KINDS as readonly string[]).includes(kindParam)
        ? kindParam as PlanLandingKind
        : 'first'
      const body: PlanFirstOpenResponse = {
        fileId,
        unit: (url.searchParams.get('unit') ?? '').trim(),
        kind,
        cellId: null,
      }
      return Response.json(body, { headers: hiddenHeaders })
    }
    if (sectionMatch) {
      const body: SectionProgressDetailResponse = {
        fileId,
        sectionKey: decodeURIComponent(sectionMatch[3]).trim(),
        revision: 0,
        validationCount: 1,
        verses: [],
      }
      return Response.json(body, { headers: hiddenHeaders })
    }
    const body: FileProgressResponse = {
      fileId,
      revision: 0,
      validationCount: 1,
      file: {
        totalCount: 0, filledCount: 0, validatedCount: 0, validationLevels: [0],
        audioCount: 0, audioValidatedCount: 0, audioValidationLevels: [0],
      },
      sections: [],
      source: 'projection',
    }
    return Response.json(body, { headers: hiddenHeaders })
  }

  if (firstOpenMatch) {
    const unit = (url.searchParams.get('unit') ?? '').trim()
    const kindParam = url.searchParams.get('kind') ?? ''
    if (!(PLAN_LANDING_KINDS as readonly string[]).includes(kindParam)) {
      return new Response(`unknown kind: ${kindParam}`, { status: 400 })
    }
    const kind = kindParam as PlanLandingKind
    const cellId = await readFirstOpenCell(env.AQUILLA_PG, projectId, fileId, unit, kind, lane, env.SNAPSHOTS)
    const body: PlanFirstOpenResponse = { fileId, unit, kind, cellId }
    // A click, not a poll: no ETag, and nothing to keep — the answer moves
    // with every edit and the reader is about to be taken to it.
    return Response.json(body, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (sectionMatch) {
    const sectionKey = decodeURIComponent(sectionMatch[3]).trim()
    // Both of these are read BEFORE the batch rather than inside it: each is
    // interpolated into the SQL below, so it has to exist before the string
    // does. The text threshold is only compared to a column afterwards, which
    // is why it can still ride along in the Promise.all.
    const [countStructural, validationCountAudio, takeLaneSql, virtualFile] = await Promise.all([
      readCountStructuralCells(env.AQUILLA_PG, projectId),
      readValidationCountAudio(env.AQUILLA_PG, projectId),
      // AQU-1591: and for the same reason — the take fragments below are
      // interpolated, so the lane they filter on has to be resolved first.
      takeLaneFilterSql(env.AQUILLA_PG, projectId, lane),
      env.SNAPSHOTS ? loadVirtualSourceFile(env.AQUILLA_PG, env.SNAPSHOTS, projectId, fileId) : Promise.resolve(null),
    ])

    const [rowsResult, validationCount, revisionRow] = await Promise.all([
      virtualFile
        ? (async () => {
            const structuralSet = new Set<string>(STRUCTURAL_CELL_TYPES)
            const visible = virtualFile.rows.filter((r) => r.hidden_at == null && r.tombstoned_at == null)
            const { keys } = resolveVirtualPlanKeys(visible)
            const matching = visible.filter((r) => {
              if (!countStructural && structuralSet.has(r.type ?? '')) return false
              return keys.get(r.cell_id)?.sectionKey === sectionKey
            })
            const [tRes, aRes] = await Promise.all([
              env.AQUILLA_PG!.prepare(
                `SELECT cell_id, value, endorsement_count FROM cells
                  WHERE project_id = ? AND file_id = ? AND side = 'target' AND ${targetLaneDualReadSql()}`,
              )
                .bind(projectId, fileId, ...targetLaneDualReadBinds(projectId, lane))
                .all<{ cell_id: string; value: string; endorsement_count: number | string }>(),
              env.AQUILLA_PG!.prepare(
                `SELECT a.cell_id,
                        MAX(CASE WHEN a.deleted = 0 AND a.selected = 1 AND a.role = 'dub' THEN 1 ELSE 0 END) AS has_take,
                        MIN(CASE WHEN a.deleted = 0 AND a.selected = 1 AND a.role = 'dub' AND ${takeSoundsOnItsTrackSql('a')}
                                 THEN a.validator_count END) AS min_votes
                   FROM cell_audio a
                  WHERE a.project_id = ? AND a.file_id = ? ${takeLaneSql}
                  GROUP BY a.cell_id`,
              )
                .bind(projectId, fileId)
                .all<{ cell_id: string; has_take: number | string; min_votes: number | string | null }>(),
            ])
            const tByCell = new Map((tRes.results ?? []).map((r) => [r.cell_id, r]))
            const aByCell = new Map((aRes.results ?? []).map((r) => [r.cell_id, r]))
            return {
              results: matching.map((r) => {
                const t = tByCell.get(r.cell_id)
                const a = aByCell.get(r.cell_id)
                return {
                  cell_id: r.cell_id,
                  canonical_ref: r.canonical_ref,
                  structural: structuralSet.has(r.type ?? ''),
                  inherited_key: null,
                  place_ref: null,
                  inherited_depth: null,
                  target_value: t?.value ?? '',
                  endorsement_count: t?.endorsement_count ?? 0,
                  has_take: Number(a?.has_take ?? 0) === 1,
                  take_signed: a?.min_votes != null && Number(a.min_votes) >= validationCountAudio,
                }
              }),
            }
          })()
        : env.AQUILLA_PG.prepare(
        `SELECT s.cell_id,
                s.canonical_ref,
                ${structuralPredicateSql('s')} AS structural,
                ${INHERITED_COLUMNS},
                COALESCE(t.value, '') AS target_value,
                COALESCE(t.endorsement_count, 0) AS endorsement_count,
                ${liveTakeSql('s.file_id', 's.cell_id', false, 1, takeLaneSql)} AS has_take,
                ${liveTakeSql('s.file_id', 's.cell_id', true, validationCountAudio, takeLaneSql)} AS take_signed
           FROM cells s
           LEFT JOIN cells t
             ON t.project_id = s.project_id
            AND t.file_id = s.file_id
            AND t.cell_id = s.cell_id
            AND t.side = 'target'
            AND ${targetLaneDualReadSql('t')}
           ${PLAN_KEYS_JOIN}
          WHERE s.project_id = ? AND s.file_id = ? AND s.side = 'source'
            -- AQU-1493: and the lines with no reference the projection counts
            -- in this chapter, so the list and the chapter's own count agree.
            -- A line's own reference wins over a stored placement.
            AND (${chapterKeySql('s')} = ? OR (${chapterKeySql('s')} = '' AND ik.section_key = ?))
            ${countStructural ? '' : `AND NOT (${structuralPredicateSql('s')})`}
            -- AQU-1424: and it is not one of the chapter's cells here either, so
            -- this detail read agrees with the projection's own count for the
            -- same chapter rather than listing a row the fraction excluded. The
            -- same goes for a line the upstream deleted from a live link.
            AND ${visibleSourceSql('s')}
            AND ${liveSourceSql('s')}`,
      ).bind(
        ...targetLaneDualReadBinds(projectId, lane), projectId, fileId, sectionKey, sectionKey,
      ).all<{
        cell_id: string
        canonical_ref: string | null
        structural: boolean | null
        inherited_key: string | null
        place_ref: string | null
        inherited_depth: number | string | null
        target_value: string
        endorsement_count: number | string
        has_take: boolean
        take_signed: boolean
      }>(),
      readValidationCount(env.AQUILLA_PG, projectId),
      env.AQUILLA_PG.prepare(
        `SELECT revision, updated_at FROM file_section_progress
          WHERE project_id = ? AND file_id = ? AND scope = 'section' AND section_key = ?
            AND ${targetLaneDualReadSql()}`,
      ).bind(projectId, fileId, sectionKey, ...targetLaneDualReadBinds(projectId, lane)).first<{
        revision: number | string | bigint
        updated_at: number | string | bigint | null
      }>(),
    ])
    const revision = Number(revisionRow?.revision) || 0
    // The same backfill clock the file-level key below carries, and needed for
    // the same reason twice over: these verses are read LIVE from cells and
    // cell_audio, so a backfill that rewrites validator counts changes this
    // body without touching an event. Harmless today only because this call is
    // uncached on the client — which is a fact about one caller, not a
    // property of the key.
    const progressUpdatedAt = Number(revisionRow?.updated_at) || 0
    // Default lane ('') keeps the legacy etag byte-for-byte; non-default lanes
    // append a lane segment so caches never cross lanes.
    const laneTag = lane ? `:lane:${encodeURIComponent(lane)}` : ''
    // The policy is part of the cache key. Without it a reader who flips the
    // switch keeps being served the arrangement they just changed away from.
    const structuralTag = countStructural ? '' : ':nostruct'
    // `s2` marks the response SHAPE, the way the file-level ETag below has since
    // AQU-1098. This key went without a shape marker for as long as the shape
    // never changed; the day it did — AQU-1278 adding `cellId` to every verse —
    // it needed one, because nothing else in the key moves when only the shape
    // moves. Revision, validationCount, the policy and the lane are all
    // properties of the DATA, so a client holding a pre-cellId body would have
    // been handed a 304 forever and the plan board's "go to the first
    // outstanding cell" link would have silently done nothing, on exactly the
    // chapters a user had already looked at. `s3` is the same lesson applied
    // again, for the two audio flags each verse carries now.
    //
    // AQU-490 needs BOTH halves of that. `va` joins the key because take_signed
    // is now computed against the audio threshold, so raising it changes the
    // body with no data write to move `revision`. And `s4` because the meaning
    // of take_signed changed under clients holding an `s3` body: same field,
    // same type, different question — the one kind of change a revision can
    // never express. `s5` (AQU-1493): the list gained its unnumbered lines.
    // `s6` (AQU-1493): headings count with the verse below them, so the same
    // revision now lists different lines, and each heading carries `structural`
    // instead of `unnumbered`. The client cache is durable, so without the bump
    // a chapter looked at before the deploy keeps its old list.
    const etag = `"progress:${fileId}:${encodeURIComponent(sectionKey)}:${revision}:u${progressUpdatedAt}:v${validationCount}:va${validationCountAudio}:s6${structuralTag}${laneTag}"`
    if (request.headers.get('If-None-Match') === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'private, no-cache' } })
    }
    const body: SectionProgressDetailResponse = {
      fileId,
      sectionKey,
      revision,
      validationCount,
      verses: rowsResult.results
        .filter((row) => Boolean(row.canonical_ref) || row.inherited_key != null)
        .sort(compareInFileOrder)
        .map((row) => ({
          cellId: row.cell_id,
          ref: row.canonical_ref ?? '',
          filled: row.target_value.trim().length > 0,
          validated: row.target_value.trim().length > 0 && Number(row.endorsement_count) >= validationCount,
          recorded: row.has_take,
          audioValidated: row.take_signed,
          // A heading is labelled as a heading wherever it counts, and is
          // never one of the "unnumbered lines" (lines added in the editor).
          ...(row.structural
            ? { structural: true }
            : row.canonical_ref ? {} : { unnumbered: true }),
        })),
    }
    return Response.json(body, { headers: { ETag: etag, 'Cache-Control': 'private, no-cache' } })
  }

  const countStructural = await readCountStructuralCells(env.AQUILLA_PG, projectId)
  const [rowsResult, validationCount, validationCountAudio] = await Promise.all([
    env.AQUILLA_PG
      .prepare(
        `SELECT scope, section_key, total_count, filled_count, validator_histogram,
                structural_count, structural_filled_count, structural_validator_histogram,
                revision, audio_count, audio_validated_count,
                structural_audio_count, structural_audio_validated_count,
                audio_validator_histogram, structural_audio_validator_histogram,
                text_audio_validator_histogram, structural_text_audio_validator_histogram,
                updated_at
           FROM file_section_progress
          WHERE project_id = ? AND file_id = ? AND ${targetLaneDualReadSql()}`,
      )
      .bind(projectId, fileId, ...targetLaneDualReadBinds(projectId, lane))
      .all<ProgressRow>(),
    readValidationCount(env.AQUILLA_PG, projectId),
    readValidationCountAudio(env.AQUILLA_PG, projectId),
  ])

  let rows = rowsResult.results
  let source: FileProgressResponse['source'] = 'projection'
  if (rows.length === 0) {
    const fallback = await env.AQUILLA_PG
      .prepare(
        `SELECT f.cell_count AS total_count, f.filled_count, f.approved_count,
                f.structural_cell_count, f.structural_filled_count, f.structural_approved_count,
                (SELECT COUNT(*) FROM lanes l
                  WHERE l.project_id = f.project_id AND l.role = 'target') AS target_lanes,
                GREATEST(
                  COALESCE((SELECT MAX(server_seq) FROM events WHERE project_id = f.project_id AND file_id = f.id), 0),
                  COALESCE((SELECT rebuilt_seq FROM project_seq_counters WHERE project_id = f.project_id), 0)
                ) AS revision
           FROM files f WHERE f.project_id = ? AND f.id = ?`,
      )
      .bind(projectId, fileId)
      .first<{
        total_count: number; filled_count: number; approved_count: number
        structural_cell_count: number; structural_filled_count: number
        structural_approved_count: number; target_lanes: number; revision: number
      }>()
    if (!fallback) return new Response('file not found', { status: 404 })
    // files.filled_count and files.approved_count sum every target lane. With
    // at most one target lane — none yet counts as one, an archived lane
    // still counts — that sum is the lane, and it is the only fill before
    // the first progress row. The histogram parks every approved cell at the
    // threshold, and the structural one the same way, so the subtraction
    // lines up on a bucket. Two or more target lanes make the sum another
    // lane's work, so those numerators are empty. The denominator is
    // files.cell_count either way.
    const singleLane = Number(fallback.target_lanes) <= 1
    const histogram = singleLane && fallback.approved_count > 0
      ? { [String(validationCount)]: fallback.approved_count }
      : {}
    const structuralHistogram = singleLane && fallback.structural_approved_count > 0
      ? { [String(validationCount)]: fallback.structural_approved_count }
      : {}
    rows = [{
      scope: 'file', section_key: '', total_count: fallback.total_count,
      filled_count: singleLane ? fallback.filled_count : 0,
      validator_histogram: histogram,
      structural_count: fallback.structural_cell_count,
      structural_filled_count: singleLane ? fallback.structural_filled_count : 0,
      structural_validator_histogram: structuralHistogram,
      revision: fallback.revision,
      // `files` carries no audio rollup — the projection is the only source,
      // and this branch runs only before it has been backfilled.
      audio_count: 0, audio_validated_count: 0,
      structural_audio_count: 0, structural_audio_validated_count: 0,
    }]
    source = 'file-counter-fallback'
  }

  const fileRow = rows.find((row) => row.scope === 'file')
  if (!fileRow) return new Response('progress backfill pending', { status: 503 })
  const revision = Math.max(0, ...rows.map((row) => Number(row.revision) || 0))
  // THE BACKFILL CLOCK, and the reason it is here rather than folded into the
  // revision: a recompute rewrites these rows without emitting an event, so
  // `revision` does not move and every cached body revalidates true. The
  // client cache this feeds is DURABLE (IndexedDB, per account, per file), so
  // a false 304 is not a stale second — it is stale until someone clears the
  // store. Found on the chapter grid reading 0 recorded / 0 validated for a
  // whole book whose rows were correct in the database (AQU-490, 2026-09-21).
  // plan-route.ts already carries this exact clock; this route is its sibling.
  const progressUpdatedAt = Math.max(0, ...rows.map((row) => Number(row.updated_at) || 0))
  // A backfill can replace the rollout fallback without advancing the event
  // sequence. Include the source so clients cannot retain an empty fallback
  // through a false 304 after projection rows appear.
  const laneTag = lane ? `:lane:${encodeURIComponent(lane)}` : ''
  // `s3` marks the response SHAPE. Without it a client holding a cached body
  // from an older shape would 304 and keep it forever: the shape changed
  // without the revision moving. The structural policy is part of the key for
  // the same reason — flipping it changes every number without moving the
  // revision either. s2 = audio counts added (AQU-1098); s3 = recorded
  // headings left those counts (AQU-1278), which the 0094 backfill applies to
  // existing rows without touching a single event sequence. s4 = AQU-490:
  // audioValidationLevels joins the body, audioValidatedCount is now measured
  // against a threshold, and audioCount stopped counting imported source
  // clips — three changes the 0096 backfill likewise makes with no event.
  // s5 = media redesign: bothValidatedCount joins the body.
  const structuralTag = countStructural ? '' : ':nostruct'
  const etag = `"progress:${fileId}:${revision}:u${progressUpdatedAt}:v${validationCount}:va${validationCountAudio}:${source === 'projection' ? 'p' : 'f'}:s5${structuralTag}${laneTag}"`
  if (request.headers.get('If-None-Match') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'private, no-cache' } })
  }

  const sectionRows = rows.filter((row) => row.scope === 'section')
  const body: FileProgressResponse = {
    fileId,
    revision,
    validationCount,
    file: counts(fileRow, validationCount, countStructural, validationCountAudio),
    sections: sectionRows
      .sort((a, b) => compareSections(a.section_key, b.section_key))
      .map((row) => ({
        key: row.section_key,
        rawTotal: Number(row.total_count) || 0,
        ...counts(row, validationCount, countStructural, validationCountAudio),
      }))
      // A section made ENTIRELY of structural cells — USFM front matter is one,
      // its \h/\toc/\mt lines all sitting before chapter 1 — has nothing left
      // in it once the policy excludes them. Without this the sidebar keeps a
      // tile for that section reading 0%, which is a section that no longer
      // exists reporting that no work has been done on it. Only the ones the
      // subtraction emptied are dropped; a section that is empty under both
      // policies is left exactly as it is today.
      .filter((section) => section.totalCount > 0 || section.rawTotal === 0)
      .map(({ rawTotal: _rawTotal, ...section }) => section),
    source,
  }
  return Response.json(body, { headers: { ETag: etag, 'Cache-Control': 'private, no-cache' } })
}
