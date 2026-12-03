import { memo, useCallback, useRef, useState } from "react"
import { AlertTriangle, FolderOpen, Users } from "lucide-react"
import { useProjectsMembersMatrix } from "@/hooks/useProjectsMembersMatrix"
import { useOrg } from "@/hooks/useOrg"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { ROLE } from "@/lib/frontier/roles"
import { RoleLabel } from "@/components/RoleLabel"
import { UsernameWithAvatar } from "@/components/UsernameWithAvatar"
import { MembersMatrixCellEditor, MembersMatrixCellPopoverProvider } from "./MembersMatrixCellEditor"
import { MemberAccessDrillDown } from "./MemberAccessDrillDown"
import { AccessModelLegend } from "./AccessModelLegend"
import { MemberLaneScopeEditor, MemberLaneScopeEditorProvider } from "./MemberLaneScopeEditor"
import { AppTooltip } from "@/components/ui/tooltip"
import { InfoNote, NoteOnClick } from "@/components/ui/info-note"
import { Spinner } from "@/components/ui/spinner"
import { EmptyState } from "@/components/ui/empty"
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  fetchMemberScopeView,
  laneScopeLabel,
  type MemberScope,
  type MemberScopeView,
} from "@/lib/sync/member-scopes"
import type { MatrixMember, MatrixCell } from "@/hooks/useProjectsMembersMatrix"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"
import { useI18n } from "@/lib/i18n/I18nProvider"

/** projectId → scopes, for one member. */
// AQU-1607: per project, the member's scopes AND the lane names their lane
// ids stand for — a chip would otherwise print a lane id.
type MemberScopeMap = Map<string, MemberScopeView>

/**
 * Members × projects scan view, with inline cell editing.
 *
 * Click any cell to open a popover:
 *   - Empty cell → the one RoleDialog (AQU-2289); saving POSTs /members for
 *     that project. Adds the user as a project_external if they aren't an
 *     org member, or as an override on top of their org role if they are.
 *   - Override cell → Change role (the RoleDialog) + Remove button.
 *   - Org-inherited cell → "Set a role for this project…" (the RoleDialog),
 *     an override that supersedes the org grant for this project only.
 *   - Creator / GitLab cell → read-only with explanation of where to
 *     actually edit it (those grants live elsewhere).
 *
 * Refresh after every successful mutation re-fetches the matrix so the
 * cell color and source label update to match the new state.
 *
 * The cell color encodes role tier so the eye can scan without reading text:
 *   - viewer (100)         → muted gray
 *   - commenter (200)      → blue
 *   - reviewer (300)       → indigo
 *   - contributor (400)    → green
 *   - project_lead (500)   → amber
 *   - maintainer (600)     → orange
 *   - owner (700)          → primary
 *   - empty                → no fill
 *
 * Concentration risk: if a project has exactly one Owner, the column header
 * gets a warning indicator. A click on it gives the rationale ("sole Owner —
 * losing this person locks the project").
 */
interface SelectedMember { userId: number; username: string }

export function MembersMatrixView() {
  const { t } = useI18n()
  const { matrix, isLoading, error, refresh } = useProjectsMembersMatrix()
  const { state: orgState } = useOrg()
  const orgId = orgState.kind === "success" ? orgState.org?.id ?? null : null
  const { session } = useFrontierSession()
  const jwt = session?.jwt ?? null
  const [selectedMember, setSelectedMember] = useState<SelectedMember | null>(null)
  const [legendOpen, setLegendOpen] = useState(false)

  // AQU-538 §3.4: lane-scope chips per cell. A full per-cell fetch (members ×
  // projects) would be N×M requests on load — too chatty. Simplest correct
  // choice: fetch lazily per ROW (one member's scopes across every project
  // they're in, in parallel) on hover/focus, and cache the result so a
  // repeat hover is free. `loadedRef` guards against re-firing the batch
  // while it's in flight or after it's already landed; `scopesByMember`
  // triggers the re-render once results arrive.
  const [scopesByMember, setScopesByMember] = useState<Map<number, MemberScopeMap>>(new Map())
  const loadedRef = useRef<Set<number>>(new Set())

  const ensureScopesLoaded = useCallback(
    (userId: number, projectIds: string[]) => {
      if (!jwt || loadedRef.current.has(userId)) return
      loadedRef.current.add(userId)
      void Promise.all(
        projectIds.map(
          async (pid) =>
            [
              pid,
              (await fetchMemberScopeView(jwt, pid, userId)) ?? { scopes: [], laneNames: {} },
            ] as const,
        ),
      ).then((entries) => {
        setScopesByMember((prev) => {
          const next = new Map(prev)
          next.set(userId, new Map(entries))
          return next
        })
      })
    },
    [jwt],
  )

  const handleScopesSaved = useCallback((
    userId: number,
    projectId: string,
    saved: MemberScope[],
    laneNames: Record<string, string>,
  ) => {
    setScopesByMember((prev) => {
      const next = new Map(prev)
      const perProject = new Map(next.get(userId) ?? [])
      // AQU-1607: the save's own lane names win — a lane granted by this save
      // is absent from the names loaded on hover, so reusing those printed
      // the lane's id in the chip.
      perProject.set(projectId, {
        scopes: saved,
        laneNames: { ...(perProject.get(projectId)?.laneNames ?? {}), ...laneNames },
      })
      next.set(userId, perProject)
      return next
    })
  }, [])

  if (isLoading && !matrix) {
    return (
      <div className="flex items-center justify-center py-12 text-muted-foreground">
        <Spinner className="me-2" />
        <span className="text-sm">{t("org.membersMatrixView.buildingMatrix")}</span>
      </div>
    )
  }

  if (error) {
    return (
      <p className="text-xs text-destructive">{error}</p>
    )
  }

  if (!matrix || matrix.members.length === 0 || matrix.projects.length === 0) {
    const noProjects = matrix?.projects.length === 0
    const Icon = noProjects ? FolderOpen : Users
    return (
      <EmptyState
        variant="inline"
        className="bg-muted/30 py-8"
        icon={Icon}
        title={noProjects ? "No projects yet" : "No members beyond yourself"}
        description={
          noProjects
            ? "Once you create or sync a project, this view will populate."
            : "Invite someone from the Roster tab to start."
        }
      />
    )
  }

  return (
    <div className="flex gap-0 overflow-hidden rounded-md border bg-background">
      <div className="flex-1 overflow-x-auto">
        {/* Access model legend — collapsible, rendered above the table */}
        <AccessModelLegend open={legendOpen} onToggle={() => setLegendOpen((v) => !v)} />
        {/* AQU-2655: one role popover and one scope editor for the whole
            matrix; each cell holds only their triggers. */}
        <MembersMatrixCellPopoverProvider>
        <MemberLaneScopeEditorProvider>
        <Table className="min-w-full">
          <TableHeader>
            <TableRow>
              <TableHead
                scope="col"
                className="sticky start-0 z-10 border-e bg-background"
              >
                <div className="flex items-center gap-1">
                  <span>{t("org.membersMatrixView.memberColumnHeader")}</span>
                  {/* On-demand model explainer. AQU-2260: it opens on click,
                      in a note anchored to the (i), never on hover. */}
                  <InfoNote label={t("org.membersMatrixView.howAccessResolvedAriaLabel")}>
                    {t("org.membersMatrixView.accessResolutionExplanation")}
                  </InfoNote>
                </div>
              </TableHead>
              {matrix.projects.map((p) => (
                <ProjectHeaderCell
                  key={p.id}
                  project={p}
                  ownerCount={matrix.ownerCountByProject.get(p.id) ?? 0}
                />
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {matrix.members.map((m) => (
              <MatrixRow
                key={m.userId}
                member={m}
                projects={matrix.projects}
                memberCells={matrix.cells.get(m.userId)}
                onMutated={refresh}
                isSelected={selectedMember?.userId === m.userId}
                onSelectMember={setSelectedMember}
                jwt={jwt}
                memberScopes={scopesByMember.get(m.userId)}
                onHoverRow={ensureScopesLoaded}
                onScopesSaved={handleScopesSaved}
              />
            ))}
          </TableBody>
        </Table>
        </MemberLaneScopeEditorProvider>
        </MembersMatrixCellPopoverProvider>
      </div>

      {/* Per-member drill-down panel — shown when a member row is selected */}
      {selectedMember && orgId != null && (
        <div className="w-72 shrink-0 border-s">
          <MemberAccessDrillDown
            orgId={orgId}
            userId={selectedMember.userId}
            username={selectedMember.username}
            onClose={() => setSelectedMember(null)}
          />
        </div>
      )}
    </div>
  )
}

function ProjectHeaderCell({
  project,
  ownerCount,
}: {
  project: CloudProjectSummary
  ownerCount: number
}) {
  const { t } = useI18n()
  const concentrationRisk = ownerCount === 1
  return (
    <TableHead
      scope="col"
      className="border-s align-bottom"
      style={{ minWidth: "9rem", maxWidth: "14rem" }}
    >
      <div className="flex items-center gap-1">
        <AppTooltip content={project.name}>
          <span className="truncate">{project.name}</span>
        </AppTooltip>
        {concentrationRisk && (
          <NoteOnClick
            note={t("org.membersMatrixView.soleOwnerWarning")}
            label={t("org.membersMatrixView.soleOwnerWarning")}
            className="shrink-0 text-amber-600 dark:text-amber-400"
          >
            <AlertTriangle aria-hidden />
          </NoteOnClick>
        )}
      </div>
      <div className="mt-0.5">
        {project.role?.name ? <RoleLabel name={project.role.name} /> : ""}
      </div>
    </TableHead>
  )
}

// memo: re-renders only when this member's own cell map or the project list
// changes. With N members × M projects, avoiding re-render of all N rows when
// only one cell mutates is the critical win.
const MatrixRow = memo(function MatrixRow({
  member,
  projects,
  memberCells,
  onMutated,
  isSelected,
  onSelectMember,
  jwt,
  memberScopes,
  onHoverRow,
  onScopesSaved,
}: {
  member: MatrixMember
  projects: CloudProjectSummary[]
  memberCells: Map<string, MatrixCell> | undefined
  onMutated: () => Promise<void>
  isSelected: boolean
  onSelectMember: (m: { userId: number; username: string } | null) => void
  /** AQU-538 §3.4 lane-scope chips — see MembersMatrixView's doc comment for
   * the lazy-per-row-hover fetch strategy. */
  jwt: string | null
  memberScopes: MemberScopeMap | undefined
  onHoverRow: (userId: number, projectIds: string[]) => void
  onScopesSaved: (
    userId: number,
    projectId: string,
    saved: MemberScope[],
    laneNames: Record<string, string>,
  ) => void
}) {
  const { t } = useI18n()
  function handleMemberClick() {
    onSelectMember(isSelected ? null : { userId: member.userId, username: member.username })
  }

  function handleRowHover() {
    if (!memberCells) return
    onHoverRow(member.userId, [...memberCells.keys()])
  }

  return (
    <TableRow onMouseEnter={handleRowHover} onFocus={handleRowHover}>
      <TableHead
        scope="row"
        className="sticky start-0 z-10 border-e bg-background font-normal"
      >
        <button
          onClick={handleMemberClick}
          className={[
            "-mx-1 rounded px-1 text-sm hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            isSelected ? "font-semibold text-primary" : "",
          ].join(" ")}
        >
          <UsernameWithAvatar
            userId={member.userId}
            username={member.username}
            nameClassName={isSelected ? "font-semibold text-primary" : undefined}
          />
        </button>
        {member.isOrgInherited && (
          <NoteOnClick
            note={t("org.membersMatrixView.orgInheritedTooltip")}
            className="ms-1.5 align-middle"
          >
            <span className="rounded bg-muted px-1 py-0.5 text-[9px] text-muted-foreground">
              org-wide
            </span>
          </NoteOnClick>
        )}
      </TableHead>
      {projects.map((p) => {
        const cell = memberCells?.get(p.id)
        const palette = cell ? colorForRole(cell.role.level) : ""
        const { badge: sourceBadge } = cell
          ? sourceInfo(cell.role.source)
          : { badge: "" }
        const scopesForCell = memberScopes?.get(p.id)
        return (
            <MembersMatrixCellEditor
            key={p.id}
            cell={cell}
            userId={member.userId}
            username={member.username}
            projectId={p.id}
            projectName={p.name}
            // AQU-2289: the caller's own role on this column's project caps
            // what the role dialog offers.
            callerLevel={p.role?.level ?? null}
            grantLanes={cell ? grantLanesForCell(scopesForCell) : "all"}
            onMutated={onMutated}
            cellClassName={palette}
            sourceBadge={sourceBadge}
            secondarySources={cell?.secondarySources}
            footer={
              cell && jwt ? (
                <MemberLaneScopeEditor
                  jwt={jwt}
                  projectId={p.id}
                  userId={member.userId}
                  username={member.username}
                  onSaved={(saved, laneNames) => onScopesSaved(member.userId, p.id, saved, laneNames)}
                  trigger={
                    <LaneScopeChips
                      scopes={scopesForCell?.scopes}
                      laneNames={scopesForCell?.laneNames}
                    />
                  }
                />
              ) : null
            }
          />
        )
      })}
    </TableRow>
  )
})

/** Lane labels for the grant sentence. Unknown until the row-hover fetch lands. */
function grantLanesForCell(
  view: { scopes: MemberScope[]; laneNames: Record<string, string> } | undefined,
): "all" | "unknown" | string[] {
  if (!view) return "unknown"
  const lanes = view.scopes.filter((scope) => scope.kind === "lane")
  if (lanes.length === 0) return "all"
  return lanes.map((scope) => laneScopeLabel(scope.value, view.laneNames) || "default")
}

/**
 * Compact chip row for a member's lane/file scopes on one project. Empty
 * array (or a project the row-hover fetch hasn't resolved yet) renders a
 * plain "scopes" affordance so there's still something to click.
 */
function LaneScopeChips({
  scopes,
  laneNames,
}: {
  scopes: MemberScope[] | undefined
  /** AQU-1607: lane id → lane name, so a chip reads as a lane, not an id. */
  laneNames: Record<string, string> | undefined
}) {
  const laneScopes = (scopes ?? []).filter((s) => s.kind === "lane")
  const fileScopes = (scopes ?? []).filter((s) => s.kind === "file")

  if (!scopes || scopes.length === 0) {
    // AQU-2355: no "unscoped" label — no lane scope no longer means every
    // lane, forever. The affordance just opens the scope editor.
    return <span>scopes</span>
  }

  return (
    <span className="flex flex-wrap gap-0.5">
      {laneScopes.map((s) => (
        <span
          key={`lane:${s.value}`}
          className="rounded bg-indigo-500/15 px-1 text-indigo-700 dark:text-indigo-300"
        >
          {laneScopeLabel(s.value, laneNames) || "default"}
        </span>
      ))}
      {fileScopes.map((s) => (
        <span
          key={`file:${s.value}`}
          className="rounded bg-purple-500/15 px-1 text-purple-700 dark:text-purple-300"
        >
          {s.value}
        </span>
      ))}
    </span>
  )
}

/** Color tier for the cell. Designed to read at a glance without legend. */
function colorForRole(level: number): string {
  if (level >= ROLE.OWNER) return "bg-primary/15 text-primary"
  if (level >= ROLE.MAINTAINER) return "bg-orange-500/15 text-orange-700 dark:text-orange-300"
  if (level >= ROLE.PROJECT_LEAD) return "bg-amber-500/15 text-amber-700 dark:text-amber-300"
  if (level >= ROLE.CONTRIBUTOR) return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
  if (level >= ROLE.REVIEWER) return "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
  if (level >= ROLE.COMMENTER) return "bg-blue-500/15 text-blue-700 dark:text-blue-300"
  return "bg-muted/40 text-muted-foreground"
}

/**
 * Maps a raw source string to the canonical grant-path vocabulary.
 * Returns { label, badge } where label is the display name and badge
 * is the 1-char code used in the source-badge (D/G/O/C).
 */
export function sourceInfo(source: string): { label: string; badge: string } {
  switch (source) {
    case "override": return { label: "direct", badge: "D" }
    case "group":    return { label: "via group", badge: "G" }
    case "org":      return { label: "org-wide", badge: "O" }
    case "creator":  return { label: "creator", badge: "C" }
    default:         return { label: "", badge: "" }
  }
}
