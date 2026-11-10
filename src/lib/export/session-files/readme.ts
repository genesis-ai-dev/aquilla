// AQU-2502 (Sam, Nov 9): THE SESSION FOLDER'S README, in plain words: what
// each file is, how to open it in its program, which XML track is which, and
// how far the XML's whole frames can move a clip.

import { micros, type SessionClip } from "./input"
import type { XmemlLayout } from "./xmeml"

export interface ReadmeArgs {
  /** What the export is of. */
  name: string
  /** The session files' own names, without the session folder. */
  rpp: string
  /** AQU-2502 (review finding 6, Nov 9): the XMLs, one per frame rate, each
   *  named without its folder, with where its clips land. */
  xml: readonly { name: string; layout: XmemlLayout }[]
  labels: readonly string[]
  /** The film's frame rate, when it is known ("25", "23.976"). */
  film?: string | null
  /** AQU-2502 (review finding 3, Nov 9): where the recordings are in this
   *  zip: the track folders at its top, in the app's track order; none when
   *  they sit loose at the top (one track). */
  folders: readonly string[]
}

const ms = (value: number) => `${(Math.round(value * 10) / 10).toFixed(1)} ms`

const fpsOf = (layout: XmemlLayout) => (layout.ntsc ? (layout.timebase * 1000) / 1001 : layout.timebase)
const fpsText = (layout: XmemlLayout) => (layout.ntsc ? String(Math.round(fpsOf(layout) * 1000) / 1000) : String(layout.timebase))

/** Words on lines of at most 75 characters, each starting with `indent`. */
function wrap(text: string, indent = "  "): string[] {
  const lines: string[] = []
  let line = ""
  for (const word of text.split(" ")) {
    if (line && indent.length + line.length + 1 + word.length > 75) {
      lines.push(indent + line)
      line = word
    } else line = line ? `${line} ${word}` : word
  }
  if (line) lines.push(indent + line)
  return lines
}

/** "a", "a or b", "a, b or c". */
function orList(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`
}

const fileNameOf = (c: SessionClip) => c.path.slice(c.path.lastIndexOf("/") + 1)

export function sessionReadme(args: ReadmeArgs): string {
  const loose = args.folders.length === 0
  const most = args.xml.reduce((m, x) => Math.max(m, fpsOf(x.layout)), 0)
  const film = args.film ? args.xml.find((x) => fpsText(x.layout) === args.film) : undefined
  const trackLines = (layout: XmemlLayout) =>
    layout.tracks.map((tr, i) => `    A${i + 1}  ${tr.name}${tr.name !== tr.aquillaTrack ? ` (takes that overlap others on ${tr.aquillaTrack})` : ""}`)
  const sameTracks = args.xml.every((x) => trackLines(x.layout).join("\n") === trackLines(args.xml[0].layout).join("\n"))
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
    // AQU-2502 (review finding 6, Nov 9): one XML per frame rate, each with
    // its own rounding, and which one matches the film when that is known.
    "xml",
    "  Adobe Premiere Pro and DaVinci Resolve open these, one for each frame",
    "  rate: open the one that matches your project's. Each places clips on",
    "  whole frames, so a clip can start up to half a frame from its true time,",
    "  and up to one frame of its end can be cut:",
    ...args.xml.flatMap((x) => {
      const fps = fpsOf(x.layout)
      const head = `      ${fpsText(x.layout)} frames a second${fps === most ? ", the most exact" : ""}: starts within ${ms(500 / fps)};`
      return fps === most
        ? [`    ${x.name}`, `${head} up to`, `      ${ms(1000 / fps)} of an end cut.`]
        : [`    ${x.name}`, `${head} up to ${ms(1000 / fps)} of an end cut.`]
    }),
    ...(film ? [`  The film runs at ${fpsText(film.layout)} frames a second: open ${film.name}.`] : []),
    // AQU-2502 (review finding 5, Nov 9): the XML's paths are relative (the
    // export cannot know where it is unzipped), so the steps to relink are
    // exact, and every file's name is its own (write.ts uniqueAcrossTracks).
    "  The XML cannot know where the export was unzipped, so the program may",
    "  ask where the recordings are.",
    "  Adobe Premiere Pro: File > Import, then choose the file. If Link Media",
    "  opens, leave Relink others automatically ticked, press Locate, and",
    ...(loose
      ? [
          "  choose the file it asks for, at the top of the export. Premiere finds",
          "  the others by name; if any stay offline, press Locate again for one of",
          "  them.",
        ]
      : [
          "  choose the file it asks for, in its track folder at the top of the",
          "  export. Premiere finds the others by name; if any stay offline, press",
          "  Locate again for one of them.",
        ]),
    "  DaVinci Resolve: File > Import > Timeline, then choose the file. If its",
    "  clips come in offline, select them in the Media Pool, right-click, choose",
    ...(loose
      ? ["  Relink Selected Clips, and pick the export's top folder."]
      : ["  Relink Selected Clips, and pick the export's top folder; if any stay", "  offline, relink them again from their track folder."]),
    "  Every recording in this export has a name of its own, so finding them",
    "  by name always links the right take.",
    ...(sameTracks
      ? ["  Their tracks:", ...trackLines(args.xml[0].layout)]
      : args.xml.flatMap((x) => [`  Tracks in ${x.name}:`, ...trackLines(x.layout)])),
  ]
  // Clips some XMLs cannot place, grouped by the XMLs that leave them out.
  const groups = new Map<string, { xmls: string[]; clips: SessionClip[] }>()
  for (const x of args.xml) {
    const short = x.layout.tooShort.filter((c) => micros(c.lengthSec) > 0)
    if (short.length === 0) continue
    const key = short.map((c) => c.path).join("\n")
    const group = groups.get(key) ?? { xmls: [], clips: short }
    group.xmls.push(x.name)
    groups.set(key, group)
  }
  for (const group of groups.values()) {
    const n = group.clips.length
    const where = group.xmls.length === args.xml.length ? "any of them" : orList(group.xmls)
    const there = group.xmls.length === args.xml.length ? "" : " there"
    out.push(
      ...wrap(`Not in ${where}: ${n} ${n === 1 ? "clip" : "clips"} shorter than one frame${there}, which they cannot place (${n === 1 ? "it is" : "they are"} in the REAPER project):`),
      ...group.clips.map((c) => `    ${fileNameOf(c)}`),
    )
  }
  const empty = (args.xml[0]?.layout.tooShort ?? []).filter((c) => micros(c.lengthSec) === 0)
  if (empty.length > 0) {
    const n = empty.length
    out.push(...wrap(`Not in any of them, or in the REAPER project: ${n} ${n === 1 ? "clip" : "clips"} with no length:`), ...empty.map((c) => `    ${fileNameOf(c)}`))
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
