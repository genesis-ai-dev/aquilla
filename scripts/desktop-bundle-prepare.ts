import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { javascriptReferences } from "./verify-live-environment.mjs"
import { sha256File, tarArgs, tarListArgs } from "./lib/desktop-bundle"

export function inventory(dist: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    if (!entry.isFile()) throw new Error(`Unexpected bundle entry: ${entry.name}`)
    files.push(path.relative(dist, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
  }
  return files.sort()
}

export function verifyBuildSha(dist: string, commit: string) {
  const metadata = JSON.parse(readFileSync(path.join(dist, "version.json"), "utf8"))
  if (metadata?.sha !== commit.slice(0, 7)) throw new Error("Desktop build does not match release commit")
}

export function checkAssets(dist: string, files: string[]) {
  const paths = new Set(files)
  if (paths.has("asset-manifest.json")) throw new Error("Desktop archive must precede browser retention")
  const html = readFileSync(path.join(dist, "index.html"), "utf8")
  const entries = [...html.matchAll(/<script\b[^>]*\bsrc=["']\/?(assets\/[^"']+\.js)["']/gi)]
  if (!entries.length) throw new Error("Missing application entry script")
  const required = new Set(entries.map(match => match[1]))
  for (const file of files) {
    if (!file.endsWith(".js")) continue
    const source = readFileSync(path.join(dist, file), "utf8")
    if (!source.trim() || /^\s*<(?:!doctype|html)/i.test(source)) throw new Error(`Invalid script: ${file}`)
    for (const ref of javascriptReferences(source)) {
      if (ref.startsWith("assets/") || ref.startsWith("/assets/")) required.add(ref.replace(/^\//, ""))
      else if (ref.startsWith(".")) required.add(path.posix.join(path.posix.dirname(file), ref))
    }
  }
  for (const file of required) if (!paths.has(file)) throw new Error(`Missing script: ${file}`)
}

// Bind the private archive to the exact clean files that the browser deployment
// also contains. Allow retention to add paths, never to replace current bytes.
function treeHash(dist: string, files: string[]) {
  const hash = createHash("sha256")
  for (const file of files) {
    const data = readFileSync(path.join(dist, file))
    hash.update(JSON.stringify([file, data.length])).update(data)
  }
  return hash.digest("hex")
}

// Compare the actual tar members, including duplicates, then read back the
// bytes. Browser retention can add paths after this check, so keep the
// original file list and digest in the private release receipt.
export function verifyArchive(archive: string, files: string[], tree: string) {
  const members = execFileSync("tar", tarListArgs(archive), { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 })
    .split("\n")
    .filter(line => line.length > 0 && !line.endsWith("/"))
    .map(line => line.startsWith("./") ? line.slice(2) : line)
    .sort()
  if (members.length !== files.length || members.some((file, index) => file !== files[index])) {
    throw new Error("Archive members differ from the clean desktop build")
  }
  const check = mkdtempSync(path.join(tmpdir(), "desktop-readback-"))
  try {
    execFileSync("tar", ["-xzf", archive, "-C", check])
    const actual = inventory(check)
    if (treeHash(check, actual) !== tree) throw new Error("Archived bytes differ from the clean desktop build")
  } finally {
    rmSync(check, { recursive: true, force: true })
  }
}

export function verifyPrepared(dist: string, archive: string, sha256: string) {
  const receipt = JSON.parse(readFileSync(archive + ".json", "utf8"))
  const deployed = new Set(inventory(dist))
  if (receipt.sha256 !== sha256 || !Array.isArray(receipt.files) || !receipt.files.includes("index.html") ||
    receipt.files.some((file: string) => !deployed.has(file)) || treeHash(dist, receipt.files) !== receipt.tree) {
    throw new Error("Prepared archive or deployed application changed")
  }
  return deployed.size
}

export async function prepare(dist: string, archive: string) {
  if (existsSync(archive)) throw new Error("Refusing to overwrite a prepared archive")
  const files = inventory(dist)
  checkAssets(dist, files)
  const tree = treeHash(dist, files)
  execFileSync("tar", tarArgs(archive), { cwd: dist, env: { ...process.env, COPYFILE_DISABLE: "1" } })
  verifyArchive(archive, files, tree)
  const { sha256, size } = await sha256File(archive)
  writeFileSync(archive + ".json", JSON.stringify({ sha256, files, tree }), { flag: "wx" })
  console.log(`[desktop:bundle] clean archive: ${files.length} files, ${size} compressed bytes`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.env.AQUILLA_RELEASE_ARCHIVE) {
  prepare("dist-desktop", process.env.AQUILLA_RELEASE_ARCHIVE).catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
