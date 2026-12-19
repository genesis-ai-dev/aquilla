/**
 * The `file_id` half of a join that looks up ONE cell per outer row:
 *
 *   JOIN cells t ON t.project_id = s.project_id AND t.cell_id = s.cell_id
 *               AND t.side = 'target' AND ${sameFileSql("t", "s")}
 *
 * Same rows as `t.file_id = s.file_id`, but written so no index can use it.
 * Postgres estimates about one line per file, so to it "read the file" and
 * "read the line" cost the same, and it picks the smaller index —
 * idx_cells_validated (project, file, side), which has no cell_id. Every
 * lookup then reads the whole file. Without file_id that index is useless and
 * the lookup goes through idx_cells_pair_lookup (project, cell, side)
 * (AQU-2917: 308 ms → 5 ms on a 1,149-line file).
 *
 * Extended statistics on (project_id, file_id) are not a substitute: they
 * cannot help when the file comes from another table's row, and on a
 * 69,000-line project they made the confidence query read the whole lane.
 *
 * For per-row lookups only. A query that wants a whole file must keep a plain
 * `file_id = ?`.
 */
export function sameFileSql(inner: string, outer: string): string {
  return `${inner}.file_id || '' = ${outer}.file_id`
}
