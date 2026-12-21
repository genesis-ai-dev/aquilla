// Review #25 (Dec 16): imports that download on a weak network. A few books come chapter by chapter instead of the
// whole translation; Open Bible Stories come a few at a time with time limits; going back stops a download; a
// package can't unpack to more than a phone holds.
import { describe, expect, test } from 'bun:test'
import JSZip from 'jszip'
import { fetchWithin, mapLimit, Stopped } from '../src/data/limit'
import { obsFile } from '../src/data/obs'
import { chapterPlan, CHAPTERS_ONE_BY_ONE } from '../src/data/publishedBible'
import { readZip } from '../src/data/zip'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('a few at a time', () => {
  test('never more than n at once, results in order', async () => {
    let now = 0
    let most = 0
    const r = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
      most = Math.max(most, ++now)
      await wait(2)
      now--
      return x * 10
    })
    expect(r).toEqual([10, 20, 30, 40, 50, 60, 70])
    expect(most).toBe(3)
  })
})

describe('time limits and going back', () => {
  const hang = ((_u: string, init?: { signal?: AbortSignal }) =>
    new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch
  test('a request with no answer ends with a message', async () => {
    await expect(fetchWithin(hang, 'https://x', 10)).rejects.toThrow('took too long')
  })
  test('going back stops it quietly (Stopped)', async () => {
    const ac = new AbortController()
    const p = fetchWithin(hang, 'https://x', 10_000, ac.signal)
    ac.abort()
    await expect(p).rejects.toBeInstanceOf(Stopped)
  })
  test('Open Bible Stories: 50 stories come down at most 4 at once', async () => {
    let now = 0
    let most = 0
    const md = (n: number) => `# ${n}. Story\n\n![OBS Image](https://cdn.door43.org/obs/jpg/360px/obs-en-${String(n).padStart(2, '0')}-01.jpg)\n\nFrame ${n}.\n`
    const get = (async (url: string) => {
      if (url.includes('/contents/')) return new Response(JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ type: 'file', name: `${String(i + 1).padStart(2, '0')}.md`, path: `content/${String(i + 1).padStart(2, '0')}.md` }))))
      most = Math.max(most, ++now)
      await wait(1)
      now--
      return new Response(md(parseInt(/(\d{2})\.md/.exec(url)![1]!, 10)))
    }) as typeof fetch
    const f = await obsFile(undefined, get)
    expect(most).toBeLessThanOrEqual(4)
    expect(f.strings.length).toBe(50)
    expect(f.strings[0]!.original).toContain('Frame 1.')
    expect(f.strings[49]!.original).toContain('Frame 50.')
  })
})

describe('a published Bible', () => {
  const books = [
    { id: 'GEN', order: 1, numberOfChapters: 50 },
    { id: 'RUT', order: 8, numberOfChapters: 4 },
    { id: 'PSA', order: 19, numberOfChapters: 150 },
  ]
  test('one or a few books come chapter by chapter, in book order', () => {
    const plan = chapterPlan(new Set(['RUT', 'GEN']), books)!
    expect(plan.length).toBe(54)
    expect(plan[0]).toEqual({ book: 'GEN', chapter: 1 })
    expect(plan[50]).toEqual({ book: 'RUT', chapter: 1 })
  })
  test('many chapters, or books the list doesn’t know, come in the whole-translation request', () => {
    expect(150 + 50).toBeGreaterThan(CHAPTERS_ONE_BY_ONE)
    expect(chapterPlan(new Set(['PSA', 'GEN']), books)).toBeUndefined()
    expect(chapterPlan(new Set(['XYZ']), books)).toBeUndefined()
    expect(chapterPlan(new Set(['RUT']), undefined)).toBeUndefined()
  })
})

describe('a package that unpacks too big', () => {
  test('refused with a plain-words message, by its declared size and by what is read', async () => {
    const zip = new JSZip()
    zip.file('a.SFM', 'x'.repeat(5000))
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
    await expect(readZip(bytes, 1000)).rejects.toThrow('more than a phone can hold')
    const ok = await readZip(bytes, 10_000)
    expect((await ok.text('a.SFM'))!.length).toBe(5000)
  })
})
