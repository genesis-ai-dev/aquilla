// How close the paged IDML preview's pages are to InDesign's.
//
// Two ways to ask, both for a developer's machine (nothing here runs in CI):
//
// 1. Against a PDF InDesign exported from the same file, in a real browser with
//    the file's own fonts. Every line of every page is compared.
//
//      pnpm dev:vite            # in another terminal
//      TSX_TSCONFIG_PATH=tsconfig.app.json npx tsx scripts/perf/idml-paged-fidelity.ts \
//        --idml book.idml --fonts "Document fonts" --pdf book.pdf
//
//    `--fonts` is a folder of .otf/.ttf files (an InDesign package has one);
//    without it the text is set in whatever the machine has. The PDF's text is
//    read with `pdftotext` (poppler), which must be on PATH. `--channel msedge`
//    uses an installed browser instead of Playwright's. `--url` is the dev
//    server (default http://127.0.0.1:5173). `--shots <dir>` saves a picture of
//    every page and its SVG (`--only 3,17` of those pages, `--scale 2` at twice the size). Nothing is uploaded and nothing is written to a project.
//
// 2. Against notes a person took in InDesign (the first words of some pages):
//
//      npx tsx scripts/perf/idml-paged-fidelity.ts --texts pages.json --samples samples.json
//
//    `pages.json` is `await window.__pagedPreview.pageTexts()` from a dev build
//    with the preview open; `samples.json` is `[{ "page": "57", "text": "…" }]`.
//
// What the numbers mean, and the ones measured so far:
// docs/decisions/0024-idml-pages-are-composed-in-the-browser.md.

import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fidelityReport, lineFidelity, type FidelityPage, type FidelitySample } from "../../src/lib/document-preview/paged/fidelity"

const args = new Map<string, string>()
for (let index = 2; index < process.argv.length; index += 1) {
  const name = process.argv[index]!
  if (name.startsWith("--")) args.set(name.slice(2), process.argv[index + 1]?.startsWith("--") ? "" : process.argv[++index] ?? "")
}
const arg = (name: string): string | undefined => args.get(name) || undefined
const json = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T
const percent = (part: number, whole: number): string => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "n/a")

/** The text lines of each page of a PDF. */
function pdfPages(file: string): string[][] {
  const text = execFileSync("pdftotext", ["-enc", "UTF-8", file, "-"], { encoding: "utf8", maxBuffer: 1 << 28 })
  // pdftotext ends every page with a form feed.
  const pages = text.split("\f").map((page) => page.split(/\r?\n/).filter((line) => line.trim()))
  if (pages[pages.length - 1]?.length === 0) pages.pop()
  return pages
}

interface BrowserRun {
  texts: FidelityPage[]
  fonts: { family: string; style: string; source: string }[]
  timings: [string, Record<string, number>][]
  pages: number
}

// `tsconfig.node.json` compiles `scripts/` without the DOM lib; these narrow
// interfaces type the browser-side `document` accesses inside Playwright
// `evaluate` callbacks without widening the Node project's lib.
interface BrowserFrame {
  id: string
  srcdoc: string
  contentDocument: unknown
  setAttribute(name: string, value: string): void
  addEventListener(type: string, listener: () => void, options?: { once?: boolean }): void
}

interface BrowserDocument {
  createElement(tag: "iframe"): BrowserFrame
  body: { appendChild(child: BrowserFrame): void }
}

interface BrowserElement {
  offsetHeight: number
  style: { top: string }
  querySelector(selector: string): unknown
}

interface InnerDocument {
  scrollingElement: { scrollTop: number } | null
  querySelector(selector: string): BrowserElement | null
}

/** Set the package in a browser page of the dev server, the way the preview panel does, with no project behind it. */
async function setInBrowser(idml: string, fontsDir: string | undefined, shots: string | undefined): Promise<BrowserRun> {
  const { chromium } = await import("@playwright/test")
  const url = arg("url") ?? "http://127.0.0.1:5173"
  const fontFiles = fontsDir
    ? readdirSync(fontsDir).filter((name) => /\.(?:otf|ttf)$/i.test(name))
    : []
  const browser = await chromium.launch(arg("channel") ? { channel: arg("channel")! } : {})
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 1300 }, deviceScaleFactor: Number(arg("scale") ?? 1) })
    await page.route("**/__fidelity/**", (route) => {
      const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/__fidelity/")[1] ?? "")
      const file = name === "package" ? idml : path.join(fontsDir ?? "", path.basename(name))
      return route.fulfill({ body: readFileSync(file), contentType: "application/octet-stream" })
    })
    page.on("pageerror", (error) => console.error("page error:", error.message))
    // tsx compiles the functions handed to the page with a call to its `__name` helper, which the page does not have.
    await page.addInitScript("globalThis.__name = (value) => value")
    await page.goto(url)
    const run = await page.evaluate(async (names: string[]): Promise<BrowserRun> => {
      const load = (file: string): Promise<ArrayBuffer> => fetch(`/__fidelity/${encodeURIComponent(file)}`).then((response) => response.arrayBuffer())
      // Vite serves the app's own modules: this is the code the panel runs.
      const specifier = (file: string): string => file
      const { createPagedPreviewController } = await import(/* @vite-ignore */ specifier("/src/lib/document-preview/paged/controller.ts"))
      const { readFontNames } = await import(/* @vite-ignore */ specifier("/shared/org-fonts.ts"))
      const library: { dto: Record<string, unknown>; bytes: ArrayBuffer }[] = []
      for (const name of names) {
        const bytes = await load(name)
        const read = readFontNames(new Uint8Array(bytes))
        if (read.ok) library.push({ dto: { id: name, ...read.names, byteSize: bytes.byteLength, sha256: "", uploadedAt: "" }, bytes })
      }
      const doc = (globalThis as unknown as { document: BrowserDocument }).document
      const frame = doc.createElement("iframe")
      frame.id = "fidelity-frame"
      frame.setAttribute("style", "position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647;border:0;background:#e5e7eb")
      frame.srcdoc = "<!doctype html><html><head></head><body style=\"margin:0\"></body></html>"
      doc.body.appendChild(frame)
      await new Promise<void>((resolve) => frame.addEventListener("load", () => resolve(), { once: true }))
      const timings: [string, Record<string, number>][] = []
      let status: { phase: string; pages: number; fonts: { face: { family: string; style: string }; source: string }[] } | undefined
      const controller = createPagedPreviewController({
        doc: frame.contentDocument,
        bytes: await load("package"),
        fonts: {
          list: async () => library.map((entry) => entry.dto),
          bytes: async (dto: { id: string }) => library.find((entry) => entry.dto.id === dto.id)!.bytes.slice(0),
        },
        labels: { page: (name: string) => name, note: (note: string) => note },
        onStatus: (next: typeof status) => { status = next },
        onTimings: (step: string, value: Record<string, number>) => timings.push([step, value]),
      })
      controller.setCells([])
      await new Promise<void>((resolve, reject) => {
        const check = (): void => {
          if (status?.phase === "ready") resolve()
          else if (status?.phase === "failed") reject(new Error("the preview could not set this package"))
          else setTimeout(check, 50)
        }
        check()
      })
      const texts = await controller.pageTexts()
      return {
        texts,
        fonts: status!.fonts.map((font) => ({ family: font.face.family, style: font.face.style, source: font.source })),
        timings,
        pages: status!.pages,
      }
    }, fontFiles)
    if (shots) {
      mkdirSync(shots, { recursive: true })
      const frame = page.frameLocator("#fidelity-frame")
      const inner = page.frames().find((each) => each.parentFrame() === page.mainFrame())!
      const only = arg("only")?.split(/[\s,]+/).map((each) => Number(each) - 1)
      for (let index = 0; index < run.pages; index += 1) {
        if (only && !only.includes(index)) continue
        // Only the pages near the window have elements: go near the page, then to it, and wait for its drawing.
        await inner.evaluate(async ([at, count]) => {
          const doc = (globalThis as unknown as { document: InnerDocument }).document
          const scroller = doc.scrollingElement!
          scroller.scrollTop = (doc.querySelector(".pp")!.offsetHeight / count!) * at!
          for (let tries = 0; tries < 400; tries += 1) {
            const element = doc.querySelector(`.pp-page[data-page="${at}"]`)
            if (element) {
              scroller.scrollTop = Number.parseFloat(element.style.top) - 24
              if (element.querySelector("svg > *")) return
            }
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
        }, [index, run.pages])
        const target = frame.locator(`.pp-page[data-page="${index}"]`)
        const file = path.join(shots, `page-${String(index + 1).padStart(4, "0")}`)
        await target.screenshot({ path: `${file}.png` })
        // The drawing itself: where every run starts and how its spaces were opened.
        writeFileSync(`${file}.svg`, await target.locator("svg").evaluate((svg) => (svg as unknown as { outerHTML: string }).outerHTML))
      }
    }
    return run
  } finally {
    await browser.close().catch(() => undefined)
  }
}

const idml = arg("idml")
if (idml) {
  const run = await setInBrowser(idml, arg("fonts"), arg("shots"))
  if (arg("save")) writeFileSync(arg("save")!, JSON.stringify(run.texts))
  console.log(`pages set: ${run.pages}`)
  for (const [step, timing] of run.timings) {
    console.log(`${step}: ${Object.entries(timing).map(([name, value]) => `${name} ${Math.round(value * 10) / 10}`).join(", ")}`)
  }
  const bySource = new Map<string, string[]>()
  for (const font of run.fonts) bySource.set(font.source, [...(bySource.get(font.source) ?? []), `${font.family} ${font.style}`])
  for (const [source, faces] of bySource) console.log(`fonts (${source}): ${faces.join(", ")}`)
  const pdf = arg("pdf")
  if (pdf) {
    const reference = pdfPages(pdf)
    const result = lineFidelity(run.texts.slice(0, reference.length), reference)
    console.log(`reference pages: ${reference.length}`)
    console.log(`lines compared: ${result.lines}`)
    console.log(`  same page, same line ends:  ${result.same} (${percent(result.same, result.lines)})`)
    console.log(`  same page, other line ends: ${result.samePage} (${percent(result.samePage, result.lines)})`)
    console.log(`  on another page:            ${result.moved} (${percent(result.moved, result.lines)})`)
    console.log(`  not in the PDF's text:      ${result.unknown} (${percent(result.unknown, result.lines)})`)
    console.log(`pages holding the same text: ${result.pagesSame} of ${result.pages} (${percent(result.pagesSame, result.pages)})`)
    if (result.pagesOff.length > 0) console.log(`  pages that do not: ${result.pagesOff.join(", ")}`)
  }
} else if (arg("texts") && arg("samples")) {
  const report = fidelityReport(json<FidelityPage[]>(arg("texts")!), json<FidelitySample[]>(arg("samples")!))
  for (const result of report.results) {
    const detail = result.outcome === "near" ? ` (${result.lines} lines down)` : result.outcome === "moved" ? ` (${result.pages! > 0 ? "+" : ""}${result.pages} pages)` : ""
    console.log(`page ${result.page.padStart(5)}  ${result.outcome}${detail}`)
  }
  console.log(`pages that start where InDesign's do: ${report.matched} of ${report.sampled} (${percent(report.matched, report.sampled)})`)
} else {
  console.error("usage: idml-paged-fidelity.ts --idml <file.idml> [--fonts <dir>] [--pdf <file.pdf>] [--shots <dir>] [--save <pages.json>] [--channel msedge] [--url <dev server>]")
  console.error("   or: idml-paged-fidelity.ts --texts <pages.json> --samples <samples.json>")
  process.exit(2)
}
