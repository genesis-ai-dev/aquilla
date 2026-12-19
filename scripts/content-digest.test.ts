import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  CONTENT_HASH_PLACEHOLDER,
  computeContentDigest,
  injectBuildIdentityMeta,
  normalizeIndexHtml,
  readOutputEntries,
  stampContentDigest,
  type BuildIdentityFields,
} from "./content-digest.ts"

/**
 * AQU-2993 — the digest decides whether an open tab is told to reload, so the
 * two properties it must have are opposites and both are easy to lose:
 *
 *  - a rebuild of identical source at a different commit digests the same, or
 *    every release interrupts every translator for nothing;
 *  - anything a reload would actually fetch differently digests differently, or
 *    a real release reaches nobody.
 */
const IDENTITY: BuildIdentityFields = {
  sha: "abc1234",
  branch: "dev",
  builtAt: "2026-12-18T00:00:00.000Z",
}

const NEXT_RELEASE: BuildIdentityFields = {
  sha: "def5678",
  branch: "release/2026/12/19",
  builtAt: "2026-12-19T00:00:00.000Z",
}

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <title>Aquilla</title>
    <script type="module" crossorigin src="/assets/index-aaaa1111.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>
`

describe("frontend content digest", () => {
  let root: string

  /** A plausible `dist/`: a document, a hashed chunk, a worker and a nested asset. */
  const writeOutput = (
    dir: string,
    identity: BuildIdentityFields,
    files: Record<string, string> = {},
  ) => {
    const output: Record<string, string> = {
      "index.html": injectBuildIdentityMeta(PAGE, identity),
      "assets/index-aaaa1111.js": "console.log('app')\n",
      "assets/worker-bbbb2222.js": "self.onmessage = () => {}\n",
      "shell-features.json": JSON.stringify(["mac-titlebar-overlay"]),
      ...files,
    }
    for (const [name, contents] of Object.entries(output)) {
      const target = path.join(dir, name)
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, contents)
    }
    return dir
  }

  const build = (name: string, identity: BuildIdentityFields, files?: Record<string, string>) => {
    const dir = path.join(root, name)
    mkdirSync(dir, { recursive: true })
    return stampContentDigest(writeOutput(dir, identity, files), identity)
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "aq-content-digest-"))
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it("a rebuild at a different commit, branch and time digests identically", () => {
    const first = build("first", IDENTITY)
    const second = build("second", NEXT_RELEASE)

    expect(second.contentHash).toBe(first.contentHash)
    // …and the legacy fields still say which release each one is (AQU-1023).
    expect(first.sha).toBe("abc1234")
    expect(second.sha).toBe("def5678")
    expect(second.branch).toBe("release/2026/12/19")
    expect(second.builtAt).toBe("2026-12-19T00:00:00.000Z")
  })

  it("every executable file is byte-identical across that rebuild", () => {
    build("first", IDENTITY)
    build("second", NEXT_RELEASE)
    for (const name of ["assets/index-aaaa1111.js", "assets/worker-bbbb2222.js", "shell-features.json"]) {
      expect(readFileSync(path.join(root, "second", name))).toEqual(
        readFileSync(path.join(root, "first", name)),
      )
    }
  })

  it.each([
    ["changed script bytes", { "assets/index-aaaa1111.js": "console.log('app v2')\n" }],
    ["a new file", { "assets/late-cccc3333.js": "export {}\n" }],
    ["a changed nested asset", { "assets/fonts/geist.woff2": "different-bytes" }],
    ["changed shell features", { "shell-features.json": JSON.stringify([]) }],
    ["changed document markup", { "index.html": injectBuildIdentityMeta(PAGE.replace("<title>Aquilla</title>", "<title>Aquilla Beta</title>"), IDENTITY) }],
  ])("a functional change digests differently: %s", (_label, files) => {
    const base = build("base", IDENTITY)
    // Same commit as the baseline, so only the content differs.
    const changed = build("changed", IDENTITY, files)
    expect(changed.contentHash).not.toBe(base.contentHash)
  })

  it("a deleted asset digests differently", () => {
    const base = build("base", IDENTITY)
    const trimmed = path.join(root, "trimmed")
    mkdirSync(trimmed, { recursive: true })
    writeOutput(trimmed, IDENTITY)
    rmSync(path.join(trimmed, "assets/worker-bbbb2222.js"))
    expect(stampContentDigest(trimmed, IDENTITY).contentHash).not.toBe(base.contentHash)
  })

  it("a chunk renamed with identical bytes digests differently", () => {
    const base = build("base", IDENTITY)
    const renamed = path.join(root, "renamed")
    mkdirSync(renamed, { recursive: true })
    writeOutput(renamed, IDENTITY)
    renameSync(
      path.join(renamed, "assets/worker-bbbb2222.js"),
      path.join(renamed, "assets/worker-eeee5555.js"),
    )
    expect(stampContentDigest(renamed, IDENTITY).contentHash).not.toBe(base.contentHash)
  })

  it("the output directory's own name is not part of the digest", () => {
    const inDist = build("dist", IDENTITY)
    const elsewhere = build("build/web/public", IDENTITY)
    expect(elsewhere.contentHash).toBe(inDist.contentHash)
  })

  it("stamps the digest into the served document and nowhere else", () => {
    const { contentHash } = build("dist", IDENTITY)
    const html = readFileSync(path.join(root, "dist/index.html"), "utf8")

    expect(html).not.toContain(CONTENT_HASH_PLACEHOLDER)
    expect(html).toContain(`<meta name="aq-content-hash" content="${contentHash}" />`)
    expect(html).toContain(`<meta name="aq-build-sha" content="abc1234" />`)
    expect(html).toContain(`<meta name="aq-build-branch" content="dev" />`)
    expect(contentHash).toMatch(/^[0-9a-f]{64}$/)
    // The digest is published in version.json, not written into any chunk.
    expect(readFileSync(path.join(root, "dist/assets/index-aaaa1111.js"), "utf8")).not.toContain(contentHash)
  })

  it("an unusual branch name is escaped and still digests the same", () => {
    const odd = { ...NEXT_RELEASE, branch: 'feature/"quoted"&<odd>' }
    const stamped = build("odd", odd)
    const html = readFileSync(path.join(root, "odd/index.html"), "utf8")

    expect(html).toContain('content="feature/&quot;quoted&quot;&amp;&lt;odd&gt;"')
    expect(stamped.contentHash).toBe(build("plain", IDENTITY).contentHash)
  })

  it("an output with no document still publishes a digest", () => {
    const dir = path.join(root, "headless")
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, "worker.js"), "export default {}\n")
    expect(stampContentDigest(dir, IDENTITY).contentHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it("version.json is metadata, so it never feeds its own digest", () => {
    const dir = writeOutput(path.join(root, "pre-stamped"), IDENTITY)
    const withoutManifest = computeContentDigest(readOutputEntries(dir))
    writeFileSync(path.join(dir, "version.json"), JSON.stringify({ sha: "whatever" }))
    expect(computeContentDigest(readOutputEntries(dir))).toBe(withoutManifest)
  })

  it("normalizing the document blanks build identity and leaves the rest alone", () => {
    const normalized = normalizeIndexHtml(injectBuildIdentityMeta(PAGE, IDENTITY))
    expect(normalized).not.toContain("abc1234")
    expect(normalized).toContain(`<meta name="aq-build-sha" content="" />`)
    expect(normalized).toContain(`src="/assets/index-aaaa1111.js"`)
    expect(normalized).toContain("<title>Aquilla</title>")
  })

  it("dev builds carry identity but no digest placeholder to strand", () => {
    const html = injectBuildIdentityMeta(PAGE, IDENTITY, { contentHash: false })
    expect(html).toContain(`<meta name="aq-build-sha" content="abc1234" />`)
    expect(html).not.toContain(CONTENT_HASH_PLACEHOLDER)
    expect(html).not.toContain("aq-content-hash")
  })
})

it("preserves dollar replacement patterns in the served branch", () => {
  const html = injectBuildIdentityMeta("<head></head>", { sha: "abc1234", branch: "release/$&", builtAt: "today" })
  expect(html).toContain('content="release/$&amp;"')
  expect(html.split("</head>")).toHaveLength(2)
})
