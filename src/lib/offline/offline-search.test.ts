import { makeInMemoryAdapter } from "@livestore/adapter-web"
import { createStorePromise, type Store } from "@livestore/livestore"
import { beforeEach, describe, expect, it } from "vitest"
import { events, schema } from "./schema"
import { searchOfflineProject } from "./offline-search"

let store: Store<typeof schema>
let seq = 0

beforeEach(async () => {
  store = await createStorePromise({ schema, storeId: `search-${++seq}`, adapter: makeInMemoryAdapter() })
})

function seed(args: {
  fileId?: string
  cellId: string
  side: "source" | "target"
  value: string
  sequenceIndex: number
  projectId?: string
  canonicalRef?: string | null
  hidden?: boolean
  targetLang?: string
}) {
  store.commit(
    events.cellSynced({
      projectId: args.projectId ?? "p1",
      fileId: args.fileId ?? "f1",
      cellId: args.cellId,
      side: args.side,
      targetLang: args.targetLang ?? "",
      laneId: null,
      value: args.value,
      valueHtml: null,
      eventId: `${args.cellId}-${args.side}`,
      sourceEventId: null,
      validated: false,
      aiDrafted: false,
      sequenceIndex: args.sequenceIndex,
      canonicalRef: args.canonicalRef ?? null,
      hidden: args.hidden,
    }),
  )
}

/** A source + target pair at one place. */
function pair(cellId: string, i: number, source: string, target: string, extra: { hidden?: boolean; ref?: string } = {}) {
  seed({ cellId, side: "source", value: source, sequenceIndex: i, hidden: extra.hidden, canonicalRef: extra.ref ?? null })
  seed({ cellId, side: "target", value: target, sequenceIndex: i })
}

const ids = (page: ReturnType<typeof searchOfflineProject>) => page.results.map((r) => `${r.cellId}:${r.side}`)

describe("searchOfflineProject", () => {
  it("finds target text by whole word, case-insensitively, with the server's result fields", () => {
    pair("c1", 0, "In the beginning", "In den beginne schiep God", { ref: "GEN 1:1" })
    pair("c2", 1, "and the earth", "En de aarde was woest")
    const page = searchOfflineProject(store, "p1", "god", { side: "target" })
    expect(page.total).toBe(1)
    expect(page.totalIsLowerBound).toBe(false)
    expect(page.results[0]).toMatchObject({
      cellId: "c1",
      fileId: "f1",
      side: "target",
      value: "In den beginne schiep God",
      snippet: "In den beginne schiep <mark>God</mark>",
      pairedValue: "In the beginning",
      canonicalRef: "GEN 1:1",
      position: 1,
    })
  })

  it("needs every word of a default search, each as a whole word", () => {
    pair("c1", 0, "s", "de aarde was woest")
    pair("c2", 1, "s", "de aarde was")
    pair("c3", 2, "s", "aardewerk woest")
    expect(ids(searchOfflineProject(store, "p1", "aarde woest"))).toEqual(["c1:target"])
  })

  it("matches words in a script without spaces as text", () => {
    pair("c1", 0, "s", "起初神创造天地")
    expect(ids(searchOfflineProject(store, "p1", "创造"))).toEqual(["c1:target"])
  })

  it("matches every space-separated piece as text once any of the query needs it, as the server does", () => {
    pair("c1", 0, "s", "Davidson 一切銅器皿")
    pair("c2", 1, "s", "器皿,天地 together")
    pair("c3", 2, "s", "天地 and 器皿 apart")
    // Latin pieces are text too: David is inside Davidson.
    expect(ids(searchOfflineProject(store, "p1", "David 器皿"))).toEqual(["c1:target"])
    // Punctuation stays inside a piece: 器皿,天地 is one piece, not two words.
    expect(ids(searchOfflineProject(store, "p1", "器皿,天地"))).toEqual(["c2:target"])
  })

  it("puts cells holding the whole text query first", () => {
    pair("c1", 0, "s", "天地 天地 器皿")
    pair("c2", 1, "s", "器皿 天地")
    expect(ids(searchOfflineProject(store, "p1", "器皿 天地"))).toEqual(["c2:target", "c1:target"])
  })

  it("orders hits by chapter and verse when cells have no place of their own", () => {
    // A Codex-migrated project: every cell at the same place; ids sort 12:13 first.
    pair("a", 0, "light", "t", { ref: "2KI 12:13" })
    pair("b", 0, "light", "t", { ref: "2KI 4:10" })
    pair("c", 0, "light", "t", { ref: "2KI 4:3" })
    expect(ids(searchOfflineProject(store, "p1", "light", { side: "source" }))).toEqual([
      "c:source", "b:source", "a:source",
    ])
  })

  it("uses the shared matcher for match case, whole word and regexp", () => {
    pair("c1", 0, "s", "God said")
    pair("c2", 1, "s", "the god of")
    pair("c3", 2, "s", "godly men")
    expect(ids(searchOfflineProject(store, "p1", "God", { matchCase: true }))).toEqual(["c1:target"])
    expect(ids(searchOfflineProject(store, "p1", "god", { matchCase: false, useRegexp: true }))).toEqual([
      "c1:target", "c2:target", "c3:target",
    ])
    expect(ids(searchOfflineProject(store, "p1", "go+d\\w+", { useRegexp: true }))).toEqual(["c3:target"])
  })

  it("returns nothing for an invalid regexp or an all-punctuation query", () => {
    pair("c1", 0, "s", "light")
    expect(searchOfflineProject(store, "p1", "(", { useRegexp: true }).results).toEqual([])
    expect(searchOfflineProject(store, "p1", "?!").results).toEqual([])
  })

  it("leaves parked cells out on both sides, and numbers places among visible sources", () => {
    pair("c1", 0, "light one", "licht")
    pair("c2", 1, "light two", "licht", { hidden: true })
    pair("c3", 2, "light three", "licht")
    const page = searchOfflineProject(store, "p1", "light")
    expect(ids(page)).toEqual(["c1:source", "c3:source"])
    expect(page.results.map((r) => r.position)).toEqual([1, 2])
    expect(ids(searchOfflineProject(store, "p1", "licht"))).toEqual(["c1:target", "c3:target"])
  })

  it("narrows to a side, a file and a project", () => {
    pair("c1", 0, "light", "light")
    seed({ fileId: "f2", cellId: "c9", side: "target", value: "light", sequenceIndex: 0 })
    seed({ projectId: "p2", cellId: "x1", side: "target", value: "light", sequenceIndex: 0 })
    expect(ids(searchOfflineProject(store, "p1", "light", { side: "source" }))).toEqual(["c1:source"])
    expect(searchOfflineProject(store, "p1", "light", { fileId: "f2" }).results.map((r) => r.cellId)).toEqual(["c9"])
    expect(searchOfflineProject(store, "p1", "light").total).toBe(3)
  })

  it("cuts the page at the limit and still counts every hit", () => {
    for (let i = 0; i < 7; i++) pair(`c${i}`, i, "s", "word")
    const page = searchOfflineProject(store, "p1", "word", { limit: 3 })
    expect(page.results.map((r) => r.cellId)).toEqual(["c0", "c1", "c2"])
    expect(page.total).toBe(7)
  })

  it("puts cells with more hits first in a default search", () => {
    pair("c1", 0, "s", "light")
    pair("c2", 1, "s", "light and more light")
    expect(searchOfflineProject(store, "p1", "light").results.map((r) => r.cellId)).toEqual(["c2", "c1"])
  })

  describe("edits waiting in the offline queue", () => {
    let n = 0
    function queue(
      kind: string, cellId: string | null, payload: Record<string, unknown>, at: number,
      status?: "failed", fileId = "f1", author = "me",
    ) {
      const id = `q${++n}`
      store.commit(
        events.eventQueued({
          id, projectId: "p1", fileId, cellId, kind, payload, parentId: null,
          author, schemaVersion: 1, clientTs: new Date(at), createdAt: new Date(at),
        }),
      )
      if (status) store.commit(events.eventQueueStatusSet({ id, status }))
      return id
    }

    it("are searched by their new text, not the stored one, and the latest wins", () => {
      pair("c1", 0, "s", "bulk eedit 2")
      queue("target.cell.commit", "c1", { value: "bulk edit 2" }, 1)
      queue("target.cell.commit", "c1", { value: "bulk edit two" }, 2)
      expect(searchOfflineProject(store, "p1", "eedit").results).toEqual([])
      expect(searchOfflineProject(store, "p1", "two").results.map((r) => r.value)).toEqual(["bulk edit two"])
    })

    it("find a translation first written offline, with its source as the pair", () => {
      seed({ cellId: "c1", side: "source", value: "Daar zij licht", sequenceIndex: 4, canonicalRef: "GEN 1:3" })
      queue("target.cell.create", "c1", { value: "Let there be light" }, 1)
      expect(searchOfflineProject(store, "p1", "light").results[0]).toMatchObject({
        cellId: "c1", side: "target", pairedValue: "Daar zij licht", canonicalRef: "GEN 1:3", position: 1,
      })
    })

    it("drop a translation the queue deletes, and ignore refused edits", () => {
      pair("c1", 0, "s", "light")
      pair("c2", 1, "s", "light")
      queue("target.cell.delete", "c1", {}, 1)
      queue("target.cell.commit", "c2", { value: "dark" }, 2, "failed")
      expect(ids(searchOfflineProject(store, "p1", "light", { side: "target" }))).toEqual(["c2:target"])
    })

    it("only change the lane they were written in", () => {
      pair("c1", 0, "s", "old")
      seed({ cellId: "c1", side: "target", value: "old", sequenceIndex: 0, targetLang: "fr" })
      queue("target.cell.commit", "c1", { value: "new", targetLang: "fr" }, 1)
      const values = searchOfflineProject(store, "p1", "old", { side: "target" }).results.map((r) => r.value)
      expect(values).toEqual(["old"])
    })

    it("lay source edits, deletes, creates and parking over the stored rows", () => {
      pair("c1", 0, "teh light", "t1")
      pair("c2", 1, "light again", "t2")
      pair("c3", 2, "light once more", "t3")
      queue("source.cell.commit", "c1", { value: "the light" }, 1)
      queue("source.cell.delete", "c2", {}, 2)
      queue("source.cell.visibility.set", "c3", { hidden: true }, 3)
      queue("source.cell.create", "c4", { value: "new light", sequenceIndex: 9 }, 4)
      expect(searchOfflineProject(store, "p1", "teh").results).toEqual([])
      expect(ids(searchOfflineProject(store, "p1", "light", { side: "source" }))).toEqual(["c1:source", "c4:source"])
    })

    it("leave out the queued rows the account test says are another account's", () => {
      pair("c1", 0, "s", "stored text")
      pair("c2", 1, "s", "stored text")
      queue("target.cell.commit", "c1", { value: "someone else's draft" }, 1, undefined, "f1", "other")
      queue("target.cell.commit", "c2", { value: "my draft" }, 2)
      const isOwnAuthor = (author: string) => author === "me"
      expect(searchOfflineProject(store, "p1", "draft", { isOwnAuthor }).results.map((r) => r.value)).toEqual([
        "my draft",
      ])
      expect(searchOfflineProject(store, "p1", "stored", { isOwnAuthor }).results.map((r) => r.cellId)).toEqual(["c1"])
    })

    it("place a source cell created offline by its sequenceIndex, as the server stores it", () => {
      pair("c1", 10, "light one", "t1")
      pair("c2", 11, "light two", "t2")
      queue("source.cell.create", "n1", { value: "light new", anchorCellId: "c1", sequenceIndex: 10.5 }, 1)
      const page = searchOfflineProject(store, "p1", "light", { side: "source" })
      expect(page.results.map((r) => [r.cellId, r.position])).toEqual([["c1", 1], ["n1", 2], ["c2", 3]])
    })

    it("put a created cell with no sequenceIndex last, by cell id, as the server orders a NULL place", () => {
      pair("c1", 10, "light one", "t1")
      pair("c2", 11, "light two", "t2")
      // Created B then C on the same anchor: the editor's chain reads c1, C, B;
      // the server (and so this) reads its NULL places last, in cell-id order.
      queue("source.cell.create", "nB", { value: "light b", anchorCellId: "c1" }, 1)
      queue("source.cell.create", "nC", { value: "light c", anchorCellId: "c1" }, 2)
      queue("source.cell.create", "h0", { value: "light head", anchorCellId: null }, 3)
      const page = searchOfflineProject(store, "p1", "light", { side: "source" })
      expect(page.results.map((r) => [r.cellId, r.position])).toEqual([
        ["c1", 1], ["c2", 2], ["h0", 3], ["nB", 4], ["nC", 5],
      ])
    })

    it("drop the translations of a source cell deleted offline, in every lane", () => {
      pair("c1", 0, "light", "licht")
      seed({ cellId: "c1", side: "target", value: "lumière licht", sequenceIndex: 0, targetLang: "fr" })
      queue("source.cell.delete", "c1", {}, 1)
      expect(searchOfflineProject(store, "p1", "licht").results).toEqual([])
    })

    it("bring back a cell deleted and then restored offline, with the edit queued before", () => {
      pair("c1", 0, "light", "licht")
      queue("source.cell.commit", "c1", { value: "the light" }, 1)
      queue("source.cell.delete", "c1", {}, 2)
      queue("source.cell.restore", "c1", { deleteEventId: "q2" }, 3)
      expect(ids(searchOfflineProject(store, "p1", "light"))).toEqual(["c1:source"])
      expect(searchOfflineProject(store, "p1", "light").results[0].value).toBe("the light")
      expect(ids(searchOfflineProject(store, "p1", "licht"))).toEqual(["c1:target"])
    })

    it("leave a restored cell out when its removal had already synced, as the editor does", () => {
      pair("c2", 1, "light", "licht")
      // c1's removal synced: the copy holds no row for it, and no queued edit.
      queue("source.cell.restore", "c1", { deleteEventId: "gone" }, 1)
      expect(ids(searchOfflineProject(store, "p1", "light"))).toEqual(["c2:source"])
    })

    it("leave out a file deleted offline, and bring it back when it is restored", () => {
      pair("c1", 0, "light", "t")
      seed({ fileId: "f2", cellId: "d1", side: "source", value: "light", sequenceIndex: 0 })
      queue("file.delete", null, {}, 1, undefined, "f2")
      expect(ids(searchOfflineProject(store, "p1", "light"))).toEqual(["c1:source"])
      queue("file.restore", null, {}, 2, undefined, "f2")
      expect(ids(searchOfflineProject(store, "p1", "light"))).toEqual(["c1:source", "d1:source"])
    })

    it("follow the flush order (clientTs), not the order they were queued in", () => {
      pair("c1", 0, "s", "start")
      const at = (id: string, value: string, clientTs: number, createdAt: number) => store.commit(
        events.eventQueued({
          id, projectId: "p1", fileId: "f1", cellId: "c1", kind: "target.cell.commit", payload: { value },
          parentId: null, author: "me", schemaVersion: 1, clientTs: new Date(clientTs), createdAt: new Date(createdAt),
        }),
      )
      // Made second, queued first (a rescued or re-routed event).
      at("z-late", "flushed last", 2, 1)
      at("a-early", "flushed first", 1, 2)
      expect(searchOfflineProject(store, "p1", "flushed").results.map((r) => r.value)).toEqual(["flushed last"])
    })

    describe("from the IndexedDB outbox", () => {
      const pending = (
        id: string, kind: string, cellId: string | null, payload: Record<string, unknown>, clientTs: number,
        extra: { status?: string; fileId?: string } = {},
      ) => ({ id, kind, cellId, payload, clientTs, fileId: extra.fileId ?? "f1", status: extra.status ?? "pending" })

      it("are searched by their new text, so Replace does not build from the old one", () => {
        pair("c1", 0, "teh light", "bulk eedit 2")
        const outbox = [
          pending("o1", "source.cell.commit", "c1", { value: "the light" }, 1),
          pending("o2", "target.cell.commit", "c1", { value: "bulk edit two" }, 2),
        ]
        expect(searchOfflineProject(store, "p1", "teh", { outbox }).results).toEqual([])
        expect(searchOfflineProject(store, "p1", "eedit", { outbox }).results).toEqual([])
        expect(searchOfflineProject(store, "p1", "two", { outbox }).results[0]).toMatchObject({
          value: "bulk edit two", pairedValue: "the light",
        })
      })

      it("break ties within a cell by lane, as the server does, whatever order they were queued in", () => {
        seed({ cellId: "c1", side: "source", value: "s", sequenceIndex: 0 })
        const outbox = [
          pending("o1", "target.cell.commit", "c1", { value: "light zz", targetLang: "zz" }, 1),
          pending("o2", "target.cell.commit", "c1", { value: "light aa", targetLang: "aa" }, 2),
        ]
        const page = searchOfflineProject(store, "p1", "light", { side: "target", outbox })
        expect(page.results.map((r) => r.value)).toEqual(["light aa", "light zz"])
      })

      it("interleave with the store's queue by clientTs", () => {
        pair("c1", 0, "s", "start")
        queue("target.cell.commit", "c1", { value: "from store" }, 2)
        const outbox = [pending("o1", "target.cell.commit", "c1", { value: "from outbox" }, 1)]
        expect(searchOfflineProject(store, "p1", "from", { outbox }).results.map((r) => r.value)).toEqual(["from store"])
      })

      it("shows the dependent edit across both queues after a clock reset", () => {
        pair("c1", 0, "s", "start")
        const parentId = queue("target.cell.commit", "c1", { value: "before reset" }, 1000)
        const outbox = [{
          ...pending("o2", "target.cell.commit", "c1", { value: "after reset" }, 1),
          parentId,
        }]
        const page = searchOfflineProject(store, "p1", "reset", { outbox })
        expect(page.results.map((r) => r.value)).toEqual(["after reset"])
      })

      it("take the outbox copy of an event in both queues, refused or not", () => {
        pair("c1", 0, "s", "light")
        const id = queue("target.cell.commit", "c1", { value: "dark" }, 1)
        const outbox = [pending(id, "target.cell.commit", "c1", { value: "dark" }, 1, { status: "failed" })]
        expect(ids(searchOfflineProject(store, "p1", "light", { outbox }))).toEqual(["c1:target"])
      })

      it("drop a file deleted offline, and keep to the file asked for", () => {
        pair("c1", 0, "light", "t")
        seed({ fileId: "f2", cellId: "d1", side: "source", value: "light", sequenceIndex: 0 })
        const deleted = [pending("o1", "file.delete", null, {}, 1, { fileId: "f2" })]
        expect(ids(searchOfflineProject(store, "p1", "light", { outbox: deleted }))).toEqual(["c1:source"])
        const elsewhere = [pending("o2", "source.cell.commit", "d1", { value: "dark" }, 1, { fileId: "f2" })]
        expect(ids(searchOfflineProject(store, "p1", "light", { fileId: "f1", outbox: elsewhere }))).toEqual(["c1:source"])
      })
    })

    it("give a source cell created offline its verse address", () => {
      queue("source.cell.create", "c9", { value: "new light", sequenceIndex: 0, canonicalRef: "GEN 1:5" }, 1)
      expect(searchOfflineProject(store, "p1", "light").results[0]).toMatchObject({ cellId: "c9", canonicalRef: "GEN 1:5" })
    })
  })

  it("breaks ties across files by file id, as the server does, not the files list's order", () => {
    // The local sequenceIndex is only where the file sat in the files list
    // (newest edit first) at download; the server orders by file id.
    store.commit(events.fileSynced({ id: "a-exo", projectId: "p1", name: "EXO", type: "usfm", sequenceIndex: 1 }))
    store.commit(events.fileSynced({ id: "z-gen", projectId: "p1", name: "GEN", type: "usfm", sequenceIndex: 0 }))
    seed({ fileId: "a-exo", cellId: "e1", side: "source", value: "light", sequenceIndex: 0 })
    seed({ fileId: "z-gen", cellId: "g1", side: "source", value: "light", sequenceIndex: 0 })
    expect(ids(searchOfflineProject(store, "p1", "light", { useRegexp: true }))).toEqual(["e1:source", "g1:source"])
    expect(ids(searchOfflineProject(store, "p1", "light"))).toEqual(["e1:source", "g1:source"])
  })


  it("leaves excluded files out before cutting the page, so they cannot crowd out real hits", () => {
    for (let i = 0; i < 5; i++) seed({ fileId: "cues", cellId: `q${i}`, side: "source", value: "light light light", sequenceIndex: i })
    pair("c1", 0, "light", "t")
    const page = searchOfflineProject(store, "p1", "light", { limit: 2, excludeFileIds: new Set(["cues"]) })
    expect(ids(page)).toEqual(["c1:source"])
    expect(page.total).toBe(1)
  })

  it("finds nothing for a query of only AND / OR / NOT / NEAR, as the server's gate does", () => {
    pair("c1", 0, "light and dark", "not near")
    expect(searchOfflineProject(store, "p1", "and").results).toEqual([])
    expect(searchOfflineProject(store, "p1", "Not (near)", { phrase: true }).results).toEqual([])
    // Any other word lets the whole query through, those words included.
    expect(ids(searchOfflineProject(store, "p1", "light and", { phrase: true }))).toEqual(["c1:source"])
    // Find & Replace's own modes have no such gate on the server.
    expect(ids(searchOfflineProject(store, "p1", "and", { wholeWord: true }))).toEqual(["c1:source"])
  })

  it("matches a phrase as one run of words", () => {
    pair("c1", 0, "s", "let there be light")
    pair("c2", 1, "s", "light there be")
    expect(ids(searchOfflineProject(store, "p1", "there be light", { phrase: true }))).toEqual(["c1:target"])
  })

  it("matches a phrase across punctuation and spacing, as phraseto_tsquery does", () => {
    pair("c1", 0, "s", "Let there be light, and there was light")
    pair("c2", 1, "s", "light\n and  dark")
    pair("c3", 2, "s", "lightand")
    expect(ids(searchOfflineProject(store, "p1", "Light and", { phrase: true }))).toEqual(["c1:target", "c2:target"])
  })

  describe("in a project with several lanes", () => {
    beforeEach(() => {
      pair("c1", 0, "there be light", "er zij licht")
      seed({ cellId: "c1", side: "target", value: "que la lumière soit", sequenceIndex: 0, targetLang: "fr" })
      seed({ cellId: "c2", side: "source", value: "there be light again", sequenceIndex: 1 })
    })

    it("returns a passages source hit once per lane, each with its own pair, as the server's join does", () => {
      const page = searchOfflineProject(store, "p1", "there be light", { phrase: true, side: "source" })
      expect(page.results.map((r) => [r.cellId, r.pairedValue])).toEqual([
        ["c1", "er zij licht"],
        ["c1", "que la lumière soit"],
        ["c2", null],
      ])
      expect(page.total).toBe(3)
    })

    it("counts the lane rows against the limit", () => {
      const page = searchOfflineProject(store, "p1", "there be light", { phrase: true, side: "source", limit: 1 })
      expect(page.results.map((r) => r.pairedValue)).toEqual(["er zij licht"])
      expect(page.total).toBe(3)
    })

    it("keeps one hit per source cell in the other searches, as the server's subselect does", () => {
      expect(searchOfflineProject(store, "p1", "light", { side: "source" }).results.map((r) => r.cellId)).toEqual([
        "c1", "c2",
      ])
    })
  })

  it("returns nothing for an all-punctuation phrase", () => {
    pair("c1", 0, "s", "Wait... what?!")
    expect(searchOfflineProject(store, "p1", "...", { phrase: true }).results).toEqual([])
  })
})
