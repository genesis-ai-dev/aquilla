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
  /** The project's validation rules (project settings; the server's FRO-189 gates). Absent = unrestricted. */
  validationRoleFloor?: 'reviewer' | 'project_lead' | 'maintainer'
  validationNamedUsers?: string[]
  allowSelfValidation?: boolean
  /**
   * The project's timing lock (settings.timingLocked; the server reads anything but exactly false as locked):
   * while locked only Maintainers move a line's times.
   */
  timingLocked?: boolean
  /**
   * Who adds, removes and splits lines: the project's "who can add and remove cells" tier, else its organization's
   * default (cellEditingFloor). 'none' (or absent) = no one, as the website reads it.
   */
  cellEditingFloor?: 'none' | 'commenter' | 'reviewer' | 'contributor' | 'project_lead' | 'maintainer'
  /** The organization's export floor (a role level); absent = no floor (orgPolicy.exportMinRole). */
  exportMinRole?: number
  /** The import floor the project enforces (importFloor.effective); absent = Project lead. */
  importMinRole?: number
  /** The organization's floor for handing out work (orgPolicy.assignmentMinRole); absent = Project lead. */
  assignmentMinRole?: number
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
  /**
   * My words that lost to someone else's change of the same line at the same moment (the server kept theirs).
   * Kept in the line's one history so they are never silently gone; "Restore this version" brings them back.
   */
  lost?: true
}

export type Comment = {
  id: string
  author: string
  at: number
  text: string
  /** The thread's first message this replies to. `null` = it starts a thread; undefined = an old flat list (legacy). */
  parentId?: string | null
  /** On a thread's first message: the thread is resolved. */
  resolved?: boolean
  edited?: boolean
  /** Deleted messages stay in the thread as "[deleted]". */
  deleted?: boolean
  /** The line's translation when the thread started (the amber "The translation changed since this was written"). */
  forTranslation?: string
  /** Made or changed on this phone and not on the server yet ("Waiting to send"). */
  pending?: boolean
  /** The server refused it, with why; the words stay on the phone. */
  failed?: string
}

export type Thread = { head: Comment; replies: Comment[] }

/**
 * A line's comments as threads. Older copies kept a flat list with one resolved flag for the line: the first
 * message is then the thread and the rest its replies.
 */
export function threadsOf(line: Pick<Line, 'comments' | 'commentsResolved'>): Thread[] {
  const list = line.comments
  if (list.length === 0) return []
  if (list.some((c) => c.parentId === undefined)) {
    const [head, ...replies] = list
    return [{ head: { ...head!, resolved: head!.resolved ?? line.commentsResolved }, replies }]
  }
  const heads = list.filter((c) => !c.parentId || !list.some((h) => h.id === c.parentId))
  return heads.map((head) => ({ head, replies: list.filter((c) => c.parentId === head.id && c !== head) }))
}

/** Threads still open on a line. */
export function openThreads(line: Pick<Line, 'comments' | 'commentsResolved'>) {
  return threadsOf(line).filter((t) => !t.head.resolved).length
}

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
  /** A piece split off another line (Split at quotes): that line's id. Sent as the website's aquillaOrigin.splitFrom. */
  splitFrom?: string
  /**
   * Split at quotes, not sent yet: the translation the split left on this line (the whole line and each piece). The
   * server divides the translations itself from its own copy; words typed on the line since the split are sent
   * over what it made, and a line left as the split made it shows the server's result.
   */
  splitTarget?: string
  /** A person added this line by hand (its origin is user-insert): the timing lock leaves its times movable. */
  userAdded?: true
  /** Who speaks it (the cell's cast name, as the laptop's timeline chips and recorder show it), when the file has one. */
  speaker?: string
  /**
   * Subtitle and other timed files: where the line sits on the clock, in whole milliseconds (the cell's
   * start_ms / end_ms, shared by source and translation). Undefined for untimed lines.
   */
  startMs?: number
  endMs?: number
  backTranslation?: string
  /** Someone else changed this line since you last opened it; cleared when you open it in the editor. */
  remoteChange?: { by: string; at: number }
  /**
   * "Someone else changed this": my change to this line lost to theirs (two people, one line, the same moment; the
   * server keeps the first, as it does for the website). The line shows theirs; mine is in `mine` (and in the
   * history, marked lost) until I use it or dismiss this. Never cleared on its own.
   */
  conflict?: LineConflict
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

/**
 * A file's name as people see it everywhere: its translated name ("Gohu"), else the source book ("Psalms"). The
 * project page always named files this way; Import, Export, Search and others used the source name (Dec 15).
 */
export function fileTitle(f: Pick<FileInfo, 'book' | 'targetBook'>): string {
  return f.targetBook || f.book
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
  /**
   * The server's head of the line's chain when this change was first made on the phone (or when its editor opened):
   * the parent its edit is sent on. If someone else's edit lands first the server keeps theirs and reports mine as
   * stale, and the line shows "someone else changed this". Undefined on entries from before Dec 15 (they are sent on
   * the head the phone knows at send time, as before). Null: the line had no translation on the server.
   */
  baseHead?: string | null
  /** The translation the change was made over, to tell an edit of the words from a validation alone. */
  baseTarget?: string
  /**
   * The line's other server-side fields as the server had them when the change was made: its times, hidden, label
   * and source words. Only a field the person changed is sent, so a change made on a computer meanwhile (and
   * landed on the phone's copy of the server by Live) is never undone by an older copy (review Dec 16, #3).
   * Undefined on entries from before Dec 16 (then every field that differs from the server's copy is sent).
   */
  baseSpan?: { startMs: number; endMs: number } | null
  baseHidden?: boolean
  /** '' = no label. */
  baseLabel?: string
  baseSource?: string
}

/** What a lost change was: my words (an edit), or my validation of words that had changed under it. */
export type LineConflict = { kind: 'text' | 'validation'; mine: string; by: string; at: number }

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

/** "Mark 1", "Song of Solomon 2": a book's name and a chapter number, nothing else (not "Season 1 · Episode 1"). */
export function isScriptureTitle(title: string): boolean {
  return /^(\d\s)?[^\d·•|,–—-]+\s\d+$/u.test(title.trim())
}

/**
 * A chapter's short name for tight spots (the dock): "Mark 1" stays as it is; a long name keeps the numbers of its
 * parts ("Season 1 · Episode 7" → "S1 · E7"); anything else stays whole and the caller lets it shrink.
 */
export function shortChapterName(title: string): string {
  if (title.length <= 14 || isScriptureTitle(title)) return title
  const parts = title.split(/\s*[·•|,–—-]\s*/).filter(Boolean)
  const short = parts.map((part) => {
    const m = /^([^\d\s]+)\s*(\d+)$/u.exec(part.trim())
    return m ? `${m[1]!.slice(0, 1).toUpperCase()}${m[2]}` : undefined
  })
  return short.every((x) => x !== undefined) && short.length > 0 ? short.join(' · ') : title
}

/**
 * A line's reference for a title bar: "Mark 1:4", "1 Thessalonians 3:4" for a book and chapter, else "Line 4" (a
 * sermon or an episode, whose single chapter is the whole file).
 */
export function titleRef(chapter: Chapter, line: Line): string {
  if (line.kind === 'heading') return 'Heading'
  return isScriptureTitle(chapter.title) ? `${chapter.title}:${line.verse}` : `Line ${line.verse}`
}

/** "1:2" */
export function shortRef(chapter: Chapter, line: Line): string {
  return line.kind === 'heading' ? 'heading' : `${chapter.number}:${line.verse}`
}
