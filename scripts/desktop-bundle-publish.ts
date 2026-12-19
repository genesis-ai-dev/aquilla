// Publishes the built SPA as a signed desktop hot bundle to R2.
// Runs at the end of `deploy:aquilla`, after tag-release.sh, so the calver tag
// on HEAD is the bundle version. Spec: docs/superpowers/specs/2026-11-05-desktop-hot-bundle.md.
//
// AQU-2985: it packages `dist-desktop/`, the copy `desktop-dist-snapshot.mjs`
// takes of the build inside `deploy:aquilla:spa` *before* browser retention
// restores superseded chunks into `dist/` (AQU-1405). Tarring the deployed
// `dist/` shipped those historical chunks to every desktop shell — about 52 MB
// where the build is about 23 MB — and no shell can ever load one. Pass
// `--dist dist` only to archive a local build that retention never touched.
//
//   tsx scripts/desktop-bundle-publish.ts production --preflight
//   tsx scripts/desktop-bundle-publish.ts production
//   tsx scripts/desktop-bundle-publish.ts development --dry-run [--dist <dir>]
//
// Exit codes: a missing DESKTOP_BUNDLE_SIGNING_KEY is a ::warning:: and exit 0
// (the web release must not break before the key exists); every other failure
// is non-zero, a key that is set but does not parse included. `--preflight`
// asks only what can be answered before the build — does the key parse, does
// desktop-minimum-shell.json carry a shell version — and `deploy:aquilla` runs it first,
// so a bad secret stops the chain before anything reaches production rather
// than after the tag, where it left 2026.11.06.04 … 2026.11.09.01 red.

import { checkFloor, verifyDistribution } from "./lib/desktop-promotion"
import { publishIndex } from "./lib/desktop-bundle-index"
import { mkdirSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { prepare, verifyBuildSha, verifyPrepared } from "./desktop-bundle-prepare"
import {
  compareTreeToArchive,
  parseTarMembers,
  reportPathFor,
  treeSummary,
  type DesktopDistReport,
} from "./desktop-dist-snapshot.mjs"
import {
  bundleObjectKey,
  bundleUrl,
  manifestObjectKey,
  MANIFEST_SCHEMA,
  parseDesktopBundleArgs,
  pickCalverTag,
  readMinShellVersion,
  resolveSigningKey,
  sha256File,
  signManifest,
  SIGNING_KEY_ENV,
  tarArgs,
  tarListArgs,
  wranglerPutArgs,
  type ManifestFields,
} from "./lib/desktop-bundle"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const log = (message: string): void => console.log(`[desktop:bundle] ${message}`)

function fail(message: string): never {
  console.error(`[desktop:bundle] ${message}`)
  process.exit(1)
}

function git(args: string[]): string {
  const result = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" })
  if (result.status !== 0) fail(`git ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout
}

function run(command: string, args: string[], cwd: string): void {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: process.env })
  if (result.error) fail(`failed to start ${command}: ${result.error.message}`)
  if ((result.status ?? 1) !== 0) fail(`${command} ${args.join(" ")} exited ${result.status}`)
}

function capture(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: process.env })
  if (result.error) fail(`failed to start ${command}: ${result.error.message}`)
  if ((result.status ?? 1) !== 0) fail(`${command} ${args.join(" ")} exited ${result.status}: ${result.stderr}`)
  return result.stdout
}

/**
 * AQU-2985: the archive must hold the build's tree and nothing else.
 *
 * `missing` means a file the tree has never reached the archive — the failure a
 * browser check cannot see, because the SPA fallback answers a missing lazy
 * chunk's URL with index.html and status 200. `extra` means the archive picked
 * up files the build did not produce, which is what happened while the bundle
 * was tarred from the deployed `dist/` after browser retention had restored a
 * day of superseded chunks into it. Comparing member lists catches both.
 *
 * When the snapshot's report is present its file list is checked too, so a tree
 * mutated between the snapshot and the publish fails here rather than shipping.
 */
function verifyArchiveMatchesTree(tarball: string, dist: string, repoRootDir: string): void {
  const members = parseTarMembers(capture("tar", tarListArgs(tarball), repoRootDir))
  const { fileCount, bytes, files } = treeSummary(dist)

  const againstTree = compareTreeToArchive({ files, members })
  if (!againstTree.ok) {
    fail(
      `the archive does not match ${dist}: `
        + `${againstTree.missing.length} missing (${againstTree.missing.slice(0, 5).join(", ") || "none"}), `
        + `${againstTree.extra.length} unexpected (${againstTree.extra.slice(0, 5).join(", ") || "none"})`,
    )
  }

  const reportPath = reportPathFor(dist)
  if (existsSync(reportPath)) {
    let report: DesktopDistReport
    try {
      report = JSON.parse(readFileSync(reportPath, "utf8")) as DesktopDistReport
    } catch (error) {
      fail(`${reportPath} is not readable JSON: ${error instanceof Error ? error.message : String(error)}`)
    }
    const againstReport = compareTreeToArchive({ files: report.files ?? [], members })
    if (!againstReport.ok) {
      fail(
        `the archive does not match the pre-retention snapshot recorded in ${reportPath}: `
          + `${againstReport.missing.length} missing (${againstReport.missing.slice(0, 5).join(", ") || "none"}), `
          + `${againstReport.extra.length} unexpected (${againstReport.extra.slice(0, 5).join(", ") || "none"}). `
          + "Something wrote to the snapshot after it was taken.",
      )
    }
    log(`snapshot ${report.snapshot} taken at ${report.generatedAt} from ${report.source}`)
  } else {
    log(`no snapshot report beside ${dist}; checked the archive against the tree on disk only`)
  }

  log(`archive holds ${members.length} files; tree holds ${fileCount} files, ${bytes} uncompressed bytes`)
}

async function main(): Promise<void> {
  let args
  try {
    args = parseDesktopBundleArgs(process.argv.slice(2))
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
  const { env, dryRun, preflight } = args

  // The key before anything else: a secret that does not parse must stop the
  // deploy chain here, ahead of the SPA build, not after production is live.
  const signing = resolveSigningKey(process.env[SIGNING_KEY_ENV], dryRun)
  if (signing.kind === "invalid") fail(signing.error)
  if (signing.kind === "skip") {
    console.log(signing.warning)
    return
  }
  if (signing.kind === "ephemeral") {
    log(`${SIGNING_KEY_ENV} is unset; dry run signs with an EPHEMERAL key (pubkey ${signing.publicKeyHex}). No shell will accept this manifest.`)
  }
  const minShellVersion = readMinShellVersion(
    readFileSync(path.join(repoRoot, "scripts/desktop-minimum-shell.json"), "utf8"),
  )
  if (preflight) {
    const signer = signing.kind === "provided"
      ? `${SIGNING_KEY_ENV} parses as an ed25519 key`
      : "an ephemeral key signs this dry run"
    log(`preflight ok: ${signer}; minShellVersion ${minShellVersion}; nothing built or deployed`)
    return
  }

  if (env === "production" && !dryRun) {
    if (process.env.AQUILLA_DESKTOP_WATCH !== "none") {
      log("Holding the production desktop feed pending a healthy release watch")
      return
    }
    const native = await fetch("https://github.com/genesis-ai-dev/aquilla/releases/latest/download/latest.json", {
      signal: AbortSignal.timeout(30_000),
    })
    if (!native.ok) fail("Cannot confirm published native release")
    checkFloor(minShellVersion, await native.text())
  }
  const dist = path.resolve(repoRoot, args.dist)
  if (!existsSync(path.join(dist, "index.html"))) {
    fail(
      `${dist}/index.html does not exist. `
        + "`deploy:aquilla:spa` writes this snapshot with `node scripts/desktop-dist-snapshot.mjs dist dist-desktop` "
        + "before browser retention; run the SPA build and that snapshot first, or pass `--dist dist` to archive a "
        + "local build retention never touched.",
    )
  }

  const sha = git(["rev-parse", "HEAD"]).trim()
  let version = pickCalverTag(git(["tag", "--points-at", "HEAD", "--list", "20*"]))
  if (!version) {
    if (!dryRun) fail("HEAD carries no calver tag (YYYY.MM.DD.NN); run after scripts/tag-release.sh")
    version = `0000.00.00.00-dryrun-${sha.slice(0, 7)}`
    log(`HEAD carries no calver tag; dry run uses ${version}`)
  }

  const work = mkdtempSync(path.join(tmpdir(), "aquilla-desktop-bundle-"))
  try {
    const prepared = process.env.AQUILLA_RELEASE_ARCHIVE
    const retained = path.join(work, "bundle.tar.gz")
    if (!prepared && !dryRun && existsSync(path.join(dist, "asset-manifest.json"))) {
      throw new Error("Refusing to sign retained browser assets")
    }
    if (!dryRun) verifyBuildSha(dist, sha)
    const browser = path.join(repoRoot, "dist")
    if (prepared) run("tar", tarArgs(retained), browser)
    else await prepare(dist, retained)
    const tarball = prepared || retained
    verifyArchiveMatchesTree(tarball, dist, repoRoot)
    const { sha256, size } = await sha256File(tarball)
    if (prepared) {
      verifyPrepared(dist, prepared, sha256)
      const count = verifyPrepared(browser, prepared, sha256)
      log(`browser tree: ${count} files, ${statSync(retained).size} compressed bytes`)
    }

    const fields: ManifestFields = {
      schema: MANIFEST_SCHEMA,
      version,
      sha,
      url: bundleUrl(env, version),
      sha256,
      size,
      minShellVersion,
      createdAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    }
    const manifest = signManifest(fields, signing.privateKey)
    const manifestPath = path.join(work, "latest.json")
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
    log(`manifest:\n${JSON.stringify(manifest, null, 2)}`)

    if (dryRun) {
      log(`dry run: not uploading to ${bundleObjectKey(env, version)} / ${manifestObjectKey(env)}`)
      return
    }
    for (const name of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) {
      if (!process.env[name]) fail(`${name} is required to upload to R2`)
    }
    const wrangler = path.join(repoRoot, "node_modules/.bin/wrangler")
    // The bundle first, the manifest last: a manifest never points at a missing object.
    run(wrangler, wranglerPutArgs(bundleObjectKey(env, version), tarball, "application/gzip"), repoRoot)
    if (env === "production") {
      const response = await fetch(fields.url, { redirect: "error", signal: AbortSignal.timeout(120_000) })
      await verifyDistribution(response, size, sha256)
    }
    if (process.env.AQUILLA_PUBLISH_INCREMENTAL === "1") {
      // Sign only files in the already verified, locally prepared tarball.
      const clean = path.join(work, "clean")
      mkdirSync(clean)
      run("tar", ["-xzf", tarball], clean)
      const object = path.join(work, "object")
      await publishIndex(clean, manifest, signing.privateKey, async (name, data) => {
        writeFileSync(object, data)
        run(wrangler, wranglerPutArgs(`${env}/${name}`, object, "application/octet-stream"), repoRoot)
      })
    }
    run(wrangler, wranglerPutArgs(manifestObjectKey(env), manifestPath, "application/json"), repoRoot)
    log(`published ${version} to ${env}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))
