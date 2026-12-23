/**
 * useOrgEgressData — org-wide file inventory for the Data egress page.
 *
 * Two requests cover the whole surface: the accessible-projects list (one row
 * per file, with per-file cell counts) and the org portfolio (per-project lane
 * rollups, audio presence, recorded time). The projects list is required — a
 * failure there is a hard error with retry. The portfolio is enrichment only:
 * when it fails, lane/audio/last-edit columns degrade and
 * `portfolioUnavailable` lets the page say so.
 *
 * Plain useState + race-guarded useEffect per AD-3 — no React Query.
 */

import { useCallback, useEffect, useState } from "react"
import { fetchAccessibleProjectsResult, type CloudProjectSummary } from "@/lib/sync/cloud-projects"
import { notifySessionExpiredIfCurrent } from "@/lib/frontier/session-expiry"
import {
  getPortfolio,
  portfolioMainTargetLabel,
  portfolioSourceLabel,
  portfolioTargetLabel,
  type PortfolioLane,
  type PortfolioProject,
} from "@/lib/frontier/portfolio"
import { displayLanes } from "@/components/org/project-lanes"
import { hasAudioCueFile, isHiddenTimelineFile } from "@/lib/parsers/types"
import type { EgressFileRef, EgressProjectSelection } from "@/lib/egress/types"

export interface EgressFileRow {
  fileId: string
  fileName: string
  fileType: string
  /** AQU-2488: how the file plays (see `EgressFileRef`). */
  timingMode?: "dubbing" | "audioFirst" | null
  coreMediaUrl?: string | null
  /** AQU-2488, and AQU-2664 re-check S5: the file's track deltas, for its
   *  tracks and their volumes. */
  trackOverrides?: EgressFileRef["trackOverrides"]
  /** AQU-2488 (second review, Nov 9): see `EgressFileRef.hasAudioCues`. */
  hasAudioCues?: boolean
  projectId: string
  projectName: string
  cellCount: number
  sourceLanguage: string
  targetLanguage: string
  /** The project's lane rollups in display order ('' default lane first). */
  lanes: PortfolioLane[]
  /** Project-level audio presence — the list endpoint has no per-file signal. */
  hasAudio: boolean
  /** The project's most recent edit (portfolio; null when unavailable). */
  lastEditAt: number | null
}

export interface EgressLaneOption {
  /** Lane code; '' is the project-default lane. */
  lane: string
  label: string
}

/** Per-project fields needed to build EgressProjectSelection[] + estimates. */
export interface EgressProjectMeta {
  projectId: string
  projectName: string
  sourceLanguage: string
  targetLanguage: string
  /** Portfolio recorded-audio total, for the options-panel estimate line. */
  recordedMs: number
  /** The languages this project has; absent when the portfolio did not say. */
  lanes?: string[]
}

export interface OrgEgressData {
  rows: EgressFileRow[]
  laneOptions: EgressLaneOption[]
  projectMeta: Map<string, EgressProjectMeta>
  /** True when the portfolio fetch failed — lane/audio columns are degraded. */
  portfolioUnavailable: boolean
  loading: boolean
  error: string | null
  retry: () => void
}

/** A project with no portfolio entry still exports its default lane. */
const FALLBACK_DEFAULT_LANE: PortfolioLane = Object.freeze({
  lane: "",
  totalCells: 0,
  filledCells: 0,
  validatedCells: 0,
  lastEditAt: null,
})

/**
 * The languages the export can write: one per tag any project really has, by
 * name. '' is offered only where a project still keeps its language there (or
 * the portfolio could not say): exported from a project without one, it writes
 * files with no translation in them.
 */
export function buildLaneOptions(
  projects: readonly CloudProjectSummary[],
  portfolioById: ReadonlyMap<string, PortfolioProject>,
): EgressLaneOption[] {
  const named = new Map<string, string>()
  const defaultLabels = new Set<string>()
  let hasDefault = false
  for (const p of projects) {
    const pf = portfolioById.get(p.id)
    for (const l of pf ? displayLanes(pf) : [FALLBACK_DEFAULT_LANE]) {
      if (l.lane === "") {
        hasDefault = true
        const t = l.name?.trim() || (pf ? portfolioTargetLabel(pf) : "") || ""
        if (t) defaultLabels.add(t)
      } else if (!named.has(l.lane)) {
        named.set(l.lane, l.name?.trim() || l.lane)
      }
    }
  }
  // Its label is the org's target language when every project agrees on one;
  // "Default" when mixed or unknown (a lane-code label would misattribute one
  // project's language to all of them).
  const defaultLabel = defaultLabels.size === 1 ? [...defaultLabels][0] : "Default"
  return [
    ...(hasDefault ? [{ lane: "", label: defaultLabel }] : []),
    ...[...named]
      .map(([lane, label]) => ({ lane, label }))
      .sort((x, y) => x.label.localeCompare(y.label)),
  ]
}

/**
 * The Data egress table and each project's meta, from the accessible-projects
 * list (`/api/v2/projects`) and the portfolio. Pure: the hook's half that
 * needs no network.
 */
export function egressInventoryOf(
  projects: readonly CloudProjectSummary[],
  portfolioById: ReadonlyMap<string, PortfolioProject>,
): { rows: EgressFileRow[]; projectMeta: Map<string, EgressProjectMeta> } {
  const rows: EgressFileRow[] = []
  const projectMeta = new Map<string, EgressProjectMeta>()
  for (const p of projects) {
    const pf = portfolioById.get(p.id)
    const sourceLanguage = pf ? portfolioSourceLabel(pf) ?? "" : ""
    // AQU-1977: the project's main target language, not only its '' lane's.
    const targetLanguage = pf ? portfolioMainTargetLabel(pf) ?? "" : ""
    const lanes = pf ? displayLanes(pf) : [FALLBACK_DEFAULT_LANE]
    projectMeta.set(p.id, {
      projectId: p.id,
      projectName: p.name,
      sourceLanguage,
      targetLanguage,
      recordedMs: pf?.recordedMs ?? 0,
      ...(pf ? { lanes: lanes.map((l) => l.lane) } : {}),
    })
    for (const f of p.files ?? []) {
      // AQU-1566: a cue sheet or a caption track's content is timeline data,
      // not a file of the project. The files listing the export checks the
      // selection against no longer returns them, so offering one here
      // would only report it as missing.
      if (isHiddenTimelineFile({ role: f.role ?? undefined })) continue
      rows.push({
        fileId: f.id,
        fileName: f.name,
        fileType: f.type,
        timingMode: f.timingMode ?? null,
        coreMediaUrl: f.coreMediaUrl ?? null,
        trackOverrides: f.trackOverrides ?? null,
        // AQU-2488 (second review, Nov 9): read here, off the projects list,
        // where the workspace reads it — the cue files themselves are left
        // out of the table just above, and the files listing never sends them.
        hasAudioCues: hasAudioCueFile(p.files, f.id),
        projectId: p.id,
        projectName: p.name,
        cellCount: f.cellCount,
        // AQU-1596: the project's (lane-sourced) languages, never the file's
        // own declared claim — an egress row that named a different language
        // from its project's is exactly the disagreement this ticket removes.
        sourceLanguage,
        targetLanguage,
        lanes,
        hasAudio: (pf?.audioCells ?? 0) > 0,
        lastEditAt: pf?.lastEditAt ?? null,
      })
    }
  }
  return { rows, projectMeta }
}

/** The table's rows alone (`egressInventoryOf`). */
export function egressRowsOf(
  projects: readonly CloudProjectSummary[],
  portfolioById: ReadonlyMap<string, PortfolioProject>,
): EgressFileRow[] {
  return egressInventoryOf(projects, portfolioById).rows
}

/** The ticked rows, by project, as the export takes them. */
export function egressSelections(
  rows: readonly EgressFileRow[],
  selected: ReadonlySet<string>,
  projectMeta: ReadonlyMap<string, EgressProjectMeta>,
): EgressProjectSelection[] {
  const byProject = new Map<string, EgressProjectSelection>()
  for (const row of rows) {
    if (!selected.has(row.fileId)) continue
    let sel = byProject.get(row.projectId)
    if (!sel) {
      const meta = projectMeta.get(row.projectId)
      sel = {
        projectId: row.projectId,
        projectName: meta?.projectName ?? row.projectName,
        sourceLanguage: meta?.sourceLanguage ?? "",
        targetLanguage: meta?.targetLanguage ?? "",
        ...(meta?.lanes ? { lanes: meta.lanes } : {}),
        files: [],
      }
      byProject.set(row.projectId, sel)
    }
    sel.files.push({
      id: row.fileId, name: row.fileName, type: row.fileType,
      // AQU-2488: an export is what Play plays, so each file's audio is
      // written in its own Timing choice, with its own tracks.
      timingMode: row.timingMode ?? null, coreMediaUrl: row.coreMediaUrl ?? null, trackOverrides: row.trackOverrides ?? null,
      hasAudioCues: row.hasAudioCues === true,
    })
  }
  return [...byProject.values()]
}

const EMPTY: Omit<OrgEgressData, "loading" | "error" | "retry"> = {
  rows: [],
  laneOptions: [],
  projectMeta: new Map(),
  portfolioUnavailable: false,
}

export function useOrgEgressData(jwt: string | null, orgId: number | null): OrgEgressData {
  const [data, setData] = useState(EMPTY)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  useEffect(() => {
    if (!jwt || orgId == null) {
      setData(EMPTY)
      setLoading(false)
      setError(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    void (async () => {
      const [projectsRes, portfolioRes] = await Promise.all([
        fetchAccessibleProjectsResult(jwt, orgId),
        // Portfolio is enrichment — swallow its failure into a degraded state.
        getPortfolio(jwt, orgId).then(
          (projects) => ({ ok: true as const, projects }),
          () => ({ ok: false as const }),
        ),
      ])
      if (cancelled) return
      if (!projectsRes.ok) {
        if (projectsRes.reason === "unauthenticated") void notifySessionExpiredIfCurrent(jwt)
        setError(
          projectsRes.reason === "forbidden"
            ? "You don't have access to this organization's projects."
            : "Couldn't load the organization's files. Check your connection and retry.",
        )
        setLoading(false)
        return
      }
      const portfolioById = new Map<string, PortfolioProject>(
        portfolioRes.ok ? portfolioRes.projects.map((p) => [p.id, p]) : [],
      )
      const { rows, projectMeta } = egressInventoryOf(projectsRes.projects, portfolioById)
      setData({
        rows,
        laneOptions: buildLaneOptions(projectsRes.projects, portfolioById),
        projectMeta,
        portfolioUnavailable: !portfolioRes.ok,
      })
      setLoading(false)
    })()
    return () => { cancelled = true }
  }, [jwt, orgId, attempt])

  return { ...data, loading, error, retry }
}
