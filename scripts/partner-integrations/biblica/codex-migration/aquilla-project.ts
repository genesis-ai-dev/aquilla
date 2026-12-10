/**
 * The new Aquilla project a migration writes into.
 *
 * It is made through the app's own "create project" route, as the operator,
 * so it gets what any project made in the app gets: the operator as Owner,
 * the organization's policies, an audit entry. Creating in an organization
 * needs the operator to be a maintainer of it.
 *
 * `checkDestination` runs before the planning (which takes minutes) and
 * writes nothing. `createDestination` runs only once the plan has passed, so
 * a migration that is refused does not leave an empty project behind.
 */

export interface AquillaSession {
  readonly authBase: string
  /** A signed-in session token of the operator. */
  readonly jwt: string
}

export interface Destination {
  readonly projectId: string
  readonly name: string
  readonly orgId: number
  readonly orgName: string
  /** True when an earlier run of this migration already made the project. */
  readonly exists: boolean
}

interface OrgItem {
  readonly id: number
  readonly name: string | null
}

interface ProjectItem {
  readonly id: string
  readonly name: string
  readonly orgId: number | null
}

export async function refuse(response: Response, what: string): Promise<never> {
  throw new Error(`${what}: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`)
}

/** The operator's session: the token from the environment, or the local dev stack's login. */
export async function sessionToken(authBase: string, accessToken: string | undefined): Promise<string> {
  if (accessToken) return accessToken
  const response = await fetch(`${authBase}/__dev__/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  })
  if (!response.ok) await refuse(response, "dev login")
  return (await response.json() as { access_token: string }).access_token
}

function get(session: AquillaSession, pathAndQuery: string): Promise<Response> {
  return fetch(`${session.authBase}/api/v2${pathAndQuery}`, {
    headers: { Authorization: `Bearer ${session.jwt}` },
  })
}

/** The organization named by `--org`: its numeric id, or its exact name among the operator's own. */
async function resolveOrg(session: AquillaSession, org: string): Promise<OrgItem> {
  if (/^[1-9][0-9]*$/.test(org)) {
    const response = await get(session, `/orgs/${org}`)
    if (!response.ok) await refuse(response, `organization ${org} is not reachable with this access token`)
    return await response.json() as OrgItem
  }
  const response = await get(session, "/orgs")
  if (!response.ok) await refuse(response, "listing the operator's organizations")
  const { orgs } = await response.json() as { orgs: OrgItem[] }
  const wanted = org.trim().toLowerCase()
  const matches = orgs.filter((item) => (item.name ?? "").trim().toLowerCase() === wanted)
  if (matches.length === 1) return matches[0]!
  const known = orgs.map((item) => `${item.name ?? "(unnamed)"} (${item.id})`).join(", ") || "none"
  throw new Error(matches.length === 0
    ? `No organization named "${org}" among the operator's: ${known}. Pass its id with --org <id>.`
    : `${matches.length} organizations are named "${org}": ${matches.map((item) => item.id).join(", ")}. Pass one id with --org <id>.`)
}

/** Other projects in the organization that already carry this name. */
async function sameNameProjects(session: AquillaSession, destination: Omit<Destination, "exists">): Promise<ProjectItem[]> {
  const wanted = destination.name.toLowerCase()
  const found: ProjectItem[] = []
  for (const archived of ["false", "true"]) {
    let cursor: string | null = null
    do {
      const query = new URLSearchParams({ orgId: String(destination.orgId), q: destination.name, limit: "50", archived })
      if (cursor) query.set("cursor", cursor)
      const response = await get(session, `/projects?${query}`)
      if (!response.ok) await refuse(response, "listing the organization's projects")
      const page = await response.json() as { projects: ProjectItem[]; nextCursor: string | null }
      for (const project of page.projects) {
        if (project.id !== destination.projectId && project.name.trim().toLowerCase() === wanted) found.push(project)
      }
      cursor = page.nextCursor
    } while (cursor)
  }
  return found
}

/**
 * Find out, without writing anything, that the project can be made: the
 * organization exists, no other project in it has the name, and a project
 * already at this id is the one an earlier run made.
 */
export async function checkDestination(
  session: AquillaSession,
  wanted: { readonly org: string; readonly projectId: string; readonly name: string },
): Promise<Destination> {
  const org = await resolveOrg(session, wanted.org)
  const base = { projectId: wanted.projectId, name: wanted.name, orgId: Number(org.id), orgName: org.name ?? `organization ${org.id}` }

  // The route answers 403 both for "no such project" and "not yours"; which
  // one it was shows when the project is created.
  const response = await get(session, `/projects/${encodeURIComponent(wanted.projectId)}`)
  let exists = false
  if (response.ok) {
    const project = await response.json() as ProjectItem
    if (Number(project.orgId) !== base.orgId) {
      throw new Error(`Project ${wanted.projectId} ("${project.name}") already exists in organization ${project.orgId}, not ${base.orgId} (${base.orgName}).`)
    }
    if (project.name !== wanted.name) {
      throw new Error(`Project ${wanted.projectId} already exists as "${project.name}", not "${wanted.name}". Rename it back, or pass --project-name "${project.name}".`)
    }
    exists = true
  } else if (response.status !== 403 && response.status !== 404) {
    await refuse(response, `looking for project ${wanted.projectId}`)
  }

  const others = await sameNameProjects(session, base)
  if (others.length > 0) {
    throw new Error(
      `${base.orgName} already has another project named "${wanted.name}" (${others.map((project) => project.id).join(", ")}). `
      + "This migration creates its own project and does not write into an existing one; rename or delete that project first.",
    )
  }
  return { ...base, exists }
}

/** Create the project, or confirm the one an earlier run made. */
export async function createDestination(session: AquillaSession, destination: Destination): Promise<void> {
  if (destination.exists) return
  const response = await fetch(`${session.authBase}/api/v2/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.jwt}` },
    body: JSON.stringify({ id: destination.projectId, name: destination.name, orgId: destination.orgId }),
  })
  if (response.status === 409) {
    throw new Error(`Project ${destination.projectId} already exists but this access token cannot open it. An earlier run by someone else made it; ask them for access or to run this one.`)
  }
  if (!response.ok) await refuse(response, `creating "${destination.name}" in ${destination.orgName}`)
}

interface LaneItem {
  readonly id: string
  readonly role: "source" | "target"
  readonly language: string | null
  readonly legacyTag: string | null
}

export interface LaneLanguagesResult {
  readonly source?: string
  readonly target?: string
  readonly updated: readonly ("source" | "target")[]
}

/**
 * Name the project's source and default target lanes when they are still blank.
 *
 * `POST /api/v2/projects` creates an unnamed source lane and `/migrate/ingest`
 * creates an unnamed default (`""`) target lane for Codex commits. Setting
 * their `language` via the app's own lane-edit route gives the UI, exports and
 * AI real language labels while leaving any language a maintainer later edited
 * untouched on re-runs.
 */
export async function setLaneLanguages(
  session: AquillaSession,
  projectId: string,
  languages: { readonly source?: string; readonly target?: string },
): Promise<LaneLanguagesResult> {
  const settingsResponse = await get(session, `/projects/${encodeURIComponent(projectId)}/settings`)
  if (!settingsResponse.ok) await refuse(settingsResponse, `reading lanes for project ${projectId}`)
  const { lanes = [] } = await settingsResponse.json() as { lanes?: LaneItem[] }

  const patchLane = async (lane: LaneItem, language: string): Promise<void> => {
    const response = await fetch(
      `${session.authBase}/api/v2/projects/${encodeURIComponent(projectId)}/lanes/${encodeURIComponent(lane.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.jwt}` },
        body: JSON.stringify({ language }),
      },
    )
    if (!response.ok) await refuse(response, `setting ${lane.role} lane language to "${language}"`)
  }

  const updated: ("source" | "target")[] = []
  const sourceLane = lanes.find((lane) => lane.role === "source")
  let source = sourceLane?.language?.trim() || undefined
  if (sourceLane && !source && languages.source) {
    await patchLane(sourceLane, languages.source)
    source = languages.source
    updated.push("source")
  }

  const targetLane =
    lanes.find((lane) => lane.role === "target" && lane.legacyTag === "") ??
    lanes.find((lane) => lane.role === "target")
  let target = targetLane?.language?.trim() || undefined
  if (targetLane && !target && languages.target) {
    await patchLane(targetLane, languages.target)
    target = languages.target
    updated.push("target")
  }

  return {
    ...(source ? { source } : {}),
    ...(target ? { target } : {}),
    updated,
  }
}
