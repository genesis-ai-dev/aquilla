/**
 * AQU-316: General spreadsheet importer (CSV + XLSX) with on-the-fly column
 * mapping. After mapping, parsed cells go through the standard preview →
 * confirm → bulkUploadSource pipeline (same as UploadPanel).
 *
 * XLSX support uses the shared central-directory-aware workbook reader. Each
 * sheet in an XLSX workbook is one importable unit (the user picks which sheet).
 */

import { useState, useCallback, useEffect, useRef } from "react"
import { Button } from "@/components/ui/button"
import { useT } from "@/lib/i18n/I18nProvider"
import type { FileReference, FileType, ProjectTtsSettings } from "@/lib/parsers/types"
import {
  parseCsvToSheet,
  parseXlsxToSheets,
  applyColumnMapping,
  mappedRowsToStrings,
  type SpreadsheetSheet,
  type ColumnMapping,
} from "@/lib/parsers/spreadsheet"
import { importFile, type ImportResult, type ImportContext } from "@/lib/import"
import type { PreparedImportFile } from "@/lib/import/import-service"
import { buildSpeakerCastWrite, type SpeakerAssignment } from "@/lib/import/cast-from-speakers"
import { decodeImportText } from "@/lib/import/ai-recipe"
import { assertSourceUploadByteLength } from "@/lib/sync/source-upload"
import { v7 as uuidv7 } from "uuid"
import { SHEET_NAME_SEPARATOR } from "@/lib/import-collision"
import { reimportFileIdsForResult, type ReimportTarget } from "@/lib/import/reimport-target"
import { ColumnMappingPanel } from "./ColumnMappingPanel"
import { LocalizedError } from "@/lib/errors/localized-error"
import { errorText } from "@/lib/errors/user-error"

export interface SpreadsheetImportPanelProps {
  projectId: string
  username: string
  sourceLanguage: string
  targetLanguage: string
  /** Active target-language lane. Empty/undefined is the default lane. */
  targetLang?: string
  getToken: (fileId: string) => Promise<string | null>
  ttsSettings?: ProjectTtsSettings
  onCastUpdated?: (settings: Partial<ProjectTtsSettings>) => void | Promise<void>
  onPreview?: (results: ImportResult[], commit: () => Promise<void>) => void
  /** Surface failures after the mapping panel unmounts for preview. */
  onCommitError?: (message: string | null) => void
  onImported: (refs: FileReference[]) => void | Promise<void>
  onCancel: () => void
  /** File handed off from the general dropzone. It is parsed exactly once on
   * mount so CSV/TSV/XLSX always receive explicit column mapping. */
  initialFile?: File | null
  /** AQU-2120: the existing file "Update existing" was chosen for on the
   * re-import screen. Honoured only for the sheet whose emitted name is that
   * file's own name, so another sheet of the same workbook still imports
   * fresh instead of overwriting it. */
  reimportTarget?: ReimportTarget | null
}

type Step = "file" | "sheet" | "mapping" | "uploading"

export function SpreadsheetImportPanel({
  projectId,
  username,
  sourceLanguage,
  targetLanguage,
  targetLang,
  getToken,
  ttsSettings,
  onCastUpdated,
  onPreview,
  onCommitError,
  onImported,
  onCancel,
  initialFile,
  reimportTarget,
}: SpreadsheetImportPanelProps) {
  const t = useT()
  const [step, setStep] = useState<Step>("file")
  const [error, setError] = useState<string | null>(null)
  const [sheets, setSheets] = useState<SpreadsheetSheet[]>([])
  const [selectedSheet, setSelectedSheet] = useState<SpreadsheetSheet | null>(null)
  const [fileName, setFileName] = useState("")
  const [sourceFile, setSourceFile] = useState<File | null>(null)
  const consumedInitialFile = useRef<File | null>(null)
  const commitCheckpoint = useRef<{
    refs: FileReference[]
    speakerPairs: SpeakerAssignment[]
    castApplied: boolean
  } | null>(null)

  const handleFile = useCallback(async (file: File) => {
    setError(null)
    commitCheckpoint.current = null
    setFileName(file.name)
    setSourceFile(file)
    const ext = file.name.split(".").pop()?.toLowerCase()
    try {
      assertSourceUploadByteLength(file.size)
      if (ext === "xls") {
        setError(t("importExport.spreadsheet.legacyXlsUnsupported"))
        return
      }
      if (ext === "xlsx") {
        const buf = await file.arrayBuffer()
        const parsed = await parseXlsxToSheets(buf)
        if (parsed.length === 0) {
          setError(t("importExport.spreadsheet.noSheetsFound"))
          return
        }
        setSheets(parsed)
        if (parsed.length === 1) {
          setSelectedSheet(parsed[0])
          setStep("mapping")
        } else {
          setStep("sheet")
        }
      } else {
        const text = decodeImportText(await file.arrayBuffer(), file.name)
        const sheet = parseCsvToSheet(text, file.name)
        setSheets([sheet])
        setSelectedSheet(sheet)
        setStep("mapping")
      }
    } catch (err) {
      setError(errorText(err, t("importExport.errors.failedToParseFile")))
    }
  }, [t])

  useEffect(() => {
    if (!initialFile || consumedInitialFile.current === initialFile) return
    consumedInitialFile.current = initialFile
    void handleFile(initialFile)
  }, [handleFile, initialFile])

  async function handleMappingConfirm(mapping: ColumnMapping, hasHeader: boolean) {
    if (!selectedSheet || !sourceFile) return
    setError(null)

    const mappedRows = applyColumnMapping(selectedSheet.rows, mapping, hasHeader)
    if (mappedRows.length === 0) {
      setError(t("importExport.spreadsheet.noDataRows"))
      return
    }

    const strings = mappedRowsToStrings(mappedRows)
    const sheetName = selectedSheet.name === fileName
      ? fileName
      : `${fileName}${SHEET_NAME_SEPARATOR}${selectedSheet.name}`
    const sourceFormat: FileType = sourceFile.name.toLowerCase().endsWith(".xlsx")
      ? "xlsx"
      : sourceFile.name.toLowerCase().endsWith(".tsv")
        ? "tsv"
        : "csv"
    const importResult: ImportResult = {
      name: sheetName,
      strings,
      rawBytes: await sourceFile.arrayBuffer(),
      rawSourceFormat: sourceFormat,
    }

    if (onPreview) {
      onPreview([importResult], async () => {
        await doCommit(importResult, mapping, sourceFormat)
      })
      return
    }

    setStep("uploading")
    await doCommit(importResult, mapping, sourceFormat)
  }

  async function doCommit(importResult: ImportResult, _mapping: ColumnMapping, sourceFormat: FileType) {
    setStep("uploading")
    onCommitError?.(null)
    try {
      const reimportFileIds = reimportFileIdsForResult(importResult.name, reimportTarget ?? undefined)
      const ctx: ImportContext = {
        projectId,
        author: username,
        sourceLanguage,
        targetLanguage,
        targetLang,
        getToken,
        ...(reimportFileIds ? { reimportFileIds } : {}),
      }
      if (!sourceFile) throw new LocalizedError(t("importExport.spreadsheet.sourceUnavailable"))
      const prepared: PreparedImportFile = {
        fileType: sourceFormat,
        results: [importResult],
      }
      let checkpoint = commitCheckpoint.current
      if (!checkpoint) {
        const imported = await importFile(sourceFile, ctx, prepared)
        checkpoint = {
          refs: imported.refs,
          speakerPairs: imported.speakerPairs,
          castApplied: false,
        }
        commitCheckpoint.current = checkpoint
      }

      // Apply cast additions if any speaker/cast column was mapped
      if (!checkpoint.castApplied) {
        if (onCastUpdated && checkpoint.speakerPairs.some((p) => p.speaker)) {
          // AQU-2125: a line the import named is cast by its character.
          const cast = buildSpeakerCastWrite(checkpoint.speakerPairs, ttsSettings, uuidv7)
          await onCastUpdated({ voices: cast.voices, castAssignments: cast.castAssignments })
        }
        // Replace the checkpoint rather than mutating it in place, so a retry
        // still sees the cast as applied without an in-place write to a value
        // that came out of a hook (react-hooks/immutability).
        checkpoint = { ...checkpoint, castApplied: true }
        commitCheckpoint.current = checkpoint
      }

      await onImported(checkpoint.refs)
    } catch (err) {
      const message = errorText(err, t("common.uploadFailed"))
      setError(message)
      onCommitError?.(message)
      setStep("mapping")
    }
  }

  // ── Step: file drop/select ──────────────────────────────────────────────────
  if (step === "file") {
    return (
      <div className="flex flex-col gap-4 py-2">
        <div>
          <p className="text-sm font-medium">{t("importExport.spreadsheet.title")}</p>
          <p className="text-xs text-muted-foreground">
            {t("importExport.spreadsheet.description")}
          </p>
        </div>
        <div
          className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-muted p-8 gap-3"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            const file = e.dataTransfer.files[0]
            if (file) handleFile(file)
          }}
        >
          <p className="text-sm text-muted-foreground">{t("importExport.spreadsheet.dropZoneHint")}</p>
          <label>
            <span className="inline-flex items-center rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent transition-colors">
              {t("editor.video.chooseFile")}
            </span>
            <input
              type="file"
              accept=".csv,.tsv,.xlsx"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) handleFile(file)
              }}
            />
          </label>
          <p className="text-xs text-muted-foreground">{t("importExport.spreadsheet.acceptedFormats")}</p>
        </div>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex justify-end">
          <Button variant="ghost" onClick={onCancel}>{t("common.cancel")}</Button>
        </div>
      </div>
    )
  }

  // ── Step: sheet selection ───────────────────────────────────────────────────
  if (step === "sheet") {
    return (
      <div className="flex flex-col gap-4 py-2">
        <div>
          <p className="text-sm font-medium">{t("importExport.spreadsheet.selectSheetTitle")}</p>
          <p className="text-xs text-muted-foreground">
            {t("importExport.spreadsheet.selectSheetUnitHint")}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          {sheets.map((s, i) => (
            <button
              key={i}
              type="button"
              className="rounded-lg border p-3 text-start hover:border-primary hover:bg-primary/5 transition-colors"
              onClick={() => {
                setSelectedSheet(s)
                setStep("mapping")
              }}
            >
              <p className="text-sm font-medium">{s.name}</p>
              <p className="text-xs text-muted-foreground">{t("importExport.spreadsheet.sheetRowCount", { count: s.rows.length })}</p>
            </button>
          ))}
        </div>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex justify-end">
          <Button variant="ghost" onClick={onCancel}>{t("common.cancel")}</Button>
        </div>
      </div>
    )
  }

  // ── Step: column mapping ────────────────────────────────────────────────────
  if (step === "mapping" && selectedSheet) {
    return (
      <ColumnMappingPanel
        sheet={selectedSheet}
        onConfirm={handleMappingConfirm}
        onCancel={onCancel}
        error={error}
      />
    )
  }

  // ── Step: uploading ─────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-8">
      <p className="text-sm font-medium">{t("common.uploading")}</p>
      <p className="text-xs text-muted-foreground">{t("importExport.spreadsheet.sendingCells")}</p>
    </div>
  )
}
