// What Copy and Share hand to the phone (q270): the text of one or more lines for the clipboard, and a whole file in
// one of Export's four formats for the share sheet. Hidden lines are left out, as on screen.

import type { Chapter, FileInfo, Line } from './types'

/** One line: its text. Several: one per row, verse number first, so a pasted passage still reads. */
export function passageText(lines: Line[], half: 'source' | 'target'): string {
  const rows = lines.filter((l) => l[half].trim() !== '')
  if (rows.length === 1 && lines.length === 1) return rows[0]![half]
  return rows.map((l) => (l.verse !== undefined ? `${l.verse} ${l[half]}` : l[half])).join('\n')
}

export type ExportFormat = 'usfm' | 'text' | 'html' | 'tsv'

export type ExportedFile = { fileName: string; mimeType: string; contents: string }

export type ExportSource = { file: FileInfo; chapters: { chapter: Chapter; lines: Line[] }[] }

// Paratext book codes for the books the phone knows by name; anything else gets the first three letters
const BOOK_CODES: Record<string, string> = { Genesis: 'GEN', Exodus: 'EXO', Ruth: 'RUT', Psalms: 'PSA', Proverbs: 'PRO', Isaiah: 'ISA', Matthew: 'MAT', Mark: 'MRK', Luke: 'LUK', John: 'JHN', Acts: 'ACT', Romans: 'ROM' }

const EXTENSIONS: Record<ExportFormat, string> = { usfm: 'usfm', text: 'txt', html: 'html', tsv: 'tsv' }
const MIME: Record<ExportFormat, string> = { usfm: 'text/plain', text: 'text/plain', html: 'text/html', tsv: 'text/tab-separated-values' }

export function exportFile({ file, chapters }: ExportSource, format: ExportFormat): ExportedFile {
  const name = `${file.book} ${file.targetLanguage}`.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-')
  return { fileName: `${name}.${EXTENSIONS[format]}`, mimeType: MIME[format], contents: render({ file, chapters }, format) }
}

/** Bytes the file will take, for the Share button's label. */
export function byteSize(text: string): number {
  let bytes = 0
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return bytes
}

function render({ file, chapters }: ExportSource, format: ExportFormat): string {
  const oneLine = (s: string) => s.replace(/[\t\r\n]+/g, ' ').trim()
  switch (format) {
    case 'usfm': {
      const code = BOOK_CODES[file.book] ?? file.book.slice(0, 3).toUpperCase()
      const out = [`\\id ${code} ${file.targetLanguage}`, `\\h ${file.targetBook}`, `\\mt1 ${file.targetBook}`]
      for (const { chapter, lines } of chapters) {
        out.push(`\\c ${chapter.number}`)
        for (const l of lines) {
          if (l.kind === 'heading') out.push(`\\s1 ${oneLine(l.target)}`.trimEnd())
          else out.push(`\\v ${l.verse ?? ''} ${oneLine(l.target)}`.trimEnd())
        }
      }
      return out.join('\n') + '\n'
    }
    case 'text': {
      const out = [file.targetBook, '']
      for (const { chapter, lines } of chapters) {
        out.push(chapter.targetTitle)
        for (const l of lines) {
          const text = l.target.trim() !== '' ? l.target : l.source
          out.push(l.kind === 'heading' ? text : `${l.verse ?? ''} ${text}`)
        }
        out.push('')
      }
      return out.join('\n')
    }
    case 'html': {
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const body: string[] = [`<h1>${esc(file.targetBook)}</h1>`]
      for (const { chapter, lines } of chapters) {
        body.push(`<h2>${esc(chapter.targetTitle)}</h2>`)
        const verses: string[] = []
        for (const l of lines) {
          const untranslated = l.target.trim() === ''
          const text = esc(untranslated ? l.source : l.target)
          if (l.kind === 'heading') body.push(`<h3>${text}</h3>`)
          else verses.push(`<sup>${l.verse ?? ''}</sup>${untranslated ? `<i class="un">${text}</i>` : text}`)
        }
        body.push(`<p>${verses.join(' ')}</p>`)
      }
      return `<!doctype html>\n<html><head><meta charset="utf-8"><title>${esc(file.targetBook)}</title><style>body{font-family:Georgia,serif;max-width:40em;margin:2em auto;line-height:1.7;padding:0 1em}sup{color:#0E6EAC;font-weight:bold;margin-right:.2em}.un{color:#647089}</style></head><body>\n${body.join('\n')}\n</body></html>\n`
    }
    case 'tsv': {
      const out = ['Reference\tSource\tTranslation']
      for (const { chapter, lines } of chapters) {
        for (const l of lines) out.push(`${l.kind === 'heading' ? `${chapter.title} heading` : `${chapter.title}:${l.verse ?? ''}`}\t${oneLine(l.source)}\t${oneLine(l.target)}`)
      }
      return out.join('\n') + '\n'
    }
  }
}
