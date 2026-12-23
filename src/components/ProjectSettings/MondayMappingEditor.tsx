// Monday.com mapping tables — read-only preview (AI proposal review) and the
// manual row editor for a linked board. Split out of MondayIntegrationSection
// to keep both files under the ~500-line budget.
//
// Column titles come from the cached/fetched board structure when available;
// we fall back to the raw column id so the tables stay usable when the caller
// can't fetch structure (e.g. project maintainer without org maintainer role).
//
// Airtable's settings use the same tables (AQU-804): `copy` and
// `readOnlyTypes` carry its words and field types, Monday's by default.

import { useMemo, useState } from "react"
import { Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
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
import type { MondayBoardStructure } from "@/lib/monday/api"
import {
  MONDAY_METRIC_KEYS,
  MONDAY_METRIC_LABELS,
  MONDAY_READONLY_COLUMN_TYPES,
  type MondayColumnMapping,
  type MondayMetricKey,
} from "@/lib/monday/types"
import { useT } from "@/lib/i18n/I18nProvider"
import { MONDAY_MAPPING_COPY, type MappingCopy } from "@/lib/integrations/sync-ui"

function columnTitle(structure: MondayBoardStructure | null, columnId: string): string {
  return structure?.columns.find((c) => c.id === columnId)?.title ?? columnId
}

/** Read-only mapping preview — used in the AI proposal review step. */
export function MondayMappingTable({
  columns,
  structure,
  copy = MONDAY_MAPPING_COPY,
}: {
  columns: MondayColumnMapping[]
  structure: MondayBoardStructure | null
  copy?: MappingCopy
}) {
  const t = useT()
  if (columns.length === 0) {
    return <p className="text-sm text-muted-foreground">{t(copy.noColumnsMapped)}</p>
  }
  return (
    <Table data-testid="monday-mapping-preview">
      <TableHeader>
        <TableRow>
          <TableHead>{t(copy.columnHeader)}</TableHead>
          <TableHead>{t("fileDetails.type")}</TableHead>
          <TableHead>{t("projectSettings.monday.metricHeader")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {columns.map((c) => (
          <TableRow key={`${c.columnId}:${c.metric}`}>
            <TableCell>{columnTitle(structure, c.columnId)}</TableCell>
            <TableCell className="text-muted-foreground">{c.columnType}</TableCell>
            <TableCell>{MONDAY_METRIC_LABELS[c.metric] ?? c.metric}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** Resolve a column's Monday type from live structure, falling back to the type
 *  already recorded on the row (structure may be unfetchable for this caller). */
function resolveColumnType(
  structure: MondayBoardStructure | null,
  columnId: string,
  previous: MondayColumnMapping[],
): string {
  return (
    structure?.columns.find((c) => c.id === columnId)?.type ??
    previous.find((c) => c.columnId === columnId)?.columnType ??
    "text"
  )
}

/**
 * Controlled (Monday column → metric) rows with add/remove. Shared by the
 * linked-board editor below and by the setup wizard's review step, so an AI
 * proposal is corrected with exactly the same controls used to edit a saved
 * mapping — one implementation, one set of affordances.
 *
 * Read-only column types are kept out of the picker (the server enforces this
 * too); an already-mapped id missing from structure still renders so a stale
 * row stays visible and removable.
 */
export function MondayMappingRows({
  rows,
  structure,
  disabled,
  onChange,
  copy = MONDAY_MAPPING_COPY,
  readOnlyTypes = MONDAY_READONLY_COLUMN_TYPES,
}: {
  rows: MondayColumnMapping[]
  structure: MondayBoardStructure | null
  disabled: boolean
  onChange: (rows: MondayColumnMapping[]) => void
  copy?: MappingCopy
  /** Column types nothing can write; kept out of the picker. */
  readOnlyTypes?: ReadonlySet<string>
}) {
  const t = useT()
  const writableColumns = useMemo(
    () => (structure?.columns ?? []).filter((c) => !readOnlyTypes.has(c.type)),
    [structure, readOnlyTypes],
  )

  const columnItems = useMemo(() => {
    const items: Record<string, string> = {}
    for (const c of writableColumns) items[c.id] = c.title
    for (const r of rows) {
      if (r.columnId && !(r.columnId in items)) items[r.columnId] = columnTitle(structure, r.columnId)
    }
    return items
  }, [writableColumns, rows, structure])

  const metricItems = useMemo(() => {
    const items: Record<string, string> = {}
    for (const k of MONDAY_METRIC_KEYS) items[k] = MONDAY_METRIC_LABELS[k]
    return items
  }, [])

  function updateRow(index: number, patch: Partial<MondayColumnMapping>) {
    onChange(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)))
  }

  return (
    <div className="space-y-3">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t(copy.columnHeader)}</TableHead>
            <TableHead>{t("projectSettings.monday.metricHeader")}</TableHead>
            <TableHead className="w-10" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, i) => (
            // Index key is fine here: rows are edited in place and removals
            // re-render the whole small list.
            <TableRow key={i}>
              <TableCell>
                <Select
                  items={columnItems}
                  value={row.columnId || null}
                  onValueChange={(value) => {
                    const columnId = (value as string) ?? ""
                    updateRow(i, {
                      columnId,
                      columnType: resolveColumnType(structure, columnId, rows),
                    })
                  }}
                  disabled={disabled}
                >
                  <SelectTrigger aria-label={t(copy.columnHeader)}>
                    <SelectValue placeholder={t(copy.pickColumnPlaceholder)} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {Object.entries(columnItems).map(([id, title]) => (
                        <SelectItem key={id} value={id}>
                          {title}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </TableCell>
              <TableCell>
                <Select
                  items={metricItems}
                  value={row.metric}
                  onValueChange={(value) => updateRow(i, { metric: value as MondayMetricKey })}
                  disabled={disabled}
                >
                  <SelectTrigger aria-label={t("projectSettings.monday.metricHeader")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {MONDAY_METRIC_KEYS.map((k) => (
                        <SelectItem key={k} value={k}>
                          {MONDAY_METRIC_LABELS[k]}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </TableCell>
              <TableCell>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("projectSettings.monday.removeMappingRowAriaLabel")}
                  disabled={disabled}
                  onClick={() => onChange(rows.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Button
        variant="outline"
        disabled={disabled}
        onClick={() =>
          onChange([...rows, { columnId: "", columnType: "text", metric: "completion_pct" }])
        }
      >
        <Plus data-icon="inline-start" /> {t("projectSettings.monday.addRowButton")}
      </Button>
    </div>
  )
}

/**
 * Manual mapping editor for a linked board — the shared rows plus an explicit
 * Save (maps to PATCH { config }).
 */
export function MondayMappingEditor({
  initialColumns,
  structure,
  disabled,
  saving,
  onSave,
  requestedRow = null,
  copy,
  readOnlyTypes,
  testId = "monday-mapping-editor",
}: {
  initialColumns: MondayColumnMapping[]
  structure: MondayBoardStructure | null
  disabled: boolean
  saving: boolean
  onSave: (columns: MondayColumnMapping[]) => void
  /** "Map it" on a new board column: add a row for it (once per click). */
  requestedRow?: { row: MondayColumnMapping; nonce: number } | null
  copy?: MappingCopy
  readOnlyTypes?: ReadonlySet<string>
  testId?: string
}) {
  const t = useT()
  const [rows, setRows] = useState<MondayColumnMapping[]>(initialColumns)
  // "Map it" adds the column's row once per click. Adjusting state while
  // rendering (not in an effect) so the row is there on the same paint.
  const [seenNonce, setSeenNonce] = useState(requestedRow?.nonce)
  if (requestedRow && requestedRow.nonce !== seenNonce) {
    setSeenNonce(requestedRow.nonce)
    const { row } = requestedRow
    setRows((prev) => (prev.some((r) => r.columnId === row.columnId) ? prev : [...prev, row]))
  }

  const isDirty = useMemo(() => {
    const current = rows.map((r) => `${r.columnId}:${r.metric}`).join("|")
    const base = initialColumns.map((c) => `${c.columnId}:${c.metric}`).join("|")
    return current !== base
  }, [rows, initialColumns])

  const complete = rows.every((r) => r.columnId !== "")

  return (
    <div className="space-y-3" data-testid={testId}>
      <MondayMappingRows
        rows={rows}
        structure={structure}
        disabled={disabled}
        onChange={setRows}
        copy={copy}
        readOnlyTypes={readOnlyTypes}
      />
      <Button
        disabled={disabled || saving || !isDirty || !complete}
        onClick={() => onSave(rows.filter((r) => r.columnId))}
      >
        {t(saving ? "common.saving" : "projectSettings.monday.saveMapping")}
      </Button>
    </div>
  )
}
