// AQU-2502 (Sam, Nov 9): AUDACITY LABELS for a Clips export, in Audacity's own
// label-file format (what File > Export > Labels writes and File > Import >
// Labels reads): one label a line, its start, its end and its text, separated
// by tabs, times in seconds with six decimals, UTF-8.
//
// A label track is flat, so there is one file per Aquilla track, each label a
// clip at its time on the export's clock, named by its line's number (as its
// file is: L0047, L0047p2 for a piece of a cut take), its character and its
// reference. Labels place no audio: a studio imports the recordings
// themselves and uses the labels to see, and jump to, which line is where.

import { micros, seconds, sessionTracks, singleLine, type SessionClip, type SessionInput, type SessionLine } from "./input"

function lineLabel(line: SessionLine): string {
  const number = `L${String(line.lineNumber).padStart(4, "0")}${line.piece != null ? `p${line.piece}` : ""}`
  const parts = [number, singleLine(line.character), line.reference ? singleLine(line.reference) : ""]
  return parts.filter(Boolean).join(" - ")
}

/** A clip's label: its line's number, character and reference; every line
 *  of a recording voiced together, joined with " + ". */
export function audacityLabel(clip: SessionClip): string {
  const lines = clip.lines?.length
    ? clip.lines
    : [{ lineNumber: clip.lineNumber, character: clip.character, reference: clip.reference, piece: clip.piece }]
  return lines.map(lineLabel).join(" + ")
}

/** One label track's file: a label a clip, soonest first. */
export function audacityLabels(clips: readonly SessionClip[]): string {
  return [...clips]
    .sort((a, b) => a.startSec - b.startSec)
    .map((clip) => {
      const start = micros(clip.startSec)
      return `${seconds(start, 6)}\t${seconds(start + micros(clip.lengthSec), 6)}\t${audacityLabel(clip)}\n`
    })
    .join("")
}

/** One label file per track that holds clips, in the app's order. */
export function audacityLabelTracks(input: SessionInput): { trackId: string; trackName: string; text: string }[] {
  return sessionTracks(input).map((track) => ({ trackId: track.id, trackName: track.name, text: audacityLabels(track.clips) }))
}
