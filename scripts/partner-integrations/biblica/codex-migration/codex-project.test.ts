import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { OriginalPackages } from "./codex-project"

describe("the InDesign packages of a fresh Codex clone", () => {
  let dir: string | undefined

  afterEach(() => {
    vi.unstubAllGlobals()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  it("fetches a package git holds only a pointer to, refuses other bytes, and keeps the right ones", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-originals-"))
    const bytes = new TextEncoder().encode("stands in for an InDesign package")
    const oid = createHash("sha256").update(bytes).digest("hex")
    const pointers = path.join(dir, ".project", "attachments", "pointers", "originals")
    fs.mkdirSync(pointers, { recursive: true })
    fs.writeFileSync(
      path.join(pointers, "GEN-DEU.idml"),
      `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${bytes.length}\n`,
    )
    execFileSync("git", ["-C", dir, "init", "-q"])
    execFileSync("git", ["-C", dir, "remote", "add", "origin", "https://someone:secret@git.example.invalid/group/project.git"])

    const requests: string[] = []
    let served: Uint8Array = new TextEncoder().encode("a later package under the same name")
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      requests.push(`${init?.method ?? "GET"} ${String(url)}`)
      const body = String(url).endsWith("/objects/batch")
        ? { objects: [{ oid, size: bytes.length, actions: { download: { href: "https://lfs.example.invalid/object" } } }] }
        : undefined
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => body,
        arrayBuffer: async () => served.slice().buffer,
      }
    })
    const packages = new OriginalPackages([dir], async () => ({ gitlabToken: "token" }))
    const kept = path.join(dir, ".project", "attachments", "files", "originals", "GEN-DEU.idml")

    expect(await packages.find("0".repeat(64))).toBeUndefined()
    expect(requests).toEqual([])

    await expect(packages.find(oid)).rejects.toThrow(/integrity/)
    expect(fs.existsSync(kept)).toBe(false)

    served = bytes
    const found = await packages.find(oid)
    expect(found).toMatchObject({ name: "GEN-DEU.idml", sha256: oid, path: kept })
    expect(Buffer.from(found!.bytes).equals(Buffer.from(bytes))).toBe(true)
    expect(Buffer.from(fs.readFileSync(kept)).equals(Buffer.from(bytes))).toBe(true)
    // The clone's own credentials are not what the LFS request carries.
    expect(requests.at(-2)).toBe("POST https://git.example.invalid/group/project.git/info/lfs/objects/batch")

    const before = requests.length
    expect((await packages.find(oid))?.path).toBe(kept)
    expect(requests).toHaveLength(before)
  })
})
