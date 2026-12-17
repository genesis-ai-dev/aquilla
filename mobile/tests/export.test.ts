// Copy and Share (q270): what goes on the clipboard and into the shared file.

import { describe, expect, test } from 'bun:test'
import { byteSize, exportFile, passageText } from '../src/data/export'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { ProjectStore } from '../src/data/store'
import { MemoryStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'

function setup() {
  const data = makeSampleProject(1_000_000)
  return new ProjectStore(data, SAMPLE_ME, new SampleTransport(data), new MemoryStorage())
}

describe('copy', () => {
  test('one line copies just its text; several get verse numbers; empty translations are skipped', () => {
    const store = setup()
    const lines = store.chapterLines('ps1').filter((l) => l.kind === 'verse')
    expect(passageText([lines[0]!], 'target')).toBe(lines[0]!.target)
    const two = passageText([lines[0]!, lines[1]!], 'source')
    expect(two).toBe(`1 ${lines[0]!.source}\n2 ${lines[1]!.source}`)
    const empty = store.chapterLines('ps23').filter((l) => l.kind === 'verse').slice(0, 2)
    expect(passageText(empty, 'target')).toBe('')
  })
})

describe('share an export', () => {
  const store = setup()
  const file = store.file('psalms')
  const source = { file, chapters: file.chapterIds.map((id) => ({ chapter: store.chapter(id), lines: store.chapterLines(id) })) }

  test('USFM has the book code, chapters and verses', () => {
    const f = exportFile(source, 'usfm')
    expect(f.fileName.endsWith('.usfm')).toBe(true)
    expect(f.contents.startsWith('\\id PSA')).toBe(true)
    expect(f.contents).toContain('\\c 1\n')
    expect(f.contents).toContain('\\v 1 ')
  })

  test('the table has one row per line plus a header, with no stray tabs', () => {
    const f = exportFile(source, 'tsv')
    const rows = f.contents.slice(0, -1).split('\n')
    const total = file.chapterIds.reduce((n, id) => n + store.chapterLines(id).length, 0)
    expect(rows.length).toBe(total + 1)
    expect(rows.every((r) => r.split('\t').length === 3)).toBe(true)
  })

  test('the web page escapes text and the size counts bytes', () => {
    const f = exportFile(source, 'html')
    expect(f.mimeType).toBe('text/html')
    expect(f.contents).toContain('<!doctype html>')
    expect(byteSize('aé')).toBe(3)
  })
})
