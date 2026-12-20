// AQU-2996: reference Bibles — published versions read beside the project's
// own text, backed by the Free Use Bible API (bible.helloao.org). This is a
// section of the Parallels panel, and an optional one: the panel is useful
// with no version added, and a translator who wants one adds it here.
//
// The same versions also show as Bible columns in the editor itself
// (parallel-bibles/EditorBibleColumns): both read one set of pins — the
// translator's own for this project, else the project defaults a lead set —
// so adding or removing a version in either place changes both.
// Chapter loading (and its API-kindness rules) lives in useParallelChapters.

import { useMemo, useRef, useState } from "react"
import { cn } from "@/lib/utils"
import { BookMarked, Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { ErrorBoundary } from "@/components/ErrorBoundary"
import { ResourcePaneCrash, ResourcePaneError } from "@/components/ResourcePaneError"
import { useT } from "@/lib/i18n/I18nProvider"
import { sameVersionList } from "@/lib/parallel-bibles/pinned-versions"
import { alignVersion, mapEnglishRef, versificationScheme } from "@/lib/parallel-bibles/versification"
import { verseTextPresentation, verseTextStyle } from "@/lib/parallel-bibles/version-display"
import { referenceShape } from "./bible-cells"
import { chapterKey } from "./chapter-data"
import { useHelloaoCatalogue, usePinnedVersions, versionLabel } from "./useBibleVersions"
import { useParallelChapters } from "./useParallelChapters"
import { VersificationMark } from "./VersificationMark"
import { VersionCredit } from "./VersionCredit"
import { VersionPicker } from "./VersionPicker"

/** Parse a canonical ref ("GEN 1:1", "GEN 1", "GEN 1:s:1") into its parts.
 *  The verse is absent for chapter-scoped and heading refs. */
export function parseCanonicalRef(
  ref: string
): { book: string; chapter: number; verse: number | null } | null {
  const m = /^([0-9A-Z]{3})\s+(\d+)(?::(\d+))?/.exec(ref.trim().toUpperCase())
  if (!m) return null
  return {
    book: m[1],
    chapter: Number(m[2]),
    verse: m[3] ? Number(m[3]) : null,
  }
}

export interface ReferenceBiblesProps {
  /** Canonical ref of the verse to show (e.g. "GEN 1:1"). */
  trackedRef: string | null
  className?: string
  /** Keys the translator's own pins per project. Absent: the one global list. */
  projectId?: string
  /** The project's default versions, shown while the translator has no pins of their own. */
  projectDefaults?: readonly string[]
  /** Project lead and up: may save the shown versions as the project defaults. */
  canSetProjectDefaults?: boolean
  /** Saves the project defaults; resolves true when the server took them. */
  onSetProjectDefaults?: (ids: string[]) => Promise<boolean>
}

/** A render throw inside the section stays inside it (AQU-849) — without
 *  this the nearest boundary is AppShell's, which takes the whole workspace
 *  down until the translator reloads the page. */
export function ReferenceBibles(props: ReferenceBiblesProps) {
  return (
    <ErrorBoundary
      label="reference-bibles"
      fallback={(reset) => <ResourcePaneCrash onRetry={reset} />}
    >
      <ReferenceBiblesBody {...props} />
    </ErrorBoundary>
  )
}

function ReferenceBiblesBody({
  trackedRef,
  className,
  projectId,
  projectDefaults,
  canSetProjectDefaults = false,
  onSetProjectDefaults,
}: ReferenceBiblesProps) {
  const t = useT()
  const pins = usePinnedVersions(projectId, projectDefaults)
  const { pinned } = pins
  const [pickerOpen, setPickerOpen] = useState(false)
  const [defaultsStatus, setDefaultsStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle")
  // Bumped by the inline Retry buttons. A lookup that failed while the reader
  // stays on one verse has nothing else to re-trigger its effect, which is why
  // a dead pane used to need a page reload (AQU-849).
  const [retryNonce, setRetryNonce] = useState(0)

  // Hold the last parseable ref so headings / unrefed rows don't blank the panel.
  const lastParsedRef = useRef<{ book: string; chapter: number; verse: number | null } | null>(null)
  const parsed = trackedRef ? parseCanonicalRef(trackedRef) : null
  if (parsed) lastParsedRef.current = parsed
  const tracked = parsed ?? lastParsedRef.current

  // Names, credits, script and numbering all come from the catalogue.
  const catalogue = useHelloaoCatalogue(pickerOpen || pinned.length > 0)
  const translationById = catalogue.byId

  const trackedKey = tracked ? `${tracked.book} ${tracked.chapter} ${tracked.verse ?? ""}` : ""
  const refs = useMemo(() => {
    if (!trackedKey) return []
    const [book, chapter, verse] = trackedKey.split(" ")
    return [{ book, chapter: Number(chapter), verse: verse ? Number(verse) : null }]
  }, [trackedKey])
  const { chapterData, forget } = useParallelChapters({
    open: true,
    pinned,
    refs,
    translationById,
    retryNonce,
  })

  async function makeProjectDefaults() {
    if (!onSetProjectDefaults) return
    setDefaultsStatus("saving")
    const ok = await onSetProjectDefaults([...pinned])
    if (ok) pins.followProjectDefaults()
    setDefaultsStatus(ok ? "saved" : "failed")
  }

  const trackedLabel = tracked
    ? `${tracked.book} ${tracked.chapter}${tracked.verse ? `:${tracked.verse}` : ""}`
    : null
  const labelOf = (id: string) => versionLabel(id, translationById.get(id))
  const reference = tracked
    ? referenceShape(pinned, translationById, chapterData, tracked.book, tracked.chapter, labelOf)
    : undefined

  const differsFromDefaults = !sameVersionList(pinned, projectDefaults)
  const showMakeDefaults =
    canSetProjectDefaults && !!onSetProjectDefaults && pins.source === "personal"
    && pinned.length > 0 && differsFromDefaults
  const showFollowDefaults =
    pins.source === "personal" && (projectDefaults?.length ?? 0) > 0 && differsFromDefaults

  return (
    <section className={cn("text-sm", className)} data-testid="reference-bibles">
      <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-1">
        <h3 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <BookMarked className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t("parallels.reference.title")}</span>
          {trackedLabel && pinned.length > 0 && (
            <span className="truncate rounded bg-muted px-1 py-0.5 font-mono text-[11px] font-normal">
              {trackedLabel}
            </span>
          )}
        </h3>
        <button
          type="button"
          data-testid="reference-bibles-add"
          onClick={() => setPickerOpen((v) => !v)}
          className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <Plus className="h-3.5 w-3.5" />
          {pickerOpen ? t("editor.bibles.closePicker") : t("editor.bibles.addVersion")}
        </button>
      </div>

      <div>
        {pinned.length === 0 ? (
          !pickerOpen && (
            <p className="px-3 pb-3 text-xs text-muted-foreground">
              {t("parallels.reference.none")}
            </p>
          )
        ) : !tracked ? (
          <p className="px-3 pb-3 text-xs text-muted-foreground">
            {t("parallels.reference.noVerse")}
          </p>
        ) : (
          <div className="divide-y">
            {pinned.map((versionId) => {
              const meta = translationById.get(versionId)
              const scheme = versificationScheme(meta?.language)
              const mapped = mapEnglishRef(scheme, tracked.book, tracked.chapter, tracked.verse)
              const key = chapterKey(versionId, tracked.book, mapped.chapter)
              const data = chapterData.get(key)
              const alignment = alignVersion({
                scheme,
                book: tracked.book,
                chapter: tracked.chapter,
                verse: tracked.verse,
                loaded: data && !data.error && data.shape.verseCount > 0 ? data.shape : undefined,
                reference: reference && { ...reference, isSelf: reference.versionId === versionId },
              })
              const verseText = alignment.verse !== null ? data?.verses.get(alignment.verse) : undefined
              const presentation = verseTextPresentation(meta)
              const text = verseTextStyle(presentation, "verse")
              return (
                <div key={versionId} className="group px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground/70">{labelOf(versionId)}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("editor.bibles.removeVersion", { version: versionId })}
                      onClick={() => pins.unpin(versionId)}
                      className="text-muted-foreground/0 transition-colors hover:text-foreground group-hover:text-muted-foreground"
                    >
                      <X />
                    </Button>
                  </div>
                  {alignment.note && data && !data.error && (
                    <VersificationMark note={alignment.note} className="mt-1" />
                  )}
                  {data?.error ? (
                    <ResourcePaneError
                      className="mt-1"
                      message={data.error}
                      // Drop the latched failure first, so the retry shows the
                      // spinner rather than the error it is clearing.
                      onRetry={() => {
                        forget(key)
                        setRetryNonce((n) => n + 1)
                      }}
                      retryLabel={t("editor.bibles.retryVersion", { version: versionId })}
                    />
                  ) : !data ? (
                    <div className="mt-1 flex items-center text-muted-foreground" aria-label={t("common.loading")}>
                      <Spinner className="size-3.5" />
                    </div>
                  ) : tracked.verse === null ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("editor.bibles.scrollToVerse")}
                    </p>
                  ) : verseText ? (
                    <p
                      dir={presentation.dir}
                      lang={presentation.lang}
                      style={text.style}
                      className={cn("mt-1 text-start text-foreground/90", text.className)}
                    >
                      {verseText}
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("editor.bibles.noTextForRef", { ref: trackedLabel ?? "" })}
                    </p>
                  )}
                  <VersionCredit versionId={versionId} meta={meta} className="mt-1" />
                </div>
              )
            })}
          </div>
        )}

        {pickerOpen && (
          <div className="border-t p-3">
            <VersionPicker
              translations={catalogue.translations}
              error={catalogue.error}
              onRetry={() => {
                catalogue.retry()
                setRetryNonce((n) => n + 1)
              }}
              exclude={pinned}
              onPick={(id) => {
                pins.pin(id)
                setDefaultsStatus("idle")
                setPickerOpen(false)
              }}
            />
          </div>
        )}
      </div>

      {(pinned.length > 0 || pickerOpen || showFollowDefaults) && (
      <div className="px-3 pt-1 pb-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {showMakeDefaults && (
            <button
              type="button"
              disabled={defaultsStatus === "saving"}
              onClick={() => void makeProjectDefaults()}
              className="text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline disabled:opacity-50"
            >
              {t("editor.bibles.makeProjectDefaults")}
            </button>
          )}
          {showFollowDefaults && (
            <button
              type="button"
              onClick={pins.followProjectDefaults}
              className="text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
            >
              {t("editor.bibles.useProjectDefaults")}
            </button>
          )}
        </div>
        {(pins.source === "project" || defaultsStatus === "failed") && (
          <p role="status" className="mt-1 text-[11px] text-muted-foreground">
            {defaultsStatus === "failed"
              ? t("editor.bibles.projectDefaultsFailed")
              : defaultsStatus === "saved"
                ? t("editor.bibles.projectDefaultsSaved")
                : t("editor.bibles.usingProjectDefaults")}
          </p>
        )}
        <p className="mt-1 text-[10px] text-muted-foreground/60">
          {t("editor.bibles.attribution")}{" "}
          <a
            href="https://bible.helloao.org/"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            {/* i18n-exempt: proper-noun name of the external API this data is sourced from */}
            Free Use Bible API
          </a>
        </p>
      </div>
      )}
    </section>
  )
}
