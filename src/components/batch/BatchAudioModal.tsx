/**
 * The dialog behind "Batch validate audio…": pick a chapter or the whole book,
 * and which recordings the run signs off.
 *
 * Beside the text dialog, never merged into it (AQU-490): signing off a
 * translation says nothing about whether anyone has listened to its recording.
 * There is no unresolved-checks box, because checks and rules read text.
 *
 * `BatchAudioDialog` holds whether it is open, so opening it renders the dialog
 * and not the workspace around it (decision 0013). The modal is mounted only
 * while it is open, so each opening starts from the defaults and the chapter in
 * view, and a later scroll cannot wipe a choice already made.
 */
import { useImperativeHandle, useMemo, useState, type Ref } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { FieldSet } from "@/components/ui/field"
import type { CellData } from "@/hooks/useCells"
import { listChapterLabels } from "@/lib/export/chapter-scope"
import { useT } from "@/lib/i18n/I18nProvider"
import {
  audioSignatureCopy,
  canIncludeGeneratedVoices,
  countBatchAudio,
  selectBatchAudio,
  type BatchAudioChoices,
  type BatchAudioStanding,
  type BatchAudioTake,
} from "@/lib/review/batch-audio-summary"
import { WHOLE_BOOK, applyChapterScope, initialChapterScope } from "@/lib/review/batch-scope"
import { ChapterScopeField, EmptyValidateStatus, OptionRow, type EmptyValidateCopy } from "./batch-dialog-parts"

interface BatchAudioModalProps {
  onClose: () => void
  bookName?: string
  chapters?: readonly string[]
  /** The chapter the editor is on. `WHOLE_BOOK` when the file has none. */
  initialChapter?: string
  /** Every take in the file, each with its standing. */
  takes: readonly BatchAudioTake[]
  /** How many people must validate a recording in this project. */
  validationCount: number
  roleLevel: number | null
  onConfirm: (choices: BatchAudioChoices) => void
}

export interface BatchAudioDialogHandle {
  /** Open on the chapter the editor shows, as a milestone key. */
  open: (chapterKey: string | null) => void
}

export function BatchAudioDialog({ ref, lines, onConfirm, ...modal }: Pick<
  BatchAudioModalProps, "bookName" | "takes" | "validationCount" | "roleLevel" | "onConfirm"
> & {
  ref: Ref<BatchAudioDialogHandle>
  /** The lines that hold the recordings, for the chapters they cover. */
  lines: readonly Pick<CellData, "group">[]
}) {
  const [opened, setOpened] = useState<{ chapterKey: string | null } | null>(null)
  useImperativeHandle(ref, () => ({ open: (chapterKey) => setOpened({ chapterKey }) }), [])
  const chapters = useMemo(() => opened ? listChapterLabels(lines) : [], [opened, lines])
  if (!opened) return null
  return (
    <BatchAudioModal
      {...modal}
      chapters={chapters}
      initialChapter={initialChapterScope(chapters, opened.chapterKey)}
      onClose={() => setOpened(null)}
      onConfirm={(choices) => {
        setOpened(null)
        onConfirm(choices)
      }}
    />
  )
}

export function BatchAudioModal({
  onClose,
  bookName,
  chapters = [],
  initialChapter = WHOLE_BOOK,
  takes,
  validationCount,
  roleLevel,
  onConfirm,
}: BatchAudioModalProps) {
  const t = useT()
  const [choices, setChoices] = useState<BatchAudioChoices>({
    includeNeedsValidation: true,
    includeValidatedByOthers: true,
    includeGeneratedVoices: false,
    chapter: initialChapter,
  })
  const choose = (change: Partial<BatchAudioChoices>) => setChoices((prev) => ({ ...prev, ...change }))

  const counts = useMemo(
    () => countBatchAudio(applyChapterScope(takes, choices.chapter)),
    [takes, choices.chapter],
  )
  const selected = useMemo(
    () => selectBatchAudio(takes, choices, roleLevel).length,
    [takes, choices, roleLevel],
  )
  const mayIncludeGenerated = canIncludeGeneratedVoices(roleLevel)
  const copy = audioSignatureCopy(validationCount)
  const empty = counts.needsValidation + counts.validatedByOthers + counts.generatedVoice === 0
    ? emptyAudioCopy(counts, choices.chapter, t)
    : null

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {selected > 0
              ? t("editor.batchAudio.validateCountTitle", { count: selected })
              : t("editor.batchAudio.title")}
          </DialogTitle>
          {empty && (
            <DialogDescription className="sr-only">
              {[empty.headline, ...empty.lines].join(". ")}
            </DialogDescription>
          )}
        </DialogHeader>
        <ChapterScopeField
          bookName={bookName}
          chapters={chapters}
          chapter={choices.chapter}
          onChapterChange={(chapter) => choose({ chapter })}
        />
        {empty && <EmptyValidateStatus copy={empty} />}
        <FieldSet>
          {/* A chapter with none of a kind keeps the choice on screen, grayed,
              as the text dialog does. */}
          <OptionRow
            id="batch-audio-needs"
            checked={choices.includeNeedsValidation}
            disabled={counts.needsValidation === 0}
            onCheckedChange={(on) => choose({ includeNeedsValidation: on })}
            label={t(copy.label)}
            help={t(copy.help, { count: counts.needsValidation })}
          />
          <OptionRow
            id="batch-audio-signed"
            checked={choices.includeValidatedByOthers}
            disabled={counts.validatedByOthers === 0}
            onCheckedChange={(on) => choose({ includeValidatedByOthers: on })}
            label={t(copy.signedLabel)}
            help={t(copy.signedHelp, { count: counts.validatedByOthers })}
          />
          <OptionRow
            id="batch-audio-generated"
            checked={mayIncludeGenerated && choices.includeGeneratedVoices}
            disabled={!mayIncludeGenerated || counts.generatedVoice === 0}
            onCheckedChange={(on) => choose({ includeGeneratedVoices: on })}
            label={t("editor.batchAudio.generatedVoices", { count: counts.generatedVoice })}
            help={counts.generatedVoice === 0
              ? t("editor.batchAudio.generatedVoicesNoneHelp")
              : mayIncludeGenerated
                ? t("editor.batchAudio.generatedVoicesHelp")
                : t("editor.batchAudio.generatedVoicesLocked")}
          />
        </FieldSet>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {selected > 0 ? t("common.cancel") : t("common.close")}
          </Button>
          <Button disabled={selected === 0} onClick={() => onConfirm(choices)}>
            {t("editor.selection.validateAudio")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Why this chapter (or file) offers no box at all. */
function emptyAudioCopy(
  counts: Record<BatchAudioStanding, number>,
  chapter: string,
  t: ReturnType<typeof useT>,
): EmptyValidateCopy {
  const headline = chapter === WHOLE_BOOK
    ? t("editor.batchFile.nothingInFile")
    : t("editor.batchFile.nothingInChapterNamed", { chapter })
  const { alreadyMine, ownRecording, outOfScope, notAllowed } = counts
  const others = ownRecording + outOfScope + notAllowed
  if (alreadyMine + others === 0) return { headline, lines: [t("editor.batchAudio.noRecordings")] }
  if (others === 0) return { headline, lines: [t("editor.batchAudio.allAlreadyValidated", { count: alreadyMine })] }
  const lines = [
    alreadyMine > 0 ? t("editor.batchAudio.skip.alreadyMine", { count: alreadyMine }) : null,
    ownRecording > 0 ? t("editor.batchAudio.skip.ownRecording", { count: ownRecording }) : null,
    outOfScope > 0 ? t("editor.batchAudio.skip.outOfScope", { count: outOfScope }) : null,
    notAllowed > 0 ? t("editor.batchAudio.skip.notAllowed", { count: notAllowed }) : null,
  ].filter((line): line is string => line !== null)
  return { headline, lines }
}
