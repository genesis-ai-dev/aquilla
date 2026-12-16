// Subtitles into source lines (the website's Sources menu "Extract subtitles": lib/timeline/subtitle-source-import.ts):
// a .vtt, .srt or .sbv file's cues become the file's source lines, one `source.cell.create` (type "cue") each, timed,
// chained after the file's last cell. Only for a file that has its film's media line and no source lines yet: adding
// to existing lines would double them. The website's parsers need a package the phone doesn't carry, so the cue
// reading is here, to the same rules (times to the millisecond with Math.round; a cue without both times is untimed).

export type Cue = { text: string; startMs?: number; endMs?: number }

/** "00:01:02.345", "01:02,345", "1:02.3" → seconds. */
function seconds(t: string): number | undefined {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(t.trim())
  if (!m) return undefined
  const frac = m[4] ? Number(m[4].padEnd(3, '0')) / 1000 : 0
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac
}

function clean(text: string): string {
  return text
    .replace(/<v(?:\.[^\s>]*)?\s+[^>]*>/gi, '')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
}

export function subtitleFormat(name: string): 'vtt' | 'srt' | 'sbv' | undefined {
  const ext = name.toLowerCase().split('.').pop()
  return ext === 'vtt' || ext === 'srt' || ext === 'sbv' ? ext : undefined
}

/** The cues of a subtitle file, in order; empty cues are dropped. */
export function readSubtitles(name: string, content: string): Cue[] {
  const fmt = subtitleFormat(name)
  if (!fmt) return []
  const blocks = content.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/)
  const cues: Cue[] = []
  for (const block of blocks) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => (fmt === 'sbv' ? /^\s*[\d:.]+\s*,\s*[\d:.]+\s*$/.test(l) : l.includes('-->')))
    if (at < 0) continue
    const [a, b] = fmt === 'sbv' ? lines[at]!.split(',') : lines[at]!.split('-->').map((s) => s.trim().split(/\s+/)[0]!)
    const s = seconds(a ?? '')
    const e = seconds(b ?? '')
    const text = clean(lines.slice(at + 1).join('\n'))
    if (!text) continue
    cues.push({ text, ...(s !== undefined && e !== undefined ? { startMs: Math.round(s * 1000), endMs: Math.round(e * 1000) } : {}) })
  }
  return cues
}

/** Why the cues can't go in (null: they can): the website's subtitleExtractionRefusal, in plain words. */
export function subtitleRefusal(cells: readonly { medium?: string | null }[]): string | null {
  if (!cells.some((c) => c.medium === 'media')) return 'This chapter has no film line to time the subtitles against. Add the film on a computer first.'
  if (cells.some((c) => c.medium !== 'media')) return 'This chapter already has source lines; adding the subtitles would double them.'
  return null
}

/**
 * Where a subtitle import starts (null: it can't, with why): a file with only its film line starts at the top; a file
 * whose other lines are exactly the first cues of this same file, in order (an import that stopped part way) carries
 * on after the last one that came in, so trying again never doubles a line.
 */
export function subtitleStart(
  cells: readonly { cellId: string; medium?: string | null; type?: string | null; value?: string | null; sequenceIndex?: number | null }[],
  cues: readonly Cue[],
): { from: number; anchorCellId: string | null; sequenceIndex: number } | { refusal: string } {
  const sorted = [...cells].sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0))
  const others = sorted.filter((c) => c.medium !== 'media')
  if (!cells.some((c) => c.medium === 'media')) return { refusal: subtitleRefusal(cells)! }
  const sameCues = others.length <= cues.length && others.every((c, i) => c.type === 'cue' && (c.value ?? '').replace(/<br\s*\/?>/gi, '\n') === cues[i]!.text)
  if (others.length > 0 && !sameCues) return { refusal: subtitleRefusal(cells)! }
  return { from: others.length, anchorCellId: sorted.at(-1)?.cellId ?? null, sequenceIndex: cells.length }
}

/** One source.cell.create payload per cue, each anchored on the one before (the website's planSubtitleSourceCells). */
export function planCues(cues: readonly Cue[], newId: () => string, anchorCellId: string | null, startSequenceIndex: number) {
  let prev = anchorCellId
  return cues.map((c, i) => {
    const cellId = newId()
    const p = { cellId, anchorCellId: prev, value: c.text, type: 'cue', sequenceIndex: startSequenceIndex + i, ...(c.startMs !== undefined && c.endMs !== undefined ? { startMs: c.startMs, endMs: c.endMs } : {}) }
    prev = cellId
    return p
  })
}
