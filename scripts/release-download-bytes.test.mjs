/**
 * AQU-2994: the download-bytes measurement has to be right about the cases a
 * real release produces, not only the happy one — identical, renamed, removed,
 * corrupted and new files, and a baseline that is missing or half there.
 *
 * Runs in the "scripts-node" Vitest project (plain node, real built-ins), the
 * runtime `node scripts/release-download-bytes.mjs` actually gets.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import {
  assertBaselineOutsideInputTree,
  compareTrees,
  entrySummary,
  formatReportMarkdown,
  isExecutableAsset,
  measureDownload,
  metadataOnlyViolations,
  normalizeHashedReferences,
  readTree,
  runCli,
} from "./release-download-bytes.mjs"

const made = []
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

/**
 * A build tree in a temp dir — outside the repo, as the gate requires. An
 * `undefined` body means "this release does not have that file", so a case can
 * be written as a spread of the baseline with one entry knocked out.
 */
function tree(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "aqu-2994-"))
  made.push(dir)
  for (const [relative, body] of Object.entries(files)) {
    if (body === undefined) continue
    const target = path.join(dir, relative)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, body)
  }
  return dir
}

const silent = { log: () => {} }

/** Enough bytes that gzip sizes differ measurably between variants. */
const chunk = (seed) => `export const x=${JSON.stringify(seed.repeat(200))}\n`

const INDEX = `<!doctype html><html><head>
<script type="module" src="/assets/entry-AAAAAAAA.js"></script>
<link rel="stylesheet" href="/assets/index-BBBBBBBB.css">
<link rel="modulepreload" href="/assets/react-CCCCCCCC.js">
<script src="https://cdn.example.com/other.js"></script>
</head><body></body></html>`

const BASELINE = {
  "index.html": INDEX,
  "version.json": '{"sha":"aaaaaaa","branch":"dev"}',
  "assets/entry-AAAAAAAA.js": chunk("entry"),
  "assets/index-BBBBBBBB.css": ".a{color:red}",
  "assets/react-CCCCCCCC.js": chunk("react"),
  "assets/editor-DDDDDDDD.js": chunk("editor"),
}

describe("classification of two build trees", () => {
  const cases = [
    {
      name: "identical trees reuse everything and transfer nothing",
      candidate: BASELINE,
      expect: { reusedFiles: 6, changedFiles: 0, addedFiles: 0, removedFiles: 0, renamedFiles: 0, gzipZero: true },
    },
    {
      name: "a metadata-only rebuild changes index.html and version.json alone",
      candidate: {
        ...BASELINE,
        "index.html": INDEX.replace("</body>", "<!-- rebuilt --></body>"),
        "version.json": '{"sha":"bbbbbbb","branch":"release/2026/12/19"}',
      },
      expect: { reusedFiles: 4, changedFiles: 2, addedFiles: 0, removedFiles: 0, renamedFiles: 0, executableFiles: 0 },
    },
    {
      name: "a recompiled chunk arrives as a new URL, and the old one is removed",
      candidate: {
        ...BASELINE,
        "assets/editor-DDDDDDDD.js": undefined,
        "assets/editor-EEEEEEEE.js": chunk("editor-edited"),
      },
      expect: { reusedFiles: 5, changedFiles: 0, addedFiles: 1, removedFiles: 1, renamedFiles: 0, executableFiles: 1 },
    },
    {
      name: "a byte-identical rename is still a download, reported as a rename",
      candidate: {
        ...BASELINE,
        "assets/editor-DDDDDDDD.js": undefined,
        "assets/editor-FFFFFFFF.js": chunk("editor"),
      },
      expect: { reusedFiles: 5, changedFiles: 0, addedFiles: 1, removedFiles: 1, renamedFiles: 1, executableFiles: 1 },
    },
    {
      name: "a brand-new lazy route adds a file and removes none",
      candidate: { ...BASELINE, "assets/reports-GGGGGGGG.js": chunk("reports") },
      expect: { reusedFiles: 6, changedFiles: 0, addedFiles: 1, removedFiles: 0, renamedFiles: 0, executableFiles: 1 },
    },
    {
      name: "a deleted feature removes a file and costs no download",
      candidate: { ...BASELINE, "assets/editor-DDDDDDDD.js": undefined },
      expect: { reusedFiles: 5, changedFiles: 0, addedFiles: 0, removedFiles: 1, renamedFiles: 0, gzipZero: true },
    },
  ]

  for (const testCase of cases) {
    it(testCase.name, () => {
      const report = measureDownload({ baselineDir: tree(BASELINE), candidateDir: tree(testCase.candidate) })
      expect(report.comparison).toBe("exact")
      for (const [key, value] of Object.entries(testCase.expect)) {
        if (key === "gzipZero") expect(report.incremental.gzip).toBe(0)
        else expect({ [key]: report.incremental[key] }).toEqual({ [key]: value })
      }
    })
  }

  it("counts one rename per baseline file when a chunk is duplicated", () => {
    const baseline = readTree(tree({ "assets/a-AAAAAAAA.js": chunk("same") }))
    const candidate = readTree(tree({ "assets/a-BBBBBBBB.js": chunk("same"), "assets/a-CCCCCCCC.js": chunk("same") }))
    const classified = compareTrees({ baseline, candidate })
    expect(classified.added).toHaveLength(2)
    expect(classified.renamed).toHaveLength(1)
  })
})

describe("full, incremental and entry numbers", () => {
  it("separates the cold load from what a returning tab fetches", () => {
    const report = measureDownload({
      baselineDir: tree(BASELINE),
      candidateDir: tree({ ...BASELINE, "assets/editor-DDDDDDDD.js": chunk("editor-edited") }),
    })
    expect(report.full.fileCount).toBe(6)
    expect(report.full.gzip).toBeGreaterThan(report.incremental.gzip)
    expect(report.incremental.changedUrls).toEqual(["assets/editor-DDDDDDDD.js"])
    expect(report.incremental.executableGzip).toBe(report.incremental.gzip)
  })

  it("measures the entry as index.html plus the assets it names, not the lazy tree", () => {
    const candidate = readTree(tree(BASELINE))
    const entry = entrySummary(candidate)
    expect(entry.present).toBe(true)
    // index.html, the entry script, its stylesheet and its modulepreload — and
    // never the lazy editor chunk or the cross-origin script.
    expect(entry.files).toEqual([
      "index.html",
      "assets/entry-AAAAAAAA.js",
      "assets/index-BBBBBBBB.css",
      "assets/react-CCCCCCCC.js",
    ])
    expect(entry.gzip).toBeLessThan(readTree(tree(BASELINE)).files.get("assets/editor-DDDDDDDD.js").gzip + entry.gzip)
  })

  it("reports reference-only churn as an estimate, apart from the exact bytes", () => {
    // The entry's bytes change only because the chunk it imports was renamed.
    const baselineDir = tree({ ...BASELINE })
    const candidateDir = tree({
      ...BASELINE,
      "assets/entry-AAAAAAAA.js": undefined,
      "assets/entry-HHHHHHHH.js": chunk("entry").replace("export", "import'./editor-IIIIIIII.js';export"),
    })
    const report = measureDownload({ baselineDir, candidateDir })
    expect(report.referenceOnly.estimate).toBe(true)
    // The estimate never reduces the exact figure.
    expect(report.incremental.gzip).toBeGreaterThan(0)
    expect(report.comparison).toBe("exact")
  })

  it("normalizes hashed references without touching the real source", () => {
    const before = Buffer.from(`import"./editor-D4ff_2aX.js";import"./index.Bk19xQ8s.css";const n=12345678\n`)
    const after = normalizeHashedReferences(before).toString()
    expect(after).toBe(`import"./editor-<hash>.js";import"./index.<hash>.css";const n=12345678\n`)
    expect(before.toString()).toContain("editor-D4ff_2aX.js")
  })
})

describe("the metadata-only gate", () => {
  it("passes when only build identity changed", () => {
    const report = measureDownload({
      baselineDir: tree(BASELINE),
      candidateDir: tree({ ...BASELINE, "version.json": '{"sha":"bbbbbbb","branch":"release/2026/12/19"}' }),
    })
    expect(metadataOnlyViolations(report)).toEqual([])
  })

  const failures = [
    {
      name: "a changed script",
      candidate: { ...BASELINE, "assets/editor-DDDDDDDD.js": chunk("edited") },
      match: /executable file\(s\) changed/,
    },
    {
      name: "a renamed script, even byte-identical",
      candidate: { ...BASELINE, "assets/editor-DDDDDDDD.js": undefined, "assets/editor-JJJJJJJJ.js": chunk("editor") },
      match: /executable file\(s\) changed/,
    },
    {
      name: "a changed stylesheet",
      candidate: { ...BASELINE, "assets/index-BBBBBBBB.css": ".a{color:blue}" },
      match: /non-metadata file\(s\) changed/,
    },
    {
      name: "a new wasm module",
      candidate: { ...BASELINE, "assets/sqlite-KKKKKKKK.wasm": "\0asm fake" },
      match: /executable file\(s\) changed/,
    },
  ]

  for (const failure of failures) {
    it(`fails on ${failure.name}`, () => {
      const report = measureDownload({ baselineDir: tree(BASELINE), candidateDir: tree(failure.candidate) })
      expect(metadataOnlyViolations(report).join(" ")).toMatch(failure.match)
    })
  }

  it("fails on a missing baseline instead of reporting zero changed bytes", () => {
    const report = measureDownload({
      baselineDir: path.join(tmpdir(), "aqu-2994-does-not-exist"),
      candidateDir: tree(BASELINE),
    })
    expect(report.baseline.present).toBe(false)
    expect(metadataOnlyViolations(report).join(" ")).toMatch(/baseline build is missing/)
  })

  it("fails on a corrupted baseline file rather than counting it reused", () => {
    // A half-restored artifact: the entry is in the tree and `readdir` lists it,
    // but reading it throws. (A dangling symlink is how this shows up when an
    // archive was extracted without its targets; a chmod cannot reproduce it
    // under a root CI runner, which reads a 000 file anyway.)
    const baselineDir = tree({ ...BASELINE, "assets/editor-DDDDDDDD.js": undefined })
    symlinkSync("./gone.js", path.join(baselineDir, "assets/editor-DDDDDDDD.js"))
    const report = measureDownload({ baselineDir, candidateDir: tree(BASELINE) })
    // An unreadable file has no hash, so it can never match: it reads as changed.
    expect(report.baseline.unreadable).toEqual(["assets/editor-DDDDDDDD.js"])
    expect(report.baseline.complete).toBe(false)
    expect(report.incremental.changedUrls).toContain("assets/editor-DDDDDDDD.js")
    expect(metadataOnlyViolations(report).join(" ")).toMatch(/unreadable/)
  })
})

describe("the baseline never sits in the build's input tree", () => {
  it("refuses a baseline inside the tree the next build scans", () => {
    const root = tree({ "src/app.ts": "export const a = 1" })
    expect(() => assertBaselineOutsideInputTree({ baselineDir: path.join(root, "baseline"), inputRoot: root })).toThrow(
      /inside the build input tree/,
    )
    expect(() => assertBaselineOutsideInputTree({ baselineDir: root, inputRoot: root })).toThrow(
      /inside the build input tree/,
    )
  })

  it("accepts a baseline beside the tree", () => {
    const root = tree({ "src/app.ts": "export const a = 1" })
    expect(() => assertBaselineOutsideInputTree({ baselineDir: tree(BASELINE), inputRoot: root })).not.toThrow()
  })
})

describe("the CLI", () => {
  it("writes a report outside the build trees and exits non-zero on a gate violation", () => {
    const baselineDir = tree(BASELINE)
    const candidateDir = tree({ ...BASELINE, "assets/editor-DDDDDDDD.js": chunk("edited") })
    const reportDir = tree({})
    const reportPath = path.join(reportDir, "download-bytes.json")
    const result = runCli(
      [
        "--baseline",
        baselineDir,
        "--candidate",
        candidateDir,
        "--report",
        reportPath,
        "--input-root",
        tree({}),
        "--metadata-only",
      ],
      { log: silent },
    )
    expect(result.ok).toBe(false)
    expect(result.violations.join(" ")).toMatch(/executable file\(s\) changed/)
    expect(readTree(reportDir).files.has("download-bytes.json")).toBe(true)
    // Never written into a tree that ships.
    expect(readTree(candidateDir).files.has("download-bytes.json")).toBe(false)
  })

  it("refuses to write the report inside a build tree", () => {
    const candidateDir = tree(BASELINE)
    expect(() =>
      runCli(
        [
          "--baseline",
          tree(BASELINE),
          "--candidate",
          candidateDir,
          "--report",
          path.join(candidateDir, "report.json"),
          "--input-root",
          tree({}),
        ],
        { log: silent },
      ),
    ).toThrow(/inside/)
  })

  it("reports without gating when --metadata-only is absent", () => {
    const result = runCli(
      [
        "--baseline",
        tree(BASELINE),
        "--candidate",
        tree({ ...BASELINE, "assets/editor-DDDDDDDD.js": chunk("edited") }),
        "--input-root",
        tree({}),
      ],
      { log: silent },
    )
    expect(result.ok).toBe(true)
    expect(result.violations).toEqual([])
  })

  it("requires a baseline", () => {
    expect(() => runCli(["--candidate", "dist"], { log: silent })).toThrow(/--baseline/)
  })
})

describe("the rendered report", () => {
  it("labels the estimate apart from the exact comparison and warns on an incomplete tree", () => {
    const report = measureDownload({
      baselineDir: path.join(tmpdir(), "aqu-2994-absent"),
      candidateDir: tree(BASELINE),
    })
    const markdown = formatReportMarkdown(report)
    expect(markdown).toContain("Exact byte comparison")
    expect(markdown).toMatch(/Estimate, listed apart and never subtracted/)
    expect(markdown).toMatch(/floor, not a measurement/)
  })
})

describe("executable classification", () => {
  it("counts programs, not documents", () => {
    const table = {
      "assets/app.js": true,
      "assets/app.mjs": true,
      "assets/app.cjs": true,
      "assets/sqlite.wasm": true,
      "index.html": false,
      "version.json": false,
      "assets/index.css": false,
      "assets/font.woff2": false,
      "assets/logo.svg": false,
    }
    expect(Object.fromEntries(Object.keys(table).map((file) => [file, isExecutableAsset(file)]))).toEqual(table)
  })
})
