// @vitest-environment node
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { inventory, prepare, verifyArchive, verifyBuildSha, verifyPrepared } from "./desktop-bundle-prepare"
import { sha256File } from "./lib/desktop-bundle"

let work: string, dist: string, archive: string
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "clean-bundle-"))
  dist = join(work, "dist")
  archive = join(work, "bundle.tar.gz")
  mkdirSync(join(dist, "assets"), { recursive: true })
  writeFileSync(join(dist, "index.html"), '<script type="module" src="/assets/app.js"></script>')
  writeFileSync(join(dist, "assets/app.js"), 'import("./lazy.js")')
  writeFileSync(join(dist, "assets/lazy.js"), "export default 1")
  writeFileSync(join(dist, "assets/db.wasm"), Buffer.from([0, 97, 115, 109]))
})
afterEach(() => rmSync(work, { recursive: true, force: true }))

it("captures exactly the current offline tree before browser retention", async () => {
  const files = inventory(dist)
  await prepare(dist, archive)
  writeFileSync(join(dist, "assets/old.js"), "old")
  writeFileSync(join(dist, "asset-manifest.json"), "{}")
  const out = join(work, "out")
  mkdirSync(out)
  execFileSync("tar", ["-xzf", archive, "-C", out])
  expect(inventory(out)).toEqual(files)
  for (const file of files) expect(readFileSync(join(out, file))).toEqual(readFileSync(join(dist, file)))
  const { sha256 } = await sha256File(archive)
  expect(verifyPrepared(dist, archive, sha256)).toBe(files.length + 2)
  expect(() => verifyPrepared(dist, archive, "wrong")).toThrow("changed")
  writeFileSync(join(dist, "assets/lazy.js"), "altered")
  expect(() => verifyPrepared(dist, archive, sha256)).toThrow("changed")
  await expect(prepare(dist, archive)).rejects.toThrow("overwrite")
  await expect(prepare(dist, archive + "2")).rejects.toThrow("retention")
})

it("rejects missing lazy scripts and HTML fallback", async () => {
  const file = join(dist, "assets/lazy.js")
  rmSync(file)
  await expect(prepare(dist, archive)).rejects.toThrow("Missing script")
  writeFileSync(file, "<!doctype html>")
  await expect(prepare(dist, archive)).rejects.toThrow("Invalid script")
})

it.skipIf(process.platform === "win32")("rejects symlinks", async () => {
  symlinkSync("app.js", join(dist, "assets/link.js"))
  await expect(prepare(dist, archive)).rejects.toThrow("Unexpected bundle entry")
})

it("checks archive membership and reads back bytes before signing", async () => {
  const files = inventory(dist)
  await prepare(dist, archive)
  const { tree } = JSON.parse(readFileSync(archive + ".json", "utf8"))
  expect(() => verifyArchive(archive, files.slice(1), tree)).toThrow("members")
  expect(() => verifyArchive(archive, [...files, "missing.js"], tree)).toThrow("members")
  writeFileSync(join(dist, "assets/lazy.js"), "export default 2")
  execFileSync("tar", ["-czf", archive, "."], { cwd: dist })
  expect(() => verifyArchive(archive, files, tree)).toThrow("bytes")
  execFileSync("tar", ["-czf", archive, ".", "index.html"], { cwd: dist })
  expect(() => verifyArchive(archive, files, tree)).toThrow("members")
})

it("requires the built application to identify the release commit", () => {
  const file = join(dist, "version.json")
  const commit = "abcdef0123456789".repeat(3).slice(0, 40)
  expect(() => verifyBuildSha(dist, commit)).toThrow()
  for (const sha of ["abcdef", "abcdef1", null, commit.slice(0, 7)]) {
    writeFileSync(file, JSON.stringify({ sha }))
    if (sha === "abcdef0") verifyBuildSha(dist, commit)
    else expect(() => verifyBuildSha(dist, commit)).toThrow("release commit")
  }
})
