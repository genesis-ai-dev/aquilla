// Review #29 (Dec 16): an attachment opens from a copy downloaded into the app, never by handing its tokened link
// to the browser (whose history would keep the token).
import { describe, expect, mock, test } from 'bun:test'

mock.module('react-native', () => ({ Share: { share: async () => undefined } }))
const downloads: { url: string; opts: { signal?: AbortSignal } }[] = []
const previewed: string[] = []
class FakeFile {
  uri: string
  constructor(...parts: unknown[]) {
    this.uri = parts.map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri)).join('/')
  }
  static downloadFileAsync = async (url: string, dest: FakeFile, opts: { signal?: AbortSignal }) => {
    downloads.push({ url, opts })
    if (url.includes('slow')) await new Promise((_, reject) => opts.signal?.addEventListener('abort', () => reject(new Error('AbortError'))))
    return dest
  }
  static canPreview = async () => true
  static preview = async (f: FakeFile) => {
    previewed.push(f.uri)
  }
}
class FakeDir {
  uri: string
  exists = true
  constructor(a: { uri: string }, b: string) {
    this.uri = `${a.uri}/${b}`
  }
  create() {}
}
mock.module('expo-file-system', () => ({ File: FakeFile, Directory: FakeDir, Paths: { cache: { uri: 'cache' } } }))

const { cachedName, openFromServer } = await import('../src/platform/files')

describe('opening an attachment', () => {
  test('downloaded into the cache, then shown in the phone’s viewer', async () => {
    expect(await openFromServer('https://sync/attachments/p/f/o?t=secret', { id: 'a1', name: 'scan 1.pdf', mimeType: 'application/pdf' })).toBeUndefined()
    expect(downloads[0]!.url).toContain('?t=secret')
    expect(previewed).toEqual(['cache/attachments/a1-scan_1.pdf'])
  })
  test('a download that never finishes ends with a message', async () => {
    expect(await openFromServer('https://sync/slow', { id: 'a2', name: 'x.png', mimeType: 'image/png', timeoutMs: 10 })).toContain('took too long')
  })
  test('cache names keep two files of the same name apart and stay safe', () => {
    expect(cachedName('id-1', 'scan.pdf')).not.toBe(cachedName('id-2', 'scan.pdf'))
    expect(cachedName('x', '../../etc/passwd')).not.toContain('/')
  })
})
