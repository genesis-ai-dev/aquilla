// Tests for the Agent API effective-prompt preview (AQU-1230).
//
//   GET /api/v1/external/projects/:projectId/cells/:cellId/prompt-preview
//
// The acceptance criteria this suite encodes:
//   1. an agent gets the assembled prompt AND labeled parts for a cell
//   2. a term added through the terminology path then appears in that cell's
//      preview (observable cause→effect) — and only when the cell's source
//      actually bears it (AQU-2209)
//   3. an example added to the project's validated corpus appears in previews
//      for similar cells
//   4. the preview MATCHES what the copilot actually sends — asserted by
//      building the same prompt with the SAME shared builder the editor calls
//      (src/lib/completion/prompt-build.ts) and comparing byte-for-byte
//   5. a wrong-project PAT gets 403
//
// Credential seeding mirrors external-reads.test.ts: real `api_credentials`
// rows minted through db/shared/api-credentials.

import { describe, it, expect, beforeEach } from "vitest"
import { handleExternalReadRequest } from "../external/read-routes"
import { mintApiToken } from "../../../db/shared/api-credentials"
import { loadTranslationInstructions } from "../../../db/shared/load-translation-instructions"
import { knowledgeBlock } from "../../../db/shared/prompt-blocks"
import { instructionsPromptBlock } from "../../../db/shared/translation-instructions"
import { makeTestDb, type TestDb } from "./helpers/pg-test-db"
import { buildPrompt, DEFAULT_SYSTEM_PROMPT, type ChatMessage } from "../../../src/lib/completion/prompt-build"
import { compileConceptsToRulesCore } from "../../../src/lib/terminology/compile-core"

const SECRET = "test-secret"
const CRED_A = "00000000-0000-0000-0000-0000000000a1"
const CRED_B = "00000000-0000-0000-0000-0000000000b1"

interface PreviewBody {
  projectId: string
  fileId: string
  cellId: string
  targetLang: string
  laneId?: string
  sourceLanguage: string
  targetLanguage: string
  sourceText: string
  messages: ChatMessage[]
  parts: {
    base: string
    instructions: string
    checks: string
    terminology: string
    knowledge: string
    injectedTerms: {
      conceptId: string
      sourceTerm: string
      approvedRenderings: string[]
      forbiddenRenderings: string[]
    }[]
    examples: { cellId?: string; source: string; target: string }[]
    precedingContext: { source: string; target: string }[]
    /** Deprecated AQU-2342 aliases, kept for one release. */
    brief: string
    rules: string
    styleRules: string
  }
  generation: {
    provider: string
    model: string
    temperature: number | null
    maxTokens: number | null
    exampleFormat: string
    topK: number
  }
  retrieval: {
    primitive: string
    topK: number
    corpusSize: number
    upstreamProjectId: string | null
    retrievedCount: number
  }
  warnings: { code: string; message: string }[]
}

async function seedCredential(
  testDb: TestDb,
  opts: { id: string; userId: number; projectId: string | null },
): Promise<string> {
  const { token, tokenHash, tokenPrefix } = await mintApiToken()
  await testDb.pg.query(
    `INSERT INTO api_credentials (id, user_id, name, token_prefix, token_hash, mode, org_id, project_id)
     VALUES ($1, $2, 'test', $3, $4, 'act', NULL, $5)`,
    [opts.id, String(opts.userId), tokenPrefix, tokenHash, opts.projectId],
  )
  return token
}

function env(testDb: TestDb) {
  return { AQUILLA_PG: testDb.db, SYNC_SECRET_KEY: SECRET }
}

function req(path: string, token?: string): Request {
  const headers: Record<string, string> = {}
  if (token !== undefined) headers["Authorization"] = `Bearer ${token}`
  return new Request(`https://worker${path}`, { headers })
}

/** Insert a paired source/target cell. `validated` marks the target approved. */
async function insertCell(
  testDb: TestDb,
  opts: {
    projectId?: string
    fileId?: string
    cellId: string
    seq: number
    source: string
    target?: string
    validated?: boolean
    medium?: string | null
    transcription?: string | null
  },
) {
  const projectId = opts.projectId ?? "proj-a"
  const fileId = opts.fileId ?? "file-x"
  await testDb.pg.query(
    `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, last_edit_at, word_count, sequence_index, medium, transcription)
     VALUES ($1, $2, $3, 'source', $4, $5, 1000, 1, $6, $7, $8)`,
    [
      projectId,
      fileId,
      opts.cellId,
      opts.source,
      `evt-s-${opts.cellId}`,
      opts.seq,
      opts.medium ?? null,
      opts.transcription ?? null,
    ],
  )
  if (opts.target !== undefined) {
    await testDb.pg.query(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, last_edit_at, word_count, sequence_index, validated)
       VALUES ($1, $2, $3, 'target', $4, $5, 2000, 1, $6, $7)`,
      [
        projectId,
        fileId,
        opts.cellId,
        opts.target,
        `evt-t-${opts.cellId}`,
        opts.seq,
        opts.validated ? 1 : 0,
      ],
    )
  }
}

async function putSettings(testDb: TestDb, projectId: string, settings: object) {
  await testDb.pg.query(
    `INSERT INTO project_settings (project_id, settings, version) VALUES ($1, $2, 1)
     ON CONFLICT (project_id) DO UPDATE SET settings = EXCLUDED.settings`,
    [projectId, JSON.stringify(settings)],
  )
}

async function seedBase(testDb: TestDb) {
  await testDb.pg.query(
    `INSERT INTO users (id, username, email, password_hash) VALUES (1, 'owner', 'o@x.com', 'h')`,
  )
  await testDb.pg.query(
    `INSERT INTO users (id, username, email, password_hash) VALUES (2, 'member', 'm@x.com', 'h')`,
  )
  await testDb.pg.query(
    `INSERT INTO organizations (id, name, owner_user_id) VALUES (10, 'Org A', 1)`,
  )
  await testDb.pg.query(
    `INSERT INTO projects (id, name, org_id, created_by) VALUES ('proj-a', 'Project A', 10, 1)`,
  )
  await testDb.pg.query(
    `INSERT INTO projects (id, name, org_id, created_by) VALUES ('proj-b', 'Project B', 10, 1)`,
  )
  await testDb.pg.query(
    `INSERT INTO project_members (project_id, user_id, role_level) VALUES ('proj-a', 2, 400)`,
  )
  await testDb.pg.query(
    `INSERT INTO project_members (project_id, user_id, role_level) VALUES ('proj-b', 2, 400)`,
  )
  await testDb.pg.query(
    `INSERT INTO files (id, project_id, name, event_id) VALUES ('file-x', 'proj-a', 'Genesis', 'evt-file-1')`,
  )
  await putSettings(testDb, "proj-a", {
    sourceLanguage: "English",
    targetLanguage: "French",
  })
  // Languages live on the lane row. Settings keys above are ignored (AQU-1595).
  await testDb.pg.query(
    `INSERT INTO lanes (id, project_id, role, language, legacy_tag, position) VALUES
       ('srclane1', 'proj-a', 'source', 'English', NULL, 0),
       ('deflane1', 'proj-a', 'target', 'French', '', 1)`,
  )
}

async function preview(
  testDb: TestDb,
  token: string,
  cellId = "cell-live",
  qs = "",
): Promise<{ status: number; body: PreviewBody }> {
  const query = qs.includes("targetLang=")
    ? qs
    : `${qs}${qs.includes("?") ? "&" : "?"}targetLang=deflane1`
  const res = await handleExternalReadRequest(
    req(`/api/v1/external/projects/proj-a/cells/${cellId}/prompt-preview${query}`, token),
    env(testDb),
  )
  expect(res).not.toBeNull()
  return { status: res!.status, body: (await res!.json()) as PreviewBody }
}

describe("external prompt preview", () => {
  let testDb: TestDb
  let token: string

  beforeEach(async () => {
    testDb = await makeTestDb()
    await seedBase(testDb)
    token = await seedCredential(testDb, { id: CRED_A, userId: 2, projectId: "proj-a" })
  })

  describe("assembly", () => {
    beforeEach(async () => {
      await insertCell(testDb, { cellId: "cell-live", seq: 3, source: "God saw the light" })
    })

    it("returns the assembled messages and the labeled parts", async () => {
      const { status, body } = await preview(testDb, token)
      expect(status).toBe(200)
      expect(body.cellId).toBe("cell-live")
      expect(body.fileId).toBe("file-x")
      expect(body.sourceText).toBe("God saw the light")
      expect(body.sourceLanguage).toBe("English")
      expect(body.targetLanguage).toBe("French")

      expect(body.messages).toHaveLength(2)
      expect(body.messages[0].role).toBe("system")
      expect(body.messages[1].role).toBe("user")
      // Language placeholders are substituted, not echoed.
      expect(body.messages[0].content).not.toContain("{targetLanguage}")
      expect(body.messages[0].content).toContain("French")
      // The final line is always the live source.
      expect(body.messages[1].content.endsWith("Source: God saw the light\nTranslation:")).toBe(true)

      // Parts are labeled and, with nothing configured, empty rather than absent.
      expect(body.parts.base).toContain("English")
      expect(body.parts.instructions).toBe("")
      expect(body.parts.checks).toBe("")
      expect(body.parts.terminology).toBe("")
      expect(body.parts.injectedTerms).toEqual([])
      expect(body.retrieval.primitive).toBe("branching-search")
    })

    // AQU-2259: the team's drafting settings are where the SPA saves them now.
    it("reads the team's drafting settings over the older nested copy", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        completionSettings: { model: "old-model", top_k: 3, fewShotExampleFormat: "source-and-target" },
        draftingSettings: {
          provider: "custom",
          model: "team-model",
          temperature: 0.6,
          top_k: 7,
          fewShotExampleFormat: "target-only",
        },
      })
      const { body } = await preview(testDb, token)
      expect(body.generation).toMatchObject({
        provider: "custom",
        model: "team-model",
        temperature: 0.6,
        exampleFormat: "target-only",
        topK: 7,
      })
    })

    it("reports the project's generation configuration", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        completionSettings: {
          provider: "frontier",
          model: "some-model",
          temperature: 0.4,
          maxTokens: 2048,
          top_k: 3,
          fewShotExampleFormat: "target-only",
        },
      })
      const { body } = await preview(testDb, token)
      expect(body.generation).toMatchObject({
        provider: "frontier",
        model: "some-model",
        temperature: 0.4,
        maxTokens: 2048,
        exampleFormat: "target-only",
        topK: 3,
      })
      expect(body.retrieval.topK).toBe(3)
    })

    // AQU-2342: the role text is fixed; the project's guidance is the ONE
    // instructions block, exactly as the editor assembles it.
    it("injects the stored instructions once, right after the fixed role text", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        translationInstructions: "Aimed at oral communities in {targetLanguage}.",
        systemPrompt: "LEGACY PROMPT",
        translationBrief: { l1Summary: "LEGACY BRIEF" },
      })
      const { body } = await preview(testDb, token)
      const sys = body.messages[0].content
      expect(body.parts.base).toContain("You are a translation assistant completing a project that translates from English into French.")
      expect(body.parts.instructions).toBe("Project instructions (follow these):\nAimed at oral communities in French.")
      expect(sys.startsWith(`${body.parts.base}\n\n${body.parts.instructions}`)).toBe(true)
      expect(sys).not.toContain("LEGACY")
    })

    it("migrates the legacy prompt and brief into the block when no instructions are stored", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        completionSettings: { systemPrompt: "Translate tersely." },
        translationBrief: { l1Summary: "Aimed at oral communities." },
      })
      const { body } = await preview(testDb, token)
      expect(body.parts.base).not.toContain("tersely")
      expect(body.parts.instructions).toBe(
        "Project instructions (follow these):\nAimed at oral communities.\n\nTranslate tersely.",
      )
      expect(body.messages[0].content.split("Translate tersely.").length - 1).toBe(1)
    })

    // AQU-2422: the preview must not resolve a `systemPrompt` from a source
    // the real draft call cannot see. It used to decide the top-level/nested
    // fallback itself and hand `loadTranslationInstructions` a pre-chewed
    // blob; the live drafting paths pass the blob raw, so the two could
    // disagree. Both now go through `legacySystemPromptSetting` inside the
    // loader — this pins the preview side of that (the draft side is pinned in
    // auth-worker/src/__tests__/project-settings-drafting.test.ts).
    it("resolves the same instructions as the draft path for a nested-only prompt", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        completionSettings: { systemPrompt: "Keep divine names as in the 1999 Bible." },
      })
      // Exactly what POST /api/v1/ai/agent/internal/draft-cells loads.
      const draft = await loadTranslationInstructions(testDb.db, "proj-a")
      expect(draft.stored).toBe(false)
      expect(draft.text).toBe("Keep divine names as in the 1999 Bible.")

      const { body } = await preview(testDb, token)
      expect(body.parts.instructions).toBe(instructionsPromptBlock(draft.text))
      expect(body.messages[0].content).toContain("Keep divine names as in the 1999 Bible.")
    })

    // AQU-2404: the role text is fixed, so a stored `systemPrompt` changes no
    // prompt. Showing the default `parts.base` is correct; showing it SILENTLY
    // is the bug — the preview is what proves a setting landed.
    it("warns that a stored systemPrompt reaches no prompt once instructions are stored", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        translationInstructions: "Aimed at oral communities.",
        systemPrompt: `${DEFAULT_SYSTEM_PROMPT}\nNever transliterate divine names.`,
      })
      const { body } = await preview(testDb, token)
      expect(body.parts.base).not.toContain("transliterate")
      expect(body.messages[0].content).not.toContain("transliterate")
      const warning = body.warnings.find((w) => w.code === "system_prompt_ignored")
      expect(warning).toBeDefined()
      expect(warning?.message).toContain("translationInstructions")
    })

    it("warns that a legacy systemPrompt was migrated into the instructions block", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        systemPrompt: `${DEFAULT_SYSTEM_PROMPT}\nNever transliterate divine names.`,
      })
      const { body } = await preview(testDb, token)
      expect(body.parts.base).not.toContain("transliterate")
      expect(body.parts.instructions).toContain("Never transliterate divine names.")
      expect(body.warnings.map((w) => w.code)).toContain("system_prompt_in_instructions")
      expect(body.warnings.map((w) => w.code)).not.toContain("system_prompt_ignored")
    })

    it("stays quiet when the stored prompt is only the default template", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        translationInstructions: "Aimed at oral communities.",
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
      })
      const { body } = await preview(testDb, token)
      expect(body.warnings.map((w) => w.code)).not.toContain("system_prompt_ignored")
      expect(body.warnings.map((w) => w.code)).not.toContain("system_prompt_in_instructions")
    })

    it("migrates the agent's legacy project brief exactly as the server paths do", async () => {
      await putSettings(testDb, "proj-a", { sourceLanguage: "English", targetLanguage: "French" })
      await testDb.pg.query(
        `INSERT INTO project_briefs (project_id, content, updated_by, version, updated_at)
         VALUES ('proj-a', 'Keep divine names as in the 1999 Bible.', NULL, 1, now())`,
      )
      const { body } = await preview(testDb, token)
      expect(body.parts.instructions).toBe(
        "Project instructions (follow these):\nKeep divine names as in the 1999 Bible.",
      )
    })

    // AQU-2022
    it("shows a matching document's passage exactly where the draft prompt carries it, only with the setting on", async () => {
      await testDb.pg.query(
        `INSERT INTO knowledge_docs (id, project_id, name, size_bytes, sha256, r2_key, extracted_text, created_by)
         VALUES ('13131313-1313-1313-1313-131313131313', 'proj-a', 'guide.md', 1, 'x', 'k', 'Render light as lumière.', 'u')`,
      )
      const off = (await preview(testDb, token)).body
      expect(off.parts.knowledge).toBe("")

      await putSettings(testDb, "proj-a", { knowledgeBaseEnabled: true })
      const on = (await preview(testDb, token)).body
      expect(on.parts.knowledge).toBe(knowledgeBlock([{ docName: "guide.md", snippet: "Render light as lumière." }]))
      expect(on.messages).toEqual(
        buildPrompt({
          sourceLanguage: "English",
          targetLanguage: "French",
          sourceText: "God saw the light",
          examples: [],
          knowledge: [{ docName: "guide.md", snippet: "Render light as lumière." }],
        }),
      )
      expect(on.messages[0].content.replace(`\n\n${on.parts.knowledge}`, "")).toBe(off.messages[0].content)
    })

    it("404s a cell with no source row in this project", async () => {
      const { status, body } = await preview(testDb, token, "nope")
      expect(status).toBe(404)
      expect((body as unknown as { error: { code: string } }).error.code).toBe("not_found")
    })

    it("shows no trailing bare marker in the previewed source (AQU-1465)", async () => {
      await insertCell(testDb, { cellId: "cell-p", seq: 10, source: "First verse.\n\\p" })
      const { body } = await preview(testDb, token, "cell-p")
      expect(body.sourceText).toBe("First verse.")
      expect(body.messages[1].content.endsWith("Source: First verse.\nTranslation:")).toBe(true)
      expect(body.messages.map((m) => m.content).join("\n")).not.toContain("\\p")
    })

    it("warns when the cell has no effective source text", async () => {
      // A media section whose ASR has not run: `value` is the import filename,
      // so there is no source text and the copilot refuses to draft it.
      await insertCell(testDb, {
        cellId: "cell-media",
        seq: 9,
        source: "recording-04.mp3",
        medium: "media",
        transcription: null,
      })
      const { body } = await preview(testDb, token, "cell-media")
      expect(body.sourceText).toBe("")
      expect(body.warnings.map((w) => w.code)).toContain("empty_source")
    })
  })

  describe("style rules (AQU-2195)", () => {
    beforeEach(async () => {
      await insertCell(testDb, { cellId: "cell-live", seq: 3, source: "God saw the light" })
    })

    async function styleRule(id: string, status: string, instruction: string, enabled = true) {
      await testDb.pg.query(
        `INSERT INTO style_rules (id, project_id, instruction, status, enabled) VALUES ($1, 'proj-a', $2, $3, $4)`,
        [id, instruction, status, enabled],
      )
    }

    it("shows approved, enabled rules and never proposed, rejected or disabled ones", async () => {
      await styleRule("sr-1", "approved", "Use short sentences.")
      await styleRule("sr-2", "proposed", "PROPOSED-ONLY wording.")
      await styleRule("sr-3", "rejected", "REJECTED-ONLY wording.")
      await styleRule("sr-4", "approved", "DISABLED wording.", false)

      const { body } = await preview(testDb, token)
      expect(body.parts.checks).toBe(
        "Checks (verified automatically after drafting — the draft must pass each one):\n- Use short sentences.",
      )
      const system = body.messages[0].content
      expect(system).toContain("Use short sentences.")
      expect(system).not.toContain("PROPOSED-ONLY")
      expect(system).not.toContain("REJECTED-ONLY")
      expect(system).not.toContain("DISABLED wording")
    })

    it("keeps the pre-AQU-2342 part names as deprecated aliases for one release", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        translationInstructions: "Plain register.",
        rules: [{ id: "r1", enabled: true, scope: "project", check: { type: "target-forbids", targetPattern: "thingy" } }],
      })
      await styleRule("sr-1", "approved", "Use short sentences.")
      const { body } = await preview(testDb, token)
      expect(body.parts.brief).toBe(body.parts.instructions)
      expect(body.parts.styleRules).toContain("- Use short sentences.")
      expect(body.parts.styleRules).not.toContain("thingy")
      expect(body.parts.rules).toContain("thingy")
      expect(body.parts.rules).not.toContain("Use short sentences.")
      expect(body.parts.checks).toContain("- Use short sentences.")
    })

    it("leaves the block empty when the project has no style rules", async () => {
      const { body } = await preview(testDb, token)
      expect(body.parts.checks).toBe("")
    })
  })

  describe("terminology cause→effect", () => {
    beforeEach(async () => {
      await insertCell(testDb, { cellId: "cell-live", seq: 3, source: "the covenant endures" })
    })

    it("a term added via the terminology path appears in the preview", async () => {
      const before = await preview(testDb, token)
      expect(before.body.parts.terminology).toBe("")
      expect(before.body.parts.injectedTerms).toEqual([])

      await testDb.pg.query(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
         VALUES ('c1', 'proj-a', 'covenant', $1, 'active', 0, 1, 1)`,
        [JSON.stringify([{ rendering: "alliance", status: "preferred" }])],
      )

      const after = await preview(testDb, token)
      expect(after.body.parts.terminology).toContain("covenant")
      expect(after.body.parts.terminology).toContain("alliance")
      expect(after.body.messages[0].content).toContain("alliance")
      expect(after.body.parts.injectedTerms).toEqual([
        {
          conceptId: "c1",
          sourceTerm: "covenant",
          approvedRenderings: ["alliance"],
          forbiddenRenderings: [],
        },
      ])
    })

    it("a forbidden rendering becomes a 'do NOT use' line", async () => {
      await testDb.pg.query(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
         VALUES ('c2', 'proj-a', 'covenant', $1, 'active', 0, 1, 1)`,
        [JSON.stringify([{ rendering: "contrat", status: "forbidden" }])],
      )
      const { body } = await preview(testDb, token)
      expect(body.parts.terminology).toContain("Do NOT use")
      expect(body.parts.terminology).toContain("contrat")
    })

    it("a draft concept injects nothing (only active concepts compile)", async () => {
      await testDb.pg.query(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
         VALUES ('c3', 'proj-a', 'covenant', $1, 'draft', 0, 1, 1)`,
        [JSON.stringify([{ rendering: "alliance", status: "preferred" }])],
      )
      const { body } = await preview(testDb, token)
      expect(body.parts.terminology).toBe("")
      expect(body.parts.injectedTerms).toEqual([])
    })

    it("a deleted concept stops injecting", async () => {
      await testDb.pg.query(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at, deleted_at)
         VALUES ('c4', 'proj-a', 'covenant', $1, 'active', 0, 1, 1, 5)`,
        [JSON.stringify([{ rendering: "alliance", status: "preferred" }])],
      )
      const { body } = await preview(testDb, token)
      expect(body.parts.terminology).toBe("")
    })

    // AQU-1721: the editor compiles subscribed termbases ahead of the project's
    // own concepts (useRules), so a preview without them would not match the
    // real call. These run the same gate the editor's read (route #8) and
    // autopilot apply.
    async function insertConcept(id: string, projectId: string, status: string, rendering: string, createdAt = 1) {
      await testDb.pg.query(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
         VALUES ($1, $2, 'covenant', $3, $4, 0, $5, $5)`,
        [id, projectId, JSON.stringify([{ rendering, status: "preferred" }]), status, createdAt],
      )
    }
    async function subscribe(termbaseProjectId: string, priority: number) {
      await testDb.pg.query(
        `INSERT INTO project_termbase_subscriptions (project_id, termbase_project_id, priority) VALUES ('proj-a', $1, $2)`,
        [termbaseProjectId, priority],
      )
    }

    it("compiles a subscribed termbase's active concepts ahead of the project's own (AQU-1721)", async () => {
      await testDb.pg.query(`UPDATE projects SET org_published_termbase = TRUE WHERE id = 'proj-b'`)
      await subscribe("proj-b", 0)
      await insertConcept("up-later", "proj-b", "active", "pacte", 2)
      await insertConcept("up-first", "proj-b", "active", "accord", 1)
      await insertConcept("up-draft", "proj-b", "draft", "contrat")
      await insertConcept("own", "proj-a", "active", "alliance")

      const { body } = await preview(testDb, token)
      // Subscribed first, each termbase oldest first; a draft compiles to nothing.
      expect(body.parts.injectedTerms.map((t) => t.conceptId)).toEqual(["up-first", "up-later", "own"])
      expect(body.parts.terminology).toContain("accord")
      expect(body.parts.terminology).toContain("alliance")
      expect(body.parts.terminology).not.toContain("contrat")
    })

    it("leaves out an unpublished, trashed, deleted or other-org termbase (AQU-1721)", async () => {
      await testDb.pg.query(`INSERT INTO organizations (id, name, owner_user_id) VALUES (20, 'Org B', 1)`)
      await testDb.pg.query(
        `INSERT INTO projects (id, name, org_id, created_by, org_published_termbase, archived_at) VALUES
          ('tb-trashed', 'Trashed', 10, 1, TRUE, now()),
          ('tb-other-org', 'Other org', 20, 1, TRUE, NULL)`,
      )
      // proj-b exists in the same org but is not published. tb-deleted has no
      // project row: deleting a project cascades to none of these rows.
      for (const [i, tb] of ["proj-b", "tb-trashed", "tb-other-org", "tb-deleted"].entries()) {
        await subscribe(tb, i)
        await insertConcept(`c-${tb}`, tb, "active", `r-${tb}`)
      }

      const { body } = await preview(testDb, token)
      expect(body.parts.injectedTerms).toEqual([])
      expect(body.parts.terminology).toBe("")
    })

    // AQU-1777: a termbase's renderings carry ITS lane ids. The preview maps
    // them onto this project's lanes by language before its lane filter, as
    // route #8 does for the editor, so a lane's preview injects exactly what
    // that lane's editor compiles.
    it("maps a subscribed termbase's lane-stamped renderings onto this project's lanes (AQU-1777)", async () => {
      await testDb.pg.query(`UPDATE projects SET org_published_termbase = TRUE WHERE id = 'proj-b'`)
      await subscribe("proj-b", 0)
      // This project: the `''` lane is French; a Spanish lane tagged with its own id.
      await testDb.pg.query(
        `UPDATE lanes SET language = 'French' WHERE project_id = 'proj-a' AND id = 'deflane1'`,
      )
      await testDb.pg.query(
        `INSERT INTO lanes (id, project_id, role, language, name, lang_code, legacy_tag, position)
         VALUES ('c0ffee01', 'proj-a', 'target', 'Spanish', NULL, 'es', 'c0ffee01', 2)`,
      )
      // The termbase: a French `''` lane and a Spanish lane, spelled as a code.
      await testDb.pg.query(
        `INSERT INTO lanes (id, project_id, role, language, name, lang_code, legacy_tag, position) VALUES
           ('tb000f7a', 'proj-b', 'target', 'French', NULL, 'fr', '', 1),
           ('tb000e5a', 'proj-b', 'target', 'es', NULL, 'es', 'es', 2)`,
      )
      await testDb.pg.query(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
         VALUES ('up-cov', 'proj-b', 'covenant', $1, 'active', 0, 1, 1)`,
        [
          JSON.stringify([
            { rendering: "alliance", status: "preferred", laneId: "tb000f7a" },
            { rendering: "pacto", status: "preferred", laneId: "tb000e5a" },
            // Stamped with a lane the termbase no longer has: applies nowhere.
            { rendering: "patto", status: "admitted", laneId: "tb000111" },
          ]),
        ],
      )
      await insertConcept("own", "proj-a", "active", "testament")

      const french = await preview(testDb, token)
      expect(french.body.parts.injectedTerms.map((t) => [t.conceptId, t.approvedRenderings])).toEqual([
        ["up-cov", ["alliance"]],
        ["own", ["testament"]],
      ])
      expect(french.body.parts.terminology).toContain("alliance")
      expect(french.body.parts.terminology).not.toContain("pacto")
      expect(french.body.parts.terminology).not.toContain("patto")

      const spanish = await preview(testDb, token, "cell-live", "?targetLang=c0ffee01")
      // The project's own unstamped rendering belongs to its `''` lane, so in
      // the Spanish lane that concept has nothing to enforce (AQU-1508) — and
      // since AQU-2209 `injectedTerms` reports what the prompt INJECTED, a
      // concept contributing no prompt text is no longer listed.
      expect(spanish.body.parts.injectedTerms.map((t) => [t.conceptId, t.approvedRenderings])).toEqual([
        ["up-cov", ["pacto"]],
      ])
      expect(spanish.body.parts.terminology).toContain("pacto")
      expect(spanish.body.parts.terminology).not.toContain("alliance")
    })

    // AQU-2209 — the termbase is scoped to the cell, not dumped wholesale.
    it("a concept absent from this cell's source injects nothing", async () => {
      await testDb.pg.query(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
         VALUES ('c-absent', 'proj-a', 'Melchizedek', $1, 'active', 0, 1, 1)`,
        [JSON.stringify([{ rendering: "Melchisédech", status: "preferred" }])],
      )
      const { body } = await preview(testDb, token)
      expect(body.sourceText).toBe("the covenant endures")
      expect(body.parts.terminology).toBe("")
      expect(body.parts.injectedTerms).toEqual([])
      expect(body.messages[0].content).not.toContain("Melchisédech")
    })

    it("injects the present concept and leaves the rest of a big termbase out", async () => {
      for (let i = 0; i < 50; i++) {
        await testDb.pg.query(
          `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
           VALUES ($1, 'proj-a', $2, $3, 'active', 0, 2, 2)`,
          [`c-filler-${i}`, `filler${i}`, JSON.stringify([{ rendering: `relleno${i}`, status: "preferred" }])],
        )
      }
      await testDb.pg.query(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
         VALUES ('c-cov', 'proj-a', 'covenant', $1, 'active', 0, 1, 1)`,
        [JSON.stringify([{ rendering: "alliance", status: "preferred" }])],
      )
      const { body } = await preview(testDb, token)
      expect(body.parts.injectedTerms.map((t) => t.conceptId)).toEqual(["c-cov"])
      expect(body.parts.terminology).toContain("alliance")
      expect(body.parts.terminology).not.toContain("relleno")
      // The rules block stays a couple of lines, not one per concept.
      expect(body.parts.terminology.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(1)
    })

    it("renders the term as plain guidance, not as the match pattern", async () => {
      await testDb.pg.query(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
         VALUES ('c-cov', 'proj-a', 'covenant', $1, 'active', 0, 1, 1)`,
        [JSON.stringify([{ rendering: "alliance", status: "preferred" }])],
      )
      const { body } = await preview(testDb, token)
      expect(body.parts.terminology).toContain('"covenant" → "alliance"')
      // The matcher's boundary wrappers are internals, not project content.
      expect(body.messages[0].content).not.toContain("\\p{L}")
      expect(body.messages[0].content).not.toContain("(?<!")
    })

    it("carries the term note and the Language profile in the shared blocks (AQU-2342)", async () => {
      const row = [JSON.stringify([{ rendering: "alliance", status: "preferred" }])]
      await testDb.pg.query(`INSERT INTO concepts (concept_id, project_id, source_term, renderings, notes, status, case_sensitive, created_at, updated_at) VALUES ('c-note', 'proj-a', 'covenant', $1, 'Treaty sense.', 'active', 0, 1, 1)`, row)
      await putSettings(testDb, "proj-a", { sourceLanguage: "English", targetLanguage: "French", languageProfile: { measures: "convert" } })
      const { body } = await preview(testDb, token)
      expect(body.parts.terminology).toContain('"covenant" → "alliance". Note: Treaty sense.')
      expect(body.parts.checks).toContain('- Measures (convert, transliterate or mixed): "convert"')
    })

    it("warns when a term-dense source exceeds the injection cap", async () => {
      // A source bearing more concepts than the cap allows: every concept's
      // term is in the cell, so matching cannot narrow it any further.
      const terms = Array.from({ length: 45 }, (_, i) => `term${i}`)
      for (const [i, term] of terms.entries()) {
        await testDb.pg.query(
          `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
           VALUES ($1, 'proj-a', $2, $3, 'active', 0, $4, $4)`,
          [`c-${i}`, term, JSON.stringify([{ rendering: `rend${i}`, status: "preferred" }]), i + 1],
        )
      }
      await insertCell(testDb, { cellId: "cell-dense", seq: 20, source: terms.join(" ") })

      const { body } = await preview(testDb, token, "cell-dense")
      expect(body.parts.injectedTerms).toHaveLength(40)
      expect(body.warnings.map((w) => w.code)).toContain("terms_capped")
      expect(body.warnings.find((w) => w.code === "terms_capped")!.message).toContain("45")
      expect(body.parts.terminology.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(40)
    })

    it("injects project rules from settings", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        rules: [
          {
            id: "r1",
            enabled: true,
            scope: "project",
            check: { type: "target-forbids", targetPattern: "thingy" },
          },
        ],
      })
      const { body } = await preview(testDb, token)
      expect(body.parts.checks).toContain("thingy")
    })

    it("drops a lane-scoped rule belonging to another lane", async () => {
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        rules: [
          {
            id: "r-other",
            enabled: true,
            scope: "lane",
            lane: "es",
            check: { type: "target-forbids", targetPattern: "otherlane" },
          },
          {
            id: "r-default",
            enabled: true,
            scope: "lane",
            lane: "",
            check: { type: "target-forbids", targetPattern: "defaultlane" },
          },
        ],
      })
      const { body } = await preview(testDb, token)
      expect(body.parts.checks).toContain("defaultlane")
      expect(body.parts.checks).not.toContain("otherlane")
    })
  })

  describe("examples and discourse context", () => {
    it("a validated example for a similar cell appears in the preview", async () => {
      await insertCell(testDb, { cellId: "cell-live", seq: 5, source: "God saw the light" })
      const before = await preview(testDb, token)
      expect(before.body.parts.examples).toEqual([])

      // Seeded AFTER the live cell so it is a retrieved EXAMPLE rather than
      // part of the preceding discourse window — `selectApprovedExamples`
      // deliberately drops examples the window already carries, so a preceding
      // cell would show up under precedingContext instead (covered below).
      await insertCell(testDb, {
        cellId: "cell-example",
        seq: 9,
        source: "God saw the darkness",
        target: "Dieu vit les ténèbres",
        validated: true,
      })

      const after = await preview(testDb, token)
      expect(after.body.parts.examples.map((e) => e.target)).toContain("Dieu vit les ténèbres")
      expect(after.body.messages[1].content).toContain("Dieu vit les ténèbres")
      expect(after.body.retrieval.corpusSize).toBeGreaterThan(0)
    })

    // The cell is kept out by id, not by source text: another cell carrying
    // the very same line is an exact match and must be shown as an example.
    it("an identical line in another cell is used as an example", async () => {
      await insertCell(testDb, { cellId: "cell-live", seq: 5, source: "God saw the light" })
      await insertCell(testDb, {
        cellId: "cell-same-line",
        seq: 9,
        source: "God saw the light",
        target: "Dieu vit la lumière",
        validated: true,
      })

      const { body } = await preview(testDb, token)
      expect(body.parts.examples.map((e) => e.target)).toEqual(["Dieu vit la lumière"])
      expect(body.messages[1].content).toContain("Translation: Dieu vit la lumière")
    })

    it("an unvalidated translation is never used as an example", async () => {
      await insertCell(testDb, { cellId: "cell-live", seq: 5, source: "God saw the light" })
      await insertCell(testDb, {
        cellId: "cell-unapproved",
        seq: 1,
        source: "God saw the darkness",
        target: "brouillon non validé",
        validated: false,
      })
      const { body } = await preview(testDb, token)
      expect(body.messages[1].content).not.toContain("brouillon non validé")
      expect(body.parts.examples).toEqual([])
    })

    it("renders the preceding approved targets in document order", async () => {
      await insertCell(testDb, {
        cellId: "c1",
        seq: 1,
        source: "In the beginning",
        target: "Au commencement",
        validated: true,
      })
      await insertCell(testDb, {
        cellId: "c2",
        seq: 2,
        source: "God created",
        target: "Dieu créa",
        validated: true,
      })
      await insertCell(testDb, { cellId: "cell-live", seq: 3, source: "and it was good" })
      // A LATER cell must not leak backwards into the window.
      await insertCell(testDb, {
        cellId: "c4",
        seq: 4,
        source: "the evening came",
        target: "le soir vint",
        validated: true,
      })

      const { body } = await preview(testDb, token)
      expect(body.parts.precedingContext.map((c) => c.target)).toEqual([
        "Au commencement",
        "Dieu créa",
      ])
      expect(body.parts.precedingContext.map((c) => c.target)).not.toContain("le soir vint")
    })

    it("honours draftContext.precedingTargetCells", async () => {
      for (let i = 1; i <= 4; i++) {
        await insertCell(testDb, {
          cellId: `p${i}`,
          seq: i,
          source: `source ${i}`,
          target: `cible ${i}`,
          validated: true,
        })
      }
      await insertCell(testDb, { cellId: "cell-live", seq: 9, source: "the live one" })
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        draftContext: { precedingTargetCells: 2 },
      })

      const { body } = await preview(testDb, token)
      expect(body.parts.precedingContext.map((c) => c.target)).toEqual(["cible 3", "cible 4"])
    })
  })

  describe("fidelity — matches what the copilot sends", () => {
    it("equals buildPrompt() called with the same evidence", async () => {
      await insertCell(testDb, {
        cellId: "c1",
        seq: 1,
        source: "In the beginning",
        target: "Au commencement",
        validated: true,
      })
      await insertCell(testDb, { cellId: "cell-live", seq: 2, source: "God saw the light" })
      await testDb.pg.query(
        `INSERT INTO concepts (concept_id, project_id, source_term, renderings, status, case_sensitive, created_at, updated_at)
         VALUES ('c1', 'proj-a', 'light', $1, 'active', 0, 1, 1)`,
        [JSON.stringify([{ rendering: "lumière", status: "preferred" }])],
      )
      await putSettings(testDb, "proj-a", {
        sourceLanguage: "English",
        targetLanguage: "French",
        translationBrief: { l1Summary: "Plain register." },
      })

      const { body } = await preview(testDb, token)

      // Re-assemble with the SHARED builder the editor calls, over the SHARED
      // terminology compiler, feeding it the evidence the preview reported. If
      // the route ever starts hand-rolling its own string concatenation — or
      // either shared module changes under it — this fails.
      //
      // Going through the real compiler is precisely what makes this a
      // fidelity check rather than a restatement: it is the compiler that
      // decides the wildcard-aware pattern narrowing tests ("light" is in this
      // source, so the term lands) and the plain `term` payload the prompt
      // renders from (AQU-2209).
      const expected = buildPrompt({
        sourceLanguage: "English",
        targetLanguage: "French",
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        sourceText: "God saw the light",
        examples: [],
        rules: compileConceptsToRulesCore(
          [
            {
              id: "c1",
              sourceTerm: "light",
              renderings: [{ rendering: "lumière", status: "preferred" }],
              status: "active",
            },
          ],
          {
            approvedName: () => "n",
            approvedDescription: () => "d",
            forbiddenName: () => "n",
            forbiddenDescription: () => "d",
          },
        ),
        validatedPairs: body.parts.examples,
        exampleFormat: "source-and-target",
        instructions: "Plain register.",
        precedingContext: body.parts.precedingContext,
      })

      expect(body.messages).toEqual(expected)
    })
  })

  describe("scope", () => {
    it("a PAT scoped to another project gets 403", async () => {
      await insertCell(testDb, { cellId: "cell-live", seq: 1, source: "God saw the light" })
      const otherToken = await seedCredential(testDb, {
        id: CRED_B,
        userId: 2,
        projectId: "proj-b",
      })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/cells/cell-live/prompt-preview", otherToken),
        env(testDb),
      )
      expect(res!.status).toBe(403)
      const body = (await res!.json()) as { error: { code: string } }
      expect(body.error.code).toBe("scope_denied")
    })

    it("a credential with no membership on the project gets 403", async () => {
      await insertCell(testDb, { cellId: "cell-live", seq: 1, source: "God saw the light" })
      const strangerToken = await seedCredential(testDb, {
        id: CRED_B,
        userId: 1,
        projectId: null,
      })
      await testDb.pg.query(`DELETE FROM projects WHERE id = 'proj-a'`)
      await testDb.pg.query(
        `INSERT INTO projects (id, name, org_id, created_by) VALUES ('proj-a', 'Project A', 10, 2)`,
      )
      await testDb.pg.query(`DELETE FROM project_members WHERE project_id = 'proj-a'`)
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/cells/cell-live/prompt-preview", strangerToken),
        env(testDb),
      )
      expect(res!.status).toBe(403)
    })

    it("a missing credential gets 401", async () => {
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/cells/cell-live/prompt-preview"),
        env(testDb),
      )
      expect(res!.status).toBe(401)
    })
  })

  // AQU-1586: `?targetLang=` carries a lane's `legacy_tag`, which is an EVENT
  // KEY, not a language. `planNewTargetLane` sets that tag to the lane's opaque
  // 8-hex id whenever the language string is already taken by a sibling or
  // matches the project default — so passing it through as the target language
  // asked the model to translate "into a3f09c1e". The language lives on the
  // lane ROW, and the preview must report what the editor would really send.
  describe("the target language comes from the lane row", () => {
    beforeEach(async () => {
      await insertCell(testDb, { cellId: "cell-live", seq: 3, source: "God saw the light" })
    })

    it("resolves a lane tagged with its own id to the lane's language", async () => {
      await testDb.pg.query(
        `INSERT INTO lanes (id, project_id, role, language, name, lang_code, legacy_tag, position)
         VALUES ('a3f09c1e', 'proj-a', 'target', 'Spanish', 'Spanish (Mexico team)', 'es', 'a3f09c1e', 1)`,
      )
      const { status, body } = await preview(testDb, token, "cell-live", "?targetLang=a3f09c1e")
      expect(status).toBe(200)
      expect(body.targetLang).toBe("a3f09c1e")
      expect(body.targetLanguage).toBe("Spanish")
      // And the assembled prompt carries the language, not the key.
      expect(body.messages[0].content).toContain("Spanish")
      expect(body.messages[0].content).not.toContain("a3f09c1e")
    })

    it("leaves a lane whose tag IS a language exactly as it was", async () => {
      await testDb.pg.query(
        `INSERT INTO lanes (id, project_id, role, language, name, lang_code, legacy_tag, position)
         VALUES ('frc00002', 'proj-a', 'target', 'fr-CA', 'French (Canada)', 'fra', 'fr-CA', 1)`,
      )
      const { body } = await preview(testDb, token, "cell-live", "?targetLang=frc00002")
      expect(body.targetLanguage).toBe("fr-CA")
    })

    it("sends the default lane's stored language, not the project setting", async () => {
      await testDb.pg.query(
        `UPDATE lanes SET language = 'French' WHERE project_id = 'proj-a' AND id = 'deflane1'`,
      )
      await putSettings(testDb, "proj-a", { sourceLanguage: "English", targetLanguage: "Spanish" })
      const { body } = await preview(testDb, token, "cell-live")
      expect(body.laneId).toBe("deflane1")
      expect(body.targetLang).toBe("")
      expect(body.targetLanguage).toBe("French")
    })

    it("sends the language after it is edited", async () => {
      await testDb.pg.query(
        `INSERT INTO lanes (id, project_id, role, language, name, lang_code, legacy_tag, position)
         VALUES ('c0ffee01', 'proj-a', 'target', 'Yoruba', NULL, 'yo', 'Yoruba', 1)`,
      )
      await testDb.pg.query(
        `UPDATE lanes SET language = 'Yoruba (Oyo)' WHERE project_id = 'proj-a' AND id = 'c0ffee01'`,
      )
      const { body } = await preview(testDb, token, "cell-live", "?targetLang=c0ffee01")
      expect(body.targetLanguage).toBe("Yoruba (Oyo)")
    })

    it("does not treat an unknown id as a language or as the project target (AQU-1615)", async () => {
      const { status, body } = await preview(testDb, token, "cell-live", "?targetLang=b0b0b0b0")
      expect(status).toBe(400)
      const error = body as unknown as { error: { message: string } }
      expect(error.error.message).toContain("lane does not exist")
      expect(error.error.message).not.toContain("b0b0b0b0")
    })

    it("uses an unbackfilled source lane's name, and a typed language over settings (AQU-1595)", async () => {
      await testDb.pg.query(
        `UPDATE lanes SET language = NULL, name = 'Koine Greek', lang_code = NULL
          WHERE project_id = 'proj-a' AND role = 'source'`,
      )
      const named = await preview(testDb, token, "cell-live")
      expect(named.body.sourceLanguage).toBe("Koine Greek")
      // A stored placeholder name is the name fallback. Settings still say
      // English and are not consulted.
      await testDb.pg.query(
        `UPDATE lanes SET language = NULL, name = 'Source', lang_code = NULL
          WHERE project_id = 'proj-a' AND role = 'source'`,
      )
      const placeholder = await preview(testDb, token, "cell-live")
      expect(placeholder.body.sourceLanguage).toBe("Source")
      await testDb.pg.query(
        `UPDATE lanes SET language = 'Hebrew' WHERE project_id = 'proj-a' AND role = 'source'`,
      )
      const typed = await preview(testDb, token, "cell-live")
      expect(typed.body.sourceLanguage).toBe("Hebrew")
    })

    it("does not inherit the project target when the default lane records no language", async () => {
      await testDb.pg.query(
        `UPDATE lanes SET language = NULL, name = NULL, lang_code = NULL
          WHERE project_id = 'proj-a' AND id = 'deflane1'`,
      )
      const { body } = await preview(testDb, token, "cell-live")
      expect(body.laneId).toBe("deflane1")
      expect(body.targetLang).toBe("")
      expect(body.targetLanguage).toBe("")
    })
  })
})
