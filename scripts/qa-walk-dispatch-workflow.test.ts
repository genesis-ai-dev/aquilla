// AQU-2951 — QA walk dispatch wiring for draft -> ready_for_review and
// removing the `on hold` label. When a PR's CI and preview finish while it is
// a draft or `on hold`, aquilla-bots preflight skips it; without re-dispatching
// on `ready_for_review` / `unlabeled`, the PR is never walked (as happened on
// PR #2340). At the same time, adding those pull_request types must not fire
// `dispatch_pr_closed` on open PRs.

import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

interface WorkflowStep {
  id?: string
  env?: Record<string, string>
  run?: string
}

interface DispatchWorkflow {
  on: {
    pull_request: { types: string[] }
  }
  jobs: {
    dispatch_preview_ready: { if: string; steps: WorkflowStep[] }
    dispatch_pr_closed: { if: string }
  }
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const workflowPath = path.join(repoRoot, ".github/workflows/qa-walk-dispatch.yml")
const workflow = parse(readFileSync(workflowPath, "utf8")) as DispatchWorkflow

describe("qa-walk-dispatch.yml pull_request wiring (AQU-2951)", () => {
  it("dispatches preview_ready on ready_for_review and unlabeling on hold without firing qa_pr_closed", () => {
    expect(workflow.on.pull_request.types).toEqual(
      expect.arrayContaining(["closed", "ready_for_review", "unlabeled"]),
    )

    const previewIf = workflow.jobs.dispatch_preview_ready.if
    expect(previewIf).toContain("github.event_name == 'pull_request'")
    expect(previewIf).toContain("github.event.pull_request.state == 'open'")
    expect(previewIf).toContain("github.event.pull_request.base.ref == 'dev'")
    expect(previewIf).toContain("github.event.pull_request.draft == false")
    expect(previewIf).toContain("github.event.pull_request.head.repo.full_name == github.repository")
    expect(previewIf).toContain("github.event.action == 'ready_for_review'")
    expect(previewIf).toContain("github.event.action == 'unlabeled'")
    expect(previewIf).toContain("github.event.label.name == 'on hold'")

    const resolveStep = workflow.jobs.dispatch_preview_ready.steps.find((s) => s.id === "resolve")
    expect(resolveStep?.env?.PULL_PR).toBe("${{ github.event.pull_request.number }}")
    expect(resolveStep?.run).toContain('"$EVENT_NAME" = "pull_request"')
    expect(resolveStep?.run).toContain('pr="$PULL_PR"')

    const closedIf = workflow.jobs.dispatch_pr_closed.if
    expect(closedIf).toContain("github.event_name == 'pull_request'")
    expect(closedIf).toContain("github.event.action == 'closed'")
    expect(closedIf).toContain("github.event.pull_request.merged == false")
  })
})
