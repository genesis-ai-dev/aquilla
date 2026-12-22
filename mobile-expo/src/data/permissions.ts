// Who can do what, for greying menu items with a reason. These are the website's own rules, shared rather than
// copied where the module can be bundled here: the per-event floors (role-policy's canPerform), the comment floors
// (DEFAULT_COMMENT_FLOORS / commentFloorsFrom, and the higher floor for a thread someone else opened), the milestone
// tier (milestone-gate's canSetMilestones) and the source-text tier (db/shared/source-text-floor). The label tier is
// ported (cell-label-gate imports the whole project-settings module, which the phone can't load): project lead is
// the event's floor, and the project's tier is maintainer unless the project opens it to project leads.
//
// One table: each phone action is the website event it sends, plus the project tier on top where the website has
// one.

import { canDownloadOriginals, canImportSourceFiles, canPerform, commentFloorsFrom, FOREIGN_COMMENT_ROLE, importDenialFloor, resolveExportFloor, ROLE } from '@/lib/sync/role-policy'
import { canSetMilestones } from '@/lib/milestone-gate'
import { effectiveSourceTextFloor } from '../../../db/shared/source-text-floor'
import type { ProjectPolicy, Role } from './types'

const RANK: Record<Role, number> = {
  viewer: ROLE.VIEWER,
  commenter: ROLE.COMMENTER,
  reviewer: ROLE.REVIEWER,
  contributor: ROLE.CONTRIBUTOR,
  project_lead: ROLE.PROJECT_LEAD,
  maintainer: ROLE.MAINTAINER,
  owner: ROLE.OWNER,
}

export type Action =
  | 'editTranslation'
  | 'validate'
  | 'comment'
  /** Resolve or reopen a thread someone else opened (your own needs only `comment`). */
  | 'resolveOthersComments'
  | 'draftAI'
  | 'editSource'
  | 'changeLines'
  | 'hideLine'
  | 'setLabel'
  | 'setMilestone'
  | 'assignWork'
  | 'deleteFile'
  | 'replace'
  /** Edit a timed line's start and end (Edit timestamps). */
  | 'retime'
  /** Export a file (the organization's export floor; none set = everyone). */
  | 'export'
  /** The server's copy of the file as it was uploaded (USFM, as uploaded): the export floor, Maintainer when unset. */
  | 'downloadOriginal'
  /** Bring a new source file into the project (file.create, raised by the organization's and project's import floor). */
  | 'importSource'

/** No role reaches it: the project lets no one add or remove lines. */
const NOBODY = ROLE.OWNER + 1

/** The project's line-editing tier as a role level (the website's resolveCellEditingFloor); none or unset = no one. */
const CELL_EDITING_LEVEL: Record<string, number> = { commenter: ROLE.COMMENTER, reviewer: ROLE.REVIEWER, contributor: ROLE.CONTRIBUTOR, project_lead: ROLE.PROJECT_LEAD, maintainer: ROLE.MAINTAINER }

/** What a per-line rule needs to know about the line: a person added it by hand (its origin is user-insert). */
export type LineFacts = { userAdded?: boolean }

/** The lowest role level that may do it on this project. */
function floor(action: Action, policy: ProjectPolicy | undefined, line?: LineFacts): { kind: string; level: number } {
  const p = policy ?? {}
  const comments = commentFloorsFrom(p)
  const atLeast = (kind: string, tier: number) => ({ kind, level: tier })
  switch (action) {
    case 'editTranslation':
    case 'draftAI':
    case 'replace':
      return atLeast('target.cell.commit', ROLE.CONTRIBUTOR)
    case 'validate':
      // The event's floor, raised by the project's validation floor (the server's FRO-189 check 1)
      return atLeast('cell.validate', Math.max(ROLE.REVIEWER, VALIDATION_FLOOR[p.validationRoleFloor ?? ''] ?? 0))
    case 'comment':
      return atLeast('comment.create', comments.createMinRole)
    case 'resolveOthersComments':
      return atLeast('comment.resolve', Math.max(comments.resolveMinRole, FOREIGN_COMMENT_ROLE['comment.resolve'] ?? 0))
    case 'editSource':
      return atLeast('source.cell.commit', effectiveSourceTextFloor(p.sourceTextFloor, undefined))
    case 'hideLine':
      return atLeast('source.cell.visibility.set', effectiveSourceTextFloor(p.sourceTextFloor, undefined))
    case 'changeLines':
      // The project's own "who can add and remove lines" tier, else its organization's default; unset = no one (the
      // website's canEditCells, with the static source.cell.create floor underneath)
      return atLeast('source.cell.create', CELL_EDITING_LEVEL[p.cellEditingFloor ?? ''] ?? NOBODY)
    case 'setLabel':
      return atLeast('cell.label.set', p.cellLabelFloor === 'project_lead' ? ROLE.PROJECT_LEAD : ROLE.MAINTAINER)
    case 'setMilestone':
      return atLeast('file.milestone.set', p.milestoneFloor === 'project_lead' ? ROLE.PROJECT_LEAD : ROLE.MAINTAINER)
    case 'assignWork':
      // The organization's floor for handing out work (assignmentMinRole), Project lead when it set none
      return atLeast('assignment.create', p.assignmentMinRole ?? ROLE.PROJECT_LEAD)
    case 'deleteFile':
      return atLeast('file.delete', ROLE.PROJECT_LEAD)
    case 'retime':
      // The timing lock (sync-worker timing-authority.ts): locked unless the project (or its organization's default)
      // says false outright. A line someone added by hand has no imported timing to protect: the lock leaves it alone.
      return atLeast('cell.retime', p.timingLocked === false || line?.userAdded ? ROLE.CONTRIBUTOR : ROLE.MAINTAINER)
    case 'export':
      return atLeast('', p.exportMinRole ?? 0)
    case 'downloadOriginal':
      return atLeast('', resolveExportFloor(p.exportMinRole))
    case 'importSource':
      return atLeast('file.create', importDenialFloor(p.importMinRole))
  }
}

/** The project's validation floor names, as the server maps them (sync-worker events/route.ts). */
export const VALIDATION_FLOOR: Record<string, number> = { reviewer: ROLE.REVIEWER, project_lead: ROLE.PROJECT_LEAD, maintainer: ROLE.MAINTAINER }

/** Whether someone is on a project's named list (an empty or absent list names nobody: everyone may). */
export function onNamedList(list: string[] | undefined, who: string | undefined): boolean {
  return !list || list.length === 0 || (!!who && list.includes(who))
}

const ROLE_NAME: Record<number, string> = {
  [ROLE.VIEWER]: 'Viewers',
  [ROLE.COMMENTER]: 'Commenters',
  [ROLE.REVIEWER]: 'Reviewers',
  [ROLE.CONTRIBUTOR]: 'Contributors',
  [ROLE.PROJECT_LEAD]: 'Project leads',
  [ROLE.MAINTAINER]: 'Maintainers',
  [ROLE.OWNER]: 'Owners',
}

/** `who` is the person's username: the project's named validators (check 2) need it. */
/** `line`: the line a per-line rule is asked about (the timing lock leaves lines added by hand movable). */
export function can(role: Role, action: Action, policy?: ProjectPolicy, who?: string, line?: LineFacts): boolean {
  const level = RANK[role]
  const f = floor(action, policy, line)
  if (action === 'setMilestone') return canSetMilestones({ roleLevel: level, milestoneFloor: policy?.milestoneFloor })
  if (action === 'validate' && !onNamedList(policy?.validationNamedUsers, who)) return false
  if (action === 'importSource') return canImportSourceFiles(level, policy?.importMinRole)
  if (action === 'downloadOriginal') return canDownloadOriginals(level, policy?.exportMinRole)
  return (f.kind === '' || canPerform(f.kind, level)) && level >= f.level
}

/** The (i) text on a greyed item: why, and who can. */
export function whyNot(action: Action, whoCan: string[], policy?: ProjectPolicy, me?: string, line?: LineFacts): string {
  if (action === 'validate' && !onNamedList(policy?.validationNamedUsers, me)) {
    return `On this project only its named validators validate: ${policy!.validationNamedUsers!.join(', ')}.`
  }
  const level = floor(action, policy, line).level
  if (action === 'changeLines' && level === NOBODY) {
    return `This project lets no one add, remove or split lines. A Maintainer can change that in Project settings (Edit lines).${whoCan.length > 0 ? ` Ask ${whoCan.join(' or ')}.` : ''}`
  }
  if (action === 'export') return `This organization lets ${ROLE_NAME[level] ?? 'higher roles'} and above export.${whoCan.length > 0 ? ` Ask ${whoCan.join(' or ')}.` : ''}`
  if (action === 'retime' && policy?.timingLocked !== false && level >= ROLE.MAINTAINER) {
    return `The project’s timing is locked, so only Maintainers move a line’s times.${whoCan.length > 0 ? ` Ask ${whoCan.join(' or ')}.` : ''}`
  }
  const names = whoCan.length > 0 ? ` Ask ${whoCan.join(' or ')}.` : ''
  const who = ROLE_NAME[level] ?? 'a higher role'
  if (level >= ROLE.MAINTAINER) return `This is for ${who}.${names}`
  return `This needs ${who} or above.${names}`
}

export function roleRank(role: Role) {
  return RANK[role]
}
