// New source text read by the website's importers (Dec 16): Word, subtitles, USFM with headings, Paratext .zip, a
// published Bible, Open Bible Stories, and another project's source; what goes to the server for each.

import { afterAll, describe, expect, test } from 'bun:test'
import JSZip from 'jszip'
import { HttpServer } from '../src/data/httpServer'
import { setFetcher, type Fetcher } from '../src/data/net'
import { obsFile } from '../src/data/obs'
import { filterTranslations, testamentOf } from '../src/data/publishedBible'
import { importFileOf, importProblem, parsedCounts, parseSource } from '../src/data/sourceParse'
import { MemoryStorage } from '../src/data/storage'
import { filesToSend, PASTED, pickedLines, readPickedSource } from '../src/components/import/logic'

const USFM = '\\id RUT\n\\h Ruth\n\\mt1 Ruth\n\\c 1\n\\s1 Naomi loses her family\n\\p\n\\v 1 In the days when the judges ruled.\n\\v 2 The name of the man was Elimelech.\n'

async function docx(paragraphs: string[]): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`)
  return zip.generateAsync({ type: 'uint8array' })
}

describe('reading a picked file the website’s way', () => {
  test('USFM keeps its section headings and titles as their own lines', async () => {
    const [ruth] = await parseSource({ name: 'ruth.usfm', text: USFM })
    expect(ruth!.bookCode).toBe('RUT')
    expect(ruth!.strings.map((s) => s.type)).toEqual(['paratext', 'paratext', 'heading', 'verse', 'verse'])
    expect(parsedCounts(ruth!).headings).toBe(3)
    const file = importFileOf(ruth!)
    expect(file.cells[2]).toMatchObject({ value: 'Naomi loses her family', type: 'heading' })
    expect(file.cells[3]).toMatchObject({ value: 'In the days when the judges ruled.', type: 'verse', canonicalRef: 'RUT 1:1' })
    expect((file.cells[3]!.metadata as { aquillaImport: { profileId: string } }).aquillaImport.profileId).toBe('builtin:usfm')
  })

  test('Word: each paragraph’s sentences become lines', async () => {
    const [doc] = await parseSource({ name: 'Letter.docx', bytes: await docx(['Dear friends.', 'Grace to you.']) })
    expect(doc!.name).toBe('Letter')
    expect(doc!.strings.map((s) => s.original)).toEqual(['Dear friends.', 'Grace to you.'])
    expect(importFileOf(doc!).cells[0]!.paragraphStart).toBe(true)
  })

  test('Subtitles keep their timings and come in time-ordered', async () => {
    const [srt] = await parseSource({ name: 'ep1.srt', text: '1\n00:00:01,000 --> 00:00:02,500\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nBye\n' })
    const file = importFileOf(srt!)
    expect(file.orderedBy).toBe('time')
    expect(file.cells[0]).toMatchObject({ value: 'Hello', startMs: 1000, endMs: 2500 })
    const [vtt] = await parseSource({ name: 'ep1.vtt', text: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Anna>Shalom\n' })
    expect(parsedCounts(vtt!).speakers).toBe(1)
    expect(importFileOf(vtt!).cells[0]!.metadata).toMatchObject({ cast_name: 'Anna' })
  })

  test('A Paratext project .zip: each book its own file, in canonical order', async () => {
    const zip = new JSZip()
    zip.file('MyProj/Settings.xml', '<ScriptureText><FullName>My project</FullName><Language>Spanish</Language></ScriptureText>')
    zip.file('MyProj/41MRKMP.SFM', '\\id MRK\n\\c 1\n\\v 1 Principio del evangelio.\n')
    zip.file('MyProj/08RUTMP.SFM', '\\id RUT\n\\c 1\n\\v 1 En los días.\n')
    const files = await parseSource({ name: 'MyProj.zip', bytes: await zip.generateAsync({ type: 'uint8array' }) })
    expect(files.map((f) => f.bookCode)).toEqual(['RUT', 'MRK'])
    expect(files.map((f) => f.corpusMarker)).toEqual(['OT', 'NT'])
  })

  test('What stays on a computer says so', () => {
    expect(importProblem('book.idml')).toContain('computer')
    expect(importProblem('sheet.xlsx')).toContain('CSV')
    expect(importProblem('a.usfm')).toBeUndefined()
  })

  test('Pasted “1:1 words” keeps the phone’s reader and its named book; pasted USFM with \\id goes through the website’s', async () => {
    const verses = await readPickedSource(PASTED, { text: '1:1 In the beginning\n1:2 And the earth', size: 10 })
    expect(verses.kind).toBe('verses')
    const [f] = filesToSend(verses, 'GEN')
    expect(f!.cells.map((c) => c.canonicalRef)).toEqual(['GEN 1:1', 'GEN 1:2'])
    const usfm = await readPickedSource(PASTED, { text: USFM, size: 10 })
    expect(usfm.kind).toBe('files')
    expect(pickedLines(usfm)).toBe(5)
  })
})

describe('what goes to the server', () => {
  const posted: { url: string; body: { events: { kind: string; payload: Record<string, unknown> }[] } & Record<string, unknown> }[] = []
  const fake: Fetcher = async (url, init) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    posted.push({ url, body })
    const ok = (b: unknown) => ({ status: 200, ok: true, text: async () => JSON.stringify(b), headers: { get: () => null } })
    if (url.includes('/sync-token')) return ok({ token: 'tok', expiresIn: 900 }) as never
    if (url.endsWith('/events')) return ok({ accepted: [], rejected: [] }) as never
    if (url.endsWith('/link-source')) return ok({ seeded: false }) as never
    if (url.endsWith('/link/sync')) return ok({ ranSync: true }) as never
    // The file's original, kept beside it (PUT …/source)
    if (init.method === 'PUT' && url.endsWith('/source')) return ok({ artifactId: 'a', key: 'k', sha256: 's' }) as never
    return { status: 404, ok: false, text: async () => 'no', headers: { get: () => null } } as never
  }
  afterAll(() => setFetcher((u, i) => (globalThis as unknown as { fetch: Fetcher }).fetch(u, i)))

  const server = () => {
    setFetcher(fake)
    const s = new HttpServer('http://id', 'http://sync', 'Test')
    s.resume({ account: { id: '1', username: 'dev', email: '', name: 'Dev' }, token: 'jwt', server: 'http://id', syncBase: 'http://sync' })
    return s
  }

  test('a parsed file: file.create with its type and order, then chained cells with the website’s fields', async () => {
    posted.length = 0
    const [srt] = await parseSource({ name: 'ep1.srt', text: '1\n00:00:01,000 --> 00:00:02,500\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nBye\n' })
    const r = await server().importFile('p1', importFileOf(srt!), new MemoryStorage())
    const events = posted.filter((p) => p.url.endsWith('/events')).flatMap((p) => p.body.events)
    expect(r.count).toBe(2)
    expect(events[0]).toMatchObject({ kind: 'file.create', payload: { name: 'ep1', fileType: 'srt', orderedBy: 'time' } })
    expect(events[1]!.payload).toMatchObject({ value: 'Hello', startMs: 1000, endMs: 2500, anchorCellId: null, sequenceIndex: 0 })
    expect(events[2]!.payload).toMatchObject({ value: 'Bye', anchorCellId: events[1]!.payload.cellId, sequenceIndex: 1 })
  })

  test('another project’s source: linked live, and synced when the server’s first copy didn’t run', async () => {
    posted.length = 0
    const r = await server().linkSource('p1', 'up1')
    expect(r.filesIn).toBe(true)
    expect(posted[0]).toMatchObject({ url: 'http://id/api/v2/projects/p1/link-source', body: { sourceProjectId: 'up1', mode: 'live', consumes: 'source' } })
    expect(posted.some((p) => p.url === 'http://sync/api/v1/projects/p1/link/sync')).toBe(true)
  })
})

describe('published Bibles and Open Bible Stories', () => {
  test('translations are found by language or name; books sort into testaments', () => {
    const all = [{ id: 'BSB', name: 'Berean Standard Bible', englishName: 'Berean Standard Bible', shortName: 'BSB', language: 'eng', languageEnglishName: 'English' }, { id: 'spa_rv', name: 'Reina Valera', englishName: 'Reina Valera', shortName: 'RV', language: 'spa', languageEnglishName: 'Spanish' }] as never[]
    expect(filterTranslations(all, 'spanish').map((t: { id: string }) => t.id)).toEqual(['spa_rv'])
    expect(testamentOf({ order: 8 })).toBe('OT')
    expect(testamentOf({ order: 41 })).toBe('NT')
  })

  test('the stories come from Door43 as one file, a line per frame', async () => {
    const md = '# 1. The Creation\n\n![OBS Image](https://cdn.door43.org/obs/jpg/360px/obs-en-01-01.jpg)\n\nThis is how God made everything.\n\n![OBS Image](https://cdn.door43.org/obs/jpg/360px/obs-en-01-02.jpg)\n\nThen God said.\n'
    const get = (async (url: string) => {
      if (url.includes('/contents/')) return new Response(JSON.stringify([{ type: 'file', name: '01.md', path: 'content/01.md' }, { type: 'file', name: 'LICENSE.md', path: 'LICENSE.md' }]))
      return new Response(md)
    }) as typeof fetch
    const f = await obsFile(undefined, get)
    expect(f.name).toBe('Open Bible Stories')
    expect(f.strings.length).toBe(2)
    expect(importFileOf(f).cells[0]!.value).toContain('This is how God made everything.')
  })
})
