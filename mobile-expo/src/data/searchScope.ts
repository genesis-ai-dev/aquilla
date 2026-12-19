// Which lines Search looks in: the open file, or every file of the project that is on the phone (in the project's
// file order, then chapter order). Files whose lines aren't on the phone yet are skipped; the screen says so.

import type { ProjectStore } from './store'
import type { Chapter, Line } from './types'

export type SearchScope = 'file' | 'project'

export function scopeLines(store: Pick<ProjectStore, 'project' | 'chapterLines' | 'chapter' | 'fileState'>, fileIds: string[]): { line: Line; chapter: Chapter }[] {
  const out: { line: Line; chapter: Chapter }[] = []
  for (const fid of fileIds) {
    const f = store.project.files[fid]
    if (!f || store.fileState(fid).kind !== 'ready') continue
    for (const cid of f.chapterIds) {
      const chapter = store.chapter(cid)
      for (const line of store.chapterLines(cid)) out.push({ line, chapter })
    }
  }
  return out
}
