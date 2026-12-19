// Helps for a verse, and its people and places (src/data/helps.ts): the website's Aquifer passage page.

import { afterEach, describe, expect, test } from 'bun:test'
import { canonicalRefOf, parsePassageEntities, passageEntities, passageHelps, readableHelps } from '../src/data/helps'
import { HttpServer } from '../src/data/httpServer'
import { setFetcher } from '../src/data/net'

afterEach(() => setFetcher((url, init) => fetch(url, init) as never))

const PAGE = `# Ruth 1:8\n\nNaomi tells her daughters-in-law to go home.\n\n## Notes\n\n**Kindness** is [hesed](/en/terms/hesed/).\n\n### Entities in this Passage\n\n- [Naomi](/en/people/naomi/) (person)\n- [Moab](/en/places/moab/)\n\n## Translation Questions\n- [Q](/en/q/1/)\n`

describe('verse helps', () => {
  test('a verse’s reference from the chapter (server ids carry the book code; else the book’s name)', () => {
    expect(canonicalRefOf({ id: 'f#RUT 1', title: 'Ruth 1', number: 1 }, { kind: 'verse', verse: 8 })).toBe('RUT 1:8')
    expect(canonicalRefOf({ id: 'sample.ps1', title: 'Psalms 1', number: 1 }, { kind: 'verse', verse: 2 })).toBe('PSA 1:2')
    expect(canonicalRefOf({ id: 'x', title: 'Sunday sermon', number: 1 }, { kind: 'verse', verse: 2 })).toBeUndefined()
    expect(canonicalRefOf({ id: 'f#RUT 1', title: 'Ruth 1', number: 1 }, { kind: 'heading', verse: undefined })).toBeUndefined()
  })
  test('the entity list stops at the next section; a missing kind comes from the path', () => {
    expect(parsePassageEntities(PAGE)).toEqual([
      { title: 'Naomi', path: '/en/people/naomi/', kind: 'person' },
      { title: 'Moab', path: '/en/places/moab/', kind: 'place' },
    ])
  })
  test('reading text drops links, bold and the entity list', () => {
    expect(readableHelps(PAGE)).toBe('Ruth 1:8\n\nNaomi tells her daughters-in-law to go home.\n\nNotes\n\nKindness is hesed.')
  })
  test('asks identity for the passage page, and each person or place’s own page', async () => {
    const urls: string[] = []
    setFetcher(async (url) => {
      urls.push(url)
      const md = url.includes('naomi') ? '# Naomi\n\nPerson\n\nThe wife of Elimelech, from Bethlehem.' : PAGE
      return { status: 200, ok: true, text: async () => JSON.stringify({ title: 't', url: 'u', truncated: false, text: md, markdown: md }), headers: { get: () => null } }
    })
    const s = new HttpServer('http://id.test', 'http://sync.test', 'T')
    s.resume({ account: { id: '1', username: 'a', email: '', name: 'A' }, token: 'jwt', server: 'http://id.test' })
    await passageHelps(s, 'p9', 'RUT 1:8')
    expect(urls[0]).toBe('http://id.test/api/v1/aquifer/page?projectId=p9&path=%2Fen%2Fpassages%2FRUT%2F1%2F8%2F')
    const people = await passageEntities(s, 'p9', 'RUT 1:8')
    expect(people[0]!.summary).toBe('The wife of Elimelech, from Bethlehem.')
  })
})
