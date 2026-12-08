// Who can do what, for greying menu items with a reason (Viewer and Contributor screens). The ranks are the shared
// ROLE ladder from the web app's role-policy; the floors are the project defaults the desktop app offers (line
// changes and source edits default to Maintainers).

import { ROLE } from '@/lib/sync/role-policy'
import type { Role } from './types'

const RANK: Record<Role, number> = {
  viewer: ROLE.VIEWER,
  commenter: ROLE.COMMENTER,
  reviewer: ROLE.REVIEWER,
  contributor: ROLE.CONTRIBUTOR,
  maintainer: ROLE.MAINTAINER,
}

export type Action =
  | 'editTranslation'
  | 'validate'
  | 'comment'
  | 'draftAI'
  | 'editSource'
  | 'changeLines'
  | 'hideLine'
  | 'setMilestone'
  | 'assignWork'
  | 'deleteFile'
  | 'replace'

const FLOOR: Record<Action, Role> = {
  editTranslation: 'contributor',
  validate: 'reviewer',
  comment: 'commenter',
  draftAI: 'contributor',
  editSource: 'maintainer',
  changeLines: 'maintainer',
  hideLine: 'maintainer',
  setMilestone: 'maintainer',
  assignWork: 'maintainer',
  deleteFile: 'maintainer',
  replace: 'contributor',
}

const ROLE_NAME: Record<Role, string> = {
  viewer: 'Viewers',
  commenter: 'Commenters',
  reviewer: 'Reviewers',
  contributor: 'Contributors',
  maintainer: 'Maintainers',
}

export function can(role: Role, action: Action): boolean {
  return RANK[role] >= RANK[FLOOR[action]]
}

/** The (i) text on a greyed item: why, and who can. */
export function whyNot(action: Action, whoCan: string[]): string {
  const floor = FLOOR[action]
  const names = whoCan.length > 0 ? ` Ask ${whoCan.join(' or ')}.` : ''
  if (floor === 'maintainer') return `This is for Maintainers.${names}`
  return `This needs ${ROLE_NAME[floor]} or above.${names}`
}

export function roleRank(role: Role) {
  return RANK[role]
}
