import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFrontierSession } from "./useFrontierSession";
import { useAccessibleProjects } from "./useAccessibleProjects";
import { useOrg, useOrgMembers } from "./useOrg";
import { fetchOrgMembersMatrix, type ProjectMember } from "@/lib/frontier/members";
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects";
import { compareNames } from "@/lib/i18n/format";
import { activeLocale } from "@/lib/i18n/standalone";
import { errorText } from "@/lib/errors/user-error";

export interface MatrixMember {
  userId: number;
  username: string;
  /** True when this user has zero direct project_members rows but appears in
   * the matrix solely because they're an org member (i.e. inherits role on
   * every project via org tier). Used to render that row distinctly. */
  isOrgInherited: boolean;
}

export interface MatrixCell {
  /** Effective role at the (member, project) intersection. Absent = no
   * access. The `source` discriminates whether this is a project-level
   * override, an org-inherited grant, or the project creator's implicit
   * ownership. */
  role: ProjectMember["role"];
  /**
   * Every contributing path whose level > 0 except the winning one.
   * Non-empty when the user reaches the project via multiple paths (e.g. an
   * org-wide viewer who also has a direct contributor override). Used to
   * render the secondary-path icon + tooltip in MembersMatrixCellEditor.
   */
  secondarySources: ProjectMember["secondarySources"];
  /** AQU-2357: this person created the project. History, not the role source. */
  createdThisProject?: boolean;
}

export interface MembersMatrix {
  /** Column headers, in stable order. Whatever fetchAccessibleProjects returns. */
  projects: CloudProjectSummary[];
  /** Row members, in stable order. Sorted by username for predictable scanning. */
  members: MatrixMember[];
  /** Sparse 2D map: cells.get(userId)?.get(projectId). Absence = no access. */
  cells: Map<number, Map<string, MatrixCell>>;
  /** projectId → number of distinct project_members rows. Useful for
   * concentration-risk hints ("only one Owner on Genesis"). */
  ownerCountByProject: Map<string, number>;
}

export interface UseProjectsMembersMatrix {
  matrix: MembersMatrix | null;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

interface FetchedMatrix {
  jwt: string;
  orgId: number | null;
  membersByProject: Map<string, ProjectMember[]>;
}

/**
 * Join the batched members-by-project response with the project columns and
 * the org roster into the sparse matrix. Pure, so it runs in a memo.
 */
export function buildMembersMatrix(
  projects: CloudProjectSummary[],
  orgMembers: ReadonlyArray<{ userId: number; username: string }>,
  membersByProject: ReadonlyMap<string, ProjectMember[]>,
): MembersMatrix {
  // Build the sparse cell map and the deduped member list in one pass.
  const cells = new Map<number, Map<string, MatrixCell>>();
  const memberByUserId = new Map<number, MatrixMember>();
  const ownerCountByProject = new Map<string, number>();

  for (const project of projects) {
    const members = membersByProject.get(project.id) ?? [];
    let ownerCount = 0;
    for (const m of members) {
      // Track the user as a row.
      if (!memberByUserId.has(m.userId)) {
        memberByUserId.set(m.userId, {
          userId: m.userId,
          username: m.username,
          isOrgInherited: m.role.source === "org",
        });
      } else {
        // If we've seen this user via override or creator on any project,
        // they're not purely org-inherited.
        if (m.role.source !== "org") {
          const existing = memberByUserId.get(m.userId)!;
          if (existing.isOrgInherited) {
            memberByUserId.set(m.userId, { ...existing, isOrgInherited: false });
          }
        }
      }

      // Cell.
      if (!cells.has(m.userId)) cells.set(m.userId, new Map());
      cells.get(m.userId)!.set(project.id, {
        role: m.role,
        secondarySources: m.secondarySources ?? [],
        createdThisProject: m.createdThisProject,
      });

      if (m.role.level >= 700) ownerCount++;
    }
    ownerCountByProject.set(project.id, ownerCount);
  }

  // Union org members in as rows. Anyone in the org but not yet
  // observed via a project's effective-members list is still on the
  // operator's payroll — they should appear in the matrix with empty
  // cells, distinct from "this person isn't in your org at all."
  // isOrgInherited stays true because their access on any project
  // would come from the org tier (or be absent if the project's
  // org_id is null).
  for (const om of orgMembers) {
    if (!memberByUserId.has(om.userId)) {
      memberByUserId.set(om.userId, {
        userId: om.userId,
        username: om.username,
        isOrgInherited: true,
      });
    }
  }

  const members = [...memberByUserId.values()].sort((a, b) =>
    compareNames(a.username, b.username, activeLocale())
  );

  return { projects, members, cells, ownerCountByProject };
}

/**
 * Pulls effective members for every accessible project in the org via ONE
 * batched request (AQU-218 — fetchOrgMembersMatrix), then aggregates into a
 * sparse {userId → projectId → role} map for the Matrix view. This replaced a
 * per-project /members fan-out that flooded the backend connection pool and
 * 500'd the page on large orgs.
 *
 * Two row sources, unioned:
 *   1. Members returned by the batched matrix endpoint per accessible project —
 *      includes anyone with a project_members row, the project creator,
 *      AND org-tier members (when the project has org_id set).
 *   2. The caller's full org membership list (useOrgMembers) — covers
 *      org members who DON'T appear in source (1) because the project's
 *      org_id is NULL (legacy / un-migrated rows). Without this, an
 *      operator who just added someone as org maintainer wouldn't see
 *      them in the matrix when their projects predate org-binding.
 *      Cells for those members stay empty across projects without org_id —
 *      the truthful state, since the org grant doesn't propagate without
 *      the binding.
 *
 * Skipped when there's no JWT or no projects to summarize.
 */
export function useProjectsMembersMatrix(): UseProjectsMembersMatrix {
  const { session } = useFrontierSession();
  const jwt = session?.jwt ?? null;
  const { state: orgState } = useOrg();
  const orgId = orgState.kind === "success" ? orgState.org?.id ?? null : null;
  // AQU-2256: columns are scoped to the same org as the rows below. An
  // unscoped list put projects from the caller's OTHER orgs on this org's
  // matrix, where every cell is necessarily empty (the row members are this
  // org's). A legacy project with no org_id is likewise not in this org, so
  // it no longer gets a column here.
  const { projects, error: projectsError } = useAccessibleProjects(orgId);
  const { members: orgMembers } = useOrgMembers(orgId);
  // AQU-2654: what the server said, kept apart from the two lists it is
  // joined with. The org id, the project list and the org roster each resolve
  // on their own, and when the fetch depended on all three the batched matrix
  // (the heaviest read on the page) was sent once per arrival — three times to
  // open the view. Now it is sent once per (session, org); the lists are
  // joined in a memo, and a list that names something the response has never
  // heard of asks again.
  const [fetched, setFetched] = useState<FetchedMatrix | null>(null);
  const [isLoading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const aliveRef = useRef(true);
  const requestRef = useRef(0);

  // Stable identity keys so the join only re-runs when the actual set of IDs
  // changes, not when a hook hands back an equal list in a new array.
  const projectsKey = useMemo(
    () => projects.map((p) => p.id).join(","),
    [projects],
  );
  const orgMembersKey = useMemo(
    () => orgMembers.map((m) => m.userId).join(","),
    [orgMembers],
  );

  // Reset aliveRef on each effect run — see useOrg for the StrictMode
  // rationale (cleanup-only would permanently flip it false in dev).
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    const current = () => aliveRef.current && requestRef.current === request;
    if (!jwt) {
      if (current()) {
        setFetched(null);
        setError(null);
      }
      return;
    }
    setLoading(true);
    setError(null);
    try {
      // One batched request returns effective members for every project the
      // caller can access in the org (AQU-218) — replaces the per-project
      // /members fan-out that flooded the backend. Projects absent from the
      // map (e.g. local-only IndexedDB rows with no org binding) get empty
      // cells, matching the old per-project 403→[] collapse. No org context
      // means no server-side matrix to fetch.
      const membersByProject = orgId
        ? await fetchOrgMembersMatrix(jwt, orgId)
        : new Map<string, ProjectMember[]>();
      if (current()) setFetched({ jwt, orgId, membersByProject });
    } catch (e) {
      if (current()) setError(errorText(e));
    } finally {
      if (current()) setLoading(false);
    }
  }, [jwt, orgId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A project or an org member the response does not mention arrived after it
  // (created or invited elsewhere): the snapshot is older than the lists, so
  // read it again. The lists landing after the first response name nothing
  // new, which is the common case and costs no request.
  const staleKey = useMemo(() => {
    if (!fetched || fetched.jwt !== jwt || fetched.orgId !== orgId || orgId == null) return null;
    const known = new Set<number>();
    for (const members of fetched.membersByProject.values()) {
      for (const m of members) known.add(m.userId);
    }
    const unknownProject = projects.some((p) => !fetched.membersByProject.has(p.id));
    const unknownMember = orgMembers.some((m) => !known.has(m.userId));
    return unknownProject || unknownMember ? `${projectsKey}|${orgMembersKey}` : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetched, jwt, orgId, projectsKey, orgMembersKey]);
  const refetchedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (staleKey == null || refetchedForRef.current === staleKey) return;
    refetchedForRef.current = staleKey;
    void refresh();
  }, [staleKey, refresh]);

  const matrix = useMemo(
    () =>
      fetched && fetched.jwt === jwt && fetched.orgId === orgId
        ? buildMembersMatrix(projects, orgMembers, fetched.membersByProject)
        : null,
    // Keyed on the id sets, not the arrays, so rows keep their identity (and
    // the memoized matrix rows their props) across equal re-reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fetched, jwt, orgId, projectsKey, orgMembersKey],
  );

  // The matrix refresh can legitimately succeed with zero projects. Do not
  // let that success erase a project-directory failure that produced the
  // empty list in the first place.
  return { matrix, isLoading, error: projectsError ?? error, refresh };
}
