import { expect, it } from "vitest"
import { seedBibleUrl, summarizeLoads } from "./api"

// Seed Bible's behaviour, seen live: without `book` and `chapter` it ignores
// `translation` and shows its own default Bible.
it("gives Seed Bible the catalogue, the book and the chapter", () => {
  const url = new URL(seedBibleUrl({ token: "abc", startBook: "MRK", startChapter: 2 }, "https://api.example.test/sync"))
  expect(url.origin).toBe("https://seedbible.org")
  expect(Object.fromEntries(url.searchParams)).toEqual({
    translation: "https://api.example.test/sync/published/abc/api/available_translations.json",
    book: "MRK",
    chapter: "2",
  })
})

it("counts only the verses present at the time of each chapter load", () => {
  expect(summarizeLoads([
    { book: "MRK", chapter: 1, verses: "[1,3]", loads: "2" },
    { book: "MRK", chapter: 1, verses: "[1,2,3]", loads: 1 },
  ])).toEqual({ chapters: 3, delivered: 7, verses: [["MRK 1:1", 3], ["MRK 1:3", 3], ["MRK 1:2", 1]] })
})

it("only routes notes to the team when the publisher shares a review link", () => {
  const start = { token: "abc", startBook: "JHN", startChapter: 2 }
  const link = new URL(seedBibleUrl(start, "https://example.test", "k+a/b"))
  expect(link.searchParams.get("annotationRecordKey")).toBe("k+a/b")
})

it("turns notes into repeatable comment events with plain text and threaded replies", async () => {
  const { noteEvents } = await import("./feedback")
  const root = { id: "a", fileId: "f", cellId: "c", ref: "MRK 1:1", html: "<p>Check <b>this</b></p>", replyTo: null }
  const events = () => noteEvents("p", "tok", "owner", [{ ...root, id: "b", replyTo: "a" }, root])
  const [first, reply] = events()
  expect(first.payload.body).toBe("Seed Bible · MRK 1:1\nCheck this")
  expect(reply.payload.parentCommentId).toBe(first.payload.commentId)
  expect(events()[0].id).toBe(first.id)
})
