// Subtitles into source lines: reading .vtt/.srt/.sbv cues, the website's refusals, and the chained cue lines.

import { describe, expect, test } from 'bun:test'
import { planCues, readSubtitles, subtitleRefusal } from '../src/data/subtitles'

describe('reading subtitle files', () => {
  test('vtt: header skipped, voice and styling tags dropped, times to the millisecond', () => {
    const vtt = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500 align:start\n<v Jesus>Come and see.</v>\n\n00:03.2 --> 00:04.25\n<i>Follow me</i>\n'
    expect(readSubtitles('ep.vtt', vtt)).toEqual([
      { text: 'Come and see.', startMs: 1000, endMs: 2500 },
      { text: 'Follow me', startMs: 3200, endMs: 4250 },
    ])
  })
  test('srt with commas and CRLF; sbv', () => {
    expect(readSubtitles('a.srt', '1\r\n00:00:01,200 --> 00:00:02,000\r\nHello\r\nthere\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n\r\n')).toEqual([{ text: 'Hello\nthere', startMs: 1200, endMs: 2000 }])
    expect(readSubtitles('a.sbv', '0:00:01.000,0:00:02.000\nShalom\n')).toEqual([{ text: 'Shalom', startMs: 1000, endMs: 2000 }])
    expect(readSubtitles('a.txt', 'x')).toEqual([])
  })
})

describe('where they may go', () => {
  test('only a file with its film line and no source lines', () => {
    expect(subtitleRefusal([])).toMatch(/no film line/)
    expect(subtitleRefusal([{ medium: 'media' }, { medium: 'text' }])).toMatch(/double/)
    expect(subtitleRefusal([{ medium: 'media' }])).toBeNull()
  })
  test('each cue anchored on the one before, after the file’s tail, numbered on', () => {
    let n = 0
    const plan = planCues([{ text: 'a', startMs: 0, endMs: 1 }, { text: 'b' }], () => `c${++n}`, 'media-1', 1)
    expect(plan).toEqual([
      { cellId: 'c1', anchorCellId: 'media-1', value: 'a', type: 'cue', sequenceIndex: 1, startMs: 0, endMs: 1 },
      { cellId: 'c2', anchorCellId: 'c1', value: 'b', type: 'cue', sequenceIndex: 2 },
    ])
  })
})
