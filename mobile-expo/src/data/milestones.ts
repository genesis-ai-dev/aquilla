// Milestone helpers kept apart from the sheets (components/file/Milestones.tsx), so the tests load them.

import type { ProjectStore } from './store'
import { lineRef, type Line } from './types'
import { cellIdOf, type TextWork } from '../state/textWork'

/** The phone's line for a milestone's anchor cell. */
export function lineOfCell(store: Pick<ProjectStore, 'line'>, fileId: string, cellId: string): Line | undefined {
  return store.line(`${fileId}|${cellId}`) ?? store.line(cellId)
}

/** Every line of the file, in order (milestones can cross chapters). */
export function fileLines(store: Pick<ProjectStore, 'project' | 'chapterLines'>, fileId: string): Line[] {
  return store.project.files[fileId]?.chapterIds.flatMap((c) => store.chapterLines(c)) ?? []
}

export function refOf(store: Pick<ProjectStore, 'line' | 'chapter'>, lineId: string): string {
  const l = store.line(lineId)
  return l ? lineRef(store.chapter(l.chapterId), l) : 'a line no longer here'
}

/** Saves a new milestone from the form; says why not when it can't. */
export function saveMilestone(store: Pick<ProjectStore, 'project' | 'chapterLines' | 'can' | 'whyNot'>, fileId: string, name: string, startId: string, endId: string, tw: Pick<TextWork, 'milestones' | 'setMilestone'>): { ok: boolean; said: string } {
  if (!store.can('setMilestone')) return { ok: false, said: store.whyNot('setMilestone') }
  const n = name.trim()
  if (!n) return { ok: false, said: 'Give the milestone a name.' }
  const all = fileLines(store, fileId)
  const a = all.findIndex((l) => l.id === startId)
  const b = all.findIndex((l) => l.id === endId)
  if (a < 0 || b < 0 || b < a) return { ok: false, said: 'It has to end at or after where it starts.' }
  const over = tw.milestones(store.project.id, fileId)?.find((m) => {
    const x = all.findIndex((l) => cellIdOf(l.id) === m.startCellId)
    const y = all.findIndex((l) => cellIdOf(l.id) === m.endCellId)
    return x >= 0 && y >= 0 && a <= y && b >= x
  })
  // The website's dialog refuses overlaps too (the server can't tell)
  if (over) return { ok: false, said: `It overlaps “${over.name}”. End it before that one starts.` }
  return { ok: true, said: tw.setMilestone(store.project.id, fileId, { name: n, startCellId: cellIdOf(startId), endCellId: cellIdOf(endId) }) }
}
