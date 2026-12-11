-- Migration 0222: tell the planner that a file belongs to one project.
--
-- Postgres multiplies the odds of project_id = ? and file_id = ? as if they
-- were unrelated, so it expects about one line per file. The real number is
-- hundreds, up to 37,000. On that estimate it joins a file to itself with a
-- nested loop that re-reads the whole file for every line (AQU-2917).
--
-- `dependencies` records that file_id decides project_id. It corrects the
-- estimate only where the file is a known value (file_id = ?), not where it
-- comes from another table's row.
--
-- No table rewrite and no read or write is blocked. ANALYZE fills the
-- statistics now; autoanalyze keeps them current. To undo:
-- DROP STATISTICS cells_file_project; ANALYZE cells;

CREATE STATISTICS IF NOT EXISTS cells_file_project (dependencies)
    ON project_id, file_id FROM cells;
ANALYZE cells;
