// Only disposable signing material. Never use a release credential in this test.
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { signInventory, verifyInventory } from "./desktop-installer-inventory"

const dir = mkdtempSync(join(tmpdir(), "aquilla-installer-"))
const cli = resolve("node_modules/@tauri-apps/cli/tauri.js")
const key = join(dir, "disposable")
const dist = join(dir, "dist")
const bundle = join(dir, "bundle")
const out = join(dir, "out")
try {
  for (const name of ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PATH", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"]) {
    delete process.env[name]
  }
  execFileSync(process.execPath, [cli, "signer", "generate", "--ci", "-p", "local-only", "-w", key], { stdio: "ignore" })
  process.env.TAURI_SIGNING_PRIVATE_KEY_PATH = key
  process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "local-only"
  const publicKey = readFileSync(key + ".pub", "utf8").trim()
  mkdirSync(dist)
  mkdirSync(bundle)
  writeFileSync(join(dist, "index.html"), "ui")
  const file = join(bundle, "fixture.exe")
  writeFileSync(file, "installer")
  execFileSync(process.execPath, [cli, "signer", "sign", "--app-version", "1.0.0", file], { stdio: "ignore" })
  signInventory("test", "1.0.0", publicKey, dist, bundle, out)
  delete process.env.TAURI_SIGNING_PRIVATE_KEY_PATH
  delete process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD
  const bytes = readFileSync(file)
  if (!verifyInventory(out, bytes, "1.0.0", "test", publicKey) ||
      verifyInventory(out, bytes, "1.0.1", "test", publicKey) ||
      verifyInventory(out, bytes, "1.0.0", "wrong", publicKey) ||
      verifyInventory(out, Buffer.from("other"), "1.0.0", "test", publicKey)) {
    throw new Error("Draft inventory binding failed")
  }
  const fixture = readdirSync(out).find(name => name.endsWith(".json"))!
  const result = execFileSync("cargo", ["test", "--offline", "--locked", "--manifest-path", "src-tauri/Cargo.toml",
    "--lib", "installer_roundtrip", "--", "--ignored"], { encoding: "utf8", env: { ...process.env,
      AQUILLA_INVENTORY_FIXTURE: join(out, fixture), AQUILLA_INVENTORY_PUBLIC: publicKey } })
  if (!result.includes("1 passed")) throw new Error("Installer signature rehearsal did not run")
  console.log("Installer inventory accepted only for the expected target, version, bytes and signature")
} finally {
  rmSync(dir, { recursive: true, force: true })
}
