// Typed times for Edit timestamps: the website's own reader (lib/timeline/timecode.ts parseTimecode: `62.5`,
// `1:02.5`, `00:01:02.500`) on the way in, and one exact shape on the way out, so a person sees precisely what is
// saved.

import { parseTimecode } from '@/lib/timeline/timecode'

/** `m:ss.mmm` (or `h:mm:ss.mmm` past an hour) from whole milliseconds. */
export function fmtTimecode(ms: number): string {
  const total = Math.max(0, Math.round(ms))
  const h = Math.floor(total / 3_600_000)
  const m = Math.floor((total % 3_600_000) / 60_000)
  const s = Math.floor((total % 60_000) / 1000)
  const f = total % 1000
  const tail = `${String(s).padStart(2, '0')}.${String(f).padStart(3, '0')}`
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${tail}` : `${m}:${tail}`
}

/** Whole milliseconds from what a person typed, or null when it isn't a time. */
export function readTimecode(text: string): number | null {
  const sec = parseTimecode(text.trim())
  return sec === null ? null : Math.round(sec * 1000)
}
