// AQU-2917: three hot reads looked up one cell per row by re-reading the whole
// file each time. Postgres expects about one line per file, so it preferred the
// small idx_cells_validated (project, file, side) over an index with cell_id.
// On production those reads were 43% of database time.
//
// PGlite is far too small to make the planner pick wrong by itself, so this
// does not time anything. It pins what the fix rests on: sameFileSql keeps the
// rows of a plain file_id join while taking file_id away as an index key, which
// leaves only an index that has cell_id; and the statistics correct the
// estimate when the file is known.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'
import { sameFileSql } from '../events/cell-lookup-sql'

const FILE_CELLS = 200

describe('per-cell lookup SQL (PGlite)', () => {
  let t: TestDb

  const joinSql = (sameFile: string) =>
    `SELECT s.file_id, s.cell_id, t.value FROM cells s
       LEFT JOIN cells t ON t.project_id = s.project_id AND ${sameFile}
        AND t.cell_id = s.cell_id AND t.side = 'target'
      WHERE s.project_id = 'p1' AND s.file_id = 'p1-f1' AND s.side = 'source'
      ORDER BY s.cell_id`

  const explain = async (sql: string): Promise<string[]> =>
    (await t.pg.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${sql}`)).rows.map((r) => r['QUERY PLAN'])

  /** The index condition of the scan that looks up `cells t`. */
  async function lookupKeys(sameFile: string): Promise<string> {
    const plan = await explain(joinSql(sameFile))
    const at = plan.findIndex((line) => /Index.* on cells t\b/.test(line))
    expect(at, plan.join('\n')).toBeGreaterThan(-1)
    return plan.slice(at).find((line) => line.includes('Index Cond:')) ?? ''
  }

  beforeAll(async () => {
    t = await makeTestDb()
    // The same cell ids repeat in both files of a project, so a lookup that
    // forgot the file would return the other file's text.
    await t.pg.query(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, last_edit_at, word_count)
       SELECT 'p' || p, 'p' || p || '-f' || f, 'c' || c, side, 'text ' || f || '-' || c, md5(side || p || '-' || f || '-' || c), c, 1
         FROM generate_series(1, 30) p, generate_series(1, 2) f, generate_series(1, ${FILE_CELLS}) c,
              (VALUES ('source'), ('target')) v(side)`,
    )
    await t.pg.query('VACUUM ANALYZE cells')
    for (const path of ['seqscan', 'hashjoin', 'mergejoin', 'bitmapscan']) {
      await t.pg.query(`SET enable_${path} = off`)
    }
  }, 120_000)

  afterAll(async () => {
    await t?.close()
  })

  it('looks the cell up by cell_id, with file_id out of reach of every index', async () => {
    const keys = await lookupKeys(sameFileSql('t', 's'))
    expect(keys).toContain('cell_id')
    expect(keys).not.toContain('file_id')
    // Control: written plainly, file_id is a key an index can be chosen for.
    expect(await lookupKeys('t.file_id = s.file_id')).toContain('file_id')
  })

  it('returns exactly the rows a plain file_id join returns', async () => {
    const got = (await t.pg.query(joinSql(sameFileSql('t', 's')))).rows
    expect(got).toHaveLength(FILE_CELLS)
    expect(got).toEqual((await t.pg.query(joinSql('t.file_id = s.file_id'))).rows)
  })

  it('the statistics correct the row estimate for a known file', async () => {
    const estimate = async () => {
      const [top] = await explain(`SELECT value FROM cells WHERE project_id = 'p1' AND file_id = 'p1-f1'`)
      return Number(/rows=(\d+)/.exec(top)?.[1])
    }
    // The file really has 2 × FILE_CELLS rows.
    expect(await estimate()).toBeGreaterThan(FILE_CELLS)
    await t.pg.query('DROP STATISTICS cells_file_project')
    expect(await estimate()).toBeLessThan(FILE_CELLS / 4)
  })
})
