// How close the pages the browser sets are to the pages InDesign sets.
//
// There is no InDesign here to ask, so a person does the asking once: open the
// file in InDesign, pick some pages, and write down the words each one's main
// text starts with (the first verse on the page, for a Bible). This compares
// those notes with what the preview put at the top of the same pages. A page
// that starts where InDesign's does has had every line before it in its story
// broken the same way, or near enough that the differences cancelled out.
//
// Run it in a dev build, with the preview open on the file:
//
//   await window.__pagedPreview.fidelity([{ page: "57", text: "Then he prayed, O LORD" }, ...])
//
// or save `await window.__pagedPreview.pageTexts()` to a file and give it to
// scripts/perf/idml-paged-fidelity.ts.
//
// When there is a PDF that InDesign exported from the same file, nobody has to
// take notes: `lineFidelity` compares every line of every page with the lines
// of the PDF's pages. The same script does that, in a real browser, with the
// file's fonts (`--idml`, `--fonts`, `--pdf`).

export interface FidelityPage {
  /** The page's label in InDesign. */
  readonly name: string
  readonly lines: readonly { readonly story: string; readonly text: string }[]
}

export interface FidelitySample {
  /** The page's label in InDesign. */
  readonly page: string
  /** The words the main text of that page starts with in InDesign. */
  readonly text: string
}

export interface FidelityResult {
  readonly page: string
  /** `match`: the page starts with these words. `near`: they are on the page, further down. */
  readonly outcome: "match" | "near" | "moved" | "not-found" | "no-page"
  /** Lines between the top of the main text and the words, when they are on the page. */
  readonly lines?: number
  /** Pages between where InDesign has the words and where the preview has them. */
  readonly pages?: number
}

export interface FidelityReport {
  readonly results: readonly FidelityResult[]
  readonly sampled: number
  readonly matched: number
  /** `matched / sampled`, 0 with no samples. */
  readonly rate: number
}

/** Letters and digits only: spacing, hyphens and quote marks differ between a note and a page without meaning anything. */
function plain(text: string): string {
  return text.normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase()
}

/** The story most of the document's lines belong to: its main text. */
function mainStory(pages: readonly FidelityPage[]): string | undefined {
  const counts = new Map<string, number>()
  for (const page of pages) {
    for (const line of page.lines) counts.set(line.story, (counts.get(line.story) ?? 0) + 1)
  }
  return [...counts].sort((left, right) => right[1] - left[1])[0]?.[0]
}

export function fidelityReport(pages: readonly FidelityPage[], samples: readonly FidelitySample[]): FidelityReport {
  const story = mainStory(pages)
  const body = pages.map((page) => page.lines.filter((line) => line.story === story).map((line) => plain(line.text)))
  /** How many lines down the page the words start, or -1. Words can run over a line end, so lines are joined. */
  const find = (index: number, words: string): number => {
    const lines = body[index] ?? []
    const joined = lines.join("")
    const at = joined.indexOf(words)
    if (at < 0) return -1
    let seen = 0
    for (let line = 0; line < lines.length; line += 1) {
      seen += lines[line]!.length
      if (at < seen) return line
    }
    return lines.length
  }

  const results = samples.map((sample): FidelityResult => {
    const index = pages.findIndex((page) => page.name === sample.page)
    const words = plain(sample.text)
    if (index < 0 || !words) return { page: sample.page, outcome: "no-page" }
    const line = find(index, words)
    if (line === 0) return { page: sample.page, outcome: "match", lines: 0, pages: 0 }
    if (line > 0) return { page: sample.page, outcome: "near", lines: line, pages: 0 }
    // Not on its page: look outwards for the page it went to.
    for (let distance = 1; distance < pages.length; distance += 1) {
      for (const other of [index - distance, index + distance]) {
        if (other >= 0 && other < pages.length && find(other, words) >= 0) {
          return { page: sample.page, outcome: "moved", pages: other - index }
        }
      }
    }
    return { page: sample.page, outcome: "not-found" }
  })
  const matched = results.filter((result) => result.outcome === "match").length
  return { results, sampled: samples.length, matched, rate: samples.length > 0 ? matched / samples.length : 0 }
}

export interface LineFidelity {
  readonly pages: number
  /** Lines long enough to tell apart. */
  readonly lines: number
  /** On the same page, ending at the same word. */
  readonly same: number
  /** On the same page, broken at another word. */
  readonly samePage: number
  /** On another page of the reference. */
  readonly moved: number
  /** Not in the reference at all (text the reference draws as a picture, or does not have). */
  readonly unknown: number
  /** Pages whose main text starts and ends with text the reference has on that page. */
  readonly pagesSame: number
  /** Labels of the pages that do not. */
  readonly pagesOff: readonly string[]
}

/** Letters only: a verse number is set raised and a PDF's text gives it a line of its own. */
function letters(text: string): string {
  return text.normalize("NFKD").replace(/[^\p{L}]+/gu, "").toLowerCase()
}

/** A line shorter than this (a page number, a one-word heading) matches too easily to count. */
const TELLING = 8

/**
 * Compare the lines the preview set with the lines of a reference: `reference[n]`
 * is the text lines of the nth page, in the order of `pages`.
 */
export function lineFidelity(pages: readonly FidelityPage[], reference: readonly (readonly string[])[]): LineFidelity {
  const story = mainStory(pages)
  const joined = reference.map((lines) => lines.map(letters).join(""))
  const exact = reference.map((lines) => new Set(lines.map(letters)))
  let lines = 0
  let same = 0
  let samePage = 0
  let moved = 0
  let unknown = 0
  const pagesOff: string[] = []
  pages.forEach((page, index) => {
    const onPage = (text: string): boolean => (joined[index] ?? "").includes(text)
    for (const line of page.lines) {
      const text = letters(line.text)
      if (text.length < TELLING) continue
      lines += 1
      if (exact[index]?.has(text)) same += 1
      else if (onPage(text)) samePage += 1
      else if (joined.some((other) => other.includes(text))) moved += 1
      else unknown += 1
    }
    const body = page.lines.filter((line) => line.story === story).map((line) => letters(line.text)).filter((text) => text.length >= TELLING)
    const first = body[0]
    const last = body[body.length - 1]
    if (first !== undefined && last !== undefined && !(onPage(first) && onPage(last))) pagesOff.push(page.name)
  })
  return { pages: pages.length, lines, same, samePage, moved, unknown, pagesSame: pages.length - pagesOff.length, pagesOff }
}
