// AQU-2811: tell the workspace when the timeline stops having a selected take
// — the user clicked off it (another line, a cue, a row), or its track was
// hidden. The Voices rail inspects the clicked clip (AQU-2577); once the clip
// is no longer selected the rail goes back to Make speech instead of showing a
// stale inspector. Fires on the transition only, never on mount.
import { useEffect, useRef } from "react"

export function useTakeDeselected(hasSelectedTake: boolean, onTakeDeselected: (() => void) | undefined): void {
  const hadRef = useRef(hasSelectedTake)
  useEffect(() => {
    const had = hadRef.current
    hadRef.current = hasSelectedTake
    if (had && !hasSelectedTake) onTakeDeselected?.()
  }, [hasSelectedTake, onTakeDeselected])
}
