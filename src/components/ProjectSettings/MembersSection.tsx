// Project settings — Members pane (DataTable roster).
//
// Lives at `/project/:id/settings/members`. Uses the shared DataTable
// (search + TanStack sort headers). "Add a member" opens a dialog with tabs:
// add people from the org, or create an invite link.

import { LockedNote } from "@/components/ui/locked-note"
import { useMemo, useState } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import {
  AlertTriangle, ShieldOff, ShieldUser, UserMinus,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { LoadingPanel } from "@/components/ui/loading-overlay"
import {
  DataTable,
  DataTableColumnHeader,
  DataTableRowActionsButton,
} from "@/components/ui/data-table"
import { missingLast, SORT_MISSING_LAST } from "@/components/ui/data-table-missing"
import { ADMIN_TABLE_PANEL_CLASS } from "@/components/admin/shared"
import { MenuItem, MenuSeparator } from "@/components/ui/menu-parts"
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { UsernameWithAvatar } from "@/components/UsernameWithAvatar"
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog"
import { RoleLabel } from "@/components/RoleLabel"
import { RevokeAllDialog } from "@/components/ProjectSettings/RevokeAllDialog"
import { AddProjectMemberDialog } from "@/components/ProjectSettings/AddProjectMemberDialog"
import { RoleDialog } from "@/components/access/RoleDialog"
import { ManageAccessLink } from "@/components/org/access/ManageAccessLink"
import { useProjectMembers } from "@/hooks/useProjectMembers"
import { useProjectScopePath } from "@/hooks/useProjectScopePath"
import { ScopeBreadcrumb, ScopeGrantChip } from "@/components/access/ScopeBreadcrumb"
import { viaTeamName } from "@/lib/access/scope-path"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { type ProjectMember } from "@/lib/frontier/members"
import { ROLE, resolveRoleName } from "@/lib/frontier/roles"
import {
  callerLevelFromRoster, canManageProjectMembers, roleChangeBlock,
} from "@/lib/frontier/member-grants"
import { useT } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"

// Access-source annotation shown under a member's name — how they got access
// to this project. Reuses org.membersPage.source* (org.ts) rather than
// minting duplicates: the same four grant paths are already named there for
// the org-level Members page this table mirrors.
const SOURCE_LABEL_KEYS: Record<string, MessageKey> = {
  override: "org.membersPage.sourceDirectInvite",
  group: "org.membersPage.sourceViaTeam",
  org: "org.membersPage.sourceViaOrg",
  creator: "org.membersPage.sourceProjectCreator",
}

type AccessFilter = "all" | "project" | "org"

function memberMatchesFilter(m: ProjectMember, filter: AccessFilter): boolean {
  if (filter === "all") return true
  const paths = [m.role.source, ...(m.secondarySources ?? []).map((s) => s.source)]
  const hasProjectPath = paths.some(
    (s) => s === "override" || s === "group" || s === "creator",
  )
  return filter === "project" ? hasProjectPath : !hasProjectPath
}

export function MembersSection({ projectId }: { projectId: string }) {
  const scopePath = useProjectScopePath(projectId)
  const t = useT()
  const { session } = useFrontierSession()
  const {
    members, isLoading, error, rosterHidden, refresh, add, addMany, remove,
  } = useProjectMembers(projectId)

  const callerUsername = session?.username ?? null
  const hasJwt = Boolean(session?.jwt)

  // AQU-853: derive the caller's own effective role from the roster — the
  // same derivation SharePanel has used since AQU-285 (F-A4) — instead of
  // assuming MAINTAINER. Without it this pane offered every reader a role
  // picker up to Maintainer and let the server answer 403, which is exactly
  // the "the option didn't appear / didn't work" confusion this ticket is
  // about. `null` while the roster is still loading; the server stays the
  // security boundary either way.
  const callerLevel = useMemo(
    () => callerLevelFromRoster(members, callerUsername),
    [members, callerUsername],
  )
  const canManageMembers = canManageProjectMembers(callerLevel)
  // The org this project sits in, read off the scope breadcrumb's root.
  const orgCrumb = scopePath[0]?.type === "org" ? Number(scopePath[0].id) : null
  const projectOrgId = orgCrumb != null && Number.isSafeInteger(orgCrumb) && orgCrumb > 0 ? orgCrumb : null

  const [accessFilter, setAccessFilter] = useState<AccessFilter>("all")
  const [addOpen, setAddOpen] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<ProjectMember | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<ProjectMember | null>(null)
  // AQU-2289: Change role opens the one RoleDialog (project list, capped at
  // the caller's own role) instead of a submenu that saved on first click.
  const [roleTarget, setRoleTarget] = useState<ProjectMember | null>(null)

  const tableData = useMemo(
    () => members.filter((m) => memberMatchesFilter(m, accessFilter)),
    [members, accessFilter],
  )

  const openAddDialog = () => setAddOpen(true)

  const columns = useMemo<ColumnDef<ProjectMember>[]>(
    () => [
      {
        id: "name",
        accessorFn: (m) => m.username.toLowerCase(),
        header: ({ column }) => <DataTableColumnHeader column={column} title={t("common.name")} />,
        meta: { className: "min-w-0 w-[50%]" },
        cell: ({ row }) => {
          const m = row.original
          const sourceKey = SOURCE_LABEL_KEYS[m.role.source]
          const viaTeam = m.role.source === "group" ? (viaTeamName(m.inheritedFrom ?? []) ?? "") : null
          const chipCoversSource = m.role.source === "group" && scopePath.length > 0
          return (
            <UsernameWithAvatar userId={m.userId} username={m.username}>
              {scopePath.length > 0 && (
                <ScopeGrantChip
                  path={scopePath}
                  viaTeam={viaTeam}
                  className="truncate text-xs font-normal text-muted-foreground"
                />
              )}
              {!chipCoversSource && (
                <span className="truncate text-xs font-normal text-muted-foreground">
                  {sourceKey ? t(sourceKey) : m.role.source}
                </span>
              )}
              {m.createdThisProject && (
                <span className="truncate text-xs font-normal text-muted-foreground">
                  {t("org.membersPage.createdThisProject")}
                </span>
              )}
            </UsernameWithAvatar>
          )
        },
      },
      {
        id: "email",
        accessorFn: (m) => missingLast((m.email ?? "").toLowerCase()),
        sortUndefined: SORT_MISSING_LAST,
        header: ({ column }) => <DataTableColumnHeader column={column} title={t("common.email")} />,
        meta: { className: "min-w-0 w-[35%]" },
        cell: ({ row }) => (
          <span className="block truncate text-muted-foreground">
            {row.original.email?.trim() ? row.original.email : "—"}
          </span>
        ),
      },
      {
        id: "role",
        accessorFn: (m) => m.role.level,
        header: ({ column }) => <DataTableColumnHeader column={column} title={t("common.roleLabel")} />,
        meta: { className: "w-0 whitespace-nowrap" },
        cell: ({ row }) => (
          <RoleLabel name={row.original.role.name} />
        ),
      },
      {
        id: "actions",
        enableSorting: false,
        header: () => <span className="sr-only">{t("org.overviewLaneTable.actionsColumn")}</span>,
        meta: { align: "right" as const, className: "w-10" },
        cell: ({ row }) => {
          const m = row.original
          return (
            <DataTableRowActionsButton
              label={t("projectSettings.members.actionsForRow", { username: m.username })}
              revealOnHover
            />
          )
        },
      },
    ],
    [scopePath, t],
  )

  // AQU-485: below-floor callers must not see this pane at all (ProjectSettings
  // omits the nav row). If we still mount — a stale deep-link, or a race
  // before the org-settings fetch settles — render nothing. Do not disclose
  // that a restricted roster exists.
  if (rosterHidden) return null

  return (
    <>
      <div id="section-members" data-testid="settings-members-section" className="space-y-4">
        {/* AQU-1352 §3.9 rule 1: the scope's breadcrumb is the page title. */}
        {(scopePath.length > 0 || canManageMembers) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {scopePath.length > 0 && (
              <h2 className="font-heading text-base font-semibold" data-testid="settings-members-scope">
                <ScopeBreadcrumb path={scopePath} />
              </h2>
            )}
            {/* AQU-2324: this project on the Places lens. Add, the invite link,
                bulk add and a Project lead's Remove stay below — the access
                page has no equivalent for them yet, and a guest cannot open it
                at all (the link hides itself for them). */}
            {canManageMembers && (
              <ManageAccessLink
                orgId={projectOrgId}
                open={{ place: { type: "project", id: projectId } }}
                className="ml-auto"
              />
            )}
          </div>
        )}
        {/* AQU-2260: below the Project lead floor nothing here can be
            changed; one line says so, instead of a hover on Add a member. */}
        {!canManageMembers && (
          <LockedNote placement="section" testId="settings-members-locked">
            {t("projectSettings.members.roleChangeNeedsRole", { role: resolveRoleName(t, ROLE.PROJECT_LEAD) })}
          </LockedNote>
        )}
        {error && (
          <div className="flex items-center gap-2 rounded border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
            <button
              type="button"
              className="ml-auto text-xs underline"
              onClick={() => void refresh()}
            >
              {t("common.retry")}
            </button>
          </div>
        )}

        {isLoading && members.length === 0 ? (
          <LoadingPanel label={t("org.membersPage.loadingMembers")} className="min-h-48" lineClassName="p-0" />
        ) : (
          <DataTable
            columns={columns}
            data={tableData}
            getRowId={(m) => String(m.userId)}
            initialSorting={[{ id: "name", desc: false }]}
            searchPlaceholder={t("org.membersTable.searchPlaceholder")}
            globalFilterFn={(row, _columnId, filterValue) => {
              const q = String(filterValue).trim().toLowerCase()
              if (!q) return true
              const m = row.original
              return (
                m.username.toLowerCase().includes(q) ||
                (m.email?.toLowerCase().includes(q) ?? false)
              )
            }}
            toolbar={
              <>
                <Select
                  items={[
                    { value: "all", label: t("org.orgHome.statusFilter.all") },
                    { value: "project", label: t("projectSettings.members.filterProjectGrants") },
                    { value: "org", label: t("projectSettings.members.filterViaOrg") },
                  ]}
                  value={accessFilter}
                  onValueChange={(v) => setAccessFilter((v as AccessFilter) ?? "all")}
                >
                  <SelectTrigger className="bg-card" aria-label={t("projectSettings.members.filterAriaLabel")}>
                    <SelectValue className="flex-none" />
                  </SelectTrigger>
                  <SelectContent align="start">
                    <SelectGroup>
                      <SelectItem value="all">{t("org.orgHome.statusFilter.all")}</SelectItem>
                      <SelectItem value="project">{t("projectSettings.members.filterProjectGrants")}</SelectItem>
                      <SelectItem value="org">{t("projectSettings.members.filterViaOrg")}</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <Button
                  className="ml-auto shrink-0"
                  onClick={openAddDialog}
                  // AQU-853 AC-3: below the project_lead floor the server 403s
                  // every grant, so the control is disabled; the line at the
                  // top of the section says why.
                  disabled={!canManageMembers}
                >
                  {t("org.membersPage.orgTable.addMemberTitle")}
                </Button>
              </>
            }
            rowClassName="group"
            renderRowMenuItems={(m) => {
              const isSelf = callerUsername !== null && m.username === callerUsername
              const isLocked = m.role.source === "org" || m.role.source === "creator"
              const block = roleChangeBlock({
                callerLevel,
                targetLevel: m.role.level,
                isSelf,
                isLocked,
              })
              const canChangeRole = block === null
              const canRemoveDirect =
                canManageMembers && !isLocked && !isSelf && m.role.source === "override"
              const canRevoke = canManageMembers && hasJwt && !isSelf
              // AQU-853 AC-3: when the block is about the CALLER's own role
              // (not about this row), say so instead of rendering nothing.
              const roleBlockNote =
                block === "caller-below-floor"
                  ? t("projectSettings.members.roleChangeNeedsRole", {
                      role: resolveRoleName(t, ROLE.PROJECT_LEAD),
                    })
                  : block === "target-outranks-caller"
                    ? t("projectSettings.members.roleChangeOutranked")
                    : null
              return (
                <>
                  {canChangeRole && (
                    <MenuItem onClick={() => setRoleTarget(m)}>
                      <ShieldUser className="size-4" />
                      {t("org.membersPage.changeRoleAria")}
                    </MenuItem>
                  )}
                  {roleBlockNote && (
                    <MenuItem disabled className="items-start">
                      <ShieldUser className="size-4" />
                      <span className="whitespace-normal">{roleBlockNote}</span>
                    </MenuItem>
                  )}
                  {canRemoveDirect && (
                    <MenuItem onClick={() => setRemoveTarget(m)}>
                      <UserMinus className="size-4" />
                      {t("projectSettings.members.removeDirectAccess")}
                    </MenuItem>
                  )}
                  {canRevoke && (
                    <>
                      {(canChangeRole || canRemoveDirect) && <MenuSeparator />}
                      <MenuItem
                        variant="destructive"
                        onClick={() => setRevokeTarget(m)}
                      >
                        <ShieldOff className="size-4" />
                        {t("projectSettings.members.revokeAllAccess")}
                      </MenuItem>
                    </>
                  )}
                  {!canChangeRole && !roleBlockNote && !canRemoveDirect && !canRevoke && (
                    <MenuItem disabled>{t("projectSettings.members.noActionsAvailable")}</MenuItem>
                  )}
                </>
              )
            }}
            emptyState={
              <p className="py-10 text-center text-sm text-muted-foreground">
                {members.length === 0
                  ? "No members yet. Add someone to grant project access."
                  : "No members match this filter."}
              </p>
            }
            testId="settings-members-table"
            className={ADMIN_TABLE_PANEL_CLASS}
            dense
          />
        )}
      </div>

      <AddProjectMemberDialog
        projectId={projectId}
        scopePath={scopePath}
        open={addOpen}
        onOpenChange={setAddOpen}
        members={members}
        addMany={addMany}
        callerLevel={callerLevel}
      />

      <RoleDialog
        open={roleTarget !== null}
        onOpenChange={(open) => { if (!open) setRoleTarget(null) }}
        mode="change"
        level="project"
        callerLevel={callerLevel}
        name={roleTarget?.username ?? ""}
        currentLevel={roleTarget?.role.level ?? null}
        summary={t("org.roleDialog.projectChangeSummary")}
        onSave={async (level) => {
          if (roleTarget) await add(roleTarget.username, level)
        }}
      />

      <ConfirmActionDialog
        open={removeTarget !== null}
        onOpenChange={(open) => { if (!open) setRemoveTarget(null) }}
        title={t("projectSettings.members.removeDirectAccess")}
        description={
          removeTarget
            ? t("projectSettings.members.removeDirectAccessDescription", {
                username: removeTarget.username,
                role: resolveRoleName(t, removeTarget.role.level),
              })
            : ""
        }
        confirmLabel={t("projectSettings.members.removeDirectAccess")}
        variant="destructive"
        onConfirm={() => {
          if (removeTarget) void remove(removeTarget.userId)
          setRemoveTarget(null)
        }}
      />

      {revokeTarget && (
        <RevokeAllDialog
          member={revokeTarget}
          projectId={projectId}
          onClose={() => setRevokeTarget(null)}
          onRevoked={() => {
            setRevokeTarget(null)
            void refresh()
          }}
        />
      )}
    </>
  )
}
