// AQU-633: reason→copy mapping for 403 refusals surfaced to the user.
import { describe, it, expect } from "vitest"
import { forbiddenReasonCopy, forbiddenBannerMessage } from "./forbidden-copy"
import { translate } from "@/lib/i18n/translate"
import type { TFunction } from "@/lib/i18n/I18nProvider"
import type { ForbiddenEntry } from "./outbox-flush"

const t: TFunction = (key, vars) => translate(undefined, key, vars)

function entry(reason: string, over: Partial<ForbiddenEntry> = {}): ForbiddenEntry {
  return { id: "e", status: 403, reason, kind: "cell.validate", fileId: "f", cellId: "c", ...over }
}

describe("forbiddenReasonCopy", () => {
  it("maps a file-scope refusal", () => {
    expect(forbiddenReasonCopy(t, "file 'f1' not in scope for cell.validate")).toMatch(
      /file was outside your assigned scope/i,
    )
  })
  it("maps a lane-scope refusal", () => {
    expect(forbiddenReasonCopy(t, "lane 'es' not in scope for cell.validate")).toMatch(
      /weren't allowed to work in es/i,
    )
  })
  it("names the language in a lane-scope refusal (AQU-581 review)", () => {
    expect(forbiddenReasonCopy(t, "lane 'Spanish' not in scope for target.cell.commit")).toBe(
      "You weren't allowed to work in Spanish at the time.",
    )
    expect(forbiddenReasonCopy(t, "lane '' not in scope for target.cell.commit")).toBe(
      "You weren't allowed to work in the main language at the time.",
    )
  })

  it("says EDIT, not validate, when an edit is refused on role (AQU-581 review)", () => {
    expect(forbiddenReasonCopy(t, "role too low for target.cell.commit")).toBe(
      "Your role wasn't allowed to edit translations on this project.",
    )
    expect(forbiddenReasonCopy(t, "role too low for cell.validate")).toMatch(/validate/)
    expect(forbiddenReasonCopy(t, "role too low for assignment.unassign")).toBe(
      "Your role wasn't allowed to make this change on this project.",
    )
  })

  it("AQU-1788: never shows the downgrade gate's internal reason verbatim", () => {
    // The flusher re-mints and retries this one, so the banner normally gets
    // the ordinary role floor instead. When a retry is refused on the same
    // grounds, the copy still has to mean something to the person.
    const copy = forbiddenReasonCopy(t, "role downgraded since token was issued")
    expect(copy).not.toMatch(/token/i)
    expect(copy).toBe(
      "Your access level changed while you were working, so this change wasn't saved.",
    )
  })

  it("maps a self-validation refusal", () => {
    expect(forbiddenReasonCopy(t, "self-validation is not allowed on this project")).toMatch(
      /self-validation was off for this project at the time/i,
    )
  })
  it("maps a vote on an unsaved edit (AQU-1571)", () => {
    expect(forbiddenReasonCopy(t, "validating an edit before it is saved is not allowed on this project")).toBe(
      "The translation hadn't been saved yet, so who wrote it couldn't be checked.",
    )
  })
  it("maps a role-floor refusal", () => {
    expect(forbiddenReasonCopy(t, "role too low to validate (project requires project_lead or above)")).toMatch(
      /role wasn't allowed to validate/i,
    )
  })
  it("maps an allowlist refusal", () => {
    expect(forbiddenReasonCopy(t, "user 'bob' is not in the project's validator allowlist")).toMatch(
      /weren't on this project's validator allowlist/i,
    )
  })
  // AQU-1571: the recording refusals, in the past tense like the rest, and
  // naming a RECORDING rather than a translation.
  it("maps the audio validation refusals", () => {
    expect(forbiddenReasonCopy(t, "validating your own recording is not allowed on this project")).toBe(
      "Validating your own recording wasn't allowed (self-validation of recordings was off for this project at the time).",
    )
    expect(
      forbiddenReasonCopy(t, "validating a recording before it is saved is not allowed on this project"),
    ).toBe("The recording hadn't been saved yet, so who made it couldn't be checked.")
    expect(forbiddenReasonCopy(t, "only a maintainer can remove another user's audio validation")).toBe(
      "Only a maintainer could remove someone else's validation.",
    )
    expect(forbiddenReasonCopy(t, "role too low to validate audio (project requires maintainer or above)")).toMatch(
      /role wasn't allowed to validate/i,
    )
    expect(forbiddenReasonCopy(t, "user 'bob' is not in the project's audio validator allowlist")).toMatch(
      /weren't on this project's validator allowlist/i,
    )
  })
  it("quotes the raw reason for an unmapped message", () => {
    expect(forbiddenReasonCopy(t, "some brand new server reason")).toBe(
      "The server gave this reason: some brand new server reason",
    )
  })

  it("does not quote the app's own placeholder as the server's reason (AQU-3025)", () => {
    // outbox-flush.ts fills in "forbidden" when the 403 came without a reason.
    expect(forbiddenReasonCopy(t, "forbidden")).not.toMatch(/forbidden/i)
  })

  it("names the lane when a write was refused because it was archived (AQU-1462)", () => {
    expect(forbiddenReasonCopy(t, "lane 'Spanish' is archived")).toBe("The Spanish language lane was archived.")
    expect(forbiddenBannerMessage(t, [entry("lane 'Spanish' is archived")])).toBe(
      "1 change wasn't saved. The Spanish language lane was archived.",
    )
  })

  it("does not name a lane the caller is not allowed to know (AQU-1462)", () => {
    expect(forbiddenReasonCopy(t, "lane does not exist")).toBe("That language lane does not exist.")
    expect(forbiddenBannerMessage(t, [entry("lane does not exist")])).toBe(
      "1 change wasn't saved. That language lane does not exist.",
    )
    expect(forbiddenReasonCopy(t, "lane does not exist")).not.toMatch(/archived|german|spanish/i)
  })
})

describe("forbiddenBannerMessage", () => {
  it("words the count and the reason in the reader's language (AQU-3025)", () => {
    const keyOnly: TFunction = (key, vars) => `${key}[${vars?.reason ?? ""}]`
    expect(forbiddenBannerMessage(keyOnly, [entry("role too low for target.cell.commit")])).toBe(
      "workspace.refused.banner[workspace.refused.reason.roleEdit[]]",
    )
  })
  it("reports the count and the dominant reason", () => {
    const msg = forbiddenBannerMessage(t, [
      entry("file 'f1' not in scope for cell.validate"),
      entry("file 'f1' not in scope for cell.validate"),
    ])
    expect(msg).toMatch(/2 changes weren't saved/i)
    expect(msg).toMatch(/file was outside your assigned scope/i)
  })
  it("uses the singular for one entry", () => {
    expect(forbiddenBannerMessage(t, [entry("self-validation is not allowed on this project")])).toMatch(
      /1 change wasn't saved/i,
    )
  })
  it("returns empty string for no entries", () => {
    expect(forbiddenBannerMessage(t, [])).toBe("")
  })
})
