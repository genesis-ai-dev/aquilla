// AQU-2837: the film's volume on iPhone and iPad.
//
// iOS ignores `HTMLMediaElement.volume`: the slider on the film's row moved,
// and the film played on at the device's volume (only −∞ worked, because that
// mutes). Two ways out, tried in this order:
//
//   1. The film's sound goes through the mixer (`mixElement`) on its source
//      stage, where the row's level already lives, and the bar's volume rides
//      the clip's gain. That works where the element's sound can be read: a
//      film streamed through hls.js plays from a `blob:` address, which is.
//   2. Otherwise (iOS's own player on an iPhone, or a server that doesn't let
//      the page read the film's sound) the row shows only Mute, with an (i)
//      that says why. Mute always works: iOS honours `muted`.
//
// A computer honours `volume`, so nothing changes there.

import { useSyncExternalStore } from "react"

const checked = new WeakMap<object, boolean>()

/** Does this element ignore `volume`? Set 0.5, read it back, put it back.
 *  Asked once per element. */
export function elementIgnoresVolume(el: { volume: number }): boolean {
  const known = checked.get(el)
  if (known !== undefined) return known
  const ignored = probeVolume(el)
  checked.set(el, ignored)
  return ignored
}

function probeVolume(el: { volume: number }): boolean {
  let was = 1
  try {
    was = el.volume
    el.volume = was === 0.5 ? 0.25 : 0.5
    const wanted = was === 0.5 ? 0.25 : 0.5
    return Math.abs(el.volume - wanted) > 0.01
  } catch {
    return true
  } finally {
    try {
      el.volume = was
    } catch {
      /* read-only: nothing to put back */
    }
  }
}

/** The clip gain (dB) that makes a mixed film play at `base` (0…1) under the
 *  mixer's main volume `main`. The row's own level is the source stage's. */
export function filmClipGainDb(base: number, main: number): number {
  if (!(base > 0)) return -Infinity
  // The main volume at 0 silences the whole mixer; a film then plays as loud
  // as its base allows once it is raised again.
  const ratio = base / Math.max(main, 1e-3)
  return 20 * Math.log10(ratio)
}

// Whether the film's row can offer only Mute: the film is the sound, its
// element ignores volume, and it couldn't be sent through the mixer.
let muteOnly = false
const listeners = new Set<() => void>()

export function setFilmVolumeMuteOnly(on: boolean): void {
  if (muteOnly === on) return
  muteOnly = on
  for (const l of [...listeners]) l()
}

export function filmVolumeMuteOnly(): boolean {
  return muteOnly
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

/** True while the film's row should show Mute alone (see above). */
export function useFilmVolumeMuteOnly(): boolean {
  return useSyncExternalStore(subscribe, filmVolumeMuteOnly, () => false)
}
