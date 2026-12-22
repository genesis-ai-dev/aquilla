// Replay corpus canonical hashing & baseline column tests.
//
// 1. Constant-default omission (replay-gate, deps-gate, migration-gate):
//    canonicalRows omits values equal to a column's constant SQL default (NULL
//    when no DEFAULT is declared, or the evaluated literal for a constant
//    DEFAULT). Adding an additive nullable or constant-defaulted column leaves
//    golden.json unchanged as long as historical events leave it at its
//    default, while any non-default value (or NULL in a column with a non-null
//    default, or a computed/generated default) still changes the hash.
//
// 2. Baseline columns (REPLAY_BASELINE_SCHEMA, migration-gate "old code, new
//    schema" leg): pins that no baseline column was dropped or renamed (even
//    on empty tables) and ignores added computed/generated columns that base
//    code has never heard of.
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { beforeAll, describe, expect, it } from "vitest"
import {
  OUTPUT_TABLES,
  corpusProjectId,
  diffDigest,
  isConstantDefaultExpr,
  loadCorpus,
  readGolden,
  readManifest,
  replayCorpus,
  schemaColumns,
  type CorpusRows,
  type ProjectDigest,
  type SchemaColumns,
} from "./helpers/replay-corpus"

const SCHEMA_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../db/postgres/schema.sql")
const SLUG = "synthetic-genesis"

// Columns of the kinds the additive leg allows (scripts/gate-migration.ts):
// nullable, and NOT NULL with a constant default. On tables the synthetic
// log projects rows into, so a hash that included them would change.
const ADDITIVE = `
  ALTER TABLE comments ADD COLUMN probe_nullable REAL;
  ALTER TABLE cells ADD COLUMN probe_nullable TEXT;
  ALTER TABLE cells ADD COLUMN probe_defaulted INTEGER NOT NULL DEFAULT 7;
`

describe("replay corpus: baseline columns (migration gate, old code on new schema)", () => {
  let corpus: CorpusRows
  let projectId: string
  let golden: ProjectDigest
  let baselineColumns: SchemaColumns

  beforeAll(async () => {
    const entry = readManifest().projects.find((project) => project.slug === SLUG)
    if (!entry) throw new Error(`${SLUG} is not in the manifest`)
    corpus = loadCorpus(entry)
    projectId = corpusProjectId(corpus)
    golden = readGolden()[SLUG]
    baselineColumns = await schemaColumns(readFileSync(SCHEMA_FILE, "utf8"))
  })

  it("reads the columns of every projection table off the schema", () => {
    expect(Object.keys(baselineColumns).sort()).toEqual([...OUTPUT_TABLES].sort())
    // Declared in CREATE TABLE, and volatile ones included: what is dropped
    // from the hash is canonicalRows' business, not the column list's.
    expect(baselineColumns.comments).toEqual(expect.arrayContaining(["comment_id", "body", "updated_at"]))
  })

  it("the tables these tests lean on have rows, so an unchanged hash means something", () => {
    expect(golden.cells.rows).toBeGreaterThan(0)
    expect(golden.comments.rows).toBeGreaterThan(0)
    expect(golden.cell_validators.rows).toBeGreaterThan(0)
  })

  it("on an unchanged schema, the baseline digest is the golden, byte for byte", async () => {
    const result = await replayCorpus(projectId, corpus, { baselineColumns })
    expect(result.digest).toEqual(golden)
    expect(result.ignoredColumns).toEqual([])
  })

  it("classifies constant SQL default expressions and rejects computed or volatile ones", () => {
    const cases: Array<[string, boolean]> = [
      ["NULL", true],
      ["NULL::text", true],
      ["true", true],
      ["false", true],
      ["0", true],
      ["(-1)", true],
      ["(-0.5)::double precision", true],
      ["''::text", true],
      ["'dub'::text", true],
      ["'it''s'::text", true],
      ["'foo)::bar'::text", true],
      ["'[]'::jsonb", true],
      ["'{}'::text[]", true],
      ["'draft'::character varying(64)", true],
      ["now()", false],
      ["CURRENT_TIMESTAMP", false],
      ["gen_random_uuid()", false],
      ["nextval('events_seq'::regclass)", false],
      ["(1 + 1)", false],
      ["lower('a')", false],
      ["(0", false],
      ["0)", false],
    ]
    for (const [expr, expected] of cases) {
      expect(isConstantDefaultExpr(expr), expr).toBe(expected)
    }
  })

  it("without a baseline, added nullable and constant-defaulted columns stay hash-identical when historical rows hold the default", async () => {
    const result = await replayCorpus(projectId, corpus, { migration: ADDITIVE })
    expect(result.digest).toEqual(golden)
  })

  it("without a baseline, writing a non-default value into a newly added column fails the hash", async () => {
    const result = await replayCorpus(projectId, corpus, {
      migration: `${ADDITIVE}
        CREATE FUNCTION probe_fill() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.probe_nullable := 1.5; RETURN NEW; END $$;
        CREATE TRIGGER probe_fill BEFORE INSERT ON comments FOR EACH ROW EXECUTE FUNCTION probe_fill();`,
    })
    expect(diffDigest(golden, result.digest)).toEqual([
      `comments: rows ${golden.comments.rows} -> ${golden.comments.rows}, hash changed`,
    ])
  })

  it("without a baseline, storing NULL in a column with a non-null constant default fails the hash", async () => {
    const result = await replayCorpus(projectId, corpus, {
      migration: `
        ALTER TABLE comments ADD COLUMN probe_tag TEXT DEFAULT 'draft';
        CREATE FUNCTION probe_null() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.probe_tag := NULL; RETURN NEW; END $$;
        CREATE TRIGGER probe_null BEFORE INSERT ON comments FOR EACH ROW EXECUTE FUNCTION probe_null();`,
    })
    expect(diffDigest(golden, result.digest)).toEqual([
      `comments: rows ${golden.comments.rows} -> ${golden.comments.rows}, hash changed`,
    ])
  })

  it("without a baseline, computed or generated columns are always hashed (and still ignored with a baseline)", async () => {
    const computed = `
      ALTER TABLE comments ADD COLUMN probe_computed TEXT NOT NULL DEFAULT lower('X');
      ALTER TABLE cells ADD COLUMN probe_gen INTEGER GENERATED ALWAYS AS (1 + 1) STORED;
    `
    const withoutBaseline = await replayCorpus(projectId, corpus, { migration: computed })
    expect(diffDigest(golden, withoutBaseline.digest)).toEqual([
      `cells: rows ${golden.cells.rows} -> ${golden.cells.rows}, hash changed`,
      `comments: rows ${golden.comments.rows} -> ${golden.comments.rows}, hash changed`,
    ])

    const withBaseline = await replayCorpus(projectId, corpus, { baselineColumns, migration: computed })
    expect(withBaseline.digest).toEqual(golden)
    expect(withBaseline.ignoredColumns).toEqual(["cells.probe_gen", "comments.probe_computed"])
  })

  it("with the baseline, added nullable and defaulted columns pass and are named", async () => {
    const result = await replayCorpus(projectId, corpus, { baselineColumns, migration: ADDITIVE })
    expect(result.digest).toEqual(golden)
    expect(result.ignoredColumns).toEqual(["cells.probe_defaulted", "cells.probe_nullable", "comments.probe_nullable"])
  })

  it("with the baseline, a changed value in an existing column still fails", async () => {
    // New columns alongside, so the pass above cannot be hiding this.
    const result = await replayCorpus(projectId, corpus, {
      baselineColumns,
      migration: `${ADDITIVE}
        CREATE FUNCTION probe_shout() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.body := upper(NEW.body); RETURN NEW; END $$;
        CREATE TRIGGER probe_shout BEFORE INSERT OR UPDATE ON comments FOR EACH ROW EXECUTE FUNCTION probe_shout();`,
    })
    expect(diffDigest(golden, result.digest)).toEqual([
      `comments: rows ${golden.comments.rows} -> ${golden.comments.rows}, hash changed`,
    ])
  })

  it("with the baseline, a changed row count still fails", async () => {
    const result = await replayCorpus(projectId, corpus, {
      baselineColumns,
      migration: `
        CREATE FUNCTION probe_swallow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
        CREATE TRIGGER probe_swallow BEFORE INSERT ON cell_validators FOR EACH ROW EXECUTE FUNCTION probe_swallow();`,
    })
    // The lost sign-offs show in the tables derived from them too (cells,
    // progress); the count is the line this test is about.
    expect(diffDigest(golden, result.digest)).toContain(`cell_validators: rows ${golden.cell_validators.rows} -> 0, hash changed`)
  })

  it("with the baseline, a removed column fails by name, even on a table with no rows", async () => {
    // concepts is empty in the synthetic log: the rebuild never writes the
    // column and a hash of zero rows could not see it go.
    expect(golden.concepts.rows).toBe(0)
    await expect(
      replayCorpus(projectId, corpus, { baselineColumns, migration: `ALTER TABLE concepts DROP COLUMN notes;` }),
    ).rejects.toThrow(/concepts: the baseline schema has notes and the new schema does not/)
  })

  it("with the baseline, a renamed column fails the same way", async () => {
    await expect(
      replayCorpus(projectId, corpus, { baselineColumns, migration: `ALTER TABLE concepts RENAME COLUMN notes TO remarks;` }),
    ).rejects.toThrow(/concepts: the baseline schema has notes and the new schema does not/)
  })

  it("a projection table the baseline schema does not have is an error, not a pass", async () => {
    const withoutComments = Object.fromEntries(Object.entries(baselineColumns).filter(([table]) => table !== "comments"))
    await expect(replayCorpus(projectId, corpus, { baselineColumns: withoutComments })).rejects.toThrow(
      /comments: the baseline schema has no such table/,
    )
  })
})
