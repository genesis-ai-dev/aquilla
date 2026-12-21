import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  bumpVersionFile,
  manifestProblems,
  nextFreeVersion,
  nextPatchVersion,
  parseUpdaterManifest,
  planCut,
  readVersionFile,
  retryReleaseRead,
  REQUIRED_PLATFORMS,
  tagProblems,
  VERSION_FILES,
  verifyUpdaterSignature,
} from "./desktop-release"

const root = path.resolve(import.meta.dirname, "../..")

// A shell fix reaches users only in a new shell release: the hourly web
// updates never carry Rust code. The Paratext 10 registration fix sat merged
// and unreleased for four days because cutting a release was a thing someone
// had to remember. These rules are what now decides it.
describe("planCut", () => {
  const base = { headVersion: "0.2.4", taggedVersions: ["0.2.3", "0.2.4"], changedSinceTag: [], bumpPrOpen: false }

  it("opens a bump when the shell changed since the last release", () => {
    const plan = planCut({ ...base, changedSinceTag: ["src/App.tsx", "src-tauri/src/paratext.rs"] })
    expect(plan).toMatchObject({ action: "bump", from: "0.2.4", to: "0.2.5", changed: ["src-tauri/src/paratext.rs"] })
  })

  it("does nothing for web-only changes, which hot bundles already deliver", () => {
    expect(planCut({ ...base, changedSinceTag: ["src/App.tsx", "docs/SYNC.md", "package.json"] }).action).toBe("none")
  })

  it("tags a version on dev that has no tag, however the bump got there", () => {
    // A bump merged by hand (as 0.2.4 was) must release without a second manual step.
    const plan = planCut({ ...base, headVersion: "0.2.5", changedSinceTag: ["src-tauri/src/lib.rs"] })
    expect(plan).toMatchObject({ action: "tag", version: "0.2.5" })
  })

  it("never opens a second bump while one is waiting to merge", () => {
    const plan = planCut({ ...base, changedSinceTag: ["src-tauri/src/lib.rs"], bumpPrOpen: true })
    expect(plan.action).toBe("none")
  })

  it("refuses a version it cannot increment", () => {
    expect(() => planCut({ ...base, headVersion: "0.2.4-beta" })).toThrow(/MAJOR\.MINOR\.PATCH/)
    expect(nextPatchVersion("1.9.9")).toBe("1.9.10")
  })

  // AQU-2975. A backport tagged v0.2.5 on a history that was not dev's, so dev
  // sat at 0.2.4 with 0.2.5 already in users' hands. The plain next patch was
  // that occupied version: the cut planned to publish a shell that exists, and
  // the run after the bump merged asked for another bump instead of tagging.
  it("skips a version a backport already tagged, and the merged bump then tags once", () => {
    const backport = { ...base, taggedVersions: ["0.2.3", "0.2.4", "0.2.5"], changedSinceTag: ["src-tauri/src/lib.rs"] }
    expect(planCut(backport)).toMatchObject({ action: "bump", from: "0.2.4", to: "0.2.6" })
    expect(planCut(backport).reason).toMatch(/0\.2\.5 is already taken/)

    // Merging that bump leaves dev at 0.2.6, which has no tag: tag it, once.
    const merged = { ...backport, headVersion: "0.2.6" }
    expect(planCut(merged)).toMatchObject({ action: "tag", version: "0.2.6" })
    expect(planCut({ ...merged, taggedVersions: [...backport.taggedVersions, "0.2.6"], changedSinceTag: [] }).action).toBe("none")
  })

  it("skips a run of taken versions, whatever order they were tagged in", () => {
    const plan = planCut({
      ...base,
      headVersion: "0.2.8",
      taggedVersions: ["0.2.10", "0.2.8", "0.2.9"],
      changedSinceTag: ["src-tauri/src/lib.rs"],
    })
    expect(plan).toMatchObject({ action: "bump", to: "0.2.11" })
    expect(plan.reason).toMatch(/0\.2\.9 to 0\.2\.10 are already taken/)
    expect(nextFreeVersion("1.9.9", ["1.9.10", "1.9.11"])).toBe("1.9.12")
    expect(nextFreeVersion("1.9.9", [])).toBe("1.9.10")
  })

  it("treats a draft release and an in-flight bump as taken, not free", () => {
    // A draft is a release that is already reserved; tagging over it would
    // replace what the earlier run is about to publish.
    const plan = planCut({ ...base, changedSinceTag: ["src-tauri/src/lib.rs"], reservedVersions: ["0.2.5", "v0.2.6"] })
    expect(plan).toMatchObject({ action: "bump", to: "0.2.6" })
    expect(planCut({ ...base, changedSinceTag: ["src-tauri/src/lib.rs"], reservedVersions: ["0.2.5", "0.2.6"] })).toMatchObject({ to: "0.2.7" })
  })
})

// The plan can be an hour old when the tag is pushed: the bump's checks take
// that long, and a backport, another run or a person can take the version in
// between. The tag push is what builds, signs and offers a shell to every
// installed app, so it is re-checked against freshly fetched tags (AQU-2975).
describe("tagProblems", () => {
  const copies = Object.fromEntries(VERSION_FILES.map((f) => [f, "0.2.6"]))
  const base = { version: "0.2.6", taggedVersions: ["0.2.4", "0.2.5"], versionCopies: copies }

  it("passes a free version whose four copies all agree", () => {
    expect(tagProblems(base)).toEqual([])
  })

  it("refuses a version tagged after the plan was made, and says what to do", () => {
    const problems = tagProblems({ ...base, taggedVersions: ["0.2.4", "0.2.5", "0.2.6"] })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/v0\.2\.6 already exists/)
    expect(problems[0]).toMatch(/re-run desktop-release-cut/)
  })

  it("refuses a version a draft release or an open bump has reserved", () => {
    expect(tagProblems({ ...base, reservedVersions: ["0.2.6"] })[0]).toMatch(/reserved by a draft release or an open version bump/)
  })

  it("refuses when a version copy disagrees or cannot be read", () => {
    expect(tagProblems({ ...base, versionCopies: { ...copies, "src-tauri/Cargo.toml": "0.2.5" } })[0]).toMatch(
      /Cargo\.toml carries 0\.2\.5, not 0\.2\.6/,
    )
    expect(tagProblems({ ...base, versionCopies: { ...copies, "src-tauri/Cargo.lock": null } })[0]).toMatch(/could not be read/)
    expect(tagProblems({ ...base, versionCopies: {} })).toHaveLength(VERSION_FILES.length)
  })

  it("refuses a version it cannot even parse, without reporting anything else", () => {
    expect(tagProblems({ ...base, version: "0.2.6-rc1" })).toEqual([expect.stringMatching(/not MAJOR\.MINOR\.PATCH/)])
  })
})

// scripts/app-version.test.ts fails CI when the copies disagree; the bump has
// to move all of them, in the repo's real files, or its own PR goes red.
describe("bumpVersionFile", () => {
  it("moves every version copy in the real files and nothing else", () => {
    const shell = (JSON.parse(readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8")) as { version: string }).version
    const next = nextPatchVersion(shell)
    for (const file of VERSION_FILES) {
      const before = readFileSync(path.join(root, file), "utf8")
      const after = bumpVersionFile(file, before, shell, next)
      const changed = before.split("\n").filter((line, i) => line !== after.split("\n")[i])
      expect(changed, file).toHaveLength(1)
      expect(after, file).toContain(next)
    }
  })

  it("fails instead of leaving a copy behind when a file no longer holds the version", () => {
    expect(() => bumpVersionFile("src-tauri/Cargo.toml", '[package]\nname = "app"\nversion = "9.9.9"\n', "0.2.4", "0.2.5")).toThrow(/not found/)
  })

  // tagProblems compares the four copies through this reader, so what it reads
  // out of the repo's real files is what decides whether a tag is allowed.
  it("reads back the version every file actually carries", () => {
    const shell = (JSON.parse(readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8")) as { version: string }).version
    for (const file of VERSION_FILES) {
      expect(readVersionFile(file, readFileSync(path.join(root, file), "utf8")), file).toBe(shell)
    }
    const next = nextPatchVersion(shell)
    for (const file of VERSION_FILES) {
      const bumped = bumpVersionFile(file, readFileSync(path.join(root, file), "utf8"), shell, next)
      expect(readVersionFile(file, bumped), file).toBe(next)
    }
  })

  it("reads null rather than a wrong version when a file no longer holds one", () => {
    expect(readVersionFile("src-tauri/Cargo.lock", 'name = "other"\nversion = "0.2.4"\n')).toBeNull()
  })

  it("leaves a dependency that happens to share the version alone", () => {
    const lock = 'name = "other"\nversion = "0.2.4"\n\n[[package]]\nname = "app"\nversion = "0.2.4"\n'
    expect(bumpVersionFile("src-tauri/Cargo.lock", lock, "0.2.4", "0.2.5")).toBe(
      'name = "other"\nversion = "0.2.4"\n\n[[package]]\nname = "app"\nversion = "0.2.5"\n',
    )
  })
})

// An installed app asks the update feed for its own platform key. A feed
// without that key is not an error to the app: it just never updates.
describe("manifestProblems", () => {
  const entry = { signature: "s", url: "u" }
  const full = { version: "0.2.5", platforms: Object.fromEntries(REQUIRED_PLATFORMS.map((k) => [k, entry])) }

  it("passes a release that carries every platform at the tagged version", () => {
    expect(manifestProblems(full, "v0.2.5")).toEqual([])
  })

  it("names each platform a partial release would strand", () => {
    // What v0.2.4 looked like after the Intel macOS build failed notarization.
    const { "darwin-aarch64": _a, "darwin-x86_64": _b, ...rest } = full.platforms
    const problems = manifestProblems({ ...full, platforms: rest }, "v0.2.5")
    expect(problems).toHaveLength(2)
    expect(problems.join("\n")).toMatch(/darwin-aarch64[\s\S]*darwin-x86_64/)
  })

  it("rejects a feed left over from another version", () => {
    expect(manifestProblems(full, "v0.2.6")[0]).toMatch(/0\.2\.5.*v0\.2\.6/)
  })

  it("rejects a feed that is not an updater manifest", () => {
    expect(() => parseUpdaterManifest('{"version":"0.2.5"}')).toThrow(/platforms/)
    expect(() => parseUpdaterManifest('{"version":"0.2.5","platforms":{"linux-x86_64":{"url":"u"}}}')).toThrow(/signature/)
  })
})

// The app installs an update only if this signature check passes, so a release
// whose files fail it would be downloaded and refused by every user.
describe("verifyUpdaterSignature", () => {
  const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64")
  const keyId = Buffer.from("0102030405060708", "hex")

  function minisignKey() {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519")
    const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32)
    const pubkey = b64(`untrusted comment: minisign public key\n${Buffer.concat([Buffer.from("Ed"), keyId, raw]).toString("base64")}\n`)
    return { pubkey, privateKey }
  }

  function minisign(file: Buffer, privateKey: KeyObject, comment = "timestamp:1\tfile:Aquilla.app.tar.gz", prehashed = true): string {
    const sig = sign(null, prehashed ? createHash("blake2b512").update(file).digest() : file, privateKey)
    const global = sign(null, Buffer.concat([sig, Buffer.from(comment, "utf8")]), privateKey)
    const line = Buffer.concat([Buffer.from(prehashed ? "ED" : "Ed"), keyId, sig]).toString("base64")
    return b64(`untrusted comment: signature from tauri secret key\n${line}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`)
  }

  const file = Buffer.from("the bytes of an update archive")

  it("accepts a file signed by the release key, in both minisign modes", () => {
    const { pubkey, privateKey } = minisignKey()
    expect(verifyUpdaterSignature(file, minisign(file, privateKey), pubkey)).toBe(true)
    expect(verifyUpdaterSignature(file, minisign(file, privateKey, "c", false), pubkey)).toBe(true)
  })

  it("rejects a file that changed after it was signed", () => {
    const { pubkey, privateKey } = minisignKey()
    const signature = minisign(file, privateKey)
    expect(verifyUpdaterSignature(Buffer.from("the bytes of an update archivE"), signature, pubkey)).toBe(false)
  })

  it("rejects a signature made with any other key", () => {
    const signature = minisign(file, minisignKey().privateKey)
    expect(verifyUpdaterSignature(file, signature, minisignKey().pubkey)).toBe(false)
  })

  it("rejects a signature whose trusted comment was swapped", () => {
    const { pubkey, privateKey } = minisignKey()
    const lines = Buffer.from(minisign(file, privateKey), "base64").toString("utf8").split("\n")
    lines[2] = "trusted comment: timestamp:1\tfile:something-else.tar.gz"
    expect(verifyUpdaterSignature(file, b64(lines.join("\n")), pubkey)).toBe(false)
  })

  it("checks every platform alias and the signed inventories in the staged draft", () => {
    // Run the real draft verifier with its own config, without a token or a launch.
    const dir = mkdtempSync(path.join(tmpdir(), "aquilla-draft-"))
    try {
      const { pubkey, privateKey } = minisignKey()
      const write = (name: string, value: unknown) => writeFileSync(path.join(dir, name), JSON.stringify(value))
      mkdirSync(path.join(dir, "scripts/lib"), { recursive: true })
      mkdirSync(path.join(dir, "src-tauri"))
      for (const script of ["desktop-release-verify.ts", "desktop-installer-inventory.ts", "lib/desktop-release.ts"]) {
        copyFileSync(path.join(root, "scripts", script), path.join(dir, "scripts", script))
      }
      write("package.json", { type: "module" })
      write("src-tauri/tauri.conf.json", { plugins: { updater: { pubkey } } })
      const assets = REQUIRED_PLATFORMS.map(name => ({ name, url: "https://example.test/" + name }))
      write("assets.json", { assets })
      const platforms = Object.fromEntries(assets.map(({ name, url }) => {
        const bytes = Buffer.from(name)
        writeFileSync(path.join(dir, name), bytes)
        return [name, { url, signature: minisign(bytes, privateKey) }]
      }))
      const check = (inventory = "off") => {
        write("latest.json", { version: "1.0.0", platforms })
        return spawnSync(process.execPath, ["--import", "tsx", path.join(dir, "scripts/desktop-release-verify.ts"),
          "v1.0.0", "--dir", dir], { cwd: root, encoding: "utf8", env: { ...process.env, AQUILLA_REQUIRE_INSTALLER_INDEX: inventory } })
      }
      platforms["windows-x86_64-nsis"] = { ...platforms["windows-x86_64"] }
      const valid = check()
      expect(valid.status, valid.stderr).toBe(0)
      platforms["windows-x86_64-nsis"].signature = platforms["linux-x86_64"].signature
      const invalid = check()
      expect(invalid.status, invalid.stdout).toBe(1)
      expect(invalid.stdout).toContain("FAIL  windows-x86_64-nsis")
      delete platforms["windows-x86_64-nsis"]
      expect(check("on").status).toBe(1)
      const targets = {
        "darwin-aarch64": "aarch64-apple-darwin", "darwin-x86_64": "x86_64-apple-darwin",
        "linux-x86_64": "x86_64-unknown-linux-gnu", "windows-x86_64": "x86_64-pc-windows-msvc",
      }
      const publish = (name: string, target: string, extra = {}, padding = "") => {
        const installer = createHash("sha256").update(name).digest("hex")
        const inventory = { schema: "aquilla-installer-v1", version: "1.0.0", installer, target, hashes: ["a".repeat(64)], ...extra }
        const filename = "inventory-" + installer + ".json"
        write(filename, inventory)
        writeFileSync(path.join(dir, filename + ".sig"), minisign(Buffer.from(JSON.stringify(inventory)), privateKey) + padding)
      }
      for (const [name, target] of Object.entries(targets)) publish(name, target)
      const complete = check("on")
      expect(complete.status, complete.stderr + complete.stdout).toBe(0)
      publish("linux-x86_64", targets["windows-x86_64"])
      expect(check("on").status).toBe(1)
      publish("linux-x86_64", targets["linux-x86_64"], {}, " ".repeat(4096))
      expect(check("on").status).toBe(1)
      // Rust refuses unknown fields, even in a correctly signed inventory.
      publish("linux-x86_64", targets["linux-x86_64"], { unexpected: true })
      expect(check("on").status).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("reads the public key the shell is built with", () => {
    const conf = JSON.parse(readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8")) as { plugins: { updater: { pubkey: string } } }
    // Not signed by it, but the key must parse: a malformed key would throw here.
    expect(verifyUpdaterSignature(file, minisign(file, minisignKey().privateKey), conf.plugins.updater.pubkey)).toBe(false)
  })
})

describe("release download recovery", () => {
  it("retries the GitHub connection error seen on both Mac runners", async () => {
    const delays: number[] = []
    const value = await retryReleaseRead(() => {
      if (delays.length < 2) throw new Error("error connecting to api.github.com")
      return "complete"
    }, async delay => { delays.push(delay) })
    expect(value).toBe("complete")
    expect(delays).toEqual([5000, 15000])
  })

  it.each([["HTTP 503", 3], ["HTTP 403", 1], ["bad signature", 1], ["release not found", 1]] as const)(
    "fails closed after %s", async (message, attempts) => {
      let calls = 0
      await expect(retryReleaseRead(() => {
        calls++
        throw new Error(message)
      }, async () => {})).rejects.toThrow(message)
      expect(calls).toBe(attempts)
    },
  )
})
