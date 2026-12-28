// Equal ranks come back in one fixed order (scoped-search.ts TIE_ORDER): by
// file, then place in it, then cell. Before, `ORDER BY rank DESC` alone let
// Postgres hand ties back in plan order, so the same search could list them
// differently and the desktop app's search of its downloaded copy, which breaks
// ties this way, could not give the same list.
import { describe, it, expect } from 'vitest'
import { makeTestDb } from './helpers/pg-test-db'
import { makeVerifiedProjectId, queryScopedSearch, queryScopedExact } from '../events/scoped-search'
import type { SyncTokenClaims } from '../auth'

const PROJECT = 'proj-ties'
const project = makeVerifiedProjectId({ projectId: PROJECT } as SyncTokenClaims)

function sourceCell(fileId: string, cellId: string, seq: number, value: string) {
  return {
    project_id: PROJECT, file_id: fileId, cell_id: cellId, side: 'source',
    target_lang: '', type: 'verse', value, sequence_index: seq,
    canonical_ref: null, event_id: `e-${fileId}-${cellId}`,
    last_editor: 'alice', last_edit_at: 1, validated: 0, endorsement_count: 0,
    word_count: 3, hidden_at: null, tombstoned_at: null,
  }
}

// Stored out of order on purpose: z-file first, places reversed, and one cell
// whose id sorts before its place.
function fixture() {
  return makeTestDb({
    files: [
      { id: 'z-file', project_id: PROJECT, name: 'Z', event_id: 'fz' },
      { id: 'a-file', project_id: PROJECT, name: 'A', event_id: 'fa' },
    ],
    cells: [
      sourceCell('z-file', 'z1', 0, 'the light shone'),
      sourceCell('a-file', 'a3', 2, 'the light shone'),
      sourceCell('a-file', 'a1', 1, 'the light shone'),
      sourceCell('a-file', 'a0', 3, 'the light shone'),
      sourceCell('a-file', 'a2', 0, 'the light the light shone'),
    ],
  })
}

describe('search ties', () => {
  it('ranks first, then file, then place in the file', async () => {
    const t = await fixture()
    const hits = await queryScopedSearch(t.db, project, 'light', { laneIds: null })
    expect(hits.map((h) => h.cellId)).toEqual(['a2', 'a1', 'a3', 'a0', 'z1'])
  })

  it('cuts the page in that order, not plan order', async () => {
    const t = await fixture()
    const hits = await queryScopedSearch(t.db, project, 'light', { laneIds: null, limit: 3 })
    expect(hits.map((h) => h.cellId)).toEqual(['a2', 'a1', 'a3'])
  })

  it('orders the exact-phrase search the same way', async () => {
    const t = await fixture()
    const hits = await queryScopedExact(t.db, project, 'light shone', { laneIds: null, limit: 3 })
    expect(hits.map((h) => h.cellId)).toEqual(['a2', 'a1', 'a3'])
  })
})
