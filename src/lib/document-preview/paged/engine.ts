import { buildIdmlLayoutModel } from "@aquilla/idml-roundtrip"
import type { DisplayFormat, DisplayPage, DisplayPageBox } from "./display"
import { PagedDocument, type PagedPatch } from "./document"
import type { PagedFace } from "./formats"
import { WidthCache, type FaceMetrics, type MeasureRequest } from "./measure"

/** What the composer needs the browser to tell it about type. */
export interface MeasureAsk {
  /** Faces the page has not heard of yet. */
  readonly faces: readonly PagedFace[]
  readonly requests: readonly MeasureRequest[]
  /** Face ids whose vertical metrics are wanted. */
  readonly metrics: readonly number[]
}

export interface MeasureAnswer {
  /** One array per request, one advance per text, at a size of 1. */
  readonly widths: readonly ArrayLike<number>[]
  /** One per id in `metrics`. */
  readonly metrics: readonly FaceMetrics[]
}

export type MeasureFn = (ask: MeasureAsk) => Promise<MeasureAnswer>

/** Milliseconds spent in each step of the last piece of work. */
export interface PagedTimings {
  readonly model?: number
  readonly itemize?: number
  /** Waiting for the page to measure text. */
  readonly measure?: number
  readonly paginate?: number
  readonly draw?: number
  /** Tokens sent to be measured. */
  readonly measured?: number
}

export interface PagedOpened {
  /** Every face the package's text is set in. */
  readonly faces: readonly PagedFace[]
  readonly boxes: readonly DisplayPageBox[]
  readonly timings: PagedTimings
}

export interface PagedLayout {
  readonly boxes: readonly DisplayPageBox[]
  readonly timings: PagedTimings
}

export interface PagedChanged {
  /** Pages to draw again. */
  readonly pages: readonly number[]
  /** Every page may have changed. */
  readonly all: boolean
  /** Present when the number of pages changed. */
  readonly boxes?: readonly DisplayPageBox[]
  readonly timings: PagedTimings
}

export interface PagedPages {
  /** Formats the page has not been sent yet. */
  readonly formats: readonly DisplayFormat[]
  readonly pages: readonly DisplayPage[]
  readonly timings: PagedTimings
}

const now = (): number => performance.now()

/**
 * The preview's state and the work done on it, with no worker plumbing: the
 * worker entry wraps one of these, tests drive one directly.
 *
 * Calls run one at a time in the order they were made, because measuring is a
 * round trip to the page and two interleaved edits would paginate over each
 * other.
 */
export class PagedPreviewEngine {
  private readonly cache = new WidthCache()
  private readonly measure: MeasureFn
  private document: PagedDocument | undefined
  private queue: Promise<unknown> = Promise.resolve()
  private knownFaces = 0
  private sentFormats = 0
  private measureTime = 0
  private measuredTokens = 0

  constructor(measure: MeasureFn) {
    this.measure = measure
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task)
    this.queue = result.catch(() => undefined)
    return result
  }

  private opened(): PagedDocument {
    if (!this.document) throw new Error("No IDML package is open in the paged preview")
    return this.document
  }

  /** Ask the page for whatever the last pass guessed at. False when there was nothing to ask. */
  private async askPage(document: PagedDocument): Promise<boolean> {
    const { faces } = document.formats
    const fresh = faces.slice(this.knownFaces)
    const requests = this.cache.takeMisses()
    if (fresh.length === 0 && requests.length === 0) return false
    this.knownFaces = faces.length
    const metrics = fresh.map((face) => face.id)
    const start = now()
    const answer = await this.measure({ faces: fresh, requests, metrics })
    this.measureTime += now() - start
    requests.forEach((request, index) => {
      this.measuredTokens += request.texts.length
      this.cache.store(request.face, request.texts, answer.widths[index] ?? [])
    })
    metrics.forEach((face, index) => {
      const value = answer.metrics[index]
      if (value) this.cache.setMetrics(face, value)
    })
    return true
  }

  private takeMeasure(): { measure: number; measured: number } {
    const taken = { measure: this.measureTime, measured: this.measuredTokens }
    this.measureTime = 0
    this.measuredTokens = 0
    return taken
  }

  /** Read a package. The text is itemized so its faces are known; nothing is measured or set yet. */
  open(bytes: ArrayBuffer | Uint8Array): Promise<PagedOpened> {
    return this.run(async () => {
      const start = now()
      const model = await buildIdmlLayoutModel(bytes)
      const built = now()
      this.cache.clear()
      this.knownFaces = 0
      this.sentFormats = 0
      const document = new PagedDocument(model, this.cache)
      this.document = document
      document.warm()
      return {
        faces: [...document.formats.faces],
        boxes: document.pageBoxes(),
        timings: { model: built - start, itemize: now() - built },
      }
    })
  }

  /** Set the whole package, with `patches` written in first. Also the way to start over after the fonts change. */
  compose(patches: readonly PagedPatch[], fontsChanged = false): Promise<PagedLayout> {
    return this.run(async () => {
      const document = this.opened()
      if (fontsChanged) {
        this.cache.clear()
        this.knownFaces = 0
      }
      document.reset()
      const start = now()
      const edit = document.apply(patches)
      // Opening itemized the source text; only what the patches changed is new.
      if (fontsChanged) document.warm()
      else document.warmEdit(edit)
      const itemized = now()
      await this.askPage(document)
      const measured = now()
      document.paginate()
      // A page number or a running header can bring text no pass has seen.
      while (await this.askPage(document)) document.settle()
      return {
        boxes: document.pageBoxes(),
        timings: { itemize: itemized - start, paginate: now() - measured, ...this.takeMeasure() },
      }
    })
  }

  /** Write new text in and set again only what it moves. */
  patch(patches: readonly PagedPatch[]): Promise<PagedChanged> {
    return this.run(async () => {
      const document = this.opened()
      const count = document.pageCount
      const start = now()
      const edit = document.apply(patches)
      document.warmEdit(edit)
      await this.askPage(document)
      const measured = now()
      let change = document.repaginate(edit)
      while (await this.askPage(document)) {
        if (document.settle()) change = { pages: [], all: true }
      }
      return {
        pages: change.pages,
        all: change.all,
        ...(document.pageCount !== count ? { boxes: document.pageBoxes() } : {}),
        timings: { itemize: measured - start - this.measureTime, paginate: now() - measured, ...this.takeMeasure() },
      }
    })
  }

  /** The drawing lists of some pages. */
  pages(indexes: readonly number[]): Promise<PagedPages> {
    return this.run(async () => {
      const document = this.opened()
      const start = now()
      let pages = indexes.map((index) => document.page(index))
      // Master text (a page number, a running header) is first set here.
      while (await this.askPage(document)) pages = indexes.map((index) => document.page(index))
      const formats = document.displayFormats(this.sentFormats)
      this.sentFormats += formats.length
      const measure = this.takeMeasure()
      return { formats, pages, timings: { draw: now() - start - measure.measure, ...measure } }
    })
  }

  /** The page a paragraph range starts on, or -1: not on a page, or nothing is set yet. */
  locate(key: string): Promise<number> {
    return this.run(async () => this.opened().pageOf(key))
  }

  close(): void {
    this.document = undefined
    this.cache.clear()
  }
}
