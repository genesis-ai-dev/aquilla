// Proves a built desktop release is safe to offer to installed apps, before
// it becomes the "latest" release their updater reads. What it checks and why
// is in docs/DESKTOP-RELEASES.md ("What verification proves").
//
//   tsx scripts/desktop-release-verify.ts v0.2.5              all platforms' update files
//   tsx scripts/desktop-release-verify.ts v0.2.5 --launch     also install and start this OS's build
//   tsx scripts/desktop-release-verify.ts v0.2.5 --dir <dir>  use already-downloaded assets
//
// Without --dir it needs the `gh` CLI, signed in as someone who can see the
// release (a draft is invisible to everyone else).
// Exits 1 on the first group of problems, naming each one.

import { execFileSync, spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { verifyInventory } from "./desktop-installer-inventory"
import { manifestProblems, parseUpdaterManifest, retryReleaseRead, verifyUpdaterSignature, type UpdaterManifest } from "./lib/desktop-release"

const root = path.resolve(import.meta.dirname, "..")
const argv = process.argv.slice(2)
const tag = argv.find((a) => /^v\d+\.\d+\.\d+$/.test(a))
const launch = argv.includes("--launch")
const dirFlag = argv.indexOf("--dir")
if (!tag) {
  process.stderr.write("usage: desktop-release-verify.ts <vX.Y.Z> [--launch] [--dir <assets dir>]\n")
  process.exit(2)
}

/** How long a started app must stay up to count as having launched. */
const ALIVE_MS = 30_000

const log = (line: string) => process.stdout.write(`${line}\n`)
const problems: string[] = []
const fail = (line: string) => { problems.push(line); log(`FAIL  ${line}`) }
const ok = (line: string) => log(`ok    ${line}`)
const warn = (line: string) => log(`WARN  ${line}`)

function run(cmd: string, args: string[]): { status: number; out: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8" })
  return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` }
}

interface Asset { name: string; url: string; apiUrl: string }

function waitForGitHub(delay: number): Promise<void> {
  warn(`GitHub release read interrupted. Retrying in ${delay / 1000}s.`)
  return new Promise(resolve => setTimeout(resolve, delay))
}

const dir = dirFlag >= 0 ? argv[dirFlag + 1] : await retryReleaseRead(() => {
  const scratch = mkdtempSync(path.join(tmpdir(), `aquilla-${tag}-`))
  log(`downloading ${tag} to ${scratch}`)
  try {
    execFileSync("gh", ["release", "download", tag, "-D", scratch], { cwd: root, encoding: "utf8" })
    return scratch
  } catch (error) {
    // Discard only this failed attempt, never a supplied asset directory.
    rmSync(scratch, { recursive: true, force: true })
    throw error
  }
}, waitForGitHub)
// `--dir` may carry the asset list too (assets.json, as `gh release view
// --json assets` prints it): the release workflow stages a draft's files that
// way so this job needs no token that can see drafts.
const staged = path.join(dir, "assets.json")
const assets = JSON.parse(
  existsSync(staged)
    ? readFileSync(staged, "utf8")
    : await retryReleaseRead(() =>
        execFileSync("gh", ["release", "view", tag, "--json", "assets"], { cwd: root, encoding: "utf8" }),
      waitForGitHub),
) as { assets: Asset[] }

// 1. The feed carries every platform, at this version.
const manifestPath = path.join(dir, "latest.json")
if (!existsSync(manifestPath)) {
  fail("the release has no latest.json: no installed app can see it")
  process.exit(1)
}
const manifest: UpdaterManifest = parseUpdaterManifest(readFileSync(manifestPath, "utf8"))
for (const p of manifestProblems(manifest, tag)) fail(p)
if (problems.length === 0) ok(`latest.json is ${manifest.version} with every required platform`)

// 2. Every update file is signed by the key the shell trusts.
const pubkey = (JSON.parse(readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8")) as { plugins: { updater: { pubkey: string } } }).plugins.updater.pubkey
const fileFor = (key: string): string | null => {
  const entry = manifest.platforms[key]
  const asset = entry && assets.assets.find((a) => a.apiUrl === entry.url || a.url === entry.url)
  return asset ? path.join(dir, asset.name) : null
}
// An alias can carry a different signature for the same file. Verify each
// entry exactly as a client selecting that platform would.
const verified = new Set<string>()
for (const [key, entry] of Object.entries(manifest.platforms)) {
  const file = fileFor(key)
  if (!file || !existsSync(file)) { fail(`${key}: latest.json points at a file the release does not have`); continue }
  if (verifyUpdaterSignature(readFileSync(file), entry.signature, pubkey)) {
    verified.add(key)
    ok(`${key}: ${path.basename(file)} is signed by the updater key`)
  } else fail(`${key}: ${path.basename(file)} fails the updater signature check, so apps would refuse it`)
}

if (process.env.AQUILLA_REQUIRE_INSTALLER_INDEX === "on") {
  const targets: Record<string, string> = {
    "darwin-x86_64": "x86_64-apple-darwin", "darwin-aarch64": "aarch64-apple-darwin",
    "linux-x86_64": "x86_64-unknown-linux-gnu", "windows-x86_64": "x86_64-pc-windows-msvc",
  }
  for (const [platform, target] of Object.entries(targets)) {
    const file = fileFor(platform)
    if (!file || !verified.has(platform) || !verifyInventory(dir, readFileSync(file), manifest.version, target, pubkey)) {
      fail(`Missing or invalid signed inventory for ${platform}`)
    }
  }
}

// 3. This OS's build installs and starts.
async function staysUp(cmd: string, args: string[], what: string): Promise<void> {
  const home = process.env.AQUILLA_UPGRADE_HOME || mkdtempSync(path.join(tmpdir(), "aquilla-verify-home-"))
  // A fresh HOME keeps the run away from any real profile on a developer's machine.
  // xvfb-run spawns the AppImage and a display server. Give only this
  // launch a separate process group so neither can survive into the next test.
  const grouped = process.platform === "linux"
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home }
  delete env.GH_TOKEN
  delete env.GITHUB_TOKEN
  const child = spawn(cmd, args, { env, stdio: "ignore", detached: grouped })
  let exit: number | null | undefined
  let spawnError: string | undefined
  child.on("exit", (code) => { exit = code })
  child.on("error", (e) => { spawnError = e.message })
  await new Promise((r) => setTimeout(r, ALIVE_MS))
  if (spawnError) fail(`${what} could not be started: ${spawnError}`)
  else if (exit !== undefined) fail(`${what} exited with code ${exit} within ${ALIVE_MS / 1000} s of starting`)
  else ok(`${what} was still running after ${ALIVE_MS / 1000} s`)
  if (exit === undefined && child.pid) {
    if (process.platform === "win32") run("taskkill", ["/T", "/F", "/PID", String(child.pid)])
    else {
      const closed = new Promise<void>(resolve => child.once("close", () => resolve()))
      const stop = (signal: NodeJS.Signals) => {
        if (grouped) {
          try { process.kill(-child.pid!, signal) }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error }
        } else child.kill(signal)
      }
      stop("SIGTERM")
      const force = setTimeout(() => stop("SIGKILL"), 5000)
      try { await closed } finally { clearTimeout(force) }
    }
  }
}

const find = (base: string, test: (name: string) => boolean): string | null => {
  for (const name of readdirSync(base)) {
    const full = path.join(base, name)
    if (test(name)) return full
    if (statSync(full).isDirectory() && !name.endsWith(".app")) {
      const inner = find(full, test)
      if (inner) return inner
    }
  }
  return null
}

function macApp(key: string): string | null {
  const archive = fileFor(key)
  if (!archive || !existsSync(archive)) return null
  const out = mkdtempSync(path.join(tmpdir(), `aquilla-${key}-`))
  if (run("tar", ["-xzf", archive, "-C", out]).status !== 0) { fail(`${key}: the update archive does not extract`); return null }
  const app = find(out, (n) => n.endsWith(".app"))
  if (!app) { fail(`${key}: the update archive holds no .app`); return null }
  const codesign = run("codesign", ["--verify", "--deep", "--strict", app])
  if (codesign.status === 0) ok(`${key}: code signature is intact`)
  else fail(`${key}: codesign rejects the app: ${codesign.out.trim()}`)
  const gatekeeper = run("spctl", ["--assess", "--type", "execute", "-vv", app])
  if (gatekeeper.status === 0 && /Notarized Developer ID/.test(gatekeeper.out)) ok(`${key}: Gatekeeper accepts it as notarized`)
  else fail(`${key}: Gatekeeper would block the app: ${gatekeeper.out.trim()}`)
  return app
}

function checkWindowsSignature(file: string, installed = false): boolean {
  const required = process.env.AQUILLA_REQUIRE_AUTHENTICODE === "1" || dirFlag >= 0 || !/^v0\.2\.[0-5]$/.test(tag!)
  const expected = process.env.WINDOWS_SIGNING_THUMBPRINT ?? ""
  const script = [
    "$ErrorActionPreference = 'Stop'",
    // An installer may return success without replacing an existing app.
    ...(installed ? ["Write-Output (Get-Item -LiteralPath $env:AQUILLA_VERIFY_FILE).VersionInfo.ProductVersion"] : []),
    "$s = Get-AuthenticodeSignature -LiteralPath $env:AQUILLA_VERIFY_FILE",
    "Write-Output $s.Status.ToString()",
    "Write-Output $s.SignerCertificate.Thumbprint",
    "Write-Output $s.TimeStamperCertificate.Thumbprint",
  ].join("\n")
  const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", env: { ...process.env, AQUILLA_VERIFY_FILE: file },
  })
  const fields = (result.stdout ?? "").trim().split(/\r?\n/)
  if (installed && fields.shift() !== manifest.version) {
    fail("windows-x86_64: the installed executable does not match " + manifest.version)
    return false
  }
  const [status, signer, timestamp] = fields
  if (result.status === 0 && status === "Valid" && (!required ||
      (/^[a-f0-9]{40}$/i.test(expected) && signer?.toUpperCase() === expected.toUpperCase() && !!timestamp))) {
    ok("windows-x86_64: verified Authenticode for " + path.basename(file))
    return true
  }
  if (!required && result.status === 0 && status === "NotSigned") {
    warn("windows-x86_64: previously published file has no Authenticode signature")
    return true
  }
  fail("windows-x86_64: invalid signature, missing timestamp or unexpected publisher on " + path.basename(file))
  return false
}

async function launchThisOs(): Promise<void> {
  if (process.platform === "darwin") {
    const mine = process.arch === "arm64" ? "darwin-aarch64" : "darwin-x86_64"
    const other = mine === "darwin-aarch64" ? "darwin-x86_64" : "darwin-aarch64"
    macApp(other) // signatures only: this machine cannot be both architectures
    const app = macApp(mine)
    if (!app || problems.length > 0) return
    const exe = run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleExecutable", path.join(app, "Contents/Info.plist")]).out.trim()
    await staysUp(path.join(app, "Contents/MacOS", exe), [], `${mine}: the app`)
  } else if (process.platform === "win32") {
    const setup = fileFor("windows-x86_64")
    if (!setup || !existsSync(setup)) return
    if (!checkWindowsSignature(setup)) return
    const install = run(setup, ["/S"])
    if (install.status !== 0) { fail(`windows-x86_64: silent install exited ${install.status}`); return }
    const base = path.join(process.env.LOCALAPPDATA ?? "", "Aquilla")
    const exe = path.join(base, "app.exe")
    if (!existsSync(exe)) { fail(`windows-x86_64: nothing was installed under ${base}`); return }
    if (!checkWindowsSignature(exe, true)) return
    ok(`windows-x86_64: installed ${exe}`)
    await staysUp(exe, [], "windows-x86_64: the installed app")
  } else {
    const appImage = fileFor("linux-x86_64")
    if (!appImage || !existsSync(appImage)) return
    run("chmod", ["+x", appImage])
    await staysUp("xvfb-run", ["-a", appImage, "--appimage-extract-and-run"], "linux-x86_64: the AppImage")
  }
}

if (launch && problems.length === 0) await launchThisOs()

if (problems.length > 0) {
  log(`\n${tag} is NOT safe to promote: ${problems.length} problem(s).`)
  process.exit(1)
}
log(`\n${tag} passed${launch ? ` (update files for every platform; install and start on ${process.platform})` : " (update files for every platform)"}.`)
