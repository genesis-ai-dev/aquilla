/**
 * GlossaryEditor — the terminology surface, shaped like the translation editor.
 *
 * One row per concept (source left, primary rendering right), grouped by
 * lifecycle: suggested (draft) at top as pending rows, active in the middle,
 * archived (deprecated) hidden behind a toggle. Add term opens a create dialog.
 * Persistence is term.* events through the outbox (see
 * lib/terminology/events-delta); all concept mutations reuse the pure helpers
 * in lib/terminology/store and the delta against the last known termbase is
 * what goes on the wire.
 *
 * The stored list holds every lane's renderings. This surface shows and
 * edits only the active lane's slice, then merges that slice back so a
 * save cannot wipe another lane.
 */
import { authorNameFor, useLocalAuthorName } from "@/lib/store/local-author-name"
import { useMemo, useState, useCallback, useRef, useEffect, type RefObject } from "react"
import { useNavigate, useParams, useSearchParams } from "react-router-dom"
import { BookOpen, Download, Upload, Sparkles, ChevronDown, ChevronRight, ShieldAlert, Plus, Merge } from "lucide-react"
import { Button } from "@/components/ui/button"
import { LoadingPanel } from "@/components/ui/loading-overlay"
import { useProject } from "@/hooks/useProject"
import type { UseProjectSettings } from "@/hooks/useProjectSettings"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useConcepts } from "@/hooks/useConcepts"
import { useTermOccurrences } from "@/hooks/useTermOccurrences"
import { useTerminologyViolations } from "@/hooks/useTerminologyViolations"

/** Stable identity so the memo below holds when a workspace project has none. */
const EMPTY_SERVER_CONCEPTS: Concept[] = []
import type { Concept, ConceptExternalIds, ConceptPronunciation, TermMatchOptions, TermRendering } from "@/lib/terminology/types"
import { TermAudioContext } from "@/components/terminology/term-audio-context"
import type { TerminologyCandidatesPage } from "@/lib/terminology/project-scan"
import { isBibleEntityLinkAvailable } from "@/lib/bible-data/experiment"
import { cellVerses } from "@/lib/bible-data/voice-index"
import {
  addConcept,
  updateConcept,
  approveConcept,
  rejectConcept,
  mergeConcepts,
} from "@/lib/terminology/store"
import {
  partitionConcepts,
  setPrimaryRendering,
  canEditTermbase,
  canEditTermCells,
  canSuggestTerm,
  resolveTermbaseEditFloor,
} from "@/lib/terminology/glossary-view"
import { ROLE } from "@/lib/frontier/roles"
import { denialMessage } from "@/lib/permissions/denial"
import { DisabledFieldTooltip } from "@/components/ProjectSettings/DisabledFieldTooltip"
import { LockedNote, LockedSection } from "@/components/ui/locked-note"
import { emitConceptDelta } from "@/lib/terminology/events-delta"
import { hasUnsentTermWrites } from "@/lib/terminology/unsent-term-writes"
import type { PredictedEquivalent } from "@/lib/terminology/equivalents"
import { exportConceptsCsv } from "@/lib/terminology/csv"
import { exportConceptsTbx } from "@/lib/terminology/tbx"
import {
  conceptsForLaneTag,
  laneIdForLegacyTag,
  legacyEmptyLaneId,
  renderingsForLane,
  replaceLaneRenderings,
} from "@/lib/terminology/rendering-lane"
import { importTermbaseFile, termsNotAlreadyListed } from "@/lib/terminology/import-format"
import { GlossaryAddTermDialog } from "@/components/GlossaryAddTermDialog"
import { GlossaryRow } from "@/components/GlossaryRow"
import { useProgressiveCount } from "@/hooks/useProgressiveCount"
import { TerminologyTermDetail } from "@/components/TerminologyTermDetail"
import { TerminologyMergeDialog } from "@/components/TerminologyMergeDialog"
import { TerminologyViolationsInbox } from "@/components/TerminologyViolationsInbox"
import { buildFileScopedTokenFetcher } from "@/lib/sync/cqrs-bridge"
import { fetchConceptSuggestions, fetchTerminologyCandidates } from "@/lib/sync/terminology-scan-read"
import { useT } from "@/lib/i18n/I18nProvider"
import { isHiddenTimelineFile, type ProjectRecord } from "@/lib/parsers/types"
import { LocalizedError } from "@/lib/errors/localized-error"
import { errorText } from "@/lib/errors/user-error"

interface GlossaryEditorProps {
  /** Workspace-authoritative files include optimistic imports before the
   * project settings record has caught up. */
  files?: Array<{ id: string; name: string; type: string }>
  /** Workspace-owned project data. Supplying it avoids resolving the same
   * project again when this surface replaces the editor center pane. */
  project?: ProjectRecord | null
  patchSettings?: UseProjectSettings["patch"]
  /**
   * AQU-1340 — concepts-read status for the WORKSPACE-OWNED path. On that path
   * ProjectWorkspace owns the `useConcepts` call and folds only `concepts` onto
   * the record it hands down, so a failed read arrives here indistinguishable
   * from an empty termbase unless the failure is passed alongside it.
   */
  conceptsError?: string | null
  conceptsLoading?: boolean
  refreshConcepts?: () => void | Promise<void>
  /**
   * Legacy tag of the lane this glossary is showing. `''` is the former
   * default lane. The stored concept list stays complete; only the visible
   * renderings, and the writes that replace them, are scoped to this lane.
   */
  activeLane?: string
}

function conceptsEqual(a: Concept[], b: Concept[]): boolean {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function downloadBlob(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

type TermImportPlan =
  | { kind: "empty" }
  | { kind: "nothing-new" }
  | { kind: "add"; fresh: Concept[]; already: number }

/**
 * What importing a term-list file would add: its terms stamped with the active
 * lane (when the project has a `''` lane row), minus those the list already
 * has word for word (AQU-2487). Throws when the file cannot be parsed. Kept
 * out of the component so its `try` holds a single call: the React Compiler
 * cannot compile conditionals inside a `try` (AQU-2655).
 */
function planTermImport(
  fileName: string,
  text: string,
  existing: Concept[],
  lanes: NonNullable<ProjectRecord["lanes"]>,
  activeLane: string,
): TermImportPlan {
  const imported = importTermbaseFile(fileName, text)
  if (imported.length === 0) return { kind: "empty" }
  const activeId = laneIdForLegacyTag(activeLane, lanes)
  const stamp = legacyEmptyLaneId(lanes) && activeId
  const stamped = stamp
    ? imported.map((concept) => ({
        ...concept,
        renderings: concept.renderings.map((rendering) =>
          rendering.laneId ? rendering : { ...rendering, laneId: activeId },
        ),
      }))
    : imported
  // AQU-2487 (import sweep, Nov 2): a term the list already has, word for
  // word, is not added a second time.
  const fresh = termsNotAlreadyListed(existing, stamped)
  if (fresh.length === 0) return { kind: "nothing-new" }
  return { kind: "add", fresh, already: stamped.length - fresh.length }
}

/** The project with each new candidate term added as a draft: not managed,
 *  and not already listed (case-insensitive). */
function withCandidateDrafts(
  project: ProjectRecord,
  listed: Concept[],
  candidates: TerminologyCandidatesPage["candidates"],
): ProjectRecord {
  const existing = new Set(listed.map((c) => c.sourceTerm.trim().toLowerCase()))
  let working = project
  for (const cand of candidates) {
    if (cand.isManaged || existing.has(cand.term.trim().toLowerCase())) continue
    working = addConcept(working, { sourceTerm: cand.term, renderings: [], status: "draft" })
    existing.add(cand.term.trim().toLowerCase())
  }
  return working
}

/** A project-scope sync token, or a throw with `failure` as the message. Kept
 *  out of the component: the React Compiler cannot compile a `throw` inside a
 *  `try` (AQU-2655). */
async function requireToken(
  getToken: (fileId: string) => Promise<string | null>,
  failure: string,
): Promise<string> {
  const token = await getToken("any")
  if (!token) throw new Error(failure)
  return token
}

/**
 * The file-scoped sync-token fetcher for this project. Its own hook because
 * the fetcher reads the session JWT through a ref when it is called (from
 * effects and handlers, never during render); written inline, that ref read
 * stopped the React Compiler from compiling the whole editor (AQU-2655).
 */
function useProjectTokenFetcher(
  jwtRef: RefObject<string | null>,
  project: ProjectRecord | null,
): (fileId: string) => Promise<string | null> {
  const projectId = project?.id
  const projectName = project?.name
  const origin = project?.origin
  return useMemo(() => {
    if (!projectId) return async (_fileId: string) => null as string | null
    return buildFileScopedTokenFetcher(() => jwtRef.current, projectId, {
      projectName: projectName ?? undefined,
      gitlabProjectId: origin?.kind === "git" ? origin.gitlabProjectId : undefined,
    })
  }, [jwtRef, projectId, projectName, origin])
}

export function GlossaryEditor({
  files: workspaceFiles,
  project: workspaceProject,
  patchSettings: workspacePatchSettings,
  conceptsError: workspaceConceptsError,
  conceptsLoading: workspaceConceptsLoading,
  refreshConcepts: workspaceRefreshConcepts,
  activeLane = "",
}: GlossaryEditorProps = {}) {
  const t = useT()
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const ownedProject = useProject(id!, {
    initialProject: workspaceProject,
    enabled: workspaceProject == null,
    includeSettings: workspacePatchSettings == null,
  })
  const project = workspaceProject ?? ownedProject.project
  const loading = workspaceProject == null && ownedProject.loading
  const { session: frontierSession } = useFrontierSession()
  const localAuthorName = useLocalAuthorName()
  const importInputRef = useRef<HTMLInputElement>(null)

  // File-scoped sync token for the occurrence page and the project scans.
  const jwtRef = useRef<string | null>(null)
  useEffect(() => {
    jwtRef.current = frontierSession?.jwt ?? null
  }, [frontierSession?.jwt])

  // AQU-646 stage 2: only the `project?.files` arm needs the audio-cue filter
  // — the workspace passes a list that has already dropped them. Their cells
  // are a near-verbatim transcript of a film's soundtrack, which "Suggest
  // terms" would otherwise mine as if it were translatable text.
  const projectFiles = useMemo(
    () =>
      (workspaceFiles ?? (project?.files ?? []).filter((f) => !isHiddenTimelineFile(f)))
        .map((f) => ({ id: f.id, name: f.name, type: f.type })),
    [project?.files, workspaceFiles],
  )
  const getToken = useProjectTokenFetcher(jwtRef, project)

  // AQU-1006 follow-up: concepts come from the sync-worker projection, not the
  // retired `project.terminology` settings key.
  //
  // Two paths, mirroring how this component already resolves `project`:
  //   - WORKSPACE-OWNED (`workspaceProject` passed in): its `terminology` is
  //     ALREADY projection-sourced — ProjectWorkspace folds `useConcepts` onto
  //     the record it hands down (see `editorProject`). Reuse it and skip the
  //     fetch, exactly as `ownedProject` is disabled on this path; fetching
  //     again would be the "duplicate project resolve" this path exists to
  //     avoid, and would flash an empty glossary before it landed.
  //   - STANDALONE (routed directly): fetch for ourselves.
  const fetched = useConcepts({
    projectId: id ?? null,
    getToken,
    tokenReady: !!frontierSession?.jwt && workspaceProject == null,
  })
  const serverConcepts = workspaceProject
    ? workspaceProject.terminology ?? EMPTY_SERVER_CONCEPTS
    : fetched.concepts
  // AQU-1340: the hook deliberately fails closed (it sets `error` rather than
  // reporting "no terms"), so the surface must read that status — dropping it
  // turns any read failure into the empty-termbase screen.
  const conceptsError = workspaceProject ? workspaceConceptsError ?? null : fetched.error
  const conceptsLoading = workspaceProject
    ? workspaceConceptsLoading ?? false
    : fetched.isLoading
  const retryConcepts = workspaceProject ? workspaceRefreshConcepts : fetched.refresh
  const conceptsRef = useRef<Concept[]>(serverConcepts)
  const pendingWritesRef = useRef(0)
  const [optimisticConcepts, setOptimisticConcepts] = useState<Concept[] | null>(null)
  const concepts = optimisticConcepts ?? serverConcepts
  const visibleConcepts = useMemo(
    () => conceptsForLaneTag(concepts, activeLane, project?.lanes ?? []),
    [concepts, activeLane, project?.lanes],
  )
  const conceptsProjectId = project?.id ?? null
  useEffect(() => {
    if (pendingWritesRef.current > 0 && !conceptsEqual(serverConcepts, conceptsRef.current)) return
    // A list that arrives while one of this tab's term writes is still unsent
    // was read before that write: it would take the change off the screen
    // until the write's own re-read put it back. The acknowledgement re-reads
    // the list, and that one is taken.
    if (conceptsProjectId && hasUnsentTermWrites(conceptsProjectId)) return
    conceptsRef.current = serverConcepts
    setOptimisticConcepts(null)
  }, [serverConcepts, conceptsProjectId])
  // AQU-822: the floor is the org's configured termbaseEditMinRole (carried on
  // the project record), not a hardcoded project_lead level.
  const canManage = canEditTermbase(project?.syncRole, project?.termbaseEditMinRole)
  // AQU-872: adding a term is a SEPARATE, lower question — a contributor may
  // propose one as a draft, which enforces nothing until a manager approves it
  // (see `canSuggestTerm`). Everything else on this surface — editing,
  // approving, archiving, importing, merging — still asks `canManage`.
  const canSuggest = canSuggestTerm(project?.syncRole)
  // AQU-208: below the floor the termbase controls stay visible but disabled,
  // and the hover names the caller's role and the one that owns the termbase.
  const termbaseDenial = canManage
    ? null
    : denialMessage(
        t,
        resolveTermbaseEditFloor(project?.termbaseEditMinRole),
        project?.syncRole?.level,
      )
  // Below CONTRIBUTOR (a viewer, a commenter) even a suggestion is refused, and
  // the hover names the contributor bar rather than the management floor —
  // quoting the higher one would misstate what the user actually needs.
  const suggestDenial = canSuggest
    ? null
    : denialMessage(t, ROLE.CONTRIBUTOR, project?.syncRole?.level)
  // The drill-down commits through `target.cell.commit`, so it asks the same
  // role-policy question the editor does.
  const canEditCells = canEditTermCells(project?.syncRole)
  // AQU-1340: three states the empty list used to collapse into one.
  //   unknown  — the read failed and we hold no termbase: the error state, and
  //              no whole-termbase writes (an Import here appends to a list the
  //              client never actually read, doubling every term on recovery).
  //   pending  — first read in flight: progress, not "no terms yet".
  //   stale    — a LATER read failed over concepts we already have: keep the
  //              last good termbase visible and say the refresh failed.
  const termbaseUnknown = conceptsError != null && concepts.length === 0
  const termbasePending = conceptsError == null && conceptsLoading && concepts.length === 0
  const termbaseStale = conceptsError != null && concepts.length > 0
  const canWriteTermbase = canManage && !termbaseUnknown
  // The ROLE reason wins when both apply. "Terms cannot be added until the
  // termbase loads" implies waiting will help — which is false for someone
  // below the floor, whose button stays disabled after the read recovers.
  const termbaseWriteDenial =
    termbaseDenial ??
    (termbaseUnknown ? t("terminology.editor.loadFailedDisabledTooltip") : null)
  // AQU-872: Add term rides the suggestion bar, but keeps the unknown-termbase
  // stop — a create is still a delta against the last known termbase, so a
  // suggestion written over a failed read doubles terms on recovery exactly as
  // an import would.
  const canAddTerm = canSuggest && !termbaseUnknown
  const addTermDenial =
    suggestDenial ??
    (termbaseUnknown ? t("terminology.editor.loadFailedDisabledTooltip") : null)
  // AQU-2260: each distinct reason the toolbar's buttons are locked, said
  // once in a line under the toolbar.
  const toolbarLocks = [...new Set([termbaseWriteDenial, addTermDenial].filter((r): r is string => !!r))]

  const { active, suggested, archived } = useMemo(
    () => partitionConcepts(visibleConcepts),
    [visibleConcepts],
  )
  // AQU-2654: a long glossary draws its first screen at once and the rest in a
  // transition, so opening 664 terms no longer freezes the click. Every row
  // still ends up in the DOM — find-in-page is how a glossary gets searched.
  const activeRowCount = useProgressiveCount(active.length)
  const drawnActive = useMemo(
    () => (activeRowCount >= active.length ? active : active.slice(0, activeRowCount)),
    [active, activeRowCount],
  )

  const [showArchived, setShowArchived] = useState(false)
  const [view, setView] = useState<"glossary" | "violations">("glossary")
  const selectedConceptId = searchParams.get("concept")
  const [suggestRequested, setSuggestRequested] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // AQU-2487 (review, Nov 9): what the last term-list import did, in words:
  // how many terms it added and how many the list already had. Cleared by the
  // next change to the list, so it never describes an older state.
  const [importNotice, setImportNotice] = useState<string | null>(null)
  const [predictedSuggestions, setPredictedSuggestions] = useState<PredictedEquivalent[] | undefined>(undefined)
  const [suggestionsLoading, setSuggestionsLoading] = useState(false)
  const violations = useTerminologyViolations({
    projectId: id ?? null,
    getToken,
    enabled: view === "violations",
    lane: activeLane,
  })
  const selectedConcept = useMemo(
    () => visibleConcepts.find((concept) => concept.id === selectedConceptId) ?? null,
    [visibleConcepts, selectedConceptId],
  )
  // AQU-1192: the detail page, Violations, Suggest terms, and suggested
  // renderings each ask the sync-worker for a result. None of them downloads
  // every verse.
  const occurrences = useTermOccurrences({
    projectId: id ?? null,
    conceptId: selectedConceptId,
    getToken,
    enabled: Boolean(selectedConceptId),
    lane: activeLane,
  })
  useEffect(() => {
    setPredictedSuggestions(undefined)
    setSuggestionsLoading(false)
  }, [selectedConceptId])

  // AQU-1006: every mutation is a term.* event through the outbox — never a
  // whole-array PATCH of the settings blob. Callers still hand us the full
  // next array from the store helpers; only the delta goes on the wire.
  // Resolves false when the write was rejected (the banner carries the reason).
  const author = frontierSession?.username ?? ""
  const projectId = project?.id ?? null
  const persist = useCallback(
    async (updated: { terminology?: Concept[] }): Promise<boolean> => {
      if (!projectId) return false
      const prev = conceptsRef.current
      const next = updated.terminology ?? []
      conceptsRef.current = next
      setOptimisticConcepts(next)
      setImportNotice(null)
      pendingWritesRef.current += 1
      // No try/finally here: the React Compiler cannot compile a component
      // that contains one (AQU-2655), and this one has to compile.
      let ok: boolean
      try {
        await emitConceptDelta({ projectId, author, prev, next })
        setError(null)
        ok = true
      } catch (err) {
        conceptsRef.current = prev
        if (pendingWritesRef.current === 1) setOptimisticConcepts(null)
        setError(errorText(err, t("terminology.editor.errorBlocked")))
        ok = false
      }
      pendingWritesRef.current -= 1
      return ok
    },
    [projectId, author, t],
  )

  // ── Row callbacks (all reuse store.ts helpers over the live project) ────────
  // AQU-1340: the mutation callbacks below are memoized on
  // `[guard, persist]`, so they hold the `guard` from an older
  // render. The live flag is read through a ref (written in an effect, never
  // during render) rather than from that stale closure.
  const termbaseUnknownRef = useRef(termbaseUnknown)
  useEffect(() => {
    termbaseUnknownRef.current = termbaseUnknown
  }, [termbaseUnknown])

  // AQU-872: parameterized on the permission because the two authority levels
  // deny for different reasons — the management verbs name the termbase floor,
  // a refused suggestion names the contributor bar. The unknown-termbase stop
  // below applies to both: it is about the delta, not about the role.
  const guardWith = useCallback((allowed: boolean, denial: string) => {
    if (!project) return null
    if (!allowed) {
      setError(denial)
      return null
    }
    // Every write emits a DELTA against the last known termbase. When the read
    // failed we hold no termbase, so that delta is computed against nothing:
    // an import would append its whole file on top of terms still on the
    // server, doubling them all once the read recovers (AQU-1337 leaves no way
    // to merge them back).
    if (termbaseUnknownRef.current) {
      setError(t("terminology.editor.loadFailedDetail"))
      return null
    }
    return { ...project, terminology: conceptsRef.current }
  }, [project, t])

  const guard = useCallback(
    () => guardWith(canManage, t("terminology.editor.errorRequiresProjectLead")),
    [guardWith, canManage, t],
  )
  const suggestGuard = useCallback(
    () => guardWith(canSuggest, t("terminology.editor.errorBlocked")),
    [guardWith, canSuggest, t],
  )

  // Writes replace one lane's slice. With no `''` lane row yet, the list is
  // still the whole termbase, which is today's behavior.
  const mergeRenderings = useCallback(
    (full: TermRendering[], nextSlice: TermRendering[]): TermRendering[] => {
      const lanes = project?.lanes ?? []
      const emptyId = legacyEmptyLaneId(lanes)
      if (!emptyId) return nextSlice
      const activeId = laneIdForLegacyTag(activeLane, lanes)
      if (!activeId) return full
      return replaceLaneRenderings(full, activeId, emptyId, nextSlice)
    },
    [project?.lanes, activeLane],
  )
  const laneSlice = useCallback(
    (full: TermRendering[]): TermRendering[] => {
      const lanes = project?.lanes ?? []
      const emptyId = legacyEmptyLaneId(lanes)
      const activeId = emptyId ? laneIdForLegacyTag(activeLane, lanes) : null
      if (!emptyId || !activeId) return full
      return renderingsForLane(full, activeId, emptyId)
    },
    [project?.lanes, activeLane],
  )

  const onEditSource = useCallback(
    (cid: string, sourceTerm: string) => {
      const p = guard()
      if (p) void persist(updateConcept(p, cid, { sourceTerm }))
    },
    [guard, persist],
  )
  const onEditPrimary = useCallback(
    (cid: string, text: string) => {
      const p = guard()
      if (!p) return
      const concept = (p.terminology ?? []).find((c) => c.id === cid)
      if (!concept) return
      const next = setPrimaryRendering({ ...concept, renderings: laneSlice(concept.renderings) }, text)
      void persist(updateConcept(p, cid, { renderings: mergeRenderings(concept.renderings, next.renderings) }))
    },
    [guard, persist, laneSlice, mergeRenderings],
  )
  const onEditRenderings = useCallback(
    (cid: string, update: (current: TermRendering[]) => TermRendering[]) => {
      const p = guard()
      if (!p) return
      const concept = (p.terminology ?? []).find((item) => item.id === cid)
      if (!concept) return
      const nextSlice = update(laneSlice(concept.renderings))
      void persist(updateConcept(p, cid, { renderings: mergeRenderings(concept.renderings, nextSlice) }))
    },
    [guard, persist, laneSlice, mergeRenderings],
  )
  const onEditNotes = useCallback(
    (cid: string, notes: string) => {
      const p = guard()
      if (p) void persist(updateConcept(p, cid, { notes: notes.trim() || undefined }))
    },
    [guard, persist],
  )
  // AQU-1271: the Forms section on the term detail. Both fields ride the same
  // concept-delta write path as every other row edit, so an exclusion lands as
  // a `term.update` event and survives a reload.
  const onMatchChange = useCallback(
    (cid: string, match: TermMatchOptions | undefined) => {
      const p = guard()
      if (p) void persist(updateConcept(p, cid, { match }))
    },
    [guard, persist],
  )
  const onCaseSensitiveChange = useCallback(
    (cid: string, caseSensitive: boolean) => {
      const p = guard()
      if (p) void persist(updateConcept(p, cid, { caseSensitive }))
    },
    [guard, persist],
  )
  // AQU-1693: link the concept to a Bible person, place or group (or unlink
  // it). The delta sends `externalIds` only when it changed, so no other edit
  // on this page ever touches a link, whatever the flags say.
  const onExternalIdsChange = useCallback(
    (cid: string, externalIds: ConceptExternalIds | undefined) => {
      const p = guard()
      if (p) void persist(updateConcept(p, cid, { externalIds }))
    },
    [guard, persist],
  )
  // How the source term is said. Rides the same delta, which sends
  // `pronunciation` only when it changed.
  const onPronunciationChange = useCallback(
    (cid: string, pronunciation: ConceptPronunciation | undefined) => {
      const p = guard()
      if (p) void persist(updateConcept(p, cid, { pronunciation }))
    },
    [guard, persist],
  )
  const termAudio = useMemo(() => (id ? { projectId: id, getToken } : null), [id, getToken])
  // The picker is offered only with this device's Bible data experiment and
  // the project's Bible data switch; it lists the book the term first occurs in.
  const bibleLinkAvailable = isBibleEntityLinkAvailable(project)
  const bibleLinkBook = useMemo(
    () => occurrences.cells.map((cell) => cellVerses({ ref: cell.context })?.book).find(Boolean),
    [occurrences.cells],
  )
  const onArchive = useCallback(
    (cid: string) => {
      const p = guard()
      if (p) void persist(updateConcept(p, cid, { status: "deprecated" }))
    },
    [guard, persist],
  )
  const onRestore = useCallback(
    (cid: string) => {
      const p = guard()
      if (p) void persist(approveConcept(p, cid))
    },
    [guard, persist],
  )
  const onAccept = onRestore // draft → active is the same status flip
  const onDismiss = useCallback(
    (cid: string) => {
      const p = guard()
      if (p) void persist(rejectConcept(p, cid, "delete"))
    },
    [guard, persist],
  )

  // The form's fields are GlossaryAddTermDialog's own state (AQU-2654): this
  // runs once per submit, not once per letter. True means the term was taken.
  const handleAddTerm = useCallback((newSource: string, newRendering: string): boolean => {
    const p = suggestGuard()
    if (!p) return false
    const source = newSource.trim()
    const rendering = newRendering.trim()
    if (!source || !rendering) {
      setError(t("terminology.editor.errorSourceAndRenderingRequired"))
      return false
    }
    const lanes = project?.lanes ?? []
    const activeId = laneIdForLegacyTag(activeLane, lanes)
    const renderings: TermRendering[] = [{
      rendering,
      status: "preferred",
      ...(legacyEmptyLaneId(lanes) && activeId ? { laneId: activeId } : {}),
    }]
    // AQU-872: at or above the termbase floor the term goes in enforced; below
    // it the same form files a DRAFT, which lands in the Suggested group for a
    // manager to approve and compiles to no rules in the meantime. Adding it
    // active would be approving it, which is exactly the authority a
    // contributor does not have.
    const status = canManage ? "active" : "draft"
    void persist(addConcept(p, { sourceTerm: source, renderings, status }))
    setError(null)
    setAddOpen(false)
    return true
  }, [suggestGuard, project?.lanes, canManage, persist, activeLane, t])

  const handleSuggest = useCallback(() => {
    if (!guard()) return
    setSuggestRequested(true)
  }, [guard])

  useEffect(() => {
    if (!suggestRequested || !project || !canManage) return
    let cancel = false
    void (async () => {
      try {
        const token = await requireToken(getToken, t("terminology.editor.suggestFailed"))
        const page = await fetchTerminologyCandidates(project.id, token)
        if (!cancel) await persist(withCandidateDrafts(project, serverConcepts, page.candidates))
      } catch (err) {
        if (!cancel) setError(errorText(err, t("terminology.editor.suggestFailed")))
      }
      if (!cancel) setSuggestRequested(false)
    })()
    return () => {
      cancel = true
    }
  }, [suggestRequested, project, canManage, persist, getToken, serverConcepts, t])

  const handleScanSuggestions = useCallback(() => {
    if (!project || !selectedConcept) return
    setSuggestionsLoading(true)
    void (async () => {
      try {
        const token = await requireToken(getToken, t("terminology.editor.suggestFailed"))
        const suggestions = await fetchConceptSuggestions(project.id, selectedConcept.id, token, {
          lane: activeLane,
        })
        setPredictedSuggestions(suggestions)
      } catch (err) {
        setError(errorText(err, t("terminology.editor.suggestFailed")))
      }
      setSuggestionsLoading(false)
    })()
  }, [project, selectedConcept, getToken, t, activeLane])

  const handleOpenDetails = useCallback((conceptId: string) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.set("concept", conceptId)
      return next
    })
  }, [setSearchParams])

  const handleCloseDetails = useCallback(() => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.delete("concept")
      return next
    })
  }, [setSearchParams])

  useEffect(() => {
    const fromUrl = searchParams.get("concept")
    if (fromUrl) handleOpenDetails(fromUrl)
  }, [searchParams, handleOpenDetails])

  const handlePromoteRendering = useCallback(
    (conceptId: string, target: string) => {
      const p = guard()
      if (!p) return
      const concept = (p.terminology ?? []).find((item) => item.id === conceptId)
      const normalized = target.trim().toLocaleLowerCase()
      if (!concept || !normalized) return
      const slice = laneSlice(concept.renderings)
      if (slice.some((item) => item.rendering.trim().toLocaleLowerCase() === normalized)) return
      void persist(updateConcept(p, conceptId, {
        renderings: mergeRenderings(concept.renderings, [
          ...slice,
          { rendering: target.trim(), status: "admitted" },
        ]),
      }))
    },
    [guard, persist, laneSlice, mergeRenderings],
  )

  // AQU-1337: a merge is the survivor's union-merged renderings/notes plus the
  // losers' removal. `persist` diffs that against the last known termbase, so
  // it lands as one `term.update` and one `term.delete` per loser — several
  // single-concept writes, never one whole-termbase write.
  const handleMerge = useCallback(
    async (mergeIds: string[], survivorId: string) => {
      const p = guard()
      // Rejecting keeps the dialog open on its error line instead of closing
      // over a merge that never reached the outbox.
      if (!p || !(await persist(mergeConcepts(p, mergeIds, survivorId)))) {
        throw new LocalizedError(t("terminology.mergeDialog.mergeFailed"))
      }
    },
    [guard, persist, t],
  )

  const handleImport = useCallback(
    (file: File) => {
      const p = guard()
      if (!p) return
      setImportNotice(null)
      const reader = new FileReader()
      reader.onload = () => {
        const text = String(reader.result ?? "")
        const existing = p.terminology ?? []
        const lanes = project?.lanes ?? []
        let plan: TermImportPlan
        try {
          plan = planTermImport(file.name, text, existing, lanes, activeLane)
        } catch (err) {
          setError(errorText(err, t("terminology.editor.errorImportFailed")))
          return
        }
        // AQU-684: a file that yields nothing used to persist an unchanged
        // list and look like success — the exact way a FLEx export failed
        // silently. Say so instead.
        if (plan.kind === "empty") {
          setError(t("terminology.editor.errorImportFailed"))
          return
        }
        if (plan.kind === "nothing-new") {
          setError(t("terminology.editor.importNothingNew"))
          return
        }
        // AQU-2487 (review, Nov 9): an updated list adds a few terms and
        // leaves the rest out; say how many of each once they are saved.
        const { fresh, already } = plan
        void persist({ terminology: [...existing, ...fresh] }).then((saved) => {
          if (!saved) return
          const added = t("terminology.editor.importAdded", { count: fresh.length })
          setImportNotice(
            already > 0 ? `${added} ${t("terminology.editor.importAlreadyListed", { count: already })}` : added,
          )
        })
      }
      reader.readAsText(file)
    },
    [guard, persist, project, activeLane, t],
  )

  if (loading) {
    return <LoadingPanel label={t("terminology.editor.loadingGlossary")} />
  }

  if (selectedConcept) {
    return (
      <TermAudioContext.Provider value={termAudio}>
        <TerminologyTermDetail
          concept={selectedConcept}
          cells={occurrences.cells}
          examplesLoading={occurrences.isLoading && occurrences.cells.length === 0}
          loadError={occurrences.error}
          occurrenceTotal={occurrences.total}
          enforcedTotal={occurrences.enforced}
          infringedTotal={occurrences.infringed}
          discoveredForms={occurrences.forms}
          scanComplete={occurrences.scanComplete}
          hasMore={occurrences.hasMore}
          onLoadMore={occurrences.loadMore}
          canEdit={canEditCells}
          projectId={id!}
          activeLane={activeLane}
          username={authorNameFor(frontierSession?.username, project?.username, localAuthorName)}
          onClose={handleCloseDetails}
          onCellCommitted={occurrences.revalidate}
          onOptimisticEdit={occurrences.applyOptimisticTargetEdit}
          onScanSuggestions={handleScanSuggestions}
          suggestions={predictedSuggestions}
          suggestionsLoading={suggestionsLoading}
          canManageTermbase={canManage}
          onPromoteRendering={handlePromoteRendering}
          // The detail view owns add/status/remove for renderings; it hands us
          // the whole next list, which `persist` turns into one term.* event.
          onRenderingsChange={(conceptId, renderings) =>
            onEditRenderings(conceptId, () => renderings)
          }
          termMatching={project?.termMatching}
          onMatchChange={onMatchChange}
          onCaseSensitiveChange={onCaseSensitiveChange}
          onSetUpAffixes={() => navigate(`/project/${id}/settings/ai`)}
          bibleLink={bibleLinkAvailable ? { defaultBook: bibleLinkBook } : undefined}
          onExternalIdsChange={onExternalIdsChange}
          onPronunciationChange={onPronunciationChange}
          files={projectFiles}
          onJumpToCell={({ cellId, fileId }) => {
            navigate(`/project/${id}/editor/file/${encodeURIComponent(fileId)}?cellId=${encodeURIComponent(cellId)}`)
          }}
        />
      </TermAudioContext.Provider>
    )
  }

  return (
    <div className="flex min-h-screen flex-col bg-background">
      {/* Header / toolbar */}
      {/* AQU-2260: why the toolbar's buttons are locked, said once under it
          rather than on a hover over each. */}
      <LockedSection reason={[termbaseWriteDenial, addTermDenial, termbaseDenial]}>
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <BookOpen className="h-5 w-5 text-muted-foreground" />
        <h1 className="flex-1 text-base font-semibold">{t("nav.sidebarSection.terminology")}</h1>
        <DisabledFieldTooltip disabled={!canWriteTermbase} tooltip={termbaseWriteDenial}>
          <Button
            variant="outline"
            size="sm"
            onClick={handleSuggest}
            disabled={!canWriteTermbase || suggestRequested}
          >
            <Sparkles data-icon="inline-start" />{" "}
            {suggestRequested
              ? t("terminology.editor.findingTerms")
              : t("terminology.editor.suggestTerms")}
          </Button>
        </DisabledFieldTooltip>
        <input
          ref={importInputRef}
          type="file"
          accept=".csv,.tsv,.tbx,.lift,.xml"
          className="hidden"
          disabled={!canWriteTermbase}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) handleImport(f)
            e.target.value = ""
          }}
        />
        <DisabledFieldTooltip disabled={!canWriteTermbase} tooltip={termbaseWriteDenial}>
          <Button
            variant="outline"
            size="sm"
            disabled={!canWriteTermbase}
            onClick={() => importInputRef.current?.click()}
          >
            <Upload data-icon="inline-start" /> {t("nav.workspaceActions.import")}
          </Button>
        </DisabledFieldTooltip>
        <DisabledFieldTooltip disabled={!canManage} tooltip={termbaseDenial}>
          <Button
            variant="outline"
            size="sm"
            disabled={!canManage}
            onClick={() => downloadBlob(exportConceptsCsv(visibleConcepts), "glossary.csv", "text/csv")}
          >
            <Download data-icon="inline-start" /> {t("terminology.editor.exportCsv")}
          </Button>
        </DisabledFieldTooltip>
        <DisabledFieldTooltip disabled={!canManage} tooltip={termbaseDenial}>
          <Button
            variant="outline"
            size="sm"
            disabled={!canManage}
            onClick={() => downloadBlob(exportConceptsTbx(visibleConcepts, project?.lanes), "glossary.tbx", "application/xml")}
          >
            <Download data-icon="inline-start" /> {t("terminology.editor.exportTbx")}
          </Button>
        </DisabledFieldTooltip>
        {/* AQU-1337: nothing to merge below two concepts */}
        {concepts.length >= 2 && (
          <DisabledFieldTooltip disabled={!canManage} tooltip={termbaseDenial}>
            <Button
              variant="outline"
              size="sm"
              disabled={!canManage}
              onClick={() => setMergeOpen(true)}
              data-testid="merge-duplicates-btn"
            >
              <Merge data-icon="inline-start" /> {t("terminology.page.mergeDuplicatesButton")}
            </Button>
          </DisabledFieldTooltip>
        )}
        <Button
          variant={view === "violations" ? "secondary" : "outline"}
          size="sm"
          aria-pressed={view === "violations"}
          onClick={() => {
            setView((current) => current === "violations" ? "glossary" : "violations")
          }}
        >
          <ShieldAlert data-icon="inline-start" />
          {view === "violations"
            ? t("terminology.editor.backToGlossary")
            : t("terminology.violations.title")}
        </Button>
        {/* i18n-exempt "glossary" is a view token, not copy */}
        {view === "glossary" && (
          <DisabledFieldTooltip disabled={!canAddTerm} tooltip={addTermDenial}>
            <Button
              size="sm"
              disabled={!canAddTerm}
              onClick={() => setAddOpen(true)}
              aria-label={t("terminology.editor.addTerm")}
            >
              <Plus data-icon="inline-start" />
              {t("terminology.editor.addTerm")}
            </Button>
          </DisabledFieldTooltip>
        )}
      </header>
      </LockedSection>
      {toolbarLocks.length > 0 && (
        <div data-testid="terminology-locked" className="flex flex-col gap-1 border-b px-4 py-2">
          {toolbarLocks.map((r) => (
            <LockedNote key={r} placement="section">{r}</LockedNote>
          ))}
        </div>
      )}

      <GlossaryAddTermDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        canManage={canManage}
        onAdd={handleAddTerm}
      />

      <TerminologyMergeDialog
        open={mergeOpen}
        onOpenChange={setMergeOpen}
        concepts={concepts}
        onMerge={handleMerge}
      />

      {error && (
        <div className="border-b bg-destructive/10 px-4 py-2 text-xs text-destructive">{error}</div>
      )}
      {importNotice && !error && (
        <div role="status" data-testid="term-import-notice" className="border-b bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
          {importNotice}
        </div>
      )}

      {/* AQU-1340: a refresh that failed OVER a termbase we already hold. The
          last good terms stay on screen (the hook preserves them) and this is
          non-blocking — writes are still safe against a known termbase. */}
      {termbaseStale && (
        <div
          role="status"
          data-testid="concepts-refresh-stale"
          className="flex items-center justify-between gap-2 border-b bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-300"
        >
          <span>{t("terminology.editor.refreshFailedNotice")}</span>
          <Button variant="ghost" size="sm" onClick={() => void retryConcepts?.()}>
            {t("common.retry")}
          </Button>
        </div>
      )}

      {view === "violations" ? (
        <main className="flex-1 overflow-y-auto p-4">
          {violations.isLoading ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {t("terminology.editor.checkingTerminology")}
            </p>
          ) : violations.error ? (
            <p className="py-10 text-center text-sm text-destructive">{violations.error}</p>
          ) : (
            <TerminologyViolationsInbox
              concepts={visibleConcepts}
              rows={violations.rows}
              truncated={violations.truncated || !violations.scanComplete}
              termMatching={project?.termMatching}
              // AQU-663: lets a row name the file the infringing cell is in.
              files={projectFiles}
              onJumpToCell={({ cellId, fileId }) => {
                // `&flash=1` (AQU-1278) because the row named a specific cell
                // by its ref — a scroll with nothing marking the landed row is
                // indistinguishable from a link that did nothing. A named lane
                // is part of the link so the editor opens on the lane the
                // violation was found in. `''` is already the default.
                navigate(`/project/${id}/editor/file/${encodeURIComponent(fileId)}?cellId=${encodeURIComponent(cellId)}&flash=1${activeLane ? `&lane=${encodeURIComponent(activeLane)}` : ""}`)
              }}
            />
          )}
        </main>
      ) : (
        <>
      {/* Column headers */}
      <div className="flex items-center gap-3 border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
        <span className="w-4" />
        <span className="flex-1">{t("editor.column.source")}</span>
        <span className="flex-1">{t("terminology.editor.renderingLabel")}</span>
        <span className="w-16" />
      </div>

      <main className="flex-1 overflow-y-auto">
        {/* Suggested (pending) rows */}
        {suggested.map((c) => (
          <GlossaryRow
            key={c.id}
            concept={c}
            canManage={canManage}
            onEditSource={onEditSource}
            onEditPrimary={onEditPrimary}
            onEditRenderings={onEditRenderings}
            onEditNotes={onEditNotes}
            onOpenDetails={handleOpenDetails}
            onArchive={onArchive}
            onRestore={onRestore}
            onAccept={onAccept}
            onDismiss={onDismiss}
          />
        ))}

        {/* Active rows */}
        {drawnActive.map((c) => (
          <GlossaryRow
            key={c.id}
            concept={c}
            canManage={canManage}
            onEditSource={onEditSource}
            onEditPrimary={onEditPrimary}
            onEditRenderings={onEditRenderings}
            onEditNotes={onEditNotes}
            onOpenDetails={handleOpenDetails}
            onArchive={onArchive}
            onRestore={onRestore}
            onAccept={onAccept}
            onDismiss={onDismiss}
          />
        ))}

        {active.length === 0 && suggested.length === 0 && (
          // AQU-1340: "No terms yet" is claimed ONLY when the read succeeded
          // and came back empty. A failed or in-flight read says so instead.
          termbaseUnknown ? (
            <div
              role="alert"
              data-testid="concepts-read-error"
              className="flex flex-col items-center gap-3 px-4 py-10 text-center"
            >
              <p className="text-sm font-medium">{t("terminology.editor.loadFailedTitle")}</p>
              <p className="max-w-md text-sm text-muted-foreground">
                {t("terminology.editor.loadFailedDetail")}
              </p>
              {/* The raw reason is a server/network message, not UI copy — it
                  renders verbatim like the write-failure banner above. */}
              {conceptsError && (
                <p className="max-w-md text-xs text-muted-foreground">{conceptsError}</p>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => void retryConcepts?.()}
                data-testid="concepts-read-retry"
              >
                {t("common.retry")}
              </Button>
            </div>
          ) : termbasePending ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground" role="status">
              {t("terminology.editor.loadingGlossary")}
            </p>
          ) : (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">
              {t("terminology.editor.noTermsYet")}
            </p>
          )
        )}

        {/* Archived toggle + rows */}
        {archived.length > 0 && (
          <div className="border-t">
            <button
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-xs text-muted-foreground hover:bg-muted/40"
              onClick={() => setShowArchived((v) => !v)}
            >
              {showArchived ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4 rtl:-scale-x-100" />}
              {showArchived
                ? t("terminology.editor.hideArchived")
                : t("terminology.editor.showArchived", { count: archived.length })}
            </button>
            {showArchived &&
              archived.map((c) => (
                <GlossaryRow
                  key={c.id}
                  concept={c}
                  canManage={canManage}
                  onEditSource={onEditSource}
                  onEditPrimary={onEditPrimary}
                  onEditRenderings={onEditRenderings}
                  onEditNotes={onEditNotes}
                  onOpenDetails={handleOpenDetails}
                  onArchive={onArchive}
                  onRestore={onRestore}
                  onAccept={onAccept}
                  onDismiss={onDismiss}
                />
              ))}
          </div>
        )}
      </main>
        </>
      )}
    </div>
  )
}
