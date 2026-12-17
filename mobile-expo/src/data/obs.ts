// Open Bible Stories as new source text (Dec 16, computer-only item), the website's importer (src/lib/import.ts
// importObs → downloadObsStoryFiles): the 50 story files from unfoldingWord's en_obs repository on Door43, read by the
// website's OBS reader (parseObsStories), all in one file named "Open Bible Stories". Each frame is one line carrying
// its picture.

import { parseObsStories } from '@/lib/parsers/obs'
import type { TranslatableString } from '@/lib/parsers/core-types'
import type { FileType } from '@/lib/parsers/types'
import { fetchWithin, mapLimit } from './limit'
import type { ParsedSource } from './sourceParse'

const REPO = { baseUrl: 'https://git.door43.org', owner: 'unfoldingWord', repo: 'en_obs', branch: 'master', contentPath: 'content' } as const

export type ObsProgress = { done: number; total: number }

/** Each request's time limit, and how many stories come down at once. */
const STORY_TIMEOUT_MS = 30_000
const AT_ONCE = 4

/**
 * Downloads the stories (a list, then each story's markdown, a few at a time, each with a time limit) and reads them.
 * `signal`: the person went back (rejects with Stopped).
 */
export async function obsFile(onProgress?: (p: ObsProgress) => void, get: typeof fetch = fetch, signal?: AbortSignal): Promise<ParsedSource> {
  const list = await fetchWithin(get, `${REPO.baseUrl}/api/v1/repos/${REPO.owner}/${REPO.repo}/contents/${REPO.contentPath}?ref=${REPO.branch}`, STORY_TIMEOUT_MS, signal)
  if (!list.ok) throw new Error(`Door43 didn’t list the stories (${list.status}). Try again.`)
  const items = ((await list.json()) as { type: string; name: string; path: string }[])
    .filter((i) => i.type === 'file' && /^\d{2}\.md$/.test(i.name))
    .sort((a, b) => parseInt(a.name, 10) - parseInt(b.name, 10))
  const failed: string[] = []
  let done = 0
  onProgress?.({ done, total: items.length })
  const texts = await mapLimit(items, AT_ONCE, async (item) => {
    const r = await fetchWithin(get, `${REPO.baseUrl}/${REPO.owner}/${REPO.repo}/raw/branch/${REPO.branch}/${item.path}`, STORY_TIMEOUT_MS, signal)
    const text = r.ok ? await r.text() : undefined
    if (!r.ok) failed.push(item.name)
    onProgress?.({ done: ++done, total: items.length })
    return text
  })
  if (failed.length) throw new Error(`Some stories didn’t download (${failed.sort().join(', ')}). Try again.`)
  const strings: TranslatableString[] = []
  items.forEach((item, i) => strings.push(...parseObsStories(texts[i] ?? '', item.name)))
  if (!strings.length) throw new Error('No story frames came down. Try again.')
  return { name: 'Open Bible Stories', fileType: 'obs' as FileType, strings }
}
