/**
 * AQU-316: Column mapping UI for spreadsheet imports.
 *
 * Shown after the user selects a CSV or XLSX file. They choose:
 *   - which column is the source text (required)
 *   - which column is the target translation (optional)
 *   - which column is the cell label / canonical ref (optional)
 *   - which column identifies headings, verses, cues, or other unit types (optional)
 *   - which column is the cast / character name (optional)
 *   - which column is the start/end timestamp (optional)
 *
 * After confirming the mapping the parent proceeds to preview → upload.
 */

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { formatNumber } from "@/lib/i18n/format"
import { useI18n, useT } from "@/lib/i18n/I18nProvider"
import {
  COLUMN_NAMES,
  TABLE_START_ROWS,
  guessTableStart,
  type ColumnMapping,
  type SpreadsheetSheet,
} from "@/lib/parsers/spreadsheet"

export interface ColumnMappingPanelProps {
  /** The sheet whose header + first few rows are shown to help the user map. */
  sheet: SpreadsheetSheet
  /** Called when the user confirms the mapping. The data starts at
   *  `sheet.rows[dataStart]`, below any title and column names. */
  onConfirm: (mapping: ColumnMapping, dataStart: number) => void
  /** Called when the user cancels — return to file selection. */
  onCancel: () => void
  /**
   * AQU-2487 (import sweep, Nov 2): why the last "Map columns" went nowhere
   * (no rows left after the mapping, or the upload failed). Drawn above the
   * buttons; it used to be set by the spreadsheet import and never shown.
   */
  error?: string | null
  /**
   * "create" (default): full mapping for importing a new file — source required.
   * "target": populate an existing file's target column — target is required
   * instead; ref is optional (no ref → rows match cells by order), and so are
   * source (mapped → rows pair with cells by their source text) and start/end
   * timestamps (mapped → rows match cells by timing) (AQU-1375); type and
   * cast columns are hidden since they don't apply.
   */
  mode?: "create" | "target"
}

const PREVIEW_ROWS = 5

/** One labelled dropdown row. */
function OptionSelect({
  label,
  items,
  value,
  onChange,
  required,
}: {
  label: string
  items: { value: string; label: string }[]
  value: string
  onChange: (v: string) => void
  required?: boolean
}) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-40 shrink-0 text-xs font-medium text-foreground/80">
        {label}
        {required && <span className="ms-0.5 text-destructive">*</span>}
      </span>
      <Select items={items} value={value} onValueChange={(v) => onChange(v ?? "")}>
        <SelectTrigger size="sm" className="text-xs" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {items.map((it) => (
              <SelectItem key={it.value} value={it.value}>
                {it.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  )
}

/** One column selector row. */
function ColSelect({
  label,
  headers,
  value,
  onChange,
  required,
}: {
  label: string
  headers: string[]
  value: number | null
  onChange: (v: number | null) => void
  required?: boolean
}) {
  const t = useT()
  // items on the root so the closed trigger renders the label, not the value.
  const items = [
    { value: "", label: t("importExport.columnMapping.ignoreOption") },
    ...headers.map((h, i) => ({
      value: String(i),
      label: h || t("importExport.columnMapping.columnFallbackName", { index: i + 1 }),
    })),
  ]
  return (
    <OptionSelect
      label={label}
      items={items}
      value={value === null ? "" : String(value)}
      onChange={(v) => onChange(v === "" ? null : parseInt(v, 10))}
      required={required}
    />
  )
}

export function ColumnMappingPanel({ sheet, onConfirm, onCancel, mode = "create", error = null }: ColumnMappingPanelProps) {
  const { t, locale } = useI18n()
  const targetMode = mode === "target"
  // A sheet can open with a title, so the table's first row is not always the
  // sheet's: guessed here, and the person's to change.
  const [tableStart, setTableStart] = useState(() => guessTableStart(sheet.rows))
  const startChoices = sheet.rows
    .slice(0, TABLE_START_ROWS)
    .flatMap((row, i) => (i === tableStart || row.some((cell) => cell.trim() !== "") ? [i] : []))
  const rows = sheet.rows.slice(tableStart)
  const firstRow = rows[0] ?? []
  const [hasHeader, setHasHeader] = useState(true)
  const columnFallback = (index: number) =>
    t("importExport.columnMapping.columnFallbackName", { index: index + 1 })
  // As many columns as the widest row fills: a short first row must not hide
  // the columns below it.
  const columnCount = rows.reduce(
    (widest, row) => Math.max(widest, row.findLastIndex((cell) => cell.trim() !== "") + 1),
    firstRow.length,
  )
  const headers = Array.from(
    { length: columnCount },
    (_, i) => (hasHeader && firstRow[i]) || columnFallback(i),
  )

  // Auto-detect common header names
  function autoDetect(names: string[]): number | null {
    const lc = firstRow.map((h) => h.trim().toLowerCase())
    for (const name of names) {
      const idx = lc.indexOf(name)
      if (idx !== -1) return idx
    }
    return null
  }

  const detectedSource = autoDetect(COLUMN_NAMES.source)
  const detectedTarget = autoDetect(COLUMN_NAMES.target)
  // What the person picked stays picked when they move the table's first row;
  // only the guesses are made again.
  const [picked, setPicked] = useState<Partial<ColumnMapping>>({})
  const mapping: ColumnMapping = {
    // In target mode a source column is optional and steers the pairing
    // (AQU-1375), so only a column headed as source is assumed — column 1
    // of a ref/target sheet holds refs, and pairing by them would flag every row.
    sourceCol: detectedSource ?? (!targetMode && firstRow.length >= 1 ? 0 : null),
    // Only assume a generic two-column source/target sheet when no semantic
    // source header was found. A ref/source/type sheet must not silently copy
    // its source text into the target lane.
    targetCol: detectedTarget ?? (detectedSource === null && firstRow.length >= 2 ? 1 : null),
    labelCol: autoDetect(COLUMN_NAMES.label),
    typeCol: autoDetect(COLUMN_NAMES.type),
    castCol: autoDetect(COLUMN_NAMES.cast),
    startCol: autoDetect(COLUMN_NAMES.start),
    endCol: autoDetect(COLUMN_NAMES.end),
    ...picked,
  }

  function set(field: keyof ColumnMapping, v: number | null) {
    setPicked((p) => ({ ...p, [field]: v }))
  }

  const previewRows = (hasHeader ? rows.slice(1) : rows).slice(0, PREVIEW_ROWS)

  const canConfirm = targetMode ? mapping.targetCol !== null : mapping.sourceCol !== null

  return (
    <div className="flex flex-col gap-4 py-2">
      <div>
        <p className="text-sm font-medium">{t("importExport.columnMapping.mapColumns")}</p>
        <p className="text-xs text-muted-foreground">
          {targetMode
            ? t("importExport.columnMapping.targetModeHint")
            : t("importExport.columnMapping.createModeHint")}
        </p>
      </div>

      {/* Where the table starts, when there is more than one row it could be */}
      {startChoices.length > 1 && (
        <OptionSelect
          label={t("importExport.columnMapping.tableStartLabel")}
          items={startChoices.map((i) => ({
            value: String(i),
            label: t("importExport.review.rowNumber", { number: formatNumber(i + 1, locale) }),
          }))}
          value={String(tableStart)}
          onChange={(v) => setTableStart(parseInt(v, 10))}
        />
      )}

      {/* Header toggle */}
      <label className="flex items-center gap-2 text-xs">
        <Checkbox
          checked={hasHeader}
          onCheckedChange={(checked) => setHasHeader(checked === true)}
        />
        {t("importExport.columnMapping.firstRowIsHeader")}
      </label>

      {/* Column selectors */}
      <div className="flex flex-col gap-2">
        {!targetMode && (
          <ColSelect
            label={t("importExport.columnMapping.sourceColumnLabel")}
            headers={headers}
            value={mapping.sourceCol}
            onChange={(v) => set("sourceCol", v)}
            required
          />
        )}
        <ColSelect
          label={t("importExport.columnMapping.targetColumnLabel")}
          headers={headers}
          value={mapping.targetCol}
          onChange={(v) => set("targetCol", v)}
          required={targetMode}
        />
        {targetMode && (
          <ColSelect
            label={t("importExport.columnMapping.sourceColumnLabel")}
            headers={headers}
            value={mapping.sourceCol}
            onChange={(v) => set("sourceCol", v)}
          />
        )}
        <ColSelect
          label={t("importExport.columnMapping.labelColumnLabel")}
          headers={headers}
          value={mapping.labelCol}
          onChange={(v) => set("labelCol", v)}
        />
        {!targetMode && (
          <>
            <ColSelect
              label={t("importExport.columnMapping.typeColumnLabel")}
              headers={headers}
              value={mapping.typeCol ?? null}
              onChange={(v) => set("typeCol", v)}
            />
            <ColSelect
              label={t("importExport.columnMapping.castColumnLabel")}
              headers={headers}
              value={mapping.castCol}
              onChange={(v) => set("castCol", v)}
            />
          </>
        )}
        <ColSelect
          label={t("importExport.columnMapping.startColumnLabel")}
          headers={headers}
          value={mapping.startCol}
          onChange={(v) => set("startCol", v)}
        />
        <ColSelect
          label={t("importExport.columnMapping.endColumnLabel")}
          headers={headers}
          value={mapping.endCol}
          onChange={(v) => set("endCol", v)}
        />
      </div>

      {/* Data preview table */}
      {previewRows.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs font-medium text-foreground/70">{t("importExport.columnMapping.previewRowsHeading", { count: previewRows.length })}</p>
          <ScrollArea className="max-h-40 rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  {headers.map((h, i) => (
                    <TableHead key={i}>{h}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {previewRows.map((row, ri) => (
                  <TableRow key={ri}>
                    {headers.map((_, ci) => (
                      <TableCell key={ci} className="max-w-[160px] truncate">
                        {row[ci] ?? ""}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ScrollArea>
        </div>
      )}

      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

      {/* Actions */}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          disabled={!canConfirm}
          onClick={() => onConfirm(mapping, tableStart + (hasHeader ? 1 : 0))}
        >
          {t("importExport.columnMapping.mapColumns")}
        </Button>
      </div>
    </div>
  )
}
