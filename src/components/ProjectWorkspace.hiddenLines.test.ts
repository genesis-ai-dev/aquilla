/**
 * AQU-2503 (Sam, Nov 9): a hidden line is gone from the media side, for
 * everyone — "we essentially remove that chip/cell entirely".
 *
 * The workspace reads its lines once (`legacyCells`) and filters them once
 * (`mediaPlainCells`); every media list hangs off that: the timeline and its
 * merged lines, the bottom bar and Play, the film's dub driver, the Station's
 * Insert list, the Voices panel and its clone list, and the caption tracks
 * read from other files. No role or preference is asked: a contributor never
 * learns that hiding exists, and a lead finds hidden lines in the Text table
 * (and, with "Show hidden cells" on, at the timeline's marker).
 *
 * The workspace has no render harness (it is twenty thousand lines of hooks),
 * so this pins the wiring in its source, as ProjectWorkspace.timelinePlayGate
 * does; the filter itself is lib/timeline/media-lines.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const source = readFileSync(join(__dirname, "ProjectWorkspace.tsx"), "utf8")
const squash = (s: string) => s.replace(/\s+/g, " ")
const src = squash(source)
/** Whether the source holds `text` (named on failure, rather than printing the whole file). */
const has = (text: string) => expect(src.includes(text), text).toBe(true)
const lacks = (text: string) => expect(src.includes(text), text).toBe(false)
const matches = (re: RegExp) => expect(re.test(src), String(re)).toBe(true)

describe("the workspace's media lines leave hidden lines out (AQU-2503)", () => {
  it("filters once, where the lines are read, whatever the role", () => {
    has("const mediaPlainCells = useMemo( () => withoutHiddenLines(legacyCells), [legacyCells], )")
  })

  it("builds the timeline's merged lines (and so the timeline, the queue and the dub driver) from the filtered lines", () => {
    has("const audioMergedCells = useMemo( () => mergeCellsWithAudio(mediaPlainCells, workspaceAudioByCellId),")
    has("const dubDriverCells = audioCueCells ?? audioMergedCells")
  })

  it("hands the bottom strip the filtered lines when the timeline shows the whole file", () => {
    has("timelineBarLines({ timelineCells, mergedLines: audioMergedCells, plainLines: mediaPlainCells })")
    lacks("if (timelineCells === audioMergedCells) return legacyCells")
  })

  it("hands the audio toolbar's bar the filtered lines", () => {
    matches(/<VoicePlaybackBar cells=\{mediaPlainCells\}/)
  })

  it("filters a cue file's heard lines too, as a guard", () => {
    has("const audioCueCells = useMemo(() => (audioCueCellsAll ? withoutHiddenLines(audioCueCellsAll) : null), [audioCueCellsAll])")
  })

  it("the Station's Insert list and the Voices panel's clone list read the filtered lines", () => {
    has("const cloneVoiceCells = useMemo( () => (audioCueCells && audioCueCells.length > 0 ? [...audioMergedCells, ...audioCueCells] : audioMergedCells),")
    has("const stationCells = cloneVoiceCells")
    matches(/<VoiceSidebar cells=\{audioMergedCells\}/)
  })

  it("caption tracks read from other files leave those files' hidden cells out", () => {
    has("const timelineTextTracks = useMemo(() => textTracksWithoutHidden(timelineText.cellsByFile), [timelineText.cellsByFile])")
    has("textTrackCells={timelineTextTracks}")
  })

  it("keeps the unfiltered lines where a hidden line must still be found", () => {
    // The recorder (its own filter keeps the line it was opened on).
    has("cells={audioCueCellsAll ?? legacyCells}")
    // The export dialog's audio.
    has("audioCells={audioCueCellsAll ?? audioMergedAllCells}")
    // The script-alignment dialog.
    has("cells={audioMergedAllCells} getToken={getTokenForFile}")
    // What kind of file this is must not change when a line is hidden.
    has('hasMediaCells: audioMergedAllCells.some((c) => (c.medium ?? "text") === "media"),')
    has("hasSourceAudio: audioMergedAllCells.some((c) => sourceClipAudioForCell(c) != null),")
  })
})
