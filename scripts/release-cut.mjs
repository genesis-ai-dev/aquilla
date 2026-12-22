// Acts on one release-plan.mjs result: builds the planned release branch by
// cherry-picking every ready PR (and every ready direct commit, in its dev
// position) onto the tagged base, pushes it, and posts the release notes as
// a commit comment, exactly as RELEASE-CUT.md says.
// It decides nothing; the plan already did. The Release cut workflow
// (.github/workflows/release-cut.yml) runs it after a tag push, on the hour,
// or when a person presses the button.
//
// The one thing it checks for itself is what no plan can know before the
// picks are made: after a catalog-only pick, whether every key the pick
// added to a locale catalog has its English source on the branch. A key
// that does not is left out of the pick and put back by the cut that
// brings its English (leaveOutOrphanKeys, finishCatalogPick below).
// Usage: node scripts/release-cut.mjs <plan.json> [--plan-only]
//   GITHUB_TOKEN   contents: write, to push the branch and post the comment
//   GITHUB_STEP_SUMMARY   optional; the run summary gets the same notes
import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { entryLabel, isLocaleCatalogOnly, NOT_A_PR, tally } from "./release-plan.mjs"
import {
  addedCatalogKeys,
  addedEnglishKeys,
  catalogWaitReason,
  dropCatalogKeys,
  ENGLISH_SOURCE_DIR,
  englishKeysIn,
  isLocaleCatalogModule,
  partialPickLine,
  restoreCatalogKeys,
} from "./release-catalog-keys.mjs"

const REPO = "genesis-ai-dev/aquilla"

const git = (args, opts = {}) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim()
const lines = (text) => text.split("\n").filter(Boolean)
// A catalog is 11,000 lines and a localization commit rewrites 18 of them:
// its diff does not fit execFileSync's default megabyte.
const BIG = { maxBuffer: 1024 * 1024 * 1024 }

// Dev order is `mergedAt`, compared as instants (the planner writes it with
// the merge's own UTC offset, and dev's merges come from several time
// zones). An entry without one is not ruled out, so a hand-built plan still
// gets an answer.
const mergedWhen = (entry) => (entry.mergedAt === undefined ? undefined : Date.parse(entry.mergedAt))
const sameEntry = (a, b) => (a.direct || b.direct ? a.sha === b.sha : a.number === b.number)
function mergedBefore(candidate, pr) {
  if (sameEntry(candidate, pr)) return false
  const merged = mergedWhen(candidate)
  const at = mergedWhen(pr)
  return merged === undefined || at === undefined || merged <= at
}

// The held PR a pick most likely needs: the newest PR merged to dev before
// `pr` that is not on the branch (held by the plan, or left unpicked by this
// cut so far) whose merged diff touches one of `paths`. A pick conflicts or
// comes out empty because the branch lacks something the PR's dev parent
// had, and below the PR the branch lacks exactly those PRs. Read off the
// `files` the plan carries per PR, never a GitHub call; a plan without
// files gives no hint. Dev order is mergedBefore, above.
//
// A held direct commit (pushed to dev with no PR) is a candidate like any
// held PR, and the likelier one when a pick touches the files it changed:
// the answer is then its short sha, since it has no number. `pr` itself may
// be a direct commit; two entries are the same one by sha when either is
// direct, by PR number otherwise.
export function dependencyHint(pr, paths, candidates) {
  const newestFirst = candidates
    .filter((candidate) => mergedBefore(candidate, pr))
    .reverse()
    .sort((a, b) => (mergedWhen(b) ?? 0) - (mergedWhen(a) ?? 0))
  const needed = newestFirst.find((candidate) => candidate.files?.some((file) => paths.includes(file)))
  if (!needed) return undefined
  return needed.direct ? entryLabel(needed) : needed.number
}

// `needs` as dependencyHint answers: a PR number, or a direct commit's short sha.
const needsLabel = (needs) => (typeof needs === "number" ? `#${needs}` : `direct commit ${needs}`)
const conflictReason = (paths, needs) => `pick conflict in ${paths.join(", ")}${needs === undefined ? "" : `; needs ${needsLabel(needs)}`}`
const emptyReason = (needs) => `empty pick: already in base, or needs ${needs === undefined ? "a held PR" : needsLabel(needs)}`
const RECORDED_REASON = "already in base; recorded with the next cut that picks something"

// An empty pick the plan can prove production already carries: the plan
// lists the PR's files and every candidate's, and no PR still off the
// branch touches any of them. "Needs a held PR" is then impossible (a change
// that only exists relative to a held PR shares a file with it), so the base
// has the change, put there by a hand-built release that picked without -x
// or carried the same fix as its own commit (2026.11.16.02 did both).
export function provablyInBase(pr, candidates) {
  if (!pr.files?.length) return false
  if (!candidates.every((candidate) => Array.isArray(candidate.files))) return false
  return dependencyHint(pr, pr.files, candidates) === undefined
}

// How a failed `git cherry-pick` left the repo. A pick git stopped on is
// still in progress (CHERRY_PICK_HEAD exists): with unmerged paths it is a
// conflict; with nothing staged and nothing changed it is an empty pick
// ("The previous cherry-pick is now empty" on stderr, but the state is
// what counts, not the wording). Anything else is not a pick outcome: no
// pick in progress (a bad sha), or a pick that staged its change and then
// failed to commit (no git identity).
function stoppedPick(run) {
  try {
    run(["rev-parse", "-q", "--verify", "CHERRY_PICK_HEAD"])
  } catch {
    return undefined
  }
  const unmerged = lines(run(["diff", "--name-only", "--diff-filter=U"]))
  if (unmerged.length) return { kind: "conflict", paths: unmerged }
  const staged = lines(run(["diff", "--cached", "--name-only"]))
  const changed = lines(run(["diff", "--name-only"]))
  if (!staged.length && !changed.length) return { kind: "empty", paths: [] }
  return undefined
}

// The English keys on the branch as it stands. Between picks the working
// tree is the branch tip, so the files are read where they lie.
function englishKeysOnBranch(root) {
  const dir = path.join(root, ENGLISH_SOURCE_DIR)
  if (!existsSync(dir)) return new Set()
  const modules = readdirSync(dir).filter((name) => name.endsWith(".ts") && !name.includes(".test."))
  return new Set(modules.flatMap((name) => englishKeysIn(readFileSync(path.join(dir, name), "utf8"))))
}

// The entries off the branch that bring the English source of `keys`:
// every candidate merged to dev before `pr` whose own diff adds one of them
// under src/lib/i18n/namespaces, oldest first, as entryLabel names them.
// The plan's `files` say which commits to open and the commits say the
// rest, so a PR that only touched a namespace is never named. A candidate
// git cannot read (a hand-built plan) is passed over.
function englishSourcesOf(keys, pr, candidates, run) {
  const wanted = new Set(keys)
  const brings = (candidate) => {
    if (!candidate.files?.some((file) => file.startsWith(`${ENGLISH_SOURCE_DIR}/`))) return false
    try {
      const diff = run(["diff", "--no-color", "--no-ext-diff", "-U0", `${candidate.sha}^1`, candidate.sha, "--", ENGLISH_SOURCE_DIR], BIG)
      return addedEnglishKeys(diff).some((key) => wanted.has(key))
    } catch {
      return false
    }
  }
  const oldestFirst = candidates
    .filter((candidate) => mergedBefore(candidate, pr))
    .filter(brings)
    .sort((a, b) => (mergedWhen(a) ?? 0) - (mergedWhen(b) ?? 0))
  return [...new Set(oldestFirst.map(entryLabel))]
}

const partialEntry = (pr, keys, needs) => ({ ...pr, kind: "partial", leftOut: { keys, needs }, why: catalogWaitReason(keys, needs) })

// Runs after a pick has landed. When the pick was catalog-only (every file
// a generated locale catalog or one of its two JSON sidecars), each key it
// added to a catalog module must have its English source on the branch:
// the catalogs are typed against the English keys, and one key without a
// source fails `pnpm run build` in every locale (2026-12-11, 07baa5987
// picked around the held #2360). Such a key belongs to a PR the cut left
// behind. Its lines are taken out of the catalogs and the pick is amended:
// the marker that replaces the -x line keeps the commit in the plan, with
// the keys still owed and the held entries their English is in.
//
// Only the catalog modules are touched. The hash sidecar keeps the pick's
// lines for those keys: later commits append below them, and taking them
// out is the conflict that held #2075 and #2124 on 2026-11-20. Nothing the
// release branch builds reads the sidecar.
//
// Returns the entry as the held line names it, or undefined when nothing
// was left out and the pick stands exactly as git made it.
function leaveOutOrphanKeys(pr, { run, root, candidates }) {
  const files = lines(run(["diff", "--name-only", "--no-renames", "HEAD^", "HEAD"]))
  const modules = files.filter(isLocaleCatalogModule)
  if (!modules.length || !isLocaleCatalogOnly(files)) return undefined
  const english = englishKeysOnBranch(root)
  const added = addedCatalogKeys(run(["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U0", "HEAD^", "HEAD", "--", ...modules], BIG))
  const orphans = new Set()
  for (const [file, keys] of added) {
    const missing = keys.filter((key) => !english.has(key))
    if (!missing.length) continue
    const target = path.join(root, file)
    writeFileSync(target, dropCatalogKeys(readFileSync(target, "utf8"), missing))
    run(["add", "--", file])
    for (const key of missing) orphans.add(key)
  }
  if (!orphans.size) return undefined
  const keys = [...orphans]
  const needs = englishSourcesOf(keys, pr, candidates, run)
  const provenance = `(cherry picked from commit ${pr.sha})`
  const marker = partialPickLine(pr.sha, keys, needs)
  const message = run(["log", "-1", "--format=%B"])
  // --allow-empty: a pick that added nothing but those keys still has to
  // leave its marker, or the plan would never learn what is owed.
  const amended = message.includes(provenance) ? message.replace(provenance, () => marker) : `${message}\n\n${marker}`
  run(["commit", "--amend", "--allow-empty", "-q", "-m", amended])
  return partialEntry(pr, keys, needs)
}

// The other half: a catalog entry the plan lists with `leftOut` was picked
// in part by an earlier cut, and the base already carries the rest of it,
// so it is not cherry-picked again (its sidecar hunk would conflict with
// everything appended since). The keys whose English source is on the
// branch by now are put back from the dev commit's own catalogs, each in
// its place, as one commit with the dev commit's message and author. When
// that was all of them the commit ends with the -x line and the entry is
// released like any pick; otherwise it carries a new marker with what is
// still owed. With nothing to put back, nothing is committed.
function finishCatalogPick(pr, { run, root, candidates }) {
  const english = englishKeysOnBranch(root)
  const owed = pr.leftOut.keys
  const back = owed.filter((key) => english.has(key))
  const remaining = owed.filter((key) => !english.has(key))
  const needs = remaining.length ? englishSourcesOf(remaining, pr, candidates, run) : []
  if (!back.length) return { partial: partialEntry(pr, remaining, needs) }
  const modules = lines(run(["diff", "--name-only", "--no-renames", `${pr.sha}^1`, pr.sha])).filter(isLocaleCatalogModule)
  for (const file of modules) {
    const target = path.join(root, file)
    // A catalog the branch lacks, or the dev commit removed, has nothing to take.
    if (!existsSync(target)) continue
    let theirs
    try {
      theirs = run(["show", `${pr.sha}:${file}`], BIG)
    } catch {
      continue
    }
    const ours = readFileSync(target, "utf8")
    const { text } = restoreCatalogKeys(ours, theirs, back)
    if (text === ours) continue
    writeFileSync(target, text)
    run(["add", "--", file])
  }
  const [author, date, message] = run(["log", "-1", "--format=%an <%ae>%x1f%aI%x1f%B", pr.sha]).split("\x1f")
  const mark = remaining.length ? partialPickLine(pr.sha, remaining, needs) : `(cherry picked from commit ${pr.sha})`
  run(["commit", "--allow-empty", "-q", `--author=${author}`, `--date=${date}`, "-m", `${message.trim()}\n\n${mark}`])
  return remaining.length ? { partial: partialEntry(pr, remaining, needs) } : { picked: pr }
}

// Picks each PR, in order, onto a new branch at `base`. A pick that does not
// land is reported as held rather than failing the cut (the PR behind it on
// dev may still apply), in one of two ways a person can act on:
//
// - conflict: git stopped on unmerged paths. The pick is aborted, and the
//   entry names the paths and, when the plan's files show one, the held PR
//   the change was built on ("needs #N"): approving that PR is the fix.
// - empty: git stopped with nothing to commit. Either the base already
//   carries the change, or the change only exists relative to a held PR
//   (a revert of one, say) and vanishes against the base.
//   When the plan proves the first (provablyInBase), the pick is committed
//   empty: its -x provenance is the record the planner reads, so the PR
//   stops appearing on every cut. Four PRs sat on every cut from 2026-11-16
//   as "empty pick" waiting for a person to record them by hand, and
//   nothing said how. Such a PR is `recorded`, not `picked`: it adds
//   nothing to the release, and a branch of nothing but records is not cut.
//   Otherwise the pick is skipped, never committed empty: provenance on a
//   change production lacks would mark the PR released. It is reported on
//   every cut until the held PR it needs ships.
//
// A pick that lands can still be held in part. `partial` is a catalog-only
// pick less the catalog keys whose English source is not on the branch
// (leaveOutOrphanKeys), or an entry an earlier cut picked that way and
// this one could not finish (finishCatalogPick). It is listed as held with
// the keys and the held entries they need. Like a record, it adds no PR to
// the release, and a branch of nothing else is not cut.
//
// `held` is the plan's held list, with files: the candidates for "needs",
// together with the entries this cut has already left unpicked or partial.
//
// A merge commit is picked with -m 1 (its dev side); a squash commit, and a
// commit pushed straight to dev, has one parent and is picked as is. -x
// records the dev sha in the body, which is how release-plan.mjs later
// proves production carries the PR, and for a direct commit, which has no
// PR number in its subject, the only way it can.
export function buildReleaseBranch({ branch, base, prs, held = [], cwd, env }) {
  const run = (args, opts = {}) => git(args, { cwd, env, ...opts })
  run(["checkout", "-q", "-B", branch, base])
  const root = run(["rev-parse", "--show-toplevel"])
  const picked = []
  const unpicked = []
  const recorded = []
  const partial = []
  for (const pr of prs) {
    const candidates = [...held, ...unpicked, ...partial]
    if (pr.leftOut) {
      const finished = finishCatalogPick(pr, { run, root, candidates })
      if (finished.picked) picked.push(finished.picked)
      else partial.push(finished.partial)
      continue
    }
    const parents = run(["rev-list", "--parents", "-n", "1", pr.sha]).split(" ").length - 1
    const args = ["cherry-pick", "-x", ...(parents > 1 ? ["-m", "1"] : []), pr.sha]
    try {
      run(args)
    } catch (error) {
      const stopped = stoppedPick(run)
      // Not a pick outcome (no git identity, a bad sha): the cut's own
      // failure, never filed as the PR's. Leave nothing in progress and
      // fail loud; the workflow reports it.
      if (!stopped) {
        try {
          run(["cherry-pick", "--abort"])
        } catch {
          // Nothing was in progress.
        }
        throw error
      }
      if (stopped.kind === "conflict") {
        run(["cherry-pick", "--abort"])
        const needs = dependencyHint(pr, stopped.paths, candidates)
        unpicked.push({ ...pr, kind: "conflict", paths: stopped.paths, ...(needs === undefined ? {} : { needs }), why: conflictReason(stopped.paths, needs) })
      } else if (provablyInBase(pr, candidates)) {
        // Finishes the stopped pick as an empty commit; the message git
        // prepared already ends with the -x provenance line.
        run(["commit", "--allow-empty", "--no-edit"])
        recorded.push({ ...pr, kind: "recorded", why: RECORDED_REASON })
      } else {
        run(["cherry-pick", "--skip"])
        const needs = dependencyHint(pr, pr.files ?? [], candidates)
        unpicked.push({ ...pr, kind: "empty", paths: [], ...(needs === undefined ? {} : { needs }), why: emptyReason(needs) })
      }
      continue
    }
    const inPart = leaveOutOrphanKeys(pr, { run, root, candidates })
    if (inPart) partial.push(inPart)
    else picked.push(pr)
  }
  return { sha: run(["rev-parse", "HEAD"]), picked, unpicked, recorded, partial }
}

// A held or unpicked entry as the notes and the run summary name it: a PR by
// number; a direct commit by short sha and subject, because it has no PR
// page to open and the sha alone tells a person nothing.
const heldLabel = (entry) => (entry.direct && entry.subject ? `${entryLabel(entry)} "${entry.subject}"` : entryLabel(entry))

// What a person does about a direct commit held as "not a PR". There is no
// PR to carry `release:approved`, so the sign-off is the pick itself.
export const DIRECT_HELD_NOTE =
  "A direct commit has no PR to label: it stays held until a person picks it onto a release branch with `git cherry-pick -x <sha>` (docs/RELEASE-RISK-GATES.md, Cut)."

// What a person does about catalog keys a pick left out: nothing to the
// commit itself. The entry it names after "needs" is the one to release.
export const CATALOG_WAIT_NOTE =
  "Catalog keys left out are translations whose English string is in a held PR. The rest of that commit is on the release line; the keys follow the PR they need onto it, and nobody picks them by hand (docs/RELEASE-RISK-GATES.md, Cut)."

// RELEASE-CUT.md "Release notes template". titles maps PR number to title; a
// missing title prints as "(title unavailable)" rather than failing the cut.
// A direct commit's row carries its short sha and its subject, which the
// plan holds, so it needs no title lookup.
export function releaseNotes(plan, titles = {}) {
  const areas = plan.areas?.length ? ` · areas: ${plan.areas.join(", ")}` : ""
  const direct = plan.prs.filter((pr) => pr.direct).length
  const count = `${plan.prs.length - direct} PRs${direct ? ` + ${direct} direct commit${direct === 1 ? "" : "s"}` : ""}`
  const lines = [`## Release ${plan.branch} · ${count}${areas}`, ""]
  const title = (pr) => ((pr.direct ? pr.subject : titles[pr.number]) ?? "(title unavailable)").replaceAll("|", "\\|")
  lines.push("| PR | Title | Walk @ head sha | Areas |", "| --- | --- | --- | --- |")
  for (const pr of plan.prs) {
    const walk = pr.walk === "none" ? (pr.direct ? "none (locale catalogs, no PR)" : "none (docs only)") : pr.walk
    lines.push(`| ${entryLabel(pr)} | ${title(pr)} | ${walk} | ${pr.areas.length ? pr.areas.join(", ") : "—"} |`)
  }
  const recorded = plan.recorded ?? []
  if (recorded.length) {
    lines.push("", `**Recorded, no change:** ${recorded.map((pr) => entryLabel(pr)).join(", ")}. Production already carried these; the empty pick is the record.`)
  }
  const held = plan.held ?? []
  if (held.length) {
    lines.push("", `**Held, not in this release:** ${held.map((pr) => `${heldLabel(pr)} (${pr.why})`).join(", ")}.`)
    if (held.some((pr) => !pr.direct)) lines.push("A held PR joins the next cut once its gate is green or it carries the `release:approved` label.")
    if (held.some((pr) => pr.direct && pr.why.startsWith(NOT_A_PR))) lines.push(DIRECT_HELD_NOTE)
    if (held.some((pr) => pr.leftOut)) lines.push(CATALOG_WAIT_NOTE)
  }
  return lines.join("\n")
}

// One line per PR the cut could not pick, with the same reason the held
// line carries, so the run summary says which PR and why before anyone
// opens the notes.
export function unpickedReport(unpicked) {
  return unpicked.map((pr) => `- ${heldLabel(pr)}: ${pr.why}`).join("\n")
}

// The run summary of a plan that cuts nothing. A direct commit the plan
// holds is named here as well: no PR page shows it waiting, so the cut's
// own output is the only place a person will ever see it.
//
// An entry waiting with catalog keys left out is named too, under its own
// heading: it waits for the PR its reason names, not for a pick by hand.
export function noCutSummary(plan) {
  const head = `No cut: ${plan.reason}.`
  const held = plan.held ?? []
  const waiting = held.filter((entry) => entry.leftOut)
  const direct = held.filter((entry) => entry.direct && !entry.leftOut)
  const byHand = direct.length ? `\n\nDirect commits on dev waiting for a person:\n${unpickedReport(direct)}\n\n${DIRECT_HELD_NOTE}` : ""
  const forEnglish = waiting.length ? `\n\nCatalog keys waiting for their English source:\n${unpickedReport(waiting)}\n\n${CATALOG_WAIT_NOTE}` : ""
  return `${head}${byHand}${forEnglish}`
}

// The run summary's opening, before the notes: what landed, and when a
// pick did not, which PR and why. "No cut" here is not a conflict verdict:
// each unpicked PR carries its own reason.
//
// A catalog pick that landed less some keys is counted and listed apart
// ("picked in part"): its commit is on the branch, and its reason names
// the held entry the keys wait for.
export function cutSummary(plan, built) {
  const partial = built.partial ?? []
  const report = unpickedReport(built.unpicked)
  if (!built.picked.length) {
    return `No cut: none of the ${tally(plan.prs, "ready")} could be picked onto \`${plan.base}\`:\n${unpickedReport([...built.unpicked, ...partial])}`
  }
  const notPicked = built.unpicked.length ? `, ${built.unpicked.length} not picked` : ""
  const inPart = partial.length ? `, ${partial.length} picked in part` : ""
  const head = `Cut \`${plan.branch}\` at \`${built.sha}\` (${built.picked.length} picked onto \`${plan.base}\`${notPicked}${inPart}).`
  const notPickedList = built.unpicked.length ? `\n\nNot picked by this cut:\n${report}` : ""
  const inPartList = partial.length ? `\n\nPicked in part:\n${unpickedReport(partial)}` : ""
  return `${head}${notPickedList}${inPartList}`
}

async function githubApi(path, { token, method = "GET", body }) {
  const response = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    body: body && JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`GitHub ${method} ${path} failed: HTTP ${response.status}`)
  return response.json()
}

// Titles for the PRs only: a direct commit has no PR to ask about, and its
// subject is already in the plan.
async function prTitles(prs, token) {
  const titles = {}
  await Promise.all(prs.filter((pr) => !pr.direct).map(async ({ number }) => {
    try {
      titles[number] = (await githubApi(`/pulls/${number}`, { token })).title
    } catch {
      // Left out: releaseNotes prints a placeholder instead.
    }
  }))
  return titles
}

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`)
  console.log(text)
}

async function main() {
  const [planPath] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
  const planOnly = process.argv.includes("--plan-only")
  const token = process.env.GITHUB_TOKEN
  const plan = JSON.parse(readFileSync(planPath, "utf8"))

  if (!plan.cut) {
    summary(noCutSummary(plan))
    return
  }

  const allPrs = [...plan.prs, ...(plan.held ?? [])]
  const titles = token ? await prTitles(allPrs, token) : {}
  if (planOnly) {
    summary(`Plan only, nothing pushed. A cut would create \`${plan.branch}\` from \`${plan.base}\`.\n\n${releaseNotes(plan, titles)}`)
    return
  }

  // Hard stop: two runs raced, or a person already cut by hand. Never
  // overwrite it or guess the next -NN.
  const existing = git(["ls-remote", "--heads", "origin", plan.branch])
  if (existing) throw new Error(`${plan.branch} already exists on origin; not overwriting it.`)

  const built = buildReleaseBranch({ branch: plan.branch, base: plan.base, prs: plan.prs, held: plan.held ?? [] })
  const held = [...(plan.held ?? []), ...built.unpicked, ...built.partial]
  if (!built.picked.length) {
    // Nothing to release: the records and the partial picks stay local and
    // are made again by the next cut that has a pick to carry them.
    const waiting = [...held, ...built.recorded]
    summary(`${cutSummary(plan, { ...built, unpicked: [...built.unpicked, ...built.recorded] })}\n\n${releaseNotes({ ...plan, prs: [], held: waiting }, titles)}`)
    return
  }
  const effective = { ...plan, sha: built.sha, prs: built.picked, held, recorded: built.recorded }
  const notes = releaseNotes(effective, titles)

  execFileSync("git", ["push", "origin", `${built.sha}:refs/heads/${plan.branch}`], { stdio: "inherit" })
  await githubApi(`/commits/${built.sha}/comments`, { token, method: "POST", body: { body: notes } })
  summary(`${cutSummary(plan, built)}\n\n${notes}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
