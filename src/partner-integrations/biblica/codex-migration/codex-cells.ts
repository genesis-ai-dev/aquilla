/**
 * Reading what Codex stored for one study-note cell.
 *
 * Codex's Biblica importer cut each InDesign paragraph into `idml-segment`
 * spans, one per character-style run, and its editor kept a translator's words
 * inside those spans. So a target cell records, run by run, which words the
 * translator set bold or italic — the one thing a plain-text copy loses.
 */

import type { CodexCell, EditHistory } from "@/lib/codex-editor/types"

export interface CodexSegment {
  /**
   * `data-segment-index`: the number Codex gave the run. Not a position —
   * Codex numbers the package's runs and keeps only some of them — but the
   * source and target of one cell use the same numbers for the same runs.
   */
  readonly index: number
  /** `data-character-style`, as Codex wrote it. */
  readonly style: string
  /** The run's text, with a `<br>` read as a newline. */
  readonly text: string
}

export interface CodexCellShape {
  readonly segments: readonly CodexSegment[]
  /**
   * True when the cell is one paragraph whose every word sits inside a segment
   * span. Anything else — a pasted `<p>` with no spans, a `<strong>`, words
   * between the spans — has no run to read a style from.
   */
  readonly clean: boolean
  /** The cell's wording with no markup: what a reader of the cell sees. */
  readonly plain: string
}

/** Collapse runs of whitespace the way the stored plain value does. */
export function wording(text: string): string {
  return text.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim()
}

function textWithLineBreaks(element: Element): string {
  const clone = element.cloneNode(true) as Element
  for (const lineBreak of clone.querySelectorAll("br")) {
    lineBreak.replaceWith(document.createTextNode("\n"))
  }
  return clone.textContent ?? ""
}

export function readCodexCellShape(html: string): CodexCellShape {
  const root = document.createElement("div")
  root.innerHTML = html
  // Codex wrote the paragraph as `indesign-paragraph` or `biblica-paragraph`
  // depending on which of its importers cut the file; the runs are the same.
  const paragraphs = root.querySelectorAll("p")
  const spans = [...root.querySelectorAll("span.idml-segment")]
  const segments = spans.map((span, position) => {
    const declared = Number(span.getAttribute("data-segment-index"))
    return {
      index: Number.isInteger(declared) ? declared : position,
      style: span.getAttribute("data-character-style") ?? "",
      text: textWithLineBreaks(span),
    }
  })
  const plain = textWithLineBreaks(root)
  let clean = paragraphs.length === 1 && root.children.length === 1 && segments.length > 0
  if (clean) {
    // Every span is a direct child of the paragraph, in ascending index
    // order, and holds nothing but text and line breaks.
    const paragraph = paragraphs[0]!
    clean = spans.every((span, position) => (
      span.parentElement === paragraph
      && (position === 0 || segments[position]!.index > segments[position - 1]!.index)
      && [...span.querySelectorAll("*")].every((child) => child.tagName === "BR")
    ))
  }
  if (clean) {
    clean = wording(segments.map((segment) => segment.text).join("")) === wording(plain)
  }
  return { segments, clean, plain: plain.trim() }
}

function dataFlag(cell: CodexCell | undefined, key: string): boolean {
  return (cell?.metadata.data as Record<string, unknown> | undefined)?.[key] === true
}

// Latest-edit-wins read of a boolean `metadata.data.*` flag from the cell's
// edit ledger, the rule `src/lib/migrate/map.ts` uses for the same flags.
function latestFlag(cell: CodexCell, path: string): { value: boolean; ts: number } | undefined {
  let latest: { value: boolean; ts: number } | undefined
  for (const edit of cell.metadata.edits ?? []) {
    if (edit.editMap?.join(".") !== path) continue
    const ts = typeof edit.timestamp === "number" ? edit.timestamp : -Infinity
    if (!latest || ts >= latest.ts) latest = { value: edit.value === true, ts }
  }
  return latest
}

function flag(cells: readonly (CodexCell | undefined)[], key: "deleted" | "merged"): boolean {
  return cells.some((cell) => (
    cell !== undefined
    && (latestFlag(cell, `metadata.data.${key}`)?.value ?? dataFlag(cell, key))
  ))
}

/** A cell that is content in Codex: not a milestone marker, not deleted, not merged away. */
export function isLiveCodexCell(...cells: readonly (CodexCell | undefined)[]): boolean {
  if (cells.some((cell) => (cell?.metadata.type as string | undefined) === "milestone")) return false
  return !flag(cells, "deleted") && !flag(cells, "merged")
}

/** Codex's eye-icon decision for a cell, when it ever made one. */
export function codexHiddenDecision(
  ...cells: readonly (CodexCell | undefined)[]
): { hidden: boolean; ts?: number } | undefined {
  let latest: { value: boolean; ts: number } | undefined
  for (const cell of cells) {
    const edit = cell ? latestFlag(cell, "metadata.data.hidden") : undefined
    if (edit && (!latest || edit.ts >= latest.ts)) latest = edit
  }
  if (latest) return { hidden: latest.value, ...(Number.isFinite(latest.ts) ? { ts: latest.ts } : {}) }
  return cells.some((cell) => dataFlag(cell, "hidden")) ? { hidden: true } : undefined
}

export interface CodexValueEdit {
  /** Position in `metadata.edits`, which keys the commit's deterministic id. */
  readonly ledgerIndex: number
  readonly edit: EditHistory
  readonly html: string
}

/** The cell's value-edit history, oldest first. */
export function codexValueEdits(cell: CodexCell): CodexValueEdit[] {
  const edits: CodexValueEdit[] = []
  ;(cell.metadata.edits ?? []).forEach((edit, ledgerIndex) => {
    if (edit.editMap?.[0] !== "value") return
    edits.push({
      ledgerIndex,
      edit,
      html: typeof edit.value === "string" ? edit.value : String(edit.value ?? ""),
    })
  })
  return edits
}
