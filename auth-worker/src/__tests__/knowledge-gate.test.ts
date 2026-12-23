import { env } from "cloudflare:test"
import { describe, it, expect, vi } from "vitest"
import { createDoc, isKnowledgeBaseEnabled, KNOWLEDGE_STATEMENT_TIMEOUT_MS, retrieveKnowledgeForDrafting } from "../../../db/shared/knowledge"

describe("isKnowledgeBaseEnabled", () => {
  it("false when no settings row / key absent; true only for explicit true", async () => {
    await env.AQUILLA_PG.prepare("INSERT INTO projects (id, name, created_by) VALUES ('pg1', 'P', 1)").run()
    expect(await isKnowledgeBaseEnabled(env.AQUILLA_PG, "pg1")).toBe(false)
    await env.AQUILLA_PG.prepare(
      "INSERT INTO project_settings (project_id, settings, version, updated_by) VALUES ('pg1', ?, 1, 1)",
    ).bind(JSON.stringify({ knowledgeBaseEnabled: true })).run()
    expect(await isKnowledgeBaseEnabled(env.AQUILLA_PG, "pg1")).toBe(true)
  })
})

// AQU-2022: the setting is the project's consent to quote its documents to the
// model, so nothing but an explicit true may let a passage through.
describe("retrieveKnowledgeForDrafting", () => {
  const SOURCE = ["The shepherd counted his flock."]

  async function seed(settings: object | null, doc: { scope: { projectId: string } | { orgId: number }; text: string }) {
    await env.AQUILLA_PG.prepare("INSERT INTO organizations (id, name, owner_user_id) VALUES (77, 'Org', 1)").run()
    await env.AQUILLA_PG.prepare("INSERT INTO projects (id, name, created_by, org_id) VALUES ('pg1', 'P', 1, 77)").run()
    if (settings) {
      await env.AQUILLA_PG.prepare(
        "INSERT INTO project_settings (project_id, settings, version, updated_by) VALUES ('pg1', ?, 1, 1)",
      ).bind(JSON.stringify(settings)).run()
    }
    // Never indexed, so it has no summary: the text alone must be enough.
    await createDoc(env.AQUILLA_PG, {
      id: "11111111-1111-1111-1111-111111111111", scope: doc.scope, name: "guide.md", contentType: "text/markdown",
      sizeBytes: 1, sha256: "x", r2Key: "kb/x", extractedText: doc.text, createdBy: "u",
    })
  }

  it.each([["unset", null], ["off", { knowledgeBaseEnabled: false }], ["not a true", { knowledgeBaseEnabled: "yes" }]])(
    "returns nothing when the setting is %s, though a document matches",
    async (_name, settings) => {
      await seed(settings, { scope: { projectId: "pg1" }, text: "A shepherd leads." })
      expect(await retrieveKnowledgeForDrafting(env.AQUILLA_PG, "pg1", SOURCE)).toEqual([])
    },
  )

  it("finds an org-shared document that has no summary, and names it", async () => {
    await seed({ knowledgeBaseEnabled: true }, { scope: { orgId: 77 }, text: "Shepherds lead; they do not drive." })
    expect(await retrieveKnowledgeForDrafting(env.AQUILLA_PG, "pg1", SOURCE)).toEqual([
      { docId: "11111111-1111-1111-1111-111111111111", docName: "guide.md", snippet: "Shepherds lead; they do not drive." },
    ])
  })

  it("returns nothing when no document shares a word with the source", async () => {
    await seed({ knowledgeBaseEnabled: true }, { scope: { projectId: "pg1" }, text: "The ark was built of wood." })
    expect(await retrieveKnowledgeForDrafting(env.AQUILLA_PG, "pg1", SOURCE)).toEqual([])
  })

  it("lets a draft go ahead without documents when the read fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const broken = { prepare: () => { throw new Error("db down") } } as unknown as typeof env.AQUILLA_PG
    expect(await retrieveKnowledgeForDrafting(broken, "pg1", SOURCE)).toEqual([])
  })

  // PGlite does not enforce statement_timeout, so this checks that the document
  // reads run under one, and what a draft gets when Postgres cancels them.
  it("reads documents under a short time limit, and logs and drafts without them past it", async () => {
    await seed({ knowledgeBaseEnabled: true }, { scope: { projectId: "pg1" }, text: "A shepherd leads." })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const limits: number[] = []
    const db = {
      prepare: (sql: string) => {
        expect(sql).not.toContain("knowledge_docs")
        return env.AQUILLA_PG.prepare(sql)
      },
      withStatementTimeout: (ms: number) => {
        limits.push(ms)
        return { prepare: () => { throw new Error("canceling statement due to statement timeout") } }
      },
    } as unknown as typeof env.AQUILLA_PG
    expect(await retrieveKnowledgeForDrafting(db, "pg1", SOURCE)).toEqual([])
    expect(limits).toEqual([KNOWLEDGE_STATEMENT_TIMEOUT_MS])
    expect(KNOWLEDGE_STATEMENT_TIMEOUT_MS).toBeLessThan(2_000)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("drafting without documents"), expect.stringContaining("statement timeout"))
    warn.mockRestore()
  })

  it("reads matching documents in a single timed query so Worker→Postgres RTTs stay bounded", async () => {
    await seed({ knowledgeBaseEnabled: true }, { scope: { projectId: "pg1" }, text: "A shepherd leads." })
    const timedCalls: number[] = []
    const db = {
      prepare: (sql: string) => env.AQUILLA_PG.prepare(sql),
      withStatementTimeout: (ms: number) => {
        timedCalls.push(ms)
        return env.AQUILLA_PG
      },
    } as unknown as typeof env.AQUILLA_PG
    const hits = await retrieveKnowledgeForDrafting(db, "pg1", SOURCE)
    expect(hits).toEqual([
      { docId: "11111111-1111-1111-1111-111111111111", docName: "guide.md", snippet: "A shepherd leads." },
    ])
    expect(timedCalls).toEqual([KNOWLEDGE_STATEMENT_TIMEOUT_MS])
  })
})
