// Plan Frontier account creation using stable migration links. Names and email
// detect collisions and identify accounts that still need ownership proof.

export interface SourceUser {
  username: string
  email: string
  id: number
  gitlab_user_id: number | null
  password_hash: string
  created_at?: string | null
  updated_at?: string | null
}

export interface ExistingUser {
  sourceId?: number | string | null
  gitlabId?: number | string | null
  username: string
  email: string
}

export interface UserImportPlan {
  /** New users (neither username nor email present in the target). Safe to INSERT. */
  toInsert: SourceUser[]
  /** Users with matching Frontier, GitLab, and Aquilla identity records. */
  alreadyPresent: number
  needsIdentityProof: number
  /** Username or email collides with a DIFFERENT target row — skipped, surfaced. */
  conflicts: { username: string; email: string; reason: string }[]
}

const lc = (s: string | undefined | null): string => (s ?? "").trim().toLowerCase()

export function planUserImport(src: SourceUser[], existing: ExistingUser[]): UserImportPlan {
  const bySourceId = new Map(existing.filter(u => u.sourceId != null).map(u => [Number(u.sourceId), u]))
  const linkedGitlabCounts = new Map<number, number>()
  for (const row of existing) {
    if (row.gitlabId == null) continue
    const id = Number(row.gitlabId)
    linkedGitlabCounts.set(id, (linkedGitlabCounts.get(id) ?? 0) + 1)
  }
  const gitlabCounts = new Map<number, number>()
  const byUsername = new Map<string, ExistingUser>()
  const byEmail = new Map<string, ExistingUser>()
  const sourceUsernameCount = new Map<string, number>()
  const sourceEmailCount = new Map<string, number>()
  for (const e of existing) {
    if (e.username) byUsername.set(lc(e.username), e)
    if (e.email) byEmail.set(lc(e.email), e)
  }
  for (const u of src) {
    if (u.gitlab_user_id != null) gitlabCounts.set(u.gitlab_user_id, (gitlabCounts.get(u.gitlab_user_id) ?? 0) + 1)
    if (u.username) {
      const key = lc(u.username)
      sourceUsernameCount.set(key, (sourceUsernameCount.get(key) ?? 0) + 1)
    }
    if (u.email) {
      const key = lc(u.email)
      sourceEmailCount.set(key, (sourceEmailCount.get(key) ?? 0) + 1)
    }
  }

  const toInsert: SourceUser[] = []
  const conflicts: UserImportPlan["conflicts"] = []
  let alreadyPresent = 0
  let needsIdentityProof = 0

  for (const u of src) {
    if (!u.username || !u.email) {
      conflicts.push({ username: u.username, email: u.email, reason: "missing username or email" })
      continue
    }
    if (
      (sourceUsernameCount.get(lc(u.username)) ?? 0) > 1 ||
      (sourceEmailCount.get(lc(u.email)) ?? 0) > 1
    ) {
      conflicts.push({
        username: u.username,
        email: u.email,
        reason: "duplicate case-insensitive identity in source",
      })
      continue
    }
    const mu = byUsername.get(lc(u.username))
    const me = byEmail.get(lc(u.email))

    const linked = bySourceId.get(u.id)
    const gitlabId = u.gitlab_user_id
    const existingClaimCount = gitlabId == null ? 0 : linkedGitlabCounts.get(gitlabId) ?? 0
    if (gitlabId != null && (
      !Number.isSafeInteger(gitlabId) || gitlabId <= 0 ||
      (gitlabCounts.get(gitlabId) ?? 0) > 1 || existingClaimCount > 1 ||
      (existingClaimCount === 1 && !linked)
    )) {
      conflicts.push({ username: u.username, email: u.email, reason: "GitLab identity is already claimed by another source account" })
      continue
    }
    if (linked) {
      if (gitlabId != null && Number(linked.gitlabId) === gitlabId && (!mu || mu === linked) && (!me || me === linked)) {
        alreadyPresent++
      } else {
        conflicts.push({ username: u.username, email: u.email, reason: "stored identity link disagrees with source" })
      }
      continue
    }
    if (mu && me) {
      // A matching name and email can locate a candidate, but cannot establish ownership.
      if (mu === me && mu.sourceId == null) needsIdentityProof++
      else
        conflicts.push({
          username: u.username,
          email: u.email,
          reason: "identity keys conflict with existing accounts or migration links",
        })
      continue
    }
    if (mu) {
      conflicts.push({ username: u.username, email: u.email, reason: `username taken by <${mu.email}>` })
      continue
    }
    if (me) {
      conflicts.push({ username: u.username, email: u.email, reason: `email taken by @${me.username}` })
      continue
    }
    toInsert.push(u)
  }

  return { toInsert, alreadyPresent, needsIdentityProof, conflicts }
}
