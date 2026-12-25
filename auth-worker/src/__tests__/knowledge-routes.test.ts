// HTTP surface for the knowledge base (spec:
// docs/superpowers/specs/2026-08-07-knowledge-base-design.md). Covers upload
// floors, read floors (project + inherited org docs), org floors, validation,
// delete-cleans-R2, and reindex.
import { env } from "cloudflare:test"
import { describe, it, expect, vi, afterEach } from "vitest"
import { zipSync, strToU8 } from "fflate"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"
import { ROLE } from "../types"
import { createDoc, MAX_KB_ORIGINAL_BYTES, MAX_KB_TEXT_CHARS } from "../../../db/shared/knowledge"

afterEach(() => vi.unstubAllGlobals())

/** Minimal in-memory R2 bucket — the PGlite test env has no R2 binding, so we
 *  inject one per request, same approach as agent-artifacts.test.ts. */
class FakeBucket {
  store = new Map<string, Uint8Array>()
  async put(key: string, value: Uint8Array): Promise<void> {
    this.store.set(key, value)
  }
  async get(key: string): Promise<{ arrayBuffer: () => Promise<ArrayBuffer> } | null> {
    const bytes = this.store.get(key)
    if (!bytes) return null
    const copy = new Uint8Array(bytes)
    return { arrayBuffer: async () => copy.buffer as ArrayBuffer }
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key)
  }
}

async function seedProject(projectId: string, createdBy: number, orgId?: number): Promise<void> {
  await env.AQUILLA_PG.prepare("INSERT INTO projects (id, name, created_by, org_id) VALUES (?, ?, ?, ?)")
    .bind(projectId, "KB Project", createdBy, orgId ?? null)
    .run()
  // AQU-2357: creation writes this Owner row. created_by grants nothing.
  await grant(projectId, createdBy, ROLE.OWNER)
}

async function grant(projectId: string, userId: number, role: number): Promise<void> {
  await env.AQUILLA_PG.prepare(
    "INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES (?, ?, ?, ?)",
  )
    .bind(projectId, userId, role, userId)
    .run()
}

async function seedOrg(orgId: number, ownerId: number): Promise<void> {
  await env.AQUILLA_PG.prepare("INSERT INTO organizations (id, name, owner_user_id) VALUES (?, ?, ?)")
    .bind(orgId, "KB Org", ownerId)
    .run()
}

async function grantOrg(orgId: number, userId: number, role: number, grantedBy: number): Promise<void> {
  await env.AQUILLA_PG.prepare(
    "INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (?, ?, ?, ?)",
  )
    .bind(orgId, userId, role, grantedBy)
    .run()
}

function testEnvWith(bucket?: FakeBucket, extra?: Record<string, unknown>) {
  return { ...env, ...(bucket ? { SNAPSHOTS: bucket } : {}), ...(extra ?? {}) }
}

function stubIndexingFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ docSummary: "sum", nodes: [] }) } }],
        }),
      ),
    ),
  )
}

async function uploadDoc(
  projectId: string,
  jwt: string,
  body: BodyInit | undefined,
  docName: string,
  bucket: FakeBucket,
  extra?: Record<string, unknown>,
): Promise<Response> {
  return app.request(
    `/api/v2/projects/${projectId}/knowledge`,
    { method: "POST", headers: { ...authHeader(jwt), "x-doc-name": docName }, body },
    testEnvWith(bucket, extra),
  )
}

async function uploadOrgDoc(
  orgId: number,
  jwt: string,
  body: BodyInit | undefined,
  docName: string,
  bucket: FakeBucket,
  extra?: Record<string, unknown>,
): Promise<Response> {
  return app.request(
    `/api/v2/orgs/${orgId}/knowledge`,
    { method: "POST", headers: { ...authHeader(jwt), "x-doc-name": docName }, body },
    testEnvWith(bucket, extra),
  )
}

const PROJECT = "proj-kb"

describe("knowledge routes — browser preflight", () => {
  it("allows the document-name upload header", async () => {
    const res = await app.request(`/api/v2/projects/${PROJECT}/knowledge`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://127.0.0.1:5173",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,x-doc-name",
      },
    }, env)

    expect(res.status).toBe(204)
    expect(res.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain("x-doc-name")
  })
})

describe("knowledge routes — project upload floor", () => {
  it("CONTRIBUTOR is rejected with 403", async () => {
    await seedUser(1, "owner")
    await seedUser(2, "contrib")
    await seedProject(PROJECT, 1)
    await grant(PROJECT, 2, ROLE.CONTRIBUTOR)
    const jwt = await jwtFor("contrib")
    stubIndexingFetch()

    const res = await uploadDoc(
      PROJECT,
      jwt,
      new TextEncoder().encode("# Guide\nhello"),
      "guide.md",
      new FakeBucket(),
    )
    expect(res.status).toBe(403)
    const bodyJson = (await res.json()) as { error: { code: string } }
    expect(bodyJson.error.code).toBe("permission_denied")
  })

  it("PROJECT_LEAD uploads .md → 201, pending, row + R2 object exist", async () => {
    await seedUser(1, "owner")
    await seedUser(2, "lead")
    await seedProject(PROJECT, 1)
    await grant(PROJECT, 2, ROLE.PROJECT_LEAD)
    const jwt = await jwtFor("lead")
    stubIndexingFetch()
    const bucket = new FakeBucket()

    const res = await uploadDoc(
      PROJECT,
      jwt,
      new TextEncoder().encode("# Guide\nhello world"),
      "guide.md",
      bucket,
      { OPENROUTER_API_KEY: "k" },
    )
    expect(res.status).toBe(201)
    const out = (await res.json()) as { doc: { id: string; indexStatus: string; r2Key: string } }
    expect(out.doc.indexStatus).toBe("pending")
    expect(out).not.toHaveProperty("textTruncated")

    const row = await env.AQUILLA_PG.prepare("SELECT id, r2_key FROM knowledge_docs WHERE id = ?")
      .bind(out.doc.id)
      .first<{ id: string; r2_key: string }>()
    expect(row).not.toBeNull()
    expect(row!.r2_key).toBe(out.doc.r2Key)
    expect(bucket.store.has(out.doc.r2Key)).toBe(true)
  })

  it("says so when only the first part of a document's text was kept (AQU-2594)", async () => {
    await seedUser(1, "owner")
    await seedUser(2, "lead")
    await seedProject(PROJECT, 1)
    await grant(PROJECT, 2, ROLE.PROJECT_LEAD)
    const jwt = await jwtFor("lead")
    stubIndexingFetch()

    const long = new TextEncoder().encode("a".repeat(MAX_KB_TEXT_CHARS + 1))
    const res = await uploadDoc(PROJECT, jwt, long, "long.md", new FakeBucket(), { OPENROUTER_API_KEY: "k" })
    expect(res.status).toBe(201)
    expect(((await res.json()) as { textTruncated?: boolean }).textTruncated).toBe(true)
  })

  it("ignores a spoofed Content-Type header; stored/served type derives from the extension", async () => {
    await seedUser(1, "owner")
    await seedUser(2, "lead")
    await seedProject(PROJECT, 1)
    await grant(PROJECT, 2, ROLE.PROJECT_LEAD)
    const jwt = await jwtFor("lead")
    stubIndexingFetch()
    const bucket = new FakeBucket()

    const res = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge`,
      {
        method: "POST",
        headers: { ...authHeader(jwt), "x-doc-name": "guide.md", "content-type": "text/html" },
        body: new TextEncoder().encode("# Guide\nhello"),
      },
      testEnvWith(bucket, { OPENROUTER_API_KEY: "k" }),
    )
    expect(res.status).toBe(201)
    const out = (await res.json()) as { doc: { id: string; contentType: string | null } }
    expect(out.doc.contentType).toBe("text/markdown")

    const row = await env.AQUILLA_PG.prepare("SELECT content_type FROM knowledge_docs WHERE id = ?")
      .bind(out.doc.id)
      .first<{ content_type: string | null }>()
    expect(row!.content_type).toBe("text/markdown")

    const originalRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${out.doc.id}/original`,
      { headers: authHeader(jwt) },
      testEnvWith(bucket),
    )
    expect(originalRes.status).toBe(200)
    expect(originalRes.headers.get("content-type")).toContain("text/markdown")
    // Uploaded bytes must never render inline on the API origin.
    expect(originalRes.headers.get("content-disposition")).toMatch(/^attachment;/)
    expect(originalRes.headers.get("x-content-type-options")).toBe("nosniff")
  })
})

describe("knowledge routes — viewer reads", () => {
  it("VIEWER can list/get/content/original/search; non-member gets 403 on all", async () => {
    await seedUser(1, "owner")
    await seedUser(2, "lead")
    await seedUser(3, "viewer")
    await seedUser(4, "stranger")
    await seedProject(PROJECT, 1)
    await grant(PROJECT, 2, ROLE.PROJECT_LEAD)
    await grant(PROJECT, 3, ROLE.VIEWER)
    const leadJwt = await jwtFor("lead")
    stubIndexingFetch()
    const bucket = new FakeBucket()

    const uploadRes = await uploadDoc(
      PROJECT,
      leadJwt,
      new TextEncoder().encode("# Guide\nfindable snippet text here"),
      "guide.md",
      bucket,
    )
    const { doc } = (await uploadRes.json()) as { doc: { id: string } }

    const viewerJwt = await jwtFor("viewer")
    const listRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge`,
      { headers: authHeader(viewerJwt) },
      testEnvWith(bucket),
    )
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as { docs: { id: string }[] }
    expect(listBody.docs.some((d) => d.id === doc.id)).toBe(true)

    const getRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}`,
      { headers: authHeader(viewerJwt) },
      testEnvWith(bucket),
    )
    expect(getRes.status).toBe(200)
    const getBody = (await getRes.json()) as { doc: { id: string } }
    expect(getBody.doc.id).toBe(doc.id)

    const contentRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}/content`,
      { headers: authHeader(viewerJwt) },
      testEnvWith(bucket),
    )
    expect(contentRes.status).toBe(200)
    const contentBody = (await contentRes.json()) as { text: string }
    expect(contentBody.text).toContain("findable snippet text here")

    const originalRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}/original`,
      { headers: authHeader(viewerJwt) },
      testEnvWith(bucket),
    )
    expect(originalRes.status).toBe(200)
    const originalBytes = new Uint8Array(await originalRes.arrayBuffer())
    expect(new TextDecoder().decode(originalBytes)).toBe("# Guide\nfindable snippet text here")

    const searchRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/search?q=findable`,
      { headers: authHeader(viewerJwt) },
      testEnvWith(bucket),
    )
    expect(searchRes.status).toBe(200)
    const searchBody = (await searchRes.json()) as { snippets: { docId: string }[] }
    expect(searchBody.snippets.some((s) => s.docId === doc.id)).toBe(true)

    const strangerJwt = await jwtFor("stranger")
    for (const path of [
      `/api/v2/projects/${PROJECT}/knowledge`,
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}`,
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}/content`,
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}/original`,
      `/api/v2/projects/${PROJECT}/knowledge/search?q=findable`,
    ]) {
      const res = await app.request(path, { headers: authHeader(strangerJwt) }, testEnvWith(bucket))
      expect(res.status).toBe(403)
    }
  })
})

describe("POST /knowledge/drafting-context", () => {
  it("serves passages to a project reader only while the project's setting is on; others 403; bad body 400", async () => {
    await seedUser(1, "owner")
    await seedUser(2, "viewer")
    await seedUser(3, "stranger")
    await seedProject("draft-ctx", 1)
    await grant("draft-ctx", 2, ROLE.VIEWER)
    await createDoc(env.AQUILLA_PG, {
      id: "99999999-9999-9999-9999-999999999999", scope: { projectId: "draft-ctx" }, name: "guide.md",
      contentType: "text/markdown", sizeBytes: 1, sha256: "x", r2Key: "kb/x", extractedText: "A shepherd leads.", createdBy: "u",
    })
    const post = async (username: string, body: unknown) =>
      app.request("/api/v2/projects/draft-ctx/knowledge/drafting-context", {
        method: "POST",
        headers: { ...authHeader(await jwtFor(username)), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }, env)
    const ask = { sourceTexts: ["The shepherd came"] }

    expect(await (await post("viewer", ask)).json()).toEqual({ snippets: [] })
    await env.AQUILLA_PG.prepare(
      "INSERT INTO project_settings (project_id, settings, version, updated_by) VALUES ('draft-ctx', ?, 1, 1)",
    ).bind(JSON.stringify({ knowledgeBaseEnabled: true })).run()
    expect(await (await post("viewer", ask)).json()).toMatchObject({ snippets: [{ docName: "guide.md" }] })
    expect((await post("stranger", ask)).status).toBe(403)
    expect((await post("viewer", { sourceTexts: "x" })).status).toBe(400)
  })
})

describe("knowledge routes — org inheritance", () => {
  it("org doc appears in project list as scope org; project viewer reads it; project lead delete → 403", async () => {
    await seedUser(1, "owner")
    await seedUser(2, "maintainer")
    await seedUser(3, "lead")
    await seedOrg(10, 1)
    await grantOrg(10, 1, ROLE.OWNER, 1)
    await grantOrg(10, 2, ROLE.MAINTAINER, 1)
    await grantOrg(10, 3, ROLE.VIEWER, 1)
    await seedProject(PROJECT, 1, 10)
    await grant(PROJECT, 3, ROLE.PROJECT_LEAD)

    const maintainerJwt = await jwtFor("maintainer")
    stubIndexingFetch()
    const bucket = new FakeBucket()
    const uploadRes = await uploadOrgDoc(
      10,
      maintainerJwt,
      new TextEncoder().encode("# Org doc\norg-level content"),
      "org-guide.md",
      bucket,
    )
    expect(uploadRes.status).toBe(201)
    const { doc } = (await uploadRes.json()) as { doc: { id: string; scope: string } }
    expect(doc.scope).toBe("org")

    const leadJwt = await jwtFor("lead")
    const listRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge`,
      { headers: authHeader(leadJwt) },
      testEnvWith(bucket),
    )
    const listBody = (await listRes.json()) as { docs: { id: string; scope: string }[] }
    const found = listBody.docs.find((d) => d.id === doc.id)
    expect(found?.scope).toBe("org")

    const contentRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}/content`,
      { headers: authHeader(leadJwt) },
      testEnvWith(bucket),
    )
    expect(contentRes.status).toBe(200)
    const contentBody = (await contentRes.json()) as { text: string }
    expect(contentBody.text).toContain("org-level content")

    const deleteRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}`,
      { method: "DELETE", headers: authHeader(leadJwt) },
      testEnvWith(bucket),
    )
    expect(deleteRes.status).toBe(403)
    const deleteBody = (await deleteRes.json()) as { error: { code: string; message: string } }
    expect(deleteBody.error.code).toBe("permission_denied")
    expect(deleteBody.error.message).toBe("org documents are managed at the org level")
  })
})

describe("knowledge routes — org floors", () => {
  it("member below MAINTAINER → 403 on POST/DELETE; MAINTAINER → 201/200; non-member GET → 403", async () => {
    await seedUser(1, "owner")
    await seedUser(2, "contributor")
    await seedUser(3, "maintainer")
    await seedUser(4, "stranger")
    await seedOrg(11, 1)
    await grantOrg(11, 1, ROLE.OWNER, 1)
    await grantOrg(11, 2, ROLE.CONTRIBUTOR, 1)
    await grantOrg(11, 3, ROLE.MAINTAINER, 1)
    stubIndexingFetch()
    const bucket = new FakeBucket()

    const contribJwt = await jwtFor("contributor")
    const forbiddenPost = await uploadOrgDoc(
      11,
      contribJwt,
      new TextEncoder().encode("x"),
      "f.md",
      bucket,
    )
    expect(forbiddenPost.status).toBe(403)

    const maintainerJwt = await jwtFor("maintainer")
    const okPost = await uploadOrgDoc(
      11,
      maintainerJwt,
      new TextEncoder().encode("x"),
      "f.md",
      bucket,
    )
    expect(okPost.status).toBe(201)
    const { doc } = (await okPost.json()) as { doc: { id: string } }

    const forbiddenDelete = await app.request(
      `/api/v2/orgs/11/knowledge/${doc.id}`,
      { method: "DELETE", headers: authHeader(contribJwt) },
      testEnvWith(bucket),
    )
    expect(forbiddenDelete.status).toBe(403)

    const okDelete = await app.request(
      `/api/v2/orgs/11/knowledge/${doc.id}`,
      { method: "DELETE", headers: authHeader(maintainerJwt) },
      testEnvWith(bucket),
    )
    expect(okDelete.status).toBe(200)

    const strangerJwt = await jwtFor("stranger")
    const nonMemberGet = await app.request(
      `/api/v2/orgs/11/knowledge`,
      { headers: authHeader(strangerJwt) },
      testEnvWith(bucket),
    )
    expect(nonMemberGet.status).toBe(403)
  })
})

describe("knowledge routes — validation", () => {
  async function setup() {
    await seedUser(1, "owner")
    await seedUser(2, "lead")
    await seedProject(PROJECT, 1)
    await grant(PROJECT, 2, ROLE.PROJECT_LEAD)
    return await jwtFor("lead")
  }

  it("missing x-doc-name → 400", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const res = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge`,
      { method: "POST", headers: authHeader(jwt), body: new TextEncoder().encode("x") },
      testEnvWith(new FakeBucket()),
    )
    expect(res.status).toBe(400)
  })

  it("unsupported extension → 400", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const res = await uploadDoc(PROJECT, jwt, new TextEncoder().encode("x"), "a.exe", new FakeBucket())
    expect(res.status).toBe(400)
  })

  it("empty body → 400", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const res = await uploadDoc(PROJECT, jwt, undefined, "a.md", new FakeBucket())
    expect(res.status).toBe(400)
  })

  it("a body over the 25 MB cap with no Content-Length → 400, read no further than the cap", async () => {
    // AQU-2594: the upload read the whole body before checking its size, so a
    // chunked body could hold up to the platform's request limit (100 MB+) in
    // an isolate of 128 MB.
    const jwt = await setup()
    stubIndexingFetch()
    const chunk = new Uint8Array(1024 * 1024)
    const chunks = 60
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled === chunks) return controller.close()
        pulled++
        controller.enqueue(chunk.slice())
      },
    })
    const res = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge`,
      { method: "POST", headers: { ...authHeader(jwt), "x-doc-name": "big.md" }, body, duplex: "half" } as RequestInit,
      testEnvWith(new FakeBucket()),
    )
    expect(res.status).toBe(400)
    expect(pulled * chunk.length).toBeLessThan(MAX_KB_ORIGINAL_BYTES + 4 * chunk.length)
  })

  // The Knowledge Base and the rule import share one DOCX limit, 2 × 1024 × 1024
  // bytes ("2 MB"); the Knowledge Base's used to be 2,000,000 bytes ("1.9 MB").
  it(".docx body over 2 MB → 400", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const big = new Uint8Array(2 * 1024 * 1024 + 1)
    const res = await uploadDoc(PROJECT, jwt, big, "big.docx", new FakeBucket())
    expect(res.status).toBe(400)
    // Its own code, so the app words it instead of showing this message.
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe("docx_too_large")
  })

  it(".docx of exactly 2 MB is not refused for its size", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    // Not a real .docx, so the extractor refuses it (422), past the size check.
    const res = await uploadDoc(PROJECT, jwt, new Uint8Array(2 * 1024 * 1024), "edge.docx", new FakeBucket())
    expect(res.status).toBe(422)
  })

  it("extraction yielding empty text (garbage .docx bytes) → 422", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const garbage = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    const res = await uploadDoc(PROJECT, jwt, garbage, "bad.docx", new FakeBucket())
    expect(res.status).toBe(422)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe("validation_failed")
  })

  // AQU-1499: the reason has to travel. A bare `catch` here used to flatten
  // every extraction failure into "could not extract text", so a partner whose
  // .docx was refused for a fixable reason got a message no retry could clear
  // and no hint that re-saving the file fixes it.
  it("a .docx the extractor refuses → 422 whose message carries the reason", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    // A valid zip that is not a .docx: the extractor's "no word/document.xml"
    // path, reached through the real route.
    const notADocx = zipSync({ "unrelated.xml": strToU8("<foo/>") })
    const res = await uploadDoc(PROJECT, jwt, notADocx, "mislabelled.docx", new FakeBucket())
    expect(res.status).toBe(422)
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe("validation_failed")
    expect(body.error.message).toContain("word/document.xml")
  })
})

// AQU-2551 review findings 1–3: the server no longer reads PDFs. The app reads
// a PDF in the browser and uploads the original beside its text; the original
// is stored untouched, the text is what gets indexed.
describe("knowledge routes — PDFs read in the app (AQU-2551)", () => {
  async function setup() {
    await seedUser(1, "owner")
    await seedUser(2, "lead")
    await seedProject(PROJECT, 1)
    await grant(PROJECT, 2, ROLE.PROJECT_LEAD)
    return await jwtFor("lead")
  }
  const pdfBytes = (extra = 0) => {
    const head = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<< >>\nendobj\n%%EOF\n")
    const out = new Uint8Array(head.length + extra)
    out.set(head)
    return out
  }
  /** The app's own request: the form sets its multipart type. */
  const postForm = (jwt: string, body: FormData, bucket: FakeBucket, extra?: Record<string, unknown>) =>
    app.request(
      `/api/v2/projects/${PROJECT}/knowledge`,
      { method: "POST", headers: { Authorization: `Bearer ${jwt}`, "x-doc-name": "guide.pdf" }, body },
      testEnvWith(bucket, extra),
    )
  const form = (bytes: Uint8Array, text?: string) => {
    const f = new FormData()
    f.append("file", new File([bytes], "guide.pdf", { type: "application/pdf" }))
    if (text !== undefined) f.append("text", text)
    return f
  }

  it("refuses a PDF sent without its text, with a code the app words", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const bucket = new FakeBucket()
    const res = await uploadDoc(PROJECT, jwt, pdfBytes(), "guide.pdf", bucket)
    expect(res.status).toBe(415)
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe("pdf_text_required")
    expect(bucket.store.size).toBe(0)
  })

  it("refuses a PDF form with no text field the same way", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const res = await postForm(jwt, form(pdfBytes()), new FakeBucket())
    expect(res.status).toBe(415)
  })

  it("stores the original untouched and indexes the text the app read", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const bucket = new FakeBucket()
    const original = pdfBytes(100)
    const res = await postForm(jwt, form(original, "Use formal language.\nNever abbreviate."), bucket, { OPENROUTER_API_KEY: "k" })
    expect(res.status).toBe(201)
    const out = (await res.json()) as { doc: { id: string; r2Key: string; contentType: string; sizeBytes: number } }
    expect(out.doc.contentType).toBe("application/pdf")
    expect(out.doc.sizeBytes).toBe(original.length)
    expect(bucket.store.get(out.doc.r2Key)).toEqual(original)
    const row = await env.AQUILLA_PG.prepare("SELECT extracted_text FROM knowledge_docs WHERE id = ?")
      .bind(out.doc.id)
      .first<{ extracted_text: string }>()
    expect(row!.extracted_text).toBe("Use formal language.\nNever abbreviate.")
  })

  it("keeps the server's text limit", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const res = await postForm(jwt, form(pdfBytes(), "a".repeat(2_000_010)), new FakeBucket(), { OPENROUTER_API_KEY: "k" })
    expect(res.status).toBe(201)
    const out = (await res.json()) as { doc: { id: string } }
    const row = await env.AQUILLA_PG.prepare("SELECT length(extracted_text) AS n FROM knowledge_docs WHERE id = ?")
      .bind(out.doc.id)
      .first<{ n: number }>()
    expect(Number(row!.n)).toBe(2_000_000)
  })

  it("refuses an empty text as before", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const res = await postForm(jwt, form(pdfBytes(), "   "), new FakeBucket())
    expect(res.status).toBe(422)
  })

  it("refuses a file named .pdf that is not a PDF", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const res = await postForm(jwt, form(new TextEncoder().encode("<html>hi</html>"), "hi"), new FakeBucket())
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("validation_failed")
  })

  // The 2 MB cap bounded the server's own extraction, which PDFs no longer
  // have; the original's 25 MB cap still holds.
  it("takes a PDF over 2 MB, since the server no longer reads it", async () => {
    const jwt = await setup()
    stubIndexingFetch()
    const res = await postForm(jwt, form(pdfBytes(3_000_000), "Big guide."), new FakeBucket(), { OPENROUTER_API_KEY: "k" })
    expect(res.status).toBe(201)
  })
})

describe("knowledge routes — delete cleans R2", () => {
  it("DELETE → 200, row gone, R2 object gone", async () => {
    await seedUser(1, "owner")
    await seedUser(2, "lead")
    await seedProject(PROJECT, 1)
    await grant(PROJECT, 2, ROLE.PROJECT_LEAD)
    const jwt = await jwtFor("lead")
    stubIndexingFetch()
    const bucket = new FakeBucket()

    const uploadRes = await uploadDoc(PROJECT, jwt, new TextEncoder().encode("# x\ny"), "a.md", bucket)
    const { doc } = (await uploadRes.json()) as { doc: { id: string; r2Key: string } }

    const deleteRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}`,
      { method: "DELETE", headers: authHeader(jwt) },
      testEnvWith(bucket),
    )
    expect(deleteRes.status).toBe(200)

    const row = await env.AQUILLA_PG.prepare("SELECT id FROM knowledge_docs WHERE id = ?")
      .bind(doc.id)
      .first()
    expect(row).toBeNull()
    expect(await bucket.get(doc.r2Key)).toBeNull()
  })
})

describe("knowledge routes — reindex", () => {
  it("POST reindex → 202, index_status returns to ready after the stubbed fetch resolves", async () => {
    await seedUser(1, "owner")
    await seedUser(2, "lead")
    await seedProject(PROJECT, 1)
    await grant(PROJECT, 2, ROLE.PROJECT_LEAD)
    const jwt = await jwtFor("lead")
    stubIndexingFetch()
    const bucket = new FakeBucket()

    const uploadRes = await uploadDoc(
      PROJECT,
      jwt,
      new TextEncoder().encode("# x\ny"),
      "a.md",
      bucket,
      { OPENROUTER_API_KEY: "k" },
    )
    const { doc } = (await uploadRes.json()) as { doc: { id: string } }

    const reindexRes = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}/reindex`,
      { method: "POST", headers: authHeader(jwt) },
      testEnvWith(bucket, { OPENROUTER_API_KEY: "k" }),
    )
    expect(reindexRes.status).toBe(202)

    await vi.waitFor(async () => {
      const row = await env.AQUILLA_PG.prepare("SELECT index_status FROM knowledge_docs WHERE id = ?")
        .bind(doc.id)
        .first<{ index_status: string }>()
      expect(row?.index_status).toBe("ready")
    })
  })

  // AQU-2002: "re-index is idempotent". The claim is the UPDATE itself, so a
  // second request for a job already in flight starts no duplicate and — this
  // is the part that bit — does not reset the staleness clock out from under
  // the running job.
  it("a reindex while a job is already in flight is a no-op, not a second job", async () => {
    await seedUser(1, "owner")
    await seedProject(PROJECT, 1)
    const jwt = await jwtFor("owner")
    stubIndexingFetch()
    const bucket = new FakeBucket()

    const uploadRes = await uploadDoc(
      PROJECT, jwt, new TextEncoder().encode("# x\ny"), "a.md", bucket, { OPENROUTER_API_KEY: "k" },
    )
    const { doc } = (await uploadRes.json()) as { doc: { id: string } }
    // Let the upload's own job finish first, or its terminal write lands after
    // the staging below and the row is no longer a live job (AQU-2063 gave the
    // job an entitlement check, which made that race visible).
    await vi.waitFor(async () => {
      const row = await env.AQUILLA_PG.prepare("SELECT index_status FROM knowledge_docs WHERE id = ?")
        .bind(doc.id)
        .first<{ index_status: string }>()
      expect(row?.index_status).toBe("ready")
    })

    // Where a live job leaves the row: pending, written just now.
    await env.AQUILLA_PG.prepare(
      `UPDATE knowledge_docs SET index_status = 'pending', updated_at = now() WHERE id = ?`,
    ).bind(doc.id).run()
    const before = await env.AQUILLA_PG.prepare(
      "SELECT updated_at FROM knowledge_docs WHERE id = ?",
    ).bind(doc.id).first<{ updated_at: string }>()

    const res = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}/reindex`,
      { method: "POST", headers: authHeader(jwt) },
      testEnvWith(bucket, { OPENROUTER_API_KEY: "k" }),
    )

    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ ok: true, alreadyIndexing: true })
    const after = await env.AQUILLA_PG.prepare(
      "SELECT index_status, updated_at FROM knowledge_docs WHERE id = ?",
    ).bind(doc.id).first<{ index_status: string; updated_at: string }>()
    expect(after?.index_status).toBe("pending")
    // (PGlite hands back a Date where the live shim hands back a string.)
    expect(String(after?.updated_at)).toBe(String(before?.updated_at))
  })

  it("retrying a doc clears the reason the last run left behind (AQU-2002)", async () => {
    await seedUser(1, "owner")
    await seedProject(PROJECT, 1)
    const jwt = await jwtFor("owner")
    stubIndexingFetch()
    const bucket = new FakeBucket()

    const uploadRes = await uploadDoc(
      PROJECT, jwt, new TextEncoder().encode("# x\ny"), "a.md", bucket, { OPENROUTER_API_KEY: "k" },
    )
    const { doc } = (await uploadRes.json()) as { doc: { id: string } }
    await env.AQUILLA_PG.prepare(
      `UPDATE knowledge_docs
          SET index_status = 'ready', index_error = 'The summarizing model returned HTTP 402.'
        WHERE id = ?`,
    ).bind(doc.id).run()

    const res = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}/reindex`,
      { method: "POST", headers: authHeader(jwt) },
      testEnvWith(bucket, { OPENROUTER_API_KEY: "k" }),
    )
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ ok: true })

    await vi.waitFor(async () => {
      const row = await env.AQUILLA_PG.prepare(
        "SELECT index_status, index_error FROM knowledge_docs WHERE id = ?",
      ).bind(doc.id).first<{ index_status: string; index_error: string | null }>()
      expect(row?.index_status).toBe("ready")
      expect(row?.index_error).toBeNull()
    })
  })
})

// AQU-2051: indexing moved off the request's ~30 s `waitUntil` budget onto a
// per-document Durable Object. The route's job is now only the handoff, and
// these guard the two halves of that contract: with the binding present it
// hands off exactly once and runs no in-request job (which would race the alarm
// and pay for every summary twice), and the response the client sees is the
// same `pending` row at the same speed as before. The suites above cover the
// other half — they run with no binding, so each one proves the `waitUntil`
// fallback still indexes end to end.
describe("knowledge routes — indexing handoff (AQU-2051)", () => {
  /** A KNOWLEDGE_INDEX_DRIVER namespace that records the jobs posted to it. */
  function fakeDriver() {
    const names: string[] = []
    const jobs: unknown[] = []
    return {
      names,
      jobs,
      namespace: {
        idFromName(name: string) {
          names.push(name)
          return { name }
        },
        get() {
          return {
            async fetch(_url: string, init: RequestInit) {
              jobs.push(JSON.parse(String(init.body)))
              return new Response(null, { status: 202 })
            },
          }
        },
      },
    }
  }

  it("upload hands the doc to the driver once and leaves the row pending", async () => {
    await seedUser(1, "owner")
    await seedProject(PROJECT, 1)
    const jwt = await jwtFor("owner")
    stubIndexingFetch()
    const bucket = new FakeBucket()
    const driver = fakeDriver()

    const res = await uploadDoc(PROJECT, jwt, new TextEncoder().encode("# x\ny"), "a.md", bucket, {
      OPENROUTER_API_KEY: "k",
      KNOWLEDGE_INDEX_DRIVER: driver.namespace,
    })
    expect(res.status).toBe(201)
    const { doc } = (await res.json()) as { doc: { id: string; indexStatus: string } }
    expect(doc.indexStatus).toBe("pending")

    expect(driver.jobs).toEqual([{ docId: doc.id }])
    // One object per document is what makes "one job per document" true.
    expect(driver.names).toEqual([doc.id])

    // The row stays where the handoff left it: nothing indexed in-request.
    const row = await env.AQUILLA_PG.prepare("SELECT index_status FROM knowledge_docs WHERE id = ?")
      .bind(doc.id)
      .first<{ index_status: string }>()
    expect(row?.index_status).toBe("pending")
  })

  it("reindex hands off once, and a reindex of a live job hands off not at all", async () => {
    await seedUser(1, "owner")
    await seedProject(PROJECT, 1)
    const jwt = await jwtFor("owner")
    stubIndexingFetch()
    const bucket = new FakeBucket()
    const driver = fakeDriver()
    const driverEnv = { OPENROUTER_API_KEY: "k", KNOWLEDGE_INDEX_DRIVER: driver.namespace }

    const uploadRes = await uploadDoc(
      PROJECT, jwt, new TextEncoder().encode("# x\ny"), "a.md", bucket, driverEnv,
    )
    const { doc } = (await uploadRes.json()) as { doc: { id: string } }
    expect(driver.jobs).toHaveLength(1)

    // Terminal, so the retry's claim succeeds.
    await env.AQUILLA_PG.prepare(`UPDATE knowledge_docs SET index_status = 'ready' WHERE id = ?`)
      .bind(doc.id)
      .run()
    const retry = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}/reindex`,
      { method: "POST", headers: authHeader(jwt) },
      testEnvWith(bucket, driverEnv),
    )
    expect(retry.status).toBe(202)
    expect(await retry.json()).toEqual({ ok: true })
    expect(driver.jobs).toEqual([{ docId: doc.id }, { docId: doc.id }])

    // The row-level debounce still holds with the driver in place: a second
    // request for a job already in flight never reaches an object at all.
    const second = await app.request(
      `/api/v2/projects/${PROJECT}/knowledge/${doc.id}/reindex`,
      { method: "POST", headers: authHeader(jwt) },
      testEnvWith(bucket, driverEnv),
    )
    expect(await second.json()).toEqual({ ok: true, alreadyIndexing: true })
    expect(driver.jobs).toHaveLength(2)
  })

  it("a refused handshake starts no in-request job — the alarm may already be armed", async () => {
    await seedUser(1, "owner")
    await seedProject(PROJECT, 1)
    const jwt = await jwtFor("owner")
    stubIndexingFetch()
    const bucket = new FakeBucket()

    const namespace = {
      idFromName: (name: string) => ({ name }),
      get: () => ({
        fetch: async () => {
          throw new Error("stub unreachable")
        },
      }),
    }

    const res = await uploadDoc(PROJECT, jwt, new TextEncoder().encode("# x\ny"), "a.md", bucket, {
      OPENROUTER_API_KEY: "k",
      KNOWLEDGE_INDEX_DRIVER: namespace,
    })
    expect(res.status).toBe(201)
    const { doc } = (await res.json()) as { doc: { id: string } }

    // Stays pending for the read-side staleness window to surface a retry,
    // rather than being double-indexed by a local fallback.
    const row = await env.AQUILLA_PG.prepare("SELECT index_status FROM knowledge_docs WHERE id = ?")
      .bind(doc.id)
      .first<{ index_status: string }>()
    expect(row?.index_status).toBe("pending")
  })
})
