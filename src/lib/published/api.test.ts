import { expect, it } from "vitest"
import { seedBibleUrl } from "./api"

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
