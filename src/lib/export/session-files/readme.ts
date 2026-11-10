// AQU-2502 (Sam, Nov 9): THE SESSION FOLDER'S README, in plain words: what
// each file is, how to open it in its program, which XML track is which, and
// how far the XML's whole frames can move a clip.

import { micros, type SessionClip } from "./input"
import type { XmemlLayout } from "./xmeml"

export interface ReadmeArgs {
  /** What the export is of. */
  name: string
  /** The session files' own names, without the folder. */
  rpp: string
  xml: string
  labels: readonly string[]
  layout: XmemlLayout
}

const ms = (value: number) => `${(Math.round(value * 10) / 10).toFixed(1)} ms`

export function sessionReadme(args: ReadmeArgs): string {
  const { layout } = args
  const fps = layout.ntsc ? layout.timebase * (1000 / 1001) : layout.timebase
  const fpsText = layout.ntsc ? (Math.round(fps * 1000) / 1000).toString() : String(layout.timebase)
  const out = [
    `Session files for ${args.name}`,
    "",
    "These files open this export's recordings in a studio program, every",
    "take already on its track at the time it plays in Aquilla. They find",
    "the recordings in the folders beside this one, so keep the folders as",
    "they were unzipped. None of them holds any picture.",
    "",
    args.rpp,
    "  REAPER: File > Open project, then choose this file.",
    "  One track for each Aquilla track, every take placed to the microsecond.",
    "",
    args.xml,
    "  Adobe Premiere Pro: File > Import, then choose this file.",
    "  DaVinci Resolve: File > Import > Timeline, then choose this file.",
    "  If the program says the recordings are missing, show it where they are.",
    "  Premiere: press Locate and pick the first file it asks for, in the",
    "  folders beside this one; it looks for the others from there.",
    "  Resolve: right-click the timeline in the Media Pool, choose Relink Clips",
    "  for Selected Timeline, and pick the export's top folder.",
    "  Its tracks:",
    ...layout.tracks.map((tr, i) =>
      `    A${i + 1}  ${tr.name}${tr.name !== tr.aquillaTrack ? ` (takes that overlap others on ${tr.aquillaTrack})` : ""}`,
    ),
    `  It places clips on whole frames, ${fpsText} a second, so a clip can start up`,
    `  to ${ms(500 / fps)} (half a frame) from its true time, and up to the last`,
    `  ${ms(1000 / fps)} (one frame) of a clip can be cut.`,
  ]
  const fileName = (c: SessionClip) => `    ${c.path.slice(c.path.lastIndexOf("/") + 1)}`
  const subFrame = layout.tooShort.filter((c) => micros(c.lengthSec) > 0)
  const empty = layout.tooShort.filter((c) => micros(c.lengthSec) === 0)
  if (subFrame.length > 0) {
    const n = subFrame.length
    out.push(
      `  Not in it: ${n} ${n === 1 ? "clip" : "clips"} shorter than one frame, which the XML cannot place`,
      `  (${n === 1 ? "it is" : "they are"} in the REAPER project):`,
      ...subFrame.map(fileName),
    )
  }
  if (empty.length > 0) {
    const n = empty.length
    out.push(`  Not in it, or in the REAPER project: ${n} ${n === 1 ? "clip" : "clips"} with no length:`, ...empty.map(fileName))
  }
  out.push(
    "",
    ...args.labels,
    "  Audacity: File > Import > Labels, once for each file. A label for every",
    "  take at its time, named by its line, its character and its reference.",
    "  Labels place no audio: bring the recordings in with File > Import > Audio.",
    "",
    "Every recording already holds its own volume and fades; none of these",
    "files adds any.",
  )
  return out.join("\n") + "\n"
}
