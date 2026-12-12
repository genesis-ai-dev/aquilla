// End-to-end producer -> consumer tests for server-side DOCX and IDML
// round-trip export (`buildDocxExport`, `buildIdmlExport`, `/source?inject=1`,
// and `GET /api/v1/external/projects/:pid/files/:fid/export`).

import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { parseIdml, renderIdmlUnitHtml, validateExport } from '@aquilla/idml-roundtrip'
import { extractDocxStrings } from '../../../src/lib/parsers/docx'
import { resetVirtualSourceCacheForTests } from '../../../db/shared/virtual-source-store'
import { mintApiToken } from '../../../db/shared/api-credentials'
import { handleBulkImportRequest } from '../events/import-route'
import { handleExportSourceRequest } from '../events/export-route'
import { handleRevisionsRequest } from '../events/revisions-route'
import { handleExternalExportRequest } from '../external/export-route'
import { makeTestToken } from './helpers/auth'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'

const SECRET = 'package-export-secret'
const PROJECT = 'proj-pkg-export'
const FILE_DOCX = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2c01'
const FILE_IDML = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2c02'
const CRED_ID = '00000000-0000-0000-0000-0000000000e1'

function makeStubBucket() {
  const store = new Map<string, ArrayBuffer>()
  const toBuffer = async (value: unknown): Promise<ArrayBuffer> => {
    if (value instanceof ReadableStream) return new Response(value).arrayBuffer()
    if (typeof value === 'string') return new TextEncoder().encode(value).buffer as ArrayBuffer
    if (value instanceof Uint8Array) {
      return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer
    }
    return value as ArrayBuffer
  }
  return {
    async put(key: string, value: unknown) {
      const body = await toBuffer(value)
      store.set(key, body)
      return { size: body.byteLength }
    },
    async get(key: string) {
      const obj = store.get(key)
      if (!obj) return null
      return {
        arrayBuffer: async () => obj,
        text: async () => new TextDecoder().decode(obj),
      }
    },
  }
}

async function buildMinimalDocx(paragraphs: string[]): Promise<Uint8Array> {
  const zip = new JSZip()
  const body = paragraphs
    .map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`)
    .join('')
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
    { createFolders: false },
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
    { createFolders: false },
  )
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${body}<w:sectPr/></w:body>` +
      '</w:document>',
    { createFolders: false },
  )
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

const STORY_PATH = 'Stories/Story_u100.xml'
const IDML_MIME = 'application/vnd.adobe.indesign-idml-package'
const IDPKG = 'xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"'

async function buildMinimalIdml(): Promise<Uint8Array> {
  const story = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<idPkg:Story ${IDPKG} DOMVersion="19.0">`,
    '<Story Self="u100" StoryTitle="Main">',
    '<ParagraphStyleRange Self="heading" AppliedParagraphStyle="ParagraphStyle/Title">',
    '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Plain"><Content>Chapter One</Content></CharacterStyleRange>',
    '</ParagraphStyleRange>',
    '<ParagraphStyleRange Self="body" AppliedParagraphStyle="ParagraphStyle/Body">',
    '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Plain"><Content>In the beginning.</Content></CharacterStyleRange>',
    '</ParagraphStyleRange>',
    '</Story></idPkg:Story>',
  ].join('')
  const zip = new JSZip()
  zip.file('mimetype', IDML_MIME, { compression: 'STORE', createFolders: false })
  zip.file(
    'designmap.xml',
    `<?xml version="1.0" encoding="UTF-8"?><Document ${IDPKG}><idPkg:Story src="${STORY_PATH}"/></Document>`,
    { compression: 'DEFLATE', createFolders: false },
  )
  zip.file(
    'Resources/Styles.xml',
    `<?xml version="1.0"?><idPkg:Styles ${IDPKG}></idPkg:Styles>`,
    { compression: 'DEFLATE', createFolders: false },
  )
  zip.file(STORY_PATH, story, { compression: 'DEFLATE', createFolders: false })
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

let tdb: TestDb
let bucket: ReturnType<typeof makeStubBucket>

function makeEnv() {
  return {
    AQUILLA_PG: tdb.db,
    SYNC_SECRET_KEY: SECRET,
    BASE_URL: 'https://aquilla.app',
    SNAPSHOTS: bucket as unknown as R2Bucket,
  }
}

beforeEach(async () => {
  resetVirtualSourceCacheForTests()
  tdb = await makeTestDb({
    projects: [{ id: PROJECT, name: 'Pkg Project', created_by: 1, org_id: null }],
    project_members: [{ project_id: PROJECT, user_id: 1, role_level: 600 }],
  })
  bucket = makeStubBucket()
  await tdb.pg.query(
    `INSERT INTO users (id, username, email, password_hash) VALUES (1, 'lead', 'lead@x.com', 'h')
     ON CONFLICT (id) DO NOTHING`,
  )
  await tdb.pg.query(
    `INSERT INTO lanes (id, project_id, role, legacy_tag, language, position)
     VALUES ('frlane1', $1, 'target', 'fr', 'fr', 1)`,
    [PROJECT],
  )
})

afterEach(async () => {
  await tdb?.close()
})

async function createPat(): Promise<string> {
  const { token, tokenHash, tokenPrefix } = await mintApiToken()
  await tdb.pg.query(
    `INSERT INTO api_credentials (id, user_id, name, token_prefix, token_hash, mode, org_id, project_id)
     VALUES ($1, '1', 'test', $2, $3, 'act', NULL, $4)`,
    [CRED_ID, tokenPrefix, tokenHash, PROJECT],
  )
  return token
}

describe('server-side DOCX & IDML package export', () => {
  it('DOCX virtual Phase B source: injects translations with ?inject=1 and on external /export, preserves raw-sidecar by default and on ?mode=raw', async () => {
    const rawBytes = await buildMinimalDocx(['Hello world.', 'Second paragraph.'])
    const parsedStrings = await extractDocxStrings(
      rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength) as ArrayBuffer,
    )
    expect(parsedStrings.map((s) => s.original)).toEqual(['Hello world.', 'Second paragraph.'])

    const env = makeEnv()
    const syncToken = await makeTestToken(SECRET, {
      projectId: PROJECT,
      fileId: FILE_DOCX,
      userId: 1,
      role: 600,
      username: 'lead',
    })

    await tdb.pg.query(
      `INSERT INTO files (id, project_id, name, event_id) VALUES ($1, $2, 'doc.docx', 'ev-f-docx')`,
      [FILE_DOCX, PROJECT],
    )
    await bucket.put('blobs/doc.docx', rawBytes)
    await tdb.pg.query(
      `INSERT INTO file_source_blobs (file_id, project_id, format, raw_source, r2_key, created_at)
       VALUES ($1, $2, 'docx', NULL, 'blobs/doc.docx', 0)`,
      [FILE_DOCX, PROJECT],
    )

    const revRes = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_DOCX}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({
          artifactSha256: 'a'.repeat(64),
          stamp: 'docx@1',
          virtual: true,
          finalizeFollows: true,
          returnCellIds: true,
          units: parsedStrings.map((s, i) => ({
            unitKey: `docx:p${i}`,
            positional: false,
            text: s.original,
            html: s.originalHtml,
            canonicalRef: s.group,
            sequenceIndex: i,
            metadata: s.metadata,
          })),
        }),
      }),
      env,
    )
    expect(revRes?.status).toBe(200)
    const revBody = (await revRes!.json()) as { cellIds: Record<string, string> }
    const firstCellId = revBody.cellIds['docx:p0']
    expect(firstCellId).toBeTruthy()

    const finRes = await handleBulkImportRequest(
      new Request('https://x/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({ projectId: PROJECT, fileId: FILE_DOCX, cells: [], complete: true }),
      }),
      env,
    )
    expect(finRes?.status).toBe(200)

    // Untouched DOCX with ?inject=1 stays byte-identical raw-sidecar.
    const untouchedRes = (await handleExportSourceRequest(
      new Request(
        `https://x/api/v1/projects/${PROJECT}/files/${FILE_DOCX}/source?lane=fr&inject=1`,
        { headers: { Authorization: `Bearer ${syncToken}` } },
      ),
      env,
    ))!
    expect(untouchedRes.status).toBe(200)
    expect(untouchedRes.headers.get('X-Export-Mode')).toBe('raw-sidecar')
    expect(new Uint8Array(await untouchedRes.arrayBuffer())).toEqual(rawBytes)

    // Add an unvalidated target translation for paragraph 0.
    await tdb.pg.query(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, value_html, event_id, last_edit_at, lane_id, validated)
       VALUES ($1, $2, $3, 'target', 'Bonjour le monde.', '<p><b>Bonjour</b> le monde.</p>', 'ev-t1', 100, 'frlane1', 0)`,
      [PROJECT, FILE_DOCX, firstCellId],
    )

    // Default internal /source (without ?inject=1) preserves SPA raw-sidecar contract.
    const defaultRes = (await handleExportSourceRequest(
      new Request(
        `https://x/api/v1/projects/${PROJECT}/files/${FILE_DOCX}/source?lane=fr`,
        { headers: { Authorization: `Bearer ${syncToken}` } },
      ),
      env,
    ))!
    expect(defaultRes.status).toBe(200)
    expect(defaultRes.headers.get('X-Export-Mode')).toBe('raw-sidecar')
    expect(new Uint8Array(await defaultRes.arrayBuffer())).toEqual(rawBytes)

    // ?validated=1 excludes the unvalidated translation -> raw-sidecar.
    const valExcluded = (await handleExportSourceRequest(
      new Request(
        `https://x/api/v1/projects/${PROJECT}/files/${FILE_DOCX}/source?lane=fr&inject=1&validated=1`,
        { headers: { Authorization: `Bearer ${syncToken}` } },
      ),
      env,
    ))!
    expect(valExcluded.status).toBe(200)
    expect(valExcluded.headers.get('X-Export-Mode')).toBe('raw-sidecar')

    // ?inject=1 (unfiltered) injects translation into valid DOCX bytes.
    const injectedRes = (await handleExportSourceRequest(
      new Request(
        `https://x/api/v1/projects/${PROJECT}/files/${FILE_DOCX}/source?lane=fr&inject=1`,
        { headers: { Authorization: `Bearer ${syncToken}` } },
      ),
      env,
    ))!
    expect(injectedRes.status).toBe(200)
    expect(injectedRes.headers.get('X-Export-Mode')).toBe('server-injected')
    const injectedBytes = new Uint8Array(await injectedRes.arrayBuffer())
    const reparsed = await extractDocxStrings(
      injectedBytes.buffer.slice(injectedBytes.byteOffset, injectedBytes.byteOffset + injectedBytes.byteLength) as ArrayBuffer,
    )
    expect(reparsed.map((s) => s.original)).toEqual(['Bonjour le monde.', 'Second paragraph.'])

    // Mark validated -> ?validated=1 now injects, and external /export injects by default.
    await tdb.pg.query(`UPDATE cells SET validated = 1 WHERE cell_id = $1`, [firstCellId])
    const pat = await createPat()
    const extRes = (await handleExternalExportRequest(
      new Request(
        `https://x/api/v1/external/projects/${PROJECT}/files/${FILE_DOCX}/export?lane=frlane1&validated=1`,
        { headers: { Authorization: `Bearer ${pat}` } },
      ),
      env,
    ))!
    expect(extRes.status).toBe(200)
    expect(extRes.headers.get('X-Export-Mode')).toBe('server-injected')
    const extBytes = new Uint8Array(await extRes.arrayBuffer())
    const extReparsed = await extractDocxStrings(
      extBytes.buffer.slice(extBytes.byteOffset, extBytes.byteOffset + extBytes.byteLength) as ArrayBuffer,
    )
    expect(extReparsed[0].original).toBe('Bonjour le monde.')

    // External ?mode=raw still returns original upload verbatim.
    const extRaw = (await handleExternalExportRequest(
      new Request(
        `https://x/api/v1/external/projects/${PROJECT}/files/${FILE_DOCX}/export?lane=frlane1&mode=raw`,
        { headers: { Authorization: `Bearer ${pat}` } },
      ),
      env,
    ))!
    expect(extRaw.status).toBe(200)
    expect(extRaw.headers.get('X-Export-Mode')).toBe('raw-sidecar')
    expect(new Uint8Array(await extRaw.arrayBuffer())).toEqual(rawBytes)
  })

  it('DOCX materialized source: returns byte-identical raw-sidecar when untouched', async () => {
    const rawBytes = await buildMinimalDocx(['Materialized source.'])
    const env = makeEnv()
    const syncToken = await makeTestToken(SECRET, {
      projectId: PROJECT,
      fileId: FILE_DOCX,
      userId: 1,
      role: 600,
      username: 'lead',
    })
    await tdb.pg.query(
      `INSERT INTO files (id, project_id, name, event_id) VALUES ($1, $2, 'mat.docx', 'ev-mat')`,
      [FILE_DOCX, PROJECT],
    )
    await bucket.put('blobs/mat.docx', rawBytes)
    await tdb.pg.query(
      `INSERT INTO file_source_blobs (file_id, project_id, format, raw_source, r2_key, created_at)
       VALUES ($1, $2, 'docx', NULL, 'blobs/mat.docx', 0)`,
      [FILE_DOCX, PROJECT],
    )
    await tdb.pg.query(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, last_edit_at, lane_id)
       VALUES ($1, $2, 'c-mat-1', 'source', 'Materialized source.', 'ev-ms1', 0, (SELECT aquilla_test_resolve_source_lane($1)))`,
      [PROJECT, FILE_DOCX],
    )
    const res = (await handleExportSourceRequest(
      new Request(
        `https://x/api/v1/projects/${PROJECT}/files/${FILE_DOCX}/source?lane=fr&inject=1`,
        { headers: { Authorization: `Bearer ${syncToken}` } },
      ),
      env,
    ))!
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Export-Mode')).toBe('raw-sidecar')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(rawBytes)
  })

  it('IDML virtual source: exports valid translated IDML on ?inject=1 and external /export, byte-identical when untouched', async () => {
    const rawBytes = await buildMinimalIdml()
    const parsed = await parseIdml(rawBytes)
    const heading = parsed.units.find((u) => u.locator.elementId === 'heading')!
    expect(heading).toBeTruthy()

    const env = makeEnv()
    const syncToken = await makeTestToken(SECRET, {
      projectId: PROJECT,
      fileId: FILE_IDML,
      userId: 1,
      role: 600,
      username: 'lead',
    })
    await tdb.pg.query(
      `INSERT INTO files (id, project_id, name, event_id) VALUES ($1, $2, 'book.idml', 'ev-f-idml')`,
      [FILE_IDML, PROJECT],
    )
    await bucket.put('blobs/book.idml', rawBytes)
    await tdb.pg.query(
      `INSERT INTO file_source_blobs (file_id, project_id, format, raw_source, r2_key, created_at)
       VALUES ($1, $2, 'idml', NULL, 'blobs/book.idml', 0)`,
      [FILE_IDML, PROJECT],
    )

    const revRes = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_IDML}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({
          artifactSha256: 'b'.repeat(64),
          stamp: 'idml@2',
          virtual: true,
          finalizeFollows: true,
          returnCellIds: true,
          units: parsed.units.map((unit, i) => ({
            unitKey: unit.id,
            positional: false,
            text: unit.sourceText,
            html: unit.sourceHtml,
            sequenceIndex: i,
            metadata: {
              idml: unit.metadata,
              aquillaImport: { sourceLocator: unit.locator },
            },
          })),
        }),
      }),
      env,
    )
    expect(revRes?.status).toBe(200)
    const revBody = (await revRes!.json()) as { cellIds: Record<string, string> }
    const headingCellId = revBody.cellIds[heading.id]
    await handleBulkImportRequest(
      new Request('https://x/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({ projectId: PROJECT, fileId: FILE_IDML, cells: [], complete: true }),
      }),
      env,
    )

    // Untouched IDML -> raw-sidecar byte-identical.
    const untouchedRes = (await handleExportSourceRequest(
      new Request(
        `https://x/api/v1/projects/${PROJECT}/files/${FILE_IDML}/source?lane=fr&inject=1`,
        { headers: { Authorization: `Bearer ${syncToken}` } },
      ),
      env,
    ))!
    expect(untouchedRes.status).toBe(200)
    expect(untouchedRes.headers.get('X-Export-Mode')).toBe('raw-sidecar')
    expect(new Uint8Array(await untouchedRes.arrayBuffer())).toEqual(rawBytes)

    // Seed protected HTML translation for heading.
    const targetHtml = renderIdmlUnitHtml({
      ...heading,
      slots: heading.slots.map((slot, index) => ({
        ...slot,
        text: slot.editable ? (index === 0 ? 'Chapitre Un' : '') : slot.text,
      })),
    })
    await tdb.pg.query(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, value_html, event_id, last_edit_at, lane_id, validated)
       VALUES ($1, $2, $3, 'target', 'Chapitre Un', $4, 'ev-idml-t1', 100, 'frlane1', 1)`,
      [PROJECT, FILE_IDML, headingCellId, targetHtml],
    )

    // Internal /source?inject=1 also injects IDML cleanly.
    const internalRes = (await handleExportSourceRequest(
      new Request(
        `https://x/api/v1/projects/${PROJECT}/files/${FILE_IDML}/source?lane=fr&inject=1`,
        { headers: { Authorization: `Bearer ${syncToken}` } },
      ),
      env,
    ))!
    expect(internalRes.status).toBe(200)
    expect(internalRes.headers.get('X-Export-Mode')).toBe('server-injected')

    const pat = await createPat()
    const extRes = (await handleExternalExportRequest(
      new Request(
        `https://x/api/v1/external/projects/${PROJECT}/files/${FILE_IDML}/export?lane=frlane1`,
        { headers: { Authorization: `Bearer ${pat}` } },
      ),
      env,
    ))!
    expect(extRes.status).toBe(200)
    expect(extRes.headers.get('X-Export-Mode')).toBe('server-injected')

    const outBytes = new Uint8Array(await extRes.arrayBuffer())
    const diagnostics = await validateExport(outBytes, parsed.manifest)
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([])

    const outZip = await JSZip.loadAsync(outBytes)
    const outStory = await outZip.file(STORY_PATH)!.async('string')
    expect(outStory).toContain('<Content>Chapitre Un</Content>')
    expect(outStory).toContain('<Content>In the beginning.</Content>')
  })

  it('DOCX server export resolves BCP-47 language from lanes.lang_code / lanes.language without hitting a nonexistent projects.target_language column', async () => {
    const rawBytes = await buildMinimalDocx(['Hello?'])
    const parsedStrings = await extractDocxStrings(
      rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength) as ArrayBuffer,
    )
    const env = makeEnv()

    // Seed three lanes covering: explicit lang_code override, derived language
    // name, and an unnamed lane (null language & lang_code).
    await tdb.pg.query(
      `INSERT INTO lanes (id, project_id, role, legacy_tag, language, lang_code, position) VALUES
         ('frca1111', $1, 'target', 'frca', 'French', 'fr-CA', 2),
         ('frname22', $1, 'target', 'frname', 'French', NULL, 3),
         ('blank333', $1, 'target', 'blank', NULL, NULL, 4)`,
      [PROJECT],
    )

    const syncToken = await makeTestToken(SECRET, {
      projectId: PROJECT,
      fileId: FILE_DOCX,
      userId: 1,
      role: 600,
      username: 'lead',
    })
    await tdb.pg.query(
      `INSERT INTO files (id, project_id, name, event_id) VALUES ($1, $2, 'lang.docx', 'ev-f-lang')`,
      [FILE_DOCX, PROJECT],
    )
    await bucket.put('blobs/lang.docx', rawBytes)
    await tdb.pg.query(
      `INSERT INTO file_source_blobs (file_id, project_id, format, raw_source, r2_key, created_at)
       VALUES ($1, $2, 'docx', NULL, 'blobs/lang.docx', 0)`,
      [FILE_DOCX, PROJECT],
    )

    const revRes = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_DOCX}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({
          artifactSha256: 'c'.repeat(64),
          stamp: 'docx@1',
          virtual: true,
          finalizeFollows: true,
          returnCellIds: true,
          units: parsedStrings.map((s, i) => ({
            unitKey: `docx:lang:${i}`,
            positional: false,
            text: s.original,
            html: s.originalHtml,
            canonicalRef: s.group,
            sequenceIndex: i,
            metadata: s.metadata,
          })),
        }),
      }),
      env,
    )
    const cellId = ((await revRes!.json()) as { cellIds: Record<string, string> }).cellIds['docx:lang:0']
    await handleBulkImportRequest(
      new Request('https://x/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({ projectId: PROJECT, fileId: FILE_DOCX, cells: [], complete: true }),
      }),
      env,
    )

    for (const [laneId, evId] of [
      ['frca1111', 'ev-l-1'],
      ['frname22', 'ev-l-2'],
      ['blank333', 'ev-l-3'],
    ]) {
      await tdb.pg.query(
        `INSERT INTO cells (project_id, file_id, cell_id, side, value, value_html, event_id, last_edit_at, lane_id, validated)
         VALUES ($1, $2, $3, 'target', 'Bonjour ?', '<p>Bonjour ?</p>', $4, 100, $5, 1)`,
        [PROJECT, FILE_DOCX, cellId, evId, laneId],
      )
    }

    const readDocXml = async (laneTag: string) => {
      const res = (await handleExportSourceRequest(
        new Request(
          `https://x/api/v1/projects/${PROJECT}/files/${FILE_DOCX}/source?lane=${laneTag}&inject=1`,
          { headers: { Authorization: `Bearer ${syncToken}` } },
        ),
        env,
      ))!
      expect(res.status).toBe(200)
      expect(res.headers.get('X-Export-Mode')).toBe('server-injected')
      const zip = await JSZip.loadAsync(new Uint8Array(await res.arrayBuffer()))
      return zip.file('word/document.xml')!.async('string')
    }

    // 1. lang_code override wins + French NBSP spacing before `?`.
    const frCaXml = await readDocXml('frca')
    expect(frCaXml).toContain('<w:lang w:val="fr-CA"/>')
    expect(frCaXml).toContain('Bonjour\u00A0?')

    // 2. Display language "French" derives BCP-47 "fr" (not invalid "French").
    const frNameXml = await readDocXml('frname')
    expect(frNameXml).toContain('<w:lang w:val="fr"/>')
    expect(frNameXml).toContain('Bonjour\u00A0?')

    // 3. Blank lane succeeds cleanly with no <w:lang> tag and normal spacing.
    const blankXml = await readDocXml('blank')
    expect(blankXml).not.toContain('<w:lang')
    expect(blankXml).toContain('Bonjour ?')
  })

  it('IDML server export runs Biblica partner normalizers (apostrophe glue + bold punctuation reflow) identically to browser export', async () => {
    const biblicaStory = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      `<idPkg:Story ${IDPKG} DOMVersion="19.0">`,
      '<Story Self="u200" StoryTitle="StudyNotes">',
      // Note 1: bold key term + plain body (tests moveBoldPunctuationSpilloverToBody).
      '<ParagraphStyleRange Self="note-bold" AppliedParagraphStyle="ParagraphStyle/intro%3aip">',
      '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/k_xt"><Content>David</Content></CharacterStyleRange>',
      '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/$ID/[No character style]"><Content> The king</Content></CharacterStyleRange>',
      '</ParagraphStyleRange>',
      // Note 2: Biblica source-serif apostrophe glue + untranslated English follower.
      '<ParagraphStyleRange Self="note-glue" AppliedParagraphStyle="ParagraphStyle/intro%3aip">',
      '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/$ID/[No character style]"><Content>Aaron</Content></CharacterStyleRange>',
      '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/source%20serif"><Content>ʼ</Content></CharacterStyleRange>',
      '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/$ID/[No character style]"><Content>s walking stick</Content></CharacterStyleRange>',
      '</ParagraphStyleRange>',
      '</Story></idPkg:Story>',
    ].join('')

    const zip = new JSZip()
    zip.file('mimetype', IDML_MIME, { compression: 'STORE', createFolders: false })
    zip.file(
      'designmap.xml',
      `<?xml version="1.0" encoding="UTF-8"?><Document ${IDPKG}><idPkg:Story src="${STORY_PATH}"/></Document>`,
      { compression: 'DEFLATE', createFolders: false },
    )
    zip.file(
      'Resources/Styles.xml',
      `<?xml version="1.0"?><idPkg:Styles ${IDPKG}></idPkg:Styles>`,
      { compression: 'DEFLATE', createFolders: false },
    )
    zip.file(STORY_PATH, biblicaStory, { compression: 'DEFLATE', createFolders: false })
    const rawBytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })

    const parsed = await parseIdml(rawBytes)
    const boldUnit = parsed.units.find((u) => u.locator.elementId === 'note-bold')!
    const glueUnit = parsed.units.find((u) => u.locator.elementId === 'note-glue')!
    expect(boldUnit).toBeTruthy()
    expect(glueUnit).toBeTruthy()

    const env = makeEnv()
    const syncToken = await makeTestToken(SECRET, {
      projectId: PROJECT,
      fileId: FILE_IDML,
      userId: 1,
      role: 600,
      username: 'lead',
    })
    await tdb.pg.query(
      `INSERT INTO files (id, project_id, name, event_id) VALUES ($1, $2, 'biblica-notes.idml', 'ev-f-bib')`,
      [FILE_IDML, PROJECT],
    )
    await bucket.put('blobs/biblica-notes.idml', rawBytes)
    await tdb.pg.query(
      `INSERT INTO file_source_blobs (file_id, project_id, format, raw_source, r2_key, created_at)
       VALUES ($1, $2, 'idml', NULL, 'blobs/biblica-notes.idml', 0)`,
      [FILE_IDML, PROJECT],
    )

    const revRes = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_IDML}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({
          artifactSha256: 'd'.repeat(64),
          stamp: 'idml@2',
          virtual: true,
          finalizeFollows: true,
          returnCellIds: true,
          units: parsed.units.map((unit, i) => ({
            unitKey: unit.id,
            positional: false,
            text: unit.sourceText,
            html: unit.sourceHtml,
            sequenceIndex: i,
            metadata: {
              idml: unit.metadata,
              aquillaImport: { sourceLocator: unit.locator },
              biblica: { version: 1, contentType: 'notes' },
            },
          })),
        }),
      }),
      env,
    )
    expect(revRes?.status).toBe(200)
    const cellIds = ((await revRes!.json()) as { cellIds: Record<string, string> }).cellIds
    await handleBulkImportRequest(
      new Request('https://x/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({ projectId: PROJECT, fileId: FILE_IDML, cells: [], complete: true }),
      }),
      env,
    )

    // Bold punctuation spillover: "Davi." in key-term run + " O rei" in plain run.
    const boldTargetHtml = renderIdmlUnitHtml({
      ...boldUnit,
      slots: boldUnit.slots.map((slot, i) => ({
        ...slot,
        text: i === 0 ? 'Davi.' : ' O rei',
      })),
    })
    // Apostrophe glue copied from source + untranslated English tail "s walking stick".
    const glueTargetHtml = renderIdmlUnitHtml({
      ...glueUnit,
      slots: glueUnit.slots.map((slot, i) => ({
        ...slot,
        text: i === 0 ? 'O cajado de Arão' : i === 1 ? 'ʼ' : 's walking stick',
      })),
    })

    await tdb.pg.query(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, value_html, event_id, last_edit_at, lane_id, validated) VALUES
         ($1, $2, $3, 'target', 'Davi. O rei', $4, 'ev-bib-1', 100, 'frlane1', 1),
         ($1, $2, $5, 'target', 'O cajado de Arão', $6, 'ev-bib-2', 100, 'frlane1', 1)`,
      [PROJECT, FILE_IDML, cellIds[boldUnit.id], boldTargetHtml, cellIds[glueUnit.id], glueTargetHtml],
    )

    const pat = await createPat()
    const extRes = (await handleExternalExportRequest(
      new Request(
        `https://x/api/v1/external/projects/${PROJECT}/files/${FILE_IDML}/export?lane=frlane1`,
        { headers: { Authorization: `Bearer ${pat}` } },
      ),
      env,
    ))!
    expect(extRes.status).toBe(200)
    expect(extRes.headers.get('X-Export-Mode')).toBe('server-injected')

    const outBytes = new Uint8Array(await extRes.arrayBuffer())
    const diagnostics = await validateExport(outBytes, parsed.manifest)
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([])

    const outZip = await JSZip.loadAsync(outBytes)
    const outStory = await outZip.file(STORY_PATH)!.async('string')
    // 1. Period moved out of bold k_xt run onto plain body run.
    expect(outStory).toContain('AppliedCharacterStyle="CharacterStyle/k_xt"><Content>Davi</Content>')
    expect(outStory).toContain('AppliedCharacterStyle="CharacterStyle/$ID/[No character style]"><Content>. O rei</Content>')
    // 2. Apostrophe glue and untranslated English follower both stripped.
    expect(outStory).toContain('<Content>O cajado de Arão</Content>')
    expect(outStory).not.toContain('ʼ')
    expect(outStory).not.toContain('s walking stick')
  })
})
