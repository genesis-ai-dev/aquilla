// @vitest-environment node
/**
 * AQU-2985: the desktop hot bundle is packaged from the build, not from the deploy.
 *
 * `deploy:aquilla:spa` builds `dist/`, then retention (AQU-1405) downloads the
 * previous deploys' superseded chunks back into `dist/assets/` so a tab open
 * across the deploy keeps working. The desktop bundle used to be tarred from
 * that same `dist/`, so every archive shipped a day of historical browser chunks
 * no shell can load — about 52 MB where the build is about 23 MB.
 *
 * These lock the two halves of the guard: the snapshot is taken before retention
 * runs, and the archive is compared member-by-member against the tree it came
 * from, which is the only check a missing lazy chunk cannot slip past (the SPA
 * fallback answers its URL with index.html and status 200).
 */

import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  DESKTOP_DIST_DIR,
  compareTreeToArchive,
  parseTarMembers,
  reportPathFor,
  snapshotDesktopDist,
  treeFiles,
  treeSummary,
} from "./desktop-dist-snapshot.mjs"
import { tarArgs, tarListArgs } from "./lib/desktop-bundle"

const NOW = new Date("2026-12-19T00:00:00.000Z")
const silent = { log: () => {} }

function distWith(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "aqu-2985-"))
  const dist = path.join(root, "dist")
  for (const [relative, body] of Object.entries(files)) {
    const target = path.join(dist, relative)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, body)
  }
  return dist
}

/** The build a release produces: an entry point plus its hashed lazy chunks. */
const BUILD = {
  "index.html": "<html></html>",
  "assets/app-abc123.js": "console.log('app')",
  "assets/editor-def456.js": "console.log('editor')",
  "assets/fonts/inter-ghi789.woff2": "font-bytes",
  "og/invite.png": "png-bytes",
}

describe("treeFiles / treeSummary", () => {
  it("lists every file as a published path, sorted, directories excluded", () => {
    expect(treeFiles(distWith(BUILD))).toEqual([
      "assets/app-abc123.js",
      "assets/editor-def456.js",
      "assets/fonts/inter-ghi789.woff2",
      "index.html",
      "og/invite.png",
    ])
  })

  it("counts a symlink as a member, because tar stores one as its own entry", () => {
    const dist = distWith({ "index.html": "<html></html>" })
    symlinkSync("index.html", path.join(dist, "offline.html"))
    expect(treeFiles(dist)).toEqual(["index.html", "offline.html"])
  })

  it("reports the file count and uncompressed bytes of the tree", () => {
    const summary = treeSummary(distWith(BUILD))
    expect(summary.fileCount).toBe(5)
    expect(summary.bytes).toBe(
      Object.values(BUILD).reduce((total, body) => total + Buffer.byteLength(body), 0),
    )
  })

  it("reads a directory that does not exist as an empty tree", () => {
    expect(treeFiles(path.join(tmpdir(), "aqu-2985-absent"))).toEqual([])
  })
})

describe("parseTarMembers", () => {
  it("drops the directory entries and the ./ prefix tar writes", () => {
    expect(parseTarMembers("./\n./index.html\n./assets/\n./assets/app-abc123.js\n"))
      .toEqual(["assets/app-abc123.js", "index.html"])
  })

  it("tolerates a listing without the ./ prefix and with blank lines", () => {
    expect(parseTarMembers("index.html\n\nassets/app.js\n")).toEqual(["assets/app.js", "index.html"])
  })
})

describe("compareTreeToArchive", () => {
  const files = ["assets/app-abc123.js", "index.html"]

  it("passes when the archive holds exactly the tree", () => {
    expect(compareTreeToArchive({ files, members: [...files] }))
      .toEqual({ missing: [], extra: [], ok: true })
  })

  // The Test Checklist's negative case: remove one current script from the
  // archive and the check must fail. A browser probe cannot catch this — the SPA
  // fallback serves index.html with status 200 for the missing chunk's URL.
  it("fails when a lazy chunk the tree has never reached the archive", () => {
    const result = compareTreeToArchive({ files, members: ["index.html"] })
    expect(result).toEqual({ missing: ["assets/app-abc123.js"], extra: [], ok: false })
  })

  it("fails when the archive carries a retained browser chunk the build never produced", () => {
    const result = compareTreeToArchive({
      files,
      members: [...files, "assets/app-OLDHASH.js"],
    })
    expect(result).toEqual({ missing: [], extra: ["assets/app-OLDHASH.js"], ok: false })
  })
})

describe("snapshotDesktopDist", () => {
  it("copies the build aside and records its file list, count and bytes", () => {
    const dist = distWith(BUILD)
    const out = path.join(path.dirname(dist), DESKTOP_DIST_DIR)

    const report = snapshotDesktopDist({ distDir: dist, outDir: out, now: NOW, log: silent })

    expect(report.fileCount).toBe(5)
    expect(report.generatedAt).toBe(NOW.toISOString())
    expect(report.files).toEqual(treeFiles(dist))
    expect(treeFiles(out)).toEqual(treeFiles(dist))
    expect(readFileSync(path.join(out, "assets/app-abc123.js"), "utf8")).toBe(BUILD["assets/app-abc123.js"])

    const written = JSON.parse(readFileSync(reportPathFor(out), "utf8")) as { fileCount: number }
    expect(written.fileCount).toBe(5)
  })

  it("keeps the report outside the tree, so the archive never contains it", () => {
    const dist = distWith(BUILD)
    const out = path.join(path.dirname(dist), DESKTOP_DIST_DIR)
    snapshotDesktopDist({ distDir: dist, outDir: out, now: NOW, log: silent })
    expect(existsSync(reportPathFor(out))).toBe(true)
    expect(treeFiles(out)).not.toContain(`${DESKTOP_DIST_DIR}.report.json`)
  })

  // This is the bug: retention writes into dist/ after the build, and the old
  // chain tarred dist/ afterwards. The snapshot predates those writes.
  it("excludes the chunks retention restores into dist/ after the snapshot", () => {
    const dist = distWith(BUILD)
    const out = path.join(path.dirname(dist), DESKTOP_DIST_DIR)

    snapshotDesktopDist({ distDir: dist, outDir: out, now: NOW, log: silent })
    // retain-previous-assets.mjs, after the snapshot: a superseded chunk comes
    // back and the asset manifest is republished.
    writeFileSync(path.join(dist, "assets/app-OLDHASH.js"), "console.log('old')")
    writeFileSync(path.join(dist, "asset-manifest.json"), "{}")

    expect(treeFiles(out)).toEqual(treeFiles(dist).filter(
      (file) => file !== "assets/app-OLDHASH.js" && file !== "asset-manifest.json",
    ))
    expect(treeFiles(out)).not.toContain("assets/app-OLDHASH.js")
  })

  it("does not leak a previous deploy's snapshot into this one", () => {
    const dist = distWith(BUILD)
    const out = path.join(path.dirname(dist), DESKTOP_DIST_DIR)
    mkdirSync(path.join(out, "assets"), { recursive: true })
    writeFileSync(path.join(out, "assets/stale-from-last-release.js"), "console.log('stale')")

    snapshotDesktopDist({ distDir: dist, outDir: out, now: NOW, log: silent })

    expect(treeFiles(out)).not.toContain("assets/stale-from-last-release.js")
  })

  it("refuses a dist that was never built", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "aqu-2985-empty-"))
    expect(() => snapshotDesktopDist({ distDir: empty, outDir: path.join(empty, "out"), log: silent }))
      .toThrow(/index\.html does not exist/)
  })

  it("refuses to overwrite the build it copies", () => {
    const dist = distWith(BUILD)
    expect(() => snapshotDesktopDist({ distDir: dist, outDir: dist, log: silent }))
      .toThrow(/must not overwrite/)
  })
})

describe("the archive the publisher builds from a snapshot", () => {
  it("holds exactly the snapshot's files, and the check catches one removed from it", () => {
    const dist = distWith(BUILD)
    const out = path.join(path.dirname(dist), DESKTOP_DIST_DIR)
    const report = snapshotDesktopDist({ distDir: dist, outDir: out, now: NOW, log: silent })

    const tarball = path.join(path.dirname(dist), "bundle.tar.gz")
    expect(spawnSync("tar", tarArgs(tarball), { cwd: out }).status).toBe(0)
    const listed = spawnSync("tar", tarListArgs(tarball), { encoding: "utf8" })
    expect(listed.status).toBe(0)

    const members = parseTarMembers(listed.stdout)
    expect(compareTreeToArchive({ files: report.files, members }).ok).toBe(true)

    // Remove one current script from the tree and re-archive: the check fails.
    rmSync(path.join(out, "assets/editor-def456.js"))
    const shortTarball = path.join(path.dirname(dist), "bundle-short.tar.gz")
    expect(spawnSync("tar", tarArgs(shortTarball), { cwd: out }).status).toBe(0)
    const shortMembers = parseTarMembers(
      spawnSync("tar", tarListArgs(shortTarball), { encoding: "utf8" }).stdout,
    )

    const result = compareTreeToArchive({ files: report.files, members: shortMembers })
    expect(result.ok).toBe(false)
    expect(result.missing).toEqual(["assets/editor-def456.js"])
  })
})
