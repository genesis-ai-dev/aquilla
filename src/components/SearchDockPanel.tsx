/**
 * SearchDockPanel.tsx — AQU-308
 *
 * Inline search/find-replace panel for the left dock.
 * Wraps the same search logic as ParallelPassagesPanel but in a
 * non-Dialog (always-visible) layout that lives in the dock.
 *
 * The heavy search internals (FTS5 queries, replace diffs) are NOT
 * duplicated here — this panel re-uses the same hook callbacks passed
 * down from ProjectWorkspace via props.
 *
 * AQU-303 note: streaming / parallel passages heavy internals remain
 * in ParallelPassagesPanel.tsx — that Dialog is still available for
 * full-screen searches. This dock panel is the quick-access surface.
 */

import { useState, useCallback, useRef, useEffect } from "react"
import { Search, Replace, BookOpen, Maximize2, Book, ArrowLeft, ExternalLink } from "lucide-react"
import { useI18n, useT } from "@/lib/i18n/I18nProvider"
import { formatCount } from "@/lib/i18n/format"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { SegmentTabs } from "@/components/ui/tabs"
import { AppTooltip } from "@/components/ui/tooltip"
import { Spinner } from "@/components/ui/spinner"
import { MarkedSnippet } from "@/components/search/MarkedSnippet"
import { FindOptionToggles } from "@/components/search/FindOptionToggles"
import { ChatMarkdown } from "@/components/chat/ChatMarkdown"
import type { WorkspaceSearchResult } from "@/hooks/useWorkspaceSearch"
import type { FindToggles } from "@/lib/search/workspace-index"
import { findPatternError } from "../../db/shared/find-pattern"
import { SEARCH_FULL_LIMIT, SEARCH_PANEL_LIMIT } from "@/lib/sync/search-read-types"
import type { ReplaceAllPayload } from "./ParallelPassagesPanel"
import {
  aquiferSearch,
  aquiferReadPage,
  type AquiferSearchResult,
  type AquiferPageResponse,
} from "@/lib/aquifer/client"
import { passagePathFromRef } from "@/lib/aquifer/passage-resources"
import { toUserFacingError } from "@/lib/errors/user-error"

export type SearchDockMode = "search" | "replace" | "bible"

/** How long typing must pause before the dock asks the server. */
const SEARCH_DEBOUNCE_MS = 250

export interface SearchDockPanelProps {
  activeFileId: string | null
  activeFileName: string | null
  loading: boolean
  ready: boolean
  results: WorkspaceSearchResult[]
  /**
   * How many the search matched before the list was cut at the limit asked
   * for (AQU-2732). Omitted reads as "the list is all of them".
   */
  total?: number
  /** `total` is a floor: there are at least that many, and may be more. */
  totalIsLowerBound?: boolean
  onReady: () => void
  onSearch: (query: string, options?: { fileId?: string; side?: "both" | "source" | "target"; limit?: number } & Partial<FindToggles>) => void
  onSearchPassages: (query: string) => void
  onClearResults: () => void
  onSelect: (result: WorkspaceSearchResult, query: string) => void
  isReadOnly: boolean
  onAfterReplace?: () => void
  onReplaceAll?: (payload: ReplaceAllPayload) => void
  /** Called when user wants to open the full ParallelPassagesPanel dialog.
   *  `mode` is "replace" from the Find & Replace button and "search" from the
   *  expand icon. `query` is the dock's current term so the dialog can
   *  continue it. */
  onOpenFullPanel?: (intent: { mode: "search" | "replace"; query: string; find: FindToggles }) => void
  /** AQU-309: Called when user wants to expand all results into the main area */
  onExpandResults?: (query: string) => void
  /**
   * The expanded results are open. They draw this panel's search, so while
   * they are up it asks for the most one search returns instead of a panel's
   * worth.
   */
  resultsExpanded?: boolean
  /** Bible Aquifer reference mode — when true, a "Bible resources" mode is
   *  offered. Sourced from project settings (`bibleResourcesEnabled`). */
  bibleResourcesEnabled?: boolean
  /** Project id for the aquifer routes (required by all three). */
  projectId?: string | null
  /** Frontier session JWT accessor — mirrors how other dock panels get auth. */
  getJwt?: () => string | null
  /** Canonical ref of the focused cell (e.g. "RUT 1:8"), for quick-lookup. */
  canonicalRef?: string | null
}

export function SearchDockPanel({
  activeFileId,
  activeFileName,
  loading,
  results,
  total: totalProp,
  totalIsLowerBound = false,
  onReady,
  onSearch,
  onClearResults,
  onSelect,
  onOpenFullPanel,
  onExpandResults,
  resultsExpanded = false,
  bibleResourcesEnabled = false,
  projectId,
  getJwt,
  canonicalRef,
}: SearchDockPanelProps) {
  const { t, locale } = useI18n()
  const [mode, setMode] = useState<SearchDockMode>("search")
  const [query, setQuery] = useState("")
  const [scope, setScope] = useState<"file" | "project">(activeFileId ? "file" : "project")
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [useRegexp, setUseRegexp] = useState(false)
  const find: FindToggles = { caseSensitive: matchCase, matchWord: wholeWord, useRegexp }
  const patternError = findPatternError(query, {
    matchCase,
    wholeWord,
    useRegexp,
  })

  // Update scope when file changes
  useEffect(() => {
    setScope(activeFileId ? "file" : "project")
  }, [activeFileId])

  // Initialize search index on mount
  useEffect(() => {
    onReady()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A panel's worth per keystroke, so typing costs what it always did. The
  // list is cut there and the count line says so; the expanded results and the
  // full dialog are where the rest is read.
  const panelLimit = resultsExpanded ? SEARCH_FULL_LIMIT : SEARCH_PANEL_LIMIT

  const handleSearch = useCallback(
    (
      q: string,
      flags: FindToggles,
      over: { scope?: "file" | "project"; limit?: number } = {},
    ) => {
      if (!q.trim()) {
        onClearResults()
        return
      }
      if (findPatternError(q, { matchCase: flags.caseSensitive, wholeWord: flags.matchWord, useRegexp: flags.useRegexp })) {
        onClearResults()
        return
      }
      onSearch(q, {
        ...((over.scope ?? scope) === "file" && activeFileId ? { fileId: activeFileId } : {}),
        limit: over.limit ?? panelLimit,
        ...(flags.caseSensitive ? { caseSensitive: true } : {}),
        ...(flags.matchWord ? { matchWord: true } : {}),
        ...(flags.useRegexp ? { useRegexp: true } : {}),
      })
    },
    [onSearch, onClearResults, scope, activeFileId, panelLimit],
  )

  // One search per pause, not per keystroke (AQU-2655). While a keystroke's
  // search waits out the debounce, `pending` keeps the spinner up so the panel
  // never says "no results" for a query it has not asked about yet.
  const pendingSearchRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [pending, setPending] = useState(false)
  useEffect(() => () => {
    if (pendingSearchRef.current) clearTimeout(pendingSearchRef.current)
  }, [])

  function cancelPendingSearch() {
    if (pendingSearchRef.current) clearTimeout(pendingSearchRef.current)
    pendingSearchRef.current = null
    setPending(false)
  }

  function searchWith(flags: FindToggles) {
    cancelPendingSearch()
    handleSearch(query, flags)
  }

  // The count line is about the scope it sits under, so the list follows the
  // toggle instead of waiting for the next keystroke.
  function handleScopeChange(next: "file" | "project") {
    setScope(next)
    handleSearch(query, find, { scope: next })
  }

  const shown = Math.min(results.length, SEARCH_PANEL_LIMIT)
  const total = Math.max(totalProp ?? results.length, results.length)
  const more = total - shown
  const cut = more > 0 || totalIsLowerBound

  function handleExpandResults() {
    onExpandResults?.(query)
    // "Expand all" has to hold more than the panel does. Skipped when the
    // search is already whole, or already as long as one search gets.
    if (cut && results.length < SEARCH_FULL_LIMIT) handleSearch(query, find, { limit: SEARCH_FULL_LIMIT })
  }

  function handleQueryChange(q: string) {
    setQuery(q)
    cancelPendingSearch()
    // Clearing the box, or a pattern that cannot run, applies at once.
    if (!q.trim() || findPatternError(q, { matchCase, wholeWord, useRegexp })) {
      handleSearch(q, find)
      return
    }
    setPending(true)
    pendingSearchRef.current = setTimeout(() => {
      pendingSearchRef.current = null
      setPending(false)
      handleSearch(q, find)
    }, SEARCH_DEBOUNCE_MS)
  }

  const busy = loading || pending

  const searchPlaceholder =
    scope === "file" && activeFileName
      ? t("search.placeholderFile", { fileName: activeFileName })
      : t("search.placeholderProject")

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Toolbar — labeled mode switcher.
          AQU-597: the icon-only toggles (esp. the abstract lucide `Replace`
          glyph) were "hard to see and unclear what they depict, making them
          hard to explain to others." Each mode now carries a short text label
          alongside its icon, mirroring the clear labelled tabs the full
          ParallelPassagesPanel already uses. `flex-wrap` keeps the row from
          overflowing at the dock's minimum width. */}
      <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1.5">
        {/* The mode toggles carry their own words: no hover (AQU-2260). */}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label={t("nav.search")}
          aria-pressed={mode === "search"}
          onClick={() => setMode("search")}
          className={mode === "search" ? "bg-accent text-foreground" : undefined}
        >
          <Search className="h-3 w-3" />
          {t("nav.search")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label={t("search.mode.replaceTooltip")}
          aria-pressed={mode === "replace"}
          onClick={() => setMode("replace")}
          className={mode === "replace" ? "bg-accent text-foreground" : undefined}
        >
          <Replace className="h-3 w-3" />
          {t("search.mode.replace")}
        </Button>
        {bibleResourcesEnabled && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={t("search.mode.bibleTooltip")}
            aria-pressed={mode === "bible"}
            onClick={() => setMode("bible")}
            className={mode === "bible" ? "bg-accent text-foreground" : undefined}
          >
            <Book className="h-3 w-3" />
            {t("search.mode.bible")}
          </Button>
        )}

        {/* Scope toggle — only meaningful for project text search */}
        {mode !== "bible" ? (
        <>
        <SegmentTabs
          value={scope}
          aria-label={t("search.scope.label")}
          className="ms-auto"
          listClassName="text-[10px]"
          options={[
            { label: t("common.file"), value: "file", disabled: !activeFileId },
            { label: t("common.project"), value: "project" },
          ]}
          onValueChange={handleScopeChange}
        />

        {/* Open full panel */}
        {onOpenFullPanel && (
          <AppTooltip content={t("search.openFullPanel")}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("search.openFullPanel")}
              onClick={() => onOpenFullPanel({ mode: "search", query, find })}
              className="ms-0.5"
            >
              <BookOpen className="h-3 w-3" />
            </Button>
          </AppTooltip>
        )}
        </>
        ) : (
          <span className="ms-auto" />
        )}
      </div>

      {mode === "bible" && (
        <BibleResourcesPanel
          projectId={projectId ?? null}
          getJwt={getJwt}
          canonicalRef={canonicalRef ?? null}
        />
      )}

      {mode !== "bible" && (
      <Command
        shouldFilter={false}
        className="flex min-h-0 flex-1 flex-col rounded-none bg-transparent p-0"
      >
        <div className="px-2 pt-2">
          <CommandInput
            value={query}
            onValueChange={handleQueryChange}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            aria-invalid={patternError ? true : undefined}
            className="text-xs"
            trailing={
              <FindOptionToggles
                matchCase={matchCase}
                wholeWord={wholeWord}
                useRegexp={useRegexp}
                onMatchCaseChange={(next) => {
                  setMatchCase(next)
                  searchWith({ ...find, caseSensitive: next })
                }}
                onWholeWordChange={(next) => {
                  setWholeWord(next)
                  searchWith({ ...find, matchWord: next })
                }}
                onUseRegexpChange={(next) => {
                  setUseRegexp(next)
                  searchWith({ ...find, useRegexp: next })
                }}
              />
            }
          />
          {patternError ? (
            <p className="px-1 pt-1 text-[10px] text-destructive" role="alert">
              {t("search.find.invalidRegexp")}
            </p>
          ) : null}
        </div>

        <CommandList className="max-h-none flex-1 overflow-y-auto px-2 py-1">
          {busy && (
            <CommandEmpty>
              <span className="inline-flex items-center justify-center text-muted-foreground">
                <Spinner className="size-3.5" />
              </span>
            </CommandEmpty>
          )}
          {!busy && query && results.length === 0 && (
            <CommandEmpty>{t("search.noResults")}</CommandEmpty>
          )}
          {!busy && !query && (
            <CommandEmpty>
              {scope === "file" ? t("search.dock.typeToSearchFile") : t("search.dock.typeToSearchProject")}
            </CommandEmpty>
          )}
          {results.length > 0 && (
            <CommandGroup>
              {onExpandResults && (
                <div className="flex items-center justify-between pb-0.5 pt-0.5">
                  <span className="px-2 text-[10px] tabular-nums text-muted-foreground">
                    {cut
                      ? t(totalIsLowerBound ? "search.resultCountOfAtLeast" : "search.resultCountOf", {
                          shown: formatCount(shown, locale),
                          total: formatCount(total, locale),
                        })
                      : t("search.resultCount", { count: results.length })}
                  </span>
                  {/* Its words name it: no hover (AQU-2260). */}
                  <button
                    type="button"
                    aria-label={t("search.dock.expandAllAriaLabel")}
                    onClick={handleExpandResults}
                    className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <Maximize2 className="h-2.5 w-2.5" />
                    {t("search.dock.expandAllLabel")}
                  </button>
                </div>
              )}
              {results.slice(0, SEARCH_PANEL_LIMIT).map((r) => (
                <CommandItem
                  key={`${r.fileId}:${r.cellId}:${r.original ? "src" : "tgt"}`}
                  value={`${r.fileId}:${r.cellId}:${r.original ? "src" : "tgt"}`}
                  className="flex flex-col items-start rounded px-1.5 py-1 text-xs"
                  onSelect={() => onSelect(r, query)}
                >
                  {r.context && (
                    <span className="text-[10px] text-muted-foreground">{r.context}</span>
                  )}
                  <span className="block w-full truncate">
                    <MarkedSnippet text={r.snippet || r.original || r.translated} />
                  </span>
                  {r.paired ? (
                    <span className="block w-full truncate text-[10px] text-muted-foreground">
                      {r.original ? t("editor.column.target") : t("editor.column.source")}
                      {": "}
                      {r.paired}
                    </span>
                  ) : null}
                </CommandItem>
              ))}
              {cut && (
                <p className="px-1.5 py-2 text-center text-[10px] text-muted-foreground" role="status">
                  {more > 0 && !totalIsLowerBound
                    ? t("search.dock.moreResults", { count: formatCount(more, locale) })
                    : t("search.dock.moreResultsUncounted")}
                </p>
              )}
            </CommandGroup>
          )}
        </CommandList>

        {mode === "replace" && (
          <div className="border-t p-2">
            <p className="mb-1.5 text-[10px] leading-snug text-muted-foreground">
              {t("search.dock.replaceHint")}
            </p>
            {onOpenFullPanel && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onOpenFullPanel?.({ mode: "replace", query, find })}
                className="h-6 w-full text-[10px]"
              >
                {t("search.dock.openReplace")}
              </Button>
            )}
          </div>
        )}
      </Command>
      )}
    </div>
  )
}

// ── Bible resources (Aquifer) mode ─────────────────────────────────────────

/** Heuristic: only switch to ChatMarkdown when the page text already looks
 *  like markdown. The aquifer `page.text` is plain text today, so this stays
 *  on the <pre> branch — but when the API starts returning markdown the
 *  renderer swaps with no other change. */
function looksLikeMarkdown(text: string): boolean {
  return /(^|\n)#{1,6}\s/.test(text) || /\*\*/.test(text) || /(^|\n)[-*]\s/.test(text)
}

function KindChip({ kind }: { kind: AquiferSearchResult["kind"] }) {
  return (
    <Badge variant="secondary" className="px-1.5 py-0 text-[9px] capitalize">
      {kind.replace("-", " ")}
    </Badge>
  )
}

function BibleResourcesPanel({
  projectId,
  getJwt,
  canonicalRef,
}: {
  projectId: string | null
  getJwt?: () => string | null
  canonicalRef: string | null
}) {
  const t = useT()
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<AquiferSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [page, setPage] = useState<AquiferPageResponse | null>(null)
  const [pageLoading, setPageLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  const runSearch = useCallback(
    async (q: string) => {
      const jwt = getJwt?.() ?? null
      if (!q.trim() || !jwt || !projectId) {
        setResults([])
        return
      }
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      setSearching(true)
      setError(null)
      try {
        const res = await aquiferSearch(jwt, projectId, q.trim(), {
          lang: "en",
          limit: 5,
          signal: controller.signal,
        })
        setResults(res.results)
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return
        // AQU-510: an Aquifer fetch failure reads in the active language. No
        // `context` noun — it would be interpolated untranslated.
        setError(toUserFacingError(err).message)
        setResults([])
      } finally {
        if (abortRef.current === controller) setSearching(false)
      }
    },
    [getJwt, projectId],
  )

  const openPath = useCallback(
    async (path: string) => {
      const jwt = getJwt?.() ?? null
      if (!jwt || !projectId) return
      setPageLoading(true)
      setError(null)
      try {
        const res = await aquiferReadPage(jwt, projectId, path, { maxChars: 15000 })
        setPage(res)
      } catch (err) {
        // AQU-510: an Aquifer fetch failure reads in the active language. No
        // `context` noun — it would be interpolated untranslated.
        setError(toUserFacingError(err).message)
      } finally {
        setPageLoading(false)
      }
    },
    [getJwt, projectId],
  )

  const refPath = canonicalRef ? passagePathFromRef(canonicalRef) : null

  // Reader view — a selected result/page is open.
  if (page) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-1.5 border-b px-2 py-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setPage(null)}
            aria-label={t("search.bible.backToResults")}
          >
            <ArrowLeft className="h-3 w-3 rtl:-scale-x-100" />
          </Button>
          <span className="min-w-0 flex-1 truncate text-xs font-medium">{page.title}</span>
          <AppTooltip content={t("search.bible.openExternal")}>
            <Button
              variant="ghost"
              size="icon-xs"
              render={
                <a href={page.url} target="_blank" rel="noreferrer" />
              }
              aria-label={t("search.bible.openExternal")}
            >
              <ExternalLink className="h-3 w-3" />
            </Button>
          </AppTooltip>
        </div>
        <div className="flex-1 overflow-y-auto px-2 py-2 text-xs">
          {looksLikeMarkdown(page.text) ? (
            <ChatMarkdown content={page.text} />
          ) : (
            <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-foreground">
              {page.text}
            </pre>
          )}
          {page.truncated && (
            <p className="mt-2 text-[10px] italic text-muted-foreground">
              {t("search.bible.truncated")}
            </p>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Quick-lookup for the focused verse */}
      {refPath && (
        <div className="border-b px-2 py-1.5">
          <Button
            size="sm"
            variant="outline"
            className="h-6 w-full justify-start gap-1.5 text-[10px]"
            onClick={() => void openPath(refPath)}
            disabled={pageLoading}
          >
            <Book className="h-3 w-3" />
            {t("search.bible.notesFor", { ref: canonicalRef ?? "" })}
          </Button>
        </div>
      )}

      {/* Search */}
      <Command
        shouldFilter={false}
        className="flex min-h-0 flex-1 flex-col rounded-none bg-transparent p-0"
      >
        <div className="px-2 pt-2">
          <CommandInput
            value={query}
            onValueChange={(q) => {
              setQuery(q)
              void runSearch(q)
            }}
            placeholder={t("search.bible.searchPlaceholder")}
            aria-label={t("search.bible.searchAriaLabel")}
            className="text-xs"
          />
        </div>

        <CommandList className="max-h-none flex-1 overflow-y-auto px-2 py-1">
          {error && <CommandEmpty className="text-destructive">{error}</CommandEmpty>}
          {(searching || pageLoading) && (
            <CommandEmpty>
              <span className="inline-flex items-center justify-center text-muted-foreground">
                <Spinner className="size-3.5" />
              </span>
            </CommandEmpty>
          )}
          {!searching && !error && query && results.length === 0 && (
            <CommandEmpty>{t("search.bible.noResults")}</CommandEmpty>
          )}
          {!searching && !query && results.length === 0 && (
            <CommandEmpty>
              {t("search.bible.idleHint")}
            </CommandEmpty>
          )}
          {results.length > 0 && (
            <CommandGroup>
              {results.map((r) => (
                <CommandItem
                  key={r.url}
                  value={r.url}
                  className="flex flex-col items-start rounded px-1.5 py-1"
                  onSelect={() => void openPath(new URL(r.url).pathname)}
                >
                  <span className="flex w-full items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-xs font-medium">{r.title}</span>
                    <KindChip kind={r.kind} />
                  </span>
                  {r.description && (
                    <span className="mt-0.5 line-clamp-2 text-[10px] text-muted-foreground">
                      {r.description}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </div>
  )
}
