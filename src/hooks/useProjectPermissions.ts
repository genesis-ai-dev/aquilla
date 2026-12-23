import { useMemo } from "react";
import type { ProjectRecord, ProjectPermissions } from "@/lib/parsers/types";
import { ROLE } from "@/lib/frontier/roles";
import { t as standaloneT } from "@/lib/i18n/standalone";
import { useT, type TFunction } from "@/lib/i18n/I18nProvider";
import {
  meetsSourceTextFloor,
  sourceTextAuthorityLevel,
  sourceTextFloorLevel,
} from "../../db/shared/source-text-floor";

/**
 * Clearance compared with the source-text floor: the project role, or a
 * higher grant on any language lane. Null when this is not a cloud project.
 * Until a sync token arrives, only the project role is known.
 */
export function sourceTextAuthority(project: ProjectRecord | null | undefined): number | null {
  const projectRole = project?.syncRole?.level
  if (projectRole == null || !Number.isFinite(projectRole)) return null
  return sourceTextAuthorityLevel({ projectRole, laneLevels: project?.laneGrantLevels })
}

/** True when this person meets the source-text floor. Live links and a DCS pin are separate. */
export function mayEditSourceText(project: ProjectRecord | null | undefined): boolean {
  const authority = sourceTextAuthority(project)
  if (authority == null) return false
  return meetsSourceTextFloor(authority, sourceTextFloorLevel(project?.sourceTextFloor))
}

export const defaultLocalPermissions: ProjectPermissions = {
  source: "local",
  canEditContent: true,
  canEditComments: true,
  canResolveComments: true,
  canPush: false,
};

/**
 * Numeric role level → editor capability flags.
 *
 * For cloud projects (syncRole present, permissions absent) we derive
 * canEditContent directly from the live numeric role level:
 *   - CONTRIBUTOR (400) and up → full editing
 *   - REVIEWER (300) → validate only, no content edits
 *   - COMMENTER / VIEWER (≤ 200) → read-only
 *
 * For local/git projects we keep the existing permissions object as-is.
 */
export interface EditorCapabilities {
  /** Whether the user may edit cell content (target.cell.commit path). */
  canEdit: boolean
  /** Whether the user may cast validation votes (cell.validate path). */
  canValidate: boolean
  /**
   * Whether the user may edit SOURCE cell text (source.cell.commit path) —
   * e.g. a template owner fixing an English line that propagates to downstream
   * linked projects. Gated at the sync-worker source.cell.commit floor
   * (PROJECT_LEAD, 500) and suppressed on live-linked downstreams, whose
   * mirrored source lane is read-only (the lock is server-enforced; the client
   * only surfaces the affordance where editing is actually permitted, i.e.
   * self-contained / template / source-only / clone-linked projects).
   *
   * Cloud-only: local/git projects (no syncRole) never expose it — the feature
   * targets the cloud linked-projects workflow.
   *
   * NOTE (v1 scope): a live-linked downstream MAY hold downstream-added local
   * source cells (no upstream_event_id) that the spec allows editing, but the
   * client cell read-model doesn't yet carry per-cell upstream provenance, so
   * the whole affordance is gated off for live projects. The server stays
   * authoritative (409 on locked cells) regardless.
   */
  canEditSource: boolean
  /**
   * Human-readable role label for the read-only badge.
   * Null when the user has full edit access (no badge shown).
   */
  readOnlyLabel: string | null
  /**
   * SOURCE-side read-only explanation. Non-null when canEditSource is forced
   * off for a reason unrelated to role (today: the project is pinned to a DCS
   * upstream, so the repair path would overwrite any hand-edit). Null when the
   * source lane is editable or merely role-gated.
   */
  sourceReadOnlyReason: string | null
}

/** Shown wherever the source-edit affordance is suppressed by a DCS pin.
 *  Detach is gated at MAINTAINER (600) — see DcsUpstreamPanel — so the copy
 *  must not tell a project_lead (500) reader to do it themselves. */
export const dcsSourceLockReason = (t: TFunction = standaloneT): string => t("editor.readOnly.door43Source")

/** Banner copy for a member whose lane has been archived (AQU-1463). */
export function archivedLaneReadOnlyLabel(laneLabel: string, t: TFunction = standaloneT): string {
  return t("editor.readOnly.laneArchived", { lane: laneLabel })
}

export interface EditorCapabilityOpts {
  /**
   * True while the project's settings carry a `dcsUpstream` cursor (Door43-
   * linked adapter project). While linked, the DCS repair path treats ANY
   * local source divergence as damage and overwrites it, so hand-editing
   * source is forbidden regardless of role — the only sanctioned way out is
   * an explicit detach in Project Settings. Callers should also pass `true`
   * while the linked-state is still UNKNOWN (settings not yet fetched):
   * default-locked can never let a doomed edit slip through, and it only
   * delays the affordance for cloud project_lead+ users by one settings GET.
   */
  hasDcsUpstream?: boolean
  /**
   * AQU-1463: the label of the archived lane the editor is pointed at, or null
   * when the active lane is open for business.
   *
   * An archived lane is frozen for EVERY role — AQU-1462 has the sync-worker
   * refuse a write that names one, Maintainer included — so this overrides the
   * role ladder below rather than being folded into it: a project lead sitting
   * in an archived lane is as read-only as a viewer. It covers the target side
   * only. Source editing, comments, reading, search and export are not lane
   * writes and stay exactly as the caller's role leaves them.
   */
  archivedLaneLabel?: string | null
}

export function resolveEditorCapabilities(
  project: ProjectRecord | null | undefined,
  opts?: EditorCapabilityOpts,
  t: TFunction = standaloneT,
): EditorCapabilities {
  const level = project?.syncRole?.level ?? null
  const hasDcsUpstream = opts?.hasDcsUpstream === true
  const archivedLaneLabel = opts?.archivedLaneLabel ?? null
  // AQU-2647: the project's source-text floor (default Maintainer). A lane
  // grant counts. Never on a live-linked downstream, never while pinned to a
  // DCS upstream (see EditorCapabilityOpts).
  const canEditSource =
    mayEditSourceText(project) &&
    project?.sourceLinkMode !== "live" &&
    !hasDcsUpstream
  const sourceReadOnlyReason = hasDcsUpstream ? dcsSourceLockReason(t) : null

  // AQU-1463: an archived lane is frozen for every role, so the target-side
  // answer is no before the role ladder is consulted. `canEditSource` and the
  // source reason are computed above and ride through untouched — archiving a
  // target lane says nothing about the source lane.
  if (archivedLaneLabel !== null) {
    return {
      canEdit: false,
      canValidate: false,
      canEditSource,
      sourceReadOnlyReason,
      readOnlyLabel: archivedLaneReadOnlyLabel(archivedLaneLabel, t),
    }
  }

  // Local project (no syncRole): full edit, no badge.
  // Also covers git-imported projects that carry a ProjectPermissions object.
  if (level === null) {
    const perms = project?.permissions
    if (perms) {
      return {
        canEdit: perms.canEditContent,
        canValidate: perms.canEditContent,  // legacy: validation was gated on edit
        canEditSource,  // false for local/git projects (level === null)
        sourceReadOnlyReason,
        readOnlyLabel: perms.canEditContent ? null : t("common.readOnlyGit"),
      }
    }
    return { canEdit: true, canValidate: true, canEditSource, sourceReadOnlyReason, readOnlyLabel: null }
  }

  // Cloud project with a live syncRole level.
  if (level >= ROLE.CONTRIBUTOR) {
    return { canEdit: true, canValidate: true, canEditSource, sourceReadOnlyReason, readOnlyLabel: null }
  }
  if (level >= ROLE.REVIEWER) {
    return {
      canEdit: false,
      canValidate: true,
      canEditSource,
      sourceReadOnlyReason,
      readOnlyLabel: t("editor.readOnly.reviewer"),
    }
  }
  if (level >= ROLE.COMMENTER) {
    return {
      canEdit: false,
      canValidate: false,
      canEditSource,
      sourceReadOnlyReason,
      readOnlyLabel: t("editor.readOnly.commenter"),
    }
  }
  // VIEWER or unknown low level
  return {
    canEdit: false,
    canValidate: false,
    canEditSource,
    sourceReadOnlyReason,
    readOnlyLabel: t("editor.readOnly.viewer"),
  }
}

export function resolvePermissions(project: ProjectRecord | null | undefined): ProjectPermissions {
  return project?.permissions ?? defaultLocalPermissions;
}

export function useProjectPermissions(project: ProjectRecord | null | undefined): ProjectPermissions {
  return useMemo(() => resolvePermissions(project), [project]);
}

export function useEditorCapabilities(
  project: ProjectRecord | null | undefined,
  opts?: EditorCapabilityOpts,
): EditorCapabilities {
  const t = useT()
  const hasDcsUpstream = opts?.hasDcsUpstream
  const archivedLaneLabel = opts?.archivedLaneLabel ?? null
  return useMemo(
    () => resolveEditorCapabilities(project, { hasDcsUpstream, archivedLaneLabel }, t),
    [project, hasDcsUpstream, archivedLaneLabel, t],
  );
}
