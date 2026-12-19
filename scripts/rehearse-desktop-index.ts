// Truncate the second object, advance the signed feed, and prove the retry
// reuses the first object and reconstructs only the latest version.
import { execFile } from "node:child_process"
import { createHash, generateKeyPairSync } from "node:crypto"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { signManifest } from "./lib/desktop-bundle"
import { publishIndex } from "./lib/desktop-bundle-index"

async function main() {
  const dist = resolve(process.argv[2] || "dist")
  const scratch = mkdtempSync(join(tmpdir(), "aquilla-rehearse-"))
  const routes = new Map<string, Buffer>()
  const requests: string[] = []
  let count = 0
  let next: Buffer
  const server = createServer((req, res) => {
    const path = req.url || ""
    requests.push(path)
    const body = routes.get(path)
    if (body && path.startsWith("/test/objects/") && [2, 6].includes(++count)) {
      routes.set("/test/latest.json", next)
      res.writeHead(200).end(body.subarray(0, body.length - 1))
      return
    }
    res.writeHead(body ? 200 : 404).end(body)
  })
  try {
    await new Promise<void>((done, reject) => server.on("error", reject).listen(0, "127.0.0.1", done))
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing local endpoint")
    const base = `http://127.0.0.1:${address.port}/test`
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const latest = "2026.12.18.02"
    const target = join(scratch, "target")
    const installed = join(scratch, "installed")
    cpSync(dist, target, { recursive: true })
    cpSync(dist, installed, { recursive: true })
    rmSync(join(installed, "index.html"))
    writeFileSync(join(target, "00-first.txt"), "shared verified asset", { flag: "wx" })
    for (const version of ["2026.12.18.01", latest]) {
      if (version === latest) writeFileSync(join(target, "01-latest.txt"), "latest only", { flag: "wx" })
      const manifest = signManifest({
        schema: 1, version, sha: "1".repeat(40), sha256: version === latest ? "1".repeat(64) : "0".repeat(64),
        size: 25_000_000, minShellVersion: "0.2.4", createdAt: "2026-12-18T08:00:00Z",
        url: base + "/" + version + "/bundle.tar.gz",
      }, privateKey)
      await publishIndex(target, manifest, privateKey, async (path, data) => { routes.set("/test/" + path, data) })
      const bytes = Buffer.from(JSON.stringify(manifest))
      if (version === latest) next = bytes
      else routes.set("/test/latest.json", bytes)
    }
    const result = await promisify(execFile)("cargo", [
      "test", "--locked", "--offline", "--manifest-path", "src-tauri/Cargo.toml", "--lib",
      "signed_http_roundtrip", "--", "--ignored",
    ], { env: { ...process.env, AQUILLA_TEST_TREE: installed, AQUILLA_TEST_LOCAL_FEED: base + "/latest.json",
      AQUILLA_TEST_KEY: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex") } })
    if (!result.stdout.includes("1 passed")) throw new Error("Rust roundtrip did not run")
    const objects = requests.filter(path => path.startsWith("/test/objects/"))
    const index = JSON.parse(routes.get("/test/" + latest + "/assets.json")!.toString())
    const expected = ["00-first.txt", "index.html", "01-latest.txt", "index.html", "00-first.txt", "01-latest.txt", "01-latest.txt"].map(name => {
      const hash = createHash("sha256").update(readFileSync(join(target, name))).digest("hex")
      return "/test/objects/" + index.files.find((f: { sha256: string }) => f.sha256 === hash).object
    })
    if (objects.join() !== expected.join()) throw new Error("Unexpected transfer sequence")
    // The final no-space probe fetches only the signed index. Between it and
    // initial assembly, repair may make exactly the three object requests.
    const afterUpdate = requests.slice(requests.lastIndexOf(objects[3]) + 1)
    const repairAndProbe = [...expected.slice(4), `/test/${latest}/assets.json`, `/test/${latest}/assets.sig`]
    if (afterUpdate.join() !== repairAndProbe.join()) throw new Error("Unexpected network request during repair or capacity check")
    console.log(index.files.length, "files verified. Update used 4 object requests. Offline repair passed. Network repair used 3 requests for 2 absent objects including 1 truncated retry.")
  } finally {
    server.close()
    rmSync(scratch, { recursive: true, force: true })
  }
}
void main()
