/**
 * DataTable — docs shell from ui.shadcn.com/docs/components/base/data-table.
 * Verifies search, sort via DataTableColumnHeader, and empty results.
 */
import { afterEach, describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import type { ColumnDef } from "@tanstack/react-table"
import { DataTable, DataTableColumnHeader, DataTableRowActionsButton } from "./data-table"
import { allocateColumnWidths } from "./data-table-virtual"
import { MenuItem } from "./menu-parts"

interface Row {
  id: number
  name: string
  count: number
}

const rows: Row[] = [
  { id: 1, name: "Beta", count: 3 },
  { id: 2, name: "Alpha", count: 10 },
  { id: 3, name: "Gamma", count: 1 },
]

const columns: ColumnDef<Row>[] = [
  {
    accessorKey: "name",
    header: ({ column }) => <DataTableColumnHeader column={column} title="Name" />,
    cell: ({ row }) => row.original.name,
  },
  {
    accessorKey: "count",
    header: ({ column }) => <DataTableColumnHeader column={column} title="Count" />,
    cell: ({ row }) => row.original.count,
  },
]

/** A table whose rows carry a menu on both routes: right-click and the ⋯ button. */
const renderRowMenuTable = (
  handlers: { onRowClick?: (row: Row) => void; onAct?: () => void } = {},
) =>
  render(
    <DataTable
      columns={[
        ...columns,
        {
          id: "actions",
          enableSorting: false,
          cell: ({ row }) => (
            <DataTableRowActionsButton label={`More actions for ${row.original.name}`} />
          ),
        },
      ]}
      data={rows}
      getRowId={(r) => String(r.id)}
      onRowClick={handlers.onRowClick}
      renderRowMenuItems={(r) => (
        <MenuItem onClick={handlers.onAct}>Act on {r.name}</MenuItem>
      )}
    />,
  )

const bodyNames = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((tr) => within(tr).getAllByRole("cell")[0]?.textContent)

describe("DataTable", () => {
  it("renders No results when filtered empty", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => String(r.id)}
        searchPlaceholder="Search…"
        globalFilterFn={(row, _id, value) =>
          row.original.name.toLowerCase().includes(String(value).toLowerCase())
        }
      />,
    )
    fireEvent.change(screen.getByLabelText("Search…"), { target: { value: "zzz" } })
    expect(screen.getByText("No results.")).toBeInTheDocument()
  })

  it("filters rows by global search", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => String(r.id)}
        searchPlaceholder="Search…"
        globalFilterFn={(row, _id, value) =>
          row.original.name.toLowerCase().includes(String(value).toLowerCase())
        }
      />,
    )
    fireEvent.change(screen.getByLabelText("Search…"), { target: { value: "al" } })
    expect(bodyNames()).toEqual(["Alpha"])
  })

  it("cycles numeric sort on header click: desc ↔ asc (never clears)", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => String(r.id)}
        initialSorting={[{ id: "name", desc: false }]}
      />,
    )
    const countHeader = screen.getByRole("button", { name: /Count/i })
    fireEvent.click(countHeader) // desc (numbers auto sortDescFirst)
    expect(bodyNames()).toEqual(["Alpha", "Beta", "Gamma"])
    fireEvent.click(countHeader) // asc
    expect(bodyNames()).toEqual(["Gamma", "Beta", "Alpha"])
    fireEvent.click(countHeader) // desc again — sorting never clears
    expect(bodyNames()).toEqual(["Alpha", "Beta", "Gamma"])
  })

  it("cycles string sort on header click: asc ↔ desc (never clears)", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => String(r.id)}
        initialSorting={[{ id: "count", desc: true }]}
      />,
    )
    const nameHeader = screen.getByRole("button", { name: /Name/i })
    fireEvent.click(nameHeader) // asc (strings auto)
    expect(bodyNames()).toEqual(["Alpha", "Beta", "Gamma"])
    fireEvent.click(nameHeader) // desc
    expect(bodyNames()).toEqual(["Gamma", "Beta", "Alpha"])
    fireEvent.click(nameHeader) // asc again — sorting never clears
    expect(bodyNames()).toEqual(["Alpha", "Beta", "Gamma"])
  })

  it("defaults to the first sortable column ascending when initialSorting is omitted", () => {
    render(
      <DataTable columns={columns} data={rows} getRowId={(r) => String(r.id)} />,
    )
    expect(bodyNames()).toEqual(["Alpha", "Beta", "Gamma"])
    expect(screen.getByRole("button", { name: /Name/i })).toHaveAttribute(
      "aria-sort",
      "ascending",
    )
  })

  it("keeps an invisible sort arrow until an inactive header is hovered", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => String(r.id)}
        initialSorting={[{ id: "name", desc: false }]}
      />,
    )
    const countHeader = screen.getByRole("button", { name: /Count/i })
    const icon = countHeader.querySelector('[data-slot="sort-icon"]')
    expect(icon).toBeTruthy()
    expect(icon).toHaveClass("opacity-0")
    expect(icon).toHaveClass("group-hover/sort:opacity-100")
    expect(icon).toHaveClass("lucide-arrow-up") // numbers preview desc
    expect(countHeader).toHaveClass("hover:bg-accent/40")
    expect(countHeader).toHaveClass("text-muted-foreground")
    expect(icon).toHaveClass("text-foreground")

    const nameHeader = screen.getByRole("button", { name: /Name/i })
    expect(nameHeader).toHaveClass("text-muted-foreground")
    expect(nameHeader.querySelector('[data-slot="sort-icon"]')).toHaveClass("opacity-100")
    expect(nameHeader.querySelector('[data-slot="sort-icon"]')).toHaveClass("lucide-arrow-down")
    expect(nameHeader.querySelector('[data-slot="sort-icon"]')).toHaveClass("text-foreground")

    fireEvent.click(countHeader) // desc — ArrowUp (high→low), stays visible
    const descIcon = countHeader.querySelector('[data-slot="sort-icon"]')
    expect(descIcon).toHaveClass("opacity-100")
    expect(descIcon).toHaveClass("lucide-arrow-up")
    fireEvent.click(countHeader) // asc — ArrowDown (low→high)
    const ascIcon = countHeader.querySelector('[data-slot="sort-icon"]')
    expect(ascIcon).toHaveClass("opacity-100")
    expect(ascIcon).toHaveClass("lucide-arrow-down")
  })

  it("lets fillHeight tables shrink inside a flex card instead of overflowing", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => String(r.id)}
        fillHeight
        testId="fill-table"
      />,
    )
    const shell = screen.getByTestId("fill-table")
    expect(shell).toHaveClass("min-w-0")
    expect(shell.parentElement).toHaveClass("min-w-0")
  })

  it("cancels negative horizontal margin so fillHeight scrollbars are not clipped", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => String(r.id)}
        fillHeight
        className="-mx-2 overflow-visible"
        testId="fill-table"
      />,
    )
    const shell = screen.getByTestId("fill-table")
    expect(shell).toHaveClass("mx-0")
    expect(shell).not.toHaveClass("-mx-2")
    expect(shell).not.toHaveClass("overflow-hidden")
  })

  it("virtualizes fillHeight rows with LegendList while keeping names queryable", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => String(r.id)}
        fillHeight
      />,
    )
    expect(screen.getByTestId("legend-list-mock")).toBeInTheDocument()
    expect(bodyNames()).toEqual(["Alpha", "Beta", "Gamma"])
    const htmlTable = document.querySelector('[data-slot="table"]')
    expect(htmlTable).toHaveClass("w-full")
    expect(htmlTable).not.toHaveClass("min-w-max")
  })

  it("gives the name column leftover space with a 16rem floor", () => {
    const hints = [null, null, 104, 104, 104, 120, 144, 152, 120, 40]
    const wide = allocateColumnWidths(hints, 2000)
    expect(wide[0]).toBe(2000 - 888 - 160)
    expect(wide[1]).toBe(160)
    expect(wide.slice(2)).toEqual([104, 104, 104, 120, 144, 152, 120, 40])

    const fitted = allocateColumnWidths(hints, 1168)
    expect(fitted.reduce((sum, w) => sum + w, 0)).toBeLessThanOrEqual(1168)
    expect(fitted[0]).toBeGreaterThan(200)
  })

  it("lets a phone-width table scroll rather than squeeze the name to nothing", () => {
    const hints = [null, null, 104, 104, 104, 120, 144, 152, 120, 40]
    const phone = allocateColumnWidths(hints, 282, true)
    expect(phone[0]).toBe(256)
    expect(phone.reduce((sum, w) => sum + w, 0)).toBeGreaterThan(282)
  })

  it("still shrinks to fit at the same or a medium width off a phone (tablet, narrow or zoomed desktop)", () => {
    const hints = [null, null, 104, 104, 104, 120, 144, 152, 120, 40]
    for (const px of [282, 720]) {
      const notPhone = allocateColumnWidths(hints, px)
      expect(notPhone.reduce((sum, w) => sum + w, 0)).toBeLessThanOrEqual(px)
      const total = 256 + 160 + 888
      expect(notPhone).toEqual([256, 160, 104, 104, 104, 120, 144, 152, 120, 40].map((w) => Math.floor((w * px) / total)))
    }
  })

  // AQU-2708: admin lists have no page cap, so a plain table painted every
  // row it was given. With a bounded scroll parent the body is windowed with
  // TanStack Virtual — still one real <table>, just a screenful of <tr>s.
  describe("row windowing", () => {
    const ROW_PX = 40
    const SCROLLPORT_PX = 400
    /** The page header and toolbar above the first row (the scroll margin). */
    const ROWS_TOP_PX = 240
    const manyRows: Row[] = Array.from({ length: 200 }, (_, i) => ({
      id: i + 1,
      name: `Project ${String(i + 1).padStart(3, "0")}`,
      count: i,
    }))

    /**
     * happy-dom has no layout. Give the scrollport a height (the virtualizer
     * reads `clientHeight`) and the rows one (the window measures a `<tr>`).
     */
    const stubLayout = () => {
      const isScrollport = (el: HTMLElement) => el.dataset.scrollport != null
      // Scrolls, per CSS, but is as tall as the rows it holds — what an
      // `overflow-x-auto` table wrapper looks like to this search.
      const isGrowing = (el: HTMLElement) => el.dataset.growing != null
      const LIST_PX = SCROLLPORT_PX * 20
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
        function (this: HTMLElement) {
          if (isScrollport(this)) return SCROLLPORT_PX
          return isGrowing(this) ? LIST_PX : 0
        },
      )
      // A pane only counts as a scrollport once its content overflows it.
      vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
        function (this: HTMLElement) {
          if (isScrollport(this)) return LIST_PX
          return isGrowing(this) ? LIST_PX : 0
        },
      )
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
        function (this: HTMLElement) {
          const height = isScrollport(this)
            ? SCROLLPORT_PX
            : this.tagName === "TR"
              ? ROW_PX
              : 0
          // The rows start below a header and a toolbar, so the window has a
          // real scroll margin to subtract (AQU-2708).
          const top = this.tagName === "TBODY" ? ROWS_TOP_PX : 0
          return {
            x: 0,
            y: top,
            top,
            left: 0,
            right: 600,
            bottom: top + height,
            width: 600,
            height,
            toJSON: () => ({}),
          } as DOMRect
        },
      )
    }

    const renderInPane = (
      props: { plainRows?: boolean } = {},
      scrolls = true,
      /** A wrapper between the pane and the table that grows with its rows. */
      growingWrapper = false,
    ) => {
      const table = (
        <DataTable
          columns={columns}
          data={manyRows}
          getRowId={(r) => String(r.id)}
          {...props}
        />
      )
      return render(
        <div
          data-scrollport=""
          style={scrolls ? { overflowY: "auto", height: SCROLLPORT_PX } : undefined}
        >
          {growingWrapper ? (
            <div data-growing="" style={{ overflowY: "auto" }}>
              {table}
            </div>
          ) : (
            table
          )}
        </div>,
      )
    }

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it("mounts only the rows near the scrollport, in one HTML table", () => {
      stubLayout()
      renderInPane()

      const mounted = bodyNames()
      expect(mounted.length).toBeLessThan(manyRows.length / 2)
      expect(mounted.length).toBeGreaterThanOrEqual(SCROLLPORT_PX / ROW_PX)
      // The window starts at the top of the sorted list.
      expect(mounted[0]).toBe("Project 001")
      expect(screen.getAllByRole("table")).toHaveLength(1)
      expect(screen.queryByTestId("legend-list-mock")).not.toBeInTheDocument()
    })

    it("stands the skipped rows up as a spacer so the table keeps its height", () => {
      stubLayout()
      const { container } = renderInPane()

      const spacers = container.querySelectorAll<HTMLElement>(
        '[data-slot="row-window-spacer"]',
      )
      // Scrolled to the top: nothing above, everything below.
      expect(spacers).toHaveLength(1)
      const skipped = manyRows.length - bodyNames().length
      expect(parseInt(spacers[0].style.height, 10)).toBe(skipped * ROW_PX)
      // A measurement, not a row — it stays out of the row queries above.
      expect(spacers[0]).toHaveAttribute("aria-hidden", "true")
    })

    it("keeps every row when nothing between the table and the page scrolls", () => {
      stubLayout()
      renderInPane({}, false)

      expect(bodyNames()).toHaveLength(manyRows.length)
    })

    // A wrapper that scrolls but grows with its rows is not a scrollport:
    // windowing against it would window nothing. CSS makes every
    // `overflow-x-auto` wrapper look like one.
    it("skips a scrollable ancestor that is as tall as the list itself", () => {
      stubLayout()
      renderInPane({}, true, true)

      // Windowed against the 400px pane, not the full-height wrapper.
      const mounted = bodyNames()
      expect(mounted.length).toBeLessThan(manyRows.length / 2)
      expect(mounted[0]).toBe("Project 001")
    })

    it("keeps every row when the call site asks for a plain table", () => {
      stubLayout()
      renderInPane({ plainRows: true })

      expect(bodyNames()).toHaveLength(manyRows.length)
    })
  })

  it("keeps a non-fillHeight table as a single HTML table", () => {
    render(
      <DataTable columns={columns} data={rows} getRowId={(r) => String(r.id)} />,
    )
    expect(screen.queryByTestId("legend-list-mock")).not.toBeInTheDocument()
    expect(screen.getAllByRole("table")).toHaveLength(1)
  })

  it("exposes the load-more sentinel in a fillHeight footer", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => String(r.id)}
        fillHeight
        hasMore
        onLoadMore={vi.fn()}
        loadMoreTestId="fill-load-more"
      />,
    )
    expect(screen.getByTestId("fill-load-more")).toBeInTheDocument()
  })

  it("applies dense row padding when dense is set", () => {
    const { container } = render(
      <DataTable columns={columns} data={rows} getRowId={(r) => String(r.id)} dense />,
    )
    const cell = container.querySelector('[data-slot="table-cell"]')
    expect(cell?.className).toMatch(/py-1\.5/)
    const head = container.querySelector('[data-slot="table-head"]')
    expect(head?.className).toMatch(/h-9/)
  })

  it("uses comfortable row height when dense is off", () => {
    const { container } = render(
      <DataTable columns={columns} data={rows} getRowId={(r) => String(r.id)} />,
    )
    const cell = container.querySelector('[data-slot="table-cell"]')
    expect(cell?.className).toMatch(/py-2\.5/)
    expect(cell?.className).not.toMatch(/py-1\.5/)
    const head = container.querySelector('[data-slot="table-head"]')
    expect(head?.className).toMatch(/h-11/)
  })

  it("renders emptyState inside the table panel when data is empty", () => {
    render(
      <DataTable
        columns={columns}
        data={[]}
        searchPlaceholder="Search…"
        emptyState={<div data-testid="custom-empty">Nothing here</div>}
        testId="empty-table"
        className="bg-card"
      />,
    )
    expect(screen.getByLabelText("Search…")).toBeInTheDocument()
    expect(screen.getByTestId("custom-empty")).toBeInTheDocument()
    expect(screen.queryByRole("table")).not.toBeInTheDocument()
    expect(screen.getByTestId("empty-table")).toHaveClass("border", "bg-card")
  })

  it("keeps search visible and skeletonizes rows while loading", () => {
    render(
      <DataTable
        columns={columns}
        data={[]}
        searchPlaceholder="Search…"
        loading
        loadingLabel="Loading rows"
        emptyState={<div data-testid="custom-empty">Nothing here</div>}
        testId="loading-table"
      />,
    )
    const search = screen.getByLabelText("Search…")
    expect(search).toBeInTheDocument()
    expect(search).toBeDisabled()
    expect(search).toHaveClass("disabled:opacity-100")
    expect(search.closest("[data-slot='input-group']")).toHaveClass(
      "bg-card",
      "has-disabled:bg-card",
      "has-disabled:opacity-100",
    )
    expect(screen.getByRole("status", { name: "Loading rows" })).toHaveAttribute("aria-busy", "true")
    expect(screen.getByRole("table")).toBeInTheDocument()
    expect(screen.queryByTestId("custom-empty")).not.toBeInTheDocument()
    // One cursor for the whole table, not one per cell.
    expect(screen.getByTestId("loading-table").querySelectorAll('[data-slot="loading-cursor"]')).toHaveLength(1)
  })

  it("shows a spinner in the search field while searching without skeletonizing rows", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        searchPlaceholder="Search…"
        searchValue="al"
        onSearchChange={vi.fn()}
        searching
        testId="searching-table"
      />,
    )
    const search = screen.getByLabelText("Search…")
    expect(search).toBeEnabled()
    expect(search.closest("[data-slot='input-group']")).toHaveAttribute("aria-busy", "true")
    expect(screen.getByRole("status", { name: /searching/i })).toBeInTheDocument()
    expect(screen.getByText("Alpha")).toBeInTheDocument()
    expect(screen.getByTestId("searching-table").querySelectorAll('[data-slot="loading-cursor"]')).toHaveLength(0)
  })

  it("opens renderRowMenuItems from row right-click and from the ⋯ button", async () => {
    renderRowMenuTable()

    const alphaRow = screen.getByText("Alpha").closest("tr")!
    const alphaBtn = screen.getByRole("button", { name: "More actions for Alpha" })
    fireEvent.contextMenu(alphaRow)
    expect(screen.getByRole("menuitem", { name: "Act on Alpha" })).toBeInTheDocument()
    // Open chrome belongs to the button's own menu, not to a row right-click.
    expect(alphaBtn).toHaveAttribute("aria-expanded", "false")
    fireEvent.keyDown(document, { key: "Escape" })

    const betaBtn = screen.getByRole("button", { name: "More actions for Beta" })
    fireEvent.click(betaBtn)
    expect(screen.getByRole("menuitem", { name: "Act on Beta" })).toBeInTheDocument()
    expect(betaBtn).toHaveAttribute("aria-expanded", "true")
  })

  it("gives the ⋯ button the menu trigger contract instead of a synthetic right-click", async () => {
    renderRowMenuTable()
    const btn = screen.getByRole("button", { name: "More actions for Alpha" })

    expect(btn).toHaveAttribute("aria-haspopup", "menu")

    // A keyboard activation reports no pointer coordinates. The button used to
    // dispatch a synthetic `contextmenu` at those coordinates, which anchored the
    // menu to the top-left corner of the viewport; as a real trigger the popup is
    // the button's own, so it anchors to the button however it was activated.
    fireEvent.click(btn, { detail: 0, clientX: 0, clientY: 0 })

    const popup = document.querySelector('[data-slot="dropdown-menu-content"]')
    expect(popup).not.toBeNull()
    expect(btn.getAttribute("aria-controls")).toBe(popup!.id)
    expect(screen.getByRole("menuitem", { name: "Act on Alpha" })).toBeInTheDocument()
  })

  it("keeps a menu press out of a clickable row's own handler", () => {
    const onRowClick = vi.fn()
    const onAct = vi.fn()
    renderRowMenuTable({ onRowClick, onAct })

    fireEvent.click(screen.getByRole("button", { name: "More actions for Alpha" }))
    fireEvent.click(screen.getByRole("menuitem", { name: "Act on Alpha" }))

    expect(onAct).toHaveBeenCalledTimes(1)
    // The popup is portalled out of the table, but React bubbles its events
    // along the React tree — which runs through the row.
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it("renders footer as the last body row spanning all columns", () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => String(r.id)}
        footer={<button type="button">Show 2 more</button>}
      />,
    )

    const table = screen.getByRole("table")
    const bodyRows = within(table).getAllByRole("row").slice(1)
    const footerRow = bodyRows[bodyRows.length - 1]
    expect(within(footerRow).getByRole("button", { name: "Show 2 more" })).toBeInTheDocument()
    expect(within(footerRow).getAllByRole("cell")).toHaveLength(1)
    expect(within(footerRow).getByRole("cell")).toHaveAttribute("colspan", String(columns.length))
  })

  // AQU-1330: a row whose only affordance is a <tr onClick> is invisible to
  // keyboard users, screen readers, and DOM-driven agents. `rowLink` gives the
  // row a real link to the same place, without changing what mouse users see.
  it("rowLink exposes a real link in the named column that keyboard/AT users can reach", () => {
    const onRowClick = vi.fn()
    render(
      <MemoryRouter>
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(r) => String(r.id)}
          onRowClick={onRowClick}
          rowLink={{ columnId: "name", to: (r) => `/projects/${r.id}` }}
        />
      </MemoryRouter>,
    )

    const link = screen.getByRole("link", { name: "Alpha" })
    expect(link).toHaveAttribute("href", "/projects/2")
    // The cell's accessible name is unchanged — the link wraps, not duplicates.
    expect(screen.getByRole("cell", { name: "Alpha" })).toContainElement(link)
    // Only the named column gets a link; other cells stay plain.
    expect(screen.queryByRole("link", { name: "10" })).toBeNull()

    // A plain activation navigates exactly once, via the row handler (the
    // link's own navigation is suppressed so the destination isn't pushed twice).
    fireEvent.click(link)
    expect(onRowClick).toHaveBeenCalledTimes(1)
    expect(onRowClick).toHaveBeenCalledWith(rows[1])
    // A modifier click is left to the browser (open in new tab) and must not
    // also trigger the in-app row navigation.
    fireEvent.click(link, { metaKey: true })
    expect(onRowClick).toHaveBeenCalledTimes(1)
  })
})
