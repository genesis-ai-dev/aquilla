// A Dub line takes its linked subtitles' character and camera where it has
// none of its own. (COMEANDSEE slice 1; Q106, board 82 E)
//
// Q106 (Sam, Nov 20): each file keeps its own character sheet; linking the
// Subtitles file to the Dub links their characters. A Dub with no sheet takes
// the Subtitles file's; with its own sheet, conflicts are listed for a lead
// (today's character check) and any left unresolved go the Dub's way.
//
// So this fills only EMPTY fields and never overwrites one: a Dub line's own
// name or camera always stands, and a disagreement stays for the character
// check to list. The dub cue file of The Chosen names every speaker but carries
// no camera, so in practice the camera is what comes across.
//
// The rule for combining several linked subtitles is the app's existing one
// for a heard line (`cue-character.ts`): names in film order, camera merged,
// "mixed" where they differ. One difference, on purpose: a NAME is taken only
// when the linked subtitles name exactly one character. A heard line covering
// two speakers would otherwise be stored as a character called "MARY / JESUS",
// a voice nobody is; it is left for a person to name with today's picker
// (Q105). Pure; no I/O.

import type { CameraState } from "@/lib/sync/cells-read-types"
import { mergeCamera, ownCastName } from "@/lib/timeline/cast-name"

/** What the rule reads of a line (a CellData fits; so does a database row). */
type CharacterCell = { id: string; metadata?: Record<string, unknown> | null; cameraState?: CameraState; startTime?: number }

export interface InheritedCharacter {
  cellId: string
  /** The name to write: the line's own when it had one, else the taken one. */
  castName: string
  /** Set only when the camera is being filled in. */
  cameraState?: CameraState
}

export interface PlanInheritedCharactersArgs {
  /** The Dub's lines. */
  dubLines: readonly CharacterCell[]
  /** Heard line id → the subtitle lines it performs. */
  textForCue: ReadonlyMap<string, readonly string[]>
  /** The Subtitles file's lines by id. */
  subtitles: ReadonlyMap<string, CharacterCell>
}

export function planInheritedCharacters({
  dubLines,
  textForCue,
  subtitles,
}: PlanInheritedCharactersArgs): InheritedCharacter[] {
  const out: InheritedCharacter[] = []
  for (const line of dubLines) {
    const ownName = ownCastName(line)
    const ownCamera = line.cameraState
    if (ownName && ownCamera) continue
    const linked = (textForCue.get(line.id) ?? [])
      .map((id) => subtitles.get(id))
      .filter((c): c is CharacterCell => Boolean(c))
      .sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0))
    if (linked.length === 0) continue
    const names = [...new Set(linked.map(ownCastName).filter((n): n is string => n !== null))]
    const name = ownName ?? (names.length === 1 ? names[0] : null)
    // Nothing to write without a name: `cast.assign` sets both together, and a
    // camera on a line nobody is named on would be a camera for no one.
    if (!name) continue
    const camera = ownCamera ? undefined : mergeCamera(linked.map((c) => c.cameraState))
    if (ownName && !camera) continue
    out.push({ cellId: line.id, castName: name, ...(camera ? { cameraState: camera } : {}) })
  }
  return out
}
