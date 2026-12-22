import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { gzipSync } from "node:zlib"

// A size estimate only. Removing hashed references can conflate different
// targets. Never use this normalization to verify or serve an asset.
function referenceShape(data) {
  const normalized = data.toString().replace(/\b(app-chunk|index)-[a-zA-Z0-9_-]{8}\.js\b/g, "$1-REF.js")
  return createHash("sha256").update(normalized).digest("hex")
}

function snapshot(dir) {
  const files = new Map()
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    if (!entry.isFile()) throw new Error("Unexpected entry " + entry.name)
    const source = path.join(entry.parentPath, entry.name)
    const file = path.relative(dir, source).split(path.sep).join("/")
    const data = readFileSync(source)
    const hash = createHash("sha256").update(data).digest("hex")
    const shape = file.endsWith(".js") ? referenceShape(data) : undefined
    files.set(file, { hash, bytes: gzipSync(data).length, shape })
  }
  const identity = JSON.parse(readFileSync(path.join(dir, "version.json"), "utf8"))
  if (!/^[a-f0-9]{64}$/.test(identity.contentHash)) throw new Error("Missing frontend digest")
  const html = readFileSync(path.join(dir, "index.html"), "utf8")
  const names = { sha: "aq-build-sha", branch: "aq-build-branch", builtAt: "aq-build-at", contentHash: "aq-content-hash" }
  let document = html
  for (const [key, name] of Object.entries(names)) {
    const value = identity[key]
    if (typeof value !== "string") throw new Error("Missing identity field " + key)
    const escaped = value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    const prefix = `<meta name="${name}" content="`
    const marker = prefix + escaped + '"'
    if (!document.includes(marker) || document.split(prefix).length !== 2) {
      throw new Error("Document identity differs from version.json")
    }
    document = document.replace(marker, prefix + '"')
  }
  const entry = html.match(/<script\b[^>]*\bsrc="\/?(assets\/[^"]+\.js)"/)?.[1]
  if (!files.has(entry)) throw new Error("Missing entry script")
  if (files.has("asset-manifest.json")) throw new Error("Compare clean outputs before retention")
  return { files, identity, document, entryBytes: files.get(entry).bytes }
}

// Estimated transfer at per-file gzip. This is independent of the tar archive
// and excludes transport overhead. A desktop can reuse bytes under new paths.
export function compare(before, after) {
  const old = snapshot(before)
  const next = snapshot(after)
  const known = new Set([...old.files.values()].map(f => f.hash))
  const shapes = new Set([...old.files.values()].map(f => f.shape))
  let estimatedReferenceOnlyGzipBytes = 0
  const changed = []
  let total = 0, missing = 0, reused = 0, scripts = 0
  for (const [file, { hash, bytes, shape }] of next.files) {
    total += bytes
    if (old.files.get(file)?.hash !== hash) {
      changed.push(file)
      if (shape && !known.has(hash) && shapes.has(shape)) estimatedReferenceOnlyGzipBytes += bytes
      if (file.endsWith(".js")) scripts += bytes
    }
    if (known.has(hash)) reused++
    else missing += bytes
    known.add(hash)
  }
  const removed = [...old.files.keys()].filter(name => !next.files.has(name))
  return {
    sameContent: old.identity.contentHash === next.identity.contentHash && old.document === next.document,
    changedMetadata: old.identity.sha !== next.identity.sha || old.identity.branch !== next.identity.branch,
    files: next.files.size, reused, totalGzipBytes: total, missingGzipBytes: missing,
    changedScriptGzipBytes: scripts, estimatedReferenceOnlyGzipBytes, entryGzipBytes: next.entryBytes, changed, removed,
  }
}

export function requireStableBuild(report) {
  if (!report.changedMetadata || !report.sameContent || report.removed.length ||
      report.changed.some(name => name !== "version.json" && name !== "index.html")) {
    throw new Error("Expected only document metadata to change across rebuilds")
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = compare(process.argv[2], process.argv[3])
  console.log(JSON.stringify(report, null, 2))
  if (process.argv.includes("--metadata-only")) requireStableBuild(report)
}
