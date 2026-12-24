// One open paged preview: the worker that sets the pages, the fonts in the
// frame, the renderer that draws, and the cells that feed it. No React here;
// the hook beside the panel (usePagedIdmlPreview) holds one of these per frame.
//
// The order of work is fixed:
//   open the package (worker)      -> page boxes, so the scroll bar is right at once
//   load the faces it names (page) -> the organization's fonts, or fallbacks
//   write the cells' text in       -> set every page once
//   then, per edit                 -> patch the changed paragraphs, redraw 1-3 pages

import type { CellData } from "@/hooks/useCells"
import type { IdmlTargetHtmlNormalizer } from "@/lib/export/exporters/idml-core"
import type { PagedPatch } from "./document"
import type { DisplayFormat, DisplayLine, DisplayPageBox } from "./display"
import type { MeasureFn, PagedTimings } from "./engine"
import type { PagedFace } from "./formats"
import { createFrameFonts, type FrameFontSource, type FrameFontStatus } from "./frame-fonts"
import { PagedCellPatches } from "./patches"
import { createFrameProbe } from "./probe"
import { createPagedRenderer, type PagedPageNote, type PagedView } from "./renderer"
import { createPagedPreviewClient, type PagedPreviewClient, type PagedWorkerFactory } from "./worker-client"

/** Cells change in bursts (an edit, then its server ack); wait this long for the burst to end. */
const PATCH_DELAY_MS = 120

export interface PagedPreviewStatus {
  /** `opening`: reading the package. `composing`: setting the pages for the first time. */
  readonly phase: "opening" | "composing" | "ready" | "failed"
  readonly pages: number
  /** An edit is on its way to the pages. */
  readonly updating: boolean
  /** Every face the package uses and where the frame got it. Empty until the package is open. */
  readonly fonts: readonly FrameFontStatus[]
  /** Lines shown with their sentence in the first of several style runs (idml-placement.ts). */
  readonly approximated: number
  /** Cells the export would refuse as they are; the pages show their last good text. */
  readonly behind: number
}

export interface PagedPreviewControllerOptions {
  /** The preview frame's document. */
  readonly doc: Document
  /** The original package. Transferred to the worker: the caller's buffer is detached. */
  readonly bytes: ArrayBuffer
  readonly fonts: FrameFontSource
  readonly labels: {
    readonly page: (name: string) => string
    readonly note: (note: PagedPageNote) => string
  }
  readonly normalizeTargetHtml?: IdmlTargetHtmlNormalizer
  readonly onStatus: (status: PagedPreviewStatus) => void
  /** A line of this cell was clicked on a page. */
  readonly onPickCell?: (cellId: string) => void
  /** The faces the package names, once it is open. */
  readonly onFaces?: (faces: readonly PagedFace[]) => void
  /** Where the time went, per piece of work. For the performance log. */
  readonly onTimings?: (step: "open" | "compose" | "patch", timings: PagedTimings) => void
  /** Injection seams for tests: the worker, and what measures words (the frame itself, in a browser). */
  readonly createWorker?: PagedWorkerFactory
  readonly measure?: MeasureFn
  readonly schedule?: (run: () => void) => void
}

export interface PagedPreviewController {
  /** The file's cells as they are now. Call whenever they change; unchanged cells cost nothing. */
  setCells(cells: readonly CellData[]): void
  setView(view: PagedView): void
  /** Highlight a cell's lines; with `follow`, bring its page into view. */
  setActiveCell(cellId: string | null, follow: boolean): void
  /** Every page's label and its lines of cell text, in the order they are set. For the fidelity check (fidelity.ts). */
  pageTexts(): Promise<PagedPageText[]>
  destroy(): void
}

export interface PagedPageText {
  readonly name: string
  readonly lines: readonly { readonly story: string; readonly text: string }[]
}

export function createPagedPreviewController(options: PagedPreviewControllerOptions): PagedPreviewController {
  const { doc } = options
  const fonts = createFrameFonts(doc, options.fonts)
  const cells = new PagedCellPatches(options.normalizeTargetHtml)
  const client: PagedPreviewClient = createPagedPreviewClient({
    measure: options.measure ?? createFrameProbe(doc).measure,
    ...(options.createWorker ? { createWorker: options.createWorker } : {}),
  })
  const missing = new Set<string>()
  // The worker sends a format once. One that arrived with pages the renderer did not ask for is kept for it.
  let stash: DisplayFormat[] = []
  let composed = false
  const renderer = createPagedRenderer({
    doc,
    requestPages: async (indexes) => {
      // Drawing a page measures its words. Before the first pass the frame may not
      // have its fonts yet, and a width taken in a fallback would be kept for good.
      // The boxes stay blank; the first pass ends by asking for every page again.
      if (!composed) return { formats: [], pages: [], timings: {} }
      const result = await client.pages(indexes)
      if (stash.length === 0) return result
      const formats = [...stash, ...result.formats]
      stash = []
      return { ...result, formats }
    },
    labels: options.labels,
    isMissing: (family, style) => missing.has(`${family}\n${style}`),
    onPick: (key, slot) => {
      const cell = cells.cellAt(key, slot)
      if (cell) options.onPickCell?.(cell)
    },
    ...(options.schedule ? { schedule: options.schedule } : {}),
  })

  let status: PagedPreviewStatus = { phase: "opening", pages: 0, updating: false, fonts: [], approximated: 0, behind: 0 }
  let destroyed = false
  /** The package is open and its fonts are in the frame: text can be set. */
  let opened = false
  let latest: readonly CellData[] | null = null
  /** Patches waiting to go, by paragraph: a newer one for the same paragraph replaces the older. */
  const outbox = new Map<string, PagedPatch>()
  let sending = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let active: string | null = null
  let boxes: readonly DisplayPageBox[] = []
  const layout = (next: readonly DisplayPageBox[]): void => {
    boxes = next
    renderer.setLayout(next)
  }

  const report = (change: Partial<PagedPreviewStatus>): void => {
    if (destroyed) return
    const next = { ...status, ...change }
    const same = (Object.keys(next) as (keyof PagedPreviewStatus)[]).every((key) => next[key] === status[key])
    if (same) return
    status = next
    options.onStatus(status)
  }
  const fail = (): void => report({ phase: "failed", updating: false })

  const highlight = (follow: boolean): void => {
    const place = active ? cells.place(active) : undefined
    renderer.setActive(place ?? null)
    if (!place || !follow || !composed) return
    client.locate(place.key).then(
      (page) => {
        if (!destroyed && page >= 0) renderer.showPage(page)
      },
      () => undefined,
    )
  }

  /** Send what is waiting, one call at a time; what arrives meanwhile goes in the next. */
  const flush = async (): Promise<void> => {
    if (sending || destroyed || !opened) return
    // The first pass sets every page, even when no cell holds a translation yet.
    if (composed && outbox.size === 0) return
    sending = true
    const patches = [...outbox.values()]
    outbox.clear()
    try {
      if (!composed) {
        const composedLayout = await client.compose(patches)
        if (destroyed) return
        composed = true
        options.onTimings?.("compose", composedLayout.timings)
        layout(composedLayout.boxes)
        renderer.invalidate([], true)
        report({ phase: "ready", pages: composedLayout.boxes.length, updating: outbox.size > 0 })
        highlight(true)
      } else {
        const change = await client.patch(patches)
        if (destroyed) return
        options.onTimings?.("patch", change.timings)
        if (change.boxes) layout(change.boxes)
        renderer.invalidate(change.pages, change.all)
        report({ updating: outbox.size > 0, ...(change.boxes ? { pages: change.boxes.length } : {}) })
      }
    } catch {
      if (!destroyed) fail()
      return
    } finally {
      sending = false
    }
    if (outbox.size > 0) void flush()
  }

  /** Diff the newest cells into the outbox and send it. */
  const take = (): void => {
    if (!latest || !opened || destroyed) return
    const update = cells.update(latest)
    latest = null
    for (const patch of update.patches) outbox.set(patch.key, patch)
    report({
      approximated: update.approximated,
      behind: update.behind,
      ...(composed ? { updating: outbox.size > 0 } : { phase: "composing" }),
    })
    void flush()
  }

  void (async () => {
    try {
      const result = await client.open(options.bytes)
      if (destroyed) return
      options.onTimings?.("open", result.timings)
      layout(result.boxes)
      report({ pages: result.boxes.length })
      options.onFaces?.(result.faces)
      await fonts.load(result.faces)
      if (destroyed) return
      const statuses = fonts.status()
      for (const entry of statuses) {
        if (entry.source === "missing") missing.add(`${entry.face.family}\n${entry.face.style}`)
      }
      opened = true
      report({ fonts: statuses })
      take()
    } catch {
      if (!destroyed) fail()
    }
  })()

  return {
    setCells(next) {
      latest = next
      if (!opened || destroyed) return
      if (!composed) {
        take()
        return
      }
      clearTimeout(timer)
      timer = setTimeout(take, PATCH_DELAY_MS)
    },
    setView(view) {
      if (!destroyed) renderer.setView(view)
    },
    setActiveCell(cellId, follow) {
      if (destroyed || cellId === active) return
      active = cellId
      highlight(follow)
    },
    async pageTexts() {
      if (!composed) return []
      const drawn = await client.pages(Array.from({ length: status.pages }, (_, index) => index))
      stash = [...stash, ...drawn.formats]
      return drawn.pages.map((page) => ({
        name: boxes[page.index]?.name ?? "",
        lines: page.ops
          .filter((op): op is DisplayLine => op.op === "line" && op.key !== undefined)
          .map((line) => ({ story: line.key!.slice(0, line.key!.indexOf("#")), text: line.runs.map((run) => run.text).join("") })),
      }))
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      clearTimeout(timer)
      renderer.destroy()
      fonts.destroy()
      client.dispose()
    },
  }
}
