// A file's film and tracks: the website's events (file.video.set, file.track.set), its track list, and the cache the
// Media sheet reads.

import { describe, expect, test } from 'bun:test'
import { FileMediaCache, HttpMediaSetup, SampleMediaSetup, filmLabel, filmUrlProblem, mergePatch, newTrackId, nextFolderName, orderAfter, playableFilm, trackTree, tracksOf } from '../src/data/mediaSetup'
import { ServerError } from '../src/data/server'

describe('tracks', () => {
  test('a timed file derives its rows; a renamed default and an added track merge over them', () => {
    const plain = tracksOf({ film: null, tracks: {} }, { timed: true, film: false })
    expect(plain.map((t) => t.id)).toContain('target-audio')
    const merged = tracksOf({ film: null, tracks: { 'target-audio': { name: 'Spanish voices' }, t1: { kind: 'audio', name: 'Music', order: 99 } } }, { timed: true, film: false })
    expect(merged.find((t) => t.id === 'target-audio')!.name).toBe('Spanish voices')
    expect(merged.at(-1)!.name).toBe('Music')
  })

  test('folders hold their members one level deep; orders append per scope', () => {
    const tracks = tracksOf({ film: null, tracks: { f1: { kind: 'folder', name: 'Folder', order: 10 }, t1: { kind: 'audio', name: 'A', order: 0, groupId: 'f1' }, t2: { kind: 'audio', name: 'B', order: 1, groupId: 'f1' } } }, { timed: false, film: false })
    const tree = trackTree(tracks)
    const folder = tree.find((x) => x.track.id === 'f1')!
    expect(folder.members.map((m) => m.name)).toEqual(['A', 'B'])
    expect(tree.some((x) => x.track.id === 't1')).toBe(false)
    expect(orderAfter(tracks, 'f1')).toBe(2)
    expect(nextFolderName(tracks)).toBe('Folder 1')
  })

  test('the server merge: field by field, null clears a field, a null patch deletes', () => {
    let t = mergePatch({}, 'x', { kind: 'audio', name: 'A', color: 'amber' })
    t = mergePatch(t, 'x', { color: null, name: 'B' })
    expect(t.x).toEqual({ kind: 'audio', name: 'B' })
    expect(mergePatch(t, 'x', null)).toEqual({})
  })

  test('new ids never take a default row or a take slot', () => {
    const ids = ['target-audio', 'recording', 'abc']
    expect(newTrackId(() => ids.shift()!)).toBe('abc')
  })
})

describe('film', () => {
  test('addresses, names and what plays', () => {
    expect(filmUrlProblem('')).toBeTruthy()
    expect(filmUrlProblem('film.mp4')).toBeTruthy()
    expect(filmUrlProblem('https://www.youtube.com/watch?v=abc')).toBeUndefined()
    expect(filmLabel('https://youtu.be/abc')).toBe('YouTube film')
    expect(filmLabel('https://example.org/films/Ep%201.mp4')).toBe('Ep 1.mp4')
    const o = { syncBase: 'https://sync', projectId: 'p', fileId: 'f', token: 'tk' }
    expect(playableFilm('frontier-audio://a1.mp4', o)).toBe('https://sync/audio/p/f/a1.mp4?t=tk')
    expect(playableFilm('https://youtu.be/abc', o)).toBeUndefined()
    expect(playableFilm('https://example.org/a.mp4', o)).toBe('https://example.org/a.mp4')
  })
})

describe('the real server', () => {
  test('reads the file, sends file.video.set and file.track.set as the website does', async () => {
    const sent: { url: string; o: Record<string, unknown> }[] = []
    const api = new HttpMediaSetup(
      { syncBase: 'https://sync', me: 'dev', syncToken: async (_p, f) => `tok-${f}`, forgetSyncToken: () => {}, newId: (k) => `id-${k.length}` },
      async <T,>(url: string, o: Record<string, unknown>) => {
        sent.push({ url, o })
        if (url.endsWith('/events')) return { status: 200, data: { accepted: [] } as T }
        return { status: 200, data: { file: { coreMediaUrl: 'https://youtu.be/x', trackOverrides: { 'target-audio': { name: 'V' } } } } as T }
      },
    )
    expect(await api.read('p', 'f')).toEqual({ film: 'https://youtu.be/x', tracks: { 'target-audio': { name: 'V' } } })
    await api.setFilm('p', 'f', null)
    await api.setTracks('p', 'f', [{ trackId: 't1', patch: { name: 'Music' } }])
    const ev = (i: number) => (sent[i]!.o.body as { events: Record<string, unknown>[] }).events[0]!
    expect(sent[1]!.o.token).toBe('tok-f')
    expect(ev(1)).toMatchObject({ kind: 'file.video.set', fileId: 'f', cellId: null, parentId: null, author: 'dev', payload: { coreMediaUrl: null } })
    expect(ev(2)).toMatchObject({ kind: 'file.track.set', payload: { trackId: 't1', patch: { name: 'Music' } } })
  })

  test('a refusal comes back in words, and the cache keeps the old set-up', async () => {
    const api = new HttpMediaSetup({ syncBase: 's', me: 'dev', syncToken: async () => 't', forgetSyncToken: () => {}, newId: () => 'i' }, async <T,>(url: string) =>
      url.endsWith('/events') ? { status: 200, data: { rejected: [{ id: 'i', status: 403, reason: 'track editing is off for this project' }] } as T } : { status: 200, data: { coreMediaUrl: null, trackOverrides: {} } as T },
    )
    const cache = new FileMediaCache(api, 'p')
    await cache.load('f')
    await expect(cache.setTracks('f', [{ trackId: 'x', patch: { kind: 'folder', name: 'Folder' } }])).rejects.toBeInstanceOf(ServerError)
    expect(cache.peek('f')!.tracks).toEqual({})
  })
})

describe('the cache', () => {
  test('loads once, lands writes, and keeps an offline failure as words', async () => {
    const cache = new FileMediaCache(new SampleMediaSetup(() => ({ film: 'sample://f', tracks: {} })), 'sample')
    let n = 0
    cache.subscribe(() => n++)
    await cache.load('psalms')
    expect(cache.peek('psalms')!.film).toBe('sample://f')
    await cache.setFilm('psalms', null)
    await cache.setTracks('psalms', [{ trackId: 'target-audio', patch: { color: 'violet' } }])
    expect(cache.peek('psalms')).toEqual({ film: null, tracks: { 'target-audio': { color: 'violet' } } })
    expect(n).toBeGreaterThan(2)
    const off = new FileMediaCache({ read: async () => { throw new ServerError('x', 'offline', 0) }, setFilm: async () => {}, setTracks: async () => {} }, 'p')
    await off.load('f')
    expect(off.error('f')).toContain('No connection')
  })
})
