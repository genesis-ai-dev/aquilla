// Open Bible Stories as new source text (Dec 16, computer-only item), the website's importer (src/lib/import.ts
// importObs → downloadObsStoryFiles): the 50 story files from unfoldingWord's en_obs repository on Door43, read by the
// website's OBS reader (parseObsStories), all in one file named "Open Bible Stories". Each frame is one line carrying
// its picture.

import { parseObsStories } from '@/lib/parsers/obs'
import type { TranslatableString } from '@/lib/parsers/core-types'
import type { FileType } from '@/lib/parsers/types'
import type { ParsedSource } from './sourceParse'

const REPO = { baseUrl: 'https://git.door43.org', owner: 'unfoldingWord', repo: 'en_obs', branch: 'master', contentPath: 'content' } as const

export type ObsProgress = { done: number; total: number }

/** Downloads the stories (a list, then each story's markdown) and reads them. */
export async function obsFile(onProgress?: (p: ObsProgress) => void, get: typeof fetch = fetch): Promise<ParsedSource> {
  const list = await get(`${REPO.baseUrl}/api/v1/repos/${REPO.owner}/${REPO.repo}/contents/${REPO.contentPath}?ref=${REPO.branch}`)
  if (!list.ok) throw new Error(`Door43 didn’t list the stories (${list.status}). Try again.`)
  const items = ((await list.json()) as { type: string; name: string; path: string }[])
    .filter((i) => i.type === 'file' && /^\d{2}\.md$/.test(i.name))
    .sort((a, b) => parseInt(a.name, 10) - parseInt(b.name, 10))
  const strings: TranslatableString[] = []
  const failed: string[] = []
  for (const [i, item] of items.entries()) {
    onProgress?.({ done: i, total: items.length })
    const r = await get(`${REPO.baseUrl}/${REPO.owner}/${REPO.repo}/raw/branch/${REPO.branch}/${item.path}`)
    if (!r.ok) {
      failed.push(item.name)
      continue
    }
    strings.push(...parseObsStories(await r.text(), item.name))
  }
  if (failed.length) throw new Error(`Some stories didn’t download (${failed.join(', ')}). Try again.`)
  if (!strings.length) throw new Error('No story frames came down. Try again.')
  onProgress?.({ done: items.length, total: items.length })
  return { name: 'Open Bible Stories', fileType: 'obs' as FileType, strings }
}
