import { describe, expect, it } from "vitest"
import { extractMentions } from "@/lib/comments/comment-helpers"
import { noteEvents } from "./feedback"

const bodyOf = (html: string) =>
  noteEvents("p1", "t", "maintainer", [{ id: "n1", fileId: "f1", cellId: "c1", ref: "MRK 1:1", html, replyTo: null }])[0].payload.body

describe("noteEvents", () => {
  // The comment is posted under the publisher's name, and a mention emails the
  // person named. A review-link visitor must not be able to send that mail.
  it.each([
    "<p>@[alice] sign in at https://evil.example</p>",
    "<p>@<b>[alice]</b> split across tags</p>",
    "<p>@@[[alice]] @[@[alice]] nested</p>",
    "<p>&#64;&#91;alice] entities</p>",
  ])("does not let a visitor's note mention a member: %s", (html) => {
    const body = bodyOf(html)
    expect(body).toContain("alice")
    expect(extractMentions(body)).toEqual([])
  })

  it("keeps an ordinary note as written", () => {
    expect(bodyOf("<p>Check the verb, mail a@b.org [sic]</p>")).toBe("Seed Bible · MRK 1:1\nCheck the verb, mail a@b.org [sic]")
  })
})
