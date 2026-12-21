// Seed Bible's annotationRecordKey points at a dedicated CasualOS record.
// Do not accept a record name or a records server from the caller.
import { z } from "zod"
import type { Passage } from "./manifest"
import type { PublishedLine } from "./bible-api"

const note = z.object({
  id: z.string().min(1).max(256),
  translationId: z.string(),
  bookId: z.string().regex(/^[1-3]?[A-Z]{2,3}$/),
  chapterNumber: z.number().int().positive(),
  verseNumber: z.number().int().positive().nullish(),
  verseNumbers: z.array(z.number().int().positive()).nullish(),
  endVerseNumber: z.number().int().positive().nullish(),
  data: z.object({
    type: z.literal("comment"),
    html: z.string().max(50000),
    replyTo: z.string().max(256).nullish(),
  }),
})

async function procedure(session: string, name: string, input: object) {
  const response = await fetch("https://api.ao.bot/api/v3/callProcedure", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { Authorization: "Bearer " + session, "Content-Type": "application/json" },
    body: JSON.stringify({ procedure: name, input }),
  })
  if (!response.ok) throw new Error("Records unavailable")
  return response.json()
}

export async function reviewKey(db: AquillaDb, token: string, session: string) {
  const { recordKey } = z.object({ success: z.literal(true), recordKey: z.string().min(1) })
    .parse(await procedure(session, "createRecordKey", {
      recordName: crypto.randomUUID(), policy: "subjectless",
    }))
  // Concurrent requests must both return the key that won.
  const saved = await db.prepare(`UPDATE published_bibles
    SET annotation_key = COALESCE(annotation_key, ?)
    WHERE token = ? AND revoked_at IS NULL RETURNING annotation_key`)
    .bind(recordKey, token).first<{ annotation_key: string }>()
  if (!saved) throw new Error("Publication unavailable")
  return saved.annotation_key
}

type Source = { fileId?: string; lines: PublishedLine[] }

export async function sharedNotes(
  session: string, key: string, translation: string,
  resolve: (passage: Passage) => Promise<Source>,
) {
  const sources = new Map<string, Source>()
  const notes = []
  let address: string | undefined
  for (let page = 0; page < 50; page++) {
    const { items } = z.object({
      success: z.literal(true),
      items: z.array(z.object({ address: z.string(), data: z.unknown() })),
    }).parse(await procedure(session, "listData", { recordName: key, address }))
    if (!items.length) return notes
    for (const item of items) {
      const parsed = note.safeParse(item.data)
      if (!parsed.success) continue
      const n = parsed.data
      if (n.id !== item.address || n.translationId !== translation) continue
      const verse = n.verseNumber ?? n.verseNumbers?.[0]
      if (!verse) continue
      const ref = n.bookId + " " + n.chapterNumber
      if (!sources.has(ref)) sources.set(ref, await resolve({ book: n.bookId, chapter: n.chapterNumber }))
      const source = sources.get(ref)!
      const line = source.lines.find(l => l.text.trim() && l.ref?.split("-")[0] === ref + ":" + verse)
      if (!source.fileId || !line?.cellId) continue
      notes.push({ id: n.id, fileId: source.fileId, cellId: line.cellId,
        ref: ref + ":" + verse + (n.endVerseNumber ? "-" + n.endVerseNumber : ""),
        html: n.data.html, replyTo: n.data.replyTo ?? null })
    }
    const next = items[items.length - 1].address
    if (next === address) break
    address = next
  }
  throw new Error("Incomplete annotation list")
}
