/**
 * What a migration plan found, for the person deciding whether to apply it.
 *
 * The table says where every translation ended up. `blockers` are the things
 * that would leave the Aquilla project needing a repair afterwards — the one
 * outcome this migration exists to avoid — so an apply refuses while any stand.
 */

import { headValue, type ExportProof, type FilePlan, type PlacementOutcome } from "./plan-file"
import type { CodexProject } from "./types"

const OUTCOMES: readonly PlacementOutcome[] = ["runs", "single", "model", "heuristic", "unstyled", "pending"]
const PROVED: ReadonlySet<PlacementOutcome> = new Set(["runs", "single"])

export interface FileSummary {
  readonly name: string
  readonly codexStem: string
  readonly original: string
  readonly originalSha256: string
  readonly paragraphs: number
  readonly pairedExact: number
  readonly pairedFolded: number
  readonly pairedMoved: number
  /** Characters the app's normaliser set in another style than the translator did. */
  readonly restyledOnSave: number
  /** Paragraphs in the package that Codex has no cell for. */
  readonly packageOnly: number
  /** Live Codex cells the package has no paragraph for. */
  readonly codexOnly: number
  readonly codexOnlyTranslated: number
  readonly translated: number
  readonly validated: number
  readonly commits: number
  readonly outcomes: Record<PlacementOutcome, number>
  readonly exportProof?: ExportProof
}

export interface CellFinding {
  readonly file: string
  readonly cellId: string
  readonly outcome: PlacementOutcome
  readonly reason?: string
  readonly notes?: readonly string[]
  readonly source: string
  readonly translation: string
}

export function summarizeFile(plan: FilePlan): FileSummary {
  const outcomes: Record<PlacementOutcome, number> = {
    runs: 0, single: 0, model: 0, heuristic: 0, unstyled: 0, pending: 0,
  }
  let exact = 0
  let folded = 0
  let moved = 0
  let restyled = 0
  let packageOnly = 0
  let translated = 0
  let validated = 0
  let commits = 0
  for (const cell of plan.cells) {
    if (cell.pairing === "exact") exact += 1
    else if (cell.pairing === "folded") folded += 1
    else if (cell.pairing === "moved") moved += 1
    else packageOnly += 1
    restyled += cell.restyledOnSave ?? 0
    commits += cell.commits.length
    if (!cell.outcome) continue
    outcomes[cell.outcome] += 1
    translated += 1
    if (cell.validations.length > 0) validated += 1
  }
  return {
    name: plan.name,
    codexStem: plan.pair.stem,
    original: plan.original.name,
    originalSha256: plan.original.sha256,
    paragraphs: plan.cells.length,
    pairedExact: exact,
    pairedFolded: folded,
    pairedMoved: moved,
    restyledOnSave: restyled,
    packageOnly,
    codexOnly: plan.unpairedCodex.length,
    codexOnlyTranslated: plan.unpairedCodex.filter((cell) => cell.translation.trim()).length,
    translated,
    validated,
    commits,
    outcomes,
    ...(plan.exportProof ? { exportProof: plan.exportProof } : {}),
  }
}

/** Translations whose formatting was decided by something other than Codex's own runs. */
export function unprovedCells(plans: readonly FilePlan[]): CellFinding[] {
  const findings: CellFinding[] = []
  for (const plan of plans) {
    for (const cell of plan.cells) {
      if (!cell.outcome || PROVED.has(cell.outcome)) continue
      findings.push({
        file: plan.name,
        cellId: cell.cellId,
        outcome: cell.outcome,
        ...(cell.reason ? { reason: cell.reason } : {}),
        ...(cell.notes && cell.notes.length > 0 ? { notes: cell.notes } : {}),
        source: cell.source.value,
        translation: headValue(cell),
      })
    }
  }
  return findings
}

export function blockers(plans: readonly FilePlan[]): string[] {
  const found: string[] = []
  for (const plan of plans) {
    const summary = summarizeFile(plan)
    if (summary.codexOnlyTranslated > 0) {
      found.push(`${plan.name}: ${summary.codexOnlyTranslated} translated Codex cell(s) have no paragraph in the original package`)
    }
    if (summary.outcomes.pending > 0) {
      found.push(`${plan.name}: ${summary.outcomes.pending} translation(s) are waiting for Align styles (no model configured)`)
    }
    if (summary.outcomes.unstyled > 0) {
      found.push(`${plan.name}: ${summary.outcomes.unstyled} translation(s) could not be placed into their style runs`)
    }
    if (!plan.exportProof) {
      found.push(`${plan.name}: the export was not proved`)
    } else if (!plan.exportProof.ok) {
      found.push(`${plan.name}: the IDML export refused the plan — ${plan.exportProof.error ?? "no reason given"}`)
    }
  }
  return found
}

function pad(value: string | number, width: number, right = false): string {
  const text = String(value)
  return right ? text.padStart(width) : text.padEnd(width)
}

function pairedColumn(file: FileSummary): string {
  return `${file.pairedExact}`
    + (file.pairedFolded > 0 ? `+${file.pairedFolded}~` : "")
    + (file.pairedMoved > 0 ? `+${file.pairedMoved}^` : "")
}

/** The report as the lines printed to the terminal. */
export function reportLines(project: CodexProject, plans: readonly FilePlan[]): string[] {
  const files = plans.map(summarizeFile)
  const lines: string[] = []
  const languages = `${project.sourceLanguageTag ?? "?"} → ${project.targetLanguageTag ?? "?"}`
  lines.push("", `${project.name}  (${languages}, Codex project ${project.legacyId})`)
  if (project.git) {
    const dirty = project.git.dirtyFiles > 0 ? `, ${project.git.dirtyFiles} uncommitted file(s)` : ""
    lines.push(`  Codex clone at ${project.git.head.slice(0, 10)}${dirty}${project.git.remote ? ` of ${project.git.remote}` : ""}`)
  }
  lines.push("")
  const nameWidth = Math.max(4, ...files.map((file) => file.name.length))
  lines.push([
    pad("file", nameWidth), pad("cells", 6, true), pad("paired", 12, true), pad("pkg-only", 8, true),
    pad("codex-only", 10, true), pad("transl.", 7, true), pad("valid.", 6, true),
    ...OUTCOMES.map((outcome) => pad(outcome === "heuristic" ? "heur." : outcome, 8, true)),
    "  export",
  ].join(" "))
  for (const file of files) {
    const proof = file.exportProof
    lines.push([
      pad(file.name, nameWidth), pad(file.paragraphs, 6, true), pad(pairedColumn(file), 12, true),
      pad(file.packageOnly, 8, true), pad(file.codexOnly, 10, true), pad(file.translated, 7, true),
      pad(file.validated, 6, true),
      ...OUTCOMES.map((outcome) => pad(file.outcomes[outcome], 8, true)),
      `  ${proof ? (proof.ok ? `ok (${proof.applied})` : "REFUSED") : "-"}`,
    ].join(" "))
  }
  if (files.some((file) => file.pairedFolded > 0 || file.pairedMoved > 0)) {
    lines.push("  paired: exact, ~ apostrophe or spacing ignored, ^ found at another place in the file")
  }
  const restyled = files.reduce((sum, file) => sum + file.restyledOnSave, 0)
  if (restyled > 0) {
    lines.push(`  ${restyled} character(s) were set in another style on save by the app's own rules (a word out of a verse-reference run, a full stop out of a bold run); listed in report.json`)
  }

  const reasons = new Map<string, number>()
  for (const finding of unprovedCells(plans)) {
    const reason = finding.reason ?? "no reason recorded"
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
  }
  if (reasons.size > 0) {
    lines.push("", "Translations Codex's runs could not place, by reason:")
    for (const [reason, count] of [...reasons].sort((left, right) => right[1] - left[1])) {
      lines.push(`  ${pad(count, 6, true)}  ${reason}`)
    }
  }

  const blocking = blockers(plans)
  lines.push("")
  if (blocking.length === 0) {
    lines.push("Nothing blocks an apply.")
  } else {
    lines.push("Blocking an apply:")
    for (const blocker of blocking) lines.push(`  - ${blocker}`)
  }
  return lines
}

/** The same findings in full, for `report.json`. */
export function reportDocument(project: CodexProject, plans: readonly FilePlan[]): Record<string, unknown> {
  return {
    generatedAt: new Date().toISOString(),
    codexProject: {
      dir: project.dir,
      id: project.legacyId,
      name: project.name,
      sourceLanguage: project.sourceLanguageTag,
      targetLanguage: project.targetLanguageTag,
      git: project.git,
    },
    files: plans.map(summarizeFile),
    blockers: blockers(plans),
    unproved: unprovedCells(plans),
    codexOnly: plans.flatMap((plan) => plan.unpairedCodex.map((cell) => ({ file: plan.name, ...cell }))),
    packageOnly: plans.flatMap((plan) => plan.cells
      .filter((cell) => !cell.pairing)
      .map((cell) => ({ file: plan.name, cellId: cell.cellId, source: cell.source.value }))),
    foldedPairs: plans.flatMap((plan) => plan.cells
      .filter((cell) => cell.pairing === "folded" || cell.pairing === "moved")
      .map((cell) => ({ file: plan.name, cellId: cell.cellId, pairing: cell.pairing, source: cell.source.value }))),
    cutInsideWord: plans.flatMap((plan) => plan.cells
      .filter((cell) => cell.cutInsideWord)
      .map((cell) => ({ file: plan.name, cellId: cell.cellId, translation: headValue(cell) }))),
    restyledOnSave: plans.flatMap((plan) => plan.cells
      .filter((cell) => (cell.restyledOnSave ?? 0) > 0)
      .map((cell) => ({
        file: plan.name,
        cellId: cell.cellId,
        characters: cell.restyledOnSave,
        translation: headValue(cell),
      }))),
  }
}
