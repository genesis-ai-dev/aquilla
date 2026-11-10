// AQU-2502 (Sam, Nov 9): A REAPER PROJECT (.rpp) for a Clips export.
//
// One track per Aquilla track, in the app's order, named as in the app; one
// item per clip, at its start on the export's clock, as long as its file, and
// pointing at that file by a path relative to the project (REAPER resolves a
// relative FILE from the project's own folder). AQU-2502 (review finding 4,
// Nov 9): each item is named in the person's own words (`clipLabel`: the
// line, the character as typed, the reference); its FILE keeps the safe name.
//
// The format is REAPER's plain-text chunk format: `<NAME …` opens a chunk, a
// line `>` closes it, one property per line. Only what a studio needs is
// written; REAPER fills in the rest with its defaults when it opens the file
// (its GUIDs, the mixer, the tempo). Field meanings: the ReaTeam "State Chunk
// Definitions" (github.com/ReaTeam/Doc).
//
//   SAMPLERATE <rate> 0 0   the project's rate, from the clips; the 0 leaves
//                           the studio's audio device at its own rate
//   LOOP 0                  an item never repeats its file to fill its
//                           length (REAPER's default for new items loops)
//   FADEIN/FADEOUT … 0 …    no fade, and VOLPAN 1 …: no volume change.
//                           The files already hold the take's volume and
//                           fades (./input), so none is added here.
//   SOFFS 0                 each file is exactly the clip, trimmed already
//
// Overlapping clips stay on their own track: REAPER plays both.

import { clipExt, clipLabel, micros, projectSampleRate, relativeFrom, seconds, sessionTracks, singleLine, type SessionInput } from "./input"

/**
 * A string as REAPER writes one: quoted with the first of " ' ` it does not
 * hold; one holding all three is quoted with ` and its own backticks become '
 * (REAPER's own rule, WDL projectcontext.cpp `makeEscapedConfigString`; there
 * is no escape character). On one line.
 */
export function rppString(raw: string): string {
  const s = singleLine(raw)
  if (!s.includes('"')) return `"${s}"`
  if (!s.includes("'")) return `'${s}'`
  if (!s.includes("`")) return `\`${s}\``
  return `\`${s.replace(/`/g, "'")}\``
}

/** The source type REAPER names a file's decoder by. With session files on,
 *  the Clips export writes every take as WAV (./input); the other types are
 *  for a record of another kind of file, whose rate and channels REAPER reads
 *  from the file itself. */
const SOURCE_TYPE: Readonly<Record<string, string>> = {
  wav: "WAVE",
  mp3: "MP3",
  flac: "FLAC",
  ogg: "VORBIS",
  oga: "VORBIS",
  opus: "OPUS",
  // Read through REAPER's video decoders (AVFoundation, Media Foundation,
  // FFmpeg), which hold its AAC and WebM support.
  m4a: "VIDEO",
  mp4: "VIDEO",
  aac: "VIDEO",
  webm: "VIDEO",
}

export function reaperSourceType(path: string): string {
  return SOURCE_TYPE[clipExt(path)] ?? "WAVE"
}

export function reaperProject(input: SessionInput): string {
  const out: string[] = []
  const line = (depth: number, text: string) => out.push(`${"  ".repeat(depth)}${text}`)
  line(0, '<REAPER_PROJECT 0.1 "6.0" 0')
  line(1, `SAMPLERATE ${projectSampleRate(input.clips)} 0 0`)
  for (const track of sessionTracks(input)) {
    line(1, "<TRACK")
    line(2, `NAME ${rppString(track.name)}`)
    for (const clip of track.clips) {
      const length = micros(clip.lengthSec)
      // Nothing to hear: no item.
      if (length === 0) continue
      line(2, "<ITEM")
      line(3, `POSITION ${seconds(micros(clip.startSec))}`)
      line(3, `LENGTH ${seconds(length)}`)
      line(3, "LOOP 0")
      line(3, "FADEIN 1 0 0 1 0 0 0")
      line(3, "FADEOUT 1 0 0 1 0 0 0")
      line(3, "VOLPAN 1 0 1 -1")
      line(3, "SOFFS 0")
      line(3, `NAME ${rppString(clipLabel(clip))}`)
      line(3, `<SOURCE ${reaperSourceType(clip.path)}`)
      line(4, `FILE ${rppString(relativeFrom(input.folder, clip.path))}`)
      line(3, ">")
      line(2, ">")
    }
    line(1, ">")
  }
  line(0, ">")
  return out.join("\n") + "\n"
}
