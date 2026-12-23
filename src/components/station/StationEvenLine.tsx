// AQU-2664 (boards 72, 73): the Station's one evening-out line, under the
// transport — "≈ Evened +10.2 dB · your volume −2 dB · Clear". Evening out
// comes before the take's own volume, so "your volume" reads from the evened
// level (0 dB = as evened).
//
// Question 129 (Sam, option 1): a take too quiet to bring all the way up (the
// +12 dB cap, or its peaks) is normal, not a warning. The line reads as for any
// evened take, and a quiet note under it says so, with the why behind a (i).
//
// Clear takes off only the evening out (its own volume and fades stay), as one
// Undo step with its toast; the line then stays — "Not evened · your volume
// −2 dB · Even out again" — so it can be evened again. A take that was never
// evened while open here shows no line.

import { EqualApproximately } from "lucide-react"
import { useId, useState } from "react"
import { InfoReveal, InfoToggle, useInfoOpen } from "@/components/ui/info-tip"
import { takeDisplayName } from "@/lib/audio/take-groups"
import { useT } from "@/lib/i18n/I18nProvider"
import { raiseShortfallDb, takeGain } from "@/lib/audio/take-gain"
import { formatOwnVolume } from "@/lib/audio/track-volume"
import { formatDbValue } from "@/lib/audio/fader-scale"
import type { StationHost, StationTake } from "./station-host"

/** Whether the take open here shows the line: it is evened, or was evened
 *  while open here (so a Clear can be followed by "Even out again"). */
export function useEvenLineShown(take: StationTake, target: { cellId: string; audioId: string }): boolean {
  const g = takeGain(take.att)
  const evened = g.evened && g.measured
  const key = `${target.cellId}\u0000${target.audioId}`
  const [seenFor, setSeenFor] = useState<string | null>(evened ? key : null)
  // Adjusted while rendering: this take was evened while open here.
  if (evened && seenFor !== key) setSeenFor(key)
  return evened || seenFor === key
}

export function StationEvenLine({ host, take, target, ownDb, editable }: {
  host: StationHost
  take: StationTake
  target: { cellId: string; audioId: string }
  /** The take's own volume as the volume line shows it, dB. */
  ownDb: number
  /** May this person change the take (Clear, Even out again)? */
  editable: boolean
}) {
  const t = useT()
  const g = takeGain(take.att)
  const evened = g.evened && g.measured
  // Once evened while open here, the line stays (so a Clear can be undone by
  // evening out again); a different take starts afresh.
  const shown = useEvenLineShown(take, target)
  const [busy, setBusy] = useState(false)
  const [whyOpen, toggleWhy] = useInfoOpen()
  const whyId = useId()
  if (!shown) return null
  const shortDb = evened ? raiseShortfallDb(g) : 0

  const ref = { cellId: target.cellId, audioId: target.audioId }
  const volume = formatOwnVolume(ownDb)
  const clear = async () => {
    setBusy(true)
    try {
      if (host.clearEvenOutTake) {
        await host.clearEvenOutTake(target.cellId, target.audioId, {
          take: takeDisplayName(take.att.label, t) ?? t("audio.takesStrip.takeFallback"),
          line: host.lineName(target.cellId),
          volume,
        })
      } else await host.clearEvenOut?.([ref])
    } finally {
      setBusy(false)
    }
  }
  const again = async () => {
    setBusy(true)
    try {
      await host.evenOut?.([ref])
    } finally {
      setBusy(false)
    }
  }
  const dot = <span aria-hidden className="text-muted-foreground">·</span>
  const link = "cursor-pointer text-sky-700 underline underline-offset-2 hover:text-sky-800 disabled:cursor-default disabled:opacity-50 dark:text-sky-300"

  return (
    // In the transport's status row (evidence 72D), which brings the padding.
    <div className="text-xs">
      <div data-testid="station-even-line" className="flex flex-wrap items-center gap-1.5">
        {evened ? (
          <span
            data-testid="station-even-amount"
            className="inline-flex items-center gap-[5px] font-semibold text-sky-700 dark:text-sky-300"
          >
            <EqualApproximately aria-hidden className="size-3.5" strokeWidth={2.4} />
            {t("editor.station.evened", { db: formatDbValue(g.correctionDb) })}
          </span>
        ) : (
          <span data-testid="station-even-amount" className="inline-flex items-center gap-[5px] text-muted-foreground">
            <EqualApproximately aria-hidden className="size-3.5" strokeWidth={2.4} />
            {t("editor.station.notEvened")}
          </span>
        )}
        {dot}
        {/* AQU-2668 (board 75 H): a take shaped with points reads "your volume line". */}
        <span className="text-foreground/80">{take.att.gainPoints?.length ? t("editor.station.yourVolumeLine") : t("editor.station.yourVolume", { db: volume })}</span>
        {editable && (evened ? host.clearEvenOut || host.clearEvenOutTake : host.evenOut) ? (
          <>
            {dot}
            <button type="button" disabled={busy} className={link} onClick={() => void (evened ? clear() : again())}>
              {evened ? t("common.clear") : t("editor.station.evenAgain")}
            </button>
          </>
        ) : null}
      </div>
      {shortDb > 0 ? (
        <div data-testid="station-even-note" className="mt-1 text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            {t("editor.station.tooQuiet")}
            <InfoToggle open={whyOpen} onToggle={toggleWhy} label={t("editor.station.tooQuietWhyLabel")} controls={whyId} />
          </span>
          <InfoReveal open={whyOpen} id={whyId} testId="station-even-note-why">
            {t("editor.station.tooQuietWhy", { db: formatDbValue(shortDb).replace(/^\+/, "") })}
          </InfoReveal>
        </div>
      ) : null}
    </div>
  )
}
