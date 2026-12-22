import { describe, it, expect, vi } from "vitest"
import { getDefaultAction, getVisibleActions, workspaceActions, completionBatchSizeFor, MAX_BATCH_COMPLETIONS } from "./registry"
import type { WorkspaceAction, WorkspaceActionContext } from "./types"
import type { ProjectRecord } from "@/lib/parsers/types"
import { ROLE } from "@/lib/frontier/roles"
import { en } from "@/lib/i18n/messages/en"
import { translate } from "@/lib/i18n/translate"
import { formatList } from "@/lib/i18n/format"
import type { TFunction } from "@/lib/i18n/I18nProvider"
import type { BatchValidateCandidate } from "@/lib/review/batch-validate-summary"
import { summarizeBatchValidate } from "@/lib/review/batch-validate-summary"
import { renderHook } from "@testing-library/react"
import { useHealth, type HealthCell } from "@/hooks/useHealth"
import { laneLineStatus } from "@/lib/lanes/lane-delivers"
import { draftableCount, type DraftChoiceCell } from "@/lib/review/batch-file-options"

// English-only `t`, standing in for the real I18nProvider hook — description()
// is resolved outside React (registry.ts has no component tree), so tests
// call it the same way ProjectWorkspace does: inject a `t`, don't hardcode
// English strings here.
const t: TFunction = (key, vars) => translate(undefined, key, vars)

// `useFormat().list` outside React (AQU-1507) — the locale-aware join a
// confirmation body that enumerates several clauses needs.
const joinList = (items: readonly string[]) => formatList(items)

// `en` values are `string | PluralMessage`; every labelKey used below resolves
// to a plain string, so this narrows without a plural-form branch.
function englishOf(key: WorkspaceAction["labelKey"]): string {
  const v = en[key]
  return typeof v === "string" ? v : ""
}

const project: ProjectRecord = {
  id: "p1", name: "t", sourceLanguage: "en", targetLanguage: "fr",
  createdAt: "2026-01-01T00:00:00Z",
  files: [{ id: "f1", name: "a", type: "md", createdAt: "2026-01-01T00:00:00Z", cellCount: 10 }],
  members: [],
}

function ctx(overrides: Partial<WorkspaceActionContext> = {}): WorkspaceActionContext {
  return {
    project,
    activeFileId: null,
    fileProgress: new Map(),
    ...overrides,
  }
}

// ── AQU-1507 fixtures: candidates for the shared batch-validate summary ─────
const ME = "me"

function cell(i: number, over: Partial<BatchValidateCandidate> = {}): BatchValidateCandidate {
  return { id: `c${i}`, fileId: "f1", translated: "bonjour", targetEventId: `e${i}`, ...over }
}
const make = (n: number, over: Partial<BatchValidateCandidate> = {}) =>
  Array.from({ length: n }, (_, i) => cell(i, over))

/** Human-written, committed, not yet signed off by me — the run validates these. */
const eligibleCells = (n: number) => make(n)
/** No target text at all: the footer counts them, the run cannot. */
const untranslatedCells = (n: number) => make(n, { translated: "", targetEventId: null })
/** Already carrying my validation, so a second vote would be a wasted request. */
const alreadyMineCells = (n: number) => make(n, { activeValidators: [ME] })
/** Translated but never committed: the footer counts them, the run cannot. */
const uncommittedCells = (n: number) => make(n, { targetEventId: null })

function summarizeOptions(over: Partial<Parameters<typeof summarizeBatchValidate>[1]> = {}) {
  return { username: ME, myScopes: [], activeLane: "fr", ...over }
}

/**
 * The confirmation body the dialog would render, driven through the SAME
 * summary `runBatchValidate` consumes — which is the whole point of AQU-1507.
 */
function batchValidateDescription(
  candidates: BatchValidateCandidate[],
  over: { project?: ProjectRecord, cap?: number | null, canValidate?: boolean } = {},
): string {
  const action = workspaceActions.find((a) => a.id === "batch-validate")!
  const summary = summarizeBatchValidate(
    candidates,
    summarizeOptions({ cap: over.cap, canValidate: over.canValidate }),
  )
  return action.requiresConfirmation!.description(
    ctx({
      project: over.project ?? project,
      activeFileId: "f1",
      batchValidateSummary: () => summary,
    }),
    t,
    joinList,
  )
}

function mockActions(): WorkspaceAction[] {
  return [
    {
      id: "import-new", labelKey: "nav.workspaceActions.import",
      group: "primary",
      isAvailable: () => true,
      isDefault: (c) => c.activeFileId == null,
      run: vi.fn(),
    },
    {
      id: "run-completions", labelKey: "nav.workspaceActions.runCompletions.label",
      group: "primary",
      isAvailable: (c) => c.activeFileId != null,
      isDefault: (c) => {
        if (!c.activeFileId) return false
        const p = c.fileProgress.get(c.activeFileId)
        return !!p && p.translated < p.total
      },
      run: vi.fn(),
    },
    {
      id: "export", labelKey: "nav.workspaceActions.export",
      group: "primary",
      isAvailable: (c) => c.activeFileId != null,
      isDefault: (c) => {
        if (!c.activeFileId) return false
        const p = c.fileProgress.get(c.activeFileId)
        return !!p && p.total > 0 && p.validated === p.total
      },
      run: vi.fn(),
    },
  ]
}

describe("getDefaultAction", () => {
  it("returns import-new when no file open", () => {
    const def = getDefaultAction(mockActions(), ctx())
    expect(def.id).toBe("import-new")
  })
  it("returns run-completions when file open and partially translated", () => {
    const progress = new Map([["f1", { translated: 5, validated: 0, total: 10 }]])
    const def = getDefaultAction(mockActions(), ctx({ activeFileId: "f1", fileProgress: progress }))
    expect(def.id).toBe("run-completions")
  })
  it("returns export when file fully validated", () => {
    const progress = new Map([["f1", { translated: 10, validated: 10, total: 10 }]])
    const def = getDefaultAction(mockActions(), ctx({ activeFileId: "f1", fileProgress: progress }))
    expect(def.id).toBe("export")
  })
  it("falls back to first available when no isDefault matches", () => {
    const acts: WorkspaceAction[] = [
      { id: "a", labelKey: "common.save", group: "primary", isAvailable: () => false, run: vi.fn() },
      { id: "b", labelKey: "common.cancel", group: "primary", isAvailable: () => true, run: vi.fn() },
    ]
    const def = getDefaultAction(acts, ctx())
    expect(def.id).toBe("b")
  })
})

describe("export org-policy gate (AQU-253, revised)", () => {
  // AQU-253 revised: the export action stays VISIBLE regardless of the org
  // export floor. The gate moved into ExportDialog, which shows an explicit
  // "you don't have export permission" panel with a help link — a menu item
  // that silently disappears left users unable to learn why. The actual
  // export routes still enforce the floor server-side.
  const exportAction = workspaceActions.find((a) => a.id === "export")!

  it("stays visible when org policy forbids export (dialog shows the gate)", () => {
    expect(
      exportAction.isAvailable(ctx({ activeFileId: "f1", canExportByOrgPolicy: false })),
    ).toBe(true)
  })

  it("shows Export while policy is unknown (optimistic pre-fetch) or allowed", () => {
    expect(exportAction.isAvailable(ctx({ activeFileId: "f1" }))).toBe(true)
    expect(
      exportAction.isAvailable(ctx({ activeFileId: "f1", canExportByOrgPolicy: true })),
    ).toBe(true)
  })
})

describe("AQU-365: header actions hidden for below-floor roles", () => {
  const runCompletions = workspaceActions.find((a) => a.id === "run-completions")!
  const completeAll = workspaceActions.find((a) => a.id === "complete-all")!
  const batchValidate = workspaceActions.find((a) => a.id === "batch-validate")!

  function ctxWithRole(roleLevel: number | null, overrides: Partial<WorkspaceActionContext> = {}) {
    const projectWithRole: ProjectRecord = roleLevel === null
      ? project
      : { ...project, syncRole: { level: roleLevel, name: "test", source: "server", fetchedAt: "2026-01-01T00:00:00Z" } }
    return ctx({ project: projectWithRole, activeFileId: "f1", ...overrides })
  }

  it("hides Run AI completions / Complete all / Batch validate for a VIEWER (100)", () => {
    const c = ctxWithRole(ROLE.VIEWER)
    expect(runCompletions.isAvailable(c)).toBe(false)
    expect(completeAll.isAvailable(c)).toBe(false)
    expect(batchValidate.isAvailable(c)).toBe(false)
  })

  it("shows Batch validate (floor=reviewer) but hides translate actions (floor=contributor) for a REVIEWER (300)", () => {
    const c = ctxWithRole(ROLE.REVIEWER)
    expect(runCompletions.isAvailable(c)).toBe(false)
    expect(completeAll.isAvailable(c)).toBe(false)
    expect(batchValidate.isAvailable(c)).toBe(true)
  })

  it("shows all three for a CONTRIBUTOR (400)", () => {
    const progress = new Map([["f1", { translated: 5, validated: 0, total: 10 }]])
    const c = ctxWithRole(ROLE.CONTRIBUTOR, { fileProgress: progress, draftable: 5 })
    expect(runCompletions.isAvailable(c)).toBe(true)
    expect(completeAll.isAvailable(c)).toBe(true)
    expect(batchValidate.isAvailable(c)).toBe(true)
  })

  it("opens the file modal for drafting and for text validation", () => {
    expect(runCompletions.opensFileModal).toBe("draft-next")
    expect(completeAll.opensFileModal).toBe("draft-all")
    expect(batchValidate.opensFileModal).toBe("validate")
  })

  // AQU-1397 (Pattani Malay): AI completions were offered on a chapter with no
  // empty lines. Most likely this was "Run AI completions", which stayed in the
  // file menu whatever the file held; in September its confirm read "...for
  // the next 0 untranslated cells" with a Run button. Both draft entries now
  // show only when the Draft window has something to offer.
  it("offers no drafting on a file with nothing to draft", () => {
    const finished = new Map([["f1", { translated: 10, validated: 3, total: 10 }]])
    const c = ctxWithRole(ROLE.CONTRIBUTOR, { fileProgress: finished, draftable: 0 })
    expect(runCompletions.isAvailable(c)).toBe(false)
    expect(completeAll.isAvailable(c)).toBe(false)
    const ids = getVisibleActions(workspaceActions, c).map((a) => a.id)
    expect(ids).not.toContain("run-completions")
    expect(ids).not.toContain("complete-all")
    // Validation is still on offer: that is the next step for a full file.
    expect(ids).toContain("batch-validate")
  })

  it("offers no drafting before the open file has been counted", () => {
    const c = ctxWithRole(ROLE.CONTRIBUTOR, { fileProgress: new Map([["f1", { translated: 5, validated: 0, total: 10 }]]) })
    expect(runCompletions.isAvailable(c)).toBe(false)
    expect(completeAll.isAvailable(c)).toBe(false)
  })

  it("fails open (shows) for a local project with no syncRole", () => {
    const c = ctxWithRole(null, { fileProgress: new Map([["f1", { translated: 5, validated: 0, total: 10 }]]), draftable: 5 })
    expect(runCompletions.isAvailable(c)).toBe(true)
    expect(batchValidate.isAvailable(c)).toBe(true)
  })
})

// AQU-481: the source-import action was the one primary entry with no role gate
// (`isAvailable: () => true`), so a VIEWER got the full Import type-picker with
// every importer clickable. Source import emits `file.create`, whose server
// floor is PROJECT_LEAD (500) — the server always refused, making this an
// affordance-honesty bug rather than a security hole. These guard the floor.
// AQU-1365: the same dialog now also imports a translation of a file already
// here (`target.cell.commit`, CONTRIBUTOR 400), so the floor moved down to
// Contributor; the dialog greys out New source text below PROJECT_LEAD.
describe("AQU-481 / AQU-1365: Import is refused below CONTRIBUTOR", () => {
  const importNew = workspaceActions.find((a) => a.id === "import-new")!

  function ctxWithRole(roleLevel: number | null, overrides: Partial<WorkspaceActionContext> = {}) {
    const projectWithRole: ProjectRecord = roleLevel === null
      ? project
      : { ...project, syncRole: { level: roleLevel, name: "test", source: "server", fetchedAt: "2026-01-01T00:00:00Z" } }
    return ctx({ project: projectWithRole, ...overrides })
  }

  it("refuses the import action for a VIEWER (100) — the reported repro", () => {
    expect(importNew.isAvailable(ctxWithRole(ROLE.VIEWER))).toBe(false)
    // …and with a file open, which is the "More actions" half of the repro.
    expect(importNew.isAvailable(ctxWithRole(ROLE.VIEWER, { activeFileId: "f1" }))).toBe(false)
  })

  it("refuses every role below CONTRIBUTOR (400)", () => {
    for (const level of [ROLE.VIEWER, ROLE.COMMENTER, ROLE.REVIEWER]) {
      expect(importNew.isAvailable(ctxWithRole(level))).toBe(false)
    }
  })

  it("allows CONTRIBUTOR (400) and above — a Contributor imports a translation", () => {
    for (const level of [ROLE.CONTRIBUTOR, ROLE.PROJECT_LEAD, ROLE.MAINTAINER, ROLE.OWNER]) {
      expect(importNew.isAvailable(ctxWithRole(level))).toBe(true)
    }
  })

  it("fails open for a local project with no resolved syncRole", () => {
    // No server floor to enforce against — a local/unsynced project must keep
    // importing, same convention as canPerform and the AQU-365 actions above.
    expect(importNew.isAvailable(ctxWithRole(null))).toBe(true)
  })

  it("no longer offers import as the default action to a viewer with no file open", () => {
    // getDefaultAction only ever picks from getVisibleActions, so the gate above
    // is what keeps a viewer's primary CTA off a dialog the server refuses.
    const visible = getVisibleActions(workspaceActions, ctxWithRole(ROLE.VIEWER))
    expect(visible.map((a) => a.id)).not.toContain("import-new")
  })
})

// AQU-1365: target import starts from the big Import button now ("A
// translation"), so the menu no longer carries a second import entry that a
// translator can confuse with it. AQU-503's wording rule ("target" must be
// findable) moved to the dialog's choice card (ImportDialog.translation.test).
describe("AQU-1365: no file-scoped target import action remains in the menu", () => {
  it("offers exactly one import action, and it is the Import dialog", () => {
    const imports = workspaceActions.filter((a) => a.id.startsWith("import"))
    expect(imports.map((a) => a.id)).toEqual(["import-new"])
    expect(workspaceActions.some((a) => englishOf(a.labelKey).toLowerCase().includes("target"))).toBe(false)
  })
})

// AQU-586: configurable batch sizes for Run AI completions / Batch validate.
describe("completionBatchSizeFor", () => {
  it("defaults to MAX_BATCH_COMPLETIONS when unset", () => {
    expect(completionBatchSizeFor(project)).toBe(MAX_BATCH_COMPLETIONS)
  })

  it("returns the project's configured completion batch size", () => {
    const p: ProjectRecord = { ...project, completionSettings: { endpoint: "", model: "", maxTokens: 512, temperature: 0.3, systemPrompt: "", completionBatchSize: 25 } }
    expect(completionBatchSizeFor(p)).toBe(25)
  })

  it("clamps an over-large stored value to 50 and ignores non-positive values", () => {
    const big: ProjectRecord = { ...project, completionSettings: { endpoint: "", model: "", maxTokens: 512, temperature: 0.3, systemPrompt: "", completionBatchSize: 9999 } }
    expect(completionBatchSizeFor(big)).toBe(50)
    const zero: ProjectRecord = { ...project, completionSettings: { endpoint: "", model: "", maxTokens: 512, temperature: 0.3, systemPrompt: "", completionBatchSize: 0 } }
    expect(completionBatchSizeFor(zero)).toBe(MAX_BATCH_COMPLETIONS)
  })

  it("the run-completions confirmation reflects the configured batch size", () => {
    const p: ProjectRecord = { ...project, completionSettings: { endpoint: "", model: "", maxTokens: 512, temperature: 0.3, systemPrompt: "", completionBatchSize: 3 } }
    const action = workspaceActions.find((a) => a.id === "run-completions")!
    const desc = action.requiresConfirmation!.description(
      ctx({ project: p, activeFileId: "f1", fileProgress: new Map([["f1", { translated: 0, validated: 0, total: 10 }]]) }),
      t,
      joinList,
    )
    expect(desc).toContain("next 3 untranslated cells")
    expect(desc).toContain("7 more after this")
  })

  // AQU-2507 (was AQU-1507/586): `validationBatchSize` is the run's CHUNK size
  // now, not a per-click ceiling, so the confirmation promises every eligible
  // cell in the file and says the one click finishes it. The AQU-1507
  // invariant is untouched — the number still comes from the summary the run
  // consumes — but the run no longer stops short, so neither does the promise.
  it("the batch-validate confirmation promises the whole file and says the run finishes it", () => {
    const p: ProjectRecord = { ...project, completionSettings: { endpoint: "", model: "", maxTokens: 512, temperature: 0.3, systemPrompt: "", validationBatchSize: 5 } }
    const desc = batchValidateDescription(
      eligibleCells(20),
      { project: p },
    )
    expect(desc).toContain("validates 20 eligible cells")
    expect(desc).toContain("saves in batches of 5 cells and keeps going until the file is done")
    expect(desc).not.toContain("At most")
    expect(desc).not.toContain("run again to continue")
  })
})

// ── AQU-1507: the confirmation promises what the RUN will do ────────────────
//
// The body used to be built from file progress (`total - validated`), which
// counts untranslated cells, cells this reader had already signed off and cells
// outside their assignment — none of which the run touches. On the reported file that read "83 cells are currently unvalidated"
// and then validated zero. These tests pin the count to the very summary the
// run consumes, so the two cannot drift apart again.
describe("batch-validate confirmation body", () => {
  it("promises only the cells the run will validate, and names the rest", () => {
    // The reported file: 4 cells already signed off by this reader and 79
    // untranslated cells, of which none is eligible.
    const desc = batchValidateDescription([
      ...untranslatedCells(79),
      ...alreadyMineCells(4),
    ])
    // 83 is still a true number about this file — it is what the run will NOT
    // touch. What must be gone is 83 offered as the thing about to happen.
    expect(desc).not.toContain("83 cells are currently unvalidated")
    expect(desc).not.toContain("validates 83")
    expect(desc).toContain("Nothing in this file can be batch-validated right now.")
    expect(desc).toContain("Skipped 83 cells")
    expect(desc).toContain("79 still need a translation")
    expect(desc).toContain("4 you had already validated")
  })

  it("counts a mixed file the way the run does, and accounts for every cell", () => {
    const candidates = [
      ...eligibleCells(6),
      ...untranslatedCells(3),
      ...uncommittedCells(2),
      ...alreadyMineCells(1),
    ]
    const summary = summarizeBatchValidate(candidates, summarizeOptions({}))
    // The invariant the dialog rests on: nothing is silently unaccounted for.
    expect(summary.validatable.length + summary.skippedTotal + summary.cappedOut)
      .toBe(candidates.length)

    const desc = batchValidateDescription(candidates)
    expect(desc).toContain("validates 6 eligible cells")
    expect(desc).toContain("Skipped 6 cells")
    expect(desc).toContain("3 still need a translation")
    expect(desc).toContain("2 have no saved translation yet")
    expect(desc).toContain("1 you had already validated")
  })

  // The AQU-1507 regression guard proper: the dialog must not carry its own
  // notion of eligibility. Flip a cell so the SHARED predicate rejects it and
  // the promised number has to move with it.
  it("follows the shared eligibility predicate rather than a count of its own", () => {
    const cells = eligibleCells(4)
    expect(batchValidateDescription(cells)).toContain("validates 4 eligible cells")
    const withIneligible: BatchValidateCandidate[] = [
      ...cells.slice(0, 3),
      { ...cells[3], targetEventId: null },
    ]
    expect(batchValidateDescription(withIneligible)).toContain("validates 3 eligible cells")
  })

  it("says there is nothing to look at on an empty file, without promising success", () => {
    const desc = batchValidateDescription([])
    expect(desc).toBe("There are no cells here to validate.")
  })

  it("explains a role below the validation floor instead of offering a count", () => {
    const desc = batchValidateDescription(eligibleCells(3), { canValidate: false })
    expect(desc).toBe("Your role cannot validate cells in this project.")
  })
})

// Walk 10-02: a reader off the named-validator list could tick the box and
// press "Validate text", which sent nothing and toasted the body back at them.
describe("batch-validate can be confirmed only when the run will validate something", () => {
  const action = workspaceActions.find((a) => a.id === "batch-validate")!
  const canConfirm = (
    candidates: BatchValidateCandidate[],
    over: Partial<Parameters<typeof summarizeBatchValidate>[1]> = {},
    activeFileId: string | null = "f1",
  ) => {
    const summary = summarizeBatchValidate(candidates, summarizeOptions(over))
    return action.requiresConfirmation!.canConfirm!(ctx({ activeFileId, batchValidateSummary: () => summary }))
  }

  it("allows a run with eligible cells, including a partial one", () => {
    expect(canConfirm(eligibleCells(2))).toBe(true)
    expect(canConfirm([...eligibleCells(1), ...alreadyMineCells(2)])).toBe(true)
  })

  it("blocks every outcome that validates nothing", () => {
    expect(canConfirm(eligibleCells(3), { canValidate: false, noPermissionReason: "allowlist" })).toBe(false)
    expect(canConfirm(eligibleCells(3), { canValidate: false })).toBe(false)
    expect(canConfirm(eligibleCells(3), { hasTarget: false })).toBe(false)
    expect(canConfirm([])).toBe(false)
    expect(canConfirm([...untranslatedCells(2), ...alreadyMineCells(1)])).toBe(false)
  })

  it("blocks when no file is open or the summary cannot be computed", () => {
    expect(canConfirm(eligibleCells(2), {}, null)).toBe(false)
    expect(action.requiresConfirmation!.canConfirm!(ctx({ activeFileId: "f1" }))).toBe(false)
  })
})

describe("getVisibleActions", () => {
  it("filters out unavailable actions", () => {
    const acts: WorkspaceAction[] = [
      { id: "a", labelKey: "common.save", group: "primary", isAvailable: () => false, run: vi.fn() },
      { id: "b", labelKey: "common.cancel", group: "primary", isAvailable: () => true, run: vi.fn() },
    ]
    const visible = getVisibleActions(acts, ctx())
    expect(visible.map((a) => a.id)).toEqual(["b"])
  })
})

// ── The two audio actions are gated on audioCounts (2026-08-27) ─────────────
//
// `ctx()` never set `audioCounts`, so nothing pinned what these numbers do —
// which is how "Transcribe all recordings" came to be hidden outright on every
// file with an audio-cue sibling without a test noticing. On those files the
// count was computed over subtitle rows, which never carry a `selectedAudioId`,
// so it was permanently 0 and this predicate removed the item from the menu.
// A hidden item has no disabled state and no explanation: it simply is not
// there.
describe("the audio actions are gated on their counts", () => {
  const find = (id: string) => workspaceActions.find((a) => a.id === id)!

  it("offers each action only when there is work for it", () => {
    const transcribe = find("transcribe-all")
    const synth = find("synth-all")
    const counts = (untranscribed: number, unsynthesized: number) =>
      ctx({ activeFileId: "f1", audioCounts: { untranscribed, unsynthesized } })

    expect(transcribe.isAvailable!(counts(3, 0))).toBe(true)
    expect(transcribe.isAvailable!(counts(0, 3))).toBe(false)
    expect(synth.isAvailable!(counts(0, 3))).toBe(true)
    expect(synth.isAvailable!(counts(3, 0))).toBe(false)
  })

  it("offers neither with no file open, whatever the counts say", () => {
    const open = { audioCounts: { untranscribed: 5, unsynthesized: 5 } }
    expect(find("transcribe-all").isAvailable!(ctx({ ...open, activeFileId: null }))).toBe(false)
    expect(find("synth-all").isAvailable!(ctx({ ...open, activeFileId: null }))).toBe(false)
  })

  it("treats absent counts as no work rather than throwing", () => {
    const bare = ctx({ activeFileId: "f1" })
    expect(find("transcribe-all").isAvailable!(bare)).toBe(false)
    expect(find("synth-all").isAvailable!(bare)).toBe(false)
  })

  // The number in the confirmation dialog is the number the user consents to,
  // so it has to be the same one the gate used.
  it("confirms with the count it was gated on", () => {
    const c = ctx({ activeFileId: "f1", audioCounts: { untranscribed: 7, unsynthesized: 4 } })
    expect(find("transcribe-all").requiresConfirmation!.description(c, t, joinList)).toContain("7")
    expect(find("synth-all").requiresConfirmation!.description(c, t, joinList)).toContain("4")
  })

  // AQU-1109: Change voice converts existing takes; it never generates from text.
  it("offers Change voice only when a take can be re-voiced, and says so", () => {
    const change = find("change-voice-all")
    const counts = (voiceChangeable: number) =>
      ctx({ activeFileId: "f1", audioCounts: { untranscribed: 0, unsynthesized: 9, voiceChangeable } })
    expect(change.isAvailable!(counts(0))).toBe(false)
    expect(change.isAvailable!(ctx({ activeFileId: "f1" }))).toBe(false)
    expect(change.isAvailable!(ctx({ activeFileId: null, audioCounts: { untranscribed: 0, unsynthesized: 0, voiceChangeable: 3 } }))).toBe(false)
    expect(change.isAvailable!(counts(3))).toBe(true)
    const body = change.requiresConfirmation!.description(counts(3), t, joinList)
    expect(body).toContain("3 cells")
    // AQU-2291: no quality knob any more — one voice-forge pass.
    expect(body).not.toMatch(/quality/i)
    expect(body).toContain("Nothing is generated from text.")
  })
})

// ── AQU-490: bulk recording validation ─────────────────────────────────────
//
// Sam's ruling: a SEPARATE action beside the text one, in both places a bulk
// text validate lives. Never combined — a reviewer signing off translations
// has not listened to the recordings, and one button doing both would collect
// sign-off nobody meant to give.
describe("batch-validate-audio", () => {
  const action = () => workspaceActions.find((a) => a.id === "batch-validate-audio")!
  const withRole = (roleLevel: number, overrides: Partial<WorkspaceActionContext> = {}) => ctx({
    project: { ...project, syncRole: { level: roleLevel, name: "t", source: "server", fetchedAt: "2026-01-01T00:00:00Z" } },
    activeFileId: "f1",
    ...overrides,
  })

  it("exists as its own action, distinct from the text one", () => {
    expect(action()).toBeDefined()
    expect(workspaceActions.find((a) => a.id === "batch-validate")).toBeDefined()
  })

  // A text-only project must not grow a menu item it can do nothing with.
  it("hides itself when the file has no take this user could validate", () => {
    expect(action().isAvailable(withRole(600, { audioCounts: { untranscribed: 0, unsynthesized: 0, validatableTakes: 0 } }))).toBe(false)
    expect(action().isAvailable(withRole(600, { audioCounts: { untranscribed: 3, unsynthesized: 2 } }))).toBe(false)
  })

  it("appears once there is something to sign off", () => {
    expect(action().isAvailable(withRole(600, { audioCounts: { untranscribed: 0, unsynthesized: 0, validatableTakes: 4 } }))).toBe(true)
  })

  // Reviewer floor, same as the text action — and the same as the server's.
  it("stays hidden below the reviewer floor", () => {
    const counts = { untranscribed: 0, unsynthesized: 0, validatableTakes: 4 }
    expect(action().isAvailable(withRole(ROLE.COMMENTER, { audioCounts: counts }))).toBe(false)
    expect(action().isAvailable(withRole(ROLE.REVIEWER, { audioCounts: counts }))).toBe(true)
  })

  // The dialog is where the chapter and the recordings are chosen; a yes/no
  // prompt in front of it would ask about a run nobody has described yet.
  it("opens its own dialog without a prompt, never the text one", () => {
    const runBatchValidate = vi.fn()
    const openBatchValidateAudio = vi.fn()
    expect(action().requiresConfirmation).toBeUndefined()
    action().run(withRole(600), { runBatchValidate, openBatchValidateAudio } as never)
    expect(openBatchValidateAudio).toHaveBeenCalledTimes(1)
    expect(runBatchValidate).not.toHaveBeenCalled()
  })
})

// AQU-1759: the row menu's split, for every line of the file. Offered only
// where the row entry would be, and the confirmation promises the count the
// run will split — or says there is nothing, with no confirm at all.
describe("split-quotes", () => {
  const action = () => workspaceActions.find((a) => a.id === "split-quotes")!
  const at = (rows: number, lines: number, may = true) => ctx({
    activeFileId: "f1",
    canSplitAtQuotes: () => may,
    quoteSplitSummary: () => ({ rows, lines }),
  })

  it("is offered only to someone who may split rows in this file", () => {
    expect(action().isAvailable(at(3, 7, false))).toBe(false)
    expect(action().isAvailable(ctx({ activeFileId: "f1" }))).toBe(false)
    expect(action().isAvailable(at(3, 7))).toBe(true)
  })

  it("promises the count it will split, and offers no confirm when there is none", () => {
    const confirm = action().requiresConfirmation!
    expect(confirm.description(at(3, 7), t, joinList)).toContain("3 lines in this file hold more than one speaker")
    expect(confirm.description(at(3, 7), t, joinList)).toContain("they become 7 lines")
    expect(confirm.canConfirm!(at(3, 7))).toBe(true)
    expect(confirm.description(at(0, 0), t, joinList)).toBe(englishOf("nav.workspaceActions.splitQuotes.none"))
    expect(confirm.canConfirm!(at(0, 0))).toBe(false)
  })
})

// Media redesign slice 2 (P2.3): a language that delivers Audio and no text
// has no AI drafting, no text validation and no voice generated from text in
// its file menu; its audio actions stay, and a Text language keeps them all.
describe("an Audio language's file menu", () => {
  const fileProgress = new Map([["f1", { total: 10, translated: 4, validated: 1 }]])
  const ids = (overrides: Partial<WorkspaceActionContext>) =>
    getVisibleActions(workspaceActions, ctx({ activeFileId: "f1", fileProgress, draftable: 6, ...overrides })).map((a) => a.id)
  const audioCounts = { untranscribed: 2, unsynthesized: 3, voiceChangeable: 1 }

  it("drops the text-only actions", () => {
    const audio = ids({ audioOnlyLane: true, audioCounts })
    for (const id of ["run-completions", "complete-all", "batch-validate", "synth-all"]) {
      expect(audio, id).not.toContain(id)
    }
    expect(audio).toEqual(expect.arrayContaining(["transcribe-all", "change-voice-all"]))
  })

  it("leaves a Text language's menu as it was", () => {
    expect(ids({ audioCounts })).toEqual(ids({ audioOnlyLane: false, audioCounts }))
    expect(ids({ audioCounts })).toEqual(expect.arrayContaining(["run-completions", "complete-all", "batch-validate", "synth-all"]))
  })
})

// AQU-2664 (board 71A): "Even out loudness…" in Run on this file, after Change
// voice and before Split at quotes. It opens the window; no confirmation.
describe("even-out", () => {
  const action = () => workspaceActions.find((a) => a.id === "even-out")!
  const withRole = (level: number) => ({ ...project, syncRole: { level, name: "test", source: "server" as const, fetchedAt: "2026-01-01T00:00:00Z" } })

  it("sits after Change voice and before Split at quotes", () => {
    const ids = workspaceActions.map((a) => a.id)
    expect(ids.indexOf("even-out")).toBe(ids.indexOf("change-voice-all") + 1)
    expect(ids.indexOf("split-quotes")).toBe(ids.indexOf("even-out") + 1)
    expect(t(action().labelKey)).toBe("Even out loudness…")
  })

  it("is offered on a file with takes, to a contributor and up", () => {
    expect(action().isAvailable(ctx({ activeFileId: "f1", evenOutTakes: () => 0 }))).toBe(false)
    expect(action().isAvailable(ctx({ activeFileId: "f1", evenOutTakes: () => 4 }))).toBe(true)
    expect(action().isAvailable(ctx({ project: withRole(200), activeFileId: "f1", evenOutTakes: () => 4 }))).toBe(false)
    expect(action().isAvailable(ctx({ project: withRole(400), activeFileId: "f1", evenOutTakes: () => 4 }))).toBe(true)
  })

  it("opens the window with no confirmation", () => {
    const openEvenOut = vi.fn()
    expect(action().requiresConfirmation).toBeUndefined()
    action().run(ctx({ activeFileId: "f1" }), { openEvenOut } as never)
    expect(openEvenOut).toHaveBeenCalledOnce()
    })
  })

// AQU-1397: the two draft entries open the Draft window, so they show exactly
// when that window has something to offer: an empty line it would draft, or an
// untouched AI draft it would offer to refresh. The menu used to ask the
// file's progress count instead, which disagrees with the window in both
// directions. These build the menu the way the workspace does: the live count
// from the real useHealth, and `draftable` from the window's own list.
describe("AQU-1397: the draft entries offer what the Draft window offers", () => {
  type Line = HealthCell & DraftChoiceCell
  const drafting = ["run-completions", "complete-all"]

  function menuFor(cells: Line[]): string[] {
    const { result } = renderHook(() => useHealth(new Map([["f1", cells]]), [], { enabled: false }))
    return getVisibleActions(workspaceActions, ctx({
      activeFileId: "f1",
      fileProgress: result.current.fileProgress,
      draftable: draftableCount(cells),
    })).map((a) => a.id)
  }

  const human = (id: string): Line => ({ id, original: `src ${id}`, translated: `text ${id}`, status: "unvalidated" })

  it("Text and audio: offers drafting while recorded lines still have no text", () => {
    // A recorded line counts as started in a Text and audio language, so the
    // progress count reads full; the window would still draft its text.
    const line = (id: string, text: string, recorded: boolean): Line => ({
      id, original: `src ${id}`, translated: text,
      status: text ? "unvalidated" : "empty",
      hasOwnTake: recorded,
      laneStatus: laneLineStatus("text_and_audio", {
        textFilled: Boolean(text), textValidated: false, recorded, audioApproved: false,
      }),
    })
    const ids = menuFor([line("a", "done", false), line("b", "done", true), line("c", "", true), line("d", "", true)])
    expect(ids).toEqual(expect.arrayContaining(drafting))
  })

  it("offers no drafting when the only empty line is hidden", () => {
    const ids = menuFor([human("a"), human("b"), { id: "c", original: "src c", translated: "", status: "empty", hidden: true }])
    for (const id of drafting) expect(ids, id).not.toContain(id)
  })

  it("offers no drafting when the only empty line has no source text", () => {
    const ids = menuFor([human("a"), human("b"), { id: "c", original: "", translated: "", status: "empty" }])
    for (const id of drafting) expect(ids, id).not.toContain(id)
  })

  it("keeps the entries on a file of AI drafts nobody has reviewed, for the window's refresh", () => {
    const ai = (id: string): Line => ({ ...human(id), aiDrafted: true })
    const ids = menuFor([ai("a"), ai("b"), ai("c")])
    expect(ids).toEqual(expect.arrayContaining(drafting))
  })

  it("offers no drafting on a file of text people wrote", () => {
    const ids = menuFor([human("a"), human("b"), human("c")])
    for (const id of drafting) expect(ids, id).not.toContain(id)
    expect(ids).toContain("batch-validate")
  })
})
