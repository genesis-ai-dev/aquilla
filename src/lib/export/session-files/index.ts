// AQU-2502 (Sam, Nov 9): THE SESSION FOLDER a Clips export gains when its tick
// is on. Beside the recordings and the list (manifest.csv), a folder of its
// own, `session/`, so a studio finds it at the top of the unzipped export:
//
//   session/README.txt                     how to open each, in plain words
//   session/<file>_<lang>_session.rpp      REAPER
//   session/<file>_<lang>_session.xml      Premiere Pro and DaVinci Resolve
//   session/<file>_<lang>_<track>_labels.txt   Audacity, one per track
//
// Every path inside them starts from this folder ("../Target_audio/…"), so it
// resolves from where the session file sits once the zip is unpacked. Every
// name goes through the export's own safe names (`fileNamePart` for a part,
// and the zip's `claim`, which is `uniqueEntryNames`), never a second rule.

import { fileNamePart } from "@/lib/export/as-heard/write"
import { audacityLabelTracks } from "./audacity"
import { sessionTracks, type SessionInput } from "./input"
import { sessionReadme } from "./readme"
import { reaperProject } from "./reaper"
import { xmemlLayout, xmemlSequence } from "./xmeml"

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

export interface SessionFile {
  /** Its path inside the zip. */
  name: string
  text: string
}

/**
 * The session folder's files for a Clips export, or none when it has no
 * clips. `prefix` is what every clip's name starts with (`<file>_<lang>_`);
 * `claim` makes each name safe and unique among everything in the zip.
 */
export function sessionFiles(input: Omit<SessionInput, "folder"> & { prefix: string }, claim: (name: string) => string): SessionFile[] {
  if (input.clips.length === 0) return []
  const session: SessionInput = { name: input.name, clips: input.clips, tracks: input.tracks, totalSec: input.totalSec, folder: SESSION_FOLDER }
  const at = (name: string) => claim(`${SESSION_FOLDER}/${name}`)
  const readme = at("README.txt")
  const rpp = at(`${input.prefix}session.rpp`)
  const xml = at(`${input.prefix}session.xml`)
  const labels = audacityLabelTracks(session).map((track) => ({
    name: at(`${input.prefix}${fileNamePart(track.trackName, "track")}_labels.txt`),
    text: track.text,
  }))
  const own = (name: string) => name.slice(SESSION_FOLDER.length + 1)
  return [
    {
      name: readme,
      text: sessionReadme({
        name: input.name, rpp: own(rpp), xml: own(xml), labels: labels.map((l) => own(l.name)), layout: xmemlLayout(session), folders: topFolders(session),
      }),
    },
    { name: rpp, text: reaperProject(session) },
    { name: xml, text: xmemlSequence(session) },
    ...labels,
  ]
}
