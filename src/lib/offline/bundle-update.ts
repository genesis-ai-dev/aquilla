import { servedBuildIdentity } from "@/lib/build-identity"
// Typed wrappers for the desktop hot-bundle channel (src-tauri/src/hot_bundle/mod.rs;
// docs/superpowers/specs/2026-11-05-desktop-hot-bundle.md). Every wrapper is a
// no-op / null outside Tauri, and `@tauri-apps/api/*` is imported dynamically so
// nothing Tauri reaches the browser bundle — same convention as connectivity.ts.
import { isTauriRuntime } from "./is-tauri"
import type { VolumeReport } from "./update-space"

/** A newer web bundle the shell has downloaded, verified and staged for the next launch. */
export interface StagedBundle {
  version: string
  sha: string
}

/** Mirrors hot_bundle/mod.rs `BundleStatus`. */
export interface BundleStatus {
  version: string
  sha: string
  source: "embedded" | "downloaded"
  staged: StagedBundle | null
  lastRollback: string | null
  reportsStorageWait?: boolean
  bootProof?: { attempt: string; version: string; digest: string }
}

export interface ShellOutdatedPayload {
  minShellVersion: string
}

export interface BundleRolledBackPayload {
  version: string
}

export interface BundleEventPayloads {
  "bundle://staged": StagedBundle
  "bundle://superseded": { version: string }
  "bundle://shell-outdated": ShellOutdatedPayload
  "bundle://rolled-back": BundleRolledBackPayload
}

export type BundleEventName = keyof BundleEventPayloads

/** Idempotent: asks the shell to fetch the manifest and stage anything newer. Null = nothing new. */
export async function checkBundleUpdate(): Promise<StagedBundle | null> {
  if (!isTauriRuntime()) return null
  const { invoke } = await import("@tauri-apps/api/core")
  return (await invoke<StagedBundle | null>("check_bundle_update")) ?? null
}

/** Capture the receipt before any slow work. A cancelled document must never request a fresh one. */
interface SpaceMonitor {
  waiting(): boolean
  subscribe(listener: () => void): () => void
}

export async function bundleBooted(signal?: AbortSignal, space?: SpaceMonitor): Promise<void> {
  if (!isTauriRuntime() || signal?.aborted) return
  const { invoke } = await import("@tauri-apps/api/core")
  const status = await invoke<BundleStatus>("get_bundle_status", { forBoot: true })
  if (signal?.aborted) return
  if (!status?.version || !["downloaded", "embedded"].includes(status.source)) throw new Error("Missing launch identity")
  const proof = status.bootProof
  if (proof !== undefined && (!proof?.attempt || !proof.digest || proof.version !== status.version)) {
    throw new Error("Invalid launch receipt")
  }
  if (status.source === "downloaded") {
    const { sha } = servedBuildIdentity()
    if (!/^[a-f0-9]{7}$/.test(sha) || !status.sha.startsWith(sha)) throw new Error("Unexpected launch document")
  }
  const { verifyLocalBoot } = await import("./verify-local-boot")
  // Serialize changes so a delayed "waiting" can never supersede "ready".
  // This reports a hold, never a successful startup or permission to install.
  let reports = Promise.resolve()
  let stop: (() => void) | undefined
  if (status.reportsStorageWait && proof && space && !signal?.aborted) {
    let previous: boolean | undefined
    const report = () => {
      const waiting = space.waiting()
      if (signal?.aborted || waiting === previous) return
      previous = waiting
      reports = reports.then(async () => {
        if (!signal?.aborted) await invoke("bundle_storage_wait", { proof, waiting })
      }).catch(() => { previous = undefined })
    }
    stop = space.subscribe(report)
    signal?.addEventListener("abort", stop, { once: true })
    report()
  }
  try {
    await verifyLocalBoot()
    await reports
  } finally {
    stop?.()
    if (stop) signal?.removeEventListener("abort", stop)
  }
  if (signal?.aborted || space?.waiting()) return
  // Old shells ignore forBoot and only support the original acknowledgement.
  if (proof) await invoke("bundle_booted", { proof })
  else await invoke("bundle_booted")
  window.dispatchEvent(new Event("aquilla:bundle-confirmed"))
}

export async function getBundleStatus(): Promise<BundleStatus | null> {
  if (!isTauriRuntime()) return null
  const { invoke } = await import("@tauri-apps/api/core")
  return invoke<BundleStatus>("get_bundle_status")
}

/** The installed shell's own version, and the web bundle it is serving. */
export interface DesktopVersions {
  shell: string
  bundle: string | null
}

let desktopVersions: Promise<DesktopVersions | null> | undefined

/**
 * What the footer shows as "the version" on desktop. The web bundle is replaced
 * by hot updates and cannot know which shell it landed in, so the shell is asked
 * at run time. Neither value changes while the app is open (a staged bundle
 * applies on relaunch), so one answer is kept. Null outside Tauri or on failure.
 */
export function getDesktopVersions(): Promise<DesktopVersions | null> {
  if (!isTauriRuntime()) return Promise.resolve(null)
  desktopVersions ??= (async () => {
    try {
      const { getVersion } = await import("@tauri-apps/api/app")
      const [shell, status] = await Promise.all([getVersion(), getBundleStatus().catch(() => null)])
      return { shell, bundle: status?.version ?? null }
    } catch (error) {
      console.warn("[bundle] couldn't read the shell version", error)
      return null
    }
  })()
  return desktopVersions
}

/** Relaunches the shell; a staged bundle applies on that launch. */
export async function restartApp(): Promise<void> {
  if (!isTauriRuntime()) return
  const { invoke } = await import("@tauri-apps/api/core")
  await invoke("restart_app")
}

/**
 * Subscribes to one shell event. Returns the unsubscribe synchronously even
 * though Tauri's `listen` is async: unsubscribing before the listener lands
 * still detaches it once it does. A no-op outside Tauri.
 */
export function subscribeBundleEvent<Name extends BundleEventName>(
  name: Name,
  onEvent: (payload: BundleEventPayloads[Name]) => void,
): () => void {
  if (!isTauriRuntime()) return () => {}
  let unlisten: (() => void) | undefined
  let cancelled = false
  void import("@tauri-apps/api/event")
    .then(({ listen }) => listen<BundleEventPayloads[Name]>(name, (event) => onEvent(event.payload)))
    .then((stop) => {
      if (cancelled) stop()
      else unlisten = stop
    })
    .catch((error: unknown) => console.warn(`[bundle] couldn't listen for ${name}`, error))
  return () => {
    cancelled = true
    unlisten?.()
  }
}

/**
 * Free space on each volume an update writes to, as the shell reports it
 * (AQU-2982). `[]` outside Tauri and on any failure — including a shell that
 * predates the command, which is the usual reason it fails. An unreported
 * volume is not gated (see `update-space.ts` → `evaluateUpdateSpace`), so an
 * older shell keeps updating exactly as it did.
 *
 * The browser origin's own quota is not in here; `readOriginVolume` reads that
 * from the Storage API, on desktop and in the browser alike.
 */
export async function getUpdateVolumes(): Promise<VolumeReport[]> {
  if (!isTauriRuntime()) return []
  try {
    const { invoke } = await import("@tauri-apps/api/core")
    return (await invoke<VolumeReport[]>("update_space_report")) ?? []
  } catch {
    // Older shells do not expose this IPC command.
    return []
  }
}
