import { describe, expect, it } from "vitest"
import { t } from "@/lib/i18n/standalone"
import type { StagedEvent } from "./protocol"
import { changesetHeadline, proposalHeadline } from "./approval-headline"

const event = (kind: string, canonicalRef?: string): StagedEvent => ({
  kind,
  payload: {},
  display: { canonicalRef, fileName: "Genesis" },
})

describe("proposalHeadline", () => {
  it("says what changes, where and in which file, never the raw event kind", () => {
    const headline = proposalHeadline(t, {
      events: [
        event("target.cell.commit", "GEN 1:1"),
        event("target.cell.commit", "GEN 1:2"),
        event("some.new.kind"),
      ],
    })
    expect(headline).toBe("Change 2 translations · 1 other change · GEN 1:1 – GEN 1:2 · Genesis")
  })
})

describe("changesetHeadline", () => {
  it("words every effect it knows", () => {
    expect(
      changesetHeadline(t, {
        filesCreated: 1,
        sourceCellsAdded: 3,
        translationsAdded: 0,
        artifactLinked: "a-1",
        events: [{ kind: "comment.create", count: 2, label: "Add 2 comments" }],
        warnings: [],
      }),
    ).toBe("Create 1 file · Add 3 source rows · Add 2 comments")
  })

  // A person approves on the strength of this line, so it may not drop an effect.
  it("gives way to the server's line when it has no words for part of the plan", () => {
    expect(changesetHeadline(t, { translationsAdded: 2, membershipChanges: ["Add ana"] })).toBeNull()
    expect(changesetHeadline(t, { events: [{ kind: "some.new.kind", count: 1 }] })).toBeNull()
    expect(changesetHeadline(t, undefined)).toBeNull()
  })

  it("keeps the server's wording for a kind whose meaning depends on its payload", () => {
    const label = "Hide 2 lines from translators and from every export"
    expect(changesetHeadline(t, { events: [{ kind: "source.cell.visibility.set", count: 2, label }] })).toBe(label)
  })
})
