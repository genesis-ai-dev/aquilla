// Fills the release planner's `walk` field from the QA bot's PR comments.
// Kept apart from release-plan.mjs on purpose: this is the only part of the
// planner that calls the GitHub API, so a lookup bug can't hide inside the
// slicing logic, and the slicing logic stays testable with no network.
import { APPROVED_LABEL, AREA_GATES, gateEnabled } from "./release-risk.mjs"

const REPO = "genesis-ai-dev/aquilla"

// PR-BOT.md's heading and verdict line: "## Bot walk — PR <n> @ <sha>"
// followed by a line opening "**PASS**", "**FAIL**", "**FLAKY**",
// "**BLOCKED**", or "**NOT CHECKED**". <sha> is the PR's own head sha, not
// the dev merge commit. The bot writes it full or abbreviated (7+ hex),
// sometimes in backticks, and a re-walk adds a note in parentheses after it
// ("@ <sha> (rewalk)"); all of those are the same walk heading.
//
// From 2026-11-06 the bot's comments open with a machine marker instead,
// "<!-- aquilla-qa-walk <sha> -->" (also "sha=<sha>", or no sha at all), and
// the heading, when there is one, reads "## QA walk — #<n> @ <sha>". Both
// are read here. For six days the planner read neither, so every walked PR
// held as "walk unknown" (release cut of 2026-11-12: 58 of 82 PRs).
const WALK_MARKER = /^<!-- aquilla-qa-walk(?: (?:sha=)?([0-9a-f]{7,40}))? -->\s*$/m
const WALK_HEADING = /^## (?:Bot|QA) walk — (?:PR )?#?(\d+) @ `?([0-9a-f]{7,40})`?(?: \([^)\n]*\))?\s*$/m

// A PASS can carry a qualifier, inside the bold or right after it:
// "**PASS (test level only)**", "**PASS** (test level only)". That is the
// bot saying it passed what it ran without walking a live preview. It is
// captured, never read as a plain PASS (see `walkOf`).
//
// One qualifier has a meaning of its own, NEEDS_DESKTOP: the walk left a
// claim that only the real desktop app can show (e2e/journeys/PR-BOT.md, "A
// desktop-only claim…"). "**PASS (needs the desktop app)**" when the claims
// it could walk passed, "**NOT CHECKED (needs the desktop app)**" when every
// claim was such a one. Either reads as `desktop`, which waits for a person
// (see `walkOf`). Before 2026-12-11 the second was a plain NOT CHECKED, so a
// PR whose every claim was native-only shipped with nobody having looked.
//
// No other verdict takes a qualifier, and NOT CHECKED takes only that one,
// inside the bold: anything else written with a qualifier stays unread, as
// before.
export const NEEDS_DESKTOP = "needs the desktop app"
const VERDICT_LINE = /^\*\*(PASS|FAIL|FLAKY|BLOCKED|NOT CHECKED)(?: \(([^)*\n]+)\))?\*\*(?: \(([^)\n]+)\))?/
const isNeedsDesktop = (qualifier) => typeof qualifier === "string" && qualifier.trim().toLowerCase() === NEEDS_DESKTOP

// FLAKY and BLOCKED both mean the bot could not prove the outcome; the
// release planner holds on either exactly like a FAIL. NOT CHECKED means the
// bot found no UI claim to walk (a scripts/CLI-only diff, same idea as
// isDocsOrTestOnly's path check in release-plan.mjs, just caught here
// instead because the diff isn't purely docs/test files) — that's not a
// hold, it's the bot correctly declining to invent a PASS.
export function normalizeVerdict(verdict) {
  if (verdict === "PASS") return "PASS"
  if (verdict === "NOT CHECKED") return "none"
  return "fail"
}

// The planner's walk value for one parsed comment. A qualified PASS is
// "partial": the PR had a UI claim and nobody saw it in a browser, so it
// holds (prHolds passes only PASS and none) with a reason that says why,
// instead of "unknown", which reads as "the bot never came".
//
// The NEEDS_DESKTOP qualifier is "desktop": a claim was left for the real
// desktop app, which no browser walk can open. It holds under `fail-only`
// and `strict` until a person who checked the desktop app posts a plain
// PASS walk for the same head (walkFromComments: a plain verdict always
// outranks a qualified one). `release:approved` does not clear it, like
// every other walk hold.
export function walkOf(parsed) {
  if (isNeedsDesktop(parsed.qualifier)) return "desktop"
  return parsed.qualifier ? "partial" : normalizeVerdict(parsed.verdict)
}

function nonBlankLinesAfter(body, match) {
  return body.slice(match.index + match[0].length).split("\n").map((line) => line.trim()).filter(Boolean)
}

// Parses one comment body. Returns null for a comment that isn't a bot-walk
// comment, or whose verdict line doesn't parse, rather than guessing.
//
// With a marker, the walk is what follows the marker: an optional heading
// on the next line (the PR number, and the sha when the marker has none),
// then the verdict line. A marker names no PR, so `prNumber` is null unless
// a heading gives one; the head-sha match in lookupPr is what ties the
// comment to the PR either way. A marker and a heading that name different
// commits are not a walk of either. Without a marker it is the heading
// anywhere in the body, then the verdict line, as it always was.
export function parseWalkComment(body) {
  if (typeof body !== "string") return null
  const marker = WALK_MARKER.exec(body)
  let prNumber = null
  let sha = marker?.[1] ?? null
  let lines
  if (marker) {
    lines = nonBlankLinesAfter(body, marker)
    const heading = lines.length ? WALK_HEADING.exec(lines[0]) : null
    if (heading) {
      if (sha && !sha.startsWith(heading[2]) && !heading[2].startsWith(sha)) return null
      prNumber = Number(heading[1])
      sha ??= heading[2]
      lines = lines.slice(1)
    }
  } else {
    const heading = WALK_HEADING.exec(body)
    if (!heading) return null
    prNumber = Number(heading[1])
    sha = heading[2]
    lines = nonBlankLinesAfter(body, heading)
  }
  if (!sha) return null
  const match = lines.length ? VERDICT_LINE.exec(lines[0]) : null
  if (!match) return null
  const [, verdict, inside, after] = match
  let qualifier
  if (verdict === "PASS") qualifier = inside ?? after
  else if (inside !== undefined) {
    if (verdict !== "NOT CHECKED" || !isNeedsDesktop(inside)) return null
    qualifier = inside
  }
  return { prNumber, sha, verdict, ...(qualifier ? { qualifier } : {}) }
}

// Who may post a walk the planner believes. Anyone with a GitHub account can
// comment on a pull request in a public repository, so the marker or the
// heading alone must never ship a PR (a stranger's "**PASS**" on a head the
// bot failed) or hold one (a stranger's "**FAIL**"). The walk is posted by a
// person's own agent under that person's identity (e2e/journeys/PR-BOT.md),
// so the rule is the author's standing in this repository as GitHub reports
// it on the comment: an organization member, the owner, or an invited
// collaborator. WALK_TRUSTED_LOGINS (a repository variable, comma separated)
// adds exact logins on top, for a GitHub App or a reporter GitHub does not
// report as a member. Same idea as JEV_TRUSTED_LOGINS in
// release-deploy-check.mjs.
export const WALK_TRUSTED_ASSOCIATIONS = ["OWNER", "MEMBER", "COLLABORATOR"]

export function walkTrustedLogins(env = process.env) {
  return (env.WALK_TRUSTED_LOGINS ?? "").split(",").map((login) => login.trim()).filter(Boolean)
}

export function isTrustedWalkAuthor(comment, trustedLogins = []) {
  if (WALK_TRUSTED_ASSOCIATIONS.includes(comment?.author_association)) return true
  const login = comment?.user?.login
  return typeof login === "string" && trustedLogins.includes(login)
}

async function githubApi(path, { repo, token, fetchImpl }) {
  const response = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
  })
  if (!response.ok) throw new Error(`GitHub request failed: HTTP ${response.status}`)
  return response.json()
}

async function listComments(prNumber, opts) {
  const comments = []
  for (let page = 1; page <= 20; page++) {
    const rows = await githubApi(`/issues/${prNumber}/comments?per_page=100&page=${page}`, opts)
    if (!Array.isArray(rows)) break
    comments.push(...rows)
    if (rows.length < 100) break
  }
  return comments
}

// Resolves one dev-branch merge commit to the PR it closed: its walk
// verdict and whether a person signed it off for release. `walk` is
// `unknown` in every case where a verdict isn't possible yet: no associated
// PR, no matching comment, or a comment whose sha is stale because the walk
// ran before a later push. When several walks name the head sha (a re-walk
// after a fixture change, say), the newest one wins. Only a trusted author's
// comments are walks at all (isTrustedWalkAuthor). `partial` is a PASS the
// bot qualified ("test level only") with no plain verdict on that head; it
// holds like `unknown`. `desktop` is a walk that left a claim for the real
// desktop app, again with no plain verdict on that head; it waits for a
// person (walkOf). `approved` is the
// `release:approved` label (release-risk.mjs): the manual QA path's
// sign-off, read off the same /pulls response so it costs no extra call.
export async function lookupPr({ mergeSha, repo = REPO, token, fetchImpl = fetch, trustedLogins = walkTrustedLogins() }) {
  const opts = { repo, token, fetchImpl }
  // The commit subject often carries the PR number too, but not reliably for
  // a squash merge; this endpoint is what actually resolves it, along with
  // the PR's head sha (also not derivable from a squash commit on dev).
  const associated = await githubApi(`/commits/${mergeSha}/pulls`, opts)
  const candidates = Array.isArray(associated) ? associated : []
  const pr = candidates.find((candidate) => candidate.merge_commit_sha === mergeSha) ?? candidates[0]
  if (!pr?.number || !pr.head?.sha) return { walk: "unknown", approved: false, gates: [] }
  const labels = Array.isArray(pr.labels) ? pr.labels.map((label) => label?.name) : []
  const approved = labels.includes(APPROVED_LABEL)

  const walk = walkFromComments(await listComments(pr.number, opts), { number: pr.number, headSha: pr.head.sha, trustedLogins })
  const gates = await passedGates(pr.head.sha, opts)
  return { walk, approved, gates }
}

// The planner's walk value for one PR at one head, from its comments in the
// order GitHub lists them (oldest first). Shared with release-walk-status.mjs,
// which reports the same value on the PR as the `qa-walk` commit status, so
// what a PR shows before it merges is what the planner will read after.
export function walkFromComments(comments, { number, headSha, trustedLogins = [] }) {
  let latest = null
  for (const comment of comments) {
    // Read nothing from an author who may not decide: not a PASS, not a FAIL.
    if (!isTrustedWalkAuthor(comment, trustedLogins)) continue
    const parsed = parseWalkComment(comment.body)
    if (!parsed || !headSha.startsWith(parsed.sha)) continue
    if (parsed.prNumber !== null && parsed.prNumber !== number) continue
    // A qualified verdict left something unseen (no browser at all, or a
    // claim for the desktop app), so it says nothing a plain verdict on the
    // same head did not: a later one never undoes a live PASS, and never
    // softens a FAIL. That is also what gives a person the last word on a
    // `desktop` walk: their plain PASS stands, even if the bot walks the
    // head again.
    if (parsed.qualifier && latest && !latest.qualifier) continue
    latest = parsed
  }
  return latest ? walkOf(latest) : "unknown"
}

/** Every comment on a PR, oldest first (20 pages at most). */
export function prComments(prNumber, { repo = REPO, token, fetchImpl = fetch }) {
  return listComments(prNumber, { repo, token, fetchImpl })
}

// The areas whose gate check (release-risk.mjs AREA_GATES) concluded
// `success` on the PR's head sha. The check-runs API lists newest first, so
// the first run seen per name is the one that counts; a re-run that failed
// after an earlier pass does not pass. Read from the head sha, never the
// merge commit: the gate ran on the PR, and that is the code that merged.
//
// Only a run GitHub Actions itself produced counts (`app.slug`): any other
// GitHub App with checks:write on the repo could post a check named
// `replay-gate`. The workflow that produced it is read from base
// (risk-label.yml checks out the base sha for the classifier) and the
// gate's own files are a holding area with no gate (release-risk.mjs
// GATE_MACHINERY), so a PR cannot edit the harness and pass itself.
export const GATE_PRODUCER = "github-actions"

export async function passedGates(headSha, opts) {
  const names = new Map(Object.entries(AREA_GATES).map(([area, name]) => [name, area]))
  const latest = new Map()
  for (let page = 1; page <= 5; page++) {
    const body = await githubApi(`/commits/${headSha}/check-runs?per_page=100&page=${page}`, opts)
    const runs = Array.isArray(body?.check_runs) ? body.check_runs : []
    for (const run of runs) {
      if (!names.has(run?.name) || latest.has(run.name)) continue
      latest.set(run.name, run.app?.slug === GATE_PRODUCER ? run.conclusion : "untrusted-producer")
    }
    if (runs.length < 100) break
  }
  // A gate behind a switch (release-risk.mjs GATE_SWITCHES) counts only while
  // its repository variable is `on` in the planner's environment.
  const passed = []
  for (const [name, area] of names) if (latest.get(name) === "success" && gateEnabled(area, opts.env)) passed.push(area)
  return passed
}

export async function lookupWalk(options) {
  return (await lookupPr(options)).walk
}

// Fills `walk` and `approved` for every PR. A docs/test-only PR is already
// "none" from isDocsOrTestOnly, but its label still has to be read (a
// person can approve anything), so every PR gets the one lookup. One PR's
// lookup failing never blocks the others; it just stays "unknown", which
// holds.
//
// A direct commit (`direct: true`, pushed to dev with no PR) is passed
// through with no lookup: it has no walk comment and no label to find.
// GitHub answers the commit → PR question with an empty list for one today
// (checked 2026-11-20), and should it ever name a PR that merely contains
// the sha, that PR's walk and `release:approved` label are not the
// commit's own. prHolds reads neither for a direct commit.
export async function fillWalks(prs, opts) {
  return Promise.all(prs.map(async (pr) => {
    if (pr.direct) return pr
    try {
      const { walk, approved, gates } = await lookupPr({ ...opts, mergeSha: pr.sha })
      return { ...pr, walk: pr.walk === "none" ? "none" : walk, approved, gates }
    } catch {
      return pr
    }
  }))
}
