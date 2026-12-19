// The emulated desktop shell (e2e/desktop-shell/desktop-shell.js) is what lets a
// browser walk reach desktop-only screens. These tests keep it honest: it must
// know every command the real shell has, speak the IPC contract of the installed
// @tauri-apps/api, and refuse (never fake) anything with a native effect.
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { beforeEach, describe, expect, it } from "vitest"
import { isTauriRuntime } from "./is-tauri"

interface ShellCall { cmd: string; outcome: "answered" | "native" | "unknown"; detail?: string }
interface DesktopShell {
  commands: { answered: string[]; native: string[]; plugins: string[] }
  calls: ShellCall[]
  refused: () => Array<{ cmd: string; outcome: string }>
  seed: (next: Record<string, unknown>) => void
  emit: (event: string, payload: unknown) => void
}
const GLOBALS = [
  "__AQUILLA_DESKTOP_SHELL__", "__AQUILLA_DESKTOP_SHELL_SEED__", "__TAURI__", "__TAURI_INTERNALS__", "__TAURI_EVENT_PLUGIN_INTERNALS__",
] as const
type ShellWindow = { [K in (typeof GLOBALS)[number]]?: unknown }

// Resolved with path, not `new URL(…)`: happy-dom swaps the global URL class for one that
// resolves against its own page address.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
const read = (file: string) => readFileSync(path.join(root, file), "utf8")
const SHELL_PATH = "e2e/desktop-shell/desktop-shell.js"
const shellWindow = window as unknown as ShellWindow

/** Runs the script the way a page init script runs: once, before any app code. */
function installShell(seed?: Record<string, unknown>): DesktopShell {
  for (const key of GLOBALS) delete shellWindow[key]
  if (seed) shellWindow.__AQUILLA_DESKTOP_SHELL_SEED__ = seed
  vm.runInThisContext(read(SHELL_PATH), { filename: SHELL_PATH })
  return shellWindow.__AQUILLA_DESKTOP_SHELL__ as DesktopShell
}

/** Every command registered in either `generate_handler![…]` list (release and e2e builds). */
function realShellCommands(): string[] {
  const names = new Set<string>()
  for (const block of read("src-tauri/src/lib.rs").matchAll(/generate_handler!\[([^\]]*)\]/g)) {
    for (const entry of block[1].split(",")) {
      const name = entry.trim().split("::").pop()
      if (name) names.add(name)
    }
  }
  return [...names].sort()
}

describe("emulated desktop shell", () => {
  beforeEach(() => {
    for (const key of GLOBALS) delete shellWindow[key]
  })

  it("classifies every command of the real shell, and nothing the real shell has dropped", () => {
    const { answered, native } = installShell().commands
    const real = realShellCommands()
    expect(real.length).toBeGreaterThan(0)
    expect(answered.filter((cmd) => native.includes(cmd))).toEqual([])
    // A new Tauri command goes in ANSWERED (a read the page can be given a harmless
    // answer to) or NATIVE (anything with an effect outside the page) in desktop-shell.js.
    expect(real.filter((cmd) => !answered.includes(cmd) && !native.includes(cmd)), "commands desktop-shell.js has not classified").toEqual([])
    expect([...answered, ...native].filter((cmd) => !real.includes(cmd)), "commands desktop-shell.js still lists that src-tauri no longer registers").toEqual([])
  })

  it("answers reads from its seed, and refuses native and unknown commands without faking them", async () => {
    expect(isTauriRuntime()).toBe(false)
    const shell = installShell({
      online: false,
      paratext: { roots: [{ path: "/linked", source: "user" }, { path: "/found", source: "registry" }] },
    })
    expect(isTauriRuntime()).toBe(true)

    expect(await invoke("get_connectivity")).toBe(false)
    expect(await invoke("paratext_user_roots")).toEqual(["/linked"])
    expect(await invoke("paratext_discover")).toMatchObject({ projects: [], paratextRunning: false, registeredUser: null })
    shell.seed({ online: true })
    expect(await invoke("get_connectivity")).toBe(true)

    await expect(invoke("paratext_write_book", { projectPath: "/linked" })).rejects.toMatch(/needs the native desktop app/)
    await expect(invoke("command_added_by_a_pull_request")).rejects.toMatch(/not a command the emulated shell knows/)
    expect(shell.refused()).toEqual([
      { cmd: "paratext_write_book", outcome: "native" },
      { cmd: "command_added_by_a_pull_request", outcome: "unknown" },
    ])
  })

  it("keeps connection hints inside the emulated shell", async () => {
    installShell()
    expect(await invoke("set_update_limit", { limited: true })).toBeNull()
    await expect(invoke("metered_bundle", { approved: null })).rejects.toMatch(/needs the native desktop app/)
  })

  it("keeps refresh authorization inside the emulated shell", async () => {
    installShell()
    expect(await invoke("can_refresh_bundle")).toBe(false)
    await expect(invoke("refresh_bundle")).rejects.toMatch(/needs the native desktop app/)
  })

  it("keeps installer capacity inside the emulated shell", async () => {
    installShell()
    expect(await invoke("update_space_report")).toEqual([])
    await expect(invoke("check_installer_space")).rejects.toMatch(/needs the native desktop app/)
  })

  it("keeps startup and focus permissions inside the emulated shell", async () => {
    installShell()
    expect(await invoke("desktop_transition")).toBeNull()
    await expect(invoke("bundle_storage_wait")).rejects.toMatch(/needs the native desktop app/)
  })

  it("delivers shell events to @tauri-apps/api listeners until they unlisten", async () => {
    const shell = installShell()
    const seen: unknown[] = []
    const unlisten = await listen("connectivity://changed", (event) => seen.push(event.payload))
    shell.emit("connectivity://changed", { online: false })
    expect(seen).toEqual([{ online: false }])
    unlisten()
    await Promise.resolve()
    shell.emit("connectivity://changed", { online: true })
    expect(seen).toEqual([{ online: false }])
  })
})
