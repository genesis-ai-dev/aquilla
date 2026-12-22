// Read-only scan. Project ids are bound parameters, never interpolated.
// metadata is selected so classify can see notes parked in usfmNotes.

import type { AquillaDb } from "../../db/shim/postgres"
import { attachResolvedLanes } from "./classify"
import type { FootnoteEvent, HistRow, LaneRow, LiveCell, RefRow } from "./types"

const PAGE = 2500

const LIVE_SELECT = `SELECT o.name AS org_name, p.name AS project_name, c.project_id, c.lane_id,
  l.language AS lane_language, l.lang_code, l.name AS lane_name,
  c.file_id, c.cell_id, c.canonical_ref, c.validated, c.event_id AS live_event_id,
  le.server_seq AS live_seq, c.value, c.value_html, c.metadata
 FROM cells c
 JOIN lanes l ON l.project_id = c.project_id AND l.id = c.lane_id
 JOIN projects p ON p.id = c.project_id
 LEFT JOIN organizations o ON o.id = p.org_id
 LEFT JOIN events le ON le.id = c.event_id
 WHERE c.side = 'target' AND l.archived_at IS NULL AND l.role = 'target'
   AND (c.value_html LIKE '%data-footnote%' OR c.value_html LIKE '%footnote-marker%'
        OR strpos(c.value, chr(92) || 'f') > 0 OR strpos(c.value_html, chr(92) || 'f') > 0)`

export function livePageSql(projectId: string | null): { sql: string; binds: unknown[] } {
  const filter = projectId ? " AND c.project_id = ?" : ""
  return {
    sql: `${LIVE_SELECT}${filter} ORDER BY c.project_id, c.file_id, c.cell_id, c.lane_id LIMIT ? OFFSET ?`,
    binds: projectId ? [projectId] : [],
  }
}

const EVENT_SELECT = `SELECT id, project_id, file_id, cell_id, server_seq, author,
  payload::json->>'laneId' AS lane_id,
  payload::json->>'targetLang' AS target_lang,
  payload::json->>'value' AS value,
  payload::json->>'valueHtml' AS value_html
 FROM events
 WHERE kind = 'target.cell.commit'
   AND (strpos(payload, chr(92) || chr(92) || 'f') > 0 OR payload LIKE '%data-footnote%')`

export function eventPageSql(projectId: string | null): { sql: string; binds: unknown[] } {
  const filter = projectId ? " AND project_id = ?" : ""
  return {
    sql: `${EVENT_SELECT}${filter} ORDER BY project_id, id LIMIT ? OFFSET ?`,
    binds: projectId ? [projectId] : [],
  }
}

async function page<T>(db: AquillaDb, built: { sql: string; binds: unknown[] }): Promise<T[]> {
  const rows: T[] = []
  let offset = 0
  for (;;) {
    const { results } = await db.prepare(built.sql).bind(...built.binds, PAGE, offset).all<T>()
    rows.push(...results)
    if (results.length < PAGE) break
    offset += PAGE
  }
  return rows
}

export async function scanProject(db: AquillaDb, projectId: string | null): Promise<{
  live: LiveCell[]
  live2: LiveCell[]
  lanes: LaneRow[]
  events: FootnoteEvent[]
}> {
  const live = await page<LiveCell>(db, livePageSql(projectId))
  const events = await page<FootnoteEvent>(db, eventPageSql(projectId))
  const projectIds = [...new Set([...live.map((cell) => cell.project_id), ...events.map((event) => event.project_id)])]
  const lanes = projectIds.length
    ? (await db.prepare(
        `SELECT project_id, id, role, name, lang_code, language, legacy_tag, position, archived_at, created_at
           FROM lanes WHERE project_id = ANY(?::text[]) ORDER BY project_id, position, id`,
      ).bind(projectIds).all<LaneRow>()).results
    : []
  const resolved = attachResolvedLanes(events, lanes)
  const have = new Set(live.map((cell) => `${cell.project_id}\0${cell.file_id}\0${cell.cell_id}\0${cell.lane_id}`))
  const need = resolved.filter((event) => event.res_lane && !have.has(`${event.project_id}\0${event.file_id}\0${event.cell_id}\0${event.res_lane}`))
  const live2: LiveCell[] = []
  for (let i = 0; i < need.length; i += 400) {
    const chunk = need.slice(i, i + 400)
    const { results } = await db.prepare(
      `${LIVE_SELECT}
       AND (c.project_id, c.file_id, c.cell_id, c.lane_id) IN (
         SELECT * FROM unnest(?::text[], ?::text[], ?::text[], ?::text[])
       )`,
    ).bind(
      chunk.map((event) => event.project_id),
      chunk.map((event) => event.file_id),
      chunk.map((event) => event.cell_id),
      chunk.map((event) => event.res_lane),
    ).all<LiveCell>()
    live2.push(...results)
  }
  return { live, live2, lanes, events: resolved }
}

export async function fetchContext(
  db: AquillaDb,
  hits: Array<{ key: [string, string, string, string]; cases: string[]; action: string }>,
): Promise<{ refs: RefRow[]; hist: HistRow[] }> {
  const refKeys = unique(hits.map((hit) => hit.key.slice(0, 3) as [string, string, string]))
  const histKeys = unique(
    hits
      .filter((hit) => hit.cases.includes("lost-note") || hit.action === "copy")
      .map((hit) => hit.key.slice(0, 3) as [string, string, string]),
  )
  const refs: RefRow[] = []
  for (const chunk of chunks(refKeys, 500)) {
    const { results } = await db.prepare(
      `SELECT c.project_id, c.file_id, c.cell_id, c.canonical_ref, fl.name AS file_name
         FROM cells c
         JOIN unnest(?::text[], ?::text[], ?::text[]) AS k(project_id, file_id, cell_id)
           ON c.project_id = k.project_id AND c.file_id = k.file_id AND c.cell_id = k.cell_id
         LEFT JOIN files fl ON fl.id = c.file_id
        WHERE c.side = 'source'`,
    ).bind(chunk.map((k) => k[0]), chunk.map((k) => k[1]), chunk.map((k) => k[2])).all<RefRow>()
    refs.push(...results)
  }
  const hist: HistRow[] = []
  for (const chunk of chunks(histKeys, 300)) {
    const { results } = await db.prepare(
      `SELECT e.id, e.project_id, e.file_id, e.cell_id, e.server_seq, e.author, e.client_ts,
              e.provenance::text AS prov,
              e.payload::json->>'laneId' AS lane_id,
              e.payload::json->>'targetLang' AS target_lang,
              (strpos(e.payload, chr(92) || chr(92) || 'f ') > 0) AS has_f,
              (e.payload LIKE '%data-footnote%') AS has_df,
              (e.payload::json->'ai_draft') IS NOT NULL AS ai
         FROM events e
         JOIN unnest(?::text[], ?::text[], ?::text[]) AS k(p, f, ce)
           ON e.project_id = k.p AND e.file_id = k.f AND e.cell_id = k.ce
        WHERE e.kind = 'target.cell.commit'`,
    ).bind(chunk.map((k) => k[0]), chunk.map((k) => k[1]), chunk.map((k) => k[2])).all<HistRow>()
    hist.push(...results)
  }
  return { refs, hist }
}

function unique(keys: Array<[string, string, string]>): Array<[string, string, string]> {
  const seen = new Set<string>()
  const out: Array<[string, string, string]> = []
  for (const key of keys) {
    const id = key.join("\0")
    if (seen.has(id)) continue
    seen.add(id)
    out.push(key)
  }
  return out
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}
