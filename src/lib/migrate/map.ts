// Pure mapping: legacy Codex source/target notebooks → a deterministic,
// idempotent stream of Aquilla events.
//
// Per file pair:
//   file.create                           (one)
//   source.cell.create                    (one per cell, in canonical order)
//   target.cell.commit                    (one per value-edit — full history,
//                                          original author + legacy timestamp)
//   source.cell.visibility.set            (only for a cell Codex parked with the
//                                          eye icon, or un-parked again — AQU-1425)
//
// Pairing: source (.source) and target (.codex) cells share `metadata.id`.
// Canonical order comes from the target file; the source side is matched in by
// id. Structural `milestone` cells are markers only — they are never
// materialized as pairs, and get an explicit retraction instead (AQU-930).
// Ids are deterministic (see ids.ts), so re-running yields the identical
// stream — the server's INSERT OR IGNORE makes the whole thing idempotent.

import type { CodexNotebookFile, CodexCell, EditHistory } from "../codex-editor/types"
import {
  fileIdFor,
  fileCreateEventId,
  sourceCellCreateEventId,
  sourceCellDeleteEventId,
  sourceCellVisibilityEventId,
  targetCellDeleteEventId,
  targetCommitEventId,
  validateEventId,
  revalidateEventId,
  REVALIDATION_IDS_SINCE,
} from "./ids"
import type { IngestEvent } from "./types"
import { decodeHtmlEntities } from "../html-entities"
import { codexFootnotesToUsfm } from "./codex-footnotes"
import { isKnownBookCode } from "../file-labeling/bible-book-names"
import { legacyCodexFileMeta, legacyFileTypeFor, migratedFilmUrl } from "./file-type"
import { validateIdmlTranslation } from "@aquilla/idml-roundtrip"
import {
  canonicalIdmlCellMetadata,
  IDML_PROFILE_ID,
  IDML_PROFILE_VERSION,
  isIdmlPair,
  legacyIdmlStructure,
  orderedCodexPairCells,
  upgradeIdmlCell,
  type IdmlCellProof,
  type IdmlMigrationAssessment,
} from "./idml"

// Project HTML down to the plain-text `value`. Strip tags, decode entities
// (so `&nbsp;` etc. don't survive as literal ASCII in the plain string —
// AQU-674), then collapse whitespace. Decode before whitespace-collapse so a
// decoded `&nbsp;` folds into surrounding spaces.
function stripHtml(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim()
}

function canonicalRefOf(cell: CodexCell): string | undefined {
  // Only a real scripture/global ref belongs in canonical_ref. For subtitle
  // cues globalReferences is empty and cellLabel is the SPEAKER (a character
  // name) — that must NOT land in canonical_ref; it becomes cast/voice
  // (see collectSpeakers) instead.
  const gr = cell.metadata.data?.globalReferences
  if (gr && gr.length > 0) return gr[0]
  return undefined
}

// Latest-edit-wins read of a boolean `metadata.data.*` flag from the cell's
// edit ledger; undefined when the ledger never touched the path (fall back to
// the materialized flag then).
function latestLedgerFlag(cell: CodexCell, path: string): boolean | undefined {
  let latestTs = -Infinity
  let latestVal: boolean | undefined
  for (const e of cell.metadata.edits ?? []) {
    if (e.editMap?.join(".") !== path) continue
    const ts = typeof e.timestamp === "number" ? e.timestamp : -Infinity
    if (ts >= latestTs) {
      latestTs = ts
      latestVal = e.value === true
    }
  }
  return latestVal
}

// A cell soft-deleted in Codex is retained in the notebook's `cells` array with
// `metadata.data.deleted === true` (the deletion is recorded as an edit on the
// `metadata.data.deleted` path — see codex-editor merge/cells resolver). The
// migration must respect that deletion; recreating the cell is what made deleted
// paratextual cells reappear in Aquilla (AQU-673). Latest-edit-wins so a
// delete-then-restore correctly reads as present.
function isCellDeleted(cell: CodexCell | undefined): boolean {
  if (!cell) return false
  return latestLedgerFlag(cell, "metadata.data.deleted") ?? (cell.metadata.data?.deleted === true)
}

// A cell MERGED away in Codex (its content absorbed into another cell — a
// heading consolidation or a verse-range merge) likewise stays in the array,
// flagged `metadata.data.merged === true`, and Codex hides it. It must not
// surface as a pair in Aquilla either: the surviving merge-target cell carries
// the content. Latest-edit-wins so an unmerge reads as present (AQU-944).
function isCellMerged(cell: CodexCell | undefined): boolean {
  if (!cell) return false
  return latestLedgerFlag(cell, "metadata.data.merged") ?? (cell.metadata.data?.merged === true)
}

// A cell HIDDEN in Codex (the Source Editing Mode eye icon) is parked, not
// removed: Codex drops it from the view, progress and every exporter but keeps
// its data, and an unhide brings it back. So — unlike `deleted` and `merged` —
// it must NOT take the retraction branch below, which hard-deletes the
// projection row. It migrates as a normal pair (create + full target history,
// advancing the anchor chain so its position survives) PLUS the reversible
// `source.cell.visibility.set` event from AQU-1422. AQU-1425.
const HIDDEN_EDIT_PATH = "metadata.data.hidden"

// Latest `metadata.data.hidden` ledger edit on one cell, with its timestamp —
// the ts is what keys the emitted event's id (see sourceCellVisibilityEventId),
// so it has to come back out with the value.
function latestHiddenEdit(
  cell: CodexCell | undefined,
): { hidden: boolean; ts: number } | undefined {
  if (!cell) return undefined
  let latest: { hidden: boolean; ts: number } | undefined
  for (const e of cell.metadata.edits ?? []) {
    if (e.editMap?.join(".") !== HIDDEN_EDIT_PATH) continue
    const ts = typeof e.timestamp === "number" ? e.timestamp : -Infinity
    if (!latest || ts >= latest.ts) latest = { hidden: e.value === true, ts }
  }
  return latest
}

// Codex's visibility decision for a cell, or `undefined` when Codex never
// expressed one (the overwhelmingly common case — those cells emit nothing, so
// a project with no hidden cells maps to a byte-identical event stream).
//
// Codex writes the flag on BOTH notebooks' copies of the cell, so the latest
// ledger edit across them wins (same latest-edit-wins rule isCellDeleted and
// isCellMerged use, which is what makes hide-then-unhide read as shown). A
// materialized `hidden: true` with no ledger entry is still a decision — a
// trimmed ledger must not silently un-park the cell — but a materialized
// `false`/absent one is just the default and says nothing.
function hiddenDecisionOf(
  ...cells: (CodexCell | undefined)[]
): { hidden: boolean; ts?: number } | undefined {
  let latest: { hidden: boolean; ts: number } | undefined
  for (const c of cells) {
    const e = latestHiddenEdit(c)
    if (e && (!latest || e.ts >= latest.ts)) latest = e
  }
  if (latest) {
    return { hidden: latest.hidden, ...(Number.isFinite(latest.ts) ? { ts: latest.ts } : {}) }
  }
  for (const c of cells) {
    if (c?.metadata.data?.hidden === true) return { hidden: true }
  }
  return undefined
}

// Timestamp of the latest edit that set `metadata.data.deleted = true`, used as
// the legacy `clientTs` for the retraction events so the delete carries a real
// deletion time (falls back to the caller's synthetic ts when Codex recorded no
// edit ledger — projection ordering is by server_seq, not clientTs, so this is
// fidelity only). AQU-747.
function deletionTsOf(cell: CodexCell | undefined): number | undefined {
  if (!cell) return undefined
  let latestTs: number | undefined
  for (const e of cell.metadata.edits ?? []) {
    if (e.editMap?.join(".") !== "metadata.data.deleted") continue
    if (e.value !== true) continue
    const ts = typeof e.timestamp === "number" ? e.timestamp : undefined
    if (ts !== undefined && (latestTs === undefined || ts > latestTs)) latestTs = ts
  }
  return latestTs
}

function earliestEditTs(cell: CodexCell | undefined): number | undefined {
  const edits = cell?.metadata.edits
  if (!edits || edits.length === 0) return undefined
  let min = Infinity
  for (const e of edits) {
    if (typeof e.timestamp === "number" && e.timestamp < min) min = e.timestamp
  }
  return Number.isFinite(min) ? min : undefined
}

// A Codex `milestone` cell is a structural marker (a chapter/section boundary
// whose value is typically just the chapter number). It is not translatable
// content and must never surface as a source/target pair in the editor
// (AQU-930).
function isMilestoneCell(cell: CodexCell | undefined): boolean {
  return cell?.metadata.type === "milestone"
}

const isValueEdit = (e: EditHistory): boolean => e.editMap?.[0] === "value"
const editValueHtml = (e: EditHistory): string =>
  typeof e.value === "string" ? e.value : String(e.value ?? "")

export interface FilePairInput {
  /** Stem shared by the source/target pair (UUID suffix included), used for
   *  the deterministic file id, e.g.
   *  "TheChosen_101_en_52-aa53cdc6-17ed-4420-8466-a0746b". */
  relPath: string
  /** The stem again, as callers pass it. It is the book-code key and the
   *  fallback file name; the name shown in Aquilla is `migratedFileName`. */
  name: string
  /** Parsed `.source` notebook (absent for target-only files). */
  source?: CodexNotebookFile
  /** Parsed `.codex` notebook (absent for source-only files). */
  target?: CodexNotebookFile
}

export interface MapOptions {
  projectId: string
  projectKey: string
  sourceLanguage?: string
  targetLanguage?: string
  /** `author` for synthetic events (file.create, source.cell.create) and the
   *  fallback when an edit carries no author (mirrors mapEditHistory's
   *  "git-import" default). */
  fallbackAuthor: string
  /** `clientTs` for synthetic events lacking a legacy timestamp. */
  fallbackTs: number
  /**
   * Original-byte proof for an IDML pair. Omission is deliberately treated as
   * needs-artifact; embedded legacy metadata can never self-certify v2.
   */
  idmlAssessment?: IdmlMigrationAssessment
}

function canonicalTargetWithProof(
  proof: IdmlCellProof | undefined,
  source: CodexCell | undefined,
  target: CodexCell | undefined,
  html: string,
): string {
  if (!proof) return html
  if (target?.value === html && proof.targetHtml !== undefined) return proof.targetHtml
  const upgraded = upgradeIdmlCell(source, target, html)?.target
  if (!upgraded?.ok || upgraded.targetHtml === undefined) return html
  const validation = validateIdmlTranslation(
    proof.unit.sourceHtml,
    upgraded.targetHtml,
    proof.unit.metadata,
  )
  return validation.valid ? upgraded.targetHtml : html
}

/**
 * The USFM book a legacy-Codex file names outright (AQU-1196).
 *
 * A migrated file is named by its `.codex` basename stem (see
 * `scripts/migrate.ts`), so a Scripture file's name IS a bare code — `1CH`,
 * `MAT`. Only an exact known code counts: the fuzzy file-name detector
 * (`bookCodeFromFileName`) reads a code out of any stem that merely starts or
 * ends with three matching letters, which would stamp a book onto notes,
 * `intro` and other paratext. Undefined means "leave `book_code` NULL" —
 * `files.book_code` is what the Testament grouping, re-import collision
 * matching and server-side rollups read, so a guess there is worse than a gap.
 *
 * Shared with `scripts/neon-backfill-book-codes.ts` so the migrator's rule and
 * the backfill's rule cannot drift apart.
 */
export function legacyBookCodeFor(fileName: string): string | undefined {
  const stem = (fileName || "").trim()
  return isKnownBookCode(stem) ? stem.toUpperCase() : undefined
}

/**
 * The name a migrated file gets: the name Codex showed for it
 * (`metadata.fileDisplayName`, target notebook first, then source), else the
 * stem. Codex names its notebooks after the importer and a UUID
 * ("subcue_source-c3b7997b-…"), which is not a name a person gave the file.
 */
export function migratedFileName(pair: FilePairInput): string {
  const shown = (nb: CodexNotebookFile | undefined): string | undefined => {
    const v = nb?.metadata?.fileDisplayName
    return typeof v === "string" && v.trim() ? v.trim() : undefined
  }
  return shown(pair.target) ?? shown(pair.source) ?? pair.name
}

/** Map one source/target file pair to its deterministic event stream. */
export function mapFilePairToEvents(pair: FilePairInput, opts: MapOptions): IngestEvent[] {
  const { projectId, projectKey, fallbackAuthor, fallbackTs } = opts
  const fileId = fileIdFor(projectKey, pair.relPath)
  const events: IngestEvent[] = []
  const idml = isIdmlPair(pair)
  const idmlAssessment = idml ? opts.idmlAssessment : undefined
  const idmlReadiness = idml
    ? idmlAssessment?.readiness ?? "needs-artifact"
    : "not-idml"
  // An IDML pair is a layout document, never Scripture — no book code.
  const bookCode = idml ? undefined : legacyBookCodeFor(pair.name)
  // AQU-2211: the type the file had in Codex, from the notebook's own record of
  // its importer (file-type.ts). An IDML pair keeps its structural detection;
  // anything the rule cannot place stays `codex`, as every migrated file did
  // before. The raw origin facts ride along in `projectionMeta` — the one
  // file.create payload key the projection copies into `files.meta` verbatim —
  // as `meta.legacyCodex`, so nothing is lost where no mapping has been decided.
  const legacyMeta = legacyCodexFileMeta(pair)
  const fileType = idml ? "idml" : legacyFileTypeFor(legacyMeta) ?? "codex"
  // The film Codex linked to a subtitle file becomes the file's film: the same
  // `files.meta.coreMediaUrl` a person's "link a video" (file.video.set)
  // writes. It rides on the file.create, not a file.video.set of its own, so
  // it is set when the file is made and never again: a re-run is a replay and
  // cannot replace a film someone has since linked in Aquilla, and a later
  // file.video.set from the app always wins on rebuild. Links it cannot play
  // stay in legacyCodex only (see migratedFilmUrl).
  const filmUrl = migratedFilmUrl(legacyMeta, fileType)
  const projectionMeta = {
    ...(legacyMeta ? { legacyCodex: legacyMeta } : {}),
    ...(filmUrl ? { coreMediaUrl: filmUrl } : {}),
  }

  events.push({
    id: fileCreateEventId(projectId, fileId),
    kind: "file.create",
    fileId,
    cellId: null,
    parentId: null,
    author: fallbackAuthor,
    clientTs: fallbackTs,
    payload: {
      name: migratedFileName(pair),
      fileType,
      ...(bookCode ? { bookCode } : {}),
      ...(Object.keys(projectionMeta).length > 0 ? { projectionMeta } : {}),
      ...(idml
        ? {
            kind: "idml",
            role: "source",
            importFormat: "idml",
            parserVersion: `${IDML_PROFILE_ID}@${IDML_PROFILE_VERSION}`,
            importManifest: {
              version: 1,
              profileId: IDML_PROFILE_ID,
              profileVersion: IDML_PROFILE_VERSION,
              deterministic: true,
              fidelity: "content-only",
              unitCount: idmlAssessment?.manifest?.unitLocators.length ?? 0,
              ...(idmlAssessment?.sourceSha256
                ? {
                    proofStatus: "verified-original-bytes",
                    proofSourceSha256: idmlAssessment.sourceSha256,
                  }
                : {}),
              warningCounts: idmlReadiness === "native-ready"
                ? {}
                : { [idmlReadiness]: 1 },
            },
          }
        : {}),
      ...(opts.sourceLanguage ? { sourceLanguage: opts.sourceLanguage } : {}),
      ...(opts.targetLanguage ? { targetLanguage: opts.targetLanguage } : {}),
    },
  })

  const orderedCells = orderedCodexPairCells(pair)
  const sourceById = new Map<string, CodexCell>()
  for (const c of pair.source?.cells ?? []) sourceById.set(c.metadata.id, c)
  const targetById = new Map<string, CodexCell>()
  for (const c of pair.target?.cells ?? []) targetById.set(c.metadata.id, c)

  let prevCellId: string | null = null
  let warnedMissingValidatorIdentity = false
  for (let physicalOrder = 0; physicalOrder < orderedCells.length; physicalOrder++) {
    const ordered = orderedCells[physicalOrder]
    const cellId = ordered.metadata.id
    const s = sourceById.get(cellId)
    const t = targetById.get(cellId)

    // A cell deleted in Codex must not survive migration. AQU-673 stopped
    // RECREATING it, but skipping a create only helps a *fresh* project: a
    // project migrated before that fix already has the cell materialized in the
    // append-only event log, and there is no create to skip anymore — the row
    // just persists. So emit an explicit retraction instead of silently
    // continuing. `source.cell.delete` (+ the `target.cell.delete` companion
    // when a target lane was migrated) removes the row from the projection; the
    // ids are deterministic, so a re-run purges cells an earlier migration
    // created and is a harmless no-op on a project that never had the cell
    // (AQU-747). Deleted cells still do NOT advance the anchor chain, so
    // surviving cells anchor to the prior live cell (AQU-673).
    //
    // Milestone cells take the exact same path: they are structural markers,
    // not content, so they must not materialize as an editable source/target
    // pair — and projects migrated before this fix already hold them as rows,
    // so they need the same explicit retraction to purge on re-run (AQU-930).
    //
    // So do cells MERGED away in Codex: the surviving merge-target cell holds
    // the content, and Codex hides the absorbed cell — migrating it duplicated
    // headings and verse cells (AQU-944).
    if (
      isCellDeleted(ordered) || isCellDeleted(t) || isCellDeleted(s)
      || isCellMerged(ordered) || isCellMerged(t) || isCellMerged(s)
      || isMilestoneCell(ordered) || isMilestoneCell(t) || isMilestoneCell(s)
    ) {
      const deleteTs =
        deletionTsOf(ordered) ?? deletionTsOf(t) ?? deletionTsOf(s) ?? fallbackTs
      events.push({
        id: sourceCellDeleteEventId(projectId, fileId, cellId),
        kind: "source.cell.delete",
        fileId,
        cellId,
        parentId: null,
        author: fallbackAuthor,
        clientTs: deleteTs,
        payload: {},
      })
      if (t) {
        events.push({
          id: targetCellDeleteEventId(projectId, fileId, cellId),
          kind: "target.cell.delete",
          fileId,
          cellId,
          parentId: null,
          author: fallbackAuthor,
          clientTs: deleteTs,
          payload: {},
        })
      }
      continue
    }

    const anchorCell = s ?? t ?? ordered

    // Source text: the paired source value, falling back to the cell's own
    // value (so structural/milestone cells still carry a label on the source
    // side) and finally empty.
    const proof = idmlAssessment?.readiness === "native-ready"
      ? idmlAssessment.cells.get(cellId)
      : undefined
    const carrier = legacyIdmlStructure(s) || s?.metadata.idml
      ? s
      : legacyIdmlStructure(t) || t?.metadata.idml
        ? t
        : undefined
    // Codex footnotes live in a `data-footnote` attribute. Convert them to
    // `\f…\f*` before the plain-text projection, or the note is stripped and
    // the caller digit is left in the verse (AQU-2735).
    const srcHtml = codexFootnotesToUsfm(proof
      ? proof.sourceHtml
      : s?.value ?? ordered.value ?? "")
    const sourceMetadata = proof && carrier && idmlAssessment?.sourceSha256
      ? {
          ...canonicalIdmlCellMetadata(proof.unit, carrier, physicalOrder),
          idmlMigration: {
            version: 2,
            readiness: "native-ready",
            sourceSha256: idmlAssessment.sourceSha256,
          },
        }
      : carrier
        ? {
            legacyCodex: {
              idmlStructure: legacyIdmlStructure(carrier),
              ...(carrier.metadata.data?.relationships
                ? { relationships: carrier.metadata.data.relationships }
                : {}),
            },
            // AQU-1780: the diagnostics describe the FILE, not this cell.
            // Copied onto every row they made one 1,389-cell file ~290 MB of
            // metadata and its paged read too big for a Worker. Keep the
            // count; assessIdmlPair recomputes the list from the legacy file.
            // Version 2 rows written before this carry `diagnostics` instead;
            // nothing reads either field.
            idmlMigration: {
              version: 2,
              readiness: idmlReadiness,
              diagnosticCount: idmlAssessment?.diagnostics.length ?? 0,
            },
          }
        : undefined
    const srcCreateId = sourceCellCreateEventId(projectId, fileId, cellId)
    events.push({
      id: srcCreateId,
      kind: "source.cell.create",
      fileId,
      cellId,
      parentId: null,
      author: fallbackAuthor,
      clientTs: earliestEditTs(s) ?? fallbackTs,
      payload: {
        cellId,
        anchorCellId: prevCellId,
        value: stripHtml(srcHtml),
        ...(srcHtml ? { valueHtml: srcHtml } : {}),
        type: anchorCell.metadata.type,
        ...(canonicalRefOf(anchorCell) ? { canonicalRef: canonicalRefOf(anchorCell) } : {}),
        ...(sourceMetadata ? { metadata: sourceMetadata } : {}),
        // Subtitle cue timing → cells.start_ms/end_ms (legacy seconds → ms).
        ...(typeof anchorCell.metadata.data?.startTime === "number"
          ? { startMs: Math.round(anchorCell.metadata.data.startTime * 1000) }
          : {}),
        ...(typeof anchorCell.metadata.data?.endTime === "number"
          ? { endMs: Math.round(anchorCell.metadata.data.endTime * 1000) }
          : {}),
      },
    })
    prevCellId = cellId

    // AQU-1425: carry Codex's eye-icon state across. The cell is already a
    // normal pair (created just above, anchor chain advanced, target history
    // emitted below — nothing of its data is dropped); this one extra event
    // parks it, and a `hidden: false` decision un-parks a cell an earlier run
    // parked. Emitted only when Codex actually expressed a decision, so a
    // project with no hidden cells maps to the same stream as before.
    //
    // Deliberately AFTER the create (the projection's UPDATE needs the source
    // row) and parent-less: the hide event is non-chain-mutating by design, so
    // it must not sit in the cell's parent chain — chaining it would advance the
    // source head and flag every lane's migrated translation as stale (AD-9)
    // for a change that touched no text.
    const visibility = hiddenDecisionOf(ordered, t, s)
    if (visibility) {
      events.push({
        id: sourceCellVisibilityEventId(
          projectId,
          fileId,
          cellId,
          visibility.hidden,
          visibility.ts,
        ),
        kind: "source.cell.visibility.set",
        fileId,
        cellId,
        parentId: null,
        author: fallbackAuthor,
        clientTs: visibility.ts ?? fallbackTs,
        payload: { hidden: visibility.hidden },
      })
    }

    if (!t) continue

    const valueEdits = (t.metadata.edits ?? [])
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => isValueEdit(e))

    if (valueEdits.length === 0) {
      // No value-history. Emit one synthetic commit for a translation that
      // exists but predates the edit ledger. (Milestone cells never get here —
      // they are retracted above, AQU-930.)
      if (t.value && t.value.trim() !== "") {
        const targetHtml = codexFootnotesToUsfm(canonicalTargetWithProof(proof, s, t, t.value))
        events.push({
          id: targetCommitEventId(projectId, fileId, cellId, 0),
          kind: "target.cell.commit",
          fileId,
          cellId,
          parentId: srcCreateId,
          author: fallbackAuthor,
          clientTs: fallbackTs,
          payload: { value: stripHtml(targetHtml), valueHtml: targetHtml, sourceEventId: srcCreateId },
        })
      }
      continue
    }

    // Full history: one commit per value-edit, chained. First parent is the
    // source create (establishing the AD-9 source pin); then each prior commit.
    let parent = srcCreateId
    let headEdit: EditHistory | undefined
    let headIdx = -1
    for (const { e, i } of valueEdits) {
      const html = editValueHtml(e)
      const targetHtml = codexFootnotesToUsfm(canonicalTargetWithProof(proof, s, t, html))
      const id = targetCommitEventId(projectId, fileId, cellId, i)
      events.push({
        id,
        kind: "target.cell.commit",
        fileId,
        cellId,
        parentId: parent,
        author: e.author || fallbackAuthor,
        clientTs: typeof e.timestamp === "number" ? e.timestamp : fallbackTs,
        payload: { value: stripHtml(targetHtml), valueHtml: targetHtml, sourceEventId: srcCreateId },
      })
      parent = id
      headEdit = e
      headIdx = i
    }

    // Validations: only those on the HEAD value-edit "stick" — the projection
    // flips cells.validated to 1 only when editEventId == the cell's current
    // chain head (= the last commit, `parent`). Original validator + timestamp
    // preserved; soft-deleted validators are dropped.
    for (const v of headEdit?.validatedBy ?? []) {
      if (v.isDeleted) continue
      const username = typeof v.username === "string" ? v.username.trim() : ""
      // Some legacy notebooks carry validator entries whose username never
      // got recorded (the validating user's identity was lost upstream).
      // `cell.validate` requires a non-empty `author` (sync-worker rejects
      // the whole ingest chunk otherwise — project 65, AQU-TBD), so fall back
      // to fallbackAuthor. The event id is keyed on the validator string too
      // (see validateEventId/ids.ts), so an empty username would collide
      // across every such validator on the same cell — key the id on the
      // validation's own creationTimestamp instead, which is what actually
      // distinguishes one validator slot from another when the name is gone.
      // If there's no timestamp either, there is nothing left to make this
      // validation identifiable or unique: skip it and warn once per file.
      const validatorKey = username || (
        typeof v.creationTimestamp === "number" ? `~ts:${v.creationTimestamp}` : ""
      )
      if (!validatorKey) {
        if (!warnedMissingValidatorIdentity) {
          console.warn(
            `[migrate/map] skipping cell.validate with no username and no creationTimestamp ` +
              `(file ${pair.relPath}, cell ${cellId}) — no identifying information to key the event on`,
          )
          warnedMissingValidatorIdentity = true
        }
        continue
      }
      // A validator who signed off an earlier edit of this cell and now signs
      // off the head has made a second, separate validation, and it needs an
      // id of its own: the first one's id is already in the log, so reusing it
      // makes the ingest drop this one as a replay and the cell reads
      // unvalidated for good. Tombstoned earlier entries count too, because the
      // first id may have been ingested while that entry was still live.
      // Sign-offs older than REVALIDATION_IDS_SINCE keep the id they have
      // always had (see ids.ts for why history is not re-derived).
      const returning =
        username !== "" &&
        typeof v.creationTimestamp === "number" &&
        v.creationTimestamp >= REVALIDATION_IDS_SINCE &&
        valueEdits.some(
          ({ e, i }) =>
            i !== headIdx &&
            (e.validatedBy ?? []).some(
              (earlier) => typeof earlier.username === "string" && earlier.username.trim() === username,
            ),
        )
      events.push({
        id: returning
          ? revalidateEventId(projectId, fileId, cellId, validatorKey, headIdx)
          : validateEventId(projectId, fileId, cellId, validatorKey),
        kind: "cell.validate",
        fileId,
        cellId,
        parentId: null,
        author: username || fallbackAuthor,
        clientTs: typeof v.creationTimestamp === "number" ? v.creationTimestamp : fallbackTs,
        payload: { editEventId: parent },
      })
    }
  }

  return events
}

/** (cellId, speaker) pairs for cast/voice import. In legacy Codex subtitle
 *  projects the per-cell `cellLabel` is the SPEAKER / character name (e.g.
 *  "MARY MAGDALENE"). These feed buildCastAdditions → the project's cast
 *  (one voice per character) + a cellId→voiceId assignment map. */
export function collectSpeakers(
  pair: FilePairInput,
): { cellId: string; speaker: string }[] {
  const cells = pair.target?.cells ?? pair.source?.cells ?? []
  const out: { cellId: string; speaker: string }[] = []
  for (const c of cells) {
    if (isCellDeleted(c)) continue // deleted cells contribute no cast (AQU-673)
    if (isCellMerged(c)) continue // absorbed cells contribute no cast (AQU-944)
    if (isMilestoneCell(c)) continue // markers are not speakers (AQU-930)
    const speaker = c.metadata.cellLabel?.trim()
    if (speaker) out.push({ cellId: c.metadata.id, speaker })
  }
  return out
}
