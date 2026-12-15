// Opening work: a file (q202: the first chapter that still has work), a chapter, a line. Every path into a file goes
// through here, so the stack is always Home → project → file and ‹ walks back up it. Logic as the NitroUI app's
// screens/getin/open.ts.

import type { useRouter } from 'expo-router'

type Router = ReturnType<typeof useRouter>
import type { ProjectStore } from '../data/store'
import { lineState } from '../data/types'
import { notify } from '../components/toast'
import type { SessionStore } from './session'
import type { UiStore } from './ui'

/** The first chapter with a line not yet validated, else the first chapter (q202). */
export function firstOpenChapter(store: ProjectStore, fileId: string): string | undefined {
  const file = store.project.files[fileId]
  if (!file) return undefined
  return file.chapterIds.find((c) => store.chapterLines(c).some((l) => l.kind === 'verse' && lineState(l) !== 'validated')) ?? file.chapterIds[0]
}

/** Points the file screen at a chapter and remembers it as a recent place (Home's "Pick up where you left off"). */
export function showChapter(session: SessionStore, ui: UiStore, store: ProjectStore, fileId: string, chapterId: string, lineId?: string) {
  ui.set({ fileId, chapterId, selection: undefined, focus: undefined })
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

/** Opens a file of the open project: its lines first if they aren't on the phone yet, then the file screen. */
export async function openFile(session: SessionStore, ui: UiStore, router: Router, store: ProjectStore, fileId: string, chapterId?: string, lineId?: string) {
  const st = store.fileState(fileId)
  if (st.kind !== 'ready') {
    if (st.kind !== 'loading') notify('Getting this file’s lines…')
    const r = await store.loadFile(fileId)
    if (!r.ok) return notify(r.reason)
    if (session.project !== store) return
  }
  const ch = chapterId && store.project.chapters[chapterId] ? chapterId : firstOpenChapter(store, fileId)
  if (!ch) return notify('This file has no lines yet.')
  showChapter(session, ui, store, fileId, ch, lineId)
  // The place rides in the link too, so the page still knows it after the app reloads
  router.push({ pathname: '/file', params: { projectId: store.project.id, fileId, chapterId: ch } })
}

/**
 * Opens a place from anywhere (Home, Inbox, Comments, a link): the project page first, so ‹ from the file goes to
 * the project, which shows its own download progress or why it can't open; then the file at that line.
 */
export async function openPlace(session: SessionStore, ui: UiStore, router: Router, place: { projectId: string; fileId?: string; chapterId?: string; lineId?: string }) {
  router.push({ pathname: '/project/[id]', params: { id: place.projectId } })
  if (!place.fileId && !place.chapterId && !place.lineId) return
  const store = await session.openProject(place.projectId)
  if (!store) return
  let fileId = place.fileId ?? (place.lineId?.includes('|') ? place.lineId.slice(0, place.lineId.indexOf('|')) : undefined)
  let chapterId = place.chapterId
  if (fileId && store.project.files[fileId] && store.fileState(fileId).kind !== 'ready') {
    notify('Getting this file’s lines…')
    const r = await store.loadFile(fileId)
    if (!r.ok) return notify(r.reason)
  }
  if (place.lineId) {
    const line = store.line(place.lineId)
    if (line) {
      chapterId = line.chapterId
      fileId = store.chapter(chapterId).fileId
    }
  }
  fileId = fileId ?? Object.keys(store.project.files)[0]
  if (!fileId || !store.project.files[fileId]) return notify('That file isn’t in this project any more.')
  chapterId = chapterId && store.project.chapters[chapterId] ? chapterId : firstOpenChapter(store, fileId)
  if (!chapterId) return
  showChapter(session, ui, store, fileId, chapterId, place.lineId)
  router.push({ pathname: '/file', params: { projectId: store.project.id, fileId, chapterId } })
}
