/**
 * Importing the client's character spreadsheet onto a file's lines.
 * (AQU-646 stage 6)
 *
 * This replaced the ImportDialog's "Cell labels / cast" panel (removed
 * 2026-09-01). That one round-tripped a template WE generated, keyed by our own
 * cell refs — "download, fill in, re-upload" — which never worked for subtitle
 * files, whose cells carry no reference. This takes a FOREIGN file the client
 * authored, keyed by timestamp. Everything after the row→cell match is shared
 * with the rest of the cast machinery: `splitCastName`, `emitCastAssign`, and
 * the camera state it carries.
 *
 * TWO STEPS ON PURPOSE, like the audio-VTT dialog: the file is parsed and its
 * effect reported BEFORE anything is written. 650 cast assignments are not a
 * thing to discover after the fact.
 */

import { useEffect, useMemo, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { FileDropBox } from "@/components/ui/file-drop-box"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { parseCsvToSheet, parseXlsxToSheets, type SpreadsheetSheet } from "@/lib/parsers/spreadsheet"
import { decodeImportText } from "@/lib/import/ai-recipe"
import { captionFileLimitLabel, MAX_CAPTION_FILE_BYTES } from "@/lib/import/caption-file-limit"
import {
  guessCharacterColumns,
  planCharacterAssignments,
  readCharacterRows,
  type CharacterAssignmentPlan,
  type KeyableCell,
} from "@/lib/import/character-sheet"
import {
  planAudioCharacterAssignments,
  type AlignableCue,
  type AudioCharacterPlan,
} from "@/lib/import/audio-character-sheet"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { RichMessage } from "@/lib/i18n/RichMessage"
import { errorText } from "@/lib/errors/user-error"

/**
 * Which of the client's two character spreadsheets this is.
 *
 * They are keyed to opposite sides of the same script — one row per SUBTITLE
 * line, or one row per HEARD line — and either can be imported first. Whichever
 * exists reaches the other side through the links; both together are compared.
 */
export type CharacterSheetKind = "subtitle" | "audio"

interface Props {
  open: boolean
  /** The file whose lines gain characters — named so it is obvious which. */
  textFileName: string
  /** Read current cells only when an open preview needs timestamp keying. */
  getCells: () => readonly KeyableCell[]
  /** The audio cues, when the file has them. Absent ⇒ only the subtitle sheet
   *  can be imported, because there is nothing for an audio sheet to key to. */
  audioCues?: readonly AlignableCue[]
  /** How many already carry a cast name; drives the replacing wording. */
  existingCount: number
  /** …and how many CUES do. The two counts are separate because the two sheets
   *  are, and replacing one must not claim to be replacing the other. */
  existingAudioCount?: number
  onConfirm(plan: CharacterAssignmentPlan): void
  onConfirmAudio?(plan: AudioCharacterPlan): void
  /**
   * How many lines a CLEAR would actually touch, per side — a wider set than
   * `existingCount`, which counts only the named ones. The drawer can leave a
   * camera angle on a line with no name, and a clear takes those too.
   *
   * SEPARATE FROM `existingCount` ON PURPOSE, rather than replacing it: the two
   * numbers answer different questions. The dialog opens by saying how many
   * lines CARRY a character; the confirmation says how many WILL CHANGE. Fold
   * them together and one of the two sentences starts lying. Absent falls back
   * to the named count, which is right for every file imported from a sheet.
   */
  clearableCount?: number
  clearableAudioCount?: number
  /** Take a sheet back off, per side. Absent => not offered, either because
   *  there is nothing there or because this user is not a project lead — the
   *  same convention the audio-VTT dialog uses for its own removal. */
  onClearSubtitles?(): void
  onClearAudio?(): void
  onCancel(): void
}

interface Picked {
  fileName: string
  sheets: SpreadsheetSheet[]
  sheetIndex: number
  /** Which button was used. The file is then checked against it. */
  kind: CharacterSheetKind
  /** Dropped on the box rather than picked under a button, so no button said
   *  which sheet it is: it is read as the side it fits (X-G-dead-drop). */
  dropped?: boolean
}

/** How many rows with no character the summary names before "and N more". */
const BLANK_ROWS_NAMED = 3

export function ImportCharactersDialog(props: Props) {
  return (
    <Dialog open={props.open} onOpenChange={(next) => { if (!next) props.onCancel() }}>
      <DialogContent data-testid="import-characters-dialog" data-media-editor="">
        <ImportCharactersContent {...props} />
      </DialogContent>
    </Dialog>
  )
}

// The dialog portal mounts this content only while visible (including exit).
// Closed dialogs therefore keep no parsed sheet or assignment work alive.
function ImportCharactersContent({
  open,
  textFileName,
  getCells,
  audioCues,
  existingCount,
  existingAudioCount = 0,
  clearableCount,
  clearableAudioCount,
  onConfirm,
  onConfirmAudio,
  onClearSubtitles,
  onClearAudio,
  onCancel,
}: Props) {
  const { t, locale } = useI18n()
  const [picked, setPicked] = useState<Picked | null>(null)
  const [error, setError] = useState<string | null>(null)
  const readGeneration = useRef(0)
  /** Clearing asks twice, in place. It empties hundreds of lines and takes hand
   *  corrections with them, so it does not get to be one click beside Cancel.
   *  Holds WHICH side is being confirmed, since the two are independent. */
  const [clearing, setClearing] = useState<CharacterSheetKind | null>(null)

  useEffect(() => {
    if (open) {
      setPicked(null)
      setError(null)
      setClearing(null)
    }
    // Cancel stale reads on close, even while the exit animation keeps this
    // component mounted, and on unmount or a rapid reopen.
    return () => { readGeneration.current++ }
  }, [open])

  const anyImported = existingCount > 0 || existingAudioCount > 0
  // What the confirmations promise, and what decides whether a clear is offered
  // at all: a side holding nothing but stray camera angles still has something
  // to clear, even though nothing on it "carries a character".
  const clearableSubtitles = clearableCount ?? existingCount
  const clearableAudio = clearableAudioCount ?? existingAudioCount
  /** "637 subtitle lines and 548 heard lines" — only the sides that have one,
   *  because claiming a side that was never imported reads as a bug. The
   *  conjunction is its own catalog string rather than a hardcoded " and ", so
   *  a translator owns both the word and the order the two counts appear in. */
  const importedParts = [
    existingCount > 0
      ? t("editor.timeline.charactersSubtitleLines", { count: existingCount })
      : null,
    existingAudioCount > 0
      ? t("editor.timeline.charactersHeardLines", { count: existingAudioCount })
      : null,
  ].filter((part): part is string => part !== null)
  const importedSummary =
    importedParts.length === 2
      ? t("editor.timeline.charactersBothSides", {
          subtitle: importedParts[0],
          audio: importedParts[1],
        })
      : (importedParts[0] ?? "")

  const sheet = picked?.sheets[picked.sheetIndex]
  const columns = useMemo(() => sheet ? guessCharacterColumns(sheet.rows[0] ?? []) : null, [sheet])
  const rows = useMemo(() => sheet && columns ? readCharacterRows(sheet.rows, columns) : null, [sheet, columns])

  // BOTH READINGS, ALWAYS — which is also how the wrong button is caught.
  //
  // Header sniffing looked tempting and is wrong: the subtitle sheet's "Source"
  // column holds its own copy of the line, so "has the text" does not separate
  // them. What does separate them is the only thing that matters anyway —
  // WHICH SIDE THE SHEET ACTUALLY FITS. A sheet keyed to the heard lines aligns
  // to the cues and matches almost nothing among the subtitles, and vice versa.
  //
  // Worth catching before the refusal below, which would otherwise report "this
  // sheet matches no line" — true, and useless, when the real answer is that it
  // belongs under the other button.
  // A new getter identity refreshes the visible preview when cell summaries
  // change; unrelated counter updates reuse the existing matching results.
  const asSubtitle = useMemo(() => rows
    ? planCharacterAssignments({ rows, cells: getCells() }) : null, [rows, getCells])
  const asAudio = useMemo(() => rows && audioCues?.length
    ? planAudioCharacterAssignments({ rows, cues: audioCues }) : null, [rows, audioCues])

  const fitsSubtitle = asSubtitle ? asSubtitle.assignments.length : 0
  const fitsAudio = asAudio ? asAudio.assignments.length : 0
  // A dropped sheet came with no button to say which it is, so it is read as
  // the side it fits; the "use the other button" refusal below is only ever
  // for a sheet picked under a button (X-G-dead-drop).
  const kind: CharacterSheetKind | null = picked == null ? null
    : picked.dropped ? (fitsAudio > fitsSubtitle * 2 ? "audio" : "subtitle")
      : picked.kind
  const wrongKind =
    picked != null &&
    (kind === "audio" ? fitsSubtitle > fitsAudio * 2 : fitsAudio > fitsSubtitle * 2)

  const plan = !wrongKind && kind === "subtitle" ? asSubtitle : null
  const audioPlan = !wrongKind && kind === "audio" ? asAudio : null
  const active: { assignments: unknown[]; unmatchedRows: number[] } | null = plan ?? audioPlan
  // THE refusal. A row that matches no line means this sheet is not this
  // episode's — going ahead would put hundreds of characters on lines they do
  // not belong to, silently. A CELL with no row is the opposite and is fine.
  const mismatched = active != null && active.unmatchedRows.length > 0
  // Named, not only counted: a blank row is usually screen text, but it can be
  // a spoken line somebody forgot, and only the words tell which.
  const blankRows = useMemo(() => (rows ?? []).filter((r) => r.castName === "" && (r.text !== "" || r.startSec !== undefined || r.startTimecode)), [rows])

  const handleFile = async (file: File, kind: CharacterSheetKind, dropped = false) => {
    const generation = ++readGeneration.current
    setPicked(null)
    setError(null)
    if (file.size === 0) return setError(t("editor.timeline.importFileEmpty"))
    if (file.size > MAX_CAPTION_FILE_BYTES) {
      return setError(t("editor.timeline.importTooLarge", { fileName: file.name, limit: captionFileLimitLabel(locale) }))
    }
    try {
      const buffer = await file.arrayBuffer()
      if (readGeneration.current !== generation) return
      const sheets = /\.csv$/i.test(file.name)
        ? [parseCsvToSheet(decodeImportText(buffer, file.name), file.name)]
        : await parseXlsxToSheets(buffer)
      if (readGeneration.current !== generation) return
      if (sheets.length === 0 || (sheets[0].rows.length ?? 0) < 2) {
        return setError(t("editor.timeline.charactersNoRows"))
      }
      setPicked({ fileName: file.name, sheets, sheetIndex: 0, kind, ...(dropped ? { dropped } : {}) })
    } catch (cause) {
      if (readGeneration.current !== generation) return
      setError(errorText(cause))
    }
  }

  return (
    <>
        <DialogHeader>
          {/* Titled for what this is a home for, not only for what it was
              built to do first. It gained two ways to take a sheet back off,
              and "Replace the characters" would be a door labelled with half
              of what is behind it. */}
          <DialogTitle>
            {anyImported
              ? t("editor.timeline.charactersTitle")
              : t("editor.timeline.charactersImportTitle")}
          </DialogTitle>
          <DialogDescription>
            {anyImported
              ? t("editor.timeline.charactersImportedSummary", { summary: importedSummary })
              : t("editor.timeline.charactersImportHint", { fileName: textFileName })}
          </DialogDescription>
        </DialogHeader>

        {picked && sheet ? (
          <div className="flex flex-col gap-2 text-sm">
            <p className="font-medium">{picked.fileName}</p>

            {picked.sheets.length > 1 && (
              <label className="flex items-center gap-2 text-xs">
                {t("editor.timeline.charactersSheet")}
                <select
                  data-testid="import-characters-sheet"
                  className="rounded-md border border-input bg-background px-2 py-1"
                  value={picked.sheetIndex}
                  onChange={(e) => setPicked({ ...picked, sheetIndex: Number(e.target.value) })}
                >
                  {picked.sheets.map((s, i) => (
                    <option key={s.name} value={i}>{s.name}</option>
                  ))}
                </select>
              </label>
            )}

            {!columns ? (
              <p data-testid="import-characters-nocolumn" className="text-xs text-red-600 dark:text-red-400">
                {t("editor.timeline.charactersNoColumn")}
              </p>
            ) : wrongKind ? (
              <div
                data-testid="import-characters-wrongkind"
                className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-xs"
              >
                {/* One key per direction rather than a frame with three holes
                    in it: which sheet this is, which one it is not, and which
                    side its rows landed on all move together, and a language
                    that reorders the clause needs the whole sentence. */}
                <p>
                  <RichMessage
                    k={
                      kind === "audio"
                        ? "editor.timeline.charactersWrongKindAudio"
                        : "editor.timeline.charactersWrongKindSubtitle"
                    }
                    values={{
                      sheet: (
                        <span className="font-medium">
                          {kind === "audio"
                            ? t("editor.timeline.charactersSubtitleSheet")
                            : t("editor.timeline.charactersAudioSheet")}
                        </span>
                      ),
                    }}
                  />
                </p>
              </div>
            ) : mismatched ? (
              <div
                data-testid="import-characters-mismatch"
                className="rounded-md border border-red-500/40 bg-red-500/5 p-3 text-xs"
              >
                <p>
                  <RichMessage
                    k="editor.timeline.charactersMismatch"
                    values={{
                      lead: (
                        <span className="font-medium">
                          {t(
                            kind === "audio"
                              ? "editor.timeline.charactersMismatchLeadAudio"
                              : "editor.timeline.charactersMismatchLeadSubtitle",
                            {
                              count: active!.unmatchedRows.length,
                              fileName: textFileName,
                            },
                          )}
                        </span>
                      ),
                      row: active!.unmatchedRows[0],
                    }}
                  />
                </p>
              </div>
            ) : (
              <div
                data-testid="import-characters-summary"
                className="rounded-md border border-emerald-500/40 bg-emerald-500/5 p-3 text-xs"
              >
                <p>
                  <RichMessage
                    k="editor.timeline.charactersAssignedSummary"
                    values={{
                      lead: (
                        <span className="font-medium">
                          {t(
                            kind === "audio"
                              ? "editor.timeline.charactersAssignedLeadAudio"
                              : "editor.timeline.charactersAssignedLeadSubtitle",
                            { count: active!.assignments.length },
                          )}
                        </span>
                      ),
                      people: (plan ?? audioPlan)!.distinctCharacters,
                    }}
                  />
                </p>
                {blankRows.length > 0 && (
                  <div data-testid="import-characters-blank" className="mt-1 text-muted-foreground">
                    <p>{t("editor.timeline.charactersBlankRows", { count: blankRows.length })}</p>
                    <ul>
                      {blankRows.slice(0, BLANK_ROWS_NAMED).map((r) => (
                        <li key={r.rowNumber} className="truncate" title={r.text || undefined}>
                          {t("editor.timeline.charactersBlankRow", { row: r.rowNumber })}
                          {r.text && <> <bdi>{r.text}</bdi></>}
                        </li>
                      ))}
                      {blankRows.length > BLANK_ROWS_NAMED && (
                        <li>
                          {t("editor.timeline.charactersBlankRowsMore", {
                            count: blankRows.length - BLANK_ROWS_NAMED,
                          })}
                        </li>
                      )}
                    </ul>
                  </div>
                )}
                {(plan?.cellsWithoutRow ?? audioPlan?.cuesWithoutRow ?? 0) > 0 && (
                  <p className="mt-1 text-muted-foreground">
                    {t(
                      kind === "audio"
                        ? "editor.timeline.charactersWithoutRowAudio"
                        : "editor.timeline.charactersWithoutRowSubtitle",
                      { count: plan?.cellsWithoutRow ?? audioPlan?.cuesWithoutRow ?? 0 },
                    )}
                  </p>
                )}
                {(plan ?? audioPlan)!.filledByPosition > 0 && (
                  <p
                    data-testid="import-characters-drift"
                    className="mt-1 text-muted-foreground"
                  >
                    {t("editor.timeline.charactersFilledByPosition", {
                      count: (plan ?? audioPlan)!.filledByPosition,
                    })}
                  </p>
                )}
                {plan?.timecode && (plan.timecode.frameRate || plan.matchedByWords > 0) && (
                  <p
                    data-testid="import-characters-timecode"
                    className="mt-1 text-muted-foreground"
                  >
                    {plan.timecode.frameRate
                      ? t("editor.timeline.charactersTimecodeRate", { rate: plan.timecode.frameRate })
                      : t("editor.timeline.charactersTimecodeNoRate")}
                  </p>
                )}
                {(plan ?? audioPlan)!.cameraDisagreements > 0 && (
                  <p
                    data-testid="import-characters-camera-warning"
                    className="mt-1 text-amber-600 dark:text-amber-400"
                  >
                    {t("editor.timeline.charactersCameraDisagreements", {
                      count: (plan ?? audioPlan)!.cameraDisagreements,
                    })}
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <FileDropBox className="gap-3" testId="import-characters-drop"
            onFile={(file) => void handleFile(file, "subtitle", Boolean(audioCues && audioCues.length > 0))}>
            {/* TWO SHEETS, KEYED TO OPPOSITE SIDES of the same script — one row
                per subtitle line, one per heard line. Either can come first;
                whichever exists reaches the other side through the links, and
                both together get compared. The kind is chosen rather than
                sniffed, because the two files are not reliably distinguishable
                from their headers — the subtitle sheet carries the line's text
                too — and a person always knows which they downloaded. */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <label>
                <span className="inline-flex items-center rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium transition-colors hover:bg-accent">
                  {t("editor.timeline.charactersPickSubtitle")}
                </span>
                <input
                  type="file"
                  accept=".xlsx,.csv"
                  className="sr-only"
                  data-testid="import-characters-input"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    // Clear so picking the SAME file again re-fires change —
                    // the usual second attempt after a refusal.
                    e.target.value = ""
                    if (file) void handleFile(file, "subtitle")
                  }}
                />
              </label>
              {audioCues && audioCues.length > 0 && (
                <label>
                  <span className="inline-flex items-center rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium transition-colors hover:bg-accent">
                    {t("editor.timeline.charactersPickAudio")}
                  </span>
                  <input
                    type="file"
                    accept=".xlsx,.csv"
                    className="sr-only"
                    data-testid="import-characters-audio-input"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      e.target.value = ""
                      if (file) void handleFile(file, "audio")
                    }}
                  />
                </label>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {t("editor.timeline.charactersPickHint", { fileName: textFileName })}
              {anyImported ? (
                <>
                  {" "}
                  <span className="text-foreground">
                    {t("editor.timeline.charactersAlreadyHave", { summary: importedSummary })}
                  </span>
                </>
              ) : null}
            </p>
          </FileDropBox>
        )}

        {error && (
          <p data-testid="import-characters-error" className="text-xs text-red-600 dark:text-red-400">
            {error}
          </p>
        )}

        {/* PRONOUNCED THROUGH SPECIFICS, not through volume (Sam: "very
            pronounced and very clear and very simple so that people actually
            read it"). Every sentence is a count or a named consequence; there
            is nothing here to skim past. It says outright that hand
            corrections go too, because "remove" means CLEAR — this is not an
            undo of the import, and promising one we cannot deliver would be
            worse than the blunt truth. */}
        {/* i18n-exempt "subtitle" is a CharacterSheetKind tag, not copy */}
        {clearing === "subtitle" && onClearSubtitles && (
          <div
            data-testid="import-characters-clear-subtitle-confirm"
            className="flex flex-col gap-2 rounded-md border border-red-500/40 bg-red-500/5 p-3 text-xs"
          >
            <p className="font-medium">{t("editor.timeline.charactersClearSubtitleTitle")}</p>
            <p>
              {t("editor.timeline.charactersClearSubtitleBody", { count: clearableSubtitles })}
              {/* The links only carry names ONE WAY — a cue reads off the
                  subtitles, never the reverse — so emptying this side empties
                  the heard lines with it unless they have names of their own. */}
              {existingAudioCount === 0 && (audioCues?.length ?? 0) > 0 && (
                <> {t("editor.timeline.charactersClearSubtitleAlsoAudio")}</>
              )}
            </p>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="destructive"
                data-testid="import-characters-clear-subtitle-go"
                onClick={onClearSubtitles}
              >
                {t("editor.timeline.charactersClearGo")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid="import-characters-clear-cancel"
                onClick={() => setClearing(null)}
              >
                {t("editor.timeline.keepThem")}
              </Button>
            </div>
          </div>
        )}

        {/* i18n-exempt "audio" is a CharacterSheetKind tag, not copy */}
        {clearing === "audio" && onClearAudio && (
          <div
            data-testid="import-characters-clear-audio-confirm"
            className="flex flex-col gap-2 rounded-md border border-red-500/40 bg-red-500/5 p-3 text-xs"
          >
            <p className="font-medium">{t("editor.timeline.charactersClearAudioTitle")}</p>
            <p>
              {t("editor.timeline.charactersClearAudioBody", { count: clearableAudio })}{" "}
              {existingCount > 0
                ? t("editor.timeline.charactersClearAudioToSubtitles")
                : t("editor.timeline.charactersClearAudioNone")}
            </p>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="destructive"
                data-testid="import-characters-clear-audio-go"
                onClick={onClearAudio}
              >
                {t("editor.timeline.charactersClearGo")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid="import-characters-clear-cancel"
                onClick={() => setClearing(null)}
              >
                {t("editor.timeline.keepThem")}
              </Button>
            </div>
          </div>
        )}

        <DialogFooter>
          {/* Pushed away from the confirming pair so neither can be hit for the
              other, and hidden while a confirmation is up so the question on
              screen is the only one being asked. */}
          {!clearing && (onClearSubtitles || onClearAudio) && (
            <div className="mr-auto flex gap-1">
              {onClearSubtitles && clearableSubtitles > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid="import-characters-clear-subtitle"
                  onClick={() => setClearing("subtitle")}
                  className="text-red-600 hover:bg-red-500/10 hover:text-red-600 dark:text-red-400 dark:hover:text-red-400"
                >
                  {t("editor.timeline.charactersClearSubtitles")}
                </Button>
              )}
              {onClearAudio && clearableAudio > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid="import-characters-clear-audio"
                  onClick={() => setClearing("audio")}
                  className="text-red-600 hover:bg-red-500/10 hover:text-red-600 dark:text-red-400 dark:hover:text-red-400"
                >
                  {t("editor.timeline.charactersClearHeardLines")}
                </Button>
              )}
            </div>
          )}
          <Button variant="outline" data-testid="import-characters-cancel" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button
            data-testid="import-characters-confirm"
            disabled={!active || mismatched || wrongKind || active.assignments.length === 0}
            onClick={() => {
              if (mismatched || wrongKind) return
              if (plan) onConfirm(plan)
              else if (audioPlan) onConfirmAudio?.(audioPlan)
            }}
          >
            {active && !mismatched && !wrongKind && active.assignments.length > 0
              ? t("editor.timeline.charactersAssignCount", { count: active.assignments.length })
              : t("editor.timeline.charactersAssign")}
          </Button>
        </DialogFooter>
    </>
  )
}
