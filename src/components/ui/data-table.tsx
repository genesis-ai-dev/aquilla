import * as React from "react"
import { Link } from "react-router-dom"
import {
  flexRender,
  functionalUpdate,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type FilterFn,
  type Row,
  type SortingState,
  type Table as TanStackTable,
} from "@tanstack/react-table"
import {
  parseColWidthPx,
  useVirtualColumnWidths,
  VirtualizedDataTableBody,
} from "@/components/ui/data-table-virtual"
import {
  ROW_INDEX_ATTRIBUTE,
  RowWindowSpacer,
  useRowWindow,
} from "@/components/ui/data-table-window"

import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { createMenuHandle } from "@/components/ui/menu-parts"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import {
  DataTableColumnHeader,
  DataTableSortingContext,
} from "@/components/ui/data-table-column-header"
import { LoadingCursor } from "@/components/ui/loading-cursor"
import { cn } from "@/lib/utils"
import { MoreHorizontal, Search } from "lucide-react"
import { useT } from "@/lib/i18n/I18nProvider"

const SKELETON_ROW_COUNT = 8

/** Idle search chrome. Loading disables the field but must not swap in
 *  InputGroup's muted `has-disabled:bg-input/*` / opacity — that flash is
 *  the only difference between page-load and ready. */
const TABLE_SEARCH_GROUP_CLASS =
  "max-w-xs bg-card has-disabled:bg-card has-disabled:opacity-100 dark:has-disabled:bg-input/30"
const TABLE_SEARCH_INPUT_CLASS = "disabled:opacity-100"

function columnMetaClass(meta: unknown) {
  const m = meta as { align?: "right"; className?: string; hidden?: boolean } | undefined
  return cn(m?.align === "right" && "text-end", m?.className)
}

function columnId<TData, TValue>(col: ColumnDef<TData, TValue>): string | undefined {
  if (col.id != null) return col.id
  if ("accessorKey" in col && (typeof col.accessorKey === "string" || typeof col.accessorKey === "number")) {
    return String(col.accessorKey)
  }
  return undefined
}

/** First sortable *visible* column, ascending — tables are never unsorted. */
function defaultSorting<TData, TValue>(
  columns: ColumnDef<TData, TValue>[],
): SortingState {
  for (const col of columns) {
    if (col.enableSorting === false) continue
    const meta = col.meta as { hidden?: boolean } | undefined
    if (meta?.hidden) continue
    const id = columnId(col)
    if (!id) continue
    return [{ id, desc: false }]
  }
  return []
}

function hiddenColumnVisibility<TData, TValue>(
  columns: ColumnDef<TData, TValue>[],
): Record<string, boolean> {
  const visibility: Record<string, boolean> = {}
  for (const col of columns) {
    const meta = col.meta as { hidden?: boolean } | undefined
    if (!meta?.hidden) continue
    const id = columnId(col)
    if (id) visibility[id] = false
  }
  return visibility
}

function DataTableColGroup<TData>({
  table,
  widths,
}: {
  table: TanStackTable<TData>
  widths?: number[] | null
}) {
  if (widths && widths.length > 0) {
    return (
      <colgroup>
        {widths.map((width, i) => (
          <col key={i} style={{ width }} />
        ))}
      </colgroup>
    )
  }
  return (
    <colgroup>
      {table.getVisibleLeafColumns().map((col) => (
        <col
          key={col.id}
          className={cn(
            col.id === "expand" && "w-8",
            columnMetaClass(col.columnDef.meta),
          )}
        />
      ))}
    </colgroup>
  )
}

function DataTableHeaderTable<TData>({
  table,
  sorting,
  dense,
  tableClassName,
  sticky,
}: {
  table: TanStackTable<TData>
  /** Reactive sort so the compiler cannot freeze this header against a stable `table`. */
  sorting: SortingState
  dense: boolean
  tableClassName?: string
  sticky?: boolean
}) {
  const widths = useVirtualColumnWidths()
  return (
    <table
      data-slot="table"
      data-sorting={sorting.map((item) => `${item.id}:${item.desc ? "desc" : "asc"}`).join(",")}
      className={cn(
        "w-full caption-bottom text-sm",
        widths && "table-fixed",
        tableClassName,
      )}
    >
      <DataTableColGroup table={table} widths={widths} />
      <TableHeader>
        {table.getHeaderGroups().map((headerGroup) => (
          <TableRow key={headerGroup.id} className="hover:bg-transparent">
            {headerGroup.headers.map((header) => {
              if (!header.column.getIsVisible()) return null
              return (
                <TableHead
                  key={header.id}
                  className={cn(
                    dense ? "h-9 py-1.5" : "h-11",
                    header.column.id === "expand" ? "w-8" : undefined,
                    columnMetaClass(header.column.columnDef.meta),
                    sticky && "bg-card",
                  )}
                >
                  {header.isPlaceholder
                    ? null
                    : flexRender(header.column.columnDef.header, header.getContext())}
                </TableHead>
              )
            })}
          </TableRow>
        ))}
      </TableHeader>
    </table>
  )
}

function DataTableVirtualRowTable<TData>({
  table,
  tableClassName,
  children,
}: {
  table: TanStackTable<TData>
  tableClassName?: string
  children: React.ReactNode
}) {
  const widths = useVirtualColumnWidths()
  return (
    <table
      data-slot="table"
      className={cn(
        "w-full caption-bottom text-sm",
        widths && "table-fixed",
        tableClassName,
      )}
    >
      <DataTableColGroup table={table} widths={widths} />
      <tbody data-slot="table-body">{children}</tbody>
    </table>
  )
}

function dataTableRowCells<TData>(
  row: Row<TData>,
  dense: boolean,
  rowLink?: DataTableRowLink<TData>,
) {
  return row.getVisibleCells().map((cell) => {
    const content = flexRender(cell.column.columnDef.cell, cell.getContext())
    return (
      <TableCell
        key={cell.id}
        className={cn(
          dense ? "py-1.5" : "py-2.5",
          "overflow-hidden",
          columnMetaClass(cell.column.columnDef.meta),
        )}
      >
        {rowLink && cell.column.id === rowLink.columnId ? (
          // Real <a href> so keyboard, screen-reader, and automated users can
          // reach what mouse users get from the row click. Under Tailwind
          // preflight an anchor inherits color/decoration, so it looks like
          // the plain cell. A plain activation (click, Enter) defers to the
          // row's onClick — one navigation path, no double push — while
          // modifier/middle clicks keep native open-in-new-tab behaviour.
          <Link
            to={rowLink.to(row.original)}
            className="block min-w-0"
            onClick={(e) => {
              const plain =
                e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
              if (plain) e.preventDefault()
              else e.stopPropagation()
            }}
          >
            {content}
          </Link>
        ) : (
          content
        )}
      </TableCell>
    )
  })
}

function dataTableRowProps<TData>(
  row: Row<TData>,
  {
    rowClassName,
    onRowClick,
    getRowAttributes,
    hasMenu,
  }: {
    rowClassName?: string | ((row: TData) => string | undefined)
    onRowClick?: (row: TData) => void
    getRowAttributes?: (
      row: TData,
    ) => Record<string, string | number | undefined | null> | undefined
    hasMenu: boolean
  },
) {
  return {
    "data-state": row.getIsSelected() && "selected",
    ...getRowAttributes?.(row.original),
    className: cn(
      hasMenu && "group",
      typeof rowClassName === "function"
        ? rowClassName(row.original)
        : rowClassName,
    ),
    onClick: onRowClick ? () => onRowClick(row.original) : undefined,
  } as const
}

/** A row-level link for `DataTable.rowLink` (see that prop). */
export interface DataTableRowLink<TData> {
  columnId: string
  to: (row: TData) => string
}

/**
 * Docs-aligned data table shell — see
 * https://ui.shadcn.com/docs/components/base/data-table
 *
 * Tip from the guide: extract to `components/ui/data-table.tsx` when reused.
 * Callers own column defs and data; this owns the Table chrome + flexRender loop.
 *
 * Sorting is always on: headers toggle asc↔desc only (never clear). When
 * `initialSorting` is omitted, the first sortable column starts ascending.
 */
interface DataTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[]
  data: TData[]
  getRowId?: (originalRow: TData, index: number) => string
  initialSorting?: SortingState
  /**
   * Called with the new sort whenever someone changes it from a header, so a
   * caller can remember it (AQU-2259: the project list). Not called for the
   * initial sort.
   */
  onSortingChange?: (sorting: SortingState) => void
  /** When set, renders a search input that drives TanStack `globalFilter`. */
  searchPlaceholder?: string
  /**
   * Controlled search. When set with `onSearchChange`, the field does not
   * filter rows locally — the parent fetches a server page (async combobox /
   * infinite-scroll tables).
   */
  searchValue?: string
  onSearchChange?: (value: string) => void
  /**
   * In-field spinner while an async search is pending (debounce or fetch).
   * Independent of `loading`, which skeletonizes the table body.
   */
  searching?: boolean
  globalFilterFn?: FilterFn<TData>
  /** Extra controls in the toolbar row (counts, lens filters, etc.). */
  toolbar?: React.ReactNode | ((table: TanStackTable<TData>) => React.ReactNode)
  testId?: string
  /** Optional class on each body row (e.g. `align-top` for dense admin cells). */
  rowClassName?: string | ((row: TData) => string | undefined)
  /** When set, clicking a body row invokes this handler (e.g. navigate on row). */
  onRowClick?: (row: TData) => void
  /**
   * Pair with `onRowClick` when the click navigates: wraps the named column's
   * cell content in a real link to the same destination, so the row is
   * reachable without a mouse (AQU-1330). Choose a column whose cell holds no
   * interactive controls.
   */
  rowLink?: DataTableRowLink<TData>
  /** Extra attributes on each body row (e.g. `data-project-id` for tests). */
  getRowAttributes?: (
    row: TData,
  ) => Record<string, string | number | undefined | null> | undefined
  /**
   * Items for a body row's menu, reachable two ways: right-click anywhere on the
   * row, or the ⋯ button (`DataTableRowActionsButton`) in an actions column.
   * Return the items themselves (`MenuItem`, `MenuSeparator`, `MenuSub`, …) —
   * this owns the popup around them, because each way of opening needs its own
   * root. Return null to skip the menu for that row.
   */
  renderRowMenuItems?: (row: TData) => React.ReactNode
  /** Optional detail row rendered under a data row (e.g. expandable tenants). */
  renderSubRow?: (row: TData) => React.ReactNode
  /** Shown when there are no rows to display (empty data or search/filter miss). */
  emptyState?: React.ReactNode | ((table: TanStackTable<TData>) => React.ReactNode)
  /**
   * Keep search/toolbar chrome and skeletonize the table body. Search stays
   * visible (disabled) so the toolbar does not jump when rows arrive.
   */
  loading?: boolean
  /** Accessible status label while `loading` is true. */
  loadingLabel?: string
  /**
   * Compact row/header padding for portfolio-style lists (ReUI DataGrid `dense`).
   * Off = comfortable row height (`py-2.5` / `h-11`); on = tight (`py-1.5` / `h-9`).
   */
  dense?: boolean
  /** Class on the bordered table wrapper (e.g. `border-0` when nested in a card). */
  className?: string
  /** Class on the inner `<table>` (e.g. `table-fixed` so columns share card width). */
  tableClassName?: string
  /**
   * Fill a flex parent and scroll only the table body — keeps search/toolbar
   * pinned above while rows scroll (in-card portfolio panels). When rows are
   * present, the body is a LegendList so large directories stay cheap to paint.
   */
  fillHeight?: boolean
  /** Use one scrollport for sticky columns as well as sticky headers. */
  stickyColumns?: boolean
  /**
   * Keep every row in the DOM as one plain HTML table, with no row windowing.
   *
   * For a table that has no bounded scroll parent — it grows the document
   * instead of scrolling inside a pane — because a virtualizer has no
   * scrollport to window against there. `DataTable` windows rows by default
   * (AQU-2708) and detects that case at runtime too, so this is how a call
   * site says out loud that its table is one of them.
   */
  plainRows?: boolean
  /**
   * Optional last body row (e.g. "Show N more"). Renders as a single colSpan
   * cell so it sits in the table instead of as a detached header/footer control.
   * Hidden while loading or when there are no rows.
   */
  footer?: React.ReactNode
  /** Infinite-scroll sentinel at the end of the body. */
  hasMore?: boolean
  onLoadMore?: () => void
  loadingMore?: boolean
  /** `data-testid` on the infinite-scroll sentinel. */
  loadMoreTestId?: string
}

function DataTable<TData, TValue>({
  columns,
  data,
  getRowId,
  initialSorting,
  onSortingChange,
  searchPlaceholder,
  searchValue,
  onSearchChange,
  searching = false,
  globalFilterFn,
  toolbar,
  testId,
  rowClassName,
  onRowClick,
  rowLink,
  getRowAttributes,
  renderRowMenuItems,
  renderSubRow,
  emptyState,
  loading = false,
  loadingLabel,
  dense = false,
  className,
  tableClassName,
  fillHeight = false,
  stickyColumns = false,
  plainRows = false,
  footer,
  hasMore = false,
  onLoadMore,
  loadingMore = false,
  loadMoreTestId = "project-directory-load-more",
}: DataTableProps<TData, TValue>) {
  const t = useT()
  const [sorting, setSorting] = React.useState<SortingState>(
    () => (initialSorting?.length ? initialSorting : defaultSorting(columns)),
  )
  const [globalFilter, setGlobalFilter] = React.useState("")
  // Follows the columns' `meta.hidden`, so a caller can hide a column without
  // remounting the table (q328: tablet-narrow project tables), keeping its
  // sort and scroll. Nothing else sets visibility.
  const columnVisibility = React.useMemo(() => hiddenColumnVisibility(columns), [columns])

  const table = useReactTable({
    data,
    columns,
    getRowId,
    // Always sorted: header clicks flip asc↔desc only (never clear).
    // First-click dir on a new column is auto (strings asc / numbers desc)
    // unless the column sets sortDescFirst.
    enableSortingRemoval: false,
    enableMultiSort: false,
    onSortingChange: (updater) => {
      const next = functionalUpdate(updater, table.getState().sorting)
      setSorting(next)
      onSortingChange?.(next)
    },
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    globalFilterFn,
    state: {
      sorting,
      globalFilter,
      columnVisibility,
    },
  })

  const toolbarNode = typeof toolbar === "function" ? toolbar(table) : toolbar
  const emptyStateNode = typeof emptyState === "function" ? emptyState(table) : emptyState
  const tableRows = table.getRowModel().rows
  const hasRows = tableRows.length > 0
  const showEmpty = !loading && !hasRows && emptyStateNode
  const statusLabel = loadingLabel ?? t("common.loadingSpinner")
  const visibleColumnCount = table.getVisibleLeafColumns().length
  const virtualize = fillHeight && !stickyColumns && hasRows && !loading && !showEmpty
  const columnWidthHints = React.useMemo(
    () =>
      table.getVisibleLeafColumns().map((col) =>
        col.id === "expand" ? 32 : parseColWidthPx(columnMetaClass(col.columnDef.meta)),
      ),
    // `columns` / visibility, not `table` — useReactTable returns a new object
    // every render and would rebuild the ResizeObserver loop.
    [visibleColumnCount, columns, columnVisibility],
  )

  const virtualExtraData = React.useMemo(
    () => ({
      sorting,
      dense,
      renderSubRow,
      renderRowMenuItems,
      loadingMore,
      hasMore,
    }),
    [sorting, dense, renderSubRow, renderRowMenuItems, loadingMore, hasMore],
  )

  const renderVirtualRow = React.useCallback(
    (row: Row<TData>) => {
      const sub = renderSubRow?.(row.original)
      const menuItems = renderRowMenuItems?.(row.original) ?? null
      const cells = dataTableRowCells(row, dense, rowLink)
      const rowProps = dataTableRowProps(row, {
        rowClassName,
        onRowClick,
        getRowAttributes,
        hasMenu: Boolean(menuItems),
      })
      return (
        <DataTableVirtualRowTable table={table} tableClassName={tableClassName}>
          {menuItems ? (
            <DataTableRowMenu rowId={row.id} rowProps={rowProps} items={menuItems}>
              {cells}
            </DataTableRowMenu>
          ) : (
            <TableRow {...rowProps}>{cells}</TableRow>
          )}
          {sub}
        </DataTableVirtualRowTable>
      )
    },
    [
      table,
      tableClassName,
      dense,
      renderSubRow,
      renderRowMenuItems,
      rowClassName,
      onRowClick,
      rowLink,
      getRowAttributes,
    ],
  )

  const bodyRef = React.useRef<HTMLTableSectionElement>(null)

  /**
   * AQU-2655: one ⋯ menu root for the whole table. Each row's ⋯ button is a
   * detached trigger of it that carries its row id, so a closed menu costs a
   * row one trigger instead of a whole menu root.
   */
  const [rowActionsMenu] = React.useState(() => createMenuHandle<string>())

  /**
   * Row windowing for the plain table (AQU-2708): with a bounded scroll parent
   * only the rows near the scrollport are mounted, so an uncapped list — every
   * project the platform has ever had — costs a screenful of rows to paint
   * instead of all of them. Null means "mount every row", as before.
   *
   * Off for `fillHeight` (LegendList owns that body), while loading or empty,
   * for a table whose rows carry `renderSubRow` detail rows (their heights are
   * not uniform), and wherever a call site passes `plainRows`.
   */
  const rowWindow = useRowWindow({
    rowCount: tableRows.length,
    getRowKey: (index) => tableRows[index]?.id ?? index,
    estimateRowPx: dense ? 36 : 44,
    enabled:
      (!fillHeight || stickyColumns) && !plainRows && !renderSubRow && hasRows && !loading && !showEmpty,
    bodyRef,
  })

  /** One body row of the plain table — the same markup windowed or not. */
  const renderBodyRow = (row: Row<TData>, windowIndex?: number) => {
    const sub = renderSubRow?.(row.original)
    const menuItems = renderRowMenuItems?.(row.original) ?? null
    const cells = dataTableRowCells(row, dense, rowLink)
    const rowProps = {
      ...dataTableRowProps(row, {
        rowClassName,
        onRowClick,
        getRowAttributes,
        hasMenu: Boolean(menuItems),
      }),
      // A windowed row names its index in the whole list and hands the
      // window its element, so its real height replaces the estimate — a row
      // whose name wraps is not taken for a one-line row.
      ...(windowIndex == null
        ? {}
        : { [ROW_INDEX_ATTRIBUTE]: windowIndex, ref: rowWindow?.measureRow }),
    }
    return (
      <React.Fragment key={row.id}>
        {menuItems ? (
          <DataTableRowMenu rowId={row.id} rowProps={rowProps} items={menuItems}>
            {cells}
          </DataTableRowMenu>
        ) : (
          <TableRow {...rowProps}>{cells}</TableRow>
        )}
        {sub}
      </React.Fragment>
    )
  }

  const loadMoreFooter =
    (footer || hasMore || loadingMore) && hasRows && !loading ? (
      <div
        role="status"
        data-testid={loadMoreTestId}
        className={cn(
          "flex items-center justify-center gap-2 text-xs text-muted-foreground",
          dense ? "py-1.5" : "py-2.5",
        )}
      >
        {footer}
        {(hasMore || loadingMore) && onLoadMore ? (
          loadingMore ? (
            <>
              <Spinner className="size-3" />
              {t("common.loadingSpinner")}
            </>
          ) : null
        ) : null}
      </div>
    ) : null

  return (
    <DataTableSortingContext.Provider value={sorting}>
    <RowActionsMenuContext.Provider value={rowActionsMenu}>
      <div
        className={cn(
          "flex w-full min-w-0 flex-col",
          fillHeight && "min-h-0 flex-1",
          dense ? "gap-2.5" : "gap-3",
        )}
      >
      {(searchPlaceholder || toolbarNode) && (
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          {searchPlaceholder ? (
            <InputGroup className={TABLE_SEARCH_GROUP_CLASS} aria-busy={searching || undefined}>
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                className={TABLE_SEARCH_INPUT_CLASS}
                placeholder={searchPlaceholder}
                value={onSearchChange ? (searchValue ?? "") : globalFilter}
                onChange={(event) => {
                  const next = event.target.value
                  if (onSearchChange) onSearchChange(next)
                  else setGlobalFilter(next)
                }}
                aria-label={searchPlaceholder}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={loading && !onSearchChange}
              />
              {searching ? (
                <InputGroupAddon align="inline-end">
                  <Spinner className="size-4" aria-label={t("common.searching")} />
                </InputGroupAddon>
              ) : null}
            </InputGroup>
          ) : null}
          {toolbarNode}
        </div>
      )}
      <div
        className={cn(
          "rounded-md border",
          className,
          // After `className` so fillHeight scroll wins over admin
          // `overflow-visible` / `-mx-2` chrome. mx-0 keeps the native
          // scrollbar inside the card instead of clipping it to a sliver.
          // Virtualized lists must not use overflow-hidden here — that
          // clips LegendList's 0.75rem track. The bounded Section already
          // contains the pane. overflow-auto keeps sticky headers and
          // lets wide columns scroll horizontally in the same port.
          fillHeight
            ? virtualize
              ? "mx-0 flex min-h-0 min-w-0 flex-1 flex-col"
              : "mx-0 min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain [&_thead]:sticky [&_thead]:top-0 [&_thead]:z-10 [&_thead]:bg-card"
            : "overflow-hidden",
        )}
        data-testid={testId}
        {...(loading
          ? { role: "status" as const, "aria-busy": true as const, "aria-label": statusLabel }
          : {})}
      >
        {showEmpty ? (
          emptyStateNode
        ) : virtualize ? (
          <VirtualizedDataTableBody
            rows={tableRows}
            extraData={virtualExtraData}
            estimatedItemSize={dense ? 36 : 44}
            columnWidthHints={columnWidthHints}
            header={
              <DataTableHeaderTable
                table={table}
                sorting={sorting}
                dense={dense}
                tableClassName={tableClassName}
                sticky
              />
            }
            renderRow={renderVirtualRow}
            onEndReached={hasMore && onLoadMore && !loadingMore ? onLoadMore : undefined}
            footer={loadMoreFooter}
          />
        ) : (
          <Table className={tableClassName} data-sorting={sorting.map((item) => `${item.id}:${item.desc ? "desc" : "asc"}`).join(",")}>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id} className="hover:bg-transparent">
                  {headerGroup.headers.map((header) => {
                    if (!header.column.getIsVisible()) return null
                    return (
                    <TableHead
                      key={header.id}
                      className={cn(
                        dense ? "h-9 py-1.5" : "h-11",
                        header.column.id === "expand" ? "w-8" : undefined,
                        columnMetaClass(header.column.columnDef.meta),
                        fillHeight && "bg-card",
                      )}
                    >
                      {header.isPlaceholder
                        ? null
                        : flexRender(header.column.columnDef.header, header.getContext())}
                    </TableHead>
                    )
                  })}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody
              ref={bodyRef}
              // The reveal stagger is a mount animation. A windowed body mounts
              // rows as they scroll into view, so it must not run there.
              data-reveal={rowWindow ? undefined : ""}
            >
              {loading ? (
                // One cursor where the first row will start; the rows below
                // keep the table's height so the page does not jump.
                Array.from({ length: SKELETON_ROW_COUNT }, (_, row) => (
                  <TableRow key={`skeleton-${row}`} className="hover:bg-transparent">
                    <TableCell colSpan={visibleColumnCount} className={dense ? "py-1.5" : "py-2.5"}>
                      {row === 0 ? <LoadingCursor /> : <span className="inline-block h-[1em]" />}
                    </TableCell>
                  </TableRow>
                ))
              ) : hasRows ? (
                rowWindow ? (
                  <>
                    <RowWindowSpacer
                      height={rowWindow.paddingTop}
                      colSpan={visibleColumnCount}
                    />
                    {rowWindow.indexes.map((index) => {
                      const row = tableRows[index]
                      return row ? renderBodyRow(row, index) : null
                    })}
                    <RowWindowSpacer
                      height={rowWindow.paddingBottom}
                      colSpan={visibleColumnCount}
                    />
                  </>
                ) : (
                  tableRows.map((row) => renderBodyRow(row))
                )
              ) : (
                <TableRow>
                  <TableCell colSpan={visibleColumnCount} className="h-24 text-center">
                    {t("workspace.dataTable.noResults")}
                  </TableCell>
                </TableRow>
              )}
              {(footer || hasMore || loadingMore) && hasRows && !loading ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell
                    colSpan={visibleColumnCount}
                    className={dense ? "py-1.5" : "py-2.5"}
                  >
                    {footer}
                    {(hasMore || loadingMore) && onLoadMore ? (
                      <LoadMoreSentinel
                        disabled={!hasMore || loadingMore}
                        loading={loadingMore}
                        onVisible={onLoadMore}
                        testId={loadMoreTestId}
                      />
                    ) : null}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        )}
      </div>
      {/* Rendered even for a table without row menus, so a ⋯ button in one
          still opens (an empty menu), as it did when it owned its root. */}
      <DropdownMenu handle={rowActionsMenu}>
          {({ payload }) => {
            // The row as it is now, not as it was when the menu opened.
            const row = typeof payload === "string"
              ? table.getCoreRowModel().rowsById[payload]
              : undefined
            return (
              <DropdownMenuContent
                align="end"
                className={ROW_MENU_CLASS}
                // The popup is portalled out of the table, but React still
                // bubbles its events along the React tree. Rows are often
                // clickable; pressing an item must not count as a click on
                // whatever contains the table either.
                onClick={(event) => event.stopPropagation()}
              >
                {row ? renderRowMenuItems?.(row.original) : null}
              </DropdownMenuContent>
            )
          }}
        </DropdownMenu>
      </div>
    </RowActionsMenuContext.Provider>
      </DataTableSortingContext.Provider>
  )
}

function LoadMoreSentinel({
  disabled,
  loading,
  onVisible,
  testId,
}: {
  disabled: boolean
  loading: boolean
  onVisible: () => void
  testId: string
}) {
  const t = useT()
  const ref = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (disabled) return
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onVisible()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [disabled, onVisible])

  return (
    <div
      ref={ref}
      role="status"
      data-testid={testId}
      className="flex items-center justify-center gap-2 text-xs text-muted-foreground"
    >
      {loading ? (
        <>
          <Spinner className="size-3" />
          {t("common.loadingSpinner")}
        </>
      ) : null}
    </div>
  )
}

/** Both of a row's popups get the same width, so the two routes look alike. */
const ROW_MENU_CLASS = "w-auto min-w-40"

/**
 * Lets the ⋯ button in an actions cell open the same items as its row, without
 * every caller having to hand them to the button as well: the table's one menu
 * root (its handle) and the id of the row the button sits in. The menu asks
 * `renderRowMenuItems` for that row's items when it opens.
 */
const RowActionsMenuContext = React.createContext<ReturnType<typeof createMenuHandle<string>> | null>(null)
const RowMenuRowIdContext = React.createContext<string | null>(null)

/**
 * A row's menu, reachable by right-clicking the row or by pressing its ⋯ button.
 *
 * This needs two roots rather than one: Base UI anchors a context menu's popup to
 * the pointer, so the same root cannot also anchor to a button. The row owns the
 * context-menu root; the button is a detached trigger of the table's one menu
 * root, which sits outside the `<table>` — a non-modal popup renders focus
 * guards next to itself, and a `<tr>` may only contain cells.
 */
function DataTableRowMenu({
  rowId,
  rowProps,
  children,
  items,
}: {
  rowId: string
  rowProps: React.ComponentProps<typeof TableRow>
  children: React.ReactNode
  items: React.ReactNode
}) {
  return (
    <RowMenuRowIdContext.Provider value={rowId}>
      <ContextMenu>
        <ContextMenuTrigger render={<TableRow {...rowProps} />}>
          {children}
        </ContextMenuTrigger>
        <ContextMenuContent className={ROW_MENU_CLASS}>{items}</ContextMenuContent>
      </ContextMenu>
    </RowMenuRowIdContext.Provider>
  )
}

/**
 * Ghost ⋯ control for an actions column, and a real trigger for the row's menu:
 * it carries `aria-haspopup`/`aria-expanded`, and the menu opens under the button
 * for keyboard users as well as pointer users. Pair with `renderRowMenuItems`.
 *
 * Open chrome comes from the shared Button's `aria-expanded` ghost styling, so it
 * appears only when this button opened the menu — not on a row right-click.
 */
function DataTableRowActionsButton({
  label,
  disabled,
  busy,
  revealOnHover = false,
  className,
  ...props
}: {
  label: string
  disabled?: boolean
  busy?: boolean
  /** Hide until the row is hovered / focused / menu opened (appears instantly). */
  revealOnHover?: boolean
  className?: string
} & Omit<
  React.ComponentProps<typeof DropdownMenuTrigger>,
  "children" | "render" | "className" | "disabled" | "aria-label" | "onClick"
>) {
  const handle = React.useContext(RowActionsMenuContext)
  const rowId = React.useContext(RowMenuRowIdContext)

  return (
      <DropdownMenuTrigger
        {...props}
        handle={handle ?? undefined}
        payload={rowId ?? undefined}
        data-row-actions=""
        aria-label={label}
        disabled={disabled}
        // Rows are often clickable; this press belongs to the menu, not the row.
        onClick={(event) => event.stopPropagation()}
        className={cn(
          "text-muted-foreground hover:bg-accent/40 hover:text-foreground",
          // Snap hover/active paint (no muddy transparent→accent fade). Keep
          // transform so the shared Button active translate still works.
          "transition-transform",
          revealOnHover && [
            "opacity-100",
            "[@media(hover:hover)_and_(pointer:fine)]:opacity-0",
            "[@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100",
            "[@media(hover:hover)_and_(pointer:fine)]:focus-visible:opacity-100",
            "[@media(hover:hover)_and_(pointer:fine)]:group-data-popup-open:opacity-100",
            "[@media(hover:hover)_and_(pointer:fine)]:aria-expanded:opacity-100",
          ],
          className,
        )}
        render={<Button type="button" size="icon-sm" variant="ghost" />}
      >
        {busy ? <Spinner /> : <MoreHorizontal className="size-4" />}
      </DropdownMenuTrigger>
  )
}

/**
 * Search + bordered panel skeleton for pages that don't yet have column defs
 * (org context still resolving). Matches DataTable toolbar geometry so the
 * search field does not jump when the real table mounts.
 */
function DataTablePanelSkeleton({
  searchPlaceholder,
  loadingLabel,
  className,
  toolbar,
}: {
  searchPlaceholder?: string
  loadingLabel: string
  className?: string
  toolbar?: React.ReactNode
}) {
  return (
    <div className="flex w-full min-w-0 flex-col gap-2.5">
      {(searchPlaceholder || toolbar) && (
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          {searchPlaceholder ? (
            <InputGroup className={TABLE_SEARCH_GROUP_CLASS}>
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                className={TABLE_SEARCH_INPUT_CLASS}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                disabled
              />
            </InputGroup>
          ) : null}
          {toolbar}
        </div>
      )}
      <div
        role="status"
        aria-busy="true"
        aria-label={loadingLabel}
        className={cn("overflow-hidden rounded-md border", className)}
      >
        <div className="space-y-2 p-2">
          {Array.from({ length: SKELETON_ROW_COUNT }, (_, i) => (
            <div key={i} className="flex h-9 items-center px-2">{i === 0 ? <LoadingCursor /> : null}</div>
          ))}
        </div>
      </div>
    </div>
  )
}

export { DataTable, DataTableColumnHeader, DataTableRowActionsButton, DataTablePanelSkeleton }
export type { DataTableProps }
