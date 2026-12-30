// Shared knowledge_docs domain module (Task 2). WHY: this module is the ONE
// place auth-worker routes, agent tools, and sync-worker external reads all
// go through for knowledge base CRUD — org inheritance (a project sees its
// org's shared docs) and node-addressed reads (an agent asking for "n2" gets
// exactly that section's text, not the whole doc) are the contracts those
// later callers rely on. Each test asserts one of those contracts directly.

import { env } from "cloudflare:test"
import { describe, it, expect, vi } from "vitest"
import {
  createDoc, listProjectDocs, listOrgDocs, getDocMeta, getDocTree, getDocText,
  deleteDoc, setIndexResult, searchKnowledge, findKnowledgePassages, MAX_KNOWLEDGE_PASSAGES, MAX_KNOWLEDGE_SCAN_CHARS, resolveNode, kbExtension, kbR2Key,
  type KnowledgeNode,
} from "../../../db/shared/knowledge"
import { KNOWLEDGE_BLOCK_HEADING } from "../../../db/shared/prompt-blocks"
import { executeKnowledgeSearch } from "../lib/agent/tools/knowledge"

const TEXT = "# Alpha\nThe quick brown fox.\n\n# Beta\nJumps over the lazy dog."

function nodeFixture(): KnowledgeNode[] {
  return [
    { id: "n1", title: "Alpha", charStart: 0, charEnd: 29 },
    { id: "n2", title: "Beta", charStart: 30, charEnd: TEXT.length },
  ]
}

async function seedScope() {
  await env.AQUILLA_PG.prepare("INSERT INTO organizations (id, name, owner_user_id) VALUES (?, ?, ?)")
    .bind(77, "Org", 1)
    .run()
  await env.AQUILLA_PG.prepare("INSERT INTO projects (id, name, created_by, org_id) VALUES (?, ?, ?, ?)")
    .bind("proj-kb", "KB Project", 1, 77).run()
}

async function seedDoc(id: string, scope: { projectId: string } | { orgId: number }, name = "guide.md") {
  await createDoc(env.AQUILLA_PG, {
    id, scope, name, contentType: "text/markdown", sizeBytes: TEXT.length,
    sha256: "abc", r2Key: `kb/x/${id}`, extractedText: TEXT, createdBy: "test-user",
  })
}

describe("knowledge shared primitives", () => {
  it("listProjectDocs returns project docs AND inherits org docs, scope-tagged", async () => {
    await seedScope()
    await seedDoc("11111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "proj.md")
    await seedDoc("22222222-2222-2222-2222-222222222222", { orgId: 77 }, "org.md")
    const docs = await listProjectDocs(env.AQUILLA_PG, "proj-kb")
    expect(docs.map((d) => [d.name, d.scope]).sort()).toEqual([["org.md", "org"], ["proj.md", "project"]])
  })

  it("getDocText resolves a nodeId to its char-range substring; unknown nodeId → null", async () => {
    await seedScope()
    await seedDoc("33333333-3333-3333-3333-333333333333", { projectId: "proj-kb" })
    await setIndexResult(env.AQUILLA_PG, "33333333-3333-3333-3333-333333333333", "ready", nodeFixture(), "sum")
    const node = await getDocText(env.AQUILLA_PG, "33333333-3333-3333-3333-333333333333", "n2")
    expect(node?.text).toBe(TEXT.slice(30))
    expect(await getDocText(env.AQUILLA_PG, "33333333-3333-3333-3333-333333333333", "nope")).toBeNull()
  })

  it("searchKnowledge finds case-insensitive matches across project + org docs with a snippet window", async () => {
    await seedScope()
    await seedDoc("44444444-4444-4444-4444-444444444444", { orgId: 77 }, "org.md")
    const hits = await searchKnowledge(env.AQUILLA_PG, "proj-kb", "LAZY DOG")
    expect(hits).toHaveLength(1)
    expect(hits[0].docName).toBe("org.md")
    expect(hits[0].snippet).toContain("lazy dog")
  })

  it("searchKnowledge returns [] on no match and never throws on % or _ in the query", async () => {
    await seedScope()
    await seedDoc("55555555-5555-5555-5555-555555555555", { projectId: "proj-kb" })
    expect(await searchKnowledge(env.AQUILLA_PG, "proj-kb", "zzz%_zzz")).toEqual([])
  })

  it("deleteDoc returns the r2Key and removes the row", async () => {
    await seedScope()
    await seedDoc("66666666-6666-6666-6666-666666666666", { projectId: "proj-kb" })
    expect(await deleteDoc(env.AQUILLA_PG, "66666666-6666-6666-6666-666666666666")).toBe("kb/x/66666666-6666-6666-6666-666666666666")
    expect(await getDocMeta(env.AQUILLA_PG, "66666666-6666-6666-6666-666666666666")).toBeNull()
  })

  it("setIndexResult('failed') leaves the doc listed and searchable", async () => {
    await seedScope()
    await seedDoc("77777777-7777-7777-7777-777777777777", { projectId: "proj-kb" })
    await setIndexResult(env.AQUILLA_PG, "77777777-7777-7777-7777-777777777777", "failed", null, null)
    expect((await listProjectDocs(env.AQUILLA_PG, "proj-kb"))[0].indexStatus).toBe("failed")
    expect(await searchKnowledge(env.AQUILLA_PG, "proj-kb", "quick brown")).toHaveLength(1)
  })

  // AQU-1766: the card has to say how much was indexed, so every meta read
  // carries the node count — derived in SQL from index_tree, which the list
  // never ships. Nested nodes count once each; `strict` in the jsonpath is
  // what stops lax auto-unwrapping counting the top level twice.
  it("reports a node count on every meta read, counting nested nodes once", async () => {
    await seedScope()
    const id = "88888888-8888-8888-8888-888888888888"
    await seedDoc(id, { projectId: "proj-kb" })

    // Before any run: nothing indexed, and that reads as 0, not as missing.
    expect((await getDocMeta(env.AQUILLA_PG, id))?.nodeCount).toBe(0)
    expect((await listProjectDocs(env.AQUILLA_PG, "proj-kb"))[0].nodeCount).toBe(0)

    const nested: KnowledgeNode[] = [
      { id: "n1", title: "Alpha", charStart: 0, charEnd: 29, children: [
        { id: "n1.1", title: "Alpha a", charStart: 0, charEnd: 10 },
        { id: "n1.2", title: "Alpha b", charStart: 10, charEnd: 29, children: [
          { id: "n1.2.1", title: "Alpha b i", charStart: 10, charEnd: 20 },
        ] },
      ] },
      { id: "n2", title: "Beta", charStart: 30, charEnd: TEXT.length },
    ]
    await setIndexResult(env.AQUILLA_PG, id, "ready", nested, "sum")

    expect((await getDocMeta(env.AQUILLA_PG, id))?.nodeCount).toBe(5)
    expect((await listProjectDocs(env.AQUILLA_PG, "proj-kb"))[0].nodeCount).toBe(5)
    expect((await getDocTree(env.AQUILLA_PG, id))?.meta.nodeCount).toBe(5)
    expect((await getDocText(env.AQUILLA_PG, id))?.meta.nodeCount).toBe(5)

    // An org doc reads the same way through the org list.
    const orgId = "99999999-9999-9999-9999-999999999999"
    await seedDoc(orgId, { orgId: 77 }, "org.md")
    await setIndexResult(env.AQUILLA_PG, orgId, "ready", nodeFixture(), "sum")
    expect((await listOrgDocs(env.AQUILLA_PG, 77))[0].nodeCount).toBe(2)
  })

  // AQU-1766: the reason has to survive the round trip on both terminal
  // statuses — the card renders it verbatim, and a retry that clears it must
  // leave nothing stale behind.
  it("round-trips the index reason, and a clean run clears it", async () => {
    await seedScope()
    const id = "aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa"
    await seedDoc(id, { projectId: "proj-kb" })

    await setIndexResult(env.AQUILLA_PG, id, "failed", null, null,
      "This document has no extractable text, so there is nothing to index.")
    let meta = await getDocMeta(env.AQUILLA_PG, id)
    expect(meta?.indexStatus).toBe("failed")
    expect(meta?.indexError).toContain("no extractable text")
    expect(meta?.nodeCount).toBe(0)

    // Structure landed, summaries did not: indexed, with something to say.
    await setIndexResult(env.AQUILLA_PG, id, "ready", nodeFixture(), null,
      "The summarizing model is rate-limiting us. Try again shortly.")
    meta = await getDocMeta(env.AQUILLA_PG, id)
    expect(meta?.indexStatus).toBe("ready")
    expect(meta?.indexError).toContain("rate-limiting")
    expect(meta?.nodeCount).toBe(2)

    // A clean run drops the reason rather than leaving the old one on the card.
    await setIndexResult(env.AQUILLA_PG, id, "ready", nodeFixture(), "sum")
    meta = await getDocMeta(env.AQUILLA_PG, id)
    expect(meta?.indexError).toBeNull()
  })

  it("kbExtension + kbR2Key helpers", () => {
    expect(kbExtension("Style Guide.DOCX")).toBe(".docx")
    expect(kbExtension("noext")).toBeNull()
    expect(kbR2Key(undefined, { projectId: "p1" }, "d1")).toBe("kb/project/p1/d1")
    expect(kbR2Key("pre", { orgId: 9 }, "d2")).toBe("pre/kb/org/9/d2")
  })

  it("resolveNode walks children", () => {
    const tree: KnowledgeNode[] = [{ id: "n1", title: "A", charStart: 0, charEnd: 10,
      children: [{ id: "n1.1", title: "A1", charStart: 0, charEnd: 5 }] }]
    expect(resolveNode(tree, "n1.1")?.title).toBe("A1")
    expect(resolveNode(tree, "nx")).toBeNull()
  })
})

describe("findKnowledgePassages", () => {
  async function seedText(id: string, scope: { projectId: string } | { orgId: number }, name: string, extractedText: string) {
    await createDoc(env.AQUILLA_PG, {
      id, scope, name, contentType: "text/markdown", sizeBytes: 1, sha256: "x", r2Key: `kb/x/${id}`, extractedText, createdBy: "u",
    })
  }

  it("ranks the passage sharing the rarer word first", async () => {
    await seedScope()
    await seedText("a1111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "a-common.md", "people people people people")
    await seedText("b1111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "b-rare.md", "The ephod is a priestly garment.")
    const hits = await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "The people saw the ephod")
    expect(hits.map((h) => h.docName)).toEqual(["b-rare.md", "a-common.md"])
  })

  it("never carries more than the passage budget, however much matches", async () => {
    await seedScope()
    const words = ["shepherd", "covenant", "harvest", "tabernacle", "wilderness", "pharaoh"]
    await seedText("c1111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "long.md",
      words.map((w) => w + " " + "filler ".repeat(200)).join(""))
    const hits = await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", words.join(" "))
    expect(hits).toHaveLength(MAX_KNOWLEDGE_PASSAGES)
    expect(new Set(hits.map((h) => h.snippet)).size).toBe(MAX_KNOWLEDGE_PASSAGES)
    for (const hit of hits) expect(hit.snippet.length).toBeLessThanOrEqual(560)
  })

  it("does not match inside a longer word, or on English function words alone", async () => {
    await seedScope()
    await seedText("d1111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "d.md", "The forest, with them.")
    expect(await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "They rest with them")).toEqual([])
  })

  it("finds a word that first appears inside a longer one", async () => {
    await seedScope()
    await seedText("d2111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "d.md",
      "The forest is wide. " + "filler ".repeat(200) + "Rest means the sabbath.")
    const hits = await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "They will rest")
    expect(hits).toHaveLength(1)
    expect(hits[0].snippet).toContain("Rest means the sabbath.")
  })

  it("matches an accented word however each side encodes the accent", async () => {
    await seedScope()
    await seedText("d3111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "d.md", "Moisés: nombre propio.".normalize("NFD"))
    expect(await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "Moisés".normalize("NFC"))).toHaveLength(1)
    await seedText("d4111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "e.md", "Moisés: nombre propio.".normalize("NFC"))
    expect(await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "Moisés".normalize("NFD"))).toHaveLength(2)
  })

  // Words are not spaced in these scripts, so whole-word matching found nothing (docs/decisions/0018).
  it.each([
    ["Chinese", "圣经背景。上帝与亚伯拉罕立约，应许他后裔。", "上帝与亚伯拉罕立了约，耶稣说话。"],
    ["Japanese", "用語集：羊飼いは「牧者」と訳す。", "その羊飼いが羊を数えた。"],
    ["Thai", "คำว่าผู้เลี้ยงแกะหมายถึงคนที่ดูแลฝูงแกะ", "ผู้เลี้ยงแกะนับแกะของเขา"],
    ["Lao", "ຄຳວ່າຜູ້ລ້ຽງແກະໝາຍເຖິງຄົນດູແລຝູງແກະ", "ຜູ້ລ້ຽງແກະນັບແກະຂອງລາວ"],
    ["Khmer", "ពាក្យអ្នកគង្វាលមានន័យថាអ្នកថែរក្សាចៀម", "អ្នកគង្វាលរាប់ចៀមរបស់គាត់"],
    ["Burmese", "ဤစာတွင်သိုးထိန်းဆိုသည်မှာသိုးကိုစောင့်ရှောက်သူ", "သိုးထိန်းသည်သိုးများကိုရေတွက်သည်"],
    ["Korean, with another particle", "용어집: 하나님은 이렇게 옮긴다.", "하나님이 말씀하셨다"],
    ["Hebrew, a three-letter word", "מילון: אור פירושו light.", "אור גדול"],
    ["Latin script inside Japanese", "羊飼いはshepherdの訳語です。", "The shepherd came"],
  ])("finds a passage in %s", async (_name, doc, source) => {
    await seedScope()
    await seedText("a2111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "guide.md", doc)
    expect((await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", source)).map((h) => h.snippet)).toEqual([doc])
  })

  it("does not match on short Latin words or inside a longer Hebrew one", async () => {
    await seedScope()
    await seedText("a3111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "guide.md", "Let him say que los ran. נאור")
    expect(await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "Let him say que los ran")).toEqual([])
    expect(await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "אור גדול")).toEqual([])
  })

  it("covers the end of a long unspaced batch, not only its start", async () => {
    await seedScope()
    await seedText("a4111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "guide.md", "亚伯拉罕：信心之父。")
    const filler = Array.from({ length: 300 }, (_, i) => String.fromCharCode(0x5000 + i)).join("")
    expect(await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", filler + "亚伯拉罕信心之父亚伯拉罕信心之父")).toHaveLength(1)
  })

  it("finds a rule below a contents page that names the same word, and ranks it first", async () => {
    await seedScope()
    const rule = "SHEPHERD: always render the shepherd as pastor, never cuidador."
    await seedText("a5111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "guide.md",
      "Contents: Shepherd, Covenant, Harvest, Offering.\n" + "This preface is long. ".repeat(115) + rule)
    const hits = await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "The shepherd counted sheep")
    expect(hits[0].snippet).toContain(rule)
  })

  it("quotes the right place after letters that lowercase to two characters", async () => {
    await seedScope()
    const rule = "ÇOBAN: her zaman pastör olarak çevir."
    await seedText("a9111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "rehber.md",
      "İsa ve İbrahim İsrail'e gitti. ".repeat(300) + rule)
    const hits = await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "çoban koyunları saydı")
    expect(hits[0].snippet).toContain(rule)
    expect((await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "İbrahim"))[0].snippet).toContain("İbrahim")
  })

  it("finds a term used once anywhere in a long batch written without spaces", async () => {
    await seedScope()
    await seedText("aa111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "词汇表.md", "词汇表。亚伯拉罕：信心之父。")
    // 400 different characters, so every n-gram of the filler is distinct.
    const filler = Array.from({ length: 400 }, (_, i) => String.fromCharCode(0x6000 + i * 3))
    for (let at = 0; at <= 400; at += 37) {
      const batch = [...filler.slice(0, at), "亚伯拉罕", ...filler.slice(at)].join("")
      expect(await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", batch), `term at ${at}`).toHaveLength(1)
    }
  })

  it("ranks a passage by all the rare words in it, wherever each was first used", async () => {
    await seedScope()
    const gap = "This preface is long. ".repeat(60)
    await seedText("a6111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "guide.md",
      ["The shepherd.", "The covenant.", "The harvest.", "The offering.", "The pasture.", "Shepherd, covenant and harvest together."].join(gap))
    const hits = await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "shepherd covenant harvest offering pasture")
    expect(hits[0].snippet).toContain("Shepherd, covenant and harvest together.")
  })

  it("reads a bounded amount of text, the project's own documents first, and logs what it left out", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await seedScope()
    await seedText("a7111111-1111-1111-1111-111111111111", { projectId: "proj-kb" }, "own.md", "The shepherd.")
    await seedText("a8111111-1111-1111-1111-111111111111", { orgId: 77 }, "org.md", "filler ".repeat(MAX_KNOWLEDGE_SCAN_CHARS / 7 - 1) + "The shepherd.")
    expect((await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "shepherd")).map((h) => h.docName)).toEqual(["own.md"])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("1 of 2 documents not read in full"))
    warn.mockRestore()
  })

  it("never reads another organization's documents", async () => {
    await seedScope()
    await env.AQUILLA_PG.prepare("INSERT INTO organizations (id, name, owner_user_id) VALUES (78, 'Other', 1)").run()
    await seedText("e1111111-1111-1111-1111-111111111111", { orgId: 78 }, "other.md", "The shepherd.")
    expect(await findKnowledgePassages(env.AQUILLA_PG, "proj-kb", "shepherd")).toEqual([])
  })
})

describe("search_knowledge agent tool", () => {
  it("answers a phrase or a question, names the document, and marks it as reference, with the drafting setting unset", async () => {
    await seedScope()
    await seedDoc("f1111111-1111-1111-1111-111111111111", { projectId: "proj-kb" })
    for (const q of ["lazy dog", "Is there a rule about a dog that is lazy?"]) {
      const out = await executeKnowledgeSearch(env.AQUILLA_PG, { q }, { projectId: "proj-kb" })
      expect(out.ok).toBe(true)
      expect(out.text).toContain(KNOWLEDGE_BLOCK_HEADING)
      expect(out.text).toContain('From "guide.md"')
    }
    expect((await executeKnowledgeSearch(env.AQUILLA_PG, { q: "ephod" }, { projectId: "proj-kb" })).text)
      .toBe("No uploaded document mentions that.")
    expect((await executeKnowledgeSearch(env.AQUILLA_PG, {}, { projectId: "proj-kb" })).ok).toBe(false)
  })

  it("answers with an error, not a crash that ends the agent's run, when the read times out", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const db = { prepare: () => { throw new Error("canceling statement due to statement timeout") } } as unknown as typeof env.AQUILLA_PG
    expect((await executeKnowledgeSearch(db, { q: "ephod" }, { projectId: "proj-kb" })).ok).toBe(false)
    warn.mockRestore()
  })
})
