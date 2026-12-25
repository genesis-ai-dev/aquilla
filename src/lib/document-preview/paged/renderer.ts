// Draws the paged preview into the preview frame's document.
//
// Every page has its box from the start (the package says how big its pages
// are), so the scroll bar is right before a single line is set. Only the
// pages in or near the window have elements; the rest are asked for as they
// scroll in and dropped as they scroll away, so a 1 000-page book holds the
// markup of about five pages.

import type { DisplayFormat, DisplayNote, DisplayPage, DisplayPageBox } from "./display"
import type { PagedPages } from "./engine"
import { formatRule, pageFormats, pageMarkup } from "./markup"
import { TEXT_RENDERING, TEXT_SPACING } from "./probe"

const SVG = "http://www.w3.org/2000/svg"
/** Space around the pages and between them, in CSS pixels. The gap above a page is where its flag goes. */
const GUTTER = 12
const GAP = 24
/** CSS pixels to a point at 100%. */
const PIXELS_PER_POINT = 96 / 72
/** Pages asked for in one call: the ones in view come back without waiting for their neighbours. */
const BATCH = 6

const CHROME = `
.pp{position:relative;margin:0 auto}
.pp-page{position:absolute;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.3)}
.pp-page svg{display:block;width:100%;height:100%;overflow:hidden;${TEXT_RENDERING}}
.pp-page svg text{user-select:text;${TEXT_SPACING}}
.pp-flag{position:absolute;bottom:100%;right:0;margin-bottom:2px;max-width:100%;box-sizing:border-box;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font:11px/1.3 system-ui,sans-serif;background:#fef3c7;color:#78350f;border:1px solid #f59e0b;border-radius:4px;padding:0 6px}
.ln{cursor:pointer}
.hl{fill:transparent}
.act .hl{fill:rgba(59,130,246,.18)}
.ph rect{fill:#e5e7eb;stroke:#9ca3af;stroke-width:.5}
.ph path{fill:none;stroke:#9ca3af;stroke-width:.5}
.ph text{font:6px system-ui,sans-serif;fill:#4b5563}
`

/** Why a page carries a flag: what the composer reported, or a face the frame has no font for. */
export type PagedPageNote = DisplayNote | "missing-font"

export interface PagedView {
  /** Facing pages side by side, as InDesign shows them. */
  readonly spreads: boolean
  /** "fit" fills the panel's width; a number is a zoom factor (1 is actual size). */
  readonly zoom: "fit" | number
}

/** What to highlight: a paragraph range, and the slots of it one cell holds (none given: every line of it). */
export interface PagedActive {
  readonly key: string
  readonly slots: readonly number[]
}

export interface PagedRendererOptions {
  readonly doc: Document
  readonly requestPages: (indexes: readonly number[]) => Promise<PagedPages>
  readonly labels: {
    readonly page: (name: string) => string
    readonly note: (note: PagedPageNote) => string
  }
  /** A line of a paragraph was clicked. */
  readonly onPick?: (key: string, slot: number) => void
  /** True when the frame has no font for this face and draws its text in a fallback. */
  readonly isMissing?: (family: string, style: string) => boolean
  readonly onError?: (error: unknown) => void
  /** Runs a pass after a scroll or resize. Tests pass a synchronous one. */
  readonly schedule?: (run: () => void) => void
}

export interface PagedRenderer {
  /** The page boxes, from the worker. Call again when the number of pages changes. */
  setLayout(boxes: readonly DisplayPageBox[]): void
  /** These pages changed: draw them again when they are on screen. */
  invalidate(pages: readonly number[], all: boolean): void
  setView(view: PagedView): void
  /** Highlight the lines of one paragraph range; null clears it. */
  setActive(target: PagedActive | null): void
  /** Scroll a page into view unless it already is. */
  showPage(index: number): void
  destroy(): void
}

interface Placement {
  left: number
  top: number
  width: number
  height: number
}

interface Mounted {
  readonly element: HTMLDivElement
  readonly svg: SVGSVGElement
  flag: HTMLDivElement | null
  /** The version of the page that is drawn; -1 for a page still blank. */
  drawn: number
  /** The version that has been asked for. */
  asked: number
}

export function createPagedRenderer(options: PagedRendererOptions): PagedRenderer {
  const { doc, labels } = options
  const view = doc.defaultView
  const schedule = options.schedule ?? ((run: () => void) => { requestAnimationFrame(run) })
  const scroller = doc.scrollingElement ?? doc.documentElement

  const chrome = doc.createElement("style")
  chrome.textContent = CHROME
  const formatStyle = doc.createElement("style")
  doc.head.append(chrome, formatStyle)
  const root = doc.createElement("div")
  root.className = "pp"
  doc.body.appendChild(root)

  const formats = new Map<number, DisplayFormat>()
  const mounted = new Map<number, Mounted>()
  const stamps = new Map<number, number>()
  let boxes: readonly DisplayPageBox[] = []
  let placements: Placement[] = []
  let currentView: PagedView = { spreads: false, zoom: "fit" }
  let allStamp = 0
  let stamp = 0
  let active: PagedActive | null = null
  let inFlight = false
  let queued = false
  let destroyed = false

  const version = (index: number): number => Math.max(allStamp, stamps.get(index) ?? 0)
  const viewportWidth = (): number => doc.documentElement.clientWidth || view?.innerWidth || 0
  const viewportHeight = (): number => doc.documentElement.clientHeight || view?.innerHeight || 0

  /** Rows of page indexes: one page to a row, or the pages of a spread together. */
  const rows = (): number[][] => {
    const list: number[][] = []
    boxes.forEach((box, index) => {
      const last = list[list.length - 1]
      const previous = last ? boxes[last[0]!]! : undefined
      if (currentView.spreads && last && previous && box.spread >= 0 && previous.spread === box.spread) last.push(index)
      else list.push([index])
    })
    return list
  }

  const place = (element: HTMLElement, at: Placement): void => {
    element.style.left = `${at.left}px`
    element.style.top = `${at.top}px`
    element.style.width = `${at.width}px`
    element.style.height = `${at.height}px`
  }

  const layout = (): void => {
    // Keep the reader on the page they are on: remember it and how far down it they are.
    const top = scroller.scrollTop
    const anchor = placements.findIndex((at) => at.top + at.height > top)
    const fraction = anchor >= 0 ? (top - placements[anchor]!.top) / placements[anchor]!.height : 0

    const grouped = rows()
    const widest = grouped.reduce((most, row) => Math.max(most, row.reduce((sum, index) => sum + boxes[index]!.width, 0)), 0)
    const available = Math.max(0, viewportWidth() - GUTTER * 2)
    const scale = currentView.zoom === "fit"
      ? (widest > 0 && available > 0 ? available / widest : PIXELS_PER_POINT)
      : currentView.zoom * PIXELS_PER_POINT
    const width = Math.max(available, widest * scale) + GUTTER * 2
    placements = []
    // The first page's flag needs its room too.
    let y = GAP
    for (const row of grouped) {
      const rowWidth = row.reduce((sum, index) => sum + boxes[index]!.width, 0) * scale
      let x = (width - rowWidth) / 2
      let height = 0
      for (const index of row) {
        const box = boxes[index]!
        placements[index] = { left: x, top: y, width: box.width * scale, height: box.height * scale }
        x += box.width * scale
        height = Math.max(height, box.height * scale)
      }
      y += height + GAP
    }
    root.style.width = `${width}px`
    root.style.height = `${Math.max(0, y - GAP + GUTTER)}px`
    for (const [index, page] of mounted) {
      const at = placements[index]
      if (at) place(page.element, at)
      else unmount(index)
    }
    const anchored = placements[anchor]
    if (anchored) scroller.scrollTop = anchored.top + fraction * anchored.height
  }

  const mount = (index: number): Mounted => {
    const box = boxes[index]!
    const element = doc.createElement("div")
    element.className = "pp-page"
    element.setAttribute("role", "img")
    element.setAttribute("aria-label", labels.page(box.name || String(index + 1)))
    element.dataset.page = String(index)
    const svg = doc.createElementNS(SVG, "svg")
    svg.setAttribute("viewBox", `0 0 ${box.width} ${box.height}`)
    element.appendChild(svg)
    place(element, placements[index]!)
    root.appendChild(element)
    const page: Mounted = { element, svg, flag: null, drawn: -1, asked: -1 }
    mounted.set(index, page)
    return page
  }

  const unmount = (index: number): void => {
    mounted.get(index)?.element.remove()
    mounted.delete(index)
  }

  const highlight = (page: Mounted): void => {
    for (const line of page.svg.querySelectorAll<SVGGElement>(".ln")) {
      let on = active !== null && line.dataset.k === active.key
      if (on && active!.slots.length > 0) {
        // A line holds the slots from its first to its last; a cell's lines are the ones that hold one of its slots.
        const first = Number(line.dataset.s ?? -1)
        const last = Number(line.dataset.e ?? first)
        on = active!.slots.some((slot) => slot >= first && slot <= last)
      }
      line.classList.toggle("act", on)
    }
  }

  const draw = (page: Mounted, display: DisplayPage, drawnVersion: number): void => {
    page.svg.innerHTML = pageMarkup(display, formats)
    page.drawn = drawnVersion
    const notes: PagedPageNote[] = [...display.notes]
    if (options.isMissing) {
      for (const id of pageFormats(display)) {
        const format = formats.get(id)
        if (format && options.isMissing(format.family, format.style)) {
          notes.push("missing-font")
          break
        }
      }
    }
    page.flag?.remove()
    page.flag = null
    if (notes.length > 0) {
      const flag = doc.createElement("div")
      flag.className = "pp-flag"
      flag.textContent = notes.map(labels.note).join(" · ")
      if (display.unsupported.length > 0) flag.title = display.unsupported.join(", ")
      page.element.appendChild(flag)
      page.flag = flag
    }
    highlight(page)
  }

  const request = (): void => {
    if (inFlight || destroyed) return
    const middle = scroller.scrollTop + viewportHeight() / 2
    const wanted = [...mounted]
      .filter(([index, page]) => page.asked !== version(index))
      .map(([index]) => index)
      .sort((left, right) => (
        Math.abs(placements[left]!.top + placements[left]!.height / 2 - middle)
        - Math.abs(placements[right]!.top + placements[right]!.height / 2 - middle)
      ))
      .slice(0, BATCH)
    if (wanted.length === 0) return
    const asked = new Map(wanted.map((index) => [index, version(index)]))
    for (const [index, at] of asked) mounted.get(index)!.asked = at
    inFlight = true
    options.requestPages(wanted).then(
      (result) => {
        if (destroyed) return
        let rules = ""
        for (const format of result.formats) {
          formats.set(format.id, format)
          rules += formatRule(format)
        }
        if (rules) formatStyle.appendChild(doc.createTextNode(rules))
        for (const display of result.pages) {
          const page = mounted.get(display.index)
          const at = asked.get(display.index)
          // A page that changed again while this was on its way is asked for again below.
          if (page && at !== undefined && at === version(display.index)) draw(page, display, at)
        }
      },
      // The pages stay as they are (blank, or showing what they showed); asking again would only fail again.
      (error: unknown) => options.onError?.(error),
    ).finally(() => {
      inFlight = false
      if (!destroyed) request()
    })
  }

  /** Mount the pages in or near the window, drop the ones far from it, and ask for what is not drawn. */
  const update = (): void => {
    queued = false
    if (destroyed) return
    const top = scroller.scrollTop
    const height = viewportHeight()
    const near = (at: Placement, margin: number): boolean => (
      at.top + at.height >= top - margin * height && at.top <= top + (1 + margin) * height
    )
    for (const index of [...mounted.keys()]) {
      const at = placements[index]
      if (!at || !near(at, 2)) unmount(index)
    }
    // Rows are in order of `top`: find the first one that reaches the window, then walk.
    let low = 0
    let high = placements.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (placements[middle]!.top + placements[middle]!.height < top - height) low = middle + 1
      else high = middle
    }
    for (let index = low; index < placements.length && placements[index]!.top <= top + 2 * height; index += 1) {
      if (!mounted.has(index) && near(placements[index]!, 1)) mount(index)
    }
    request()
  }

  const queue = (): void => {
    if (queued || destroyed) return
    queued = true
    schedule(update)
  }
  const relayout = (): void => {
    layout()
    queue()
  }
  const pick = (event: Event): void => {
    const line = (event.target as Element | null)?.closest?.<SVGGElement>(".ln[data-k]")
    if (line?.dataset.k) options.onPick?.(line.dataset.k, Number(line.dataset.s ?? -1))
  }

  doc.addEventListener("scroll", queue, { passive: true })
  view?.addEventListener("resize", relayout)
  root.addEventListener("click", pick)

  return {
    setLayout(next) {
      boxes = next
      layout()
      queue()
    },
    invalidate(pages, all) {
      stamp += 1
      if (all) {
        allStamp = stamp
        stamps.clear()
      } else {
        for (const index of pages) stamps.set(index, stamp)
      }
      queue()
    },
    setView(next) {
      if (next.spreads === currentView.spreads && next.zoom === currentView.zoom) return
      currentView = next
      relayout()
    },
    setActive(target) {
      if (target === active) return
      active = target
      for (const page of mounted.values()) highlight(page)
    },
    showPage(index) {
      const at = placements[index]
      if (!at) return
      const top = scroller.scrollTop
      const visible = at.top + at.height > top && at.top < top + viewportHeight()
      if (!visible) scroller.scrollTop = Math.max(0, at.top - GAP)
      queue()
    },
    destroy() {
      destroyed = true
      doc.removeEventListener("scroll", queue)
      view?.removeEventListener("resize", relayout)
      root.remove()
      chrome.remove()
      formatStyle.remove()
      mounted.clear()
    },
  }
}
