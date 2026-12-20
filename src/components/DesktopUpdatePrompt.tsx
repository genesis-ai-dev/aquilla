import { RELEASE_FALLBACK_MS } from "@/lib/release-hints"
import { useFocusPresence, useScheduledUpdateCheck } from "@/hooks/useScheduledUpdateCheck"
import { useMeteredOffers } from "@/lib/offline/metered-download"
import { useInstallerSpace } from "@/hooks/useInstallerSpace"
import type { Transition } from "@/hooks/useSafeDesktopTransition"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { notifyElevationRequired } from "@/lib/errors/elevation-required-signal"
import { toast } from "@/components/ui/toast"
import { useOfflineStore } from "@/context/OfflineStoreContext"
import { useDesktopUpdateActivity } from "@/hooks/useDesktopUpdateActivity"
import { useStagedHotBundle, type HotBundleSource } from "@/hooks/useStagedHotBundle"
import { useUpdateSpace } from "@/hooks/useUpdateSpace"
import { updatesMayProceedUnattended } from "@/lib/offline/update-space"
import { useT } from "@/lib/i18n/I18nProvider"
import { checkBundleUpdate, subscribeBundleEvent } from "@/lib/offline/bundle-update"
import { useConnectivity } from "@/lib/offline/connectivity"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { trackUpdateInput } from "@/lib/offline/update-blockers"
import { deviceReadyForUpdate } from "@/lib/offline/device-update-gate"
import { offerDesktopRefresh, watchRefreshEligibility } from "@/lib/offline/desktop-refresh"
import { OFFLINE_DATA_GENERATION, tables } from "@/lib/offline/schema"
import { hasRecoveryJournal } from "@/lib/sync/outbox-recovery"
import { getActiveOutboxOwnerVersion, retryRecoveryJournal, subscribeToOutbox } from "@/lib/sync/outbox"
import { subscribeRescuedFromOfflineQueue } from "@/lib/sync/offline-stall-rescue"
import {
  addQueues,
  EMPTY_QUEUE,
  evaluateUpdateGate,
  readOfflineQueue,
  readOutboxQueue,
  UPDATE_DRAIN_GRACE_MS,
  type OfflineQueueSnapshot,
} from "@/lib/offline/update-gate"

const UPDATE_TOAST_ID = "desktop-update"
const RECHECK_MS = 6 * 60 * 60_000

/** Mirrors app_update.rs `DownloadedUpdate`. */
export interface DownloadedUpdate {
  version: string
  notes: string | null
  checksStorage?: boolean
}

export interface DesktopUpdateCommands extends HotBundleSource {
  /** Shell (native) update: downloads it if newer. */
  download: () => Promise<DownloadedUpdate | null>
  install: (version: string) => Promise<void>
  /** `restart_app`: a staged hot bundle applies on the relaunch. */
  restart: (version: string) => Promise<void>
  /** Only provided by clients with the strict, verified shutdown path. */
  refresh?: (version: string, transition?: Transition, currentCheck?: () => boolean) => Promise<void>
}

// Keep the account check continuous across the lazy import and native preflight.
const applyUpdate: typeof import("@/lib/offline/apply-update").applyDesktopUpdate = async (...args) => {
  const owner = getActiveOutboxOwnerVersion()
  const { applyDesktopUpdate } = await import("@/lib/offline/apply-update")
  if (owner !== getActiveOutboxOwnerVersion()) throw new Error("Update deferred during account change")
  return applyDesktopUpdate(...args)
}

const tauriCommands: DesktopUpdateCommands = {
  download: async () => {
    const { invoke } = await import("@tauri-apps/api/core")
    return invoke<DownloadedUpdate | null>("download_app_update")
  },
  install: async version => applyUpdate("install_app_update", version),
  checkBundle: checkBundleUpdate,
  refresh: async (version, transition, currentCheck) => applyUpdate("refresh_bundle", version, transition, currentCheck),
  restart: async version => applyUpdate("restart_app", version),
  subscribe: subscribeBundleEvent,
}

/**
 * Two update sources share one toast and one drain gate. A native shell update
 * wins when both are pending. Reevaluate the staged web bundle on the new shell.
 */
type PendingUpdate = { kind: "shell"; version: string } | { kind: "bundle"; version: string }

type Props = {
  commands?: DesktopUpdateCommands
  recheckMs?: number
  bundleRecheckMs?: number
  graceMs?: number
  spaceRecheckMs?: number
}

/** Offers a downloaded desktop update once both offline queues have drained (see update-gate.ts). */
export function DesktopUpdatePrompt({
  commands = tauriCommands,
  recheckMs = RECHECK_MS,
  bundleRecheckMs,
  graceMs = UPDATE_DRAIN_GRACE_MS,
  spaceRecheckMs,
}: Props): null {
  const t = useT()
  useFocusPresence()
  const connected = useConnectivity()
  const { active, coordinated, metered } = useDesktopUpdateActivity()
  const { store, loading: storeLoading } = useOfflineStore()
  const [shellUpdate, setShellUpdate] = useState<DownloadedUpdate | null>(null)
  const { ready: hasSpace, check: checkSpace } = useInstallerSpace(
    shellUpdate?.checksStorage ? shellUpdate.version : undefined,
  )
  // Bumped when the shell reports it is too old for the newest bundle: re-run the shell check now.
  const [refreshable, setRefreshable] = useState<string | null>(null)
  const [shellCheckNonce, setShellCheckNonce] = useState(0)
  const [queue, setQueue] = useState<OfflineQueueSnapshot | null>(EMPTY_QUEUE)
  const [checked, setChecked] = useState<PendingUpdate | null>(null)
  // undefined = not read yet; null = unreadable.
  const [outbox, setOutbox] = useState<OfflineQueueSnapshot | null | undefined>(undefined)
  const installing = useRef(false)
  const [graceOver, setGraceOver] = useState(false)
  const [paused, setPaused] = useState<PendingUpdate | null>(null)

  const requestShellCheck = useCallback(() => setShellCheckNonce((n) => n + 1), [])
  // Recheck before unattended downloads. Each native write and migration
  // also needs its own capacity check because the available space can change.
  const space = useUpdateSpace({ recheckMs: spaceRecheckMs })
  const hasRoom = updatesMayProceedUnattended(space)
  const staged = useStagedHotBundle({
    source: commands,
    coordinated,
    online: connected,
    onShellOutdated: requestShellCheck,
    recheckMs: bundleRecheckMs ?? (coordinated ? RELEASE_FALLBACK_MS : undefined),
    paused: !active || !hasRoom,
  })
  useMeteredOffers(connected === true && metered && !shellUpdate && hasRoom)
  const update = useMemo<PendingUpdate | null>(
    () =>
      shellUpdate
        ? { kind: "shell", version: shellUpdate.version }
        : staged
          ? { kind: "bundle", version: staged.version }
          : null,
    [shellUpdate, staged],
  )

  useScheduledUpdateCheck({
    check: async () => {
      if (installing.current) return
      const found = await commands.download()
      if (found && !installing.current) setShellUpdate(old => old?.version === found.version ? old : found)
    },
    online: connected,
    lockName: "aquilla-shell-update",
    activeCheckMs: recheckMs,
    preserveInterval: !coordinated,
    enabled: isTauriRuntime() && active && hasRoom,
    restartKey: shellCheckNonce,
  })

  useEffect(() => {
    if (!store) return
    const recheck = () => {
      try { setQueue(readOfflineQueue(store)) } catch { setQueue(null) }
    }
    recheck()
    // Statuses only — all readOfflineQueue reads; whole rows would decode every payload per commit.
    const unsubscribeQueue = store.subscribe(tables.eventQueue.select("status"), recheck)
    // A row rescued to IndexedDB (or handed back) changes the count with no queue commit.
    const unsubscribeRescued = subscribeRescuedFromOfflineQueue(recheck)
    return () => {
      unsubscribeQueue()
      unsubscribeRescued()
    }
  }, [store])

  useEffect(() => {
    if (!isTauriRuntime()) return
    let latest = 0
    let owner = getActiveOutboxOwnerVersion()
    let slowRead: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    const recheck = () => {
      clearTimeout(retry)
      retry = undefined
      clearTimeout(slowRead)
      const call = ++latest
      // A blocked open may still finish. Withhold actions until it does,
      // without queuing more reads on the same unresolved connection.
      slowRead = setTimeout(() => {
        if (call === latest) setOutbox(null)
      }, 5000)
      // Invalidate the previous account's action before starting a new read.
      const current = getActiveOutboxOwnerVersion()
      if (owner !== current) {
        owner = current
        attempts = 0
        setOutbox(undefined)
        setChecked(null)
        setPaused(null)
      }
      void readOutboxQueue().then((next) => {
        if (call !== latest) return
        clearTimeout(slowRead)
        setOutbox(next)
        if (next) attempts = 0
        else {
          const delay = [10_000, 60_000, 300_000][Math.min(attempts++, 2)]
          retry = setTimeout(recheck, delay)
        }
      })
    }
    const onFocus = () => { if (retry !== undefined) recheck() }
    recheck()
    const unsubscribe = subscribeToOutbox(recheck)
    window.addEventListener("focus", onFocus)
    return () => {
      latest = -1
      clearTimeout(slowRead)
      clearTimeout(retry)
      window.removeEventListener("focus", onFocus)
      unsubscribe()
    }
  }, [])

  const total = store && queue && outbox ? addQueues(queue, outbox) : null
  const pending = (total?.count ?? 0) > 0
  useEffect(() => {
    if (!update || !pending) return
    const timer = setTimeout(() => setGraceOver(true), graceMs)
    return () => {
      clearTimeout(timer)
      // A fresh backlog after a drain gets its own full grace period.
      setGraceOver(false)
    }
  }, [update, pending, graceMs])

  const gate = storeLoading || outbox === undefined ? null : evaluateUpdateGate(total, graceOver)
  const gateKind = gate?.kind ?? "sending"
  useEffect(trackUpdateInput, [])

  useEffect(() => {
    if (update?.kind !== "bundle" || !commands.refresh) return
    return watchRefreshEligibility(update.version, OFFLINE_DATA_GENERATION, setRefreshable)
  }, [commands, update])

  useEffect(() => {
    if (!update || !store || gateKind !== "clear") return
    let stopped = false
    let notice: ReturnType<typeof setTimeout> | undefined
    const journalPresent = () => {
      try { return hasRecoveryJournal() } catch { return true }
    }
    const checkJournal = () => {
      if (!journalPresent()) {
        clearTimeout(notice)
        notice = undefined
        setPaused(null)
        return false
      }
      if (notice === undefined) notice = setTimeout(() => {
        if (stopped) return
        if (journalPresent()) setPaused(update)
        else notice = undefined
      }, graceMs)
      return true
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async () => {
      const allowed = await deviceReadyForUpdate(store)
      if (stopped) return
      setChecked(!checkJournal() && allowed ? update : null)
      timer = setTimeout(check, 5000)
    }
    void check()
    return () => { stopped = true; clearTimeout(timer); clearTimeout(notice) }
  }, [store, update, gateKind, graceMs])
  const journalWait = gateKind === "clear" && paused === update
  const retryJournal = useCallback(() => {
    void retryRecoveryJournal().catch(() => {
      // Leave the original records and the paused notice in place.
    })
  }, [])
  useEffect(() => {
    if (!journalWait) return
    const delays = [0, 30_000, 120_000, 600_000]
    const timers = delays.map(delay => setTimeout(retryJournal, delay))
    return () => timers.forEach(clearTimeout)
  }, [journalWait, retryJournal])
  const ready = checked === update && !journalWait
  const count = gate?.kind === "sending" || gate?.kind === "stuck" ? gate.count : 0
  const heldProjectId = gateKind === "stuck" ? outbox?.verificationHold?.projectId : undefined
  const refused = gate?.kind === "stuck" && gate.failed > 0

  useEffect(() => {
    if (!update || !hasSpace || gateKind === "sending" || (gateKind === "clear" && !ready && !journalWait)) {
      toast.close(UPDATE_TOAST_ID)
      return
    }
    const owner = getActiveOutboxOwnerVersion()
    const apply = async () => {
      // Blocks double-clicks; stays set on success since the app is already exiting.
      if (installing.current) return
      installing.current = true
      if (update.kind === "shell" && !await checkSpace()) {
        installing.current = false
        return
      }
      if (!await deviceReadyForUpdate(store) || owner !== getActiveOutboxOwnerVersion()) {
        installing.current = false
        setChecked(null)
        return
      }
      if (update.kind === "shell") {
        commands.install(update.version).catch((error: unknown) => {
          installing.current = false
          console.warn("[update] install failed", error)
          // Re-checking re-offers the update (re-downloading it if it went missing).
          setShellUpdate(null)
        })
        return
      }
      // The bundle stays staged, so a failed relaunch leaves the offer up to retry.
      commands.restart(update.version).catch((error: unknown) => {
        installing.current = false
        console.warn("[update] restart failed", error)
      })
    }
    const refresh = commands.refresh
    if (update.kind === "bundle" && gateKind === "clear" && ready && refresh && refreshable === update.version) {
      toast.close(UPDATE_TOAST_ID)
      return offerDesktopRefresh(update.version, async (transition, currentCheck) => {
        if (installing.current || owner !== getActiveOutboxOwnerVersion()) return
        installing.current = true
        try { await refresh(update.version, transition, currentCheck) } catch {
          installing.current = false
          setRefreshable(null)
        }
      })
    }
    // The headline stays calm in every state; the caveat is a secondary line.
    const detail =
      gateKind === "clear"
        ? journalWait ? t("workspace.update.localCheckDetail") : undefined
        : gateKind === "unknown"
          ? t("workspace.update.checkPendingDetail")
          : refused
            ? t("workspace.update.refusedDetail", { count })
            : t("workspace.update.stuckDetail", { count })
    toast.add({
      id: UPDATE_TOAST_ID,
      type: refused ? "warning" : "info",
      timeout: 0,
      title: journalWait || gateKind === "unknown" ? t("workspace.update.localCheckTitle") : t("workspace.update.readyToast", { version: update.version }),
      description: heldProjectId
        ? [detail, t("workspace.update.verificationDetail")].join(" ")
        : detail,
      data: {
        secondaryAction: journalWait ? { label: t("common.retry"), onClick: retryJournal } : heldProjectId ? {
          label: t("nav.outbox.verifyToSync"),
          onClick: () => notifyElevationRequired({ kind: "sync-token", projectId: heldProjectId }),
        } : undefined,
      },
      actionProps: gateKind === "clear" && ready ? {
        children: t("workspace.update.restartToUpdate"),
        onClick: () => { void apply() },
      } : undefined,
    })
  }, [commands, update, hasSpace, checkSpace, gateKind, count, refused, heldProjectId, t, ready, journalWait, retryJournal, store, refreshable])

  return null
}
