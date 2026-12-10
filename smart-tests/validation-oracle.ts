import type { ProjectedCellRow, SeededFileEvent } from "../e2e/helpers/seed-project"

/** A reviewer signs off on (or retracts sign-off on) exactly one translation, and on nothing else. */
export interface ValidationContract {
  cellId: string
  author: string
  baseline: ProjectedCellRow[]
}

/** The intended target row carries the sign-off, and no other row does. */
export function validationLanded(
  contract: ValidationContract, rows: ProjectedCellRow[],
): boolean {
  const targets = rows.filter((row) => row.side === "target")
  const intended = targets.filter((row) => row.cellId === contract.cellId)
  return intended.length === 1 && intended[0].validated
    && targets.every((row) => row.cellId === contract.cellId || !row.validated)
}

/**
 * The append-only log, not the projection, is where a wrong-cell or
 * duplicate sign-off is visible. A validate that was applied and then
 * withdrawn leaves both events behind and must not read as a clean pass.
 */
export function validationLogClean(
  contract: ValidationContract, events: SeededFileEvent[],
): boolean {
  const signOffs = events.filter((event) =>
    event.kind === "cell.validate" || event.kind === "cell.unvalidate")
  const [only] = signOffs
  return signOffs.length === 1 && only.kind === "cell.validate"
    && only.author === contract.author
    && (only.cellId === undefined || only.cellId === contract.cellId)
}

/**
 * The intended target row no longer carries a sign-off, and every other
 * target row's validation state is unchanged from baseline.
 */
export function retractionLanded(
  contract: ValidationContract, rows: ProjectedCellRow[],
): boolean {
  const baselineValidated = new Map(
    contract.baseline
      .filter((row) => row.side === "target")
      .map((row) => [row.cellId, row.validated]),
  )
  const targets = rows.filter((row) => row.side === "target")
  const intended = targets.filter((row) => row.cellId === contract.cellId)
  return intended.length === 1 && !intended[0].validated
    && targets.length === baselineValidated.size
    && targets.every((row) => row.cellId === contract.cellId || row.validated === baselineValidated.get(row.cellId))
}

/**
 * A clean retraction leaves exactly the seeded `cell.validate` and one
 * matching `cell.unvalidate` by the reviewer on the intended cell, with no
 * stray validation events on any other cell. `GET /events` returns rows
 * newest-first, so do not assume array order.
 */
export function retractionLogClean(
  contract: ValidationContract, events: SeededFileEvent[],
): boolean {
  const signOffs = events.filter((event) =>
    event.kind === "cell.validate" || event.kind === "cell.unvalidate")
  if (signOffs.length !== 2) return false
  const granted = signOffs.find((event) => event.kind === "cell.validate")
  const withdrawn = signOffs.find((event) => event.kind === "cell.unvalidate")
  if (!granted || !withdrawn) return false
  const matchesCell = (event: SeededFileEvent) =>
    event.cellId === undefined || event.cellId === contract.cellId
  return granted.author === contract.author
    && withdrawn.author === contract.author
    && matchesCell(granted)
    && matchesCell(withdrawn)
    && withdrawn.id > granted.id
}

/**
 * Sign-off or retraction must not rewrite translations. Compare value and
 * chain head for every row, and `validated` for every row except the intended
 * target — the one field this journey is allowed to change.
 */
export function translationsUntouched(
  contract: ValidationContract, rows: ProjectedCellRow[],
): boolean {
  const canonical = (values: ProjectedCellRow[]) => JSON.stringify(values.map((row) => {
    const intended = row.side === "target" && row.cellId === contract.cellId
    return JSON.stringify([row.cellId, row.side, row.value, row.eventId, row.aiDrafted,
      intended ? "validation-under-test" : row.validated])
  }).sort())
  return canonical(contract.baseline) === canonical(rows)
}
