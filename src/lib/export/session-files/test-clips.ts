// AQU-2502: clip records for the session-file tests, shaped as the Clips
// writer hands them over (`ClipFileRecord`). Test support only — nothing in
// the app imports this.

import { DEFAULT_TARGET_TRACK_ID } from "@/lib/timeline/track-slots"
import type { SessionClip, SessionInput } from "./input"

export const MAIN_TRACK = { id: DEFAULT_TARGET_TRACK_ID, name: "Target audio" }
export const VOICE2_TRACK = { id: "trk-voice2", name: "Voices 2" }

/** One file of a Clips export: a 48 kHz mono WAV on the main track unless
 *  told otherwise. */
export function clip(over: Partial<SessionClip> & Pick<SessionClip, "path" | "startSec" | "lengthSec">): SessionClip {
  const record = {
    trackId: MAIN_TRACK.id,
    trackName: MAIN_TRACK.name,
    timelineStartSec: over.startSec,
    // A WAV the export wrote carries its stamp where it sits on the file's clock.
    stamped: true,
    sampleRate: 48000,
    channels: 1,
    lineNumber: 1,
    lineId: "c1",
    reference: null,
    piece: null,
    character: "NO_CHARACTER",
    take: "Take 1",
    copied: false,
    ...over,
  }
  // Its own line, unless it says it holds more.
  return {
    ...record,
    lines: over.lines ?? [{ lineNumber: record.lineNumber, character: record.character, reference: record.reference, piece: record.piece }],
  }
}

/** The small export every golden file is written from: two tracks, a take
 *  with a reference, one without, and a compressed recording copied as it
 *  was saved on the second track. */
export const GOLDEN: SessionInput = {
  name: "MAT (ar)",
  folder: "session",
  totalSec: 5,
  tracks: [MAIN_TRACK, VOICE2_TRACK],
  clips: [
    clip({ path: "Target_audio/MAT_ar_L0001_JHN_6_5_JESUS.wav", startSec: 1, lengthSec: 2, lineNumber: 1, lineId: "c1", reference: "JHN 6:5", character: "JESUS" }),
    clip({ path: "Voices_2/MAT_ar_L0002_CROWD.mp3", trackId: VOICE2_TRACK.id, trackName: VOICE2_TRACK.name, startSec: 3.25, lengthSec: 1.5, sampleRate: null, channels: null, copied: true, stamped: false, lineNumber: 2, lineId: "c2", character: "CROWD" }),
    clip({ path: "Target_audio/MAT_ar_L0002_PETER.wav", startSec: 3.5, lengthSec: 1.25, lineNumber: 2, lineId: "c2", character: "PETER" }),
  ],
}

/** `GOLDEN` with other clips (and the tracks they name). */
export function input(clips: readonly SessionClip[], over: Partial<SessionInput> = {}): SessionInput {
  return { ...GOLDEN, clips, ...over }
}
