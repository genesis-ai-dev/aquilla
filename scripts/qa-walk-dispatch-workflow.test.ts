// AQU-2951 — QA walk dispatch wiring for draft -> ready_for_review and
// removing the `on hold` label. When a PR's CI and preview finish while it is
// a draft or `on hold`, aquilla-bots preflight skips it; without re-dispatching
// on `ready_for_review` / `unlabeled`, the PR is never walked (as happened on
// PR #2340). At the same time, adding those pull_request types must not fire
// `dispatch_pr_closed` on open PRs.

import { describe, it, expect } from "vitest"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

interface WorkflowStep {
  id?: string
  uses?: string
  env?: Record<string, string>
  run?: string
}

interface DispatchWorkflow {
  on: {
    pull_request: { types: string[] }
  }
  permissions: Record<string, string>
  jobs: {
    dispatch_preview_ready: { if: string; steps: WorkflowStep[] }
    dispatch_pr_closed: { if: string; steps: WorkflowStep[] }
  }
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const workflowPath = path.join(repoRoot, ".github/workflows/qa-walk-dispatch.yml")
const workflow = parse(readFileSync(workflowPath, "utf8")) as DispatchWorkflow

const HEAD_SHA = "d414cc66b3104704e8fc23d6eafc387f2c1f63df"
const OLD_SHA = "1111111111111111111111111111111111111111"

interface StubApiState {
  pr?: Record<string, unknown>
  ciRuns?: Array<Record<string, unknown>>
  checkRuns?: Array<Record<string, unknown>>
  comments?: Array<Record<string, unknown>>
}

function runResolveStep(envOverrides: Record<string, string>, apiState: StubApiState) {
  const resolveStep = workflow.jobs.dispatch_preview_ready.steps.find((s) => s.id === "resolve")
  if (!resolveStep?.run) throw new Error("resolve step missing")

  const dir = mkdtempSync(path.join(os.tmpdir(), "qa-walk-dispatch-test-"))
  try {
    const outFile = path.join(dir, "github_output")
    writeFileSync(outFile, "")

    const pr = {
      number: 2480,
      state: "open",
      draft: false,
      title: "Fix build",
      base: { ref: "dev" },
      head: { sha: HEAD_SHA, repo: { full_name: "genesis-ai-dev/aquilla" } },
      labels: [],
      ...apiState.pr,
    }
    writeFileSync(path.join(dir, "pr.json"), JSON.stringify(pr))
    writeFileSync(
      path.join(dir, "runs.json"),
      JSON.stringify({
        workflow_runs: apiState.ciRuns ?? [
          { name: "CI", path: ".github/workflows/ci.yml", status: "completed", conclusion: "success", created_at: "2026-12-22T12:00:00Z" },
        ],
      }),
    )
    writeFileSync(
      path.join(dir, "checks.json"),
      JSON.stringify({
        check_runs: apiState.checkRuns ?? [
          { id: 100, name: "Workers Builds: aquilla-web-preview", status: "completed", conclusion: "success" },
        ],
      }),
    )
    writeFileSync(path.join(dir, "comments.json"), JSON.stringify([apiState.comments ?? []]))

    const ghStub = path.join(dir, "gh")
    writeFileSync(
      ghStub,
      `#!/usr/bin/env bash
set -euo pipefail
# Stub gh api: inspect endpoint argument and emit matching fixture JSON.
endpoint=""
for arg in "$@"; do
  case "$arg" in
    repos/*) endpoint="$arg" ;;
  esac
done
case "$endpoint" in
  *"/pulls/2480") cat "${dir}/pr.json" ;;
  *"/actions/runs"*) cat "${dir}/runs.json" ;;
  *"/check-runs"*) cat "${dir}/checks.json" ;;
  *"/issues/2480/comments"*) cat "${dir}/comments.json" ;;
  *) echo "unexpected gh api endpoint: $endpoint" >&2; exit 1 ;;
esac
`,
    )
    chmodSync(ghStub, 0o755)

    const stdout = execFileSync("/bin/bash", ["-c", resolveStep.run], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH || "/usr/local/bin:/usr/bin:/bin"}`,
        GITHUB_OUTPUT: outFile,
        GH_TOKEN: "test-token",
        REPO: "genesis-ai-dev/aquilla",
        EVENT_NAME: "workflow_run",
        ISSUE_PR: "",
        PULL_PR: "",
        WF_PR: "2480",
        WF_BRANCH: "fix/example",
        WF_SHA: HEAD_SHA,
        CR_PR: "",
        CR_SHA: "",
        ...envOverrides,
      },
    })

    const outputs = Object.fromEntries(
      readFileSync(outFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const idx = line.indexOf("=")
          return [line.slice(0, idx), line.slice(idx + 1)]
        }),
    )
    return { stdout, outputs }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("qa-walk-dispatch.yml pull_request wiring (AQU-2951)", () => {
  it("dispatches preview_ready on ready_for_review and unlabeling on hold without firing qa_pr_closed", () => {
    expect(workflow.on.pull_request.types).toEqual(
      expect.arrayContaining(["closed", "ready_for_review", "unlabeled"]),
    )
    expect(workflow.permissions).toEqual({
      contents: "read",
      "pull-requests": "read",
      actions: "read",
      checks: "read",
      issues: "read",
    })
    for (const job of Object.values(workflow.jobs)) {
      expect(job.steps.some((s) => s.uses?.startsWith("actions/checkout"))).toBe(false)
    }

    const previewIf = workflow.jobs.dispatch_preview_ready.if
    expect(previewIf).toContain("github.event_name == 'pull_request'")
    expect(previewIf).toContain("github.event.pull_request.state == 'open'")
    expect(previewIf).toContain("github.event.pull_request.base.ref == 'dev'")
    expect(previewIf).toContain("github.event.pull_request.draft == false")
    expect(previewIf).toContain("github.event.pull_request.head.repo.full_name == github.repository")
    expect(previewIf).toContain("github.event.action == 'ready_for_review'")
    expect(previewIf).toContain("github.event.action == 'unlabeled'")
    expect(previewIf).toContain("github.event.label.name == 'on hold'")
    expect(previewIf).toContain("contains(github.event.comment.body, '<!-- aquilla-qa-preview -->')")
    // Cloudflare's bot comment fires ~1s after the Workers Builds check_run;
    // dispatching on both causes immediate duplicate runs and cancellations.
    expect(previewIf).not.toContain("cloudflare-workers-and-pages[bot]")

    const resolveStep = workflow.jobs.dispatch_preview_ready.steps.find((s) => s.id === "resolve")
    expect(resolveStep?.env?.PULL_PR).toBe("${{ github.event.pull_request.number }}")
    expect(resolveStep?.run).toContain('"$EVENT_NAME" = "pull_request"')
    expect(resolveStep?.run).toContain('pr="$PULL_PR"')

    const dispatchStep = workflow.jobs.dispatch_preview_ready.steps.at(-1)
    expect(dispatchStep?.run).toContain('client_payload[head_sha]=${HEAD_SHA}')

    const closedIf = workflow.jobs.dispatch_pr_closed.if
    expect(closedIf).toContain("github.event_name == 'pull_request'")
    expect(closedIf).toContain("github.event.action == 'closed'")
    expect(closedIf).toContain("github.event.pull_request.merged == false")
  })

  it.each<{
    name: string
    env?: Record<string, string>
    api: StubApiState
    shouldDispatch: boolean
  }>([
    {
      name: "skips when preview finishes while CI is still running",
      env: { EVENT_NAME: "check_run", WF_PR: "", WF_SHA: "", CR_PR: "2480", CR_SHA: HEAD_SHA },
      api: {
        ciRuns: [{ name: "CI", path: ".github/workflows/ci.yml", status: "in_progress", conclusion: null, created_at: "2026-12-22T12:00:00Z" }],
      },
      shouldDispatch: false,
    },
    {
      name: "skips when CI finishes while preview build is still running",
      api: {
        checkRuns: [{ id: 100, name: "Workers Builds: aquilla-web-preview", status: "in_progress", conclusion: null }],
      },
      shouldDispatch: false,
    },
    {
      name: "skips when latest CI run failed",
      env: { EVENT_NAME: "check_run", WF_PR: "", WF_SHA: "", CR_PR: "2480", CR_SHA: HEAD_SHA },
      api: {
        ciRuns: [
          { name: "CI", path: ".github/workflows/ci.yml", status: "completed", conclusion: "success", created_at: "2026-12-22T11:00:00Z" },
          { name: "CI", path: ".github/workflows/ci.yml", status: "completed", conclusion: "failure", created_at: "2026-12-22T12:00:00Z" },
        ],
      },
      shouldDispatch: false,
    },
    {
      name: "skips when latest preview check failed",
      api: {
        checkRuns: [
          { id: 100, name: "Workers Builds: aquilla-web-preview", status: "completed", conclusion: "success" },
          { id: 101, name: "Workers Builds: aquilla-web-preview", status: "completed", conclusion: "failure" },
        ],
      },
      shouldDispatch: false,
    },
    {
      name: "skips draft PRs even when CI and preview are green",
      api: { pr: { draft: true } },
      shouldDispatch: false,
    },
    {
      name: "skips PRs labeled on hold even when CI and preview are green",
      api: { pr: { labels: [{ name: "on hold" }] } },
      shouldDispatch: false,
    },
    {
      name: "skips stale check/workflow completions after a newer push",
      env: { EVENT_NAME: "workflow_run", WF_PR: "2480", WF_SHA: OLD_SHA },
      api: {},
      shouldDispatch: false,
    },
    {
      name: "skips when a walk marker comment already exists for head SHA",
      api: {
        comments: [{ author_association: "MEMBER", body: `<!-- aquilla-qa-walk ${HEAD_SHA.slice(0, 12)} -->\n## QA walk — #2480 @ ${HEAD_SHA}\n\n**PASS**` }],
      },
      shouldDispatch: false,
    },
    {
      name: "skips when the walk marker comes from a login named in WALK_TRUSTED_LOGINS",
      env: { WALK_TRUSTED_LOGINS: "someone, walk-bot[bot]" },
      api: {
        comments: [{ author_association: "CONTRIBUTOR", user: { login: "walk-bot[bot]" }, body: `<!-- aquilla-qa-walk ${HEAD_SHA} -->\n## QA walk — #2480 @ ${HEAD_SHA}\n\n**PASS**` }],
      },
      shouldDispatch: false,
    },
    {
      // Anyone can comment on a public PR: a stranger's marker must not stop the walk.
      name: "dispatches when the only walk marker for head SHA is from an untrusted author",
      api: {
        comments: [{ author_association: "NONE", user: { login: "stranger" }, body: `<!-- aquilla-qa-walk ${HEAD_SHA} -->\n## QA walk — #2480 @ ${HEAD_SHA}\n\n**PASS**` }],
      },
      shouldDispatch: true,
    },
    {
      name: "skips when a walk heading comment already exists for head SHA",
      api: {
        comments: [{ author_association: "COLLABORATOR", body: `## QA walk — #2480 @ \`${HEAD_SHA}\`\n\n**NOT CHECKED**` }],
      },
      shouldDispatch: false,
    },
    {
      name: "dispatches once when both CI and preview are green and only an older SHA was walked",
      api: {
        comments: [{ body: `<!-- aquilla-qa-walk ${OLD_SHA} -->\n## QA walk — #2480 @ ${OLD_SHA}\n\n**PASS**` }],
      },
      shouldDispatch: true,
    },
    {
      name: "dispatches on ready_for_review when CI and preview are already green",
      env: { EVENT_NAME: "pull_request", WF_PR: "", WF_SHA: "", PULL_PR: "2480" },
      api: {},
      shouldDispatch: true,
    },
  ])("join gate: $name", ({ env, api, shouldDispatch }) => {
    const { outputs } = runResolveStep(env ?? {}, api)
    if (shouldDispatch) {
      expect(outputs).toEqual({
        pr_number: "2480",
        pr_title: "Fix build",
        head_sha: HEAD_SHA,
      })
    } else {
      expect(outputs.pr_number).toBeUndefined()
    }
  })
})
