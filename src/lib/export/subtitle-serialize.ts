// SRT cue serialization — the one copy of the SubRip body rules. (AQU-2645)
//
// Two callers build cues from different shapes and must produce the same
// bytes:
//
//   - the in-app exporter (`export/exporters/srt.ts`), from the cell views the
//     Export dialog holds, and
//   - the server-side round-trip export (`sync-worker/src/events/
//     subtitle-export.ts`), from the projection, for the Agent API / MCP
//     `export_file`.
//
// Before this split the serializer existed only in the browser, so an SRT
// pulled through the Agent API came back as the preserved English upload with
// no translations in it (`X-Export-Mode: raw-original`) — the LOTE blocker
// this module exists to fix. Keeping the numbering and timestamp rules here,
// with both callers reduced to "resolve the cue list", is what stops the two
// answers from drifting the way AQU-1472 found the `.txt` ones had.
//
// Worker-safe: no `@/` alias, no DOM, no imports at all. The sync-worker
// compiles this file directly through a relative path.

/** One cue, with its timings in milliseconds and its payload already resolved
 *  to the text that should ship (translation, or the source it falls back to).
 *  A cue that absorbed several of the upload's cues at import carries the
 *  SPAN of those cues, because its own start/end is that span. */
export interface SubtitleCue {
  startMs: number
  endMs: number
  text: string
}

const pad = (n: number, w = 2): string => String(n).padStart(w, "0")

/** Format milliseconds as a SubRip timestamp (`HH:MM:SS,mmm`). */
export function formatSrtTimestamp(ms: number): string {
  const total = Math.round(ms)
  return `${pad(Math.floor(total / 3_600_000))}:${pad(Math.floor(total / 60_000) % 60)}:${pad(
    Math.floor(total / 1000) % 60,
  )},${pad(total % 1000, 3)}`
}

/**
 * Serialize cues as an SRT body: `N`, the timecode line, the payload, cues
 * separated by a blank line and the file terminated by a single newline.
 *
 * Cue numbers are SEQUENTIAL over the cues handed in, never the upload's own
 * numbering. A cue the export leaves out (hidden in the editor, filtered by
 * `?validated=1`) must not leave a hole in the numbering, because a player
 * that reads cue numbers sequentially treats a gap as a truncated file.
 *
 * An empty cue list serializes to the empty string rather than to a stray
 * newline, so an SRT with nothing in it is zero bytes.
 */
export function serializeSrt(cues: readonly SubtitleCue[]): string {
  const blocks = cues.map(
    (cue, i) =>
      `${i + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${cue.text}`,
  )
  return blocks.length ? `${blocks.join("\n\n")}\n` : ""
}
