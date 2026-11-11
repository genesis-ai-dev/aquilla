// AQU-2502 (Sam, Nov 9): THE XML PREMIERE PRO AND DAVINCI RESOLVE BOTH OPEN,
// for a Clips export: Final Cut Pro 7 XML ("xmeml", version 4), one
// audio-only sequence, one audio track per Aquilla track, one clipitem per
// clip. No picture: the sequence has no video at all.
//
// WHOLE FRAMES. xmeml counts every place and length in frames of the
// sequence's rate (Apple's "Final Cut Pro XML Interchange Format": `start`,
// `end`, `in`, `out` and `duration` are integers, "interpreted based on the
// frame rate in effect"). So a clip can only start on a frame. The rate here is
// 60 frames a second, not NTSC (`timebase` 60, `ntsc` FALSE): the finest
// rate both Premiere's and Resolve's timelines offer, and a whole number, so
// the count is exact. Then:
//   - a clip STARTS on the nearest frame: at most half a frame, 8.3 ms, from
//     its true time;
//   - its LENGTH is rounded down to whole frames, so the clip never asks for
//     more than its file holds: at most one frame, 16.7 ms, of its end is cut;
//   - a clip shorter than one frame cannot be placed at all and is left out
//     (`xmemlLayout(...).tooShort`; the session's README names them).
// Every frame count is computed from the clip's own position in whole
// microseconds with integer arithmetic, never by adding lengths, so ten
// hours in is as exact as the first second. The rate is an option, for a
// caller that knows the film's (24 with the NTSC reduction is 23.976).
//
// OVERLAPS. Two clipitems cannot overlap on one xmeml track (Premiere and
// Resolve would trim one). A clip that overlaps another on its Aquilla track
// goes on a second track for that Aquilla track, "<name> 2", then "<name> 3".
// xmeml has no field for a track's name, so the README lists which track is
// which.
//
// PATHS. `pathurl` is written relative to the XML's own folder, as an escaped
// URL with forward slashes ("../Voices%202/MAT_ar_L0004.wav"). Apple's format
// wants an absolute `file://localhost/…` URL, which an export cannot know: it
// does not know where the studio will unzip it. A program that does not find
// a clip there asks where it is (Premiere's Link Media, Resolve's Relink); the
// file's own name is written beside the path so either can find it by name.
//
// A WAV's TIMECODE. Every WAV of a Clips export carries a broadcast-wave time
// stamp (where it sits on the file's clock), which Premiere and Resolve read
// as the file's own timecode. The `file` element states the same timecode, so
// a program that checks the two (Resolve: "timecode extents do not match")
// finds them agree. A file with no stamp (not a WAV) gets none.
//
// No audio level or fade is written: the files already hold them (./input).

import {
  clipLabel, micros, projectSampleRate, relativeFrom, sessionTracks, singleLine,
  type SessionClip, type SessionInput,
} from "./input"

/** The sequence's frames a second: the finest rate both programs offer. */
export const XMEML_TIMEBASE = 60

export interface XmemlOptions {
  /** Frames a second (nominal). Default 60. */
  timebase?: number
  /** The NTSC reduction (×1000/1001): 24 → 23.976. Default off. */
  ntsc?: boolean
}

interface Rate {
  timebase: number
  ntsc: boolean
}

/** Whole frames of `rate` in `us` whole microseconds, to the nearest or
 *  rounded down: integer arithmetic, exact at any length. */
function framesOf(us: number, rate: Rate, mode: "nearest" | "down"): number {
  const num = BigInt(rate.timebase) * (rate.ntsc ? 1000n : 1001n)
  const den = 1001n * 1_000_000n
  const n = BigInt(us) * num
  return Number(mode === "down" ? n / den : (n * 2n + den) / (2n * den))
}

/**
 * The frame a file's broadcast stamp points at, counted as a program reading
 * the stamp does: from the stamp in the file's own samples (the writer rounds
 * the seconds to a whole sample), down to the frame it falls in.
 */
function stampFrame(stampSec: number, sampleRate: number | null, rate: Rate): number {
  const fileRate = sampleRate != null && sampleRate > 0 ? sampleRate : 48_000
  const samples = BigInt(Math.max(0, Math.round(stampSec * fileRate)))
  return Number((samples * BigInt(rate.timebase) * (rate.ntsc ? 1000n : 1001n)) / (BigInt(fileRate) * 1001n))
}

export interface XmemlPlaced {
  clip: SessionClip
  /** On the sequence, in frames. */
  start: number
  end: number
  /** The clip's length in whole frames (rounded down). */
  frames: number
}

export interface XmemlTrack {
  /** As the README names it: the Aquilla track's name, with a number for
   *  the second and later tracks its overlapping clips needed. */
  name: string
  /** The Aquilla track it holds clips of. */
  aquillaTrack: string
  clips: XmemlPlaced[]
}

export interface XmemlLayout {
  timebase: number
  ntsc: boolean
  tracks: XmemlTrack[]
  /** Clips shorter than one frame (or with no length): not in the XML. */
  tooShort: SessionClip[]
  /** The sequence's length: the export's, or its last clip's end if later. */
  durationFrames: number
}

/** Where every clip lands in the XML, in frames, and on which track. */
export function xmemlLayout(input: SessionInput, opts: XmemlOptions = {}): XmemlLayout {
  const rate: Rate = { timebase: opts.timebase ?? XMEML_TIMEBASE, ntsc: opts.ntsc ?? false }
  const tracks: XmemlTrack[] = []
  const tooShort: SessionClip[] = []
  let duration = framesOf(micros(input.totalSec), rate, "nearest")
  for (const track of sessionTracks(input)) {
    const lanes: { end: number; clips: XmemlPlaced[] }[] = []
    for (const clip of track.clips) {
      const frames = framesOf(micros(clip.lengthSec), rate, "down")
      if (frames <= 0) {
        tooShort.push(clip)
        continue
      }
      const start = framesOf(micros(clip.startSec), rate, "nearest")
      const placed: XmemlPlaced = { clip, start, end: start + frames, frames }
      // The first track for this Aquilla track that is free by then.
      let lane = lanes.find((l) => l.end <= start)
      if (!lane) {
        lane = { end: 0, clips: [] }
        lanes.push(lane)
      }
      lane.clips.push(placed)
      lane.end = placed.end
      duration = Math.max(duration, placed.end)
    }
    lanes.forEach((lane, i) => tracks.push({ name: i === 0 ? track.name : `${track.name} ${i + 1}`, aquillaTrack: track.name, clips: lane.clips }))
  }
  return { timebase: rate.timebase, ntsc: rate.ntsc, tracks, tooShort, durationFrames: duration }
}

/** Can XML 1.0 hold this character? Its `Char`: tab, the line breaks, and
 *  everything from the space up except lone surrogates, U+FFFE and U+FFFF
 *  (so no other control character). Said by code point, as the standard
 *  says it. */
function xmlCanHold(ch: string): boolean {
  const cp = ch.codePointAt(0)!
  return cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || cp >= 0x10000
}

/** Text for an XML element: on one line, with what XML cannot hold dropped and
 *  & < > " ' escaped. */
export function xmlText(raw: string): string {
  return singleLine(Array.from(raw).filter(xmlCanHold).join(""))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

/** A clip's path from the XML's folder, as an escaped URL with forward
 *  slashes (RFC 2396 escaping, each part on its own). */
export function xmemlPathUrl(folder: string, path: string): string {
  return relativeFrom(folder, path)
    .split("/")
    .map((part) => (part === ".." ? part : encodeURIComponent(part)))
    .join("/")
}

function timecodeString(frame: number, timebase: number): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  const secs = Math.floor(frame / timebase)
  return `${pad(Math.floor(secs / 3600))}:${pad(Math.floor(secs / 60) % 60)}:${pad(secs % 60)}:${pad(frame % timebase)}`
}

export function xmemlSequence(input: SessionInput, opts: XmemlOptions = {}): string {
  const layout = xmemlLayout(input, opts)
  const rate: Rate = { timebase: layout.timebase, ntsc: layout.ntsc }
  const out: string[] = []
  const line = (depth: number, text: string) => out.push(`${"  ".repeat(depth)}${text}`)
  const el = (depth: number, name: string, value: string | number) => line(depth, `<${name}>${value}</${name}>`)
  const rateEl = (depth: number) => {
    line(depth, "<rate>")
    el(depth + 1, "timebase", rate.timebase)
    el(depth + 1, "ntsc", rate.ntsc ? "TRUE" : "FALSE")
    line(depth, "</rate>")
  }
  const timecodeEl = (depth: number, frame: number) => {
    line(depth, "<timecode>")
    rateEl(depth + 1)
    el(depth + 1, "string", timecodeString(frame, rate.timebase))
    el(depth + 1, "frame", frame)
    el(depth + 1, "displayformat", "NDF")
    line(depth, "</timecode>")
  }

  line(0, '<?xml version="1.0" encoding="UTF-8"?>')
  line(0, "<!DOCTYPE xmeml>")
  line(0, '<xmeml version="4">')
  line(1, '<sequence id="sequence-1">')
  el(2, "name", xmlText(input.name))
  el(2, "duration", layout.durationFrames)
  rateEl(2)
  timecodeEl(2, 0)
  line(2, "<media>")
  line(3, "<audio>")
  line(4, "<format>")
  line(5, "<samplecharacteristics>")
  el(6, "depth", 16)
  el(6, "samplerate", projectSampleRate(input.clips))
  line(5, "</samplecharacteristics>")
  line(4, "</format>")
  let n = 0
  for (const track of layout.tracks) {
    line(4, "<track>")
    for (const placed of track.clips) {
      n += 1
      const { clip } = placed
      const fileName = clip.path.slice(clip.path.lastIndexOf("/") + 1)
      line(5, `<clipitem id="clipitem-${n}">`)
      // In the person's own words (finding 4); the file keeps its safe name.
      el(6, "name", xmlText(clipLabel(clip)))
      el(6, "enabled", "TRUE")
      el(6, "duration", placed.frames)
      rateEl(6)
      el(6, "start", placed.start)
      el(6, "end", placed.end)
      el(6, "in", 0)
      el(6, "out", placed.frames)
      line(6, `<file id="file-${n}">`)
      el(7, "name", xmlText(fileName))
      el(7, "pathurl", xmlText(xmemlPathUrl(input.folder, clip.path)))
      rateEl(7)
      el(7, "duration", placed.frames)
      // The timecode the file's own stamp gives, from the very place the
      // writer stamped (`timelineStartSec`, finding 2); none when it carries
      // no stamp.
      if (clip.stamped) timecodeEl(7, stampFrame(clip.timelineStartSec, clip.sampleRate, rate))
      line(7, "<media>")
      line(8, "<audio>")
      // A record that does not state its rate or channels (not a WAV the
      // export wrote): none is stated, and the program reads the file.
      if (clip.sampleRate != null) {
        line(9, "<samplecharacteristics>")
        el(10, "samplerate", clip.sampleRate)
        line(9, "</samplecharacteristics>")
      }
      if (clip.channels != null) el(9, "channelcount", clip.channels)
      line(8, "</audio>")
      line(7, "</media>")
      line(6, "</file>")
      line(6, "<sourcetrack>")
      el(7, "mediatype", "audio")
      el(7, "trackindex", 1)
      line(6, "</sourcetrack>")
      line(5, "</clipitem>")
    }
    el(5, "enabled", "TRUE")
    el(5, "locked", "FALSE")
    line(4, "</track>")
  }
  line(3, "</audio>")
  line(2, "</media>")
  line(1, "</sequence>")
  line(0, "</xmeml>")
  return out.join("\n") + "\n"
}
