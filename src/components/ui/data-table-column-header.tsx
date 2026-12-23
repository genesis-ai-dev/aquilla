import * as React from "react"
import { type Column, type SortingState } from "@tanstack/react-table"
import { ArrowDown, ArrowUp } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * DataTable publishes its sorting state here so header chrome can subscribe
 * to it. TanStack's `column` object is a stable instance; `getIsSorted()` is a
 * method read the React Compiler cannot see, so fillHeight / virtualized
 * headers would keep the mount-time arrow after the rows had already moved.
 */
const DataTableSortingContext = React.createContext<SortingState | null>(null)

function sortedFromState(
  sorting: SortingState | null,
  columnId: string,
  fallback: false | "asc" | "desc",
): false | "asc" | "desc" {
  if (!sorting) return fallback
  const entry = sorting.find((item) => item.id === columnId)
  if (!entry) return false
  return entry.desc ? "desc" : "asc"
}

/**
 * Sortable column header — click toggles asc↔desc (sorting never clears;
 * DataTable sets enableSortingRemoval: false). Switching to another column
 * sorts that column instead. First direction is auto: strings ascend
 * (A→Z / ↓), numbers descend (high→low / ↑), overridable per column with
 * `sortDescFirst`.
 *
 * Ghost-button hover chrome that bleeds around the title (padding + matching
 * negative margin so the label does not shift). Sort icons always occupy
 * layout beside the title. Mapping: ArrowDown = ascending, ArrowUp =
 * descending. Active sort: icon stays visible. Inactive: previews the
 * first-click direction on hover.
 */
interface DataTableColumnHeaderProps<TData, TValue>
  extends React.ComponentProps<"div"> {
  column: Column<TData, TValue>
  title: string
  /**
   * Let a title longer than its column break onto another line. For tables
   * with fixed column widths, where a long translation would otherwise run
   * into the next heading.
   */
  wrap?: boolean
}

export function DataTableColumnHeader<TData, TValue>({
  column,
  title,
  wrap,
  className,
  ...props
}: DataTableColumnHeaderProps<TData, TValue>) {
  const sorting = React.useContext(DataTableSortingContext)
  const alignEnd = className?.includes("justify-end")
  const rootClass = cn("flex items-center gap-1", alignEnd && "w-full justify-end", className)
  const label = wrap ? (
    <span
      className={cn(
        "min-w-0 whitespace-normal break-words hyphens-auto leading-tight",
        alignEnd ? "text-end" : "text-start",
      )}
    >
      {title}
    </span>
  ) : title

  if (!column.getCanSort()) {
    return (
      <div className={rootClass} {...props}>
        {label}
      </div>
    )
  }

  const sorted = sortedFromState(sorting, column.id, column.getIsSorted())
  // Preview the next click when unsorted (↓ for strings, ↑ for numbers).
  const direction = sorted || column.getNextSortingOrder()
  const SortIcon = direction === "desc" ? ArrowUp : ArrowDown
  const sortIcon = (
    <SortIcon
      aria-hidden
      data-slot="sort-icon"
      className={cn(
        // Darker than the muted label in both themes so active sort reads clearly.
        "size-3.5 shrink-0 text-foreground",
        sorted ? "opacity-100" : "opacity-0 group-hover/sort:opacity-100",
      )}
    />
  )

  return (
    <div className={rootClass} {...props}>
      <button
        type="button"
        className={cn(
          // Negative margin cancels the padding so the label stays put; hover
          // bg fills the padding and bleeds around the title like a ghost chip.
          // Label stays muted; only the sort arrow uses foreground contrast.
          "group/sort -mx-1.5 -my-0.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-muted-foreground",
          "hover:bg-accent/40",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          wrap && "min-w-0",
        )}
        onClick={column.getToggleSortingHandler()}
        aria-sort={
          sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none"
        }
      >
        {alignEnd ? (
          <>
            {sortIcon}
            {label}
          </>
        ) : (
          <>
            {label}
            {sortIcon}
          </>
        )}
      </button>
    </div>
  )
}

export { DataTableSortingContext }
