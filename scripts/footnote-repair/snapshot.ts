// Read-only before-image of every planned cell. Taken before every write.

import type { AquillaDb } from "../../db/shim/postgres"
import type { PlanEntry, SnapshotRow } from "./types"

export async function snapshotPlanned(db: AquillaDb, plan: readonly PlanEntry[]): Promise<SnapshotRow[]> {
  const planned = plan.filter((entry) => entry.status === "planned")
  const rows: SnapshotRow[] = []
  for (let i = 0; i < planned.length; i += 400) {
    const chunk = planned.slice(i, i + 400)
    const { results } = await db.prepare(
      `SELECT k.project_id, k.file_id, k.cell_id, k.lane_id,
              c.event_id, c.source_event_id, c.value, c.value_html,
              c.validated, c.endorsement_count, c.last_editor, c.word_count, c.content_hash, c.last_edit_at,
              s.event_id AS source_head_event_id,
              l.legacy_tag AS lane_tag, l.archived_at AS lane_archived_at
         FROM unnest(?::text[], ?::text[], ?::text[], ?::text[]) AS k(project_id, file_id, cell_id, lane_id)
         LEFT JOIN cells c ON c.project_id = k.project_id AND c.file_id = k.file_id
           AND c.cell_id = k.cell_id AND c.side = 'target' AND c.lane_id = k.lane_id
         LEFT JOIN cells s ON s.project_id = k.project_id AND s.file_id = k.file_id
           AND s.cell_id = k.cell_id AND s.side = 'source'
         LEFT JOIN lanes l ON l.project_id = k.project_id AND l.id = k.lane_id`,
    ).bind(
      chunk.map((entry) => entry.project_id),
      chunk.map((entry) => entry.file_id),
      chunk.map((entry) => entry.cell_id),
      chunk.map((entry) => entry.lane_id),
    ).all<SnapshotRow>()
    rows.push(...results)
  }
  return rows
}

export const PRECHECK_SQL = `SELECT row_to_json(t) AS row FROM (
  SELECT c.event_id, c.value, c.value_html, c.last_editor,
         c.validated, c.endorsement_count,
         (SELECT event_id FROM cells s
           WHERE s.project_id = c.project_id AND s.file_id = c.file_id
             AND s.cell_id = c.cell_id AND s.side = 'source') AS src,
         (SELECT role FROM lanes WHERE project_id = c.project_id AND id = c.lane_id) AS lane_role,
         (SELECT archived_at FROM lanes WHERE project_id = c.project_id AND id = c.lane_id) AS lane_archived_at,
         (SELECT COALESCE(legacy_tag, '') FROM lanes WHERE project_id = c.project_id AND id = c.lane_id) AS lane_tag,
         (SELECT count(*) FROM lanes WHERE project_id = c.project_id AND role = 'target') AS ntarget,
         (SELECT count(*) FROM cell_validators
           WHERE project_id = c.project_id AND file_id = c.file_id
             AND cell_id = c.cell_id AND lane_id = c.lane_id) AS vals_total
    FROM cells c
   WHERE c.project_id = ? AND c.file_id = ? AND c.cell_id = ? AND c.side = 'target' AND c.lane_id = ?
) t`
