// AQU-2664 (board 73): what the toasts say after a run and after a clear. The
// workspace adds the Undo, which takes the whole step back.

import type { TFunction } from "@/lib/i18n/I18nProvider"
import type { ClearResult, EvenOutResult } from "./even-out"
import type { EvenOutScope } from "./even-out-scopes"

/** A loudness with a real minus ("−16"). */
export const lufsWord = (v: number) => (v < 0 ? `−${Math.abs(v)}` : `${v}`)

/** "Evened out 212 takes to −16 LUFS. 9 takes were too quiet to bring all the
 *  way up, so they may need recording again." Question 129: the +12 dB cap is
 *  normal, so this is a plain note, not a warning. */
export function ranToastText(r: EvenOutResult, t: TFunction): string {
  // Evidence 73A/B: the takes this run changed, as History counts them.
  const count = r.changed ?? r.evened
  const held = r.heldChanged ?? r.held.filter((h) => h.shortDb > 0).length
  const done = t("editor.evenOut.doneToast", { count, lufs: lufsWord(r.targetLufs) })
  const withHeld = held > 0 ? `${done} ${t("editor.evenOut.heldToast", { count: held })}` : done
  // AQU-2835: takes the connection was too slow to measure, said plainly.
  return r.tooSlow ? `${withHeld} ${tooSlowToastText(r, t)}` : withHeld
}

/** AQU-2835: "3 takes couldn’t be measured: the connection is too slow. …" */
export function tooSlowToastText(r: EvenOutResult, t: TFunction): string {
  return t("editor.evenOut.tooSlow", { count: r.tooSlow ?? 0 })
}

/** "Jesus: 93 takes no longer evened. Their own volumes and the track’s are kept." */
export function clearedToastText(r: ClearResult, scope: EvenOutScope, t: TFunction): string {
  if (scope.pick === "file") return t("editor.evenOut.clearedFile", { count: r.cleared })
  if (scope.pick === "track") return t("editor.evenOut.clearedTrack", { track: scope.names[0] ?? "", count: r.cleared })
  return t("editor.evenOut.clearedTracks", { count: r.cleared })
}
