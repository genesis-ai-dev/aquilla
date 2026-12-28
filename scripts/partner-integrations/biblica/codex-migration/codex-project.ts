/**
 * Reading a Codex project off disk: its notebook pairs and the InDesign
 * packages they were imported from.
 *
 * A notebook names its package (`originalName`) and records the package's
 * sha256 (`originalHash`). The name alone is not proof: two of the three
 * study-Bible projects keep, under the notebook's name, a later package than
 * the one the notebook was cut from. So an original is found by hash, in any of
 * the folders given, and a name match that hashes differently is refused
 * rather than used.
 */

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { parseCodexNotebook } from "@/lib/codex-editor/parse-codex"
import { resolveCredentialsFromEnv, type GitLabCredentials } from "@/lib/migrate/gitlab/auth"
import {
  discoverPointers,
  downloadLfsObjectBytes,
  lfsServerUrl,
  requestLfsBatch,
  type LfsPointer,
} from "@/lib/migrate/gitlab/lfs"
import type {
  CodexFilePair,
  CodexProject,
  OriginalPackage,
} from "@/partner-integrations/biblica/codex-migration/types"

function languageTags(meta: Record<string, unknown>): { source?: string; target?: string } {
  const flat = meta as { sourceLanguage?: { tag?: string }; targetLanguage?: { tag?: string } }
  let source = flat.sourceLanguage?.tag
  let target = flat.targetLanguage?.tag
  const list = (meta as { languages?: { tag?: string; projectStatus?: string }[] }).languages
  if (Array.isArray(list)) {
    for (const language of list) {
      if (language?.projectStatus === "source" && !source) source = language.tag
      if (language?.projectStatus === "target" && !target) target = language.tag
    }
  }
  return { ...(source ? { source } : {}), ...(target ? { target } : {}) }
}

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
}

/** The repository's `origin`, without any credentials written into the URL. */
function remoteUrl(dir: string): string | undefined {
  try {
    return git(dir, ["remote", "get-url", "origin"]).replace(/:\/\/[^/@]+@/, "://") || undefined
  } catch {
    return undefined
  }
}

function gitState(dir: string): CodexProject["git"] {
  try {
    const head = git(dir, ["rev-parse", "--short", "HEAD"])
    const status = git(dir, ["status", "--porcelain"])
    const remote = remoteUrl(dir)
    return { head, dirtyFiles: status ? status.split("\n").length : 0, ...(remote ? { remote } : {}) }
  } catch {
    return undefined
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value : ""
}

export function readCodexProject(dir: string): CodexProject {
  const metaPath = path.join(dir, "metadata.json")
  if (!fs.existsSync(metaPath)) throw new Error(`${dir} has no metadata.json; it is not a Codex project`)
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Record<string, unknown>
  const tags = languageTags(meta)
  const sourceDir = path.join(dir, ".project", "sourceTexts")
  const targetDir = path.join(dir, "files", "target")
  const pairs: CodexFilePair[] = []
  const sourceNames = fs.existsSync(sourceDir)
    ? fs.readdirSync(sourceDir).filter((name) => name.endsWith(".source")).sort()
    : []
  for (const sourceName of sourceNames) {
    const stem = sourceName.slice(0, -".source".length)
    const source = parseCodexNotebook(fs.readFileSync(path.join(sourceDir, sourceName), "utf8"))
    const targetPath = path.join(targetDir, `${stem}.codex`)
    const target = fs.existsSync(targetPath)
      ? parseCodexNotebook(fs.readFileSync(targetPath, "utf8"))
      : undefined
    // The target notebook is the one translators worked in, so its record of
    // the file wins where the two disagree.
    const notebook = (target ?? source).metadata as Record<string, unknown>
    const fallback = source.metadata as Record<string, unknown>
    const direction = text(notebook.textDirection) || text(fallback.textDirection)
    pairs.push({
      stem,
      source,
      ...(target ? { target } : {}),
      displayName: text(notebook.fileDisplayName) || text(fallback.fileDisplayName) || stem,
      originalName: text(notebook.originalName) || text(fallback.originalName),
      originalHash: (text(notebook.originalHash) || text(fallback.originalHash)).toLowerCase(),
      ...(direction === "rtl" || direction === "ltr" ? { textDirection: direction } : {}),
    })
  }
  const commentsPath = path.join(dir, ".project", "comments.json")
  const git = gitState(dir)
  return {
    dir,
    legacyId: text(meta.projectId) || path.basename(dir),
    name: text(meta.projectName) || path.basename(dir),
    ...(tags.source ? { sourceLanguageTag: tags.source } : {}),
    ...(tags.target ? { targetLanguageTag: tags.target } : {}),
    pairs,
    ...(fs.existsSync(commentsPath)
      ? { comments: JSON.parse(fs.readFileSync(commentsPath, "utf8")) as unknown }
      : {}),
    ...(git ? { git } : {}),
  }
}

function idmlFilesUnder(root: string): string[] {
  if (!fs.existsSync(root)) return []
  if (fs.statSync(root).isFile()) return /\.idml$/i.test(root) ? [root] : []
  const found: string[] = []
  const stack = [root]
  while (stack.length > 0) {
    const current = stack.pop()!
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== ".git" && entry.name !== "node_modules") stack.push(absolute)
      } else if (/\.idml$/i.test(entry.name)) {
        found.push(absolute)
      }
    }
  }
  return found.sort()
}

interface PackagePointer {
  readonly pointer: LfsPointer
  /** Where Codex itself keeps the downloaded bytes (git-ignored). */
  readonly filesPath: string
  readonly projectDir: string
}

/**
 * Every InDesign package under the given folders, found by content hash.
 *
 * Git does not hold the packages. A Codex repository commits a small Git LFS
 * pointer for each (`.project/attachments/pointers/originals/`) and ignores
 * the bytes (`.project/attachments/files/originals/`), which the Codex app
 * downloads when it opens the project. So a fresh `git clone` has pointers
 * and no packages. A pointer's oid is the package's sha256 — the same hash
 * the notebook records — so a package that is not on disk is fetched from
 * the repository's LFS store, checked against that hash, and kept where
 * Codex would have put it.
 */
export class OriginalPackages {
  private readonly byHash = new Map<string, string>()
  private readonly pointers = new Map<string, PackagePointer>()
  private credentials: Promise<Pick<GitLabCredentials, "gitlabToken">> | undefined
  private readonly gitlabCredentials: () => Promise<Pick<GitLabCredentials, "gitlabToken">>

  constructor(
    roots: readonly string[],
    // FRONTIER_USERNAME + FRONTIER_PASSWORD, or FRONTIER_TOKEN + GITLAB_URL:
    // the credentials the general Codex migration already uses. Asked for
    // only when a package has to be fetched.
    gitlabCredentials: () => Promise<Pick<GitLabCredentials, "gitlabToken">> = () => resolveCredentialsFromEnv(),
  ) {
    this.gitlabCredentials = gitlabCredentials
    for (const root of roots) {
      // A Codex project keeps its packages in one known folder; any other
      // folder given is searched whole.
      const attachments = path.join(root, ".project", "attachments", "files", "originals")
      for (const file of idmlFilesUnder(fs.existsSync(attachments) ? attachments : root)) {
        const hash = createHash("sha256").update(fs.readFileSync(file)).digest("hex")
        if (!this.byHash.has(hash)) this.byHash.set(hash, file)
      }
      for (const found of discoverPointers(root).pointers) {
        if (!/\/pointers\/originals\/.*\.idml$/i.test(found.relativePath)) continue
        const oid = found.pointer.oid.toLowerCase()
        if (!this.pointers.has(oid)) {
          this.pointers.set(oid, { pointer: found.pointer, filesPath: found.filesAbsPath, projectDir: root })
        }
      }
    }
  }

  /** The package with exactly this sha256, from disk or from the repository's LFS store. */
  async find(sha256: string): Promise<OriginalPackage | undefined> {
    const wanted = sha256.toLowerCase()
    const file = this.byHash.get(wanted)
    if (file) {
      const bytes = fs.readFileSync(file)
      // Re-hash the bytes actually handed back: the file may have changed
      // since the index was built, and these are the bytes that get uploaded.
      if (createHash("sha256").update(bytes).digest("hex") === wanted) {
        return { path: file, name: path.basename(file), sha256: wanted, bytes }
      }
    }
    const pointer = this.pointers.get(wanted)
    if (!pointer) return undefined
    const bytes = await this.download(pointer)
    fs.mkdirSync(path.dirname(pointer.filesPath), { recursive: true })
    fs.writeFileSync(pointer.filesPath, bytes)
    this.byHash.set(wanted, pointer.filesPath)
    return { path: pointer.filesPath, name: path.basename(pointer.filesPath), sha256: wanted, bytes }
  }

  private async download(pointer: PackagePointer): Promise<Uint8Array> {
    const remote = remoteUrl(pointer.projectDir)
    if (!remote) {
      throw new Error(`${path.basename(pointer.filesPath)} is not on disk and ${pointer.projectDir} has no git remote to fetch it from`)
    }
    this.credentials ??= this.gitlabCredentials()
    const { gitlabToken } = await this.credentials
    console.log(`  fetching ${path.basename(pointer.filesPath)} from ${remote}`)
    const [object] = await requestLfsBatch(lfsServerUrl(remote), gitlabToken, [pointer.pointer])
    if (!object) throw new Error(`The LFS store of ${remote} does not list ${pointer.pointer.oid}`)
    // Throws unless the bytes hash to the oid.
    return downloadLfsObjectBytes(object)
  }
}
