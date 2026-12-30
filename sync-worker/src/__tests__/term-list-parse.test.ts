import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { parseTermList } from '../external/term-list-parse'

const encode = (text: string) => new TextEncoder().encode(text)

describe('parseTermList', () => {
  // Each took minutes at this size when the patterns were quadratic.
  it.each([
    ['unclosed emphasis openers', ' *a'.repeat(700_000)],
    ['one long run of spaces', `a${' '.repeat(2_000_000)}b`],
  ])('reads %s in linear time', async (_name, line) => {
    expect((await parseTermList('terms.md', encode(line))).skippedLines).toBe(1)
  }, 20_000)

  it('still splits pairs around wide gaps and strips emphasis', async () => {
    const { concepts } = await parseTermList('terms.md', encode('- **grace**   -   *Gnade*\n- lord    →  Herr\n'))
    expect(concepts.map((c) => c.sourceTerm)).toEqual(['grace', 'lord'])
  })

  it('refuses an oversized Word part from its header, before inflating it', async () => {
    const zip = new JSZip().file('word/document.xml', new Uint8Array(60 * 1024 * 1024))
    // Uncompressible filler keeps the archive under the overall ratio limit.
    const filler = new Uint8Array(200_000).map((_, i) => (Math.imul(i, 2654435761) >>> 13) & 0xff)
    zip.file('word/media/a.bin', filler, { compression: 'STORE' })
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
    await expect(parseTermList('terms.docx', bytes)).rejects.toThrow(/too complex to read/)
  })
})
