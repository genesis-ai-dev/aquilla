/**
 * What the two open-file batch dialogs share: the book and its chapter choice,
 * a checkbox row, and the note that says why nothing can be validated.
 * `BatchFileModal` is text and drafting; `BatchAudioModal` is recordings.
 */
import { useMemo, useState, type ReactNode } from "react"
import { Check } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { SearchSelect } from "@/components/ui/search-select"
import { Toggle } from "@/components/ui/toggle"
import { useT } from "@/lib/i18n/I18nProvider"
import { WHOLE_BOOK, chapterAfterWholeBook } from "@/lib/review/batch-scope"

export function ChapterScopeField({
  bookName,
  chapters,
  chapter,
  onChapterChange,
}: {
  /** The open book. Shown as a name: these dialogs do not switch files. */
  bookName?: string
  /** Chapter labels in document order. Empty when the file has no chapters. */
  chapters: readonly string[]
  /** The chosen chapter, or `WHOLE_BOOK`. */
  chapter: string
  onChapterChange: (chapter: string) => void
}) {
  const t = useT()
  // The chapter "Whole book" hands back when it is turned off again.
  const [chapterBeforeWhole, setChapterBeforeWhole] = useState<string | null>(null)
  // A whole Bible is a thousand chapters. SearchSelect mounts only the rows
  // in view; a plain Select mounted every one and the menu stalled on open.
  // The whole book is the button beside the list, not a row at the end of it:
  // the last of fifty rows (or of a thousand) was a scroll away from a reader
  // who wanted the book.
  const options = useMemo(
    () => chapters.map((label) => ({ value: label, label })),
    [chapters],
  )
  const wholeBook = chapter === WHOLE_BOOK
  const setWholeBook = (on: boolean) => {
    if (on) {
      setChapterBeforeWhole(chapter)
      onChapterChange(WHOLE_BOOK)
    } else {
      onChapterChange(chapterAfterWholeBook(chapters, chapterBeforeWhole))
    }
  }

  if (!bookName && chapters.length === 0) return null
  return (
    <div className="flex flex-col gap-2">
      {bookName && (
        <p className="text-sm font-medium text-foreground">{bookName}</p>
      )}
      {chapters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Toggle
            variant="outline"
            pressed={wholeBook}
            onPressedChange={setWholeBook}
            className="aria-pressed:border-primary aria-pressed:bg-primary/20"
          >
            {wholeBook && <Check data-icon="inline-start" aria-hidden />}
            {t("editor.batchFile.wholeBook")}
          </Toggle>
          {/* With the whole book on, the list shows its own name and
              choosing a chapter from it narrows the run again. */}
          <SearchSelect
            aria-label={t("editor.batchFile.chapterLabel")}
            options={options}
            value={wholeBook ? null : chapter}
            onValueChange={onChapterChange}
            placeholder={t("editor.batchFile.chapterLabel")}
          />
        </div>
      )}
    </div>
  )
}

export interface EmptyValidateCopy {
  headline: string
  lines: string[]
}

export function EmptyValidateStatus({ copy }: { copy: EmptyValidateCopy }) {
  return (
    <div role="status" className="text-sm font-medium text-foreground">
      <p>{copy.headline}</p>
      {copy.lines.length === 1 ? (
        <p className="mt-1">{copy.lines[0]}</p>
      ) : (
        <ul className="mt-1.5 list-disc space-y-0.5 ps-4">
          {copy.lines.map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
    </div>
  )
}

export function OptionRow({
  id, checked, disabled, onCheckedChange, label, help, children,
}: {
  id: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
  label: string
  help: string
  children?: ReactNode
}) {
  return (
    <Field orientation="horizontal" data-disabled={disabled ? true : undefined}>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <FieldContent>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldDescription>{help}</FieldDescription>
        {children}
      </FieldContent>
    </Field>
  )
}
