import { useEffect } from "react"
import { useSyncExternalStore } from "react"
import { useT } from "@/lib/i18n/I18nProvider"
import { getUpdateVolumes } from "@/lib/offline/bundle-update"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import {
  getUpdateSpace,
  readOriginVolume,
  evaluateUpdateSpace,
  publishUpdateSpace,
  subscribeUpdateSpace,
  type UpdatePhase,
  type UpdateSpace,
  type VolumeCost,
  type VolumeReport,
} from "@/lib/offline/update-space"

/**
 * How often the readiness is re-read. This is the "resume automatically" clock
 * (AQU-2982): the user frees space in Finder or Explorer, nothing tells the app,
 * and the next check is what lets the update carry on from the progress it has
 * already verified. A minute is short enough to feel automatic and long enough
 * that an app left open overnight does not spend the night calling `statvfs`.
 */
export const UPDATE_SPACE_RECHECK_MS = 60_000

export interface UpdateSpaceOptions {
  /**
   * Per-volume byte costs of the update in flight, when they are known. With
   * none, every reported volume is still held to the write reserve — the
   * sizes an update declares are not knowable until its manifest is fetched,
   * and a volume too full for the reserve cannot safely take that fetch either.
   */
  costs?: readonly VolumeCost[]
  /** Phases already finished are not re-charged. */
  phase?: UpdatePhase
  recheckMs?: number
  /** Test seams. */
  readVolumes?: () => Promise<readonly VolumeReport[]>
  readOrigin?: (label: string) => Promise<VolumeReport | null>
}

/**
 * The one answer to "will this update fit?", kept current while the app runs.
 *
 * Mounting this takes a reading straight away and then every `recheckMs`, and
 * publishes it to the single warning in `update-space.ts` — so the banner and
 * whichever component is gating a download are reading the same state, and the
 * warning is rewritten in place instead of stacking up.
 */
export function useUpdateSpace({
  costs,
  phase = "download",
  recheckMs = UPDATE_SPACE_RECHECK_MS,
  readVolumes = getUpdateVolumes,
  readOrigin = readOriginVolume,
}: UpdateSpaceOptions = {}): UpdateSpace {
  const t = useT()
  const originLabel = t("error.updateSpace.originVolume")

  useEffect(() => {
    // Only the desktop shell installs anything, so only it needs the clock. A
    // browser tab left open for a week should not call `estimate()` ten
    // thousand times to gate an update that cannot happen there; it stays
    // `unchecked`, and nothing in the browser reads the readiness.
    if (!isTauriRuntime()) return
    let cancelled = false
    const read = async (): Promise<readonly VolumeReport[]> => {
      const [origin, shell] = await Promise.all([
        readOrigin(originLabel).catch(() => null),
        Promise.resolve(readVolumes()).catch(() => [] as readonly VolumeReport[]),
      ])
      return origin ? [origin, ...shell] : shell
    }
    let checking = false
    const check = () => {
      if (checking) return
      checking = true
      void (async () => {
        const volumes = await read()
        if (cancelled) return
        // With no declared sizes, charge each reported volume the write reserve
        // alone: `peakBytesByVolume` only charges a volume that carries a cost.
        const effective = costs ?? volumes.map((v) => ({ volumeId: v.id, phase: "download" as const, bytes: 0 }))
        publishUpdateSpace(evaluateUpdateSpace(effective, volumes, phase))
      })().finally(() => { checking = false })
    }
    check()
    const timer = setInterval(check, recheckMs)
    window.addEventListener("focus", check)
    return () => {
      cancelled = true
      clearInterval(timer)
      window.removeEventListener("focus", check)
    }
  }, [costs, phase, recheckMs, readVolumes, readOrigin, originLabel])

  return useSyncExternalStore(
    (notify) => subscribeUpdateSpace(() => notify()),
    getUpdateSpace,
    () => getUpdateSpace(),
  )
}

/**
 * Read the published warning without driving a readiness check. For the banner
 * and anything else that only reports: exactly one mount — `DesktopUpdatePrompt`,
 * which is also the thing gating the downloads — owns the recheck clock, so two
 * readers never mean two intervals.
 */
export function useUpdateSpaceWarning(): UpdateSpace {
  return useSyncExternalStore(
    (notify) => subscribeUpdateSpace(() => notify()),
    getUpdateSpace,
    () => getUpdateSpace(),
  )
}
