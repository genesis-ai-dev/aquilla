/**
 * Self-contained data owner for the Living Memory → Checks pane (AQU-2342).
 *
 * Rules used to render inside the workspace overlay (`/project/:id/rules`).
 * The settings pane owns its own data (project, rules, org rules, cells) so
 * it does not depend on the editor shell staying mounted.
 */
import { useCallback, useMemo, useState, type ReactNode } from "react"
import { useActiveOrgOptional } from "@/context/OrgContext"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useConcepts } from "@/hooks/useConcepts"
import { useSubscribedConcepts } from "@/hooks/useSubscribedConcepts"
import { useOrgSettings } from "@/hooks/useOrgSettings"
import { useProject } from "@/hooks/useProject"
import { useProjectCells } from "@/hooks/useProjectCells"
import { useRules } from "@/hooks/useRules"
import { useProjectInfractions } from "@/hooks/useProjectInfractions"
import { withBuiltinOverrides } from "@/lib/lqa/builtin-resolver"
import { laneCheckOverrides, laneOrthography, lanePunctuation } from "@/lib/lqa/lane-builtin-checks"
import { buildFileScopedTokenFetcher } from "@/lib/sync/cqrs-bridge"
import { LoadingPanel } from "@/components/ui/loading-overlay"
import { RulesSurface } from "@/components/RulesSurface"
import { useT } from "@/lib/i18n/I18nProvider"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { UseProjectSettings } from "@/hooks/useProjectSettings"
import type { StyleChecksBinding } from "@/components/living-memory/StyleChecks"
import { readinessFromDecisions } from "../../../db/shared/bible-checks/agreed-names"
import { readProjectFacts } from "../../../db/shared/project-facts"

interface RulesSettingsSectionProps {
  projectId: string
  project?: ProjectRecord | null
  refreshProject?: () => void
  patchSettings?: UseProjectSettings["patch"]
  roleLevel?: number | null
  activeLane?: string
  onActiveLaneChange?: (lane: string) => void
  /** The page above owns the lane choice (Living Memory's header switcher):
   *  the lane-scope box names the lane instead of offering its own picker. */
  laneChosenAbove?: boolean
  /** AQU-2342: style rules as rows of the one Checks list. */
  style?: StyleChecksBinding
  /** Data the checks read, shown under the list. */
  checkData?: ReactNode
}

export function RulesSettingsSection({
  projectId,
  project: parentProject,
  refreshProject,
  patchSettings: parentPatchSettings,
  roleLevel: parentRoleLevel,
  activeLane,
  onActiveLaneChange,
  laneChosenAbove,
  style,
  checkData,
}: RulesSettingsSectionProps) {
  const t = useT()
  const [editingRuleId, setEditingRuleId] = useState<string | "new" | null>(null)
  const ownedProject = useProject(projectId, {
    initialProject: parentProject,
    enabled: parentProject == null,
    includeSettings: parentPatchSettings == null,
  })
  const project = parentProject ?? ownedProject.project
  const loading = parentProject == null && ownedProject.loading
  const refresh = refreshProject ?? ownedProject.refresh
  const patchSettings = parentPatchSettings ?? ownedProject.patchSettings
  const roleLevel = parentRoleLevel ?? ownedProject.roleLevel
  const { session } = useFrontierSession()
  const orgCtx = useActiveOrgOptional()

  const projectOrg = useMemo(() => {
    if (project?.orgId == null) return orgCtx?.activeOrg ?? null
    if (orgCtx?.activeOrg?.id === project.orgId) return orgCtx.activeOrg
    return orgCtx?.orgs.find((org) => org.id === project.orgId) ?? null
  }, [orgCtx?.activeOrg, orgCtx?.orgs, project?.orgId])

  const {
    orgRules,
    promotionRequests,
    canEdit: canEditOrgSettings,
    canRequestPromotion,
    requestPromotion,
    patch: patchOrgSettings,
    version: orgSettingsVersion,
  } = useOrgSettings(
    project?.orgId ?? projectOrg?.id,
    projectOrg?.role?.level ?? null,
    roleLevel ?? project?.syncRole?.level ?? null,
  )

  const jwt = session?.jwt
  const projectFiles = useMemo(
    () => (project?.files ?? []).map((file) => ({ id: file.id, name: file.name, type: file.type })),
    [project?.files],
  )
  const getToken = useCallback((fileId: string): Promise<string | null> => {
    if (!jwt) return Promise.resolve(null)
    return buildFileScopedTokenFetcher(() => jwt, projectId)(fileId)
  }, [jwt, projectId])

  // AQU-1006 follow-up: concepts come from the sync-worker projection, not the
  // retired `project.terminology` settings key. Without this, `rules` below
  // would silently omit every terminology rule and this surface would show a
  // rules list that disagrees with what the editor actually enforces.
  //
  // NOTE the ordering: `getToken` is declared ABOVE `useRules` now, where it
  // used to sit below. useConcepts needs it, and useRules needs useConcepts.
  // AQU-1340: `error` is read too. Dropping it left this list quietly short of
  // every terminology rule whenever the concepts read failed — the exact
  // disagreement with the editor the comment above warns about, with no hint
  // on screen that anything was missing.
  const { concepts: localConcepts, error: conceptsError } = useConcepts({
    projectId,
    getToken,
    tokenReady: !!jwt,
  })
  // AQU-1721: the editor applies the subscribed termbases too, so the rules
  // evaluated here include them, and a failed read gets the same notice.
  const { concepts: subscribedConcepts, error: subscribedConceptsError } = useSubscribedConcepts(projectId)

  const { rules, userRules, builtinRules, checkOverrides, addRule, updateRule, deleteRule, setBuiltinOverride } = useRules(
    project ?? null,
    refresh,
    patchSettings as Parameters<typeof useRules>[2],
    orgRules,
    subscribedConcepts,
    undefined,
    localConcepts,
  )

  // The corpus must be read in the lane the page is viewing: an omitted lane
  // selects the legacy default lane, which is empty for a project translated
  // into a named lane — "Suggest from edits" then mines nothing.
  const { files, isLoading: cellsLoading, error: cellsError } = useProjectCells({
    projectId,
    projectFiles,
    getToken,
    enabled: Boolean(jwt) && Boolean(project),
    lane: activeLane ?? "",
  })

  const cells = useMemo(() => files.flatMap((file) => file.cells), [files])

  // AQU-1699: the Bible data checks that need decisions or terminology say so while they have none.
  const projectFacts = project?.projectFacts
  const bibleReadiness = useMemo(
    () => readinessFromDecisions(readProjectFacts(projectFacts), localConcepts),
    [projectFacts, localConcepts],
  )

  // AQU-1906: the corpus above is read in the lane this page is viewing, so the
  // violation counts must use that lane's built-in resolution too — its own
  // on/off and severity overrides, and its punctuation conventions. `rules`
  // arrives project-wide (useRules is called with no lane so the management
  // list keeps every lane's user rules).
  const laneRules = useMemo(
    () =>
      withBuiltinOverrides(
        rules,
        laneCheckOverrides(project, activeLane ?? ""),
        lanePunctuation(project, activeLane ?? "").conventions,
        // AQU-2628: as on the Rules page — without the project's spelling
        // rules the old-orthography check would count zero here.
        undefined,
        undefined,
        laneOrthography(project),
      ),
    [rules, project, activeLane],
  )
  const enabledRules = useMemo(() => laneRules.filter((rule) => rule.enabled), [laneRules])
  // AQU-1864: the scan used to run right here, in a render-time memo — every
  // enabled rule over every cell of the project, synchronously. A full Bible
  // (~31k cells, ~20 rules) froze the page for seconds on open, and again on
  // every outbox change, because `useProjectCells` republishes the corpus each
  // time the outbox moves. The hook slices the same work across frames and
  // caches it per cell, so counts fill in progressively and a single edit
  // re-evaluates a single cell.
  const { infractions } = useProjectInfractions(cells, enabledRules)

  if (loading || !project) {
    return <LoadingPanel label={t("rules.loadingLabel")} />
  }

  return (
    <>
      {(conceptsError || subscribedConceptsError) && (
        <div
          role="alert"
          data-testid="rules-terminology-unavailable"
          className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-300"
        >
          {t("rules.terminologyUnavailableNotice")}
        </div>
      )}
      <RulesSurface
        project={project}
        projectId={projectId}
        userRules={userRules}
        builtinRules={builtinRules}
        addRule={addRule}
        updateRule={updateRule}
        deleteRule={deleteRule}
        setBuiltinOverride={setBuiltinOverride}
        checkOverrides={checkOverrides}
        infractions={infractions}
        cells={cells}
        cellsLoading={cellsLoading}
        cellsError={cellsError}
        completionSettings={project.completionSettings}
        orgRules={orgRules}
        canEditOrgRules={canEditOrgSettings}
        patchOrgSettings={patchOrgSettings}
        orgSettingsVersion={orgSettingsVersion}
        promotionRequests={promotionRequests}
        canRequestPromotion={canRequestPromotion}
        requestPromotion={requestPromotion}
        editingRuleId={editingRuleId}
        setEditingRuleId={setEditingRuleId}
        activeLane={activeLane}
        onActiveLaneChange={onActiveLaneChange}
        laneChosenAbove={laneChosenAbove}
        bibleReadiness={bibleReadiness}
        style={style}
        checkData={checkData}
      />
    </>
  )
}
