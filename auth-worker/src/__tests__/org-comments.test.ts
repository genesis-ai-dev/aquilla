import { env } from "cloudflare:test"
import { beforeEach, expect, it } from "vitest"
import app from "../index"
import { authHeader, jwtFor } from "./helpers/db"
import { seedAccessFixture } from "./helpers/access-fixture"

beforeEach(seedAccessFixture)

async function read(user: string, query = "") {
  return app.request("/api/v2/orgs/1/comments" + query, { headers: authHeader(await jwtFor(user)) }, env)
}

it("checks the org floor, excludes foreign and archived projects, and reports frozen ones", async () => {
  await env.AQUILLA_PG.prepare("UPDATE projects SET is_active = false WHERE id = 'p2'").run()
  await env.AQUILLA_PG.prepare(
    "INSERT INTO comments (project_id, comment_id, scope_kind, body, author_id, created_at, updated_at) SELECT id, 'same', 'project', id, '1', 1, 1 FROM projects",
  ).run()
  expect((await read("external")).status).toBe(403)
  expect((await read("org_lead")).status).toBe(403)
  expect((await read("maintainer", "?cursor=bad")).status).toBe(400)
  const response = await read("maintainer")
  expect(response.status).toBe(200)
  const body = await response.json() as { comments: { projectId: string }[]; failedProjects: string[] }
  expect(body.comments.map(c => c.projectId)).toEqual(["p1", "p3"])
  expect(body.failedProjects).toHaveLength(1)
})

it("rechecks permissions at the page boundary", async () => {
  await env.AQUILLA_PG.prepare(
    "INSERT INTO comments (project_id, comment_id, scope_kind, body, author_id, created_at, updated_at) SELECT 'p1', n::text, 'project', '', '1', 1, 1 FROM generate_series(1,201) n",
  ).run()
  const first = await (await read("maintainer")).json() as { comments: unknown[]; nextCursor: string }
  expect(first.comments).toHaveLength(200)
  const query = "?" + new URLSearchParams({ cursor: first.nextCursor })
  expect(await (await read("maintainer", query)).json()).toMatchObject({ comments: [expect.anything()], nextCursor: null })
  await env.AQUILLA_PG.prepare("UPDATE org_members SET role_level = 100 WHERE user_id = 2 AND org_id = 1").run()
  expect((await read("maintainer", query)).status).toBe(403)
})

it("returns every comment field across page boundaries, including virtual verse references", async () => {
  const db = env.AQUILLA_PG
  const key = "org-comments-fixture/p2/book/revision-1"
  await db.prepare(`INSERT INTO files (id, project_id, name, event_id, source_virtual, head_revision_n)
    VALUES ('book','p2','Genesis','event',true,1)`).run()
  await db.prepare(`INSERT INTO file_revisions (project_id, file_id, revision_n, artifact_sha256,
    filter_stamp, options_hash, manifest_r2_key, unit_count, origin, event_id, author, created_at)
    VALUES ('p2','book',1,'hash','usfm','opts',?,1,'import','event','1',1)`).bind(key).run()
  await env.SNAPSHOTS!.put(key, JSON.stringify({ units: [
    { cellId: "verse", text: "Beginning", canonicalRef: "GEN 1:1", sequenceIndex: 0, eventId: "event" },
  ] }))
  await db.prepare(`INSERT INTO comments (project_id, comment_id, scope_kind, body, author_id,
    author_label, created_at, updated_at, resolved, deleted_at, created_for_translated)
    SELECT p.id, lpad(n::text, 3, '0'), 'project', p.id || '-' || n, '1', 'Author', 1, 2, 1, 3, 'draft'
    FROM projects p CROSS JOIN generate_series(1,210) n`).run()
  await db.prepare(`UPDATE comments SET scope_kind='cell', file_id='book', cell_id='verse',
    parent_comment_id='001' WHERE project_id='p2' AND comment_id='010'`).run()

  const expected = ["p1", "p2", "p3"].flatMap(projectId => Array.from({ length: 210 }, (_, i) => {
    const commentId = String(i + 1).padStart(3, "0")
    const isVerse = projectId === "p2" && commentId === "010"
    return {
      projectId, commentId, scopeKind: isVerse ? "cell" : "project", body: projectId + "-" + (i + 1),
      authorId: "1", authorLabel: "Author", createdAt: 1, updatedAt: 2, resolved: true,
      deletedAt: 3, createdForTranslated: "draft", fileId: isVerse ? "book" : null,
      cellId: isVerse ? "verse" : null, cellRef: isVerse ? "GEN 1:1" : null,
      parentCommentId: isVerse ? "001" : null,
    }
  }))
  const comments: unknown[] = []
  let query = ""
  for (const size of [200, 200, 200, 30]) {
    const response = await read("maintainer", query)
    expect(response.status).toBe(200)
    const page = await response.json() as { comments: unknown[]; nextCursor: string | null }
    expect(page.comments).toHaveLength(size)
    comments.push(...page.comments)
    if (size === 30) expect(page.nextCursor).toBeNull()
    else expect(page.nextCursor).toBeTruthy()
    query = "?" + new URLSearchParams({ cursor: page.nextCursor ?? "" })
  }
  expect(comments).toEqual(expected)
})
