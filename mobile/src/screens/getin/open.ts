// Opening work: a project, a file (q202: the first chapter that still has work), a chapter, a line. Every path
// that leads into a file goes through here, so the stack is always Home → project → file and ‹ walks back up it.

import type { SessionStore } from '../../app/session'
import type { UiStore } from '../../app/state'
import type { Nav } from '../../app/routes'
import type { Place } from '../../data/server'
import type { ProjectStore } from '../../data/store'
import { lineState } from '../../data/types'

/** The first chapter with a line not yet validated, else the first chapter (q202). */
export function firstOpenChapter(store: ProjectStore, fileId: string): string | undefined {
  const file = store.project.files[fileId]
  if (!file) return undefined
  return file.chapterIds.find((c) => store.chapterLines(c).some((l) => l.kind === 'verse' && lineState(l) !== 'validated')) ?? file.chapterIds[0]
}

/** Points the work screen at a chapter and remembers it as a recent place. */
export function showChapter(session: SessionStore, ui: UiStore, store: ProjectStore, fileId: string, chapterId: string, lineId?: string) {
  ui.set({ fileId, chapterId, selection: undefined, focus: undefined, swipedOpen: undefined })
  if (lineId) ui.reveal(lineId)
  const ch = store.chapter(chapterId)
  const st = store.chapterStats(chapterId)
  const marks = store
    .chapterLines(chapterId)
    .filter((l) => l.kind === 'verse')
    .slice(0, 80)
    .map((l) => ({ validated: 'v', translated: 't', ai: 'a', empty: 'e' })[lineState(l)])
    .join('')
  session.visit({ projectId: store.project.id, fileId, chapterId, title: ch.title, projectName: store.project.name, validated: st.validated, total: st.total, marks })
}

/**
 * Opens a place from anywhere (Home, Inbox, a link). The project screen opens first, so ‹ from the file goes to
 * the project; it shows its own download progress or the reason it can't open.
 */
export async function openPlace(nav: Nav, session: SessionStore, ui: UiStore, place: Place) {
  nav.navigate('Project', { projectId: place.projectId })
  if (!place.fileId && !place.chapterId && !place.lineId) return
  const store = await session.openProject(place.projectId)
  if (!store) return
  let fileId = place.fileId ?? (place.lineId?.includes('|') ? place.lineId.slice(0, place.lineId.indexOf('|')) : undefined)
  let chapterId = place.chapterId
  // Its lines may not be on the phone yet (a real project opens with its file list first): read them now
  if (fileId && store.project.files[fileId] && store.fileState(fileId).kind !== 'ready') {
    ui.toast('Getting this file’s lines…')
    const r = await store.loadFile(fileId)
    if (!r.ok) {
      ui.toast(r.reason)
      return
    }
  }
  if (place.lineId) {
    const line = store.line(place.lineId)
    if (line) {
      chapterId = line.chapterId
      fileId = store.chapter(chapterId).fileId
    }
  }
  fileId = fileId ?? Object.keys(store.project.files)[0]
  if (!fileId || !store.project.files[fileId]) {
    ui.toast('That file isn’t in this project any more.')
    return
  }
  chapterId = chapterId && store.project.chapters[chapterId] ? chapterId : firstOpenChapter(store, fileId)
  if (!chapterId) return
  showChapter(session, ui, store, fileId, chapterId, place.lineId)
  nav.navigate('Work')
}
