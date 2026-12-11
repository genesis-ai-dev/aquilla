/**
 * AQU-2673: batch validation and AI drafts across books.
 *
 * This is the header action. It never changes which file the editor has open.
 * Each checked book is taken whole; a chapter belongs to the open book's own
 * dialog.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react"
import { LegendList, type LegendListRenderItemProps } from "@legendapp/list/react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { useT } from "@/lib/i18n/I18nProvider"
import type { BatchBook } from "@/lib/review/batch-books"
import { signatureCheckboxCopy } from "@/lib/review/batch-file-options"

import { previewBookValidation, type BookValidationInput } from "@/lib/review/book-validation-preview"

interface PreviewProps {
  loadPreview?: (fileId: string) => Promise<BookValidationInput>
  onJump?: (fileId: string, cellId: string) => void
}

/** Measured book row (checkbox + name). A larger estimate makes LegendList build extra rows. */
const BOOK_ROW_PX = 20
const BOOK_LIST_MAX_PX = 256

export type BatchBooksRequest = "validate" | "draft"

export interface BatchBooksChoices {
  expectedTargets?: Map<string, Map<string, string | null | undefined>>
  fileIds: string[]
  includeReadyCells: boolean
  includeSignedByOthers: boolean
  includeUntouchedAiDrafts: boolean
  includeFlaggedCells: boolean
  includeEmpty: boolean
  refreshAiDrafts: boolean
}

interface BatchBooksModalProps extends PreviewProps {
  afterImport?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  request: BatchBooksRequest
  books: readonly BatchBook[]
  /** The open file, checked when the dialog opens. */
  initialFileId: string | null
  /** How many signatures make a cell validated. Absent is 1. */
  validationCount?: number
  canIncludeUntouchedAi: boolean
  onConfirm: (choices: BatchBooksChoices) => void
}

export function BatchBooksModal({
  open, loadPreview, onJump, afterImport,
  onOpenChange,
  request,
  books,
  initialFileId,
  validationCount = 1,
  canIncludeUntouchedAi,
  onConfirm,
}: BatchBooksModalProps) {
  const t = useT()
  const signatureCopy = signatureCheckboxCopy(validationCount)
  const [checked, setChecked] = useState<Set<string>>(() => new Set())
  const [includeReady, setIncludeReady] = useState(true)
  const [includeSigned, setIncludeSigned] = useState(true)
  const [includeAi, setIncludeAi] = useState(false)
  const [includeFlagged, setIncludeFlagged] = useState(false)
  const [includeEmpty, setIncludeEmpty] = useState(true)
  const [refreshAi, setRefreshAi] = useState(false)
  const opened = useRef(false)

  useEffect(() => {
    if (!open) {
      opened.current = false
      return
    }
    if (opened.current) return
    opened.current = true
    setChecked(new Set(initialFileId && books.some((book) => book.id === initialFileId) ? [initialFileId] : []))
    setIncludeReady(true)
    setIncludeSigned(true)
    setIncludeAi(false)
    setIncludeFlagged(false)
    setIncludeEmpty(true)
    setRefreshAi(false)
  }, [open, initialFileId, books, request])

  const [inputs, setInputs] = useState<Record<string, BookValidationInput | null>>({})
  const loader = useRef(loadPreview)
  useEffect(() => { loader.current = loadPreview }, [loadPreview])
  const bookIds = JSON.stringify(books.map(book => book.id))
  useEffect(() => {
    if (!open || request !== "validate" || !loader.current) return
    let cancelled = false
    const ids: string[] = JSON.parse(bookIds)
    setInputs({})
    async function readBooks() {
      while (!cancelled && ids.length) {
        const id = ids.shift()!
        const result = await loader.current!(id).catch(() => null)
        if (!cancelled) setInputs(current => ({ ...current, [id]: result }))
      }
    }
    void Promise.all([readBooks(), readBooks()])
    return () => { cancelled = true }
  }, [open, request, bookIds])
  const previews = useMemo(() => {
    const results = new Map<string, ReturnType<typeof previewBookValidation>>()
    for (const [id, input] of Object.entries(inputs)) {
      if (input) results.set(id, previewBookValidation(input, {
        includeReadyCells: includeReady,
        includeSignedByOthers: includeSigned,
        includeUntouchedAiDrafts: canIncludeUntouchedAi && includeAi,
        includeFlaggedCells: includeFlagged,
      }))
    }
    return results
  }, [inputs, includeReady, includeSigned, canIncludeUntouchedAi, includeAi, includeFlagged])
  const hasPreview = request === "validate" && Boolean(loadPreview)
  const rowHeight = hasPreview ? 76 : BOOK_ROW_PX
  const selectedCount = [...checked].reduce((count, id) => count + (previews.get(id)?.eligible.size ?? 0), 0)
  const selectedReady = [...checked].every(id => previews.has(id))

  const allChecked = books.length > 0 && books.every((book) => checked.has(book.id))

  const toggle = useCallback((id: string, on: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const renderBook = useCallback(
    ({ item }: LegendListRenderItemProps<BatchBook>) => {
      const preview = previews.get(item.id)
      return <div>
        <BookCheckRow book={item} checked={checked.has(item.id)} onToggle={toggle} />
        {hasPreview && <div className="ps-6 text-xs text-muted-foreground">
          {preview ? <>
            <p>{t("editor.batchBooks.bookCounts", { translated: preview.translated, total: preview.total, count: preview.eligible.size })}</p>
            {preview.firstRemaining && <button type="button" className="underline" onClick={() => {
              onOpenChange(false)
              onJump?.(item.id, preview.firstRemaining!)
            }}>{t("editor.batchBooks.remaining", { count: preview.remaining })}</button>}
          </> : inputs[item.id] === null ? t("editor.batchBooks.loadFailed", { name: item.name }) : t("editor.batchBooks.reading", { name: item.name })}
        </div>}
      </div>
    }, [checked, toggle, previews, inputs, hasPreview, onOpenChange, onJump, t],
  )

  const title = request === "validate"
    ? t(afterImport ? "editor.batchBooks.afterImport" : "editor.batchBooks.validateTitle")
    : t("editor.batchBooks.draftTitle")

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {request === "validate"
              ? t("editor.batchBooks.validateDescription")
              : t("editor.batchBooks.description")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <FieldSet>
            <FieldLegend variant="label" className="flex items-center gap-1.5">
              <Checkbox
                id="batch-books-all"
                checked={allChecked}
                indeterminate={checked.size > 0 && !allChecked}
                disabled={books.length === 0}
                onCheckedChange={(value) => {
                  setChecked(value === true ? new Set(books.map((book) => book.id)) : new Set())
                }}
              />
              <FieldLabel
                htmlFor="batch-books-all"
                onClick={(event) => {
                  event.preventDefault()
                  if (books.length === 0) return
                  setChecked(allChecked ? new Set() : new Set(books.map((book) => book.id)))
                }}
              >
                {t("editor.batchBooks.section")}
              </FieldLabel>
            </FieldLegend>
            <div
              className="overflow-hidden"
              style={{ height: Math.min(BOOK_LIST_MAX_PX, Math.max(rowHeight, books.length * rowHeight)) }}
            >
              <LegendList
                data={books}
                extraData={renderBook}
                renderItem={renderBook}
                keyExtractor={(book) => book.id}
                estimatedItemSize={rowHeight}
                recycleItems={false}
                style={{ height: "100%" }}
                contentContainerStyle={{ width: "100%" }}
              />
            </div>
          </FieldSet>
          {request === "validate" ? (
            <FieldSet>
              <OptionRow
                id="batch-books-ready"
                checked={includeReady}
                onCheckedChange={setIncludeReady}
                label={t(signatureCopy.label)}
                help={t(signatureCopy.booksHelp)}
              />
              <OptionRow
                id="batch-books-signed"
                checked={includeSigned}
                onCheckedChange={setIncludeSigned}
                label={t(signatureCopy.signedLabel)}
                help={t(signatureCopy.signedBooksHelp)}
              />
              <OptionRow
                id="batch-books-ai"
                checked={canIncludeUntouchedAi && includeAi}
                disabled={!canIncludeUntouchedAi}
                onCheckedChange={setIncludeAi}
                label={t("editor.batchBooks.aiDrafts")}
                help={canIncludeUntouchedAi
                  ? t("editor.batchBooks.aiDraftsHelp")
                  : t("editor.batchFile.aiDraftsLocked")}
              />
              <OptionRow
                id="batch-books-flagged"
                checked={includeFlagged}
                onCheckedChange={setIncludeFlagged}
                label={t("editor.batchFile.includeUnresolved")}
                help={t("editor.batchBooks.flaggedHelp")}
              />
            </FieldSet>
          ) : (
            <FieldSet>
              <OptionRow
                id="batch-books-empty"
                checked={includeEmpty}
                onCheckedChange={setIncludeEmpty}
                label={t("editor.batchBooks.empty")}
                help={t("editor.batchFile.emptyHelp")}
              />
              <OptionRow
                id="batch-books-refresh"
                checked={refreshAi}
                onCheckedChange={setRefreshAi}
                label={t("editor.batchBooks.refresh")}
                help={t("editor.batchBooks.refreshHelp")}
              />
            </FieldSet>
          )}
        </DialogBody>
        <DialogFooter className="items-center">
          {hasPreview && <span className="me-auto text-sm" role="status">{t("editor.batchBooks.selectedCount", { count: selectedCount })}</span>}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={checked.size === 0 || (hasPreview && (!selectedReady || !selectedCount))}
            onClick={() => onConfirm({
              ...(hasPreview ? { expectedTargets: new Map([...checked].map(id => [id, previews.get(id)!.eligible])) } : {}),
              fileIds: books.filter((book) => checked.has(book.id)).map((book) => book.id),
              includeReadyCells: includeReady,
              includeSignedByOthers: includeSigned,
              includeUntouchedAiDrafts: canIncludeUntouchedAi && includeAi,
              includeFlaggedCells: includeFlagged,
              includeEmpty,
              refreshAiDrafts: refreshAi,
            })}
          >
            {request === "validate"
              ? t("editor.batchBooks.confirmValidate")
              : t("editor.batchBooks.confirmDraft")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function BookCheckRow({
  book, checked, onToggle,
}: {
  book: BatchBook
  checked: boolean
  onToggle: (id: string, on: boolean) => void
}) {
  const id = `batch-book-${book.id}`
  return (
    <Field orientation="horizontal">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onToggle(book.id, value === true)}
      />
      <FieldContent>
        <FieldLabel
          htmlFor={id}
          className="w-full"
          onClick={(event) => {
            event.preventDefault()
            onToggle(book.id, !checked)
          }}
        >
          {book.name}
        </FieldLabel>
      </FieldContent>
    </Field>
  )
}

interface ImportedBooks {
  projectId: string
  lane: string
  ids: string[]
}

export interface BatchBooksDialogHandle {
  afterImport: (receipt: ImportedBooks) => void
  open: (request: BatchBooksRequest, importedIds?: string[]) => void
}

/**
 * Owns which run the header asked for. The workspace only holds a ref, so
 * opening the dialog does not add state to ProjectWorkspace.
 */
export const BatchBooksDialog = forwardRef<BatchBooksDialogHandle, PreviewProps & {
  projectId?: string
  lane?: string
  canPromptAfterImport?: boolean
  routeImport?: ImportedBooks
  clearRouteImport?: () => void
  prepareImportedBooks?: () => Promise<boolean>
  books: readonly BatchBook[]
  initialFileId: string | null
  validationCount?: number
  canIncludeUntouchedAi: boolean
  onConfirm: (request: BatchBooksRequest, choices: BatchBooksChoices) => void
}>(function BatchBooksDialog({
  books, initialFileId, validationCount, canIncludeUntouchedAi, onConfirm, projectId, lane,
  canPromptAfterImport, routeImport, clearRouteImport, prepareImportedBooks, ...previewProps
}, ref) {
  const [request, setRequest] = useState<BatchBooksRequest | null>(null)
  const [ids, setIds] = useState<string[]>()
  const [pendingImport, setPendingImport] = useState<ImportedBooks>()
  const openDialog = useCallback((kind: BatchBooksRequest, imported?: string[]) => {
    setIds(imported)
    setRequest(kind)
  }, [])
  useImperativeHandle(ref, () => ({ open: openDialog, afterImport: setPendingImport }), [openDialog])

  const receipt = pendingImport ?? routeImport
  const ready = canPromptAfterImport && receipt && receipt.projectId === projectId && receipt.lane === lane
    && books.some(book => receipt.ids.includes(book.id))
  useEffect(() => {
    if (!ready || !receipt || !prepareImportedBooks) return
    let cancelled = false
    void prepareImportedBooks().then(synced => {
      if (cancelled) return
      if (synced) openDialog("validate", receipt.ids)
      setPendingImport(undefined)
      if (receipt === routeImport) clearRouteImport?.()
    })
    return () => { cancelled = true }
  }, [ready, receipt, prepareImportedBooks, routeImport, clearRouteImport, openDialog])
  if (!request) return null
  return (
    <BatchBooksModal
      key={ids ? JSON.stringify(ids) : request}
      open
      onOpenChange={(open) => { if (!open) setRequest(null) }}
      request={request}
      {...previewProps}
      afterImport={Boolean(ids)}
      books={ids ? books.filter(book => ids.includes(book.id)) : books}
      initialFileId={initialFileId}
      validationCount={validationCount}
      canIncludeUntouchedAi={canIncludeUntouchedAi}
      onConfirm={(choices) => {
        const kind = request
        setRequest(null)
        onConfirm(kind, choices)
      }}
    />
  )
})

function OptionRow({
  id, checked, disabled, onCheckedChange, label, help,
}: {
  id: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
  label: string
  help: string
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
        <FieldLabel
          htmlFor={id}
          className="w-full"
          onClick={(event) => {
            event.preventDefault()
            if (disabled) return
            onCheckedChange(!checked)
          }}
        >
          {label}
        </FieldLabel>
        <FieldDescription>{help}</FieldDescription>
      </FieldContent>
    </Field>
  )
}
