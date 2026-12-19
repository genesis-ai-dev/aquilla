// Kept apart from units.ts, whose types reach into the app, so that the
// sync-worker can read an address the same way.

const VERSE_REF = /^\S+\s+(\d+):([^:\s]+)$/
const HEADING_REF = /^\S+(?:\s+(\d+))?:([a-z]+\d*):\d+$/

/** Chapter, label and heading marker of a canonical ref. */
export function parseUnitRef(ref: string | null): { chapter: number | null; label: string; headingMarker: string | null } {
  if (!ref) return { chapter: null, label: "", headingMarker: null }
  const verse = VERSE_REF.exec(ref)
  if (verse) return { chapter: Number(verse[1]), label: verse[2], headingMarker: null }
  const heading = HEADING_REF.exec(ref)
  if (heading) return { chapter: heading[1] ? Number(heading[1]) : 0, label: "", headingMarker: heading[2] }
  return { chapter: null, label: "", headingMarker: null }
}
