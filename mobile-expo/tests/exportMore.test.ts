// Export's More formats: the website's own exporters fed from the phone's lines (data/exportMore.ts).

import { describe, expect, test } from 'bun:test'
import { captureText, cellsForExport, exportBaseName, makeMore, type MoreOptions } from '../src/data/exportMore'
import { readZip, zipFiles } from '../src/data/zip'
import type { CellRow } from '../src/data/cells'
import type { Line } from '../src/data/types'

const line = (cellId: string, source: string, target: string, extra: Partial<Line> = {}): Line =>
  ({ id: `f1|${cellId}`, chapterId: 'c1', kind: 'verse', verse: 1, source, target, isAiDraft: false, validations: [], comments: [], commentsResolved: false, history: [], isHidden: false, rev: 1, ...extra }) as Line

const row = (cellId: string, side: 'source' | 'target', value: string, extra: Partial<CellRow> = {}): CellRow =>
  ({ cellId, side, value, type: 'cue', canonicalRef: null, eventId: 'e', sourceEventId: null, lastEditor: null, lastEditAt: 1, validated: false, ...extra }) as CellRow

const opts: MoreOptions = { baseName: 'Ruth-Spanish', fileTitle: 'Rut', file: { sourceLanguage: 'en', targetLanguage: 'es' }, validatedOnly: false, zip: zipFiles }

describe('More formats', () => {
  test('Word: a real .docx with the translation, and the source for an empty line', async () => {
    const cells = cellsForExport('f1', [line('a', 'In the days', 'En los días'), line('b', 'There was a famine', '')])
    const made = await makeMore('docx', cells, opts)
    expect(made.fileName).toBe('Ruth-Spanish.docx')
    const zip = await readZip(made.bytes!)
    const doc = (await zip.text('word/document.xml'))!
    expect(doc).toContain('En los días')
    expect(doc).toContain('There was a famine')
  })

  test('Subtitles take their timings from the server rows; the phone’s unsent words win', async () => {
    const lines = [line('a', 'Hello', 'Hola (phone)'), line('b', 'Bye', 'Adiós')]
    const rows = [row('a', 'source', 'Hello', { startMs: 1000, endMs: 2500 }), row('a', 'target', 'Hola'), row('b', 'source', 'Bye', { startMs: 3000, endMs: 4000 }), row('b', 'target', 'Adiós', { valueHtml: '<b>Adiós</b>' })]
    const cells = cellsForExport('f1', lines, rows)
    expect(cells[0]!.translatedHtml).toBeUndefined()
    expect(cells[1]!.translatedHtml).toBe('<b>Adiós</b>')
    const srt = await makeMore('srt', cells, opts)
    expect(srt.text).toContain('00:00:01,000 --> 00:00:02,500')
    expect(srt.text).toContain('Hola (phone)')
    const vtt = await makeMore('vtt', cells, opts)
    expect(vtt.text!.startsWith('WEBVTT')).toBe(true)
  })

  test('Subtitles without timings say so instead of an empty file', async () => {
    await expect(makeMore('srt', cellsForExport('f1', [line('a', 'x', 'y')]), opts)).rejects.toThrow('no timings')
  })

  test('Only validated lines leaves the others out, as on the website; hidden lines never go', async () => {
    const cells = cellsForExport('f1', [
      line('a', 'One', 'Uno', { validations: [{ by: 'ana', at: 1 }] }),
      line('b', 'Two', 'Dos'),
      line('c', 'Three', 'Tres', { isHidden: true, validations: [{ by: 'ana', at: 1 }] }),
    ])
    const all = await makeMore('csv', cells, opts)
    expect(all.text).toContain('Dos')
    expect(all.text).not.toContain('Tres')
    const validated = await makeMore('csv', cells, { ...opts, validatedOnly: true })
    expect(validated.text).toContain('Uno')
    expect(validated.text).not.toContain('Dos')
  })

  test('Markdown, XLIFF, TMX and the translation-only text come out with the words', async () => {
    const cells = cellsForExport('f1', [line('a', 'One', 'Uno')])
    for (const f of ['md', 'xlf', 'tmx', 'dump'] as const) expect((await makeMore(f, cells, opts)).text).toContain('Uno')
  })

  test('captureText gives the phone’s Blob back afterwards, even when the exporter throws', () => {
    const before = globalThis.Blob
    expect(captureText(() => new Blob(['a', 'b']))).toBe('ab')
    expect(() => captureText(() => { throw new Error('x') })).toThrow('x')
    expect(globalThis.Blob).toBe(before)
  })

  test('file names are safe', () => {
    expect(exportBaseName('Rut 1:1?', 'Español')).toBe('Rut-11-Español')
  })
})
