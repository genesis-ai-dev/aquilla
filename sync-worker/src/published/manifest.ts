import { countedFileSql } from "../../../db/shared/counted-files"
import { compareByCanonicalBookOrder } from "../../../src/lib/file-labeling/bible-book-names"
import { buildBooks, type PublishedBook, type PublishedLine } from "./bible-api"

// Virtual files keep their source references in R2. For older imports with
// no format or book code, check for a verse address in the SQL projection.
export const scriptureFile = `${countedFileSql("f")} AND (
  f.book_code IS NOT NULL OR f.kind IN ('usfm','usx','ebible','bible','helloao')
  OR EXISTS (SELECT 1 FROM cells c WHERE c.project_id = f.project_id
    AND c.file_id = f.id AND c.side = 'source' AND c.tombstoned_at IS NULL
    AND c.hidden_at IS NULL AND c.canonical_ref ~ '^[1-3]{0,1}[A-Za-z]{2,3} [0-9]+:[0-9]+')
)`

export interface Scope {
  project_id: string
  lane_id: string
  selection: string[] | null
  approved_only: boolean
}

export interface Passage { book: string; chapter: number }

interface Entry {
  id: string
  name: string
  revision: string
  books: PublishedBook[] | null
}

// Use the same per-file high water mark as /cells. A changed file gets a
// fresh index. Never cache verse text or use a cached list of visible cells.
export async function manifest(
  db: AquillaDb, scope: Scope,
  read: (fileId: string, passage?: Passage) => Promise<PublishedLine[]>,
  passage?: Passage,
) {
  const index = scope.approved_only ? "published_approved_book_index" : "published_book_index"
  // Changing how many approvals a verse needs moves approved_count but writes
  // no event, so approved links watch the count as well.
  const { results } = await db.prepare(`WITH eligible AS (
      SELECT f.id, f.name, concat_ws(':', f.event_id, f.head_revision_n, f.last_edit_at, COALESCE((
        SELECT max(e.server_seq) FROM events e
        WHERE e.project_id = f.project_id AND e.file_id = f.id
      ), 0)${scope.approved_only ? ", f.approved_count" : ""}) AS revision
      FROM files f WHERE f.project_id = ? AND ${countedFileSql("f")}
        AND (f.source_virtual OR ${scriptureFile} OR NOT ?::boolean)
        AND (?::boolean OR f.id IN (SELECT jsonb_array_elements_text(?::text::jsonb)))
    )
    SELECT f.*, i.books FROM eligible f LEFT JOIN ${index} i
      ON i.file_id = f.id AND i.project_id = ? AND i.lane_id = ? AND i.revision = f.revision
    ORDER BY f.id`)
    .bind(scope.project_id, scope.selection === null, scope.selection === null, JSON.stringify(scope.selection ?? []),
      scope.project_id, scope.lane_id).all<Entry>()
  const books = new Map<string, PublishedBook>()
  const files = new Map<string, string>()
  const pending: Entry[] = []
  for (const file of results) {
    let toc = file.books
    if (!toc) {
      const full = buildBooks(await read(file.id))
      toc = full.map(book => ({ ...book, chapters: book.chapters.map(ch => ({
        ...ch, content: [],
      })) }))
      pending.push({ ...file, books: toc })
    }
    for (const book of toc) {
      if (!book.chapters.some(ch => ch.numberOfVerses)) continue
      const merged = books.get(book.id) ?? { ...book, chapters: [] }
      for (const chapter of book.chapters) {
        if (!chapter.numberOfVerses) continue
        const key = book.id + "/" + chapter.number
        // Never mix two independent translations of the same chapter.
        if (files.has(key)) continue
        files.set(key, file.id)
        merged.chapters.push(chapter)
      }
      books.set(book.id, merged)
    }
  }
  if (pending.length) {
    await db.prepare(`INSERT INTO ${index}
      (project_id, lane_id, file_id, revision, books)
      SELECT ?, ?, x.id, x.revision, x.books FROM jsonb_to_recordset(?::text::jsonb)
        AS x(id text, revision text, books jsonb)
      ON CONFLICT (project_id, lane_id, file_id) DO UPDATE
      SET revision = excluded.revision, books = excluded.books`)
      .bind(scope.project_id, scope.lane_id, JSON.stringify(pending)).run()
  }
  const ordered = [...books.values()].sort((a, b) => compareByCanonicalBookOrder(a.id, b.id))
  for (const book of ordered) book.chapters.sort((a, b) => a.number - b.number)
  const fileId = passage && files.get(passage.book + "/" + passage.chapter)
  const lines = fileId ? await read(fileId, passage) : []
  if (passage && fileId) {
    const chapter = buildBooks(lines).find(b => b.id === passage.book)
      ?.chapters.find(ch => ch.number === passage.chapter)
    const current = books.get(passage.book)!.chapters
    const at = current.findIndex(ch => ch.number === passage.chapter)
    if (chapter?.numberOfVerses) current[at] = chapter
    else current.splice(at, 1)
  }
  return { books: ordered.filter(b => b.chapters.length), files: results, served: [...new Set(files.values())], lines, fileId }
}
