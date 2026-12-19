import { summarizeBatchValidate, type BatchValidateCandidate, type BatchValidateSummary, type SummarizeOptions } from "./batch-validate-summary"

export interface BookValidationInput {
  cells: BatchValidateCandidate[]
  options: SummarizeOptions
}

export type BookValidationFilters = Pick<SummarizeOptions,
  "includeReadyCells" | "includeSignedByOthers" | "includeUntouchedAiDrafts" | "includeFlaggedCells">

type TargetHeads = ReadonlyMap<string, string | null | undefined>

export function limitToPreviewedTargets(summary: BatchValidateSummary, expected?: ReadonlyMap<string, TargetHeads>) {
  if (!expected) return summary
  const validatable = summary.validatable.filter(cell => expected.get(cell.fileId)?.get(cell.id) === cell.targetEventId)
  const skipped = summary.validatable.length - validatable.length
  if (!skipped) return summary
  return {
    ...summary, validatable,
    skips: { ...summary.skips, notChosen: summary.skips.notChosen + skipped },
    skippedTotal: summary.skippedTotal + skipped,
    outcome: validatable.length ? "partial" as const : "nothing-eligible" as const,
  }
}

export function previewBookValidation(input: BookValidationInput, filters: BookValidationFilters, expected?: ReadonlyMap<string, TargetHeads>) {
  const { cells, options } = input
  const summary = summarizeBatchValidate(cells, { ...options, ...filters })
  const { validatable } = limitToPreviewedTargets(summary, expected)
  const eligible = new Map(validatable.map(cell => [cell.id, cell.targetEventId]))
  let translated = 0
  let remaining = 0
  let firstRemaining: string | undefined
  for (const cell of cells) {
    const hasText = Boolean(cell.translated.trim())
    if (hasText) translated++
    const votes = (cell.activeValidators?.length ?? 0) + Number(eligible.has(cell.id))
    if (!hasText || votes < (options.validationCount ?? 1)) {
      remaining++
      firstRemaining ??= cell.id
    }
  }
  return { eligible, translated, total: cells.length, remaining, firstRemaining }
}
