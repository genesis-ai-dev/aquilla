// The sync worker's cells, as the phone's project model. A file's cells come back as source and target rows paired by
// cellId (paired=1); the phone keeps one Line per cell. Scripture cells ("GEN 1:3") group into chapters by their
// reference; any other file is one chapter named after the file. A line's id is `${fileId}|${cellId}`, because two
// files can each have a cell "GEN 1:1".

import { parseScriptureReference } from '@/lib/scripture-reference'
import type { Chapter, Comment, FileInfo, Line } from './types'

export type CellRow = {
  cellId: string
  side: 'source' | 'target'
  targetLang?: string
  laneId?: string | null
  value: string
  type: string | null
  canonicalRef: string | null
  eventId: string
  sourceEventId: string | null
  lastEditor: string | null
  lastEditAt: number
  validated: boolean
  aiDrafted?: boolean
  sequenceIndex?: number | null
  /** The source row this one follows in the file (the anchor chain); null for the first. */
  anchorCellId?: string | null
  hidden?: boolean
  /** The cell's extra fields; `cast_name` is who speaks it. */
  metadata?: Record<string, unknown> | null
  /** The rich-text variant (formatting), when the cell has one; read by Export's More formats. */
  valueHtml?: string | null
  /** Timed files: where the cell sits on the clock (start_ms / end_ms), the same on both sides. Cue start and end in milliseconds. */
  startMs?: number | null
  endMs?: number | null
}

/** A cell's span on the clock, from either side, when it has one. */
export function spanOf(...rows: (CellRow | undefined)[]): { startMs: number; endMs: number } | undefined {
  for (const r of rows) if (r && typeof r.startMs === 'number' && typeof r.endMs === 'number') return { startMs: r.startMs, endMs: r.endMs }
  return undefined
}

/** A cell's hand-typed label (metadata.cellLabel on the source row, the website's cell.label.set). */
export function cellLabel(source: CellRow | undefined): string | undefined {
  const v = source?.metadata?.cellLabel
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

/** A cell's speaker (metadata.cast_name), from either side. */
export function castName(...rows: (CellRow | undefined)[]): string | undefined {
  for (const r of rows) {
    const v = r?.metadata?.cast_name
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return undefined
}

export type CommentRecord = {
  commentId: string
  scopeKind: 'cell' | 'file' | 'project'
  fileId: string | null
  cellId: string | null
  parentCommentId: string | null
  body: string
  resolved: boolean
  authorId: string
  authorLabel: string | null
  createdAt: number
  deletedAt: number | null
  /** The cell's translation when the thread started (AQU-692). */
  createdForTranslated?: string | null
  updatedAt?: number
}

/**
 * @mentions on the wire are `@[username]`, as the website writes them (src/lib/comments/comment-helpers.ts); the
 * server notifies only those. The phone shows and edits them as plain `@username`, and turns each `@word` that starts
 * a word back into the website's form when it sends (an email address is never one: its @ follows a letter).
 */
export function toWireMentions(text: string): string {
  return text.replace(/(^|[\s(])@([\w-]+(?:\.[\w-]+)*)/g, '$1@[$2]')
}
export function fromWireMentions(text: string): string {
  return text.replace(/@\[([^[\]\r\n]+)\]/g, '@$1')
}
/** Whether a comment body mentions this username, in either form. */
export function mentionsUser(body: string, username: string): boolean {
  const u = username.toLowerCase()
  const shown = fromWireMentions(body).toLowerCase()
  return new RegExp(`(^|[\\s(])@${u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(shown)
}

/** A server comment as the phone keeps it. */
export function commentFromRecord(c: CommentRecord): Comment {
  return {
    id: c.commentId,
    author: c.authorLabel ?? c.authorId,
    at: c.createdAt,
    text: c.deletedAt ? '' : fromWireMentions(c.body),
    parentId: c.parentCommentId ?? null,
    resolved: c.parentCommentId ? undefined : !!c.resolved,
    ...(c.deletedAt ? { deleted: true } : {}),
    ...(c.updatedAt && c.updatedAt > c.createdAt + 1000 && !c.deletedAt ? { edited: true } : {}),
    ...(c.createdForTranslated != null ? { forTranslation: plain(c.createdForTranslated) } : {}),
  }
}

/** What the server has for one comment, to tell an edit, a resolve or a delete made on the phone. */
export function commentSig(c: Pick<Comment, 'text' | 'resolved' | 'deleted'>) {
  return `${c.deleted ? 1 : 0}|${c.resolved ? 1 : 0}|${c.deleted ? '' : c.text}`
}

/** What the server knows about a line, kept by the transport to turn local changes into events. */
export type ServerCell = {
  fileId: string
  cellId: string
  target: string
  /** The target row's chain head; null when the cell has no translation row yet. */
  targetEventId: string | null
  sourceEventId: string | null
  targetLang: string
  laneId: string | null
  validated: boolean
  hidden: boolean
  /** Who wrote the current translation, and whether the AI did (to name the winner of a conflict). */
  lastEditor?: string | null
  aiDrafted?: boolean
  /** The cell's span on the clock as the server has it (timed files). */
  startMs?: number
  endMs?: number
  /**
   * The source side as the server had it when the phone last read it: its words, its label (metadata.cellLabel),
   * where it sits (anchor, order key) and its type. A change the phone makes to these is sent (data/structure.ts);
   * undefined on copies kept before Dec 16 (then only the label and hiding are compared, against nothing set).
   */
  source?: string
  label?: string
  anchorCellId?: string | null
  sequenceIndex?: number | null
  sourceType?: string | null
  /** Comment ids the server already has. */
  commentIds: string[]
  /** What the server has for each of them (commentSig), to send only real edits, resolves and deletes. */
  commentSigs?: Record<string, string>
}

export const lineIdOf = (fileId: string, cellId: string) => `${fileId}|${cellId}`
export function splitLineId(lineId: string): { fileId: string; cellId: string } {
  const i = lineId.indexOf('|')
  return { fileId: lineId.slice(0, i), cellId: lineId.slice(i + 1) }
}

/** Plain text from a cell value that may carry markup. */
export function plain(value: string | null | undefined): string {
  if (!value) return ''
  return value.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
}

export type FileMeta = { fileId: string; name: string; sourceLanguage: string; targetLanguage: string }

/**
 * One file's rows as lines and chapters. `me` is the signed-in username: a validated cell counts as validated by
 * its last editor unless that is unknown (the read API says only whether a cell is validated, not by whom).
 */
export function fileFromRows(meta: FileMeta, rows: CellRow[], comments: CommentRecord[]) {
  const bySide = new Map<string, { source?: CellRow; target?: CellRow; order: number }>()
  rows.forEach((r, i) => {
    const e = bySide.get(r.cellId) ?? { order: i }
    if (r.side === 'source') e.source = r
    else if (!e.target || r.lastEditAt > e.target.lastEditAt) e.target = r
    bySide.set(r.cellId, e)
  })
  const commentsByCell = new Map<string, CommentRecord[]>()
  for (const c of comments) {
    if (c.scopeKind !== 'cell' || !c.cellId || c.fileId !== meta.fileId) continue
    const list = commentsByCell.get(c.cellId) ?? []
    list.push(c)
    commentsByCell.set(c.cellId, list)
  }

  const lines: Record<string, Line> = {}
  const chapters: Record<string, Chapter> = {}
  const chapterOrder: string[] = []
  const server: Record<string, ServerCell> = {}
  let bookName: string | undefined
  const ordered = [...bySide.entries()].sort((a, b) => (a[1].source?.sequenceIndex ?? a[1].order) - (b[1].source?.sequenceIndex ?? b[1].order))
  for (const [cellId, { source, target }] of ordered) {
    const ref = parseScriptureReference(source?.canonicalRef ?? cellId)
    const verse = ref?.verse ? parseInt(ref.verse, 10) : undefined
    const chapterKey = ref ? `${meta.fileId}#${ref.bookCode} ${ref.chapter}` : `${meta.fileId}#all`
    if (ref) bookName = bookName ?? ref.bookName
    let chapter = chapters[chapterKey]
    if (!chapter) {
      const number = ref ? parseInt(ref.chapter, 10) : 1
      chapter = {
        id: chapterKey,
        fileId: meta.fileId,
        number,
        title: ref ? `${ref.bookName} ${ref.chapter}` : meta.name,
        targetTitle: ref ? `${ref.bookName} ${ref.chapter}` : meta.name,
        lineIds: [],
      }
      chapters[chapterKey] = chapter
      chapterOrder.push(chapterKey)
    }
    const id = lineIdOf(meta.fileId, cellId)
    const isHeading = !!source?.type && /heading|section|title|paratext/i.test(source.type)
    const text = plain(target?.value)
    const cellComments = (commentsByCell.get(cellId) ?? []).sort((a, b) => a.createdAt - b.createdAt)
    const lineComments: Comment[] = cellComments.map(commentFromRecord)
    const editor = target?.lastEditor ?? 'someone'
    lines[id] = {
      id,
      chapterId: chapterKey,
      kind: isHeading ? 'heading' : 'verse',
      verse: isHeading ? undefined : (verse ?? chapter.lineIds.length + 1),
      source: plain(source?.value),
      target: text,
      isAiDraft: !!target?.aiDrafted && !target.validated,
      validations: target?.validated ? [{ by: editor, at: target.lastEditAt }] : [],
      comments: lineComments,
      commentsResolved: lineComments.some((c) => !c.parentId && !c.deleted) && lineComments.filter((c) => !c.parentId && !c.deleted).every((c) => c.resolved),
      history: text ? [{ id: target!.eventId, text, author: target?.aiDrafted ? 'ai' : editor, at: target!.lastEditAt }] : [],
      isHidden: !!source?.hidden,
      ...(cellLabel(source) ? { label: cellLabel(source) } : {}),
      ...(castName(source, target) ? { speaker: castName(source, target) } : {}),
      ...((source?.metadata?.aquillaOrigin as { kind?: unknown } | undefined)?.kind === 'user-insert' ? { userAdded: true as const } : {}),
      ...spanOf(source, target),
      rev: 1,
    }
    chapter.lineIds.push(id)
    server[id] = {
      fileId: meta.fileId,
      cellId,
      target: text,
      targetEventId: target?.eventId ?? null,
      sourceEventId: source?.eventId ?? null,
      targetLang: target?.targetLang ?? meta.targetLanguage ?? '',
      laneId: target?.laneId ?? null,
      validated: !!target?.validated,
      hidden: !!source?.hidden,
      source: plain(source?.value),
      ...(cellLabel(source) ? { label: cellLabel(source) } : {}),
      anchorCellId: source?.anchorCellId ?? null,
      sequenceIndex: source?.sequenceIndex ?? null,
      sourceType: source?.type ?? null,
      lastEditor: target?.lastEditor ?? null,
      aiDrafted: !!target?.aiDrafted,
      ...spanOf(source, target),
      commentIds: cellComments.map((c) => c.commentId),
      commentSigs: Object.fromEntries(lineComments.map((c) => [c.id, commentSig(c)])),
    }
  }
  const file: FileInfo = {
    id: meta.fileId,
    book: bookName && chapterOrder.length > 0 && bookName.length < meta.name.length ? bookName : meta.name.replace(/\.[a-z0-9]{1,5}$/i, ''),
    targetBook: bookName ?? meta.name,
    sourceLanguage: meta.sourceLanguage || 'Source',
    targetLanguage: meta.targetLanguage || 'Translation',
    chapterIds: chapterOrder,
    sizeBytes: rows.reduce((n, r) => n + (r.value?.length ?? 0) + 120, 0),
  }
  return { file, chapters, lines, server }
}

/**
 * What a waiting change was made over (OutboxEntry.baseHead / baseTarget): its edit is chained on `head`, so the
 * server keeps whichever of two edits of one line arrives first and reports the other as stale (the website's
 * rule, AD-2), instead of the later one silently replacing the earlier. `skipValidation`: the words changed under
 * this change, so a validation in it is not sent (it would be of words the person never saw).
 */
export type ChangeBase = {
  head?: string | null
  target?: string
  skipValidation?: boolean
  /**
   * The line's times, hidden and label as they were when the change was made (OutboxEntry.baseSpan…). Each is sent
   * only when the line differs from it, i.e. the person changed it: a line the phone merely has an older copy of
   * never sends it back over a newer change from a computer (review Dec 16, #3). Undefined: compared with the
   * server's copy only.
   */
  span?: { startMs: number; endMs: number } | null
  hidden?: boolean
  label?: string
}

/** The events that turn the server's copy of a line into the phone's. Order matters: text first, then validation. */
export function eventsFor(base: ServerCell, line: Line | null, me: string, projectId: string, newId: (key: string) => string, now: number, made: ChangeBase = {}) {
  const events: Record<string, unknown>[] = []
  if (!line) return events
  // Each event's id is asked for by what it is (kind, parent, payload), so a transport can keep one change's ids the
  // same across retries, and an event that differs in any way gets a different id
  const envelope = (kind: string, parentId: string | null, payload: Record<string, unknown>) => ({
    id: newId(`${kind}|${parentId ?? ''}|${JSON.stringify(payload)}`),
    schemaVersion: 1,
    kind,
    projectId,
    fileId: base.fileId,
    cellId: base.cellId,
    parentId,
    author: me,
    payload,
    clientTs: now,
  })
  let editEventId = base.targetEventId
  // My words differ from the server's, and (when known) I changed them: a line the phone merely has an older copy
  // of is never sent back over the server's newer words
  const textChanged = line.target !== base.target && (made.target === undefined || line.target !== made.target)
  const parent = made.head !== undefined ? made.head : base.targetEventId
  if (textChanged) {
    const ev = envelope(parent ? 'target.cell.commit' : 'target.cell.create', parent, {
      value: line.target,
      targetLang: base.targetLang,
      ...(base.laneId ? { laneId: base.laneId } : {}),
      ...(base.sourceEventId ? { sourceEventId: base.sourceEventId } : {}),
      ...(line.isAiDraft ? { ai_suggestion: true } : {}),
    })
    events.push(ev)
    editEventId = ev.id as string
  }
  // A new span on the clock (Edit timestamps): not on the translation's chain, so no parent; both ends sent
  const madeSpan = made.span === undefined ? undefined : made.span ? `${made.span.startMs}-${made.span.endMs}` : ''
  if (line.startMs !== undefined && line.endMs !== undefined && (line.startMs !== base.startMs || line.endMs !== base.endMs) && madeSpan !== `${line.startMs}-${line.endMs}`) {
    events.push(envelope('cell.retime', null, { startMs: Math.round(line.startMs), endMs: Math.round(line.endMs) }))
  }
  // Hiding and the label are on the source row and not on any chain (the website's source.cell.visibility.set and
  // cell.label.set): no parent, applied whatever else changed
  if (line.isHidden !== base.hidden && (made.hidden === undefined || line.isHidden !== made.hidden)) events.push(envelope('source.cell.visibility.set', null, { hidden: line.isHidden }))
  const label = line.label?.trim() ?? ''
  if (label !== (base.label ?? '') && (made.label === undefined || label !== made.label)) events.push(envelope('cell.label.set', null, { label: label || null }))
  const wantValidated = line.validations.length > 0
  // A new commit starts unvalidated on the server, so only a wanted validation needs sending after it
  if (!made.skipValidation && editEventId && ((textChanged && wantValidated) || (!textChanged && wantValidated !== base.validated))) {
    events.push(
      envelope(wantValidated ? 'cell.validate' : 'cell.unvalidate', null, {
        editEventId,
        targetLang: base.targetLang,
        ...(base.laneId ? { laneId: base.laneId } : {}),
      }),
    )
  }
  // Comments: new ones (threads first, so a reply's thread is there before it), then edits, resolves and deletes
  const known = new Set(base.commentIds)
  const ordered = [...line.comments].sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId))
  for (const c of ordered) {
    if (known.has(c.id)) continue
    if (c.deleted) continue
    events.push({
      // The server wants its own id shape; the phone's id is remembered as sent (see the transport)
      localCommentId: c.id,
      ...envelope('comment.create', null, {
        commentId: /^[0-9a-f-]{36}$/.test(c.id) ? c.id : newId(`commentId|${c.id}`),
        scope: { kind: 'cell', fileId: base.fileId, cellId: base.cellId },
        body: toWireMentions(c.text),
        parentCommentId: c.parentId ?? null,
        ...(c.forTranslation !== undefined && !c.parentId ? { createdForTranslated: c.forTranslation } : {}),
      }),
      cellId: base.cellId,
    })
    if (!c.parentId && c.resolved) events.push(envelope('comment.resolve', null, { commentId: c.id, resolved: true }))
  }
  for (const c of line.comments) {
    if (!known.has(c.id)) continue
    const was = base.commentSigs?.[c.id]
    if (was === undefined || was === commentSig(c)) continue
    const [wasDeleted, wasResolved, wasText] = [was.slice(0, 1) === '1', was.slice(2, 3) === '1', was.slice(4)]
    if (c.deleted) {
      if (!wasDeleted) events.push(envelope('comment.delete', null, { commentId: c.id }))
      continue
    }
    if (c.text !== wasText) events.push(envelope('comment.edit', null, { commentId: c.id, body: toWireMentions(c.text) }))
    if (!c.parentId && !!c.resolved !== wasResolved) events.push(envelope('comment.resolve', null, { commentId: c.id, resolved: !!c.resolved }))
  }
  return events
}
