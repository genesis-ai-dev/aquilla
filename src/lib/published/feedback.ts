import DOMPurify from "dompurify"
import { v5 } from "uuid"
import { enqueueEvents, type BuildEventInput } from "@/lib/sync/events-emit"
import { fetchCommentsForProject } from "@/lib/sync/comments-read"
import { fetchSyncToken } from "@/lib/sync/sync-token"
import type { SharedNote } from "./api"

/**
 * Anyone holding a review link can write a note, and the comment made from it
 * carries the publisher's name. Break `@[username]` so a note cannot mention a
 * member, which would email them "<publisher> mentioned you" with its text.
 */
const withoutMentions = (text: string) => text.replaceAll("@[", "@ [")

export function noteEvents(projectId: string, token: string, author: string, notes: SharedNote[]) {
  const id = (key: string, kind: string) => v5(JSON.stringify([projectId, token, key, kind]), v5.URL)
  const events: BuildEventInput<"comment.create">[] = []
  const roots = new Map<string, SharedNote>()
  for (const note of [...notes].sort((a, b) => Number(!!a.replyTo) - Number(!!b.replyTo))) {
    const text = DOMPurify.sanitize(note.html, { RETURN_DOM_FRAGMENT: true })?.textContent?.trim()
    if (!text) continue
    const { fileId, cellId } = note
    const parent = note.replyTo && roots.get(note.replyTo)
    if (note.replyTo && (!parent || parent.cellId !== cellId || parent.fileId !== fileId)) continue
    if (!note.replyTo) roots.set(note.id, note)
    events.push({
      kind: "comment.create", id: id(note.id, "event"), projectId, fileId, cellId, author,
      payload: {
        scope: { kind: "cell", fileId, cellId }, commentId: id(note.id, "comment"),
        parentCommentId: parent ? id(parent.id, "comment") : null,
        body: "Seed Bible · " + note.ref + "\n" + withoutMentions(text),
      },
    })
  }
  return events
}

export async function queueNotes(
  projectId: string, token: string, author: string, notes: SharedNote[],
  jwt: string, seen: Set<string>, signal: AbortSignal,
) {
  const events = noteEvents(projectId, token, author, notes)
    .filter(e => !seen.has(e.payload.commentId))
  if (!events.length || signal.aborted) return 0
  const auth = await fetchSyncToken(jwt, projectId, "any")
  const existing = await fetchCommentsForProject(projectId, auth.token)
  if (signal.aborted) return 0
  for (const comment of existing) seen.add(comment.commentId)
  const pending = events.filter(e => !seen.has(e.payload.commentId))
  if (pending.length) await enqueueEvents(pending)
  for (const event of pending) seen.add(event.payload.commentId)
  return pending.length
}
