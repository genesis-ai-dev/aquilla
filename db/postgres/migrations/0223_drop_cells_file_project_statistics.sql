-- AQU-2917: undo 0222. With cells_file_project in place, the confidence query
-- on a 69,000-line project read the whole lane (34,000 blocks instead of
-- 2,500, measured on the dev branch). The slow lookups are fixed in the SQL
-- itself (sameFileSql, db/shared/cell-lookup-sql.ts), which needs no statistics.
--
-- IF EXISTS: safe on a database where 0222 never ran.
DROP STATISTICS IF EXISTS cells_file_project;
