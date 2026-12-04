// Which panel the Voices rail shows (AQU-2577): the cast roster, Add a voice,
// or Make speech. A selected clip's inspector is not a view of its own: it
// shows while the workspace hands the rail a clip.

export type RailView = "cast" | "add" | "speech"

/**
 * AQU-2811: where the rail goes once the inspected clip is gone. The
 * inspector's own back arrow means "back to the roster". Any other way out —
 * the user clicked off the clip on the timeline, or the file changed under it —
 * lands on Make speech when the rail offers it, so the panel is never left
 * blank or showing a clip that is no longer selected. Add a voice, opened from
 * the inspector, stays open.
 */
export function viewAfterClipLeaves(
  current: RailView,
  opts: { byBackArrow: boolean; makeSpeechOffered: boolean },
): RailView {
  if (opts.byBackArrow) return "cast"
  if (current === "add") return "add"
  return opts.makeSpeechOffered ? "speech" : "cast"
}
