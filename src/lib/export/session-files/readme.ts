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
  /** AQU-2502 (review finding 3, Nov 9): where the recordings are in this
   *  zip: the track folders at its top, in the app's track order; none when
   *  they sit loose at the top (one track). */
  folders: readonly string[]
}

const ms = (value: number) => `${(Math.round(value * 10) / 10).toFixed(1)} ms`

export function sessionReadme(args: ReadmeArgs): string {
  const { layout } = args
  const loose = args.folders.length === 0
  const fps = layout.ntsc ? layout.timebase * (1000 / 1001) : layout.timebase
  const fpsText = layout.ntsc ? (Math.round(fps * 1000) / 1000).toString() : String(layout.timebase)
  const out = [
    `Session files for ${args.name}`,
    "",
    "These files open this export's recordings in a studio program. REAPER,",
    "Premiere Pro and DaVinci Resolve put every take on its track at the time",
    "it plays in Aquilla; Audacity gets a label for each take to place it by.",
    "None of them holds any picture.",
    "",
    ...(loose
      ? [
          "The recordings are at the top of the export, beside this folder. Keep the",
          "export's files where they were unzipped: the session files find them there.",
        ]
      : [
          "The recordings are in the track folders at the top of the export, beside",
          "this folder:",
          ...args.folders.map((f) => `  ${f}`),
          "Keep the folders as they were unzipped: the session files find them there.",
        ]),
    "",
    args.rpp,
    "  REAPER: File > Open project, then choose this file.",
    "  One track for each Aquilla track, every take placed to the microsecond.",
    "",
    args.xml,
    "  Adobe Premiere Pro: File > Import, then choose this file.",
    "  DaVinci Resolve: File > Import > Timeline, then choose this file.",
    "  If the program says the recordings are missing, show it where they are.",
    ...(loose
      ? ["  Premiere: press Locate and pick the first file it asks for, at the top", "  of the export; it looks for the others from there."]
      : ["  Premiere: press Locate and pick the first file it asks for, in its track", "  folder at the top of the export; it looks for the others from there."]),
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
    "  Labels place no audio. File > Import > Audio brings each recording in on",
    "  a track of its own, starting at 0:00: drag each one to the start of its",
    "  label.",
    "",
    "Every recording already holds its own volume and fades; none of these",
    "files adds any.",
  )
  return out.join("\n") + "\n"
}
