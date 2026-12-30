import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

interface WorkflowStep {
  id?: string
  uses?: string
  with?: Record<string, string>
  env?: Record<string, string>
  run?: string
}

interface BouncebackDispatchWorkflow {
  on: {
    workflow_run: { workflows: string[]; types: string[] }
    check_run: { types: string[] }
    push: { branches: string[] }
    pull_request: { branches: string[]; types: string[] }
  }
  permissions: Record<string, string>
  jobs: {
    dispatch_checks_failed: { if: string; steps: WorkflowStep[] }
    dispatch_pr_bounceback_check: { if: string; steps: WorkflowStep[] }
    dispatch_dev_updated: { if: string; steps: WorkflowStep[] }
  }
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const workflowPath = path.join(repoRoot, ".github/workflows/pr-bounceback-dispatch.yml")
const workflow = parse(readFileSync(workflowPath, "utf8")) as BouncebackDispatchWorkflow

describe("pr-bounceback-dispatch.yml wiring", () => {
  it("dispatches pr_checks_failed, pr_bounceback_check, and dev_updated to aquilla-bots without checking out PR code", () => {
    expect(workflow.on.workflow_run.workflows).toEqual(["CI"])
    expect(workflow.on.workflow_run.types).toEqual(["completed"])
    expect(workflow.on.check_run.types).toEqual(["completed"])
    expect(workflow.on.push.branches).toEqual(["dev"])
    expect(workflow.on.pull_request.branches).toEqual(["dev"])
    expect(workflow.on.pull_request.types).toEqual(
      expect.arrayContaining(["opened", "reopened", "synchronize", "ready_for_review", "unlabeled"]),
    )

    // Never writes to public aquilla or checks out PR code
    expect(workflow.permissions).toEqual({ contents: "read", "pull-requests": "read" })
    for (const job of Object.values(workflow.jobs)) {
      expect(job.steps.some((s) => s.uses?.startsWith("actions/checkout"))).toBe(false)
      const appStep = job.steps.find((s) => s.id === "app")
      expect(appStep?.with?.repositories).toBe("aquilla-bots")
      expect(appStep?.with?.["permission-contents"]).toBe("write")
    }

    // Failing CI / preview check dispatch
    const checksIf = workflow.jobs.dispatch_checks_failed.if
    expect(checksIf).toContain("github.event.workflow_run.conclusion == 'failure'")
    expect(checksIf).toContain("github.event.workflow_run.conclusion == 'timed_out'")
    expect(checksIf).toContain("Workers Builds: aquilla-web-preview")
    expect(checksIf).toContain("github.event.check_run.conclusion == 'failure'")
    const checksResolve = workflow.jobs.dispatch_checks_failed.steps.find((s) => s.id === "resolve")
    expect(checksResolve?.run).toContain('index("on hold") == null')
    expect(checksResolve?.run).toContain(".draft == false")
    expect(checksResolve?.run).toContain(".head.sha == $sha")
    const checksDispatch = workflow.jobs.dispatch_checks_failed.steps.at(-1)
    expect(checksDispatch?.run).toContain("event_type=pr_checks_failed")

    // PR conflict / ready_for_review / unhold dispatch
    const prIf = workflow.jobs.dispatch_pr_bounceback_check.if
    expect(prIf).toContain("github.event.pull_request.base.ref == 'dev'")
    expect(prIf).toContain("github.event.pull_request.draft == false")
    expect(prIf).toContain("github.event.label.name == 'on hold'")
    const prResolve = workflow.jobs.dispatch_pr_bounceback_check.steps.find((s) => s.id === "resolve")
    expect(prResolve?.run).toContain('"$mergeable" != "false"')
    const prDispatch = workflow.jobs.dispatch_pr_bounceback_check.steps.at(-1)
    expect(prDispatch?.run).toContain("event_type=pr_bounceback_check")

    // Push to dev sweep dispatch
    expect(workflow.jobs.dispatch_dev_updated.if).toContain("github.ref == 'refs/heads/dev'")
    const devDispatch = workflow.jobs.dispatch_dev_updated.steps.at(-1)
    expect(devDispatch?.run).toContain("event_type=dev_updated")
  })
})
