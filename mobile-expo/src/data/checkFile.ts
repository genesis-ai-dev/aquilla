// Check file on the phone: the website's own deterministic "Check file" pass (src/lib/check/deterministic-check.ts,
// imported through @/), run on the lines already on the phone. Like the website it is local and session-only:
// nothing is sent or saved, and it needs no connection. The rules are the website's built-in checks with the
// project's own switches (settings.algorithmicChecks) plus the project's own rules (settings.rules), as the
// website's useRules puts them together; key terms come in as concepts when the phone has them.

import type { TranslationRule } from '@/lib/parsers/types'
import type { Concept } from '@/lib/terminology/types'

// The website's check is loaded with require: its types reach into the website's React hooks (CellData lives in
// src/hooks/useCells.ts), which the phone's typecheck can't follow. These are the parts of its shapes the phone uses.
type CellData = { id: string; fileId: string; original: string; translated: string; context: string; group: string; type: string; cellLabel?: string; status: 'empty' | 'unvalidated' | 'validated'; activeValidators: string[]; validationHistory: unknown[]; history: unknown[]; threads: unknown[] }
type CellRef = { cellId: string }
export type CheckRunResult = {
  checkedCellCount: number
  checkedRuleCount: number
  ruleFindings: { rule: TranslationRule; infractions: CellRef[] }[]
  termFindings: { conceptId: string; sourceTerm: string; approvedRenderings: string[]; totalOccurrences: number; consistentCount: number; flaggedCells: CellRef[] }[]
  capitalizationFindings: { code: 'mixed-case' | 'lowercase-heading-start'; form: string; cells: CellRef[] }[]
  spellingFindings: { form: string; occurrences: number; suggestion: string; suggestionOccurrences: number; cells: CellRef[] }[]
  totalFindingCount: number
}
type CheckInput = { fileId: string; cells: CellData[]; rules: TranslationRule[]; concepts: Concept[]; termMatching?: unknown; languageProfile?: unknown }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { runDeterministicCheck } = require('@/lib/check/deterministic-check') as { runDeterministicCheck: (input: CheckInput) => Promise<CheckRunResult> }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { resolveBuiltinRules } = require('@/lib/lqa/builtin-resolver') as { resolveBuiltinRules: (overrides: unknown) => TranslationRule[] }
import type { ProjectStore } from './store'
import { lineRef, lineState, type Line } from './types'
import { plural } from './words'

/** The project's settings the check reads (GET /api/v2/projects/:id/settings), when the phone has them. */
export type CheckSettings = { rules?: unknown; algorithmicChecks?: unknown; termMatching?: unknown; languageProfile?: unknown }

/** One line of the file as the website's check reads a cell. The cell id is the phone's line id. */
export function cellOf(line: Line, fileId: string): CellData {
  const state = lineState(line)
  return {
    id: line.id,
    fileId,
    original: line.source,
    translated: line.target,
    context: '',
    group: '',
    type: line.kind === 'heading' ? 'heading' : 'verse',
    cellLabel: line.label,
    status: state === 'empty' ? 'empty' : state === 'validated' ? 'validated' : 'unvalidated',
    activeValidators: line.validations.map((v) => v.by),
    validationHistory: [],
    history: [],
    threads: [],
  }
}

export function rulesFrom(settings: CheckSettings | undefined): TranslationRule[] {
  const own = Array.isArray(settings?.rules) ? (settings!.rules as TranslationRule[]) : []
  const builtins = resolveBuiltinRules(settings?.algorithmicChecks ?? undefined)
  return [...builtins, ...own]
}

type CheckStore = Pick<ProjectStore, 'project' | 'chapterLines'>

export async function checkFile(store: CheckStore, fileId: string, settings?: CheckSettings, concepts: Concept[] = []): Promise<CheckRunResult> {
  const file = store.project.files[fileId]
  const cells = file ? file.chapterIds.flatMap((c) => store.chapterLines(c).map((l) => cellOf(l, fileId))) : []
  return runDeterministicCheck({
    fileId,
    cells,
    rules: rulesFrom(settings),
    concepts,
    termMatching: settings?.termMatching,
    languageProfile: settings?.languageProfile ?? null,
  })
}

/** One finding as the phone lists it: a short title, one line under it, and the lines it is about. */
export type Finding = { key: string; kind: 'rule' | 'term' | 'case' | 'spelling'; title: string; sub: string; lineIds: string[]; severity?: string }

/** The result as a list, the most lines first within each kind (rules, key terms, capitals, spelling). */
export function findingsOf(r: CheckRunResult): Finding[] {
  const out: Finding[] = []
  for (const g of r.ruleFindings) {
    const ids = [...new Set(g.infractions.map((i) => i.cellId))]
    if (ids.length) out.push({ key: `rule:${g.rule.id}`, kind: 'rule', title: g.rule.name, sub: `${plural(ids.length, 'line')}${g.rule.description ? ` · ${g.rule.description}` : ''}`, lineIds: ids, severity: g.rule.severity })
  }
  for (const t of r.termFindings) {
    if (!t.flaggedCells.length) continue
    out.push({
      key: `term:${t.conceptId}`,
      kind: 'term',
      title: `“${t.sourceTerm}” not rendered as agreed`,
      sub: `${t.consistentCount} of ${t.totalOccurrences} use ${t.approvedRenderings.map((x) => `“${x}”`).join(' or ')}`,
      lineIds: t.flaggedCells.map((c) => c.cellId),
    })
  }
  for (const c of r.capitalizationFindings) {
    out.push({
      key: `case:${c.code}:${c.form}`,
      kind: 'case',
      title: c.code === 'mixed-case' ? `Odd capitals: “${c.form}”` : 'Heading starts with a small letter',
      sub: plural(c.cells.length, 'line'),
      lineIds: c.cells.map((x) => x.cellId),
    })
  }
  for (const s of r.spellingFindings) {
    out.push({
      key: `spell:${s.form}`,
      kind: 'spelling',
      title: `“${s.form}”: maybe “${s.suggestion}”?`,
      sub: `${plural(s.occurrences, 'time')} here; “${s.suggestion}” ${plural(s.suggestionOccurrences, 'time')}`,
      lineIds: [...new Set(s.cells.map((x) => x.cellId))],
    })
  }
  const order = { rule: 0, term: 1, case: 2, spelling: 3 }
  return out.sort((a, b) => order[a.kind] - order[b.kind] || b.lineIds.length - a.lineIds.length)
}

/** "Mark 1:4" style references of a finding's lines that are still in the file, in file order. */
export function findingRefs(store: Pick<ProjectStore, 'line' | 'chapter'>, lineIds: string[]): { lineId: string; ref: string; text: string }[] {
  return lineIds.flatMap((id) => {
    const l = store.line(id)
    if (!l) return []
    const ch = store.chapter(l.chapterId)
    return [{ lineId: id, ref: lineRef(ch, l), text: l.target || l.source }]
  })
}

/** Issues on one line (the Details step): the website's rule checks for that line alone, with the project's rules. */
export async function lineIssues(store: Pick<ProjectStore, 'project' | 'chapterLines' | 'line' | 'chapter'>, lineId: string, settings?: CheckSettings): Promise<Finding[]> {
  const line = store.line(lineId)
  if (!line) return []
  const fileId = store.chapter(line.chapterId).fileId
  const one = { project: { ...store.project, files: { [fileId]: { ...store.project.files[fileId]!, chapterIds: [line.chapterId] } } }, chapterLines: () => [line] }
  const r = await checkFile(one, fileId, settings)
  // Only the per-line rules: spelling and capitals need the whole file to tell a slip from the project's own spelling
  return findingsOf({ ...r, capitalizationFindings: [], spellingFindings: [], termFindings: r.termFindings })
}
