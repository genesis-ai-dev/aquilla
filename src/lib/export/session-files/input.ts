// AQU-2502 (Sam, Nov 9): SESSION FILES FOR STUDIOS — what every one of them is
// made from.
//
// A studio that receives a Clips export (the Export window's By line) gets a
// folder of audio files and a list, and has to place every file by hand. A
// session file opens in their program with every take already on its track at
// the time it plays in Aquilla. Three kinds, a proof of concept to show
// partners (Sam: "then ask if they would like support for further session
// file types"):
//
//   ./reaper    a REAPER project (.rpp)
//   ./xmeml     the XML Premiere Pro and DaVinci Resolve both open (Final Cut
//               Pro 7 XML, "xmeml" version 4), audio only
//   ./audacity  Audacity labels (.txt), one file per track
//
// Each is one pure function from the same input: the Clips writer's record of
// every file it wrote (`ClipFileRecord`, lib/export/as-heard/write), the
// file's tracks in the app's order, how long the export runs, and its name.
// No picture is put in any session: the app does not export video.
//
// EVERY FILE IS A WAV, written by the export. AQU-2502 (review finding 1, Nov
// 9): with session files on, the Clips export writes every take as WAV (as
// its WAV box does), because a studio program may not open what a take was
// saved as, and a copied file's length is only the length stored for it. So
// each record's length, rate and channels are the WAV's own. The writers here
// still take any record (another caller's MP3, say) and never guess what a
// record does not say.
//
// VOLUME AND FADES ARE ALREADY IN THE FILES. Each take is decoded and written
// at its own volume and fades (lib/export/clip-level). So no session adds a
// volume or a fade: each would be applied twice.

import type { ClipFileLine, ClipFileRecord } from "@/lib/export/as-heard/write"

/** A line whose sound is in a clip's file. */
export type SessionLine = ClipFileLine

/** One audio file of the Clips export, as its writer recorded it: its path,
 *  its place, its stamp and every line whose sound is in it. AQU-2502
 *  (review finding 2, Nov 9): the sessions read the records and nothing
 *  else — never the manifest's rows, whose layout is the vendor's. */
export type SessionClip = ClipFileRecord

export interface SessionInput {
  /** What the export is of (the file and its language), as the session's
   *  title. */
  name: string
  /** Every audio file of the export. */
  clips: readonly SessionClip[]
  /** The file's tracks, in the app's order. */
  tracks: readonly { id: string; name: string }[]
  /** How long the export runs, in seconds. */
  totalSec: number
  /** The folder the session files sit in, inside the zip ("session"; "" for
   *  the zip's top). Every path to a clip is written relative to it, so it
   *  resolves from where the session file is once the zip is unpacked. */
  folder: string
}

export interface SessionTrack {
  id: string
  name: string
  /** Soonest first. */
  clips: SessionClip[]
}

/**
 * The tracks a session holds, in the app's order, each with its clips soonest
 * first. A track with nothing in the export is left out (it was not asked for,
 * or holds nothing). A track the app's list does not name — the original, on
 * an imported recording — comes after the others, under its own name.
 */
export function sessionTracks(input: Pick<SessionInput, "clips" | "tracks">): SessionTrack[] {
  const order = new Map(input.tracks.map((tr, i) => [tr.id, i]))
  const byId = new Map<string, SessionTrack>()
  for (const clip of input.clips) {
    let track = byId.get(clip.trackId)
    if (!track) {
      const named = input.tracks.find((tr) => tr.id === clip.trackId)
      track = { id: clip.trackId, name: named?.name ?? clip.trackName, clips: [] }
      byId.set(clip.trackId, track)
    }
    track.clips.push(clip)
  }
  const firstSeen = [...byId.keys()]
  const rank = (id: string) => order.get(id) ?? input.tracks.length + firstSeen.indexOf(id)
  return [...byId.values()]
    .sort((a, b) => rank(a.id) - rank(b.id))
    .map((tr) => ({ ...tr, clips: [...tr.clips].sort((a, b) => a.startSec - b.startSec) }))
}

/** `path` (inside the zip) as seen from `folder` (inside the zip), with
 *  forward slashes: what every program here reads, on Windows too. */
export function relativeFrom(folder: string, path: string): string {
  const depth = folder.split("/").filter(Boolean).length
  return `${"../".repeat(depth)}${path}`
}

/** A clip's file name without its folder or extension. */
export function clipStem(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1)
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(0, dot) : name
}

/** A clip's file extension, lower case, without the dot. */
export function clipExt(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1)
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
}

/**
 * A time as whole microseconds, never below zero. Every place and length in
 * a session is computed from this, once per clip, from the clip's own
 * position — never by adding one clip's length to another's — so a take ten
 * hours in is as exact as the first.
 */
export function micros(sec: number): number {
  return Number.isFinite(sec) ? Math.max(0, Math.round(sec * 1_000_000)) : 0
}

/** Whole microseconds as decimal seconds, from the integer (no float
 *  printing): trailing zeros dropped, or `places` decimals when given. */
export function seconds(us: number, places?: number): string {
  const whole = Math.floor(us / 1_000_000)
  const frac = String(us % 1_000_000).padStart(6, "0")
  if (places != null) return places > 0 ? `${whole}.${frac.slice(0, places)}` : String(whole)
  const trimmed = frac.replace(/0+$/, "")
  return trimmed ? `${whole}.${trimmed}` : String(whole)
}

/** A name on one line: newlines, tabs and control characters become spaces
 *  (each format here is read a line at a time). */
export function singleLine(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/\r\n|[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/ {2,}/g, " ").trim()
}

function lineLabel(line: SessionLine): string {
  const number = `L${String(line.lineNumber).padStart(4, "0")}${line.piece != null ? `p${line.piece}` : ""}`
  const parts = [number, singleLine(line.character), line.reference ? singleLine(line.reference) : ""]
  return parts.filter(Boolean).join(" · ")
}

/**
 * AQU-2502 (review finding 4, Nov 9): WHAT A STUDIO SEES A CLIP CALLED, in
 * every session: the line's number (as its file is numbered: L0047, L0047p2
 * for a piece of a cut take), its character as typed and its reference, in
 * the person's own words (L0004 · PETER & "ROCK" · JHN 6:5); every line of
 * a recording voiced together, joined with " + ". On one line. Each format
 * escapes it its own way; a clip's file keeps its safe name.
 */
export function clipLabel(clip: Pick<SessionClip, "lines">): string {
  return clip.lines.map(lineLabel).join(" + ")
}

/** The sample rate most of the clips have. A record that states none (a
 *  file nothing read) is not guessed at: it is left out of the count. None
 *  known: 48 kHz. */
export function projectSampleRate(clips: readonly Pick<SessionClip, "sampleRate">[]): number {
  const counts = new Map<number, number>()
  for (const c of clips) if (c.sampleRate != null && c.sampleRate > 0) counts.set(c.sampleRate, (counts.get(c.sampleRate) ?? 0) + 1)
  let best = 48_000
  let most = 0
  for (const [rate, n] of counts) {
    if (n > most || (n === most && rate === 48_000)) {
      best = rate
      most = n
    }
  }
  return best
}
