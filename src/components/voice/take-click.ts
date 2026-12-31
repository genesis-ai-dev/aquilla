// What a click on a recording on the timeline opens (AQU-2697).

import { openInStation, pickWhileHidden, type StationTarget } from "@/lib/station/target"
import { STATION_PICKS } from "@/lib/station/picks"

/** The Voices rail, as the workspace drives it. */
export interface TakeClickRail {
  /** Show this take's inspector; null: no take's. */
  inspect(take: StationTarget | null): void
  clearPicked(): void
  bringForward(): void
}

export function openClickedTake(
  take: StationTarget,
  at: { openFileId: string | null; stationShowing: boolean },
  rail: TakeClickRail,
): void {
  // AQU-2577: a clicked clip is what the Voices rail is about until the user
  // goes back to the roster. A take on an audio-cue sibling is not in the open
  // file, so the rail has nothing to say about it: brought forward, it showed
  // what it was last left on, Make speech (AQU-2697).
  const railShowsIt = take.fileId === at.openFileId
  rail.inspect(railShowsIt ? take : null)
  rail.clearPicked()
  if (railShowsIt) rail.bringForward()
  if (!STATION_PICKS.wayIn.followTimelineSelection) return
  // Hidden: the Station opens on this take when it next shows (Sam, Nov 30).
  if (at.stationShowing) openInStation(take)
  else pickWhileHidden(take)
}
