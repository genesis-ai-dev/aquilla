/**
 * LaneCombobox — searchable single-select picker for target-language lanes
 * (AQU-609). Client projects can carry 150+ lanes, and lane pickers are
 * comboboxes by explicit client request — every lane picker (the editor's
 * lane switcher, the rule editor's scope, the rules lane filter) routes
 * through this one component so none of them regresses to an unsearchable
 * list.
 *
 * Closed vocabulary on purpose: unlike the removed free-text language chips
 * combobox (see LanguageComboboxInput.tsx for that regression), the search
 * input never commits text anywhere — it is controlled here purely to decide
 * which rows exist (Base UI does not consult `filter` while the query is
 * empty, so browse-mode rules live in the items array) and it resets on
 * close. Selection itself is the same closed Base-UI Combobox usage the app
 * already ships in ChapterNavigator and MemberMultiSelect.
 *
 * Archived lanes (AQU-601): hidden behind a "Show archived (n)" row while
 * browsing, but a non-empty search matches them too — with 150 lanes,
 * expand-then-scan is not navigation. The current selection is always
 * visible, and an archived selection auto-reveals the archived section.
 */
import { useMemo, useState } from "react"
import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox"
import { Archive } from "lucide-react"
import {
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxSeparator,
} from "@/components/ui/combobox"
import { useT } from "@/lib/i18n/I18nProvider"
import { shallowEqualObjects, useStableValue } from "@/hooks/useStableValue"
import { badgeVariants } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

/** The editor header's lane switcher look — a small secondary badge with a
 *  chevron. Shared so every surface that switches the editor's active lane
 *  (the editor header, Living Memory's header) shows the same control. */
export const laneSwitcherPillClassName = cn(
  badgeVariants({ variant: "secondary" }),
  "max-w-full min-w-0 gap-1 whitespace-normal break-words text-[10px] font-normal normal-case tracking-normal transition-colors hover:bg-muted-foreground/20 hover:text-foreground",
)

export interface LaneComboboxOption {
  value: string
  label: string
  /** AQU-601: archived lanes hide behind the reveal row while browsing. */
  archived?: boolean
  /** When set, the item carries `data-testid="lane-option-<testId>"` (the
   *  editor lane switcher's e2e contract; see Workspace.switchLane). */
  testId?: string
}

/** The reveal row is a sentinel item in the same collection as the options. */
type RevealRow = { kind: "reveal" }
type Row = LaneComboboxOption | RevealRow
const isReveal = (row: Row): row is RevealRow =>
  (row as RevealRow).kind === "reveal"
const sameOption = (a: LaneComboboxOption | null, b: LaneComboboxOption | null): boolean =>
  a !== null && b !== null && shallowEqualObjects(a, b)

interface LaneComboboxProps {
  options: readonly LaneComboboxOption[]
  value: string
  onValueChange: (value: string) => void
  /** The popup trigger. Rendered via Base-UI's render prop so each caller
   *  owns its look (badge pill in the editor, outline button in rules) —
   *  including its own chevron. */
  trigger: React.ReactElement<Record<string, unknown>>
  searchPlaceholder: string
  searchAriaLabel: string
  emptyText: string
  align?: "start" | "center" | "end"
  /** Rendered under the list behind a separator (e.g. the editor's "Change
   *  target language…" action). Receives close() to dismiss the popup. */
  footer?: (close: () => void) => React.ReactNode
}

export function LaneCombobox({
  options,
  value,
  onValueChange,
  trigger,
  searchPlaceholder,
  searchAriaLabel,
  emptyText,
  align = "start",
  footer,
}: LaneComboboxProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [revealed, setRevealed] = useState(false)

  const archivedCount = options.filter((o) => o.archived).length
  // Callers rebuild `options` on every render. Base UI copies `value` into its
  // store in a layout effect keyed on identity, so a new-but-equal option
  // re-renders the trigger in a commit of its own (PERF-BACKLOG item 41).
  const selected = useStableValue(options.find((o) => o.value === value) ?? null, sameOption)
  const searching = query.trim() !== ""
  const disclosureLabel = revealed
    ? t("editor.lane.hideArchived", { count: archivedCount })
    : t("editor.lane.showArchived", { count: archivedCount })

  const rows = useMemo<Row[]>(() => {
    if (searching || !archivedCount) return [...options]
    const rows: Row[] = options.filter((option) => !option.archived)
    rows.push({ kind: "reveal" })
    if (revealed) rows.push(...options.filter((option) => option.archived))
    return rows
  }, [options, searching, revealed, archivedCount])

  function changeOpen(next: boolean) {
    setOpen(next)
    setQuery("")
    setRevealed(next && selected?.archived === true)
  }

  return (
    <ComboboxPrimitive.Root
      items={rows}
      value={selected}
      open={open}
      onOpenChange={changeOpen}
      inputValue={query}
      onInputValueChange={(next: string) => setQuery(next)}
      autoHighlight
      highlightItemOnHover={false}
      onValueChange={(row: Row | null, eventDetails: { cancel: () => void }) => {
        if (!row) return
        if (isReveal(row)) {
          // Reveal expands in place; canceling keeps the popup open (the
          // same Base-UI move as ChapterNavigator's split milestones).
          setRevealed((previous) => !previous)
          eventDetails.cancel()
          return
        }
        onValueChange(row.value)
      }}
      itemToStringLabel={(row: Row) =>
        isReveal(row)
          ? disclosureLabel
          : row.label
      }
      itemToStringValue={(row: Row) => (isReveal(row) ? " reveal" : row.value)}
      isItemEqualToValue={(a: Row, b: Row) =>
        isReveal(a) || isReveal(b)
          ? isReveal(a) && isReveal(b)
          : a.value === b.value
      }
      filter={(row: Row, q: string) => {
        const needle = q.trim().toLowerCase()
        if (needle === "") return true // browse mode is shaped by `rows`
        if (isReveal(row)) return false
        return row.label.toLowerCase().includes(needle)
      }}
    >
      <ComboboxPrimitive.Trigger render={trigger} />
      <ComboboxContent align={align} className="min-w-[12rem]">
        <ComboboxInput
          showTrigger={false}
          showSearchIcon
          placeholder={searchPlaceholder}
          aria-label={searchAriaLabel}
        />
        {/* No separator here: the search box already carries its own border
            and background, so a line under it is redundant chrome, and the
            list's own padding keeps the first lane off the box (AQU-1530).
            The footer separator below is a real section break and stays. */}
        <ComboboxEmpty>{emptyText}</ComboboxEmpty>
        <ComboboxList>
          {(row: Row) =>
            isReveal(row) ? (
              <ComboboxItem
                key=" reveal"
                value={row}
                showIndicator={false}
                aria-expanded={revealed}
                data-testid="lane-show-archived"
                className="gap-1.5 text-xs text-muted-foreground"
              >
                <Archive className="h-3 w-3" />
                {disclosureLabel}
              </ComboboxItem>
            ) : (
              <ComboboxItem
                key={row.value}
                value={row}
                data-value={row.value}
                data-testid={row.testId !== undefined ? `lane-option-${row.testId}` : undefined}
                data-active={row.value === value ? "true" : undefined}
                data-archived={row.archived ? "true" : undefined}
                className={row.archived ? "ps-6 text-muted-foreground" : undefined}
              >
                {row.archived && <Archive className="h-3 w-3 shrink-0" />}
                <span className="min-w-0 truncate">{row.label}</span>
              </ComboboxItem>
            )
          }
        </ComboboxList>
        {footer && (
          <>
            <ComboboxSeparator className="mx-0 my-0" />
            {footer(() => changeOpen(false))}
          </>
        )}
      </ComboboxContent>
    </ComboboxPrimitive.Root>
  )
}
