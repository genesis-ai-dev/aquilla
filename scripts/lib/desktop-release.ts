// Pure helpers for the desktop shell release line: deciding when to cut a
// release (scripts/desktop-release-cut.ts) and proving a built release is
// complete and signed before installed apps are offered it
// (scripts/desktop-release-verify.ts). The rules are in docs/DESKTOP-RELEASES.md.

import { createHash, createPublicKey, verify } from "node:crypto"

// Only for read-only GitHub CLI calls. No retry of validation, signature,
// installation or launch failures. Never accept partial results.
export async function retryReleaseRead<T>(read: () => T, wait: (delay: number) => Promise<void>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return read()
    } catch (error) {
      if (!(error instanceof Error) || attempt >= 2) throw error
      const transient = /error connecting to api\.github\.com|connection reset by peer|i\/o timeout|TLS handshake timeout|HTTP (502|503|504)\b/i
      if (!transient.test(error.message)) throw error
      await wait(attempt === 0 ? 5_000 : 15_000)
    }
  }
}

/** The four files that carry the product version (scripts/app-version.test.ts). */
export const VERSION_FILES = [
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
  "package.json",
] as const
export type VersionFile = (typeof VERSION_FILES)[number]

/** A change under one of these paths is a change to what the shell binary does. */
export const SHELL_PATHS = ["src-tauri/"] as const

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/

export function nextPatchVersion(version: string): string {
  const m = SEMVER.exec(version)
  if (!m) throw new Error(`version '${version}' is not MAJOR.MINOR.PATCH`)
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`
}

/**
 * The next patch version nobody has taken. A backport leaves a higher version
 * tagged on a history that is not dev's (v0.2.5 beside a dev still at 0.2.4),
 * and the plain next patch is then a version users may already be running.
 * Bumping into it asks the release line to publish a version that exists, and
 * the run after it asks for yet another bump instead of tagging (AQU-2975).
 */
export function nextFreeVersion(version: string, taken: readonly string[]): string {
  const occupied = new Set(taken)
  let next = nextPatchVersion(version)
  while (occupied.has(next)) next = nextPatchVersion(next)
  return next
}

export type CutPlan =
  /** dev's version has no tag yet: tag it. Covers a bump merged by hand too. */
  | { action: "tag"; version: string; reason: string }
  /** The shell changed since the last release and nothing is in flight: open the bump. */
  | { action: "bump"; from: string; to: string; changed: string[]; reason: string }
  | { action: "none"; reason: string }

export interface CutInputs {
  /** `version` in src-tauri/tauri.conf.json at dev's head. */
  headVersion: string
  /** Versions that already have a `v*` tag, without the `v`. */
  taggedVersions: readonly string[]
  /** Paths changed between the tag of `headVersion` and dev's head; unused when that tag is missing. */
  changedSinceTag: readonly string[]
  /** A bump is already in flight: its `desktop-release/*` branch exists in this repository. */
  bumpPrOpen: boolean
  /**
   * Versions spoken for without a `v*` tag: a draft release an earlier run
   * left behind, and the `desktop-release/v*` branch of a bump in flight. They
   * are as occupied as a tag — a draft becomes a published release, and the
   * open bump's version is the one that will be tagged when it merges.
   */
  reservedVersions?: readonly string[]
}

/**
 * One release in flight at a time, in this order: an untagged version on dev
 * is a release somebody asked for, so it is tagged before anything else is
 * considered; only a shell change earns a new version.
 */
export function planCut(inputs: CutInputs): CutPlan {
  const { headVersion, taggedVersions, changedSinceTag, bumpPrOpen, reservedVersions = [] } = inputs
  if (!SEMVER.test(headVersion)) throw new Error(`version '${headVersion}' is not MAJOR.MINOR.PATCH`)
  if (!taggedVersions.includes(headVersion)) {
    return { action: "tag", version: headVersion, reason: `dev is at ${headVersion} and v${headVersion} does not exist` }
  }
  const changed = changedSinceTag.filter((p) => SHELL_PATHS.some((prefix) => p.startsWith(prefix)))
  if (changed.length === 0) {
    return { action: "none", reason: `no shell change since v${headVersion}` }
  }
  if (bumpPrOpen) {
    return { action: "none", reason: "a version bump pull request is already open" }
  }
  const to = nextFreeVersion(headVersion, [...taggedVersions, ...reservedVersions])
  const first = nextPatchVersion(headVersion)
  const last = previousPatchVersion(to)
  const skipped = to === first ? "" : `; ${first === last ? `${first} is` : `${first} to ${last} are`} already taken`
  return {
    action: "bump",
    from: headVersion,
    to,
    changed,
    reason: `${changed.length} shell file(s) changed since v${headVersion}${skipped}`,
  }
}

const previousPatchVersion = (version: string): string => {
  const m = SEMVER.exec(version)
  if (!m) throw new Error(`version '${version}' is not MAJOR.MINOR.PATCH`)
  return `${m[1]}.${m[2]}.${Number(m[3]) - 1}`
}

export interface TagGuard {
  /** The version the plan asked to tag. */
  version: string
  /** Versions that have a `v*` tag, re-read immediately before tagging. */
  taggedVersions: readonly string[]
  /** Draft releases and in-flight bumps, as in `CutInputs`. */
  reservedVersions?: readonly string[]
  /** What each version file carries at the commit about to be tagged; null when it could not be read. */
  versionCopies: Readonly<Partial<Record<VersionFile, string | null>>>
}

/**
 * Problems that must stop a tag, checked immediately before it is pushed
 * rather than when the release was planned: a tag or a draft can appear in
 * between (another run, a backport, a person), and the tag push is what
 * builds, signs and offers a shell to every installed app. Empty when tagging
 * is safe.
 */
export function tagProblems(guard: TagGuard): string[] {
  const { version, taggedVersions, reservedVersions = [], versionCopies } = guard
  if (!SEMVER.test(version)) return [`version '${version}' is not MAJOR.MINOR.PATCH: refusing to tag it`]
  const problems: string[] = []
  if (taggedVersions.includes(version)) {
    problems.push(
      `v${version} already exists: it was tagged after this run planned the release. Do not retag it — re-run desktop-release-cut, which picks the next free version.`,
    )
  }
  if (reservedVersions.includes(version)) {
    problems.push(
      `v${version} is reserved by a draft release or an open version bump: publishing it would replace a release users may already have. Resolve that draft or bump first.`,
    )
  }
  for (const file of VERSION_FILES) {
    const copy = versionCopies[file]
    if (copy === undefined || copy === null) {
      problems.push(`${file}: the version could not be read, so it cannot be shown to match v${version}`)
    } else if (copy !== version) {
      problems.push(`${file} carries ${copy}, not ${version}: the four version copies must agree before a tag`)
    }
  }
  return problems
}

/**
 * Rewrite one version file. Throws unless exactly one copy of the old version
 * was found where that file keeps it, so a format change fails the cut instead
 * of releasing a shell whose copies disagree.
 */
export function bumpVersionFile(file: VersionFile, text: string, from: string, to: string): string {
  const pattern = versionPattern(file, escapeRe(from))
  if (!pattern.test(text)) throw new Error(`${file}: version ${from} not found where it is expected`)
  return text.replace(pattern, `$1${to}$2`)
}

/**
 * The version one file carries, or null when it is not where that file keeps
 * it. Null is "unverifiable", not "fine": `tagProblems` refuses to tag on it,
 * because a copy nobody can read is a copy nobody can show to agree.
 */
export function readVersionFile(file: VersionFile, text: string): string | null {
  return versionPattern(file, '([^"\\n]+)').exec(text)?.[2] ?? null
}

/**
 * Where each file keeps the version. `value` is a pattern for the version
 * itself: an escaped literal to rewrite that one version, or a capture group
 * to read whatever is there.
 */
function versionPattern(file: VersionFile, value: string): RegExp {
  switch (file) {
    case "src-tauri/tauri.conf.json":
    case "package.json":
      return new RegExp(`^(\\s*"version":\\s*")${value}(")`, "m")
    case "src-tauri/Cargo.toml":
      return new RegExp(`^(\\[package\\][^[]*?^version\\s*=\\s*")${value}(")`, "ms")
    case "src-tauri/Cargo.lock":
      return new RegExp(`^(name = "app"\\nversion = ")${value}(")`, "m")
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// ── What a complete release looks like ──────────────────────────────────────

/**
 * Updater targets every release must carry. An installed app asks for exactly
 * one of these keys; a release that lacks one leaves that platform's users on
 * the old shell with no error anywhere (v0.2.4 was first published without
 * either macOS key, after Apple's notary service failed one build).
 */
export const REQUIRED_PLATFORMS = ["darwin-aarch64", "darwin-x86_64", "windows-x86_64", "linux-x86_64"] as const

export interface UpdaterManifest {
  version: string
  platforms: Record<string, { signature: string; url: string }>
}

export function parseUpdaterManifest(json: string): UpdaterManifest {
  const parsed: unknown = JSON.parse(json)
  const m = parsed as Partial<UpdaterManifest> | null
  if (!m || typeof m.version !== "string" || typeof m.platforms !== "object" || m.platforms === null) {
    throw new Error("latest.json has no `version` or no `platforms`")
  }
  for (const [key, p] of Object.entries(m.platforms)) {
    if (typeof p?.signature !== "string" || typeof p?.url !== "string") {
      throw new Error(`latest.json platform ${key} has no signature or url`)
    }
  }
  return m as UpdaterManifest
}

/** Problems that must stop a release from being promoted; empty when it is complete. */
export function manifestProblems(manifest: UpdaterManifest, tag: string): string[] {
  const problems: string[] = []
  const expected = tag.replace(/^v/, "")
  if (manifest.version !== expected) problems.push(`latest.json is version ${manifest.version}, the tag is ${tag}`)
  for (const key of REQUIRED_PLATFORMS) {
    if (!manifest.platforms[key]) problems.push(`latest.json has no ${key} entry: that platform would never be offered this release`)
  }
  return problems
}

// ── Updater signatures (minisign, as the Tauri updater checks them) ─────────

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex")

function minisignLines(base64Text: string, what: string): string[] {
  const lines = Buffer.from(base64Text, "base64").toString("utf8").split(/\r?\n/).filter((l) => l.length > 0)
  if (lines.length < 2 || !lines[0].startsWith("untrusted comment:")) throw new Error(`${what} is not a minisign file`)
  return lines
}

/**
 * True when `signature` (a latest.json `signature`, which is also the content
 * of the asset's `.sig` file) is a valid signature of `file` by `pubkey`
 * (`plugins.updater.pubkey` in tauri.conf.json). This is the check an
 * installed app makes before it installs an update, so a release that fails it
 * here would be refused by every app.
 */
export function verifyUpdaterSignature(file: Buffer, signature: string, pubkey: string): boolean {
  const pubLines = minisignLines(pubkey, "the updater public key")
  const pub = Buffer.from(pubLines[1], "base64")
  if (pub.length !== 42) throw new Error("the updater public key has the wrong length")
  const sigLines = minisignLines(signature, "the signature")
  const sig = Buffer.from(sigLines[1], "base64")
  if (sig.length !== 74) throw new Error("the signature has the wrong length")
  if (!sig.subarray(2, 10).equals(pub.subarray(2, 10))) return false // signed by another key

  const algorithm = sig.subarray(0, 2).toString("latin1")
  const message = algorithm === "ED" ? createHash("blake2b512").update(file).digest() : algorithm === "Ed" ? file : null
  if (!message) throw new Error(`unknown minisign algorithm '${algorithm}'`)
  const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, pub.subarray(10)]), format: "der", type: "spki" })
  if (!verify(null, message, key, sig.subarray(10))) return false

  // The trusted comment (it carries the file name) is signed too.
  const trusted = sigLines[2]?.startsWith("trusted comment: ") ? sigLines[2].slice("trusted comment: ".length) : null
  const globalSig = sigLines[3] ? Buffer.from(sigLines[3], "base64") : null
  if (trusted === null || !globalSig) return false
  return verify(null, Buffer.concat([sig.subarray(10), Buffer.from(trusted, "utf8")]), key, globalSig)
}
