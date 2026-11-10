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

describe("bringing a hidden line back (AQU-2503)", () => {
  /** The source of `name`'s body, from its declaration to the next one at its depth. */
  const bodyOf = (marker: string) => {
    const start = source.indexOf(marker)
    expect(start, marker).toBeGreaterThan(-1)
    const next = source.indexOf("\n  const ", start + marker.length)
    return squash(source.slice(start, next === -1 ? undefined : next))
  }

  it("Show cell asks first; Hide does not", () => {
    has("setCellHiddenRef.current = (cellId, hidden, opts) => { if (hidden) hideCellRef.current(cellId) else requestShowCellRef.current(cellId, opts) }")
  })

  it("Hide puts the next line back on its own start, following the recordings, in the same Undo step (DECISIONS 9)", () => {
    const hide = squash(source.slice(source.indexOf("hideCellRef.current = (cellId) => {"), source.indexOf("requestShowCellRef.current = (cellId, opts) => {")))
    expect(hide).toContain('const places = timingMode === "audioFirst" ? hideLineResets({')
    expect(hide).toContain("fileLines: mergeCellsWithAudio(getActiveCells(), audioValidationByCellIdRef.current)")
    expect(hide).toContain("if (places.length === 0) { void handleSetCellHidden(cellId, true) return }")
    expect(hide).toContain("void hideLineWithResets({")
  })

  it("plans from the lines read on demand, so the window opens from the Text view with no timeline on screen", () => {
    const plan = bodyOf("const planShowCell = (cellId: string): ShowLinePlan => {")
    expect(plan).toContain("const fileLines = mergeCellsWithAudio(getActiveCells(), audioValidationByCellIdRef.current)")
    expect(plan).not.toContain("audioMergedCells")
    expect(plan).not.toContain("timelineCells")
  })

  // Review (Nov 10), finding 7: on a file with a cue file, following the
  // recordings, the timeline (TimelineEditor's layout) and Play
  // (timelineCells) lay out the file's own lines. The planner and Hide's reset
  // lay out the same lines, so "Show cell" asks there too.
  it("plans from the lines the timeline lays out — the file's own, with a cue file too", () => {
    lacks("audioCueSibling ? (audioCueCellsAll ?? []) : null")
    has("const showLineHeardLines = (): CellData[] | null => null")
  })

  it("renders the window with the workspace's own dialogs, outside the timeline", () => {
    const removal = source.indexOf("open={pendingCellRemoval !== null}")
    const window = source.indexOf("{pendingShowLine && (")
    expect(removal).toBeGreaterThan(-1)
    expect(window).toBeGreaterThan(removal)
    // Not inside the timeline's own block.
    const timeline = source.indexOf("<TimelineEditor")
    const timelineEnd = source.indexOf("/>", source.indexOf("textTrackCells={timelineTextTracks}"))
    expect(window < timeline || window > timelineEnd).toBe(true)
  })

  it("Cancel and Escape keep the line hidden: closing writes nothing", () => {
    has("onCancel={() => setPendingShowLine(null)}")
  })

  it("Make room for it, or nothing to choose, is today's plain show step; any other choice is one group step", () => {
    const apply = bodyOf("const applyShowChoice = (cellId: string, choice: ShowChoice | null): Promise<unknown> => {")
    expect(apply).toContain("if (!choice || !showWritesAnything(choice.writes)) return handleSetCellHidden(cellId, false)")
    expect(apply).toContain("return showLineWithWrites({")
  })

  it("the extension API shows with the default and no window", () => {
    const ext = squash(readFileSync(join(__dirname, "tools", "useExtensionEditorRev4.tsx"), "utf8"))
    expect(ext.includes("a().onSetCellHidden(cellId, hidden, { ask: false })")).toBe(true)
    has("if (plan.kind === \"show\" || opts?.ask === false) { void applyShowChoice(cellId, plan.kind === \"choose\" ? plan.choices[0] : null) return }")
  })

  it("Undo of Hide never opens the window (DECISIONS 7): the row step shows the line directly", () => {
    has("setHidden: async (cellId, hidden) => { await applyCellHidden(cellId, hidden) },")
  })
})

describe("the lead's marker (AQU-2503, drawing 6)", () => {
  it("hands the timeline hidden lines only for someone who may hide lines with Show hidden cells on", () => {
    has("leadHiddenLines({ showHidden: showHiddenCellsPref, mayHide: mayParkCellsInProject, lines: legacyCells })")
    has("hiddenLines={timelineHiddenLines}")
  })

  it("its Show cell goes through the same requestShowCell", () => {
    has("const handleShowHiddenLine = useCallback((cellId: string) => requestShowCellRef.current(cellId), [])")
    has("onShowHiddenLine={handleShowHiddenLine}")
  })
})

// Review (Nov 10), finding 2: the queue and the film's driver stop a take, or
// move on, only for a line that became HIDDEN — the workspace tells them which
// lines are, so a re-read or any other change to the lists never reads as
// "these lines are gone".
describe("the hidden lines are published to playback (review, finding 2)", () => {
  it("publishes the open file's hidden lines, and its heard lines', to the queue", () => {
    has("[...legacyCells, ...(audioCueCellsAll ?? [])].filter(isHiddenCell).map((c) => c.id).join(\"\\u0000\")")
    has("setQueueHiddenLines(new Set(hiddenLineKey ? hiddenLineKey.split(\"\\u0000\") : []))")
  })
})

describe("under a film, the driver is handed every new list (review, finding 1)", () => {
  it("with no gate, so a hidden line's take is stopped there too", () => {
    has("useEffect(() => { updateExternalDubCells(dubDriverCells) }, [dubDriverCells])")
  })
})

// Review (Nov 10), finding 10.
describe("Show line plans again (review, finding 10)", () => {
  it("works the plan out again when Show line is pressed, and asks again when it changed", () => {
    has("const settled = confirmShowPlan(plan, planShowCell(cellId), id)")
    has('if (settled.kind === "ask") { setPendingShowLine({ cellId, plan: settled.plan, fileId, changed: true }) return }')
  })

  it("never writes to another file: a file switch closes the window, and a window from another file applies nothing", () => {
    has("useEffect(() => { setPendingShowLine(null) }, [activeFileId])")
    has("if (fileId !== activeFileId) return")
  })
})
