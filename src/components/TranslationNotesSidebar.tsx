// Translation Notes sidebar (AQU-179)
//
// Shows all TN rows matching the currently focused cell's canonicalRef.
//
// AQU-527: a note also shows the **original-language phrase** it is about. Only
// the `Note` column is translatable, so both TN importers keep the prose as the
// cell value and carry `Quote`/`Occurrence`/`SupportReference` in
// `cells.metadata` — which this panel used to ignore, leaving a translator
// reading "here, the word Now introduces the next event" with no δὲ in sight.
// UW called that their single biggest gap ("we're basically editing blind",
// 2026-07-09 demo). `@/lib/notes/note-metadata` reads the bucket, so a cell
// from the DCS resource route and one from the direct TSV import render alike.
// Reads from the server's cells-read route for every notes file in the project
// (`isTranslationNotesFile`: "translation-notes" from the direct TSV import,
// "tsv" from the DCS resource route — other TSV files could be CSV-bilingual
// but the canonicalRef filter ensures only bible-ref anchored notes surface).
//
// Persistence choice: no new DB table or migration. We reuse the existing
// cells projection + canonical_ref column. The sidebar fetches cells from the
// server filtered client-side by canonicalRef. This is consistent with the
// architecture and requires zero new server endpoints.
//
// SWARM-TODO(tn-sidebar-click-path):
//   Import → Translation Notes card → upload fixture → open biblical file →
//   focus a cell at GEN 1:1 → sidebar slides in showing all TN rows for GEN 1:1.
//   Multiple TN files separated by thin divider with file name header.
//   Hidden by default; enabled via "Show translation notes" in the View
//   settings menu (or the X in the sidebar header). Preference persisted in
//   localStorage scoped to (projectId).

import { useEffect, useState, useCallback } from "react"
import { fetchProjectFiles, fetchFileCells } from "@/lib/sync/cells-read"
import { cn } from "@/lib/utils"
import { BookOpen, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { RightSidebarPanel } from "./RightSidebarPanel"
import { useT } from "@/lib/i18n/I18nProvider"
import { RichMessage } from "@/lib/i18n/RichMessage"
import {
  readNoteReferenceMetadata,
  supportReferenceLabel,
  type NoteReferenceMetadata,
} from "@/lib/notes/note-metadata"
import { isTranslationNotesFile } from "@/lib/notes/note-files"
import { errorText } from "@/lib/errors/user-error"

// Sentinel fileId for project-scoped token mints (no specific file).
// Must match the "__project__" sentinel used by useComments,
// and the sync-worker's authorize.ts — the auth-worker accepts any fileId
// string but verifyTokenForProject only checks the projectId claim, so any
// value works for read-only project-scoped routes.  Using the established
// sentinel keeps the pattern consistent and future-proof.
const PROJECT_SENTINEL_FILE_ID = "__project__"

export interface TnNote extends NoteReferenceMetadata {
  /** Source file name */
  fileName: string
  fileId: string
  /** TN row content (may include Markdown) */
  body: string
  /** Row index within the file, for stable ordering */
  rowIndex: number
}

interface TranslationNotesSidebarProps {
  projectId: string
  canonicalRef: string | null
  getToken: (fileId: string) => Promise<string | null>
  /** When false the sidebar is hidden. Controlled by parent (ProjectWorkspace). */
  visible: boolean
  onToggle: () => void
  className?: string
}

const STORAGE_KEY_PREFIX = "aquilla:tn-sidebar:"

function sidebarVisibilityKey(projectId: string): string {
  return `${STORAGE_KEY_PREFIX}${projectId}:visible`
}

export function readTnSidebarVisible(projectId: string): boolean {
  // Hidden by default — opt in via the View settings menu.
  try {
    const v = window.localStorage.getItem(sidebarVisibilityKey(projectId))
    return v === "true"
  } catch {
    return false
  }
}

export function writeTnSidebarVisible(projectId: string, value: boolean): void {
  try {
    window.localStorage.setItem(sidebarVisibilityKey(projectId), value ? "true" : "false")
  } catch {
    // localStorage may be unavailable — ignore
  }
}

export function TranslationNotesSidebar({
  projectId,
  canonicalRef,
  getToken,
  visible,
  onToggle,
  className,
}: TranslationNotesSidebarProps) {
  const t = useT()
  const [notes, setNotes] = useState<TnNote[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fetchNotes = useCallback(async (ref: string) => {
    setLoading(true)
    setError(null)
    try {
      // Get a project-scoped token to fetch the file list.  We use the
      // established "__project__" sentinel — the same one that useComments
      // and useComments use for project-level reads — so the minted JWT is
      // recognisably project-scoped rather than an arbitrary placeholder.
      const jwt = await getToken(PROJECT_SENTINEL_FILE_ID)
      if (!jwt) {
        setNotes([])
        return
      }

      // Fetch all files in the project, filter for TN imports. Not a bare
      // "tsv" test: a notes file from the Translation Notes import card comes
      // back as fileType "translation-notes" — see `@/lib/notes/note-files`.
      const allFiles = await fetchProjectFiles(projectId, jwt)
      const tnFiles = allFiles.filter(isTranslationNotesFile)

      if (tnFiles.length === 0) {
        setNotes([])
        return
      }

      // Fetch source cells from each TN file and collect those matching the ref.
      const allNotes: TnNote[] = []
      for (const tnFile of tnFiles) {
        const fileJwt = await getToken(tnFile.fileId)
        if (!fileJwt) continue
        try {
          // Stream all pages of the file's source cells.
          let cursor: string | undefined = undefined
          let rowIndex = 0
          do {
            const page = await fetchFileCells(
              projectId,
              tnFile.fileId,
              { side: "source", limit: 2000, ...(cursor ? { cursor } : {}) },
              fileJwt,
            )
            for (const cell of page.cells) {
              if (cell.canonicalRef === ref) {
                allNotes.push({
                  fileName: tnFile.name,
                  fileId: tnFile.fileId,
                  body: cell.value,
                  rowIndex,
                  ...readNoteReferenceMetadata(cell.metadata),
                })
              }
              rowIndex++
            }
            cursor = page.nextCursor ?? undefined
          } while (cursor)
        } catch {
          // Silently skip a file that fails — don't block other TN files.
        }
      }

      setNotes(allNotes)
    } catch (err) {
      setError(errorText(err, t("editor.translationNotes.loadFailed")))
    } finally {
      setLoading(false)
    }
  }, [projectId, getToken, t])

  useEffect(() => {
    if (!visible || !canonicalRef) {
      setNotes([])
      setError(null)
      return
    }
    void fetchNotes(canonicalRef)
  }, [visible, canonicalRef, fetchNotes])

  if (!visible) {
    // Fully hidden — re-enabled via "Show translation notes" in the View
    // settings menu, not an always-present rail button.
    return null
  }

  // Group notes by file name so multiple TN files are separated visually.
  const byFile = new Map<string, { fileName: string; notes: TnNote[] }>()
  for (const note of notes) {
    if (!byFile.has(note.fileId)) {
      byFile.set(note.fileId, { fileName: note.fileName, notes: [] })
    }
    byFile.get(note.fileId)!.notes.push(note)
  }

  return (
    <RightSidebarPanel storageKey="translation-notes" defaultWidth={288} resizeLabel={t("editor.panel.resizeTranslationNotes")}>
    <div
      className={cn(
        "flex h-full w-full flex-col border-s bg-card text-sm",
        className,
      )}
    >
      {/* Header — p-2 matches the other side panels' header strip. */}
      <div className="flex items-center justify-between border-b p-2">
        <div className="flex items-center gap-1.5 font-medium">
          <BookOpen className="h-4 w-4 text-muted-foreground" />
          <span>{t("editor.tn.title")}</span>
          {canonicalRef && (
            <span className="rounded bg-muted px-1 py-0.5 text-xs font-mono text-muted-foreground">
              {canonicalRef}
            </span>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("editor.tn.hide")}
          onClick={onToggle}
          className="text-muted-foreground"
        >
          <X />
        </Button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        {!canonicalRef ? (
          <p className="p-4 text-xs text-muted-foreground">
            {t("editor.tn.focusHint")}
          </p>
        ) : loading ? (
          <div className="flex items-center p-4 text-muted-foreground" aria-label={t("common.loading")}>
            <Spinner className="size-3.5" />
          </div>
        ) : error ? (
          <p className="p-4 text-xs text-destructive">{error}</p>
        ) : notes.length === 0 ? (
          <p className="p-4 text-xs text-muted-foreground">
            {/* Same ref, same monospacing as the badge in the header above — a
                reference reads as data wherever this panel shows one. */}
            <RichMessage
              k="editor.tn.noneForRef"
              values={{ ref: <span className="font-mono">{canonicalRef}</span> }}
            />
          </p>
        ) : (
          <div className="divide-y">
            {[...byFile.values()].map(({ fileName, notes: fileNotes }) => (
              <div key={fileName}>
                {byFile.size > 1 && (
                  <div className="sticky top-0 bg-muted px-3 py-1 text-xs text-muted-foreground">
                    {fileName}
                  </div>
                )}
                {fileNotes.map((note, idx) => (
                  <NoteCard key={`${note.fileId}-${note.rowIndex}`} note={note} showDivider={idx > 0} />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
    </RightSidebarPanel>
  )
}

interface NoteCardProps {
  note: TnNote
  showDivider: boolean
}

function NoteCard({ note, showDivider }: NoteCardProps) {
  const t = useT()
  return (
    <div className={cn("px-3 py-2.5", showDivider && "border-t border-dashed")}>
      {/* The phrase the note is about, first — a note read without it is the
          "editing blind" complaint AQU-527 came from. `dir="auto"` lets the
          first strong character decide, so a Hebrew quote lays out RTL inside
          an LTR panel; `lang` is what picks a script-appropriate font and tells
          a screen reader which language to voice. */}
      {note.quote && (
        <div className="mb-1.5 border-s-2 border-primary/40 ps-2">
          {/* Announced, not drawn: sighted readers get the phrase's position and
              rule; a screen-reader user would otherwise hear bare Greek. It sits
              OUTSIDE the `dir="auto"` element on purpose — an English span in
              front of the quote would make the first strong character Latin and
              lay a Hebrew phrase out left-to-right. */}
          <span className="sr-only">{t("editor.tn.originalPhraseLabel")}</span>
          <p
            {...(note.quoteScript ? { lang: note.quoteScript } : {})}
            dir="auto"
            className="text-sm leading-relaxed text-foreground"
          >
            {note.quote}
          </p>
          {note.occurrence !== null && (
            <span className="font-mono text-[10px] text-muted-foreground">
              {t("editor.tn.occurrence", { n: note.occurrence })}
            </span>
          )}
        </div>
      )}
      <p className="text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap">
        {note.body}
      </p>
      {note.supportReference && (
        <p className="mt-1.5 text-[10px] text-muted-foreground">
          {t("editor.tn.support", { article: supportReferenceLabel(note.supportReference) })}
        </p>
      )}
    </div>
  )
}
