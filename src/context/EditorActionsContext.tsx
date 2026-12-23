/**
 * EditorActionsContext — pure pass-through "open a drawer/dialog" callbacks
 * for EditorTable rows.
 *
 * Perf/architecture review: these openers were drilled EditorTable ->
 * MemoizedRow -> EditorRow with no intermediate layer ever calling them
 * (header/toolbar/footnote tray don't touch them) — they just fattened the
 * ~40-prop row bag that React.memo diffs on every render. ProjectWorkspace
 * owns the actual drawer state (e.g. `commentsCellId`, `historyCellId`) and
 * renders the drawers OUTSIDE the table, so rows never needed to re-render
 * when these identities changed; they just needed a stable way to fire them.
 *
 * Scoped to the EditorTable subtree only — provided once at the EditorTable
 * render site in ProjectWorkspace, not at the app root.
 */

import { createContext, useContext, type ReactNode } from "react"
import type { MemberScope } from "@/lib/sync/member-scopes"

/** AQU-2426: what the Text view needs to offer Split into lines…. */
export interface SplitLinesActions {
  /** May this person split lines here (create lines, attach source audio). */
  canSplit: boolean
  /** Why this person may not transcribe here, or null. */
  block: import("@/lib/audio/transcribe-access").TranscribeBlock | null
  /** Open Split into lines… on this line, on At pauses or At sentences. The
   *  row's own cell, with its recordings: store cells carry none. */
  onSplitIntoLines(cellId: string, mode: "pauses" | "sentences", cell?: import("@/hooks/useCells").CellData): void
  /** Split this line at its pauses straight away, with a toast and Undo. */
  onSplitAtPauses(cellId: string, cell?: import("@/hooks/useCells").CellData): void
}

export interface EditorActionsContextValue {
  onInfractionClick?: (ruleId: string) => void
  onOpenComments?: (cellId: string) => void
  onOpenHistory?: (cellId: string) => void
  /**
   * AQU-777: open the attachments drawer scrolled to one attachment. Fired by
   * an attachment link under a cell. Here rather than on the row bag for this
   * module's whole reason: the workspace owns the drawer state and renders it
   * outside the table, so a row only needs a stable way to fire it.
   */
  onOpenAttachment?: (cellId: string, attachmentId: string) => void
  /**
   * AQU-777: this file's attachments, by cell id. Rows read their own group
   * out of it to render the links under the cell and count the rail's badge.
   *
   * ONE MAP FOR THE FILE, not a per-row array, and that is the point: a fresh
   * array per row would fail MemoizedRow's shallow compare for every rendered
   * row on every attach. The map identity changes only when the file's
   * attachments actually change.
   */
  attachmentsByCell?: ReadonlyMap<string, readonly import("@/lib/sync/cell-attachments-read-types").CellAttachmentRecord[]>
  /**
   * AQU-777: an attachment just landed on this cell, with a record shaped like
   * the server's. The workspace merges it optimistically so the link shows
   * before the outbox flush lands.
   */
  onAttachmentAdded?: (
    record: import("@/lib/sync/cell-attachments-read-types").CellAttachmentRecord,
  ) => void
  /** Opens the matching concept in the Terminology page. */
  onOpenTerminologyConcept?: (conceptId: string) => void
  onAiSetupNeeded?: () => void
  /** Open the recorder on a line, recording onto `slot` (the main track when
   *  absent) — the Recording tab's New take names its take's track. */
  onOpenRecording?: (cellId: string, slot?: string) => void
  /**
   * AQU-1758 / AQU-2291: "Train a voice from this recording" — New voice on
   * the Train voice tab, this line's take already added as its first
   * recording (the Recording tab's take; the timeline's take menu reaches the
   * same workspace handler). Absent for someone who may not make voices.
   */
  onTrainFromTake?: (cellId: string, audioId: string) => void
  /**
   * AQU-2212: a voice picked for a line (and accepted) acts on it — a
   * character, trained or ElevenLabs voice re-voices its take, an empty line reads its text, a stock voice
   * regenerates a generated take; never over a person's recording.
   */
  onLineVoicePicked?: (cell: import("@/hooks/useCells").CellData, voiceId: string) => void
  /** AQU-2212: the one-click "Change to …" / "Generate · …" for a line whose
   *  voice and take disagree (lib/audio/line-voice `lineVoicePending`). */
  onApplyLineVoice?: (cellId: string) => void
  /** AQU-2212: "Add a voice…" from a line's voice dropdown — New voice on
   *  Characters, the voice it adds cast on that line. */
  onAddVoiceForLine?: (cellId: string) => void
  /**
   * 2026-08-07 (wire b): a plain row click, when the timeline is stacked
   * above the table — points the timeline at this cell (select the chip,
   * center the track, cue playback paused). The workspace's impl no-ops
   * outside the stacked media lens; ref-wrapped so the value stays stable.
   */
  onMediaRowActivate?: (cellId: string) => void
  /**
   * 2026-08-07: the character gutter's PURE voice assignment (never
   * synthesizes). `scope` (Oct 23) says how far it reaches: this line, this
   * character's lines in the file, or the character in every episode — see
   * `CastScope`. Ref-wrapped in the workspace so the context value stays
   * identity-stable while cast data changes underneath. Returns false when
   * the pick was refused (no permission), so the Audio view doesn't act on it.
   */
  onAssignCastVoice?: (
    cell: import("@/hooks/useCells").CellData,
    voiceId: string,
    opts?: { scope?: import("@/lib/audio/character-cast").CastScope },
  ) => boolean | void
  /**
   * Matt's QA (2026-08-21): the inverse — take the character OFF a line
   * without putting another in its place. Returns the row to the NC ring.
   * Clears the voice-map entry and the line's cast NAME only; the camera
   * angle and the client's line number are sheet data and survive.
   * `scope: "file"` takes it off every line in the file sharing this cell's
   * cast name together. Removing a character is one file at a time, so the
   * picker never sends `"everywhere"` here.
   */
  onClearCastVoice?: (
    cell: import("@/hooks/useCells").CellData,
    opts?: { scope?: import("@/lib/audio/character-cast").CastScope },
  ) => void
  /**
   * How many lines in the file share this cast name — what the gutter
   * picker's "Every «name» line in this file" would change (Sam, 2026-09-28).
   * Asked only when the picker opens, never per row per render.
   */
  countCastLines?: (castName: string) => number
  /**
   * AQU-633: the current user's own lane/file scopes (empty/undefined =
   * unscoped). Rows gate the per-cell Validate affordance on this so a scoped
   * member isn't offered a guaranteed-403 validate on an out-of-scope cell.
   * Passed via context (not the ~40-prop row bag) since it changes rarely
   * (once on load) and every row reads it the same way.
   */
  myScopes?: MemberScope[]
  /**
   * AQU-646: a take just landed on this cell (mic or file upload). The
   * workspace uses it to give a text-less line a target row, so a recording
   * counts as translated work rather than an empty cell that happens to make
   * noise. Context rather than a row prop: rows only forward it, and it is
   * identity-stable in the workspace.
   */
  onTakeSaved?: (cellId: string, audioId?: string) => void
  /**
   * AQU-2432 (review, Nov 9): the number the text table's # column shows for
   * a line (null: it numbers it nothing), so the timeline's marker for a line
   * with no room calls the line what the table calls it. Identity-stable in
   * the workspace, like `onTakeSaved`.
   */
  lineNumberFor?: (cellId: string) => string | null
  /**
   * The cell's last recording was deleted from the Recording tab (2026-09-29)
   * — the same reset of the target row the recorder's delete triggers.
   * Identity-stable in the workspace, like `onTakeSaved`.
   */
  onLastTakeRemoved?: (cellId: string) => void
  /**
   * AQU-646 stage 3f: where this row's audio actually belongs.
   *
   * On a file with an audio-cue sibling a take hangs off the HEARD LINE that
   * performs the subtitle, in the cue sibling — never on the subtitle cell. The
   * mic already knew this (`onOpenRecording` redirects); the TTS button in the
   * same row did not, so a generated voice landed on the subtitle cell where
   * the timeline cannot draw it.
   *
   * Returns the cell itself in every arrangement without cues, and null when a
   * cue sibling exists but nothing is linked — there is genuinely nowhere to
   * put audio for that line, and writing it to the subtitle would hide it.
   * Context rather than a row prop: rows only forward it, and the workspace
   * keeps it identity-stable.
   *
   * CELLS, NOT IDS, AND THAT IS LOAD-BEARING. The row's voice button is a
   * REPLAY button as much as a generate one — it looks for an already-generated
   * clip before synthesizing anything. That lookup reads
   * `selectedGeneratedVoiceAudioId` and `attachments`, which live on the cue,
   * so handing back bare ids would leave it looking at the subtitle, finding
   * nothing, and re-synthesizing on every single press.
   *
   * ALL of them, in film order: one subtitle can be performed by several heard
   * lines and Sam's ruling (2026-08-25) is that each gets the whole line, so
   * nothing is left silent. Callers that can only write one — the microphone —
   * take the first.
   */
  audioHomeFor?: (
    cell: import("@/hooks/useCells").CellData,
  ) => readonly import("@/hooks/useCells").CellData[] | null
  /**
   * AQU-1271: the open file's cell store, for the add-to-terminology popover's
   * live match preview. The popover subscribes to it itself, so a commit
   * anywhere in the file re-renders only the open popover — passing rows a
   * cells array (or a getter) instead pinned the preview to whatever snapshot
   * the memoized row last rendered with. Context rather than a row prop: rows
   * only forward it, and the store object is identity-stable.
   */
  cellStore?: import("@/hooks/useActiveCellStore").CellStore
  /**
   * AQU-1068 item 5: the source cell's menu — the structural actions behind
   * its entries, and the two facts about timing it has to know.
   *
   * These are HERE rather than on the row for the reason this module exists.
   * The reasons an entry is unavailable are per-row and travel down as plain
   * strings, which React.memo compares happily; the actions are the same
   * three functions for every row in the file, and threading a fresh closure
   * per row through `MemoizedRow` would re-render every rendered row on every
   * store bump — the whole-file churn round 6 of this PR went into removing.
   *
   * The workspace keeps all five identity-stable.
   */
  /** Insert a line into a silence on a TIMED file — the span comes from the
   *  gap the row is offering, already filtered and floored. */
  onAddLineAt?: (startSec: number, endSec: number) => void
  /** Insert a cell beside this one on a file with no clock, where the anchor
   *  chain is the order and there is always room. */
  onInsertCellBeside?: (cellId: string, position: "above" | "below") => void
  /** Take this cell out, after the confirmation its inventory earns. */
  onRemoveCell?: (cellId: string) => void
  /**
   * AQU-1759: preview splitting this cell at its quotation marks, so each
   * speaker gets a line (and a voice) of their own. Opens the workspace's
   * confirmation; nothing is written until it is confirmed.
   */
  onSplitAtQuotes?: (cellId: string) => void
  /**
   * AQU-2426: splitting a line of source audio into lines, and the "Not split
   * into lines yet" notice on a whole recording over about a minute. Absent:
   * no recording on this file can be split here.
   */
  splitLines?: SplitLinesActions
  /**
   * AQU-1422: park this cell, or bring it back. The reversible sibling of
   * `onRemoveCell` — nothing is deleted, so it needs no confirmation and no
   * Maintainer: the source text, every lane's translation, recordings, comments
   * and validations are all still there and come back untouched.
   *
   * Absent ⇒ this person may not park cells here at all (the same gate as
   * "Edit text": Project Lead and up on a cloud project whose source is neither
   * live-linked nor DCS-pinned).
   */
  /** AQU-2503: showing asks first when there is a choice to make, unless
   *  `ask` is false (the extension API: it shows with the default). */
  onSetCellHidden?: (cellId: string, hidden: boolean, opts?: { ask?: boolean }) => void
  /**
   * AQU-2308: open "Set a new milestone…" with this cell as the range's start.
   *
   * Only the cell is passed. The other edge, the file's cell order and its
   * divisions all live in the workspace, which owns the store — so the row
   * says which line the menu was opened on and nothing else, and a shift-click
   * selection is read where the order to resolve it against exists.
   *
   * Absent ⇒ nobody here may set milestones (below Maintainer, or a
   * live-linked downstream project), and the entry is not drawn at all.
   */
  onSetMilestone?: (cellId: string) => void
  /** Retime one line. The workspace's handler owns the lock check and the
   *  media-vs-text choice of event, so the menu adds nothing to it. */
  onRetimeCell?: (cellId: string, startSec: number, endSec: number) => void
  /**
   * AQU-646's project-wide lock on imported timings, and whether this person
   * can lift it. Scalars that change about once a session, so they cost the
   * subtree nothing to read here — the same argument `myScopes` above makes.
   */
  timingLocked?: boolean
  canUnlockTiming?: boolean
  /** AQU-2204: the open file follows its recordings, so no source times are
   *  shown — a line's "Edit timestamps" is unavailable, with the reason. */
  followsRecordings?: boolean
  /** Takes a maintainer to the setting that holds the lock. Deliberately not
   *  a toggle: the lock is project-wide, so they should see its scope before
   *  changing it (Sam, 2026-09-09). */
  onOpenTimingSettings?: () => void
  /**
   * COMEANDSEE slice 1 (board 80, Q95): Pull linked text, on a Dub file only.
   * Absent on every other file. The row still applies its own `editable` gate
   * before offering the entry; `offered` answers only "is there something to
   * pull into this line". Both readers take the line's current text from the
   * row, which has it, so the workspace never reads the store per row.
   */
  pullLinkedText?: PullLinkedTextActions
}

export interface PullLinkedTextActions {
  /** The line is empty and its linked subtitles have text in this language. */
  offered(cellId: string, text: string): boolean
  /** Fill this one line (the row's ⋯ › Pull linked text). */
  pull(cellId: string): void
  /** The line holds exactly its linked subtitles' text: the "pulled from" mark. */
  holdsLinked(cellId: string, text: string): boolean
  /** The Subtitles file's name, for the mark. */
  subtitlesName: string
  /**
   * COMEANDSEE slice 2 (board 80 I): the line was pulled, and its linked
   * subtitles' text has changed since — "subtitle changed · Pull again",
   * drawn instead of the "pulled from" mark. False without a pull record
   * (never pulled, emptied since, or an older server), which is slice 1.
   */
  changedFor(cellId: string, text: string): boolean
  /**
   * Board 80 I / I2: Pull again. An untouched line (it still holds exactly
   * what was pulled) is refilled at once, as one Undo step; a line edited
   * since the pull asks first ("Pull again into line N?").
   */
  pullAgain(cellId: string): void
}

const EditorActionsContext = createContext<EditorActionsContextValue>({})

export function useEditorActions(): EditorActionsContextValue {
  return useContext(EditorActionsContext)
}

export function EditorActionsProvider({
  value,
  children,
}: {
  value: EditorActionsContextValue
  children: ReactNode
}) {
  return (
    <EditorActionsContext.Provider value={value}>
      {children}
    </EditorActionsContext.Provider>
  )
}
