// Helps for a verse, and the people and places in it: the website's Helps panel (src/components/VerseResourcesSidebar,
// src/lib/aquifer). Both read the verse's Aquifer passage page through identity:
//   GET /api/v1/aquifer/page?projectId=&path=/en/passages/RUT/1/8/   (any role; 404 when the project's Bible data is
//   off; 429 when asked too often)
// and the people and places are the page's "Entities in this Passage" list, each with its one-line summary from its
// own page (at most 8, as the website). The parsers are the website's (src/lib/aquifer/passage-resources.ts), copied
// because that module also pulls in the browser's resource proxy, which the phone doesn't use.

import { bookCodeFromName } from '@/lib/file-labeling/bible-book-names'
import { request } from './net'
import { ServerError, type AppServer } from './server'
import type { Chapter, Line } from './types'

export type Passage = { title: string; text: string; url: string; truncated: boolean }
export type Entity = { title: string; path: string; kind: string; summary?: string | null }

/** "RUT 1:8" for a verse; undefined for a heading or a file that isn't scripture. */
export function canonicalRefOf(chapter: Pick<Chapter, 'id' | 'title' | 'number'>, line: Pick<Line, 'kind' | 'verse'>): string | undefined {
  if (line.kind !== 'verse' || !line.verse) return undefined
  const fromId = /#([1-3]?[A-Z]{2,3})\s+(\d+)$/.exec(chapter.id)
  if (fromId) return `${fromId[1]} ${fromId[2]}:${line.verse}`
  const m = /^(.*\S)\s+(\d+)$/.exec(chapter.title.trim())
  const code = m ? bookCodeFromName(m[1]!) : undefined
  return code ? `${code} ${m![2]}:${line.verse}` : undefined
}

/** passage-resources.ts passagePathFromRef */
export function passagePathFromRef(canonicalRef: string): string | null {
  const m = /^([A-Z0-9]{2,4})\s+(\d+):(\d+)/.exec(canonicalRef.trim().toUpperCase())
  return m ? `/en/passages/${m[1]}/${m[2]}/${m[3]}/` : null
}

const ENTITIES_HEADING = /^#{2,6}\s+Entities in this Passage\s*$/i
const ENTITY_LINE = /^\s*[-*]\s+\[(.+?)\]\((\/[^)]+)\)\s*(?:\(([^)]+)\))?\s*$/

/** passage-resources.ts parsePassageEntities */
export function parsePassageEntities(markdown: string): Entity[] {
  const lines = markdown.split('\n')
  const start = lines.findIndex((line) => ENTITIES_HEADING.test(line))
  if (start === -1) return []
  const depth = lines[start]!.match(/^#+/)?.[0].length ?? 2
  const out: Entity[] = []
  const seen = new Set<string>()
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!
    const next = /^(#+)\s/.exec(line)
    if (next && next[1]!.length <= depth) break
    const m = ENTITY_LINE.exec(line)
    if (!m) continue
    const [, title, path, kind] = m
    if (seen.has(path!)) continue
    seen.add(path!)
    out.push({ title: title!.trim(), path: path!.trim(), kind: (kind ?? /^\/[a-z-]+\/([a-z-]+)\//i.exec(path!)?.[1]?.replace(/s$/, '') ?? '').trim().toLowerCase() })
  }
  return out
}

/** passage-resources.ts parseEntitySummary */
export function parseEntitySummary(markdown: string): string | null {
  let sawTitle = false
  for (const raw of markdown.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (/^#+\s/.test(line)) {
      if (sawTitle) return null
      sawTitle = true
      continue
    }
    if (!sawTitle || line.startsWith('**') || line.length < 12) continue
    return line
  }
  return null
}

/** The passage page as plain reading text: the entity list and link syntax dropped, headings kept as lines. */
export function readableHelps(markdown: string): string {
  const lines = markdown.split('\n')
  const cut = lines.findIndex((l) => ENTITIES_HEADING.test(l))
  return (cut >= 0 ? lines.slice(0, cut) : lines)
    .map((l) => l.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^#+\s*/, '').replace(/\*\*([^*]+)\*\*/g, '$1'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const cache = new Map<string, { markdown: string; url: string; title: string; truncated: boolean }>()

async function page(server: AppServer, projectId: string, path: string) {
  const key = `${projectId}|${path}`
  const hit = cache.get(key)
  if (hit) return hit
  const s = server as AppServer & { identityBase?: string; currentToken?: string }
  if (s.kind !== 'http' || !s.identityBase) {
    const sample = { markdown: SAMPLE_PAGE, url: `https://bibletranslation.org${path}`, title: 'Sample passage', truncated: false }
    return sample
  }
  try {
    const r = await request<{ title: string; url: string; truncated: boolean; text: string; markdown?: string }>(`${s.identityBase}/api/v1/aquifer/page?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}`, { token: s.currentToken })
    const out = { markdown: r.data.markdown ?? r.data.text ?? '', url: r.data.url, title: r.data.title, truncated: r.data.truncated }
    cache.set(key, out)
    return out
  } catch (e) {
    if (e instanceof ServerError && e.status === 404) throw new ServerError('Bible data is switched off for this project (Project settings → Bible data).', 'refused', 404)
    if (e instanceof ServerError && e.status === 429) throw new ServerError('Asked too often. Wait a minute, then try again.', 'refused', 429)
    throw e
  }
}

export async function passageHelps(server: AppServer, projectId: string, ref: string): Promise<Passage> {
  const path = passagePathFromRef(ref)
  if (!path) throw new ServerError('Helps are for a verse of the Bible.', 'refused')
  const p = await page(server, projectId, path)
  return { title: p.title, text: readableHelps(p.markdown), url: p.url, truncated: p.truncated }
}

/** The people and places in the verse, each with its one line (at most 8 looked up, as the website). */
export async function passageEntities(server: AppServer, projectId: string, ref: string): Promise<Entity[]> {
  const path = passagePathFromRef(ref)
  if (!path) throw new ServerError('People and places are for a verse of the Bible.', 'refused')
  const list = parsePassageEntities((await page(server, projectId, path)).markdown)
  const looked = await Promise.all(list.slice(0, 8).map((e) => page(server, projectId, e.path).then((p) => parseEntitySummary(p.markdown), () => null)))
  return list.map((e, i) => ({ ...e, summary: looked[i] }))
}

const SAMPLE_PAGE = `# Psalm 1:1

The sample has no Bible data server, so these are made-up helps.

## Translation notes

**Blessed** describes someone God has favoured; many languages use "happy" or "fortunate".

### Entities in this Passage

- [David](/en/people/david/) (person)
- [Jerusalem](/en/places/jerusalem/) (place)
`
