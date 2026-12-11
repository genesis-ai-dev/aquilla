import { describe, it, expect } from "vitest"
import {
  ROLE,
  canAttachSourceAudio,
  canSetTrackVolume,
  requiredRoleFor,
  canPerform,
  canOpenAssignUi,
  scopedLanesFor,
  canSubmitAssignment,
  foreignRoleFor,
  effectiveCommentRoleFor,
  canMutateComment,
  commentFloorsFrom,
  DEFAULT_COMMENT_FLOORS,
  DEFAULT_IMPORT_MIN_ROLE,
  resolveImportFloor,
  canImportSourceFiles,
  importDenialFloor,
  DEFAULT_EXPORT_MIN_ROLE,
  resolveExportFloor,
  canDownloadOriginals,
} from "./role-policy"
// The server's own table, read directly so the two cannot drift unnoticed.
import { REQUIRED_ROLE as SERVER_REQUIRED_ROLE } from "../../../sync-worker/src/events/role-policy"
import { denialMessage, type DenialT } from "@/lib/permissions/denial"
import { translate } from "@/lib/i18n/translate"

describe("role-policy (client mirror)", () => {
  it("mirrors the server's required roles for the kinds that broke in prod", () => {
    // cell.waive is contributor-level — a translator dismissing a flag on their
    // own cell. The prod 403 was scope, not role; this locks the role in so a
    // future server change forces this mirror to update too.
    expect(requiredRoleFor("cell.waive")).toBe(ROLE.CONTRIBUTOR)
    expect(requiredRoleFor("cell.validate")).toBe(ROLE.REVIEWER)
    expect(requiredRoleFor("source.cell.commit")).toBe(ROLE.CONTRIBUTOR)
    expect(requiredRoleFor("comment.create")).toBe(ROLE.COMMENTER)
  })

  it("returns null for unknown kinds (fail-open, server stays authoritative)", () => {
    expect(requiredRoleFor("some.future.kind")).toBeNull()
  })

  // AQU-1068: the three cell-editing kinds sit at COMMENTER — the LOWEST rung
  // the project's `cellEditingFloor` may be set to, since that tier gate is
  // what actually decides and it lives on the server. Lowered from CONTRIBUTOR
  // with the server (Matthew's review, Sam approved 2026-09-08).
  //
  // This mirror is the half that fails SILENTLY when it drifts high: a
  // commenter on a project whose tier is "commenter" would have their insert
  // refused before it ever reached the outbox, so the button would do nothing
  // and produce no 403 to explain itself.
  it("mirrors the COMMENTER floor the cell-editing tiers are measured against", () => {
    expect(requiredRoleFor("source.cell.create")).toBe(ROLE.COMMENTER)
    expect(requiredRoleFor("source.cell.delete")).toBe(ROLE.COMMENTER)
    expect(requiredRoleFor("source.cell.reorder")).toBe(ROLE.COMMENTER)
    // AQU-2647: a source edit's static floor is Contributor, the lowest the
    // source-text setting can admit. The setting itself (default Maintainer)
    // is what refuses a lower rank.
    expect(requiredRoleFor("source.cell.commit")).toBe(ROLE.CONTRIBUTOR)
    expect(requiredRoleFor("source.cell.visibility.set")).toBe(ROLE.CONTRIBUTOR)
  })

  it("lets the client enqueue a commenter's insert instead of blocking it locally", () => {
    expect(canPerform("source.cell.create", ROLE.COMMENTER)).toBe(true)
    expect(canPerform("source.cell.create", ROLE.VIEWER)).toBe(false)
  })

  // ── AQU-1000: the foreign-comment floor ─────────────────────────────────
  //
  // REGRESSION GUARD. The mirror used to carry only the self floors, so
  // `canPerform("comment.resolve", 200)` said yes for EVERY thread — including
  // ones the caller did not write, which the server refuses. The UI believed
  // it, offered Resolve, flipped the thread optimistically, and the 403 flipped
  // it back. Resolve authority is a function of (role, who wrote the thread);
  // anything that collapses it back to role alone reintroduces the bug.
  describe("foreign-comment floors (AQU-1000)", () => {
    it("carries a second, higher floor for acting on someone else's comment", () => {
      // Closing a thread is bookkeeping and is reversible, so it sits lower
      // than rewriting or destroying what another person actually said.
      expect(foreignRoleFor("comment.resolve")).toBe(ROLE.CONTRIBUTOR)
      expect(foreignRoleFor("comment.edit")).toBe(ROLE.MAINTAINER)
      expect(foreignRoleFor("comment.delete")).toBe(ROLE.MAINTAINER)
    })

    it("keeps the self floor at commenter — lowering the foreign bar never raises the self one", () => {
      expect(effectiveCommentRoleFor("comment.resolve", true)).toBe(ROLE.COMMENTER)
      expect(effectiveCommentRoleFor("comment.edit", true)).toBe(ROLE.COMMENTER)
    })

    it("applies the foreign floor on a thread the caller did not write", () => {
      expect(effectiveCommentRoleFor("comment.resolve", false)).toBe(ROLE.CONTRIBUTOR)
      expect(effectiveCommentRoleFor("comment.edit", false)).toBe(ROLE.MAINTAINER)
    })

    it("lets a commenter resolve their OWN thread but not a foreign one", () => {
      expect(canMutateComment("comment.resolve", ROLE.COMMENTER, true)).toBe(true)
      expect(canMutateComment("comment.resolve", ROLE.COMMENTER, false)).toBe(false)
    })

    it("denies a reviewer a foreign resolve — 300 is still below the contributor bar", () => {
      expect(canMutateComment("comment.resolve", ROLE.REVIEWER, false)).toBe(false)
      expect(canMutateComment("comment.resolve", ROLE.REVIEWER, true)).toBe(true)
    })

    it("lets a contributor resolve any thread", () => {
      expect(canMutateComment("comment.resolve", ROLE.CONTRIBUTOR, true)).toBe(true)
      expect(canMutateComment("comment.resolve", ROLE.CONTRIBUTOR, false)).toBe(true)
    })

    it("still refuses a contributor a foreign EDIT or DELETE (unchanged, no regression)", () => {
      expect(canMutateComment("comment.edit", ROLE.CONTRIBUTOR, false)).toBe(false)
      expect(canMutateComment("comment.delete", ROLE.CONTRIBUTOR, false)).toBe(false)
      expect(canMutateComment("comment.edit", ROLE.MAINTAINER, false)).toBe(true)
      expect(canMutateComment("comment.delete", ROLE.MAINTAINER, false)).toBe(true)
    })

    it("refuses a viewer either way — below even the self floor", () => {
      expect(canMutateComment("comment.resolve", ROLE.VIEWER, true)).toBe(false)
      expect(canMutateComment("comment.resolve", ROLE.VIEWER, false)).toBe(false)
    })

    it("fails open on an unknown role and an unmapped kind", () => {
      // Local / git-imported projects have no sync role; the server is still
      // authoritative, so we never block on a guess.
      expect(canMutateComment("comment.resolve", null, false)).toBe(true)
      expect(foreignRoleFor("some.future.kind")).toBeNull()
      expect(effectiveCommentRoleFor("some.future.kind", false)).toBeNull()
      expect(canMutateComment("some.future.kind", ROLE.VIEWER, false)).toBe(true)
    })
  })

  it("keeps the structural file.* kinds at the maintainer floor", () => {
    // Both relayout the timeline for every collaborator, so they sit a rung
    // above the contributor-level editing kinds. Drift here costs a redundant
    // 403 rather than a hole, but it defeats the guard — so pin both sides.
    // AQU-2204: project lead and above choose a file's timing.
    expect(requiredRoleFor("file.timing.set")).toBe(ROLE.PROJECT_LEAD)
    expect(requiredRoleFor("file.track.set")).toBe(ROLE.MAINTAINER)
  })

  it("keeps sidebar folder moves at the file.rename floor", () => {
    expect(requiredRoleFor("file.corpus.set")).toBe(ROLE.CONTRIBUTOR)
    expect(canPerform("file.corpus.set", ROLE.CONTRIBUTOR)).toBe(true)
    expect(canPerform("file.corpus.set", ROLE.REVIEWER)).toBe(false)
  })

  // AQU-1569: deliberately a rung ABOVE its file.corpus.set neighbour. Moving
  // one file into a folder is that file's business; reordering a group rewrites
  // the sidebar every member of the project reads. The client mirror has to
  // agree with sync-worker/src/events/role-policy.ts or the drag handle shows
  // for people whose drop the server will refuse.
  it("keeps a hand-placed file order at the project-setup floor", () => {
    expect(requiredRoleFor("file.reorder")).toBe(ROLE.PROJECT_LEAD)
    expect(canPerform("file.reorder", ROLE.PROJECT_LEAD)).toBe(true)
    expect(canPerform("file.reorder", ROLE.CONTRIBUTOR)).toBe(false)
  })

  // ── The setup/handoff line (AQU-646, Sam 2026-08-18) ────────────────────
  //
  // The client's own process settles the film, the cue pairings and the
  // character sheets BEFORE handing the project to translators and dubbers.
  // Those people are contributors, and none of these three is theirs to
  // change: each one silently rewrites what everybody else is working against.
  it("keeps project SETUP above the contributors who receive the handoff", () => {
    expect(requiredRoleFor("file.video.set")).toBe(ROLE.PROJECT_LEAD)
    expect(requiredRoleFor("cell.link.set")).toBe(ROLE.PROJECT_LEAD)
  })

  it("refuses both for a contributor, and allows them for a lead", () => {
    for (const kind of ["file.video.set", "cell.link.set"]) {
      expect(canPerform(kind, ROLE.CONTRIBUTOR)).toBe(false)
      expect(canPerform(kind, ROLE.PROJECT_LEAD)).toBe(true)
    }
  })

  it("puts the characters above even a project lead (Sam, 2026-08-20)", () => {
    // Characters are one person's job here: the client's producer owns the
    // sheets and holds maintainer, and nobody below her reconciles them. A
    // lead can still link the film and cut the pairings — this is the one
    // piece of setup that went a rung higher than the rest.
    expect(requiredRoleFor("cast.assign")).toBe(ROLE.MAINTAINER)
    expect(canPerform("cast.assign", ROLE.PROJECT_LEAD)).toBe(false)
    expect(canPerform("cast.assign", ROLE.MAINTAINER)).toBe(true)
  })

  it("lets a project lead pass the static milestone floor, but not a contributor (AQU-2309)", () => {
    // Project lead is the lowest rung milestoneFloor can admit. The tier
    // itself (maintainer unless opened) is canSetMilestones, not this table.
    for (const kind of ["file.milestone.set", "file.milestone.remove"]) {
      expect(requiredRoleFor(kind)).toBe(ROLE.PROJECT_LEAD)
      expect(canPerform(kind, ROLE.CONTRIBUTOR)).toBe(false)
      expect(canPerform(kind, ROLE.PROJECT_LEAD)).toBe(true)
      expect(canPerform(kind, ROLE.MAINTAINER)).toBe(true)
    }
  })

  it("lets a project lead label a cell, but not a contributor (AQU-2408)", () => {
    // A label is metadata on the line, not a character: it sits a rung below
    // cast.assign. Project lead is the static floor — the lowest rung the
    // project's cellLabelFloor tier can admit; the tier itself (maintainer
    // unless opened) is enforced by src/lib/cell-label-gate.ts.
    expect(requiredRoleFor("cell.label.set")).toBe(ROLE.PROJECT_LEAD)
    expect(canPerform("cell.label.set", ROLE.CONTRIBUTOR)).toBe(false)
    expect(canPerform("cell.label.set", ROLE.PROJECT_LEAD)).toBe(true)
    expect(canPerform("cell.label.set", ROLE.MAINTAINER)).toBe(true)
    expect(requiredRoleFor("cell.label.set")!).toBeLessThan(requiredRoleFor("cast.assign")!)
  })

  it("knows about cast.assign at all", () => {
    // It was absent from this mirror until 2026-08-18. `canPerform` fails open
    // on an unknown kind, so the character-import button's own permission check
    // returned true for every role and the server's 403 was the only guard.
    expect(requiredRoleFor("cast.assign")).not.toBeNull()
  })

  describe("canPerform", () => {
    it("blocks only when role is KNOWN and provably below the requirement", () => {
      expect(canPerform("cell.validate", ROLE.COMMENTER)).toBe(false) // 200 < 300
      expect(canPerform("cell.validate", ROLE.REVIEWER)).toBe(true) // 300 >= 300
      expect(canPerform("cell.validate", ROLE.OWNER)).toBe(true)
    })

    it("fails open when the role is unknown", () => {
      expect(canPerform("cell.validate", null)).toBe(true)
      expect(canPerform("cell.validate", undefined)).toBe(true)
    })

    it("fails open for unmapped kinds even with a low role", () => {
      expect(canPerform("some.future.kind", ROLE.VIEWER)).toBe(true)
    })
  })

  // AQU-496: self-assignment carve-out for assignment.create.
  describe("canOpenAssignUi", () => {
    it("leads/maintainers/owners can always open the UI, regardless of allowSelfAssignment", () => {
      expect(canOpenAssignUi(ROLE.PROJECT_LEAD, false)).toBe(true)
      expect(canOpenAssignUi(ROLE.MAINTAINER, false)).toBe(true)
      expect(canOpenAssignUi(ROLE.OWNER, false)).toBe(true)
      expect(canOpenAssignUi(ROLE.PROJECT_LEAD, true)).toBe(true)
    })

    it("CONTRIBUTOR can open the UI only when allowSelfAssignment is on", () => {
      expect(canOpenAssignUi(ROLE.CONTRIBUTOR, false)).toBe(false)
      expect(canOpenAssignUi(ROLE.CONTRIBUTOR, true)).toBe(true)
    })

    it("below CONTRIBUTOR (viewer/commenter/reviewer) can never open the UI, even with allowSelfAssignment on", () => {
      expect(canOpenAssignUi(ROLE.VIEWER, true)).toBe(false)
      expect(canOpenAssignUi(ROLE.COMMENTER, true)).toBe(false)
      expect(canOpenAssignUi(ROLE.REVIEWER, true)).toBe(false)
    })

    it("fails closed (not open) when role is unknown — unlike canPerform's fail-open default", () => {
      expect(canOpenAssignUi(null, true)).toBe(false)
      expect(canOpenAssignUi(undefined, true)).toBe(false)
    })

    it("uses the org-configured assignment floor for assigning others", () => {
      expect(canOpenAssignUi(ROLE.REVIEWER, false, ROLE.REVIEWER)).toBe(true)
      expect(canOpenAssignUi(ROLE.PROJECT_LEAD, false, ROLE.MAINTAINER)).toBe(false)
      expect(canOpenAssignUi(ROLE.PROJECT_LEAD, true, ROLE.MAINTAINER)).toBe(true)
    })
  })

  describe("canSubmitAssignment", () => {
    it("leads/maintainers can assign to ANYONE, regardless of allowSelfAssignment", () => {
      expect(canSubmitAssignment(ROLE.PROJECT_LEAD, false, 1, 999)).toBe(true)
      expect(canSubmitAssignment(ROLE.MAINTAINER, false, 1, 999)).toBe(true)
    })

    it("CONTRIBUTOR can self-assign only when allowSelfAssignment is on", () => {
      expect(canSubmitAssignment(ROLE.CONTRIBUTOR, true, 1, 1)).toBe(true)
      expect(canSubmitAssignment(ROLE.CONTRIBUTOR, false, 1, 1)).toBe(false)
    })

    it("CONTRIBUTOR can NEVER assign to another user, even with allowSelfAssignment on", () => {
      expect(canSubmitAssignment(ROLE.CONTRIBUTOR, true, 1, 2)).toBe(false)
    })

    it("below CONTRIBUTOR can never self-assign, even with allowSelfAssignment on", () => {
      expect(canSubmitAssignment(ROLE.REVIEWER, true, 1, 1)).toBe(false)
      expect(canSubmitAssignment(ROLE.VIEWER, true, 1, 1)).toBe(false)
    })

    it("fails closed when callerUserId is unknown, even in self-assign mode", () => {
      expect(canSubmitAssignment(ROLE.CONTRIBUTOR, true, null, 1)).toBe(false)
      expect(canSubmitAssignment(ROLE.CONTRIBUTOR, true, undefined, 1)).toBe(false)
    })

    it("fails closed when roleLevel is unknown", () => {
      expect(canSubmitAssignment(null, true, 1, 1)).toBe(false)
    })

    it("allows assignment to others at a lowered org floor", () => {
      expect(
        canSubmitAssignment(ROLE.REVIEWER, false, 1, 2, ROLE.REVIEWER),
      ).toBe(true)
    })

    it("requires self-assignment below a raised org floor", () => {
      expect(
        canSubmitAssignment(ROLE.PROJECT_LEAD, false, 1, 2, ROLE.MAINTAINER),
      ).toBe(false)
      expect(
        canSubmitAssignment(ROLE.PROJECT_LEAD, true, 1, 1, ROLE.MAINTAINER),
      ).toBe(true)
      expect(
        canSubmitAssignment(ROLE.PROJECT_LEAD, true, 1, 2, ROLE.MAINTAINER),
      ).toBe(false)
    })
  })

  // AQU-1002: the org-configurable half of comment policy. The regression to
  // guard is that omitting the floors reproduces pre-AQU-1002 behaviour
  // exactly — every existing caller passes three arguments.
  describe("org-configurable comment floors (AQU-1002)", () => {
    it("defaults reproduce the pre-AQU-1002 floors", () => {
      expect(DEFAULT_COMMENT_FLOORS.createMinRole).toBe(ROLE.COMMENTER)
      expect(DEFAULT_COMMENT_FLOORS.resolveMinRole).toBe(ROLE.CONTRIBUTOR)
      // Omitting the argument entirely must behave identically.
      expect(effectiveCommentRoleFor("comment.resolve", false)).toBe(ROLE.CONTRIBUTOR)
      expect(effectiveCommentRoleFor("comment.create", false)).toBe(ROLE.COMMENTER)
    })

    it("raises the create floor when the org configured one", () => {
      const floors = { createMinRole: ROLE.CONTRIBUTOR, resolveMinRole: ROLE.CONTRIBUTOR }
      expect(canMutateComment("comment.create", ROLE.REVIEWER, true, floors)).toBe(false)
      expect(canMutateComment("comment.create", ROLE.CONTRIBUTOR, true, floors)).toBe(true)
    })

    it("never lowers the create floor below the server's static one", () => {
      // VIEWER is under the static COMMENTER floor the server still enforces,
      // so a floor set that low must not make the client offer the composer.
      const floors = { createMinRole: ROLE.VIEWER, resolveMinRole: ROLE.CONTRIBUTOR }
      expect(effectiveCommentRoleFor("comment.create", true, floors)).toBe(ROLE.COMMENTER)
      expect(canMutateComment("comment.create", ROLE.VIEWER, true, floors)).toBe(false)
    })

    it("applies the resolve floor only to threads the caller did not author", () => {
      const strict = { createMinRole: ROLE.COMMENTER, resolveMinRole: ROLE.MAINTAINER }
      // Somebody else's thread: held to the raised floor.
      expect(canMutateComment("comment.resolve", ROLE.CONTRIBUTOR, false, strict)).toBe(false)
      expect(canMutateComment("comment.resolve", ROLE.MAINTAINER, false, strict)).toBe(true)
      // Their OWN thread: the ownership carve-out survives any floor.
      expect(canMutateComment("comment.resolve", ROLE.COMMENTER, true, strict)).toBe(true)
    })

    it("lets an org open foreign resolve below AQU-999's contributor default", () => {
      const relaxed = { createMinRole: ROLE.COMMENTER, resolveMinRole: ROLE.COMMENTER }
      expect(canMutateComment("comment.resolve", ROLE.COMMENTER, false, relaxed)).toBe(true)
      expect(canMutateComment("comment.resolve", ROLE.REVIEWER, false, relaxed)).toBe(true)
    })

    it("leaves foreign edit/delete on their static maintainer floor", () => {
      // Only resolve is configurable — rewriting or removing another person's
      // words is not a policy orgs asked to tune.
      const relaxed = { createMinRole: ROLE.COMMENTER, resolveMinRole: ROLE.COMMENTER }
      expect(canMutateComment("comment.edit", ROLE.CONTRIBUTOR, false, relaxed)).toBe(false)
      expect(canMutateComment("comment.delete", ROLE.CONTRIBUTOR, false, relaxed)).toBe(false)
      expect(canMutateComment("comment.edit", ROLE.MAINTAINER, false, relaxed)).toBe(true)
    })

    it("still fails open on an unknown role (local / git-imported project)", () => {
      const strict = { createMinRole: ROLE.MAINTAINER, resolveMinRole: ROLE.MAINTAINER }
      expect(canMutateComment("comment.create", null, true, strict)).toBe(true)
      expect(canMutateComment("comment.resolve", null, false, strict)).toBe(true)
    })
  })

  describe("commentFloorsFrom (AQU-1002)", () => {
    it("falls back to the defaults when the server sent no floors", () => {
      expect(commentFloorsFrom(undefined)).toEqual(DEFAULT_COMMENT_FLOORS)
      expect(commentFloorsFrom(null)).toEqual(DEFAULT_COMMENT_FLOORS)
      expect(commentFloorsFrom({})).toEqual(DEFAULT_COMMENT_FLOORS)
    })

    it("reads floors the server did send", () => {
      expect(
        commentFloorsFrom({ commentCreateMinRole: 300, commentResolveMinRole: 600 }),
      ).toEqual({ createMinRole: 300, resolveMinRole: 600 })
    })

    it("defaults each floor independently", () => {
      expect(commentFloorsFrom({ commentResolveMinRole: 600 })).toEqual({
        createMinRole: ROLE.COMMENTER,
        resolveMinRole: 600,
      })
    })

    it("ignores out-of-ladder values rather than clamping them", () => {
      expect(
        commentFloorsFrom({ commentCreateMinRole: 9999, commentResolveMinRole: -1 }),
      ).toEqual(DEFAULT_COMMENT_FLOORS)
    })
  })
})

describe("scopedLanesFor — the lanes a lane-limited member may open", () => {
  const lanes = ["", "es", "de"]
  const lane = (value: string) => ({ kind: "lane", value })

  it("leaves MAINTAINER+ to the full switcher (null), whatever their scopes", () => {
    expect(scopedLanesFor(ROLE.MAINTAINER, [lane("es")], lanes)).toBeNull()
    expect(scopedLanesFor(ROLE.OWNER, [lane("es")], lanes)).toBeNull()
  })

  it("limits a project lead to the lanes their scopes name", () => {
    expect(scopedLanesFor(ROLE.PROJECT_LEAD, [lane("es")], lanes)).toEqual(["es"])
  })

  it("leaves a member with no lane scopes on the AQU-608 rule (null)", () => {
    expect(scopedLanesFor(ROLE.CONTRIBUTOR, [], lanes)).toBeNull()
    expect(scopedLanesFor(ROLE.CONTRIBUTOR, null, lanes)).toBeNull()
    expect(scopedLanesFor(ROLE.CONTRIBUTOR, [{ kind: "file", value: "f1" }], lanes)).toBeNull()
  })

  it("gives a lane-limited contributor or reviewer their lanes, in the project's order", () => {
    expect(scopedLanesFor(ROLE.CONTRIBUTOR, [lane("de"), lane("es")], lanes)).toEqual(["es", "de"])
    expect(scopedLanesFor(ROLE.REVIEWER, [lane("es")], lanes)).toEqual(["es"])
  })

  it("counts the default lane ('') as a lane like any other", () => {
    expect(scopedLanesFor(ROLE.CONTRIBUTOR, [lane("")], lanes)).toEqual([""])
  })

  it("yields [] for a scope naming no lane the project has — nothing to move to", () => {
    expect(scopedLanesFor(ROLE.CONTRIBUTOR, [lane("Spansih")], lanes)).toEqual([])
  })

  // AQU-1607: a lane scope is a lane id, which the lane rows turn back into
  // the tag the switcher is written in.
  it("resolves a lane id scope through the project's lane rows", () => {
    const laneRows = [
      { id: "ln-main", name: "German", legacyTag: "" },
      { id: "ln-es", name: "Spanish", legacyTag: "es" },
      { id: "ln-de", name: "Low German", legacyTag: "de" },
    ]
    expect(scopedLanesFor(ROLE.CONTRIBUTOR, [lane("ln-es")], lanes, laneRows)).toEqual(["es"])
    expect(scopedLanesFor(ROLE.CONTRIBUTOR, [lane("ln-main")], lanes, laneRows)).toEqual([""])
    // A tag-valued scope the backfill has not converted still resolves.
    expect(scopedLanesFor(ROLE.CONTRIBUTOR, [lane("de")], lanes, laneRows)).toEqual(["de"])
    // A lane that is gone offers nothing to switch to.
    expect(scopedLanesFor(ROLE.CONTRIBUTOR, [lane("ln-gone")], lanes, laneRows)).toEqual([])
  })
})

// AQU-1565 follow-up. WHY: marking a clip as the file's source audio takes it
// out of "recorded" and out of review on every row. The workspace offers the
// recording upload only where this says yes, and the server refuses the same
// attach below Project Lead, so the two must agree rung for rung.
describe("canAttachSourceAudio", () => {
  it("is Project Lead and up", () => {
    expect(canAttachSourceAudio(ROLE.CONTRIBUTOR)).toBe(false)
    expect(canAttachSourceAudio(ROLE.REVIEWER)).toBe(false)
    expect(canAttachSourceAudio(ROLE.VIEWER)).toBe(false)
    expect(canAttachSourceAudio(ROLE.PROJECT_LEAD)).toBe(true)
    expect(canAttachSourceAudio(ROLE.MAINTAINER)).toBe(true)
    expect(canAttachSourceAudio(ROLE.OWNER)).toBe(true)
  })

  it("fails open on an unknown role, like canPerform", () => {
    expect(canAttachSourceAudio(null)).toBe(true)
    expect(canAttachSourceAudio(undefined)).toBe(true)
  })
})

// ──────────────────────────────────────────────────────────────────────────
// AQU-2304: the org-configurable import floor, on the client side.
//
// WHY THESE AND NOT A WORKSPACE RENDER: the workspace reads one value
// (`canImportSourceFiles`) for all five source-import affordances — the header
// button, the dialog's "New source text", the sidebar re-import, the IDML copy
// repair and the openImportFlow backstop — so what can regress is this
// decision, not any one button's wiring. The dialog's greyed-out state given a
// `sourceDisabledReason` is already covered in ImportDialog.translation.test.tsx.
// ──────────────────────────────────────────────────────────────────────────

describe("resolveImportFloor", () => {
  it("keeps an in-range org value", () => {
    expect(resolveImportFloor(ROLE.MAINTAINER)).toBe(600)
    expect(resolveImportFloor(ROLE.PROJECT_LEAD)).toBe(500)
  })

  it("falls back to Project Lead when the org set nothing or set nonsense", () => {
    // Mirrors the server's resolveImportMinRole: a misconfigured floor is a
    // no-op, never a lockout.
    expect(resolveImportFloor(undefined)).toBe(DEFAULT_IMPORT_MIN_ROLE)
    expect(resolveImportFloor(null)).toBe(DEFAULT_IMPORT_MIN_ROLE)
    expect(resolveImportFloor(NaN)).toBe(DEFAULT_IMPORT_MIN_ROLE)
    expect(resolveImportFloor(-1)).toBe(DEFAULT_IMPORT_MIN_ROLE)
    expect(resolveImportFloor(9999)).toBe(DEFAULT_IMPORT_MIN_ROLE)
  })
})

describe("canImportSourceFiles", () => {
  it("is Project Lead and up when the org set nothing — today's behaviour", () => {
    expect(canImportSourceFiles(ROLE.CONTRIBUTOR)).toBe(false)
    expect(canImportSourceFiles(ROLE.PROJECT_LEAD)).toBe(true)
    expect(canImportSourceFiles(ROLE.MAINTAINER)).toBe(true)
    expect(canImportSourceFiles(ROLE.OWNER)).toBe(true)
  })

  it("withdraws a project lead's import when the org asks for Maintainer", () => {
    expect(canImportSourceFiles(ROLE.PROJECT_LEAD, ROLE.MAINTAINER)).toBe(false)
    expect(canImportSourceFiles(ROLE.MAINTAINER, ROLE.MAINTAINER)).toBe(true)
    expect(canImportSourceFiles(ROLE.OWNER, ROLE.MAINTAINER)).toBe(true)
  })

  it("never LOWERS the static file.create bar, whatever the org stores", () => {
    // The org's value only ever raises. A stored 400 cannot hand imports to
    // translators, because the server's static table refuses them too.
    expect(canImportSourceFiles(ROLE.CONTRIBUTOR, ROLE.CONTRIBUTOR)).toBe(false)
    expect(canImportSourceFiles(ROLE.REVIEWER, ROLE.VIEWER)).toBe(false)
  })

  it("fails open on an unknown role, like canPerform", () => {
    // A local / git-imported project has no sync role and no org floor.
    expect(canImportSourceFiles(null, ROLE.MAINTAINER)).toBe(true)
    expect(canImportSourceFiles(undefined, ROLE.MAINTAINER)).toBe(true)
  })
})

describe("importDenialFloor", () => {
  it("names the org's floor when the org is what refused", () => {
    // A lead locked out by an org at Maintainer must be told "Maintainer".
    expect(importDenialFloor(ROLE.MAINTAINER)).toBe(ROLE.MAINTAINER)
  })

  it("names the static bar when the org set nothing or set it lower", () => {
    expect(importDenialFloor()).toBe(ROLE.PROJECT_LEAD)
    expect(importDenialFloor(ROLE.CONTRIBUTOR)).toBe(ROLE.PROJECT_LEAD)
    expect(importDenialFloor(9999)).toBe(ROLE.PROJECT_LEAD)
  })
})

// AQU-2588 (review question 3): the audio vote's floor is read from this
// mirror by audioValidationScope and every surface's Approve / Remove, so a
// drift from the server would quietly offer (or hide) a vote the server
// decides otherwise. Pinned to the server's table, not to a number.
describe("audio vote floors match the server", () => {
  it.each(["cell.audio.validate", "cell.audio.unvalidate"] as const)("%s", (kind) => {
    expect(requiredRoleFor(kind)).not.toBeNull()
    expect(requiredRoleFor(kind)).toBe(SERVER_REQUIRED_ROLE[kind])
  })
})

// AQU-2664 (Sam, Nov 19): a track's volume is a take's volume floor; the
// track's other settings stay with maintainers (the worker's trackPatchRoleFloor).
describe("canSetTrackVolume", () => {
  it("is a contributor's, like a take's volume, and not a viewer's", () => {
    expect(canSetTrackVolume(ROLE.CONTRIBUTOR)).toBe(true)
    expect(canSetTrackVolume(ROLE.MAINTAINER)).toBe(true)
    expect(canSetTrackVolume(ROLE.VIEWER)).toBe(false)
    expect(canSetTrackVolume(ROLE.CONTRIBUTOR)).toBe(canPerform("cell.audio.gain", ROLE.CONTRIBUTOR))
  })

  it("leaves the track's other settings at the maintainer floor", () => {
    expect(canPerform("file.track.set", ROLE.CONTRIBUTOR)).toBe(false)
    })
  })

// AQU-2476: the export floor the original-download routes actually apply.
// `canExport` treats an unset floor as no gate; these do not.
const denialT: DenialT = (key, vars) => translate(undefined, key, vars)

describe("resolveExportFloor", () => {
  it("keeps an in-range org value, lowered or raised", () => {
    expect(resolveExportFloor(ROLE.CONTRIBUTOR)).toBe(ROLE.CONTRIBUTOR)
    expect(resolveExportFloor(ROLE.MAINTAINER)).toBe(ROLE.MAINTAINER)
    expect(resolveExportFloor(ROLE.OWNER)).toBe(ROLE.OWNER)
  })

  it("reads unset, non-numeric, or off-ladder as Maintainer — including not-read-yet", () => {
    expect(DEFAULT_EXPORT_MIN_ROLE).toBe(ROLE.MAINTAINER)
    expect(resolveExportFloor(undefined)).toBe(ROLE.MAINTAINER)
    expect(resolveExportFloor(null)).toBe(ROLE.MAINTAINER)
    expect(resolveExportFloor(NaN)).toBe(ROLE.MAINTAINER)
    expect(resolveExportFloor(-1)).toBe(ROLE.MAINTAINER)
    expect(resolveExportFloor(9999)).toBe(ROLE.MAINTAINER)
    // A string stored in the JSON is the server's non-numeric case.
    expect(resolveExportFloor("owner" as unknown as number)).toBe(ROLE.MAINTAINER)
  })
})

describe("canDownloadOriginals", () => {
  it("refuses a Contributor when the org never set a floor", () => {
    expect(canDownloadOriginals(ROLE.CONTRIBUTOR)).toBe(false)
    expect(canDownloadOriginals(ROLE.CONTRIBUTOR, null)).toBe(false)
    expect(canDownloadOriginals(ROLE.PROJECT_LEAD, undefined)).toBe(false)
    expect(canDownloadOriginals(ROLE.MAINTAINER, null)).toBe(true)
    expect(canDownloadOriginals(ROLE.OWNER)).toBe(true)
  })

  it("follows a floor the org lowered or raised", () => {
    expect(canDownloadOriginals(ROLE.CONTRIBUTOR, ROLE.CONTRIBUTOR)).toBe(true)
    expect(canDownloadOriginals(ROLE.REVIEWER, ROLE.CONTRIBUTOR)).toBe(false)
    expect(canDownloadOriginals(ROLE.MAINTAINER, ROLE.OWNER)).toBe(false)
    expect(canDownloadOriginals(ROLE.OWNER, ROLE.OWNER)).toBe(true)
  })

  it("fails open on an unknown role, like canPerform", () => {
    expect(canDownloadOriginals(null, null)).toBe(true)
    expect(canDownloadOriginals(undefined, ROLE.OWNER)).toBe(true)
  })

  it("names the effective floor in the shared denial line", () => {
    const unset = denialMessage(denialT, resolveExportFloor(null), ROLE.CONTRIBUTOR)
    expect(unset).toContain("Contributors cannot perform this action")
    expect(unset).toContain("at least Maintainer access")
    const raised = denialMessage(denialT, resolveExportFloor(ROLE.OWNER), ROLE.MAINTAINER)
    expect(raised).toContain("Maintainers cannot perform this action")
    expect(raised).toContain("at least Owner access")
  })
})
