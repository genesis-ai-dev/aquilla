// AQU-2502 (Sam, Nov 9): THE SESSION FOLDER a Clips export gains when its tick
// is on. Beside the recordings and the list (manifest.csv), a folder of its
// own, `session/`, so a studio finds it at the top of the unzipped export:
//
//   session/README.txt                     how to open each, in plain words
//   session/<file>_<lang>_session.rpp      REAPER
//   session/xml/<file>_<lang>_session_<rate>fps.xml
//                                          Premiere Pro and DaVinci Resolve,
//                                          one per frame rate (24, 25, 30,
//                                          60, and the film's own 23.976 or
//                                          29.97 when it runs at that)
//   session/<file>_<lang>_<track>_labels.txt   Audacity, one per track
//
// Every path inside them starts from this folder ("../Target_audio/…"), so it
// resolves from where the session file sits once the zip is unpacked. Every
// name goes through the export's own safe names (`fileNamePart` for a part,
// and the zip's `claim`, which is `uniqueEntryNames`), never a second rule.

import { fileNamePart } from "@/lib/export/as-heard/write"
import type { FrameRateLabel } from "@/lib/parsers/frame-timecode"
import { audacityLabelTracks } from "./audacity"
import { sessionTracks, type SessionInput } from "./input"
import { sessionReadme } from "./readme"
import { reaperProject } from "./reaper"
import { xmemlLayout, xmemlSequence, type XmemlOptions } from "./xmeml"

export type { SessionClip, SessionInput, SessionLine } from "./input"

/** The folders at the zip's top that hold its recordings, in the app's
 *  track order; none when they sit loose at the top. */
function topFolders(session: SessionInput): string[] {
  const out: string[] = []
  for (const track of sessionTracks(session)) {
    for (const clip of track.clips) {
      const slash = clip.path.indexOf("/")
      if (slash > 0 && !out.includes(clip.path.slice(0, slash))) out.push(clip.path.slice(0, slash))
    }
  }
  return out
}

/** The folder inside the zip. */
export const SESSION_FOLDER = "session"
/** …and the XMLs' own folder inside it. */
export const XML_FOLDER = `${SESSION_FOLDER}/xml`

/** A frame rate an XML is written at, and the name it is known by. */
export interface XmlRate extends Required<XmemlOptions> {
  label: string
}

/**
 * AQU-2502 (review finding 6, Nov 9): THE XML AT FOUR FRAME RATES. A studio
 * imports it into the project that holds the film, at the film's rate, and
 * Resolve keeps one frame rate to a project; and the XML can only place a clip
 * on its own rate's frames. So one XML each at 24, 25, 30 and 60 frames a
 * second (60 the most exact); the README says to open the one that matches.
 */
export const XML_RATES: readonly XmlRate[] = [24, 25, 30, 60].map((timebase) => ({ label: String(timebase), timebase, ntsc: false }))

/** A film at 23.976 or 29.97 gets an XML at its own rate as well. */
const NTSC_RATES: Readonly<Partial<Record<FrameRateLabel, XmlRate>>> = {
  "23.976": { label: "23.976", timebase: 24, ntsc: true },
  "29.97": { label: "29.97", timebase: 30, ntsc: true },
}

function xmlRates(film: FrameRateLabel | null | undefined): XmlRate[] {
  const own = film ? NTSC_RATES[film] : undefined
  const fps = (r: XmlRate) => (r.ntsc ? (r.timebase * 1000) / 1001 : r.timebase)
  return [...(own ? [own] : []), ...XML_RATES].sort((a, b) => fps(a) - fps(b))
}

export interface SessionFile {
  /** Its path inside the zip. */
  name: string
  text: string
}

/**
 * The session folder's files for a Clips export, or none when it has no
 * clips. `prefix` is what every clip's name starts with (`<file>_<lang>_`),
 * a long title in it already cut, with its code, as the clips' are
 * (AQU-2488, fifth review, Nov 10: `fileTitlePart`), so each session file
 * keeps its own ending (`_session_24fps.xml`, `_<track>_labels.txt`);
 * `claim` makes each name safe and unique among everything in the zip.
 */
export function sessionFiles(
  input: Omit<SessionInput, "folder"> & {
    prefix: string
    /** The film's frame rate, when the export knows it. */
    filmFrameRate?: FrameRateLabel | null
  },
  claim: (name: string) => string,
): SessionFile[] {
  if (input.clips.length === 0) return []
  const session: SessionInput = { name: input.name, clips: input.clips, tracks: input.tracks, totalSec: input.totalSec, folder: SESSION_FOLDER }
  const at = (name: string) => claim(`${SESSION_FOLDER}/${name}`)
  const readme = at("README.txt")
  const rpp = at(`${input.prefix}session.rpp`)
  const xmlSession: SessionInput = { ...session, folder: XML_FOLDER }
  const xmls = xmlRates(input.filmFrameRate).map((rate) => ({
    name: at(`xml/${input.prefix}session_${rate.label}fps.xml`),
    text: xmemlSequence(xmlSession, rate),
    layout: xmemlLayout(xmlSession, rate),
  }))
  const labels = audacityLabelTracks(session).map((track) => ({
    name: at(`${input.prefix}${fileNamePart(track.trackName, "track")}_labels.txt`),
    text: track.text,
  }))
  const own = (name: string) => name.slice(name.lastIndexOf("/") + 1)
  return [
    {
      name: readme,
      text: sessionReadme({
        name: input.name, rpp: own(rpp), labels: labels.map((l) => own(l.name)), folders: topFolders(session),
        xml: xmls.map((x) => ({ name: own(x.name), layout: x.layout })), film: input.filmFrameRate ?? null,
      }),
    },
    { name: rpp, text: reaperProject(session) },
    ...xmls.map((x) => ({ name: x.name, text: x.text })),
    ...labels,
  ]
}
