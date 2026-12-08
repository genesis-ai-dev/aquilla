// The phone's model of a downloaded project, shaped after the desktop (Tauri) app's offline copy: the project is
// kept on the phone, every change applies here first and waits in an outbox, and the sync transport sends it when
// there is a connection. Nothing in the screens waits on the network.

export type Role = 'viewer' | 'commenter' | 'reviewer' | 'contributor' | 'project_lead' | 'maintainer' | 'owner'

/** The project's own tiers on top of the role floors, as the website's project record carries them. */
export type ProjectPolicy = {
  cellLabelFloor?: 'project_lead' | 'maintainer'
  milestoneFloor?: 'project_lead' | 'maintainer'
  sourceTextFloor?: 'contributor' | 'project_lead' | 'maintainer'
  commentCreateMinRole?: number
  commentResolveMinRole?: number
}

export type Person = { id: string; name: string; role: Role }

/** What a card's footer says (q184): green Validated, amber Not validated yet, violet AI draft, or empty. */
export type LineState = 'validated' | 'translated' | 'ai' | 'empty'

export type Version = {
  id: string
  text: string
  /** A person's id, or 'ai' for an AI draft. */
  author: string
  at: number
}

export type Comment = { id: string; author: string; at: number; text: string }

export type Line = {
  id: string
  chapterId: string
  kind: 'verse' | 'heading'
  /** Verse number for verses; undefined for headings. */
  verse?: number
  source: string
  target: string
  /** True while the translation is an AI draft no person has edited. */
  isAiDraft: boolean
  /** People who validated the current translation, with when. Editing the translation clears it. */
  validations: { by: string; at: number }[]
  comments: Comment[]
  commentsResolved: boolean
  /** Newest first. The first entry is the current translation. */
  history: Version[]
  isHidden: boolean
  label?: string
  backTranslation?: string
  /** Someone else changed this line since you last opened it; cleared when you open it in the editor. */
  remoteChange?: { by: string; at: number }
  /** The server's revision this copy is based on (0 = never synced). */
  rev: number
}

export type Chapter = {
  id: string
  fileId: string
  number: number
  /** Source-language name, e.g. "Psalms 1"; the translation's name, e.g. "Salmu 1". */
  title: string
  targetTitle: string
  lineIds: string[]
}

export type FileInfo = {
  id: string
  /** "Psalms" */
  book: string
  targetBook: string
  sourceLanguage: string
  targetLanguage: string
  chapterIds: string[]
  /** Bytes, for "Keep this file on this device (4.2 MB)" and Export. */
  sizeBytes: number
}

export type OtherBible = {
  id: string
  name: string
  language: string
  /** Verse text by line id; absent until loaded. */
  verses?: Record<string, string>
  sizeBytes: number
}

export type ProjectData = {
  id: string
  name: string
  people: Person[]
  files: Record<string, FileInfo>
  chapters: Record<string, Chapter>
  lines: Record<string, Line>
  otherBibles: OtherBible[]
  policy?: ProjectPolicy
}

/** A change waiting to be sent. One per line: later edits to a waiting line replace the earlier one. */
export type OutboxEntry = {
  lineId: string
  /** Line fields as they should be on the server. `null` = the line was removed. */
  line: Line | null
  /** Chapter order after the change, when the change added or removed a line. */
  order?: { chapterId: string; lineIds: string[] }
  /** Which change set `order`: the highest wins when the outbox is replayed after a restart. */
  orderSeq?: number
  baseRev: number
  queuedAt: number
}

export type SyncStatus =
  | { kind: 'synced'; at: number }
  | { kind: 'saving' }
  | { kind: 'offline'; waiting: number }
  | { kind: 'failed'; waiting: number; message: string }

/** Settings for this file on this phone (View options, Editor settings, Connection and data). */
export type PhoneSettings = {
  textScale: number
  /** The reading view's Translation · Source switch (q271: never "Both"). */
  readingView: 'translation' | 'source'
  lens: 'text' | 'media' | 'transcribe' | 'agent'
  showBackTranslation: boolean
  showHiddenLines: boolean
  lineNumbers: boolean
  lineLabels: boolean
  translationNotes: boolean
  healthOnEachLine: boolean
  highlightOpenComments: boolean
  suggestNextWords: boolean
  splitIntoMilestones: boolean
  keepBarsOnScreen: boolean
  draftAsYouRead: boolean
  saveMobileData: boolean
  keepFileOnDevice: boolean
  keyTerms: 'Focused line' | 'All lines' | 'Off'
  footnotes: 'Hidden' | 'Shown'
  textDirection: 'Automatic' | 'Left to right' | 'Right to left'
}

export const defaultSettings: PhoneSettings = {
  textScale: 1,
  readingView: 'translation',
  lens: 'text',
  showBackTranslation: false,
  showHiddenLines: false,
  lineNumbers: true,
  lineLabels: true,
  translationNotes: false,
  healthOnEachLine: true,
  highlightOpenComments: false,
  suggestNextWords: true,
  splitIntoMilestones: false,
  keepBarsOnScreen: false,
  draftAsYouRead: false,
  // On by default on phones: an iPhone can't tell Wi-Fi from mobile data
  saveMobileData: true,
  keepFileOnDevice: false,
  keyTerms: 'Focused line',
  footnotes: 'Hidden',
  textDirection: 'Automatic',
}

export type UndoEntry = {
  id: string
  label: string
  at: number
  /** Lines as they were before the change (`null` = the line didn't exist). */
  before: Record<string, Line | null>
  orderBefore?: { chapterId: string; lineIds: string[] }
  /** Someone else has changed one of these lines since; undoing would overwrite their work. */
  stale?: boolean
}

export function lineState(line: Line): LineState {
  if (line.target.trim() === '') return 'empty'
  if (line.validations.length > 0) return 'validated'
  if (line.isAiDraft) return 'ai'
  return 'translated'
}

/** "Psalms 1:2", or "Psalms 1, heading". */
export function lineRef(chapter: Chapter, line: Line): string {
  return line.kind === 'heading' ? `${chapter.title}, heading` : `${chapter.title}:${line.verse}`
}

/** "1:2" */
export function shortRef(chapter: Chapter, line: Line): string {
  return line.kind === 'heading' ? 'heading' : `${chapter.number}:${line.verse}`
}
