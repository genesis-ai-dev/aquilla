import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { devNull, tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { buildReleaseBranch, CATALOG_WAIT_NOTE, cutSummary, dependencyHint, DIRECT_HELD_NOTE, noCutSummary, releaseNotes, unpickedReport } from "./release-cut.mjs"
import { planRelease, unreleasedPrs } from "./release-plan.mjs"
import { holdNudge } from "./release-hold-nudge.mjs"
import { catalogKeysIn, englishKeysIn, partialPickLine } from "./release-catalog-keys.mjs"
import { catalogFileIssue, catalogModuleText } from "./locale-catalog-shape.mjs"

const plan = {
  cut: true,
  reason: "4 ready PR(s), 0 held, no release in flight",
  branch: "release/2026/09/24-02",
  base: "b45e",
  areas: ["sync"],
  prs: [
    { number: 771, walk: "PASS", areas: [] },
    { number: 772, walk: "PASS", areas: ["sync"] },
    { number: 773, walk: "PASS", areas: [] },
    { number: 774, walk: "none", areas: [] },
  ],
  held: [],
}

describe("releaseNotes", () => {
  it("follows RELEASE-CUT.md's template", () => {
    const titles = { 771: "Remove Inworld companion preset", 772: "Comment thread polish", 773: "Export raw mode fix", 774: "Retention tab copy" }
    expect(releaseNotes(plan, titles)).toBe([
      "## Release release/2026/09/24-02 · 4 PRs · areas: sync",
      "",
      "| PR | Title | Walk @ head sha | Areas |",
      "| --- | --- | --- | --- |",
      "| #771 | Remove Inworld companion preset | PASS | — |",
      "| #772 | Comment thread polish | PASS | sync |",
      "| #773 | Export raw mode fix | PASS | — |",
      "| #774 | Retention tab copy | none (docs only) | — |",
    ].join("\n"))
  })

  it("lists the held PRs with why, after the table, and drops empty areas", () => {
    const withHeld = {
      ...plan,
      areas: [],
      prs: [{ number: 801, walk: "PASS", areas: [] }],
      held: [
        { number: 800, why: "touches migration" },
        { number: 802, why: "walk fail" },
        { number: 803, why: "pick conflict in src/lib/i18n/namespaces/org.ts; needs #800" },
        { number: 804, why: "empty pick: already in base, or needs a held PR" },
      ],
    }
    const notes = releaseNotes(withHeld, { 801: "Add a column | safely" })
    expect(notes).toContain("## Release release/2026/09/24-02 · 1 PRs\n\n")
    expect(notes).toContain("| #801 | Add a column \\| safely | PASS | — |")
    expect(notes).toContain(
      "**Held, not in this release:** #800 (touches migration), #802 (walk fail), #803 (pick conflict in src/lib/i18n/namespaces/org.ts; needs #800), #804 (empty pick: already in base, or needs a held PR).",
    )
    expect(notes).toMatch(/release:approved/)
  })

  it("prints a placeholder when a title could not be fetched", () => {
    expect(releaseNotes(plan, {})).toContain("| #771 | (title unavailable) | PASS | — |")
  })

  // A commit pushed straight to dev has no PR page: the notes carry its
  // short sha and its own subject, and a held one gets the sentence that
  // says what a person does, since there is nothing to label.
  it("gives a direct commit a row by short sha and subject, and says how a held one is released", () => {
    const notes = releaseNotes(
      {
        ...plan,
        areas: [],
        prs: [
          { number: 801, walk: "PASS", areas: [] },
          { direct: true, sha: "8ddd5c959f00d", subject: "chore(i18n): localize progress | recovery", walk: "none", areas: [] },
        ],
        held: [{ direct: true, sha: "cafabc90f00d", subject: "fix(desktop): restore the logo", why: "not a PR" }],
      },
      { 801: "Add a column" },
    )
    expect(notes).toBe([
      "## Release release/2026/09/24-02 · 1 PRs + 1 direct commit",
      "",
      "| PR | Title | Walk @ head sha | Areas |",
      "| --- | --- | --- | --- |",
      "| #801 | Add a column | PASS | — |",
      "| 8ddd5c959 | chore(i18n): localize progress \\| recovery | none (locale catalogs, no PR) | — |",
      "",
      '**Held, not in this release:** cafabc90f "fix(desktop): restore the logo" (not a PR).',
      DIRECT_HELD_NOTE,
    ].join("\n"))
  })
})

// Since 2026-10-31 every hourly run ended in "No cut: every ready PR
// conflicted with the base" while one of the two "conflicts" was an empty
// pick. The summary now carries each PR's own reason, so a person can act
// on it (approve the held PR it names) without a scratch worktree.
describe("cutSummary", () => {
  const unpicked = [
    { number: 1744, why: "pick conflict in src/lib/i18n/namespaces/org.ts; needs #1743" },
    { number: 1752, why: "empty pick: already in base, or needs #1750" },
  ]

  it("lists each unpicked PR with its reason when nothing could be picked", () => {
    expect(cutSummary({ ...plan, prs: [{}, {}] }, { sha: "b45e", picked: [], unpicked })).toBe([
      "No cut: none of the 2 ready PR(s) could be picked onto `b45e`:",
      "- #1744: pick conflict in src/lib/i18n/namespaces/org.ts; needs #1743",
      "- #1752: empty pick: already in base, or needs #1750",
    ].join("\n"))
  })

  it("says what landed and what did not when some picks landed", () => {
    expect(cutSummary(plan, { sha: "c0ffee", picked: [{}, {}, {}], unpicked })).toBe([
      "Cut `release/2026/09/24-02` at `c0ffee` (3 picked onto `b45e`, 2 not picked).",
      "",
      "Not picked by this cut:",
      "- #1744: pick conflict in src/lib/i18n/namespaces/org.ts; needs #1743",
      "- #1752: empty pick: already in base, or needs #1750",
    ].join("\n"))
  })

  // A catalog pick that landed less some keys is neither: its commit is on
  // the branch, and its reason names the PR the keys wait for.
  it("counts a catalog pick made in part apart from the picks and the misses", () => {
    const partial = [{ direct: true, sha: "07baa59874f4", subject: "chore(i18n): translate", why: "1 catalog key(s) left out until their English source is on the release line (nav.outbox.waiting); needs #2360" }]
    expect(cutSummary(plan, { sha: "c0ffee", picked: [{}, {}], unpicked: [], partial })).toBe([
      "Cut `release/2026/09/24-02` at `c0ffee` (2 picked onto `b45e`, 1 picked in part).",
      "",
      "Picked in part:",
      '- 07baa5987 "chore(i18n): translate": 1 catalog key(s) left out until their English source is on the release line (nav.outbox.waiting); needs #2360',
    ].join("\n"))
    // With no whole pick there is no release, and the entry is still named.
    expect(cutSummary({ ...plan, prs: [{ direct: true }] }, { sha: "b45e", picked: [], unpicked: [], partial })).toBe([
      "No cut: none of the 0 ready PR(s) and 1 direct commit(s) could be picked onto `b45e`:",
      '- 07baa5987 "chore(i18n): translate": 1 catalog key(s) left out until their English source is on the release line (nav.outbox.waiting); needs #2360',
    ].join("\n"))
  })

  it("is one line when every pick landed", () => {
    expect(cutSummary(plan, { sha: "c0ffee", picked: [{}], unpicked: [] })).toBe("Cut `release/2026/09/24-02` at `c0ffee` (1 picked onto `b45e`).")
    expect(unpickedReport([])).toBe("")
  })

  // No PR page shows a direct commit waiting, so the run summary is where a
  // person finds it, on a run that cuts nothing as well.
  it("names a direct commit by short sha and subject, and a run that cuts nothing still lists the ones waiting", () => {
    const bump = { direct: true, sha: "cafabc90f00d", subject: "fix(desktop): restore the logo", why: "not a PR" }
    expect(unpickedReport([{ ...bump, why: "pick conflict in src/x.ts; needs #7" }])).toBe(
      '- cafabc90f "fix(desktop): restore the logo": pick conflict in src/x.ts; needs #7',
    )
    expect(cutSummary({ ...plan, prs: [{}, { direct: true }] }, { sha: "b45e", picked: [], unpicked: [bump] })).toBe([
      "No cut: none of the 1 ready PR(s) and 1 direct commit(s) could be picked onto `b45e`:",
      '- cafabc90f "fix(desktop): restore the logo": not a PR',
    ].join("\n"))
    expect(noCutSummary({ reason: "1 PR(s) and 1 direct commit(s) waiting on a person, none ready", held: [{ number: 5, why: "walk fail" }, bump] })).toBe([
      "No cut: 1 PR(s) and 1 direct commit(s) waiting on a person, none ready.",
      "",
      "Direct commits on dev waiting for a person:",
      '- cafabc90f "fix(desktop): restore the logo": not a PR',
      "",
      DIRECT_HELD_NOTE,
    ].join("\n"))
    expect(noCutSummary({ reason: "release in flight: release/2026/09/23-01", held: [] })).toBe("No cut: release in flight: release/2026/09/23-01.")
  })
})

// The hint comes from the files the plan already carries per PR, never a
// GitHub call: the planner's slicing stays network-free.
describe("dependencyHint", () => {
  const at = (hour: number) => `2026-10-31T${String(hour).padStart(2, "0")}:00:00Z`
  const held = [
    { number: 1740, sha: "a", mergedAt: at(8), files: ["src/lib/i18n/namespaces/org.ts", "docs/x.md"] },
    { number: 1743, sha: "b", mergedAt: at(10), files: ["src/lib/i18n/namespaces/org.ts"] },
    { number: 1750, sha: "c", mergedAt: at(14), files: ["src/lib/i18n/namespaces/org.ts"] },
  ]

  it("names the newest held PR merged before the pick that touched a conflicted path", () => {
    const pr = { number: 1744, sha: "d", mergedAt: at(12) }
    expect(dependencyHint(pr, ["src/lib/i18n/namespaces/org.ts"], held)).toBe(1743)
  })

  it("never names a PR merged after the pick, or the pick itself", () => {
    const pr = { number: 1741, sha: "d", mergedAt: at(9), files: ["src/lib/i18n/namespaces/org.ts"] }
    expect(dependencyHint(pr, ["src/lib/i18n/namespaces/org.ts"], [...held, pr])).toBe(1740)
  })

  // The planner writes mergedAt with each merge's own UTC offset, and dev's
  // merges come from several time zones: "newest" is by instant, not by
  // string. Here the string order is the reverse of the time order.
  it("orders candidates by instant, not by the mergedAt string", () => {
    const candidates = [
      { number: 10, sha: "a", mergedAt: "2026-10-30T20:00:00-04:00", files: ["src/x.ts"] }, // 00:00Z Oct 31
      { number: 11, sha: "b", mergedAt: "2026-10-30T19:00:00-07:00", files: ["src/x.ts"] }, // 02:00Z Oct 31
    ]
    const pr = { number: 12, sha: "c", mergedAt: "2026-10-30T22:00:00-06:00" } // 04:00Z Oct 31
    expect(dependencyHint(pr, ["src/x.ts"], candidates)).toBe(11)
    expect(dependencyHint({ number: 13, sha: "d", mergedAt: "2026-10-31T01:00:00Z" }, ["src/x.ts"], candidates)).toBe(10)
  })

  it("is undefined when no held PR touched the paths, or the plan carries no files", () => {
    const pr = { number: 1744, sha: "d", mergedAt: at(12) }
    expect(dependencyHint(pr, ["src/other.ts"], held)).toBeUndefined()
    expect(dependencyHint(pr, ["src/lib/i18n/namespaces/org.ts"], [{ number: 1743, sha: "b", mergedAt: at(10) }])).toBeUndefined()
  })

  // 2026-11-20: #2075 and #2124 conflicted on every cut behind six commits
  // pushed straight to dev, and the hint could name none of them.
  it("names a held direct commit by its short sha, and tells two direct commits apart by sha", () => {
    const shell = "src-tauri/tauri.conf.json"
    const earlier = { direct: true, sha: "0ddba11000d", subject: "chore(desktop): bump shell", mergedAt: at(7), files: [shell] }
    const bump = { direct: true, sha: "cafabc90f00d", subject: "chore(desktop): bump shell", mergedAt: at(9), files: [shell] }
    expect(dependencyHint({ number: 1744, sha: "d", mergedAt: at(12) }, [shell], [...held, earlier, bump])).toBe("cafabc90f")
    // Neither has a PR number: the other commit is a candidate, the pick itself is not.
    expect(dependencyHint(bump, [shell], [earlier, bump])).toBe("0ddba1100")
  })
})

// The cut picks ready PRs onto the tagged tip. A pick that does not land is
// the one thing a path-based hold cannot see coming (a ready PR built on a
// held one), so it has to come out as a held PR with a reason a person can
// act on, not a failed run and not a bare "pick conflict".
describe("buildReleaseBranch against a scratch repo", () => {
  let root: string
  // AQU-2374: git here reads the scratch repo's config and nothing else. A
  // host's signing setup (`gpg.format=ssh` or `x509`, `commit.gpgsign`),
  // global or passed through `GIT_CONFIG_COUNT`/`GIT_CONFIG_PARAMETERS`
  // (which outrank the repo's own), otherwise decides whether a pick commits.
  // Vitest's `process.env` is a copy a child sees only when passed as `env`.
  const gitEnv: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" }
  for (const key of Object.keys(gitEnv)) {
    if (/^GIT_CONFIG_(PARAMETERS|COUNT|KEY_\d+|VALUE_\d+|SYSTEM)$/.test(key)) delete gitEnv[key]
  }
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], {
      cwd: root,
      env: gitEnv,
      encoding: "utf8",
    }).trim()
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  const mergePr = (number: number, file: string, text = `${number}\n`) => {
    git("checkout", "-q", "-b", `pr-${number}`, "dev")
    write(file, text)
    git("add", "-A")
    git("commit", "-qm", `AQU-${number}: change`)
    git("checkout", "-q", "dev")
    git("merge", "-q", "--no-ff", "-m", `Merge pull request #${number} from genesis-ai-dev/agent/AQU-${number}`, `pr-${number}`)
    return git("rev-parse", "HEAD")
  }
  const squashPr = (number: number, file: string) => {
    git("checkout", "-q", "dev")
    write(file, `${number}\n`)
    git("add", "-A")
    git("commit", "-qm", `AQU-${number}: squashed (#${number})`)
    return git("rev-parse", "HEAD")
  }
  // A commit pushed straight to dev: one parent, no PR number in its subject.
  const directCommit = (subject: string, file: string, text: string) => {
    git("checkout", "-q", "dev")
    write(file, text)
    git("add", "-A")
    git("commit", "-qm", subject)
    return git("rev-parse", "HEAD")
  }
  // Dev order for the hint: PR #n merged at hour n.
  const at = (number: number) => `2026-10-31T${String(number).padStart(2, "0")}:00:00Z`
  const nothingInProgress = () => {
    expect(git("status", "--porcelain")).toBe("")
    expect(() => git("rev-parse", "-q", "--verify", "CHERRY_PICK_HEAD")).toThrow()
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "aquilla-release-cut-"))
    git("init", "-q", "-b", "dev")
    // buildReleaseBranch runs plain git, so the pick's commit needs an
    // identity in the repo itself (a CI runner has none configured).
    git("config", "user.email", "t@t")
    git("config", "user.name", "t")
    write("README.md", "base\n")
    git("add", "-A")
    git("commit", "-qm", "base")
    git("tag", "2026.09.28.01")
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it("picks merge and squash commits onto the base with -x provenance, in order", () => {
    const base = git("rev-parse", "2026.09.28.01")
    const m1 = mergePr(1, "docs/one.md")
    const s2 = squashPr(2, "docs/two.md")
    const built = buildReleaseBranch({ branch: "release/2026/09/29-01", base, prs: [{ number: 1, sha: m1 }, { number: 2, sha: s2 }], cwd: root, env: gitEnv })
    expect(built.unpicked).toEqual([])
    expect(built.picked.map((p) => p.number)).toEqual([1, 2])
    expect(git("rev-parse", "release/2026/09/29-01")).toBe(built.sha)
    const log = git("log", "--format=%s%n%b", `${base}..${built.sha}`)
    expect(log).toContain(`(cherry picked from commit ${m1})`)
    expect(log).toContain(`(cherry picked from commit ${s2})`)
    expect(git("show", `${built.sha}:docs/two.md`)).toBe("2")
  })

  it("skips a ready PR built on a held one when its pick conflicts, names the paths, and keeps going", () => {
    const base = git("rev-parse", "2026.09.28.01")
    const held = mergePr(1, "README.md", "rewritten by migration PR\n")
    const dependent = mergePr(2, "README.md", "rewritten by migration PR\nand then by #2\n")
    const independent = mergePr(3, "docs/three.md")
    const built = buildReleaseBranch({
      branch: "release/2026/09/29-01",
      base,
      prs: [{ number: 2, sha: dependent }, { number: 3, sha: independent }],
      cwd: root,
      env: gitEnv,
    })
    expect(built.picked.map((p) => p.number)).toEqual([3])
    // No held list handed in: the paths are known, the PR behind them is not.
    expect(built.unpicked).toEqual([{ number: 2, sha: dependent, kind: "conflict", paths: ["README.md"], why: "pick conflict in README.md" }])
    nothingInProgress()
    expect(git("show", `${built.sha}:README.md`)).toBe("base")
    expect(held).not.toBe(built.sha)
  })

  it("names the held PR a conflicting pick was built on, from the plan's files, and chains through earlier unpicked PRs", () => {
    const base = git("rev-parse", "2026.09.28.01")
    const held = mergePr(1, "README.md", "rewritten by migration PR\n")
    const dependent = mergePr(2, "README.md", "rewritten by migration PR\nand then by #2\n")
    const grandchild = mergePr(3, "README.md", "rewritten by migration PR\nand then by #2\nand by #3\n")
    const independent = mergePr(4, "docs/four.md")
    const built = buildReleaseBranch({
      branch: "release/2026/09/29-01",
      base,
      prs: [
        { number: 2, sha: dependent, mergedAt: at(2), files: ["README.md"] },
        { number: 3, sha: grandchild, mergedAt: at(3), files: ["README.md"] },
        { number: 4, sha: independent, mergedAt: at(4), files: ["docs/four.md"] },
      ],
      held: [{ number: 1, sha: held, mergedAt: at(1), files: ["README.md"] }],
      cwd: root,
      env: gitEnv,
    })
    expect(built.picked.map((p) => p.number)).toEqual([4])
    expect(built.unpicked.map((p) => [p.number, p.kind, p.paths, p.needs, p.why])).toEqual([
      [2, "conflict", ["README.md"], 1, "pick conflict in README.md; needs #1"],
      // #3 was built on #2, which this cut left behind: that is the PR it
      // needs, not the migration two steps back.
      [3, "conflict", ["README.md"], 2, "pick conflict in README.md; needs #2"],
    ])
    nothingInProgress()
  })

  // #1752 on 2026-11-02: without its held parent the pick had nothing to
  // commit, git exited 1, and the cut filed it as a conflict. It is not
  // one, and it must not vanish either: it is held with its own reason.
  it("holds an empty pick as such, skips it without committing, and names the held PR it needs", () => {
    const base = git("rev-parse", "2026.09.28.01")
    const held = mergePr(1, "README.md", "rewritten by migration PR\n")
    // A revert of the held PR: against the base the change is nothing.
    const revert = mergePr(2, "README.md", "base\n")
    const independent = mergePr(3, "docs/three.md")
    const built = buildReleaseBranch({
      branch: "release/2026/09/29-01",
      base,
      prs: [
        { number: 2, sha: revert, mergedAt: at(2), files: ["README.md"] },
        { number: 3, sha: independent, mergedAt: at(3), files: ["docs/three.md"] },
      ],
      held: [{ number: 1, sha: held, mergedAt: at(1), files: ["README.md"] }],
      cwd: root,
      env: gitEnv,
    })
    expect(built.picked.map((p) => p.number)).toEqual([3])
    expect(built.unpicked).toEqual([
      { number: 2, sha: revert, mergedAt: at(2), files: ["README.md"], kind: "empty", paths: [], needs: 1, why: "empty pick: already in base, or needs #1" },
    ])
    nothingInProgress()
    // Nothing committed for #2: an empty commit with -x provenance would
    // tell the planner production carries it.
    expect(git("log", "--format=%s", `${base}..${built.sha}`)).toBe("Merge pull request #3 from genesis-ai-dev/agent/AQU-3")
    expect(git("show", `${built.sha}:README.md`)).toBe("base")
  })

  // A hotfix committed straight onto the release line and tagged, then
  // merged to dev as its own PR with another sha: the pick is empty, and no
  // PR still off the branch touches its file, so the base has the change.
  const hotfixTwin = () => {
    git("checkout", "-q", "-b", "hotfix", "2026.09.28.01")
    write("docs/hot.md", "fix\n")
    git("add", "-A")
    git("commit", "-qm", "hotfix")
    git("tag", "2026.09.28.02")
    git("checkout", "-q", "dev")
    return { base: git("rev-parse", "2026.09.28.02"), twin: mergePr(1, "docs/hot.md", "fix\n") }
  }

  it("records an empty pick the plan proves is in the base, as an empty commit with its provenance", () => {
    const { base, twin } = hotfixTwin()
    const other = mergePr(2, "docs/other.md", "x\n")
    const built = buildReleaseBranch({
      branch: "release/2026/09/29-01",
      base,
      prs: [{ number: 1, sha: twin, mergedAt: at(1), files: ["docs/hot.md"] }, { number: 2, sha: other, mergedAt: at(2), files: ["docs/other.md"] }],
      held: [{ number: 7, sha: "x", mergedAt: at(0), files: ["src/unrelated.ts"] }],
      cwd: root,
      env: gitEnv,
    })
    expect(built.picked.map((p) => p.number)).toEqual([2])
    expect(built.unpicked).toEqual([])
    expect(built.recorded.map((p) => [p.number, p.kind])).toEqual([[1, "recorded"]])
    // The record is what the planner reads: the next plan no longer lists #1.
    expect(git("log", "--format=%b", `${base}..${built.sha}`)).toContain(`(cherry picked from commit ${twin})`)
    expect(git("diff", "--name-only", base, built.sha)).toBe("docs/other.md")
    nothingInProgress()
  })

  it.each([
    ["a held PR touches the same file", [{ number: 7, sha: "x", files: ["docs/hot.md"] }], ["docs/hot.md"], "empty pick: already in base, or needs #7"],
    ["the plan carries no files for the PR", [], undefined, "empty pick: already in base, or needs a held PR"],
    ["a candidate carries no files", [{ number: 7, sha: "x" }], ["docs/hot.md"], "empty pick: already in base, or needs a held PR"],
  ])("skips an empty pick it cannot prove (%s)", (_name, held, files, why) => {
    const { base, twin } = hotfixTwin()
    const built = buildReleaseBranch({
      branch: "release/2026/09/29-01",
      base,
      prs: [{ number: 1, sha: twin, mergedAt: at(1), ...(files ? { files } : {}) }],
      held,
      cwd: root,
      env: gitEnv,
    })
    expect(built.picked).toEqual([])
    expect(built.recorded).toEqual([])
    expect(built.unpicked.map((p) => [p.kind, p.why])).toEqual([["empty", why]])
    expect(built.sha).toBe(base)
    nothingInProgress()
  })

  it("fails loud on a bad sha instead of filing it as the PR's", () => {
    const base = git("rev-parse", "2026.09.28.01")
    const bad = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
    expect(() => buildReleaseBranch({ branch: "release/2026/09/29-01", base, prs: [{ number: 9, sha: bad }], cwd: root, env: gitEnv })).toThrow(/bad object/)
    nothingInProgress()
  })

  // A pick that staged its change and then could not commit (the CI
  // runner with no git identity) is not an empty pick, even though it too
  // has no unmerged paths. The identity cannot be taken away from here, so a
  // repo-local signing setup that cannot run stands in: the pick applies,
  // then the commit fails. A plain commit has to fail first, or the stand-in
  // is not in place and the cut's result says nothing.
  it("fails loud when the pick cannot commit, and leaves nothing in progress", () => {
    const base = git("rev-parse", "2026.09.28.01")
    const m1 = mergePr(1, "docs/one.md")
    git("config", "commit.gpgsign", "true")
    git("config", "gpg.program", path.join(root, "no-such-gpg"))
    expect(
      () => execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "signing probe"], { cwd: root, env: gitEnv, stdio: "pipe" }),
      "this repo can still sign a commit, so the stand-in for a failed commit is not in place",
    ).toThrow(/gpg/)
    expect(() => buildReleaseBranch({ branch: "release/2026/09/29-01", base, prs: [{ number: 1, sha: m1 }], cwd: root, env: gitEnv })).toThrow(/gpg/)
    nothingInProgress()
    expect(git("rev-parse", "release/2026/09/29-01")).toBe(base)
  })

  // The whole seam on the shape of 2026-11-20: the planner's own output goes
  // through the cut, and the cut's branch goes back through the planner.
  it("cuts what the planner plans for direct commits, and the next plan reads the picks back", () => {
    const catalog = "src/lib/i18n/messages/fr.ts"
    const shell = "src-tauri/tauri.conf.json"
    // Catalogs as the importer writes them: the planner reads the bytes, and
    // anything else under a catalog's name is code to it, not a catalog.
    const fr = (...keys: string[]) => catalogModuleText("fr", keys.map((key) => `  ${JSON.stringify(key)}: "fr",`))
    // Their English is on the release line already, so the cut leaves no key out.
    write("src/lib/i18n/namespaces/a.ts", ["export const a = defineNamespace({", "  keys: {", '    "a.k1": "one",', '    "a.k2": "two",', '    "a.k3": "three",', "  },", "})", ""].join("\n"))
    git("add", "-A")
    git("commit", "-qm", "i18n base")
    git("tag", "-f", "2026.09.28.01")
    mergePr(1, catalog, fr("a.k1"))
    const catalogs = directCommit("chore(i18n): localize labels", catalog, fr("a.k1", "a.k2"))
    const m2 = mergePr(2, catalog, fr("a.k1", "a.k2", "a.k3"))
    const bump = directCommit("chore(desktop): bump shell", shell, "0.2.3\n")
    mergePr(3, shell, "0.2.4\n")
    git("update-ref", "refs/remotes/origin/dev", "dev")

    // The walk lookup is the planner's GitHub half; a PASS stands in for it on the PRs.
    const unreleased = unreleasedPrs({ cwd: root })
    const prs = unreleased.prs.map((entry) => (entry.direct ? entry : { ...entry, walk: "PASS" }))
    const planned = planRelease({ openReleases: [], prs, now: "2026-09-29T12:00:00Z", base: unreleased.base })
    expect(planned.prs.map((p) => p.number ?? p.sha)).toEqual([1, catalogs, 2, 3])
    expect(planned.held.map((p) => [p.sha, p.why])).toEqual([[bump, "not a PR"]])

    const base = planned.base as string
    const built = buildReleaseBranch({ branch: planned.branch as string, base, prs: planned.prs, held: planned.held, cwd: root, env: gitEnv })
    // #2 appends below the direct commit's line. It lands because the commit
    // was picked first, in dev order, as is (one parent, so no -m 1).
    expect(built.picked.map((p) => p.number ?? p.sha)).toEqual([1, catalogs, 2])
    expect(`${git("show", `${built.sha}:${catalog}`)}\n`).toBe(fr("a.k1", "a.k2", "a.k3"))
    expect(git("log", "--format=%b", `${base}..${built.sha}`)).toContain(`(cherry picked from commit ${catalogs})`)
    // #3 was built on the held commit, and its reason says which one.
    const short = bump.slice(0, 9)
    expect(built.unpicked.map((p) => [p.number, p.needs, p.why])).toEqual([[3, short, `pick conflict in ${shell}; needs direct commit ${short}`]])
    nothingInProgress()

    const notes = releaseNotes({ ...planned, prs: built.picked, held: [...planned.held, ...built.unpicked] })
    expect(notes).toContain(`| ${catalogs.slice(0, 9)} | chore(i18n): localize labels | none (locale catalogs, no PR) | — |`)
    expect(notes).toContain(`${short} "chore(desktop): bump shell" (not a PR), #3 (pick conflict in ${shell}; needs direct commit ${short}).`)

    // Tagged, the picks are released by their -x line and the floor is the
    // newest of them; the held commit and the PR behind it are still listed.
    git("tag", "2026.09.29.01", built.sha)
    const next = unreleasedPrs({ cwd: root })
    expect(next.prs.map((p) => p.number ?? p.sha)).toEqual([bump, 3])
    expect(next.floor).toBe(m2)
  })

  // English arrives in a PR and its translations in a later catalog-only
  // commit (decision 0021). The catalogs are typed against the English keys,
  // so a catalog key picked without its English source fails the build in
  // every locale. Fixtures are the shapes the generators write: a namespace
  // module, catalogs from the importer's own template, the hash sidecar.
  describe("catalog keys whose English source is not on the release line", () => {
    const NAV = "src/lib/i18n/namespaces/nav.ts"
    const COMMON = "src/lib/i18n/namespaces/common.ts"
    const FR = "src/lib/i18n/messages/fr.ts"
    const ES = "src/lib/i18n/messages/es.ts"
    const HASHES = "src/lib/i18n/source-hashes.json"
    const WAITING = "nav.outbox.waiting"
    const VERIFY = "nav.outbox.verifyToSync"

    const namespace = (name: string, keys: string[]) =>
      [
        'import { defineNamespace } from "./types"',
        "",
        `export const ${name} = defineNamespace({`,
        "  keys: {",
        ...keys.map((key) => `    ${JSON.stringify(key)}: ${JSON.stringify(`English for ${key}`)},`),
        "  },",
        "  context: {",
        `    _context: { description: "The ${name} strings." },`,
        "    keys: {",
        ...keys.map((key) => `      ${JSON.stringify(key)}: { description: "A label." },`),
        "    },",
        "  },",
        "  surfaces: [],",
        "})",
        "",
      ].join("\n")
    const catalog = (locale: string, keys: string[]) =>
      catalogModuleText(locale, keys.map((key) => `  ${JSON.stringify(key)}: ${JSON.stringify(`${locale} for ${key}`)},`))
    const hashes = (keys: string[]) =>
      `${JSON.stringify(Object.fromEntries(["fr", "es"].map((locale) => [locale, Object.fromEntries(keys.map((key) => [key, "08f0c226561aae3a"]))])), null, 2)}\n`
    const commit = (subject: string, files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) write(file, text)
      git("add", "-A")
      git("commit", "-qm", subject)
    }
    const mergedPr = (number: number, files: Record<string, string>) => {
      git("checkout", "-q", "-b", `pr-${number}`, "dev")
      commit(`AQU-${number}: change`, files)
      git("checkout", "-q", "dev")
      git("merge", "-q", "--no-ff", "-m", `Merge pull request #${number} from genesis-ai-dev/agent/AQU-${number}`, `pr-${number}`)
      return git("rev-parse", "HEAD")
    }
    const pushed = (subject: string, files: Record<string, string>) => {
      git("checkout", "-q", "dev")
      commit(subject, files)
      return git("rev-parse", "HEAD")
    }
    const show = (rev: string, file: string) => `${git("show", `${rev}:${file}`)}\n`
    // Every catalog key on `rev` that the English source on `rev` does not define.
    const keysWithoutEnglish = (rev: string) => {
      const english = new Set([NAV, COMMON].flatMap((file) => englishKeysIn(show(rev, file))))
      return [FR, ES].flatMap((file) => catalogKeysIn(show(rev, file)).filter((key) => !english.has(key)).map((key) => `${file}: ${key}`))
    }
    // The planner's GitHub half, stood in for: `failed` PRs got a FAIL walk, the rest a PASS.
    const planned = (failed: number[], now = "2026-09-29T12:00:00Z") => {
      git("update-ref", "refs/remotes/origin/dev", "dev")
      const unreleased = unreleasedPrs({ cwd: root })
      const prs = unreleased.prs.map((entry) => (entry.direct ? entry : { ...entry, walk: failed.includes(entry.number as number) ? "FAIL" : "PASS" }))
      return planRelease({ openReleases: [], prs, now, base: unreleased.base, policy: "strict" })
    }
    const cut = (plan: ReturnType<typeof planned>) =>
      buildReleaseBranch({ branch: plan.branch as string, base: plan.base as string, prs: plan.prs, held: plan.held, cwd: root, env: gitEnv })

    const SUBJECT = "chore(i18n): translate sync verification status and action"

    beforeEach(() => {
      commit("i18n base", {
        [NAV]: namespace("nav", ["nav.outbox.title", "nav.outbox.allSynced"]),
        [COMMON]: namespace("common", ["common.save"]),
        [FR]: catalog("fr", ["common.save", "nav.outbox.title", "nav.outbox.allSynced"]),
        [ES]: catalog("es", ["common.save", "nav.outbox.title", "nav.outbox.allSynced"]),
        [HASHES]: hashes(["common.save", "nav.outbox.title", "nav.outbox.allSynced"]),
      })
      git("tag", "-f", "2026.09.28.01")
    })

    // 2026-12-11: #2360 added the two English strings and was held on its
    // walk; 07baa5987 translated them into all 18 catalogs and was picked,
    // and release/2026/12/11-09 failed `tsc -b` with TS2353 in every locale.
    // Here: #1 is the held PR, #2 a ready one whose string the same commit
    // translates, #3 a later PR that appends its own locale key and hash.
    const incident = () => {
      const english = mergedPr(1, { [NAV]: namespace("nav", ["nav.outbox.title", WAITING, VERIFY, "nav.outbox.allSynced"]) })
      const retry = mergedPr(2, { [COMMON]: namespace("common", ["common.save", "common.retry"]) })
      const dev1 = ["common.save", "common.retry", "nav.outbox.title", WAITING, VERIFY, "nav.outbox.allSynced"]
      const catalogs = pushed(SUBJECT, {
        [FR]: catalog("fr", dev1),
        [ES]: catalog("es", dev1),
        [HASHES]: hashes(["common.save", "nav.outbox.title", "nav.outbox.allSynced", WAITING, VERIFY, "common.retry"]),
      })
      const dev2 = ["common.save", "common.retry", "common.undo", "nav.outbox.title", WAITING, VERIFY, "nav.outbox.allSynced"]
      const undo = mergedPr(3, {
        [COMMON]: namespace("common", ["common.save", "common.retry", "common.undo"]),
        [FR]: catalog("fr", dev2),
        [ES]: catalog("es", dev2),
        [HASHES]: hashes(["common.save", "nav.outbox.title", "nav.outbox.allSynced", WAITING, VERIFY, "common.retry", "common.undo"]),
      })
      return { english, retry, catalogs, undo }
    }
    const WHY = `2 catalog key(s) left out until their English source is on the release line (${WAITING}, ${VERIFY}); needs #1`

    it("leaves the keys of a held PR out of the catalog pick, so the branch has no catalog key without an English source", () => {
      const { catalogs } = incident()
      const plan = planned([1])
      expect(plan.prs.map((p) => p.number ?? p.sha)).toEqual([2, catalogs, 3])
      expect(plan.held.map((p) => [p.number, p.why])).toEqual([[1, "walk FAIL"]])

      const built = cut(plan)
      expect(keysWithoutEnglish(built.sha)).toEqual([])
      // Dev at the same point has the two keys in both catalogs: without the
      // check, so would the branch.
      expect(catalogKeysIn(show("dev", FR))).toEqual(expect.arrayContaining([WAITING, VERIFY]))

      // The rest of the commit is in: the translation of #2's string, and a
      // catalog that is still exactly what the importer writes.
      const rest = ["common.save", "common.retry", "common.undo", "nav.outbox.title", "nav.outbox.allSynced"]
      expect(show(built.sha, FR)).toBe(catalog("fr", rest))
      expect(show(built.sha, ES)).toBe(catalog("es", rest))
      expect(catalogFileIssue(FR, show(built.sha, FR))).toBeNull()
      // #3 appended below the commit's lines in the hash sidecar and landed
      // (the conflict of 2026-11-20 is what a held catalog commit costs):
      // the sidecar is the pick's, untouched.
      expect(built.picked.map((p) => p.number)).toEqual([2, 3])
      expect(built.unpicked).toEqual([])
      expect(show(built.sha, HASHES)).toBe(show("dev", HASHES))
      nothingInProgress()

      expect(built.partial.map((p) => [p.sha, p.kind, p.leftOut, p.why])).toEqual([[catalogs, "partial", { keys: [WAITING, VERIFY], needs: ["#1"] }, WHY]])
      // Not released: the marker stands where -x's line would, so the next
      // plan still lists the commit.
      const bodies = git("log", "--format=%B", `${plan.base}..${built.sha}`)
      expect(bodies).toContain(partialPickLine(catalogs, [WAITING, VERIFY], ["#1"]))
      expect(bodies).not.toContain(`(cherry picked from commit ${catalogs})`)

      const short = catalogs.slice(0, 9)
      const notes = releaseNotes({ ...plan, prs: built.picked, held: [...plan.held, ...built.unpicked, ...built.partial] })
      expect(notes).toContain(`**Held, not in this release:** #1 (walk FAIL), ${short} "${SUBJECT}" (${WHY}).`)
      expect(notes).toContain(CATALOG_WAIT_NOTE)
      expect(notes).not.toContain(DIRECT_HELD_NOTE)
      expect(notes).not.toContain(`| ${short} |`)
      expect(cutSummary(plan, built)).toBe([
        `Cut \`${plan.branch}\` at \`${built.sha}\` (2 picked onto \`${plan.base}\`, 1 picked in part).`,
        "",
        "Picked in part:",
        `- ${short} "${SUBJECT}": ${WHY}`,
      ].join("\n"))
    })

    it("keeps the commit in the plan, held on the PR it names, and puts the keys back when that PR ships", () => {
      const { english, catalogs } = incident()
      const first = planned([1])
      git("tag", "2026.09.29.01", cut(first).sha)

      // While #1 is held the commit is held with it, and the hourly nudge
      // names the PR in the hour the commit has waited four.
      const waiting = planned([1])
      expect(waiting.cut).toBe(false)
      expect(waiting.held.map((p) => [p.number ?? p.sha, p.why])).toEqual([[1, "walk FAIL"], [catalogs, WHY]])
      const mergedAt = waiting.held[1].mergedAt
      const fourHoursOn = new Date(Date.parse(mergedAt) + 4.5 * 3_600_000).toISOString()
      const nudge = holdNudge({ held: waiting.held.filter((p) => p.sha === catalogs) }, fourHoursOn)
      expect(nudge).toContain(`${catalogs.slice(0, 9)} (${WHY})`)
      expect(nudge).toContain("Catalog keys left out follow the PR they need; nobody picks them.")
      expect(noCutSummary(waiting)).toBe([
        "No cut: 1 PR(s) and 1 direct commit(s) waiting on a person, none ready.",
        "",
        "Catalog keys waiting for their English source:",
        `- ${catalogs.slice(0, 9)} "${SUBJECT}": ${WHY}`,
        "",
        CATALOG_WAIT_NOTE,
      ].join("\n"))

      // #1 passes its walk: it is ready, and so is the commit behind it.
      const second = planned([])
      expect(second.prs.map((p) => p.number ?? p.sha)).toEqual([1, catalogs])
      const built = cut(second)
      expect(built.picked.map((p) => p.number ?? p.sha)).toEqual([1, catalogs])
      expect(built.partial).toEqual([])
      expect(keysWithoutEnglish(built.sha)).toEqual([])
      // The branch now carries everything dev does, each key in its place.
      for (const file of [NAV, COMMON, FR, ES, HASHES]) expect([file, show(built.sha, file)]).toEqual([file, show("dev", file)])
      nothingInProgress()
      // One commit puts them back, under the dev commit's own subject and
      // author, and its -x line is what releases the commit.
      expect(git("log", "-1", "--format=%s%n%an%n%b", built.sha)).toBe(`${SUBJECT}\nt\n(cherry picked from commit ${catalogs})`)
      expect(git("diff", "--name-only", `${built.sha}^`, built.sha).split("\n")).toEqual([ES, FR])

      git("tag", "2026.09.29.02", built.sha)
      git("update-ref", "refs/remotes/origin/dev", "dev")
      expect(unreleasedPrs({ cwd: root }).prs).toEqual([])
      expect(english).not.toBe(built.sha)
    })

    it("picks an ordinary catalog-only commit exactly as before: one -x pick, nothing amended", () => {
      mergedPr(1, { [NAV]: namespace("nav", ["nav.outbox.title", WAITING, VERIFY, "nav.outbox.allSynced"]) })
      const keys = ["common.save", "nav.outbox.title", WAITING, VERIFY, "nav.outbox.allSynced"]
      const catalogs = pushed(SUBJECT, {
        [FR]: catalog("fr", keys),
        [ES]: catalog("es", keys),
        [HASHES]: hashes(["common.save", "nav.outbox.title", "nav.outbox.allSynced", WAITING, VERIFY]),
      })
      const plan = planned([])
      const built = cut(plan)
      expect(built.picked.map((p) => p.number ?? p.sha)).toEqual([1, catalogs])
      expect(built.partial).toEqual([])
      expect(built.unpicked).toEqual([])
      // The tip is git's own pick of the commit: its message with the -x
      // line, its patch, and the author and date it had on dev.
      expect(git("log", "-1", "--format=%B", built.sha)).toBe(`${SUBJECT}\n\n(cherry picked from commit ${catalogs})`)
      expect(git("diff", `${built.sha}^`, built.sha)).toBe(git("diff", `${catalogs}^`, catalogs))
      expect(git("log", "-1", "--format=%an %ae %aI", built.sha)).toBe(git("log", "-1", "--format=%an %ae %aI", catalogs))
      expect(git("rev-list", "--count", `${plan.base}..${built.sha}`)).toBe("2")
      expect(keysWithoutEnglish(built.sha)).toEqual([])
      const notes = releaseNotes({ ...plan, prs: built.picked, held: [...plan.held, ...built.partial] })
      expect(notes).toContain(`| ${catalogs.slice(0, 9)} | ${SUBJECT} | none (locale catalogs, no PR) | — |`)
      expect(notes).not.toContain("Held, not in this release")
    })

    // The fill job lands its catalogs as a pull request (decision 0021). The
    // pick of a PR keeps the "Merge pull request #N" subject, which alone
    // would read as released: the partial mark has to outrank it.
    it("does the same for a catalog-only pull request, which its number does not release while keys are owed", () => {
      mergedPr(1, { [NAV]: namespace("nav", ["nav.outbox.title", WAITING, "nav.outbox.allSynced"]) })
      const keys = ["common.save", "nav.outbox.title", WAITING, "nav.outbox.allSynced"]
      const fill = mergedPr(2, { [FR]: catalog("fr", keys), [HASHES]: hashes(["common.save", "nav.outbox.title", "nav.outbox.allSynced", WAITING]) })
      const first = planned([1])
      expect(first.prs.map((p) => p.number)).toEqual([2])
      const built = cut(first)
      expect(keysWithoutEnglish(built.sha)).toEqual([])
      expect(built.partial.map((p) => [p.number, p.leftOut])).toEqual([[2, { keys: [WAITING], needs: ["#1"] }]])
      // A branch of nothing but a partial pick is not a release.
      expect(built.picked).toEqual([])
      expect(git("log", "-1", "--format=%s", built.sha)).toBe("Merge pull request #2 from genesis-ai-dev/agent/AQU-2")

      // Had it shipped with another pick, the next plan would still list #2.
      git("tag", "2026.09.29.01", built.sha)
      const waiting = planned([1])
      expect(waiting.held.map((p) => [p.number, p.why])).toEqual([
        [1, "walk FAIL"],
        [2, `1 catalog key(s) left out until their English source is on the release line (${WAITING}); needs #1`],
      ])
      const finished = cut(planned([]))
      expect(finished.picked.map((p) => p.number)).toEqual([1, 2])
      expect(show(finished.sha, FR)).toBe(show("dev", FR))
      git("tag", "2026.09.29.02", finished.sha)
      expect(planned([]).prs).toEqual([])
      expect(fill).not.toBe(finished.sha)
    })

    it("puts back only the keys whose English has arrived, and re-marks the commit with what is still owed", () => {
      mergedPr(1, { [NAV]: namespace("nav", ["nav.outbox.title", WAITING, "nav.outbox.allSynced"]) })
      mergedPr(2, { [COMMON]: namespace("common", ["common.save", "common.retry"]) })
      const keys = ["common.save", "common.retry", "nav.outbox.title", WAITING, "nav.outbox.allSynced"]
      const catalogs = pushed(SUBJECT, { [FR]: catalog("fr", keys), [HASHES]: hashes(["common.save", "nav.outbox.title", "nav.outbox.allSynced", WAITING, "common.retry"]) })
      const other = mergedPr(3, { "docs/three.md": "3\n" })

      const first = planned([1, 2])
      const built = cut(first)
      expect(built.picked.map((p) => p.number)).toEqual([3])
      // Oldest first: the order a person would release them in.
      expect(built.partial.map((p) => p.leftOut)).toEqual([{ keys: ["common.retry", WAITING], needs: ["#1", "#2"] }])
      expect(show(built.sha, FR)).toBe(catalog("fr", ["common.save", "nav.outbox.title", "nav.outbox.allSynced"]))
      git("tag", "2026.09.29.01", built.sha)

      // #2 ships, #1 is still held: one key back, one still owed to #1 alone.
      const second = planned([1])
      expect(second.prs.map((p) => p.number ?? p.sha)).toEqual([2, catalogs])
      const half = cut(second)
      expect(half.picked.map((p) => p.number)).toEqual([2])
      expect(half.partial.map((p) => [p.sha, p.leftOut])).toEqual([[catalogs, { keys: [WAITING], needs: ["#1"] }]])
      expect(show(half.sha, FR)).toBe(catalog("fr", ["common.save", "common.retry", "nav.outbox.title", "nav.outbox.allSynced"]))
      expect(keysWithoutEnglish(half.sha)).toEqual([])
      expect(git("log", "-1", "--format=%b", half.sha)).toBe(partialPickLine(catalogs, [WAITING], ["#1"]))
      git("tag", "2026.09.29.02", half.sha)

      // The newer marker is the one the plan reads: held again, on #1 only.
      const third = planned([1])
      expect(third.cut).toBe(false)
      expect(third.held.map((p) => [p.number ?? p.sha, p.leftOut])).toEqual([[1, undefined], [catalogs, { keys: [WAITING], needs: ["#1"] }]])

      const last = cut(planned([]))
      expect(last.picked.map((p) => p.number ?? p.sha)).toEqual([1, catalogs])
      expect(show(last.sha, FR)).toBe(show("dev", FR))
      expect(other).not.toBe(last.sha)
    })

    it("commits nothing for an entry whose English is still not there, and says what it waits for", () => {
      mergedPr(1, { [NAV]: namespace("nav", ["nav.outbox.title", WAITING, "nav.outbox.allSynced"]) })
      const keys = ["common.save", "nav.outbox.title", WAITING, "nav.outbox.allSynced"]
      const catalogs = pushed(SUBJECT, { [FR]: catalog("fr", keys), [HASHES]: hashes(["common.save", "nav.outbox.title", "nav.outbox.allSynced", WAITING]) })
      const base = git("rev-parse", "2026.09.28.01")
      // A plan made by hand, or one whose marker named nothing: the entry is
      // ready with keys owed, and #1 is still off the branch.
      const built = buildReleaseBranch({
        branch: "release/2026/09/29-01",
        base,
        prs: [{ direct: true, sha: catalogs, subject: SUBJECT, files: [FR, HASHES], leftOut: { keys: [WAITING], needs: [] } }],
        held: [{ number: 1, sha: git("rev-parse", "dev~1"), files: [NAV] }],
        cwd: root,
        env: gitEnv,
      })
      expect(built.sha).toBe(base)
      expect(built.picked).toEqual([])
      expect(built.partial.map((p) => [p.kind, p.leftOut, p.why])).toEqual([
        ["partial", { keys: [WAITING], needs: ["#1"] }, `1 catalog key(s) left out until their English source is on the release line (${WAITING}); needs #1`],
      ])
      nothingInProgress()
    })

    // 2026-12-17: #2407 added a key at the end of a block in both English and
    // catalogs; #2413 (catalog-only) moved it up into canonical order; #2419
    // later reworded it at that canonical position. When #2413 was partially
    // picked ahead of #2407 and finished after #2407 landed, restoreCatalogKeys
    // previously left #2407's misplaced line alone and committed #2413 empty,
    // causing #2419 (and every i18n commit after it) to conflict.
    it("repositions a key added by the held PR when finishing a partial pick, so later catalog edits pick cleanly", () => {
      // Enough intervening keys that moving WAITING from bottom to top is two
      // separate hunks (>3 context lines apart), matching #2407 + #2413 where
      // git cherry-pick applied the insertion cleanly ahead of #2407.
      const middle = ["nav.outbox.a", "nav.outbox.b", "nav.outbox.c", "nav.outbox.d", "nav.outbox.allSynced"]
      commit("extra nav keys", {
        [NAV]: namespace("nav", ["nav.outbox.title", ...middle]),
        [FR]: catalog("fr", ["common.save", "nav.outbox.title", ...middle]),
        [HASHES]: hashes(["common.save", "nav.outbox.title", ...middle]),
      })
      git("tag", "-f", "2026.09.28.01")

      // #1 (held): adds English key AND an initial catalog entry at the bottom of the block.
      mergedPr(1, {
        [NAV]: namespace("nav", ["nav.outbox.title", WAITING, ...middle]),
        [FR]: catalog("fr", ["common.save", "nav.outbox.title", ...middle, WAITING]),
        [HASHES]: hashes(["common.save", "nav.outbox.title", ...middle, WAITING]),
      })
      // #2 (catalog-only, like #2413): moves WAITING up into canonical order.
      const canonical = ["common.save", "nav.outbox.title", WAITING, ...middle]
      mergedPr(2, { [FR]: catalog("fr", canonical) })
      // #3 (ready filler so cut 1 actually ships).
      mergedPr(3, { "docs/three.md": "3\n" })

      const first = planned([1])
      const built1 = cut(first)
      expect(built1.picked.map((p) => p.number)).toEqual([3])
      expect(built1.partial.map((p) => [p.number, p.leftOut])).toEqual([[2, { keys: [WAITING], needs: ["#1"] }]])
      git("tag", "2026.09.29.01", built1.sha)

      // #4 (catalog-only, like #2419): rewords WAITING at its canonical position.
      const reworded = catalogModuleText("fr", [
        `  "common.save": "fr for common.save",`,
        `  "nav.outbox.title": "fr for nav.outbox.title",`,
        `  ${JSON.stringify(WAITING)}: "fr updated",`,
        ...middle.map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(`fr for ${k}`)},`),
      ])
      mergedPr(4, { [FR]: reworded })

      // #1 is now ready: #1 lands, #2 finishes by moving WAITING into canonical
      // order, and #4 picks cleanly right after with zero conflict.
      const second = planned([])
      expect(second.prs.map((p) => p.number)).toEqual([1, 2, 4])
      const built2 = cut(second)
      expect(built2.picked.map((p) => p.number)).toEqual([1, 2, 4])
      expect(built2.unpicked).toEqual([])
      expect(built2.partial).toEqual([])
      expect(show(built2.sha, FR)).toBe(reworded)
      nothingInProgress()
    })
  })
})
