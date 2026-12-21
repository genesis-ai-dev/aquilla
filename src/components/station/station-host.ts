// What the Station needs from the workspace (AQU-2327). The workspace owns
// every write — the same trim, vote and history paths the timeline uses — so
// the Station never grows a second way to change a take.

import type { CellData } from "@/hooks/useCells"
import type { SyncTokenFetcher } from "@/lib/audio/peaks-loader"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { HistoryResult } from "@/lib/history/history"
import type { TakeLevel } from "@/lib/history/take-steps"
import type { ClearResult, EvenOutOptions, EvenOutResult, TakeRef } from "@/lib/audio/even-out"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { InsertChoice } from "./StationEdits"

export interface StationTake {
  /** The file that holds the take (a cue sibling for a linked take). */
  fileId: string
  cell: CellData
  att: CodexCellAttachment
  /**
   * AQU-2503 (Sam's call, review Nov 10, finding 11): a hidden line that plays
   * the same recording. It follows a save that reaches every line the person
   * can see — so, shown again, it never plays an old version — and is never
   * listed or counted to them (`stationSaveReach`).
   */
  hidden?: boolean
}

export interface StationHost {
  project: ProjectRecord
  username: string
  /** May this person change takes here (the trim event's own role rule)? */
  editable: boolean
  getSyncToken: SyncTokenFetcher
  /** The take as it reads now, through the workspace's own resolver. */
  readTake(cellId: string, audioId: string): StationTake | null
  /** How a line is named: "line 331", or a verse reference. */
  lineName(cellId: string): string
  /** The take's track colours (take-colors.ts). */
  trackVars(fileId: string, slot: string | undefined): Record<string, string>
  /** Whether you may approve this take, and whether you have. */
  voteState(cellId: string, audioId: string): { canVote: boolean; voted: boolean; auto?: boolean }
  vote(cellId: string, audioId: string, validated: boolean): Promise<void>
  /** Trim, recorded as one Undo step (the timeline's own edge-drag path). */
  trim(cellId: string, audioId: string, trims: { trimStartMs?: number; trimEndMs?: number }): Promise<void>
  /** AQU-2327: the take's volume and fades, as one Undo step (`take.gain`). */
  setLevel(cellId: string, audioId: string, level: TakeLevel): Promise<void>
  /** AQU-2664: even out these takes' loudness (default −16 LUFS) as one Undo
   *  step, measuring any not yet measured; null when there is no project.
   *  Build the list with `takesToEvenOut` (a file, a track, tracks). */
  evenOut?(takes: readonly TakeRef[], opts?: EvenOutOptions): Promise<EvenOutResult | null>
  /** AQU-2664: take evening out off these takes, as one Undo step. */
  clearEvenOut?(takes: readonly TakeRef[]): Promise<ClearResult | null>
  /** AQU-2664 (board 73D): the Station's Clear on the take open here, with its
   *  toast ("Take 2 on 694 is no longer evened. Your volume (−2 dB) is kept."). */
  clearEvenOutTake?(cellId: string, audioId: string, names: { take: string; line: string; volume: string }): Promise<ClearResult | null>
  /** Item 2 / slice 9: clean the take's noise into a new version (the Remove
   *  noise action, keeping its track, kept part and places); its new id. */
  removeNoise(cellId: string, audioId: string): Promise<string | null>
  /** Item 2 / slice 9: change the voice of the take open here into a new
   *  version (AQU-2499: this take, not the main track's); a reason when it
   *  can't, else null. */
  changeVoice(cellId: string, audioId: string): string | null
  /** AQU-2493 (review, Nov 9): is the take's track a layer (music, effects,
   *  ambience)? There its sound follows its clip's start in both timings. */
  takeIsLayer(fileId: string, slot: string | undefined): boolean
  /** How many approvals a recording needs in this project. */
  approvalsNeeded: number
  /** Stop the timeline and any other player before the Station plays. */
  pauseOtherPlayback(): void
  /** Say what Undo did, as the top bar's History does. */
  reportHistory(which: "undo" | "redo", result: HistoryResult): void
  /** The language the person is working in (a take's lane), if not the default. */
  lane?: string
  /** The take that plays in a slot of a line now (a split take's first piece). */
  selectedIn(cellId: string, slot: string): string | null
  /** A file's name, for the Undo step. */
  fileName(fileId: string): string | null
  /** Q3: what "From the library" offers — this file's other recordings, the
   *  open line's own first. */
  insertChoices(fileId: string, cellId: string, exceptUrl: string): InsertChoice[]
  /** Every live take in the file that plays the same stored recording, the
   *  open one included: where it is "placed" (slice 6). */
  placementsOf(fileId: string, url: string): StationTake[]
}
