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
    // The merge with dev's film bundle: the heard lines of the milestone on
    // the timeline, themselves read from the filtered heard lines.
    has("const dubDriverCells = timelineHeardCells ?? audioMergedCells")
    has("heardLinesOfMilestone(audioCueCells, timelineCells, timelineLines, timelineMilestoneLines, cueLinks.textForCue)")
  })

  it("hands the bottom strip the filtered lines when the timeline shows the whole file", () => {
    has("stripLinesFor(playbackCells, timelineCells, audioMergedCells, mediaPlainCells)")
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
    has("recorderLinesFor(timelineHeardCells, audioCueCellsAll, legacyCells, recordingCellId)")
    has("audioCueCellsAll ?? legacyCells,")
    // The export dialog's audio.
    has("audioCells={audioCueCellsAll ?? exportAudioCells}")
    has("? audioMergedAllCells : linesWithRecordings(legacyCells, workspaceAudioByCellId, audioValidationByCellId)")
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
    has("setCellHiddenRef.current = (cellId, hidden, opts) => { if (hidden) void handleSetCellHidden(cellId, true) else requestShowCellRef.current(cellId, opts) }")
  })

  // Review (Nov 10), finding 6: DECISIONS 9 lives where the hidden state
  // changes — every hide on this device goes through applyCellHidden — in
  // either timing, and the Hide's step carries what it moved.
  it("every hide puts the next line back on its own start, in either timing", () => {
    const apply = bodyOf("const applyCellHidden = useCallback(")
    expect(apply).toContain("const heals = hidden ? (opts?.heals ?? hideResetsRef.current.plan(cellId)) : []")
    expect(apply).toContain('{ write: () => hideResetsRef.current.apply(heals, "after"), putBack: () => hideResetsRef.current.apply(heals, "before") }')
    // A refused Show or Hide puts back the reset and whatever the caller wrote
    // with it — `changeVisibility`, run in lib/history/show-line-steps.test.ts
    // with the real step handlers.
    expect(apply).toContain("step: opts?.step, }, [reset, opts?.writtenWith])")
    expect(apply).toContain("const ok = await changeVisibility({")
    const plan = squash(source.slice(source.indexOf("hideResetsRef.current = {"), source.indexOf("requestShowCellRef.current = (cellId, opts) => {")))
    expect(plan).not.toContain("timingMode")
    expect(plan).toContain("hideLineResets({")
  })

  it("Hide cell records the reset on its own step; the row step's hide resets and keeps what it moved", () => {
    const hide = bodyOf("const handleSetCellHidden = useCallback(")
    expect(hide).toContain("const heals = hidden ? hideResetsRef.current.plan(cellId) : []")
    expect(hide).toContain("const data: RowHiddenData = { cellId, hidden, ...(heals.length > 0 ? { heals } : {}) }")
    // Fourth review (Nov 10), finding 7: the step is the one a later refusal
    // takes off Undo and Redo.
    expect(hide).toContain("const applying = applyCellHidden(cellId, hidden, { heals, step: data })")
    // Every step's Show or Hide is one function, for both kinds of step.
    has("const setLineHidden = async (id: string, hidden: boolean, writtenWith?: WrittenWith, step?: object) => { const heals = hidden ? hideResetsRef.current.plan(id) : [] const ok = await applyCellHidden(id, hidden, { heals, writtenWith, step }) return { ok, heals } }")
    has("setHidden: setLineHidden, putBack: (heals) => placesPutBack({ readTake: readAtt, applyPlace: applyTakePlace }, heals),")
    has("setHidden: setLineHidden, })")
  })

  it("a Show with writes is one all-or-nothing step", () => {
    has("...showLineStepHandlers(showLineStepContext()),")
  })

  // Third review (Nov 10), Rule 2. What a Show or Hide does — the role check
  // before anything is painted, a refusal matched to its own event and heard
  // whenever it comes, the exact put-back, one message — is `changeVisibility`
  // and `settleOwnEvent`, run in lib/history/show-line-steps.test.ts and
  // lib/sync/settle-own-event.test.ts (through the real outbox). Pinned here,
  // because the workspace has no render harness: that the one hide wires them
  // — the menus' own role check, its own event settled with a later refusal
  // heard, the line read back as every refused edit is, the outbox's banner
  // not raised for it too, and the message by kind, saying "show" for a Show.
  it("the one hide wires changeVisibility: the role check, its own event, the read-back, one message", () => {
    lacks("editor.showLine.refusedToast")
    lacks("onRejected: () => { refused = true restore() failed() },")
    const apply = bodyOf("const applyCellHidden = useCallback(")
    expect(apply).toContain("mayChange: mayParkCellsInProject,")
    expect(apply).toContain("refusedLater: (r) => { if (cellStore.getFileId() !== fileId) return false refusedLater(r) return true },")
    expect(apply).toContain("readCellsBack(projectId, fileId, [cellId]) if (eventId) void acknowledgeOutboxEvents([eventId])")
    expect(apply).toContain('? (hidden ? t("editor.hideCell.forbiddenToast") : t("editor.showCell.forbiddenToast")) : (hidden ? t("editor.hideCell.failedToast") : t("editor.showCell.failedToast")),')
  })

  // A refusal that comes in a later send is heard from both tab-wide sources:
  // a 4xx through the refused-edit listener, a 403 from the quarantined records.
  // Fourth review (Nov 10), finding 5: one nobody waits on any more (after a
  // reload, or once its file was left) is the general refused-edit
  // read-back's — the line read again from the server, and said once.
  it("later refusals reach the change waiting on them, from both tab-wide sources; the rest are read back as any refused edit", () => {
    has("const taken = new Set(eventsRefusedLater(entries)) const refused = laneWriteRejections(entries.filter((entry) => !taken.has(entry.id)))")
    has("if (isLaneWriteKind(entry.kind)) {")
    has("if (restore.size > 0) readCellsBack(projectId, fileId, [...restore])")
    has("eventsRefusedLater(forbiddenRecords.map((r) => ({ id: r.id, status: r.lastError?.status ?? 403, reason: r.lastError?.reason })))")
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
  // lay out the same lines, so "Show cell" asks there too. The choice is a
  // constant here, so this pin is all that can be checked of it without a
  // render harness; what follows from it is run in show-line.test.ts ("a file
  // with a cue file whose own lines are laid out").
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

  it("Make room for it, or nothing to choose, is today's plain show step; any other choice is one step with its writes", () => {
    const apply = bodyOf("const applyShowChoice = (cellId: string, choice: ShowChoice | null): Promise<unknown> => {")
    expect(apply).toContain("if (!choice || !showWritesAnything(choice.writes)) return handleSetCellHidden(cellId, false)")
    expect(apply).toContain("return showLineWithWrites(showLineStepContext(), {")
  })

  it("the extension API shows with the default and no window", () => {
    const ext = squash(readFileSync(join(__dirname, "tools", "useExtensionEditorRev4.tsx"), "utf8"))
    expect(ext.includes("a().onSetCellHidden(cellId, hidden, { ask: false })")).toBe(true)
    has("if (plan.kind === \"show\" || opts?.ask === false) { void applyShowChoice(cellId, plan.kind === \"choose\" ? plan.choices[0] : null) return }")
  })

  it("Undo of Hide never opens the window (DECISIONS 7): the row step shows the line directly", () => {
    has("setHidden: setLineHidden, putBack:")
    const rowSteps = bodyOf("      ...rowStepHandlers({")
    expect(rowSteps).not.toContain("requestShowCell")
  })
})

// Review (Nov 27), finding 7 (lib/timeline/media-lines.test.ts): Play, Space
// and the bars start from the selected line, or the next shown after it.
describe("where Play starts once the selected line is hidden", () => {
  it("every start reads the one answer", () => {
    has("startLineFor(timelineSelectedCellId, legacyCells, timelineCells)")
    // …and on to the heard line a subtitle row plays from (dev's `playStartLineId`).
    has("const start = timelineStartCellId")
    has("playbackCells.findIndex((c) => c.id === timelinePlayStartId)")
    lacks("startCellId={timelineSelectedCellId}")
  })
})

describe("the lead's marker (AQU-2503, drawing 6)", () => {
  it("hands the timeline hidden lines only for someone who may hide lines with Show hidden cells on", () => {
    has("leadHiddenLines({ showHidden: showHiddenCellsPref, mayHide: mayParkCellsInProject, lines: pageLines })")
    has("hiddenLines={timelineHiddenLines}")
  })

  // Review (Nov 27), finding 1: split into milestones, the timeline lays out
  // one page; a hidden line on another page has no place on it, and its
  // marker piled up at the page's edge. Only the page's own are handed in.
  it("split into milestones, marks only the hidden lines of the page the timeline shows", () => {
    has("const pageLines = timelineCellsForMilestoneSplit(legacyCells, { split: splitByMilestone, milestones: milestonePages, milestoneKey: chosenScopeKey, })")
  })

  it("its Show cell goes through the same requestShowCell", () => {
    has("const handleShowHiddenLine = useCallback((cellId: string) => requestShowCellRef.current(cellId), [])")
    has("onShowHiddenLine={handleShowHiddenLine}")
  })
})

// Third review (Nov 10): playback is told, whenever the lines change, which
// are gone from their file — hidden or removed. What it is told is run against
// the real cell store in lib/timeline/media-lines.test.ts (`linesGoneIn`), and
// what the queue does with it is the case table in
// lib/audio/play-queue.line-changes.test.tsx, through the real queue and strip.
// Pinned here, because the workspace has no render harness: that the answer
// is read from the store itself (which every view keeps, unlike the media
// lines, which the Text view leaves empty) on every change of the store, and
// is not published while the file is being read again.
describe("playback is told which lines are gone, in every view", () => {
  // Fourth review (Nov 10), finding 2: not while the file is read or read
  // again — page by page, the store holds only some lines, and a line it does
  // not hold is gone (lib/timeline/media-lines.test.ts). Fifth review,
  // finding 1: nor while that read has failed half way.
  it("from the store, on every change of it, never while the file is read, read again, or its read failed", () => {
    has("if (cellsLoading || cellsRefreshing || cellsError) return")
    has("}, [activeFileId, cellStore, cellStoreVersion, heardHiddenKey, heardFileId, cellsLoading, cellsRefreshing, cellsError])")
  })

  // Fifth review (Nov 10), finding 2, and the browser pass (Nov 10), 11b and
  // 11d: told only while the store positively holds the open file, about it
  // and its heard lines' file, so a line of the file Play all plays on after
  // another is opened keeps its answer (lib/timeline/media-lines.test.ts,
  // play-queue.line-changes.test.tsx, play-queue.file-switch.test.tsx).
  it("about the open file, saying which files the answer is about", () => {
    has("const heardFileId = audioCueSibling?.id ?? null")
    has("const told = readAtVersion(cellStoreVersion, () => linesGoneIn(cellStore, { openFileId: activeFileId ?? null, heardHidden: new Set(heardHiddenKey ? heardHiddenKey.split(\"\\u0000\") : []), heardFileId, })) if (told) setQueueLinesGone(told.isGone, told.files)")
  })

  // Browser pass (Nov 10), 11b and 11d: Play all carries on into the next
  // chapter of the book that is open only (run with the real queue in
  // play-queue.line-changes.test.tsx).
  it("Play all carries on into the next chapter of the book that is open", () => {
    has("? { fileId: activeFileId ?? null, chapters: milestoneChapters, cells: timelineLines, onScreen: timelineChapter, oneMilestone: true }")
    has("? { fileId: activeFileId ?? null, chapters: timelineScopes, cells: timelineLines, onScreen: timelineChapter, oneMilestone: false }")
    // Question 59: with Skip off it carries on into an unrecorded chapter too.
    has("const next = carryPlayAllOn(chapterRunRef.current, ctx, ran, getSkipSilentLinesPref()) if (next) setChosenScopeKey(next.key)")
  })
})

describe("under a film, the driver is handed every new list (review, finding 1)", () => {
  it("with no gate, so a hidden line's take is stopped there too", () => {
    has("useEffect(() => { updateExternalDubCells(dubDriverCells) }, [dubDriverCells])")
  })
})

// Review (Nov 10), finding 10. What a press does — plans again from the lines
// as they are, asks again when the plan changed, nothing in another file or
// once the line is shown — is `pressShowLine`, run with the real planner in
// lib/timeline/show-line.test.ts ("pressing Show line"). Pinned here: that the
// window's Show line goes through it, planning from the lines read now.
describe("Show line plans again (review, finding 10)", () => {
  it("the window's Show line is pressShowLine, planning again from the lines read now", () => {
    has("const settled = pressShowLine({ shown: plan, choiceId: id, openedInFileId: fileId, openFileId: activeFileId ?? null, stillHidden: Boolean(getActiveCell(cellId)?.hidden), replan: () => planShowCell(cellId), })")
    has('if (settled.kind === "nothing") return if (settled.kind === "ask") { setPendingShowLine({ cellId, plan: settled.plan, fileId, changed: true, choiceId: id }) return } void applyShowChoice(cellId, settled.choice)')
  })

  // Question 33 (d), Sam's pick: asked again, the window starts on the
  // person's choice while it is still offered — run in ShowLineDialog.test.tsx
  // ("asked again"); pinned here, the workspace handing it on.
  it("asked again, the window is handed the choice the person had made", () => {
    has("initialChoice={pendingShowLine.choiceId}")
  })

  it("a file switch closes the window", () => {
    has("useEffect(() => { setPendingShowLine(null) }, [activeFileId])")
  })
})

// Review (Nov 10), finding 3: hidden lines are not work on the media side
// either — the bulk audio actions' counts, their cost steps and their runs
// leave them out, in the Text view and the Media view alike (the menu is the
// workspace's), with the one filter.
//
// Pins, not runs (second review): the file menu's runs are closures inside
// the workspace — each reads the session, the sync tokens, the toasts and the
// stores — and the workspace has no render harness, so only their wiring can
// be checked here. The filter itself is run in lib/timeline/media-lines, and
// the Transcribe view's own "Transcribe all" and "Clean up selected" are run
// in TranscribeEditor.test.tsx.
describe("the bulk audio actions leave hidden lines out (review, finding 3)", () => {
  it("their shared lines, so the synth targets, the counts and the change-voice plan and cost do", () => {
    has("const batchAudioCells = useMemo(() => withoutHiddenLines(batchAudioCellsAll), [batchAudioCellsAll])")
    has("resolveSynthTargets(textViewAudioCells, cueLinkArgs)")
    has(": withoutHiddenLines(linesWithRecordings(readAtVersion(cellStoreVersion, getActiveCells), workspaceAudioByCellId, audioValidationByCellId)),")
    // AQU-2523: the two counts, each in its own memo.
    has("for (const c of audioCueCells ?? batchAudioCells) if (needsTranscription(c, queuedTranscripts)) untranscribed++")
    has("const plan = planChangeVoiceAll(audioCueCells ?? batchAudioCells, tts.laneSettings)")
    has("return planChangeVoiceAll(audioCueCells ?? batchAudioCells, tts.laneSettings)")
  })

  it("Validate all recordings: its count and its run", () => {
    has("audioCueCells ?? withoutHiddenLines(mergeCellsWithAudio(readAtVersion(cellStoreVersion, getActiveCells), audioValidationByCellId))")
    // The run reads its lines again after the outbox settles (useBatchAudioValidation's `readLines`).
    has("return withoutHiddenLines(mergeCellsWithAudio(audioCues && audioCueCells ? audioCues : getActiveCells(), new Map(Object.entries(cells))))")
  })

  it("Transcribe all recordings and Change voice for all: their runs", () => {
    has("const cells = audioCueCells ?? withoutHiddenLines(mergeCellsWithAudio(getActiveCells(), workspaceAudioByCellId))")
    has("cells: audioCueCells ?? withoutHiddenLines(fileCells),")
  })

  it("Apply to all «name» lines counts only lines that are not hidden", () => {
    has("getActiveCells().filter((c) => isVisibleCell(c) && c.metadata && (c.metadata.cast_name as unknown) === castName).length")
  })

  it("the Transcribe view shows hidden lines only to someone who may hide them, with Show hidden cells on, numbered as the Text table", () => {
    has("cells={showHiddenCellsPref && mayParkCellsInProject ? batchAudioCellsAll : batchAudioCells}")
    has("lineNumberFor={lineNumberFor}")
  })
})

// Review (Nov 10), finding 11 (Sam's call): the Station's placements are read
// from every line, a hidden one flagged, so a save everywhere reaches it.
describe("the Station's placements (review, finding 11)", () => {
  it("are read from every line, hidden ones flagged; the Insert list stays without them", () => {
    has("for (const cell of [...audioMergedAllCells, ...(audioCueCellsAll ?? [])]) {")
    has("if (att) out.push({ fileId: fileOf(cell.id, fileId), cell, att, ...(isHiddenCell(cell) ? { hidden: true } : {}) })")
    has("for (const cell of stationCells) { for (const att of Object.values(cell.attachments ?? {})) {")
  })

  // Second review (Nov 10), finding 8: a hidden heard line's placement is in
  // the cue file, as a shown one's is.
  it("name a heard line's file from every heard line, hidden ones too", () => {
    has("audioCueCellsAll?.some((c) => c.id === id) && audioCueSibling ? audioCueSibling.id : (activeFileId ?? fallback)")
  })
})
