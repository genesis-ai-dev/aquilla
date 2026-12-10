/**
 * A file plan as the events Aquilla stores.
 *
 * The file and its source cells are the events a fresh "Biblica study notes"
 * import of the same package writes (`sync-worker/src/events/import-route.ts`):
 * the same payload keys, the same per-cell metadata, the same folder. The
 * translations follow as the general Codex migration writes them
 * (`src/lib/migrate/map.ts`): one `target.cell.commit` per Codex edit, chained
 * from the source cell, then the validations of the edit that stands.
 *
 * Every id is derived from the Codex project, file, cell and edit, so sending
 * the same plan twice changes nothing.
 */

import { importedFileKind, orderedByForFileType } from "@/lib/import"
import { summarizeNormalizedImport } from "@/lib/import/normalized-manifest"
import { legacyCodexFileMeta } from "@/lib/migrate/file-type"
import {
  fileCreateEventId,
  fileIdFor,
  sourceCellCreateEventId,
  sourceCellVisibilityEventId,
  targetCommitEventId,
  validateEventId,
} from "@/lib/migrate/ids"
import type { IngestEvent } from "@/lib/migrate/types"
import { STUDY_NOTES_EDITION, type FilePlan, type PlacementOutcome } from "./plan-file"

export interface EventOptions {
  readonly projectId: string
  /** Namespaces file ids, which are a primary key across every project. */
  readonly projectKey: string
  readonly sourceLanguage?: string
  readonly targetLanguage?: string
  readonly fallbackAuthor: string
  readonly fallbackTs: number
}

/**
 * The general Codex migration derives file ids from the Codex project id. This
 * one writes different cells for the same file, so it must never land on that
 * migration's rows.
 */
export function migrationKey(legacyProjectId: string): string {
  return `biblica-codex-segments:${legacyProjectId}`
}

export function planFileId(projectKey: string, plan: FilePlan): string {
  return fileIdFor(projectKey, plan.pair.stem)
}

function outcomeCounts(plan: FilePlan): Partial<Record<PlacementOutcome, number>> {
  const counts: Partial<Record<PlacementOutcome, number>> = {}
  for (const cell of plan.cells) {
    if (cell.outcome) counts[cell.outcome] = (counts[cell.outcome] ?? 0) + 1
  }
  return counts
}

export function fileCreateEvent(plan: FilePlan, options: EventOptions): IngestEvent {
  const fileId = planFileId(options.projectKey, plan)
  const legacyCodex = legacyCodexFileMeta(plan.pair)
  return {
    id: fileCreateEventId(options.projectId, fileId),
    kind: "file.create",
    fileId,
    cellId: null,
    parentId: null,
    author: options.fallbackAuthor,
    clientTs: options.fallbackTs,
    payload: {
      name: plan.name,
      fileType: "idml",
      role: "source",
      kind: importedFileKind("idml"),
      importFormat: "idml",
      parserVersion: `${plan.normalized.profileId}@${plan.normalized.profileVersion}`,
      importManifest: summarizeNormalizedImport(plan.normalized),
      orderedBy: orderedByForFileType("idml"),
      corpusMarker: STUDY_NOTES_EDITION.corpusMarker,
      ...(plan.bookCodes.length === 1 ? { bookCode: plan.bookCodes[0] } : {}),
      ...(options.sourceLanguage ? { sourceLanguage: options.sourceLanguage } : {}),
      ...(options.targetLanguage ? { targetLanguage: options.targetLanguage } : {}),
      sourceTextDirection: "ltr",
      ...(plan.pair.textDirection ? { targetTextDirection: plan.pair.textDirection } : {}),
      projectionMeta: {
        ...(legacyCodex ? { legacyCodex } : {}),
        codexMigration: {
          version: 1,
          codexFile: plan.pair.stem,
          originalSha256: plan.original.sha256,
          placements: outcomeCounts(plan),
        },
      },
    },
  }
}

/** The file's cells, in order: source, visibility, translation history, validations. */
export function cellEvents(plan: FilePlan, options: EventOptions): IngestEvent[] {
  const { projectId, fallbackAuthor, fallbackTs } = options
  const fileId = planFileId(options.projectKey, plan)
  const events: IngestEvent[] = []

  for (const cell of plan.cells) {
    const { cellId, source } = cell
    const sourceCreateId = sourceCellCreateEventId(projectId, fileId, cellId)
    events.push({
      id: sourceCreateId,
      kind: "source.cell.create",
      fileId,
      cellId,
      parentId: null,
      author: fallbackAuthor,
      clientTs: cell.earliestEditTs ?? fallbackTs,
      payload: {
        cellId,
        anchorCellId: source.anchorCellId ?? null,
        value: source.value ?? "",
        ...(source.valueHtml !== undefined ? { valueHtml: source.valueHtml } : {}),
        ...(source.type !== undefined ? { type: source.type } : {}),
        ...(source.canonicalRef !== undefined ? { canonicalRef: source.canonicalRef } : {}),
        ...(source.startMs !== undefined ? { startMs: source.startMs } : {}),
        ...(source.endMs !== undefined ? { endMs: source.endMs } : {}),
        ...(source.sequenceIndex !== undefined ? { sequenceIndex: source.sequenceIndex } : {}),
        ...(source.medium !== undefined ? { medium: source.medium } : {}),
        ...(source.metadata !== undefined ? { metadata: source.metadata } : {}),
      },
    })

    if (cell.hidden) {
      events.push({
        id: sourceCellVisibilityEventId(projectId, fileId, cellId, cell.hidden.hidden, cell.hidden.ts),
        kind: "source.cell.visibility.set",
        fileId,
        cellId,
        parentId: null,
        author: fallbackAuthor,
        clientTs: cell.hidden.ts ?? fallbackTs,
        payload: { hidden: cell.hidden.hidden },
      })
    }

    let parent = sourceCreateId
    for (const commit of cell.commits) {
      const id = targetCommitEventId(projectId, fileId, cellId, commit.ledgerIndex)
      events.push({
        id,
        kind: "target.cell.commit",
        fileId,
        cellId,
        parentId: parent,
        author: commit.author || fallbackAuthor,
        clientTs: commit.timestamp ?? fallbackTs,
        payload: {
          value: commit.value,
          ...(commit.valueHtml !== undefined ? { valueHtml: commit.valueHtml } : {}),
          sourceEventId: sourceCreateId,
        },
      })
      parent = id
    }
    if (parent === sourceCreateId) continue

    // A validation sticks only to the cell's current edit. The project is
    // new, so no validator has signed this cell off before.
    const seen = new Set<string>()
    for (const validation of cell.validations) {
      const username = typeof validation.username === "string" ? validation.username.trim() : ""
      const key = username
        || (typeof validation.creationTimestamp === "number" ? `~ts:${validation.creationTimestamp}` : "")
      if (!key || seen.has(key)) continue
      seen.add(key)
      events.push({
        id: validateEventId(projectId, fileId, cellId, key),
        kind: "cell.validate",
        fileId,
        cellId,
        parentId: null,
        author: username || fallbackAuthor,
        clientTs: typeof validation.creationTimestamp === "number" ? validation.creationTimestamp : fallbackTs,
        payload: { editEventId: parent },
      })
    }
  }
  return events
}
