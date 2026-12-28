// Term lists and knowledge documents through the connector (AQU-2968).
//
// Driven through the MCP transport, as claude.ai drives it. What matters here:
// a list must never delete or duplicate what a team has already built, must be
// safe to run twice, and must be confirmable on the same OAuth connection.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import JSZip from 'jszip'

vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { handleExternalMcpRequest } from '../external/mcp-route'
import { EMIT_EVENTS_MAX_EVENTS } from '../external/commands-emit-events'
import { mintApiToken } from '../../../db/shared/api-credentials'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'
import type { ExternalEnv } from '../external/types'

const PROJECT = 'proj-a'
const CRED = '00000000-0000-0000-0000-000000000001'
const FR = 'lanefr01'
const ES = 'lanees01'

let tdb: TestDb
let env: ExternalEnv
let token: string
let blobs: Map<string, Uint8Array>

interface Rendering { rendering: string; status: string; laneId?: string }

async function setRole(level: number) {
  await tdb.pg.query('UPDATE project_members SET role_level = $1 WHERE project_id = $2 AND user_id = 1', [level, PROJECT])
}

beforeEach(async () => {
  tdb = await makeTestDb({
    projects: [{ id: PROJECT, name: 'Project A', created_by: 99, org_id: null }],
    project_members: [{ project_id: PROJECT, user_id: 1, role_level: 500 }],
  })
  await tdb.pg.query(`INSERT INTO lanes (id, project_id, role, legacy_tag, position) VALUES ($1, $2, 'target', '', 1)`, [FR, PROJECT])
  await tdb.pg.query(`INSERT INTO users (id, username, email, password_hash) VALUES (1, 'alice', 'alice@x.com', 'h') ON CONFLICT (id) DO NOTHING`)
  const minted = await mintApiToken()
  token = minted.token
  // An OAuth connection: the claude.ai connector, with no generic command door.
  await tdb.pg.query(
    `INSERT INTO api_credentials (id, user_id, name, token_prefix, token_hash, mode, org_id, project_id, oauth_resource)
     VALUES ($1, '1', 'test', $2, $3, 'act', NULL, $4, 'https://w/api/v1/external/mcp')`,
    [CRED, minted.tokenPrefix, minted.tokenHash, PROJECT],
  )
  blobs = new Map()
  env = {
    AQUILLA_PG: tdb.db,
    SYNC_SECRET_KEY: 'test-secret',
    BASE_URL: 'https://aquilla.app',
    AUTH_WORKER_URL: 'https://identity.test',
    SNAPSHOTS: {
      get: async (key: string) => {
        const bytes = blobs.get(key)
        return bytes ? { arrayBuffer: async () => bytes.slice().buffer } : null
      },
    },
  } as unknown as ExternalEnv
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await tdb.close()
})

async function call(name: string, args: Record<string, unknown>): Promise<{ payload: any; isError: boolean }> {
  const res = (await handleExternalMcpRequest(
    new Request('https://w/api/v1/external/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name, arguments: { projectId: PROJECT, ...args } },
      }),
    }),
    env,
  ))!
  const body = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }
  return { payload: JSON.parse(body.result.content[0].text), isError: body.result.isError === true }
}

async function artifact(name: string, content: string | Uint8Array): Promise<string> {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  const id = crypto.randomUUID()
  blobs.set(id, bytes)
  await tdb.pg.query(
    `INSERT INTO artifacts (id, project_id, uploaded_by_user_id, credential_id, name, content_type, size_bytes, sha256, r2_key, kind)
     VALUES ($1, $2, '1', $3, $4, 'application/octet-stream', $5, 'sha', $6, 'source')`,
    [id, PROJECT, CRED, name, bytes.byteLength, id],
  )
  return id
}

async function confirm(staged: { payload: { changesetId: string; digest: string } }) {
  const { changesetId, digest } = staged.payload
  return call('confirm_changeset', { changesetId, digest })
}

async function glossary() {
  const { rows } = await tdb.pg.query<{ source_term: string; status: string; renderings: Rendering[]; notes: string | null }>(
    'SELECT source_term, status, renderings, notes FROM concepts WHERE project_id = $1 AND deleted_at IS NULL ORDER BY source_term',
    [PROJECT],
  )
  return rows
}

async function seedTerm(id: string, source: string, renderings: Rendering[], status = 'active', notes: string | null = null) {
  await tdb.pg.query(
    `INSERT INTO concepts (concept_id, project_id, source_term, renderings, notes, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, 1, 1)`,
    [id, PROJECT, source, JSON.stringify(renderings), notes, status],
  )
}

async function docx(body: string): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`)
  return zip.generateAsync({ type: 'uint8array' })
}
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
const tr = (...cells: string[]) => `<w:tr>${cells.map((c) => `<w:tc>${p(c)}</w:tc>`).join('')}</w:tr>`

describe('prepare_set_terms', () => {
  it('applies an uploaded CSV and changes nothing until it is confirmed', async () => {
    const artifactId = await artifact('terms.csv', 'source,target,note\ngrace,grâce,unearned favour\nfaith,foi,\n')
    const staged = await call('prepare_set_terms', { artifactId, status: 'active' })
    expect(staged.isError, JSON.stringify(staged.payload)).toBe(false)
    expect(staged.payload.terms).toMatchObject({ termsInList: 2, added: 2, updated: 0, unchanged: 0 })
    expect(staged.payload.terms.sample[0]).toEqual({ source: 'grace', targets: ['grâce (preferred)'], note: 'unearned favour' })
    expect(await glossary()).toEqual([])

    const committed = await confirm(staged)
    expect(committed.isError, JSON.stringify(committed.payload)).toBe(false)
    expect(await glossary()).toEqual([
      { source_term: 'faith', status: 'active', renderings: [{ rendering: 'foi', status: 'preferred', laneId: FR }], notes: null },
      { source_term: 'grace', status: 'active', renderings: [{ rendering: 'grâce', status: 'preferred', laneId: FR }], notes: 'unearned favour' },
    ])
  })

  it('adds to a term the team already has without dropping its renderings, note or other language', async () => {
    await tdb.pg.query(`INSERT INTO lanes (id, project_id, role, legacy_tag, position) VALUES ($1, $2, 'target', 'es', 2)`, [ES, PROJECT])
    await seedTerm('c1', 'Grace', [
      { rendering: 'grâce', status: 'preferred' }, // before lane stamps: belongs to FR
      { rendering: 'gracia', status: 'preferred', laneId: ES },
    ], 'active', 'Team note')

    const staged = await call('prepare_set_terms', {
      laneId: FR, status: 'active', terms: [{ source: 'grace', target: 'faveur', targetStatus: 'forbidden', note: 'List note' }],
    })
    expect(staged.payload.terms).toMatchObject({ added: 0, updated: 1 })
    expect((await confirm(staged)).isError).toBe(false)
    expect(await glossary()).toEqual([{
      source_term: 'Grace',
      status: 'active',
      renderings: [
        { rendering: 'grâce', status: 'preferred', laneId: FR },
        { rendering: 'gracia', status: 'preferred', laneId: ES },
        { rendering: 'faveur', status: 'forbidden', laneId: FR },
      ],
      notes: 'Team note\nList note',
    }])
  })

  it('stages nothing when the same list is run again', async () => {
    const args = { status: 'active', terms: [{ source: 'grace', target: 'grâce', note: 'n' }] }
    await confirm(await call('prepare_set_terms', args))
    const again = await call('prepare_set_terms', args)
    expect(again.isError).toBe(false)
    expect(again.payload).toMatchObject({ changesetId: null, terms: { unchanged: 1, added: 0, updated: 0 } })
  })

  it('leaves retired terms alone and says which listed terms are still drafts', async () => {
    await seedTerm('c1', 'hell', [], 'deprecated')
    await seedTerm('c2', 'spirit', [], 'draft')
    const staged = await call('prepare_set_terms', {
      status: 'active', terms: [{ source: 'hell', target: 'enfer' }, { source: 'spirit', target: 'esprit' }],
    })
    expect(staged.payload.terms).toMatchObject({
      added: 0, updated: 1,
      skippedRetiredTerms: { count: 1, terms: ['hell'] },
      alreadyHereAsDraft: { count: 1, terms: ['spirit'] },
    })
  })

  it('carries a list longer than one changeset across runs, with no term twice', async () => {
    const terms = Array.from({ length: EMIT_EVENTS_MAX_EVENTS + 5 }, (_, i) => ({ source: `term ${i}`, target: `mot ${i}` }))
    const first = await call('prepare_set_terms', { status: 'draft', terms })
    expect(first.payload.terms).toMatchObject({ added: EMIT_EVENTS_MAX_EVENTS, remaining: 5 })
    expect((await confirm(first)).isError).toBe(false)
    const second = await call('prepare_set_terms', { status: 'draft', terms })
    expect(second.payload.terms).toMatchObject({ added: 5, unchanged: EMIT_EVENTS_MAX_EVENTS })
    expect(second.payload.terms.remaining).toBeUndefined()
    expect((await confirm(second)).isError).toBe(false)
    expect(await glossary()).toHaveLength(terms.length)
  })

  it.each([
    ['a Markdown table', 'l.md', '# Key terms\n\nUse: these words.\n\n| Greek | French | Why |\n|---|---|---|\n| **charis** | grâce | favour |\n'],
    ['a Markdown list', 'l.md', 'Note: read this first.\n\n- charis → grâce → favour\n- just a remark\n'],
    ['a tab-separated file saved by Excel as UTF-16', 'l.txt', new Uint8Array([0xff, 0xfe, ...new Uint8Array(new Uint16Array([...'source\ttarget\tnote\ncharis\tgrâce\tfavour'].map((c) => c.charCodeAt(0))).buffer)])],
  ])('reads %s', async (_label, name, content) => {
    const staged = await call('prepare_set_terms', { artifactId: await artifact(name, content), status: 'draft' })
    expect(staged.isError, JSON.stringify(staged.payload)).toBe(false)
    expect(staged.payload.terms.termsInList).toBe(1)
    expect(staged.payload.terms.sample).toEqual([{ source: 'charis', targets: ['grâce (preferred)'], note: 'favour' }])
  })

  it.each([
    ['a Word table', `${p('Terms: for everyone')}<w:tbl>${tr('Source', 'Target', 'Note')}${tr('grace', 'grâce', 'favour')}</w:tbl>`],
    ['a Word table with no header', `<w:tbl>${tr('grace', 'grâce', 'favour')}</w:tbl>`],
    ['Word lines', `${p('Key terms')}${p('grace – grâce – favour')}`],
  ])('reads %s', async (_label, body) => {
    const staged = await call('prepare_set_terms', { artifactId: await artifact('l.docx', await docx(body)), status: 'draft' })
    expect(staged.isError, JSON.stringify(staged.payload)).toBe(false)
    expect(staged.payload.terms.sample).toEqual([{ source: 'grace', targets: ['grâce (preferred)'], note: 'favour' }])
  })

  it('refuses a file in another encoding instead of saving broken letters', async () => {
    const latin1 = new Uint8Array([...'source,target\ngrace,grâce'].map((c) => c.charCodeAt(0)))
    const { payload, isError } = await call('prepare_set_terms', { artifactId: await artifact('l.csv', latin1), status: 'draft' })
    expect(isError).toBe(true)
    expect(payload.error.message).toContain('UTF-8')
  })

  it('asks which language when the project has several', async () => {
    await tdb.pg.query(`INSERT INTO lanes (id, project_id, role, legacy_tag, position) VALUES ($1, $2, 'target', 'es', 2)`, [ES, PROJECT])
    const { payload, isError } = await call('prepare_set_terms', { status: 'draft', terms: [{ source: 'grace', target: 'gracia' }] })
    expect(isError).toBe(true)
    expect(payload.error.message).toContain(ES)
  })

  it('is refused below Project Lead, even for drafts', async () => {
    await setRole(400)
    const { payload, isError } = await call('prepare_set_terms', { status: 'draft', terms: [{ source: 'grace', target: 'grâce' }] })
    expect(isError).toBe(true)
    expect(payload.error.code).toBe('permission_denied')
  })
})

describe('prepare_add_knowledge_document', () => {
  let sent: { headers: Headers; body: string }[]
  let answers: Response[]

  beforeEach(async () => {
    await setRole(600)
    sent = []
    answers = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init)
      sent.push({ headers: req.headers, body: await req.text() })
      return answers.shift() ?? Response.json({
        doc: { id: req.headers.get('x-doc-id'), name: decodeURIComponent(req.headers.get('x-doc-name')!), indexStatus: 'pending' },
      }, { status: 201 })
    }))
  })

  const add = async (name = 'upload.md', extra: Record<string, unknown> = {}) =>
    call('prepare_add_knowledge_document', {
      artifactId: await artifact(name, '# Guide'), title: 'Guide de style', documentType: 'style_guide', ...extra,
    })

  it('sends the file to the knowledge base only once it is confirmed', async () => {
    const staged = await add()
    expect(staged.isError, JSON.stringify(staged.payload)).toBe(false)
    expect(staged.payload.summary).toMatchObject({ documentTitle: 'Guide de style.md', documentType: 'style guide' })
    expect(sent).toHaveLength(0)

    const committed = await confirm(staged)
    expect(committed.isError, JSON.stringify(committed.payload)).toBe(false)
    expect(sent).toHaveLength(1)
    expect(sent[0].body).toBe('# Guide')
    expect(sent[0].headers.get('x-doc-type')).toBe('style_guide')
    expect(sent[0].headers.get('x-acting-user-id')).toBe('1')
  })

  it('retries a failed upload under the same document id, so it cannot be added twice', async () => {
    const staged = await add()
    answers.push(Response.json({ error: { code: 'job_failed', message: 'busy' } }, { status: 500 }))
    expect((await confirm(staged)).isError).toBe(true)
    const retried = await confirm(staged)
    expect(retried.isError, JSON.stringify(retried.payload)).toBe(false)
    expect(sent).toHaveLength(2)
    expect(sent[0].headers.get('x-doc-id')).toBeTruthy()
    expect(sent[1].headers.get('x-doc-id')).toBe(sent[0].headers.get('x-doc-id'))
  })

  it('refuses a PDF and an unknown format before anyone is asked to approve', async () => {
    for (const name of ['guide.pdf', 'guide.xlsx']) {
      const { payload, isError } = await add(name)
      expect(isError, name).toBe(true)
      expect(payload.error.code).toBe('validation_failed')
    }
  })

  it('is refused below Maintainer, at prepare and again at commit', async () => {
    const staged = await add()
    await setRole(500)
    expect((await confirm(staged)).payload.error.code).toBe('permission_denied')
    expect((await add()).payload.error.code).toBe('permission_denied')
    expect(sent).toHaveLength(0)
  })
})

describe('read_history without a cell', () => {
  it('shows both as connector writes, and leaves out what the in-app agent staged', async () => {
    await setRole(600)
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ doc: { id: 'd1', name: 'Guide.md', indexStatus: 'pending' } }, { status: 201 })))
    await confirm(await call('prepare_set_terms', { status: 'active', terms: [{ source: 'grace', target: 'grâce' }] }))
    await confirm(await call('prepare_add_knowledge_document', {
      artifactId: await artifact('g.md', '# G'), title: 'Guide', documentType: 'glossary',
    }))
    await tdb.pg.query(
      `INSERT INTO changesets (id, project_id, created_by_user_id, credential_id, autonomy_mode, status, commands, preconditions, summary, digest, expires_at, committed_at)
       VALUES ('in-app', $1, '1', 'session', 'ask', 'committed', '[{"kind":"SetTranslation"}]', '[]', '{}', 'd', now(), now())`,
      [PROJECT],
    )

    const { payload, isError } = await call('read_history', {})
    expect(isError, JSON.stringify(payload)).toBe(false)
    expect(payload.data.map((row: { commands: string[] }) => row.commands)).toEqual([['AddKnowledgeDocument'], ['EmitEvents']])
    expect(payload.data[0]).toMatchObject({ via: 'connector', document: { name: 'Guide.md', type: 'glossary' } })
    expect(payload.data[1].summary.events).toEqual([{ kind: 'term.create', count: 1 }])
    // The wording of a change is not part of this list (see the route's header).
    expect(JSON.stringify(payload)).not.toContain('grâce')
    expect(JSON.stringify(payload)).not.toContain('alice')

    const firstPage = await call('read_history', { limit: 1 })
    const secondPage = await call('read_history', { limit: 1, cursor: firstPage.payload.nextCursor })
    expect(secondPage.payload.data[0].commands).toEqual(['EmitEvents'])
    expect(secondPage.payload.nextCursor).toBeNull()
  })
})
