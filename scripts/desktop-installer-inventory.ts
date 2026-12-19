// A signed hint for prefetching only. The client must verify the installed
// assets again before it can construct or activate a web release.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { verifyUpdaterSignature } from "./lib/desktop-release"

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const files = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(item => item.isFile()).map(item => join(item.parentPath, item.name))

export function signInventory(target: string, version: string, publicKey: string,
  dist: string, bundle: string, output: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid installer version")
  const names = files(dist)
  if (!names.includes(join(dist, "index.html")) || names.length > 8192) throw new Error("Invalid embedded build")
  const hashes = [...new Set(names.map(file => hash(readFileSync(file))))].sort()
  const signatures = files(bundle).filter(file => /(?:\.app\.tar\.gz|\.exe|\.msi|\.AppImage)\.sig$/i.test(file))
  if (!signatures.length) throw new Error("No signed updater assets")
  mkdirSync(output, { recursive: true })
  for (const file of signatures) {
    const bytes = readFileSync(file.slice(0, -4))
    if (!verifyUpdaterSignature(bytes, readFileSync(file, "utf8").trim(), publicKey)) {
      throw new Error("Invalid installer signature")
    }
    const installer = hash(bytes)
    const data = Buffer.from(JSON.stringify({ schema: "aquilla-installer-v1", target, version, installer, hashes }))
    const path = join(output, `inventory-${installer}.json`)
    writeFileSync(path, data, { flag: "wx" })
    execFileSync(process.execPath, [resolve("node_modules/@tauri-apps/cli/tauri.js"),
      "signer", "sign", "--app-version", version, path], { stdio: "ignore" })
    if (!verifyUpdaterSignature(data, readFileSync(path + ".sig", "utf8").trim(), publicKey)) {
      throw new Error("Invalid installer inventory signature")
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2]
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"))
  signInventory(target, config.version, config.plugins.updater.pubkey, resolve("dist"),
    resolve("src-tauri/target", target, "release/bundle"), resolve("installer-inventories"))
}

// Validate the draft again after upload. Verifying a local file alone does
// not prove that the matching inventory and signature made it into the draft.
export function verifyInventory(dir: string, bytes: Buffer, version: string, target: string, publicKey: string): boolean {
  try {
    const installer = hash(bytes)
    const path = join(dir, `inventory-${installer}.json`)
    const data = readFileSync(path)
    // Match the size caps and closed schema used by the Rust installer reader.
    const signature = readFileSync(path + ".sig")
    if (data.length > 1024 * 1024 || signature.length > 4096 ||
        !verifyUpdaterSignature(data, signature.toString("utf8").trim(), publicKey)) return false
    const value = JSON.parse(data.toString("utf8"))
    return Object.keys(value).length === 5 && value.schema === "aquilla-installer-v1" && value.version === version &&
      value.target === target && value.installer === installer && Array.isArray(value.hashes) &&
      value.hashes.length > 0 && value.hashes.length <= 8192 &&
      value.hashes.every((digest: unknown, i: number) => typeof digest === "string" &&
        /^[a-f0-9]{64}$/.test(digest) && (i === 0 || value.hashes[i - 1] < digest))
  } catch {
    return false
  }
}
