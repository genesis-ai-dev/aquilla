/**
 * AQU-1408 §1 — which gloss a cell shows, and when a correction stops applying.
 *
 * AQU-2736 (Sam, 2026-11-23): a person's correction never silently vanishes.
 * Once the words it read change — or nothing proves it still reads them — it
 * stays on screen marked as written for an earlier version, the way the AI
 * back-translation shows its own stale note.
 */
import { describe, expect, it } from "vitest"
import { resolveGloss, glossRecordFromHydrationRow, type GlossRecord } from "./gloss-record"

function record(over: Partial<GlossRecord> = {}): GlossRecord {
  return {
    cellId: "c1",
    glossText: "house of-him",
    targetEventId: "evt-1",
    forText: "maison de lui",
    createdAt: 1,
    ...over,
  }
}

describe("resolveGloss", () => {
  it("shows the computed gloss when nobody has corrected the cell", () => {
    expect(resolveGloss({
      record: undefined,
      computed: "house of him",
      visibleTranslated: "maison de lui",
    })).toEqual({ text: "house of him", corrected: false })
  })

  it("prefers a correction that describes the text on screen, and says so", () => {
    expect(resolveGloss({
      record: record(),
      computed: "house of him",
      visibleTranslated: "maison de lui",
    })).toEqual({ text: "house of-him", corrected: true })
  })

  it("ignores whitespace differences between the correction's text and the cell's", () => {
    expect(resolveGloss({
      record: record({ forText: "maison   de\nlui" }),
      computed: "house of him",
      visibleTranslated: "maison de lui",
    })).toEqual({ text: "house of-him", corrected: true })
  })

  it("keeps showing the correction once the translation has changed, marked as for an earlier version", () => {
    expect(resolveGloss({
      record: record(),
      computed: "the house belonging to him",
      visibleTranslated: "sa maison",
    })).toEqual({ text: "house of-him", corrected: true, stale: true })
  })

  it("treats an empty correction as a withdrawal, not as a correction to nothing", () => {
    expect(resolveGloss({
      record: record({ glossText: "   " }),
      computed: "house of him",
      visibleTranslated: "maison de lui",
    })).toEqual({ text: "house of him", corrected: false })
  })

  // A row straight off the read route has no `forText` — the server only
  // stores the pin — so the pin is the only evidence available.
  it("uses the pin for a server row whose pin matches the committed head", () => {
    expect(resolveGloss({
      record: record({ forText: "" }),
      computed: "house of him",
      visibleTranslated: "maison de lui",
      committedTargetEventId: "evt-1",
    })).toEqual({ text: "house of-him", corrected: true })
  })

  it("keeps a server row pinned to a superseded commit, marked as for an earlier version", () => {
    expect(resolveGloss({
      record: record({ forText: "" }),
      computed: "house of him",
      visibleTranslated: "maison de lui",
      committedTargetEventId: "evt-2",
    })).toEqual({ text: "house of-him", corrected: true, stale: true })
  })

  // Neither pin nor forText: not shown as a correction of what is on screen,
  // and not hidden either.
  it("marks it as for an earlier version when nothing shows it describes this text", () => {
    expect(resolveGloss({
      record: record({ forText: "", targetEventId: "" }),
      computed: "house of him",
      visibleTranslated: "maison de lui",
    })).toEqual({ text: "house of-him", corrected: true, stale: true })
  })
})

describe("glossRecordFromHydrationRow", () => {
  it("carries the pin and leaves forText empty, so staleness is decided by the pin", () => {
    expect(glossRecordFromHydrationRow({
      cellId: "c1",
      targetEventId: "evt-1",
      glossText: "house of-him",
      author: "jo",
      createdAt: 42,
    })).toEqual({
      cellId: "c1",
      glossText: "house of-him",
      targetEventId: "evt-1",
      forText: "",
      author: "jo",
      createdAt: 42,
    })
  })
})

/**
 * AGENTS.md rule 12 — the read route is the producer, the cache hydration and
 * the resolver are its immediate consumers, and this is the composition.
 *
 * The two halves pass their own tests and still disagree if the route's field
 * names drift from the ones `glossRecordFromHydrationRow` reads: a renamed
 * `glossText` makes every hydrated correction silently absent, which looks
 * exactly like "nobody has corrected this cell". So the rows here are the
 * route's own response shape (see
 * `sync-worker/src/events/cell-glosses-read-route.ts` → `GlossRowOut`), run
 * through hydration into the resolver rather than hand-built at the resolver's
 * door.
 */
describe("read-route row → cache record → resolved gloss", () => {
  const routeResponse = {
    glosses: [
      {
        cellId: "c1",
        targetEventId: "evt-live",
        glossText: "house of-him",
        author: "jo",
        createdAt: 500,
      },
      {
        cellId: "c2",
        targetEventId: "evt-superseded",
        glossText: "big dwelling",
        author: "jo",
        createdAt: 600,
      },
      // A withdrawal travels as an empty string, not as an absent row.
      {
        cellId: "c3",
        targetEventId: "evt-live-3",
        glossText: "",
        author: "jo",
        createdAt: 700,
      },
    ],
  }

  const cache = new Map(
    routeResponse.glosses.map((row) => [row.cellId, glossRecordFromHydrationRow(row)] as const),
  )

  it("shows a hydrated correction whose pin is the cell's committed head", () => {
    expect(resolveGloss({
      record: cache.get("c1"),
      computed: "the house of him",
      visibleTranslated: "maison de lui",
      committedTargetEventId: "evt-live",
    })).toEqual({ text: "house of-him", corrected: true })
  })

  it("keeps a hydrated correction of a superseded commit, marked as for an earlier version", () => {
    expect(resolveGloss({
      record: cache.get("c2"),
      computed: "house big",
      visibleTranslated: "maison grande",
      committedTargetEventId: "evt-newer",
    })).toEqual({ text: "big dwelling", corrected: true, stale: true })
  })

  it("reads a hydrated empty gloss as a withdrawal, restoring the computed one", () => {
    expect(resolveGloss({
      record: cache.get("c3"),
      computed: "a house",
      visibleTranslated: "une maison",
      committedTargetEventId: "evt-live-3",
    })).toEqual({ text: "a house", corrected: false })
  })

  it("shows the computed gloss for a cell the route returned no row for", () => {
    expect(resolveGloss({
      record: cache.get("c4"),
      computed: "a field",
      visibleTranslated: "un champ",
      committedTargetEventId: "evt-live-4",
    })).toEqual({ text: "a field", corrected: false })
  })
})
