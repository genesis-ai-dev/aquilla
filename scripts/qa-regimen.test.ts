import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const regimen = readFileSync(path.join(root, "e2e/journeys/QA-BOT-REGIMEN.md"), "utf8")
const deploy = readFileSync(path.join(root, "e2e/journeys/RELEASE-CUT.md"), "utf8")
const agents = readFileSync(path.join(root, "AGENTS.md"), "utf8")
const prBot = readFileSync(path.join(root, "e2e/journeys/PR-BOT.md"), "utf8")
const fixtures = readFileSync(path.join(root, "e2e/journeys/README.md"), "utf8")
const previewStack = readFileSync(path.join(root, "scripts/cloudflare-stack-preview.mjs"), "utf8")
const tooltip = readFileSync(path.join(root, "src/components/ui/tooltip.tsx"), "utf8")

describe("the merge rule the bots follow", () => {
  it("lets the agent merge its own pull request once the walk is PASS", () => {
    expect(regimen).toContain("An agent may merge its own pull request into `dev`")
    expect(regimen).toContain("is **PASS** for that sha")
    expect(regimen).toContain("no unresolved finding it could prove")
    expect(regimen).toContain("Those checks are the `ci.yml` jobs")
    expect(regimen).toContain("the label is `on hold`")
    expect(regimen).toContain("the base is not `dev`")
    expect(regimen).toContain("stacked on an open parent")
    expect(regimen).toContain("Inconclusive is a checker bug, not QA work.")
    expect(regimen).not.toContain("`FAIL`, `FLAKY`, and `BLOCKED` still merge")
    expect(regimen).toContain("GitHub Actions does not click merge")
    expect(regimen).toContain("`enforce_admins` is false")
    expect(agents).toContain("**Awaiting Deployment**")
    expect(agents).toContain("production calver tag")
    expect(agents).not.toContain("Dev Verification Needed")
    expect(agents).not.toContain("merged the ticket into `main`")
  })

  // Smart Jev is advisory since 2026-11-27 (docs/RELEASE-RISK-GATES.md §7;
  // `decide` in scripts/release-deploy-check.mjs deploys whatever it said).
  // Until then both docs said a FAIL holds the HEAD, and this test pinned
  // "does not deploy". The two old sentences must not come back.
  it("says no smart-Jev verdict holds a release HEAD", () => {
    for (const text of [regimen, deploy]) {
      expect(text).toContain("Only a result for the branch's current HEAD counts")
      expect(text).toContain("No Jev verdict holds the deploy")
      expect(text).not.toContain("means that HEAD does not deploy")
      expect(text).not.toContain("That HEAD does not deploy")
      expect(text).toContain("`INCONCLUSIVE` and `HARNESS UNAVAILABLE` do not hold")
      expect(text).toContain("does not affect the cut or the deploy")
    }
    expect(deploy).toContain("The workflow does not start Jev and does not read its result")
    expect(deploy).toContain("refs/heads/release/YYYY/MM/DD-NN")
  })
})

// AQU-1436: an AI-control claim used to come back FAIL on every preview for
// two reasons that were never the diff, so the walk said nothing. Both halves
// of the answer live in prose the bots read, and the recipe is the only place
// the device-local half can live at all — a trim of either silently brings the
// uninformative FAIL back.
describe("the AI fixture the bots walk (AQU-1436)", () => {
  it("tells the bot where hosted drafting comes from, that Set up AI is per browser, and to report the gap as NOT CHECKED", () => {
    // The key half: every preview has one, enforced at deploy time.
    expect(previewStack).toContain("OPENROUTER_API_KEY")
    expect(fixtures).toContain("platform `OPENROUTER_API_KEY` (AQU-1500)")
    // The device-local half: not a project column, so no seed can pre-answer it.
    expect(fixtures).toContain("`aiProviderChosen` is device-local")
    expect(fixtures).toContain("no such column in Postgres")
    expect(fixtures).toContain("Set up AI is not on this list, and cannot be.")
    // The one-off click, and what the tooltip says before and after it.
    expect(fixtures).toContain("Set up AI to enable")
    expect(fixtures).toContain("Translate with AI")
    // A name long enough to truncate (absorbed AQU-1437), in both the fixture
    // list and the rebuild recipe.
    const longName = "QA Long Project Name For Truncation And Ellipsis Acceptance Criteria"
    expect(longName.length).toBeGreaterThan(60)
    expect(fixtures.split(longName).length - 1).toBeGreaterThanOrEqual(2)
    // The verdict rule: a missing fixture is never a finding against the app.
    expect(prBot).toContain("An AI control is walkable on a preview too (AQU-1436)")
    expect(prBot).toContain("**NOT CHECKED**, naming which of the two was missing — never **FAIL**")
  })
})

// AQU-2260: a disabled control's note opens on a click. A walk that hovers for
// it posts FAIL against code that is right (PR 2151). The rule names the two
// slots a bot clicks and reads, so it is true only while the component still
// renders them under those names.
describe("the disabled control's note the bots walk (AQU-2260)", () => {
  it("tells the bot to click, and names the slots the component renders", () => {
    expect(prBot).toContain("A disabled control explains itself on a click, never on a hover")
    for (const slot of ["tooltip-disabled-trigger", "disabled-reason-note"]) {
      expect(tooltip).toContain(`data-slot="${slot}"`)
      expect(prBot).toContain(`[data-slot="${slot}"]`)
    }
  })
})

// PR 2382: a claim that names roles came back BLOCKED, then ran out of time,
// because the walk had no file to import, no way to hold a lower role and no
// address for a file. The recipe that got it walked is prose, so it stays true
// only while the files it names are in the tree and the screens still say what
// it quotes. A rename on either side fails here instead of in the next walk.
describe("the role claim the bots walk (PR 2382)", () => {
  const source = (file: string): string => readFileSync(path.join(root, file), "utf8")
  // The pages wrap at 78 columns; a quoted string may break across a line.
  const flat = (text: string): string => text.replace(/\s+/g, " ")
  const recipe = flat(prBot)

  it("names files to import that are in the tree, on both pages", () => {
    for (const file of [
      "parity/corpus/files/docx/docx-001.docx",
      "parity/corpus/files/pptx/pptx-004.pptx",
      "packages/idml-roundtrip/fixtures/valid/feature-rich.idml",
      "e2e/fixtures/sample.usfm",
    ]) {
      expect(existsSync(path.join(root, file)), file).toBe(true)
      expect(prBot).toContain(`\`${file}\``)
      expect(fixtures).toContain(`\`${file}\``)
    }
    // The one that imports and previews as nothing: named so nobody picks it.
    expect(existsSync(path.join(root, "packages/idml-roundtrip/fixtures/valid/biblica-profile.idml"))).toBe(true)
    expect(recipe).toContain("`biblica-profile.idml`")
  })

  it("gives the one address that opens a file, and where each preview is", () => {
    expect(prBot).toContain("## Walking a role claim")
    expect(source("src/App.tsx")).toContain('path="/project/:id/editor/file/:fileId"')
    expect(recipe).toContain("`/project/<projectId>/editor/file/<fileId>`")
    expect(source("src/components/ScriptureSideRail.tsx")).toContain('testId: "document-preview-edge-tab"')
    expect(recipe).toContain('[data-testid="document-preview-edge-tab"]')
    expect(source("src/lib/i18n/namespaces/bibleDocument.ts")).toContain('"bibleDocument.pane.preview": "Export preview"')
    expect(recipe).toContain("press **Export preview**")
  })

  it("lists the roles each place offers, and the controls that give and take one", () => {
    const rules = source("src/lib/access/grant-rules.ts")
    expect(rules).toContain("project: [PROJECT_LEAD, CONTRIBUTOR, REVIEWER, COMMENTER, VIEWER],")
    expect(rules).toContain("lane: [CONTRIBUTOR, REVIEWER, VIEWER],")
    expect(recipe).toContain("**Add people to <language>** offers Viewer, Reviewer and Contributor")
    expect(recipe).toContain("**Add people to <project>** offers Viewer, Commenter, Reviewer, Contributor and Project Lead")
    const org = source("src/lib/i18n/namespaces/org.ts")
    for (const [key, english, quoted] of [
      ["org.access.addPeopleTo", "Add people to {path}", "`Add people to <place>`"],
      ["org.access.tree.addAs", "Add as {role}", "**Add as <role>**"],
      ["org.access.edit.remove", "Remove {name}'s access here", "`Remove <name>'s access here`"],
      ["org.access.remove.confirm", "Remove access", "**Remove access**"],
    ] as const) {
      expect(org).toContain(`"${key}": "${english}"`)
      expect(recipe).toContain(quoted)
    }
  })

  it("quotes what tells the walker which role it holds", () => {
    const permissions = source("src/hooks/useProjectPermissions.ts")
    for (const banner of [
      "Viewing as viewer — read only",
      "Viewing as commenter — you can comment",
      "Viewing as reviewer — you can validate and comment",
    ]) {
      expect(permissions).toContain(`"${banner}"`)
      expect(recipe).toContain(`\`${banner}\``)
    }
    // Contributor and Project Lead have no banner; a disabled control's note names them.
    expect(source("src/lib/i18n/namespaces/common.ts")).toContain(
      '"{currentRole} cannot perform this action — you need at least {minRole} access."',
    )
    expect(recipe).toContain("`Project Leads cannot perform this action — you need at least Maintainer access.`")
    // An admin is Owner on dev, so it never stands in for a role.
    expect(source("auth-worker/src/middleware/platform-admin.ts")).toContain("export const adminElevationRequired")
    expect(recipe).toContain("**Never a platform admin.**")
  })
})
