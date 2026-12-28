import { useEffect, useState } from "react"
import { toast } from "@/components/ui/toast"
import { useT } from "@/lib/i18n/I18nProvider"
import { useConflictDetails, type OfflineConflict } from "@/lib/offline/conflicts"

const CONFLICT_TOAST_ID = "offline-conflicts"
/** Lines named in the toast before it switches to "and N others". */
const NAMED_CELLS = 3

/** What a dismissal covers: a line, as of its latest lost write. */
function acknowledgement(conflict: OfflineConflict): string {
  return `${conflict.key}#${conflict.eventIds.at(-1) ?? ""}`
}

/**
 * Invisible mount that surfaces one summary toast whenever offline writes
 * lose the AD-2 head CAS on reconnect (src/lib/offline/conflicts.ts). One
 * toast for the whole set, naming the first few lines so the user can find
 * them; each line also carries its own badge (ConflictIndicator) until the
 * user deals with it. Dismissing the toast only hides it — the list (which
 * survives restarts) stays, and the toast comes back for a new conflict or on the
 * next launch.
 */
export function ConflictToast(): null {
  const conflicts = useConflictDetails()
  const t = useT()
  // The conflicts standing when the user last dismissed the toast; it comes
  // back only for one that isn't among them — a new line, or another of the
  // user's writes lost on a line already shown.
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    // Counted and named: only what the user hasn't dismissed. The lines they
    // already saw keep their badges; reporting them again would bury the new
    // one ("31 couldn't sync" for one new conflict).
    const unseen = [...conflicts.values()].filter((c) => !acknowledged.has(acknowledgement(c)))
    if (unseen.length === 0) {
      toast.close(CONFLICT_TOAST_ID)
      return
    }
    // Only a line's reference means anything to a person; its id is a UUID.
    // Lines without one are counted, not named.
    const labels = unseen
      .sort((a, b) => a.at - b.at)
      .flatMap((c) => (c.label ? [c.label] : []))
      .slice(0, NAMED_CELLS)
    const named = labels.join(", ")
    const more = unseen.length - labels.length
    toast.add({
      id: CONFLICT_TOAST_ID,
      type: "warning",
      timeout: 0,
      title: t("workspace.offline.conflictToast", { count: unseen.length }),
      description:
        labels.length === 0
          ? t("workspace.offline.conflictToastCellsUnnamed")
          : more > 0
            ? t("workspace.offline.conflictToastCellsMore", { cells: named, count: more })
            : t("workspace.offline.conflictToastCells", { cells: named }),
      actionProps: {
        children: t("workspace.offline.conflictDismiss"),
        onClick: () => {
          setAcknowledged(new Set([...conflicts.values()].map(acknowledgement)))
          toast.close(CONFLICT_TOAST_ID)
        },
      },
    })
  }, [conflicts, acknowledged, t])

  return null
}
