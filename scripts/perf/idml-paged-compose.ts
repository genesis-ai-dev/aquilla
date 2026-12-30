// Times the paged IDML preview's composer on a real package, outside a browser.
//
//   TSX_TSCONFIG_PATH=tsconfig.app.json npx tsx scripts/perf/idml-paged-compose.ts <file.idml>
//
// Node has no fonts, so every character is given the same width (`--em`, a
// fraction of the point size; 0.42 is close to a book serif set at 92%).
// Page breaks therefore do not match InDesign's here: this measures how long
// the work takes and how much it holds, not how faithful the pages are. The
// in-browser fidelity check is `window.__pagedPreview.fidelity()` in a dev build
// (docs/decisions/0024-idml-pages-are-composed-in-the-browser.md).

import { readFileSync } from "node:fs"
import { buildIdmlLayoutModel } from "@aquilla/idml-roundtrip"
import { PagedDocument } from "../../src/lib/document-preview/paged/document"
import { DEFAULT_FACE_METRICS, type TextMeasurer } from "../../src/lib/document-preview/paged/measure"

const args = process.argv.slice(2)
const file = args.find((arg) => !arg.startsWith("--"))
if (!file) {
  console.error("usage: idml-paged-compose.ts <file.idml> [--em=0.42]")
  process.exit(2)
}
const em = Number(args.find((arg) => arg.startsWith("--em="))?.slice(5) ?? 0.42)

const heap = (): number => {
  globalThis.gc?.()
  return Math.round(process.memoryUsage().heapUsed / 1024 / 1024)
}
const timed = <T>(label: string, run: () => T): T => {
  const start = performance.now()
  const result = run()
  console.log(`${label.padEnd(34)} ${(performance.now() - start).toFixed(1).padStart(8)} ms`)
  return result
}

const measurer: TextMeasurer = {
  width: (_face, text) => text.length * em,
  metrics: () => DEFAULT_FACE_METRICS,
}

const bytes = readFileSync(file)
const base = heap()
const started = performance.now()
const model = await buildIdmlLayoutModel(bytes)
console.log(`${"read package into layout model".padEnd(34)} ${(performance.now() - started).toFixed(1).padStart(8)} ms`)

const document = timed("build flows", () => new PagedDocument(model, measurer))
timed("itemize every paragraph (warm)", () => document.warm())
timed("paginate every story", () => document.paginate())

const pages = document.pageCount
timed(`draw all ${pages} pages`, () => {
  for (let index = 0; index < pages; index += 1) document.page(index)
})
const middle = Math.floor(model.pages.length / 2)
timed("draw one page", () => document.page(middle))

// An edit in the middle of the longest story: change one word, set it again.
const flow = [...document.flows].sort((left, right) => right.paragraphs.length - left.paragraphs.length)[0]
if (flow) {
  const target = flow.paragraphs[Math.floor(flow.paragraphs.length / 2)]!
  const item = target.range.items.find((each) => each.kind === "text" && each.editable && each.text.length > 8)
  if (item?.kind === "text") {
    const key = `${flow.story.memberPath}#${target.range.elementPath}`
    const change = timed("edit one paragraph and repaginate", () => (
      document.repaginate(document.apply([{ key, slots: [[item.slot, `${item.text} and a few more words than before`]] }]))
    ))
    console.log(`  pages to redraw: ${change.all ? "all" : change.pages.join(", ") || "none"}`)
  }
}

const notes = new Map<string, number>()
for (let index = 0; index < pages; index += 1) {
  const page = document.page(index)
  for (const name of [...page.notes, ...page.unsupported.map((each) => `  ${each}`)]) {
    notes.set(name, (notes.get(name) ?? 0) + 1)
  }
}
console.log(`pages: ${model.pages.length} in the document, ${pages - model.pages.length} added for overset text`)
console.log(`stories set: ${document.flows.length}; formats: ${document.formats.formats.length}; faces: ${document.formats.faces.length}`)
console.log(`heap held: ${heap() - base} MB${globalThis.gc ? "" : " (run node with --expose-gc for a settled number)"}`)
for (const [name, count] of notes) console.log(`pages flagged ${name.trim()}: ${count}`)
