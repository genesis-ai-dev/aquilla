// Warns when this browser origin is nearly out of storage (AQU-1865), or when a
// desktop update cannot fit on one of the volumes it writes to (AQU-2982).
//
// One banner for both, because they are one sentence to the user ("free up
// space") and two banners pinned to the same edge would fight. The update
// message is the more specific of the two and names the volume and the number
// of bytes to free, so it takes the line when both apply; it is rewritten in
// place as the shortfall moves, and carries no Retry — `useUpdateSpace` rechecks
// on its own and the update resumes from the progress it has already verified.
//
// The cells cache holds itself to a byte budget and sheds snapshots rather than
// let an edit fail, so the app keeps working past this point — but it works
// slower (every file open refetches), and on a shared or nearly-full machine
// the user is the only one who can actually free the disk. Mirrors
// `PrivateModeBanner`: one line, dismissible per session — and it yields to that
// banner, since both pin themselves to the top of the viewport and a restricted
// private-browsing context is the more specific explanation for the same symptom.

import { useInstallerNotice } from "@/hooks/useInstallerSpace"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { useEffect, useState, useSyncExternalStore } from "react"
import { migrationPressure, subscribeMigrationPressure } from "@/lib/offline/migration-space"
import { HardDrive, X } from "lucide-react"
import { useStoragePressure } from "@/hooks/useStoragePressure"
import { useUpdateSpaceWarning } from "@/hooks/useUpdateSpace"
import { useOpfsAvailability } from "@/hooks/useOpfsAvailability"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useT } from "@/lib/i18n/I18nProvider"
import { formatByteLimit, useFormat } from "@/lib/i18n/format"
import { useTopBannerDrag } from "@/hooks/useMacTitlebarOverlay"
import type { UpdateSpace } from "@/lib/offline/update-space"

const DISMISS_KEY_PREFIX = "aq:storage-full-banner-dismissed:"
const memoryDismissals = new Set<string>()

function dismissalKey(username: string, createdAt: string, cause: string): string {
  return `${DISMISS_KEY_PREFIX}${username}:${createdAt}:${cause}`
}

/**
 * What this banner is currently about. AQU-2982 gave it a second, more specific
 * cause: an update that cannot fit. Dismissal is keyed on the cause and *not*
 * on the byte counts — a shortfall that moves as the user deletes things must
 * rewrite the line in place, never re-arm the banner behind it, and a volume
 * that was never the problem before is worth showing again.
 */
function updateSpaceCause(space: UpdateSpace): string | null {
  if (space.kind === "ready" || space.kind === "unchecked") return null
  return `update-space:${space.kind}:${space.volume}`
}

function readDismissed(key: string): boolean {
  if (memoryDismissals.has(key)) return true
  try {
    return window.sessionStorage.getItem(key) === "1"
  } catch {
    return false
  }
}

function writeDismissed(key: string): void {
  memoryDismissals.add(key)
  try {
    window.sessionStorage.setItem(key, "1")
  } catch {
    // A full or restricted disk is exactly the context this banner explains.
  }
}

export function StorageFullBanner() {
  const t = useT()
  const format = useFormat()
  const titlebarDrag = useTopBannerDrag()
  const nearlyFull = useStoragePressure()
  const updateSpace = useUpdateSpaceWarning()
  const opfsAvailable = useOpfsAvailability()
  const { session, loading } = useFrontierSession()
  const sessionReady = !loading && Boolean(session?.username && session?.createdAt)
  // An update that cannot fit is the more specific explanation, and the only one
  // with something for the user to act on, so it takes the line when both apply.
  const genericCause = updateSpaceCause(updateSpace) ?? (nearlyFull && opfsAvailable ? "origin-pressure" : null)
  const message =
    updateSpace.kind === "short"
      ? t("error.updateSpace.message", {
          volume: updateSpace.volume,
          // A shortfall is a quantity to go and free, so it reads like a limit:
          // whole GB above a gigabyte rather than "2,048.0 MB" (AQU-1975).
          needed: formatByteLimit(updateSpace.shortfallBytes, format.locale),
        })
      : updateSpace.kind === "unknown"
        ? t("error.updateSpace.unknownMessage", { volume: updateSpace.volume })
        : t("error.storageNearlyFull.message")
  // Dismissal is remembered by the session's key rather than as a bare boolean,
  // so switching account inside one tab re-arms the notice for the new identity
  // without an effect that re-reads storage on every render.
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)

  const migration = useSyncExternalStore(subscribeMigrationPressure, migrationPressure, () => 0)
  const installer = useInstallerNotice()
  const [shortage, setShortage] = useState<number | null>(0)
  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    const subscription = import("@tauri-apps/api/event").then(({ listen }) =>
      listen<number | null>("bundle://storage", ({ payload }) => {
        if (!disposed && (payload === null || (Number.isSafeInteger(payload) && payload >= 0))) {
          setShortage(payload)
        }
      }),
    ).catch(() => undefined)
    return () => {
      disposed = true
      void subscription.then(stop => stop?.())
    }
  }, [])

  // Installer capacity belongs to the device and can block an update even
  // before sign-in. Keep account-specific browser warnings scoped as before.
  const cause = migration !== 0 ? "migration"
    : installer ? installer.drive
    : shortage !== 0 ? "staging" : genericCause
  if (!cause || (cause === "origin-pressure" && !sessionReady)) return null
  const noticeKey = session?.username && session.createdAt
    ? dismissalKey(session.username, session.createdAt, cause)
    : DISMISS_KEY_PREFIX + "device:" + cause
  if (dismissedKey === noticeKey || readDismissed(noticeKey)) return null

  function handleDismiss() {
    writeDismissed(noticeKey)
    setDismissedKey(noticeKey)
  }

  function updateMessage() {
    if (migration === null) return t("error.updateSpace.migrationUnknown")
    if (migration > 0) return t("error.updateSpace.migration", { size: String(Math.ceil(migration / 1_000_000)) })
    if (!installer) return null
    if (installer.bytes === null) return t("error.updateSpace.installerUnknown")
    const size = String(Math.ceil(installer.bytes / 1_000_000))
    return installer.drive === "temporary"
      ? t("error.updateSpace.temporary", { size })
      : t("error.updateSpace.application", { size })
  }

  return (
    <div {...titlebarDrag} className="fixed top-0 start-0 end-0 z-40 mac-titlebar-clear flex items-center justify-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-900/40 dark:bg-amber-950/40 dark:text-amber-200">
      <HardDrive className="h-3.5 w-3.5 shrink-0" />
      <span>{migration !== 0 || installer ? updateMessage() : shortage === null
        ? t("error.updateSpace.unknown")
        : shortage > 0
          ? t("error.updateSpace.short", { size: String(Math.ceil(shortage / 1_000_000)) })
          : message}</span>
      {migration === 0 && <button
        type="button"
        onClick={handleDismiss}
        aria-label={t("common.dismiss")}
        className="ms-1 flex h-5 w-5 items-center justify-center rounded text-amber-700/70 transition-colors hover:bg-amber-100 hover:text-amber-900 dark:text-amber-300/70 dark:hover:bg-amber-900/40 dark:hover:text-amber-100"
      >
        <X className="h-3 w-3" />
      </button>}
    </div>
  )
}
