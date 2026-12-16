// Who can do what, for greying menu items with a reason. These are the website's own rules, shared rather than
// copied where the module can be bundled here: the per-event floors (role-policy's canPerform), the comment floors
// (DEFAULT_COMMENT_FLOORS / commentFloorsFrom, and the higher floor for a thread someone else opened), the milestone
// tier (milestone-gate's canSetMilestones) and the source-text tier (db/shared/source-text-floor). The label tier is
// ported (cell-label-gate imports the whole project-settings module, which the phone can't load): project lead is
// the event's floor, and the project's tier is maintainer unless the project opens it to project leads.
//
// One table: each phone action is the website event it sends, plus the project tier on top where the website has
// one.

import { canPerform, commentFloorsFrom, FOREIGN_COMMENT_ROLE, ROLE } from '@/lib/sync/role-policy'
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

/** The lowest role level that may do it on this project. */
function floor(action: Action, policy: ProjectPolicy | undefined): { kind: string; level: number } {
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
      // The desktop's default line-editing tier
      return atLeast('source.cell.create', ROLE.MAINTAINER)
    case 'setLabel':
      return atLeast('cell.label.set', p.cellLabelFloor === 'project_lead' ? ROLE.PROJECT_LEAD : ROLE.MAINTAINER)
    case 'setMilestone':
      return atLeast('file.milestone.set', p.milestoneFloor === 'project_lead' ? ROLE.PROJECT_LEAD : ROLE.MAINTAINER)
    case 'assignWork':
      return atLeast('assignment.create', ROLE.PROJECT_LEAD)
    case 'deleteFile':
      return atLeast('file.delete', ROLE.PROJECT_LEAD)
    case 'retime':
      // The timing lock (sync-worker timing-authority.ts): locked unless the project says false outright
      return atLeast('cell.retime', p.timingLocked === false ? ROLE.CONTRIBUTOR : ROLE.MAINTAINER)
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
export function can(role: Role, action: Action, policy?: ProjectPolicy, who?: string): boolean {
  const level = RANK[role]
  const f = floor(action, policy)
  if (action === 'setMilestone') return canSetMilestones({ roleLevel: level, milestoneFloor: policy?.milestoneFloor })
  if (action === 'validate' && !onNamedList(policy?.validationNamedUsers, who)) return false
  return canPerform(f.kind, level) && level >= f.level
}

/** The (i) text on a greyed item: why, and who can. */
export function whyNot(action: Action, whoCan: string[], policy?: ProjectPolicy, me?: string): string {
  if (action === 'validate' && !onNamedList(policy?.validationNamedUsers, me)) {
    return `On this project only its named validators validate: ${policy!.validationNamedUsers!.join(', ')}.`
  }
  const level = floor(action, policy).level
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
