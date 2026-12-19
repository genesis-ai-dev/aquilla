// Will this update fit? One place that knows how much room an update needs on
// each volume it writes to, whether that room is there, and the single warning
// the user sees when it is not (AQU-2982).
//
// `storage-pressure.ts` already watches the *browser origin's* quota, which is
// the volume the caches and the outbox share. An update spends a different kind
// of room, and often a different volume: the shell downloads an archive, keeps
// it while the extracted contents are written beside it, may write a platform
// installer, and a data migration needs scratch on whichever volume holds the
// data. Any one of those can be the one that runs out, so the estimate and the
// capacity are both kept *per volume* and compared volume by volume.
//
// Three rules the acceptance criteria turn on:
//
//   1. **Unknown capacity defers.** A volume we know we write to but cannot
//      size is not treated as roomy: nothing unattended runs against it.
//   2. **One warning, updated in place.** The warning is module state with
//      subscribers, like `storage-pressure.ts` — never a dialog, never a Retry
//      button. It names the volume and the additional bytes needed, and the
//      same warning is rewritten as the shortfall changes.
//   3. **Resume, don't restart.** Nothing here deletes or reclaims anything.
//      When space comes back the next readiness check simply returns `ready`
//      and the caller's idempotent check picks the verified progress back up.
//
// No React import; `useUpdateSpace` subscribes.

/**
 * Room an update must leave free on a volume after it finishes, over and above
 * what it writes. A write that lands on a volume with nothing to spare is how a
 * journal or a recovery file gets truncated, so the reserve is charged to every
 * volume the update touches, not just the one holding the download.
 */
export const UPDATE_WRITE_RESERVE_BYTES = 128 * 1024 * 1024

/** The phases of an update, in the order they spend disk. */
export const UPDATE_PHASES = ["download", "extract", "install", "migrate"] as const

export type UpdatePhase = (typeof UPDATE_PHASES)[number]

/** One volume the update writes to, as the platform reports it. */
export interface VolumeReport {
  /** Pairs a report with the costs charged to it. Stable across rechecks. */
  id: string
  /** What the warning calls this volume, already readable by a person. */
  label: string
  /** Free bytes, or `null` when the platform cannot say. */
  freeBytes: number | null
}

/** Bytes one phase of the update spends on one volume. */
export interface VolumeCost {
  volumeId: string
  phase: UpdatePhase
  bytes: number
}

export type UpdateSpace =
  /**
   * No reading has been taken yet. Deliberately *not* `ready`: the first
   * readiness check is asynchronous, and a mount that treated the gap before it
   * as roomy would start the very download the check exists to hold back.
   */
  | { kind: "unchecked" }
  | { kind: "ready" }
  /** A volume we write to whose capacity could not be read: defer. */
  | { kind: "unknown"; volume: string }
  | {
      kind: "short"
      volume: string
      /** Peak additional bytes the remaining phases need here, reserve included. */
      requiredBytes: number
      freeBytes: number
      /** What the user has to free. `requiredBytes - freeBytes`, never below 1. */
      shortfallBytes: number
    }

function phaseIndex(phase: UpdatePhase): number {
  return UPDATE_PHASES.indexOf(phase)
}

/**
 * Peak additional bytes each volume needs to get from `fromPhase` to the end.
 *
 * Costs from `fromPhase` onwards are *summed*, not maxed, because the update
 * genuinely holds them at once: the archive stays on disk until the extracted
 * contents verify against it, and an installer stays until it has run. Phases
 * already finished are dropped — that is what makes a recheck between phases
 * narrow the estimate instead of repeating it. Every volume that carries any
 * cost is also charged `UPDATE_WRITE_RESERVE_BYTES`.
 *
 * Over-estimating is the safe direction here: it warns early, and the only cost
 * of warning early is an update that waits.
 */
export function peakBytesByVolume(
  costs: readonly VolumeCost[],
  fromPhase: UpdatePhase = "download",
): Map<string, number> {
  const floor = phaseIndex(fromPhase)
  const peak = new Map<string, number>()
  for (const cost of costs) {
    if (phaseIndex(cost.phase) < floor) continue
    const bytes = Math.max(0, cost.bytes)
    peak.set(cost.volumeId, (peak.get(cost.volumeId) ?? 0) + bytes)
  }
  for (const [volumeId, bytes] of peak) peak.set(volumeId, bytes + UPDATE_WRITE_RESERVE_BYTES)
  return peak
}

/**
 * Compare the estimate against what the platform reports, volume by volume.
 *
 * A volume with **no report at all** is not gated: that is an older shell which
 * does not describe its volumes, and refusing to update it would strand it on
 * the build that cannot report. A volume that *is* reported but has no readable
 * capacity is `unknown`, and defers (rule 1).
 *
 * When more than one volume is a problem, the worst one is the warning: a known
 * shortfall beats an unknown capacity, because it tells the user what to do,
 * and the largest shortfall wins among several. Ties break on volume id so the
 * warning does not flap between two equally bad volumes.
 */
export function evaluateUpdateSpace(
  costs: readonly VolumeCost[],
  volumes: readonly VolumeReport[],
  fromPhase: UpdatePhase = "download",
): UpdateSpace {
  const peak = peakBytesByVolume(costs, fromPhase)
  const reports = new Map(volumes.map((volume) => [volume.id, volume]))
  let short: Extract<UpdateSpace, { kind: "short" }> | null = null
  let unknown: string | null = null

  for (const [volumeId, requiredBytes] of [...peak].sort((a, b) => a[0].localeCompare(b[0]))) {
    const report = reports.get(volumeId)
    if (!report) continue
    if (typeof report.freeBytes !== "number" || !Number.isFinite(report.freeBytes)) {
      unknown ??= report.label
      continue
    }
    if (report.freeBytes >= requiredBytes) continue
    const shortfallBytes = Math.max(1, Math.ceil(requiredBytes - report.freeBytes))
    if (!short || shortfallBytes > short.shortfallBytes) {
      short = { kind: "short", volume: report.label, requiredBytes, freeBytes: report.freeBytes, shortfallBytes }
    }
  }

  if (short) return short
  if (unknown !== null) return { kind: "unknown", volume: unknown }
  return { kind: "ready" }
}

/**
 * Only a clear `ready` lets an unattended download, extraction or migration run
 * — never `unchecked`, never `unknown`, never `short`.
 */
export function updatesMayProceedUnattended(space: UpdateSpace): boolean {
  return space.kind === "ready"
}

/** Same warning, same numbers — so a recheck that changed nothing notifies nobody. */
export function isSameUpdateSpace(a: UpdateSpace, b: UpdateSpace): boolean {
  if (a.kind !== b.kind) return false
  switch (a.kind) {
    case "unchecked":
    case "ready":
      return true
    case "unknown":
      return a.volume === (b as typeof a).volume
    case "short": {
      const other = b as typeof a
      return a.volume === other.volume
        && a.requiredBytes === other.requiredBytes
        && a.freeBytes === other.freeBytes
    }
  }
}

// ---------------------------------------------------------------------------
// The one warning
// ---------------------------------------------------------------------------

type Listener = (space: UpdateSpace) => void

const UNCHECKED: UpdateSpace = { kind: "unchecked" }

let _space: UpdateSpace = UNCHECKED
const listeners = new Set<Listener>()

export function getUpdateSpace(): UpdateSpace {
  return _space
}

export function subscribeUpdateSpace(fn: Listener): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/**
 * Publish the current readiness. Replaces the warning in place rather than
 * raising a second one, and a readiness identical to the one already showing is
 * dropped, so a volume that stays 230 MB short across a dozen rechecks is one
 * unchanging line and not a dozen notifications.
 */
export function publishUpdateSpace(next: UpdateSpace): void {
  if (isSameUpdateSpace(_space, next)) return
  _space = next
  for (const fn of listeners) fn(next)
}

/**
 * The readiness check a caller runs before each phase, and again on its own
 * schedule while an update waits. Reads capacity, publishes the warning, and
 * returns the readiness so the caller can decide. Never throws: a reporter that
 * fails is "nothing reported", which is the same as an older shell — the
 * alternative, treating a broken reporter as a full disk, would stop updates
 * for good on the build that broke it.
 */
export async function recheckUpdateSpace(
  readVolumes: () => Promise<readonly VolumeReport[]>,
  costs: readonly VolumeCost[],
  fromPhase: UpdatePhase = "download",
): Promise<UpdateSpace> {
  let volumes: readonly VolumeReport[] = []
  try {
    volumes = (await readVolumes()) ?? []
  } catch (error) {
    console.warn("[update] couldn't read free space", error)
  }
  const space = evaluateUpdateSpace(costs, volumes, fromPhase)
  publishUpdateSpace(space)
  return space
}

// ---------------------------------------------------------------------------
// Reporters
// ---------------------------------------------------------------------------

/** The volume id of the browser origin's own quota — OPFS, IndexedDB, caches. */
export const ORIGIN_VOLUME_ID = "origin"

/**
 * The origin's quota as a volume, or `null` when this browser has no Storage
 * API at all.
 *
 * `null` is deliberately *not* an unknown volume. A context without the API —
 * private browsing, a locked-down profile — already has `PrivateModeBanner` to
 * explain itself, and deferring every update there would pin those installs to
 * the build they are on forever. A quota the API reports but cannot make sense
 * of is a different thing: that volume is reported with a `null` capacity and
 * does defer.
 */
export async function readOriginVolume(label: string): Promise<VolumeReport | null> {
  let estimate: StorageEstimate | undefined
  try {
    if (!navigator.storage?.estimate) return null
    estimate = await navigator.storage.estimate()
  } catch {
    // Supported but unreadable is different from a missing legacy API.
    return { id: ORIGIN_VOLUME_ID, label, freeBytes: null }
  }
  const { usage, quota } = estimate ?? {}
  const readable =
    typeof usage === "number" && Number.isSafeInteger(usage) && usage >= 0
    && typeof quota === "number" && Number.isSafeInteger(quota) && quota > 0
  return {
    id: ORIGIN_VOLUME_ID,
    label,
    freeBytes: readable ? Math.max(0, quota - usage) : null,
  }
}

/** Test seam — reset back to "nothing read yet, nobody listening". */
export function __resetUpdateSpaceForTests(): void {
  _space = UNCHECKED
  listeners.clear()
}
