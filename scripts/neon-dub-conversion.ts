#!/usr/bin/env tsx
// COMEANDSEE slice 2, row 77.D — convert each episode's dubbing files to the
// two-file model by renaming them. Dry-run by default.
//
// Per live audio cue file (the newest per Subtitles file): the subtitle file
// "X" becomes "X · Subtitles" and the cue file "X · audio cues" becomes
// "X · Dub". A heard line with no character, camera or voice of its own takes
// its subtitles', and each file refers to the other. Every line, take,
// approval, pairing and film stays exactly where it is, and the Dub's Delivers
// stays unset (Audio). A file that cannot convert is named with the reason and
// left alone.
//
//   pnpm neon:dub-conversion:dev
//   pnpm neon:dub-conversion:dev -- --out /tmp/dub-conversion-dev.json
//   pnpm neon:dub-conversion:dev -- --apply --only <projectId>
//   pnpm neon:dub-conversion:prod -- --only <projectId>
//   pnpm neon:dub-conversion:prod -- --apply --production --only <projectId>
//
// A new Dub's lines also take the voice picked for their subtitle lines. For an
// episode converted before that was added, the dry run counts the lines it
// would change and --voices writes them (rules: `planLineVoices`).
//
// Do not pass --apply until a person has read the dry-run report. --apply
// needs --only: one project per write. Everything but the voices is written as
// the app's own events (rename, character, references), so History and every
// open copy see them; the voices are project settings. A re-run finds nothing
// left to write. The plan and the write live in
// `scripts/dub-conversion.ts` and are unit-tested; this file is the I/O.
//
// Flags: --apply  --voices  --production  --only <id>  --limit <n>  --author <name>  --out <file>
import { writeFileSync } from "node:fs"
import { makeMaintenancePostgres } from "../db/shim/postgres"
import {
  decideConversionGate,
  episodeFileIds,
  episodePairs,
  loadConvertedDubs,
  loadInheritedCharacters,
  loadLineVoices,
  writeInheritedCharacters,
  writeLineVoices,
  formatProjectPlan,
  listConversionCandidates,
  loadProjectFiles,
  loadProjectHoldings,
  planProjectConversion,
  writeReferences,
  writeRenames,
  PRODUCTION_FLAG,
  type ProjectConversionPlan,
} from "./dub-conversion"

const APPLY_COMMAND = "pnpm neon:dub-conversion"

function connectionString(): string {
  const direct = process.env.AQUILLA_DATABASE_URL?.trim()
  if (direct) return direct
  const host = process.env.NEON_PG_HOST?.trim()
  const database = process.env.NEON_PG_DB?.trim() || "neondb"
  const role = process.env.NEON_PG_ROLE?.trim() || "neondb_owner"
  const password = process.env.NEON_PG_PASSWORD
  if (!host || !password) throw new Error("NEON_PG_HOST and NEON_PG_PASSWORD are required")
  const url = new URL("postgresql://placeholder")
  url.username = role
  url.password = password
  url.hostname = host
  url.pathname = `/${database}`
  url.searchParams.set("sslmode", "require")
  return url.toString()
}

function flagValue(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function positiveInt(name: string): number | undefined {
  const raw = flagValue(name)
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`)
  return value
}

interface ProjectResult {
  plan: ProjectConversionPlan
  applied: boolean
  written: number
  /** M3: heard lines given a character or camera. */
  characters: number
  /** Cast entries added so heard lines speak as their subtitles do. */
  voices: number
  /** Reference lists written (each episode's two files see each other). */
  references: number
  error?: string
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply")
  // Also write line voices on episodes that are already converted.
  const voicesForConverted = process.argv.includes("--voices")
  const production = process.argv.includes(PRODUCTION_FLAG)
  // Who the rename events are authored by, as the file's history shows it.
  const author = flagValue("--author") ?? "maintenance"
  const onlyProject = flagValue("--only")
  const outPath = flagValue("--out")
  const limit = positiveInt("--limit")

  const gate = decideConversionGate({
    apply,
    production,
    target: process.env.AQUILLA_NEON_TARGET?.trim() || undefined,
    localUrl: process.env.AQUILLA_LOCAL_PG_URL?.trim() || undefined,
    applyCommand: APPLY_COMMAND,
    action: "rename dubbing files and fill their characters and voices",
    productionNote: "Names, and characters/cameras/voices only where a heard line has none; the dry-run report holds every old name.",
  })
  if (gate.kind === "refuse") {
    console.error(gate.message)
    process.exit(1)
  }
  if (apply && !onlyProject) {
    console.error(`✗ --apply needs --only <projectId>: one project per write, after its dry run is read.`)
    process.exit(1)
  }
  if (gate.note) console.log(gate.note)

  const db = makeMaintenancePostgres(connectionString(), 1)
  try {
    const candidates = await listConversionCandidates(db, { onlyProject, limit })
    if (onlyProject && candidates.length === 0) console.log(`  ${onlyProject}: no live audio cue files — untouched`)

    const results: ProjectResult[] = []
    for (const row of candidates) {
      const files = await loadProjectFiles(db, row.project_id)
      const holdings = await loadProjectHoldings(db, row.project_id, episodeFileIds(files))
      const pairs = episodePairs(files)
      holdings.inherited = await loadInheritedCharacters(db, row.project_id, pairs)
      holdings.converted = await loadConvertedDubs(db, row.project_id, pairs)
      holdings.voices = await loadLineVoices(db, row.project_id, pairs)
      const plan = planProjectConversion({ projectId: row.project_id, projectName: row.project_name }, files, holdings, { voicesForConverted })
      const result: ProjectResult = { plan, applied: false, written: 0, characters: 0, voices: 0, references: 0 }
      let attempted = false
      if (apply && (plan.renames.length > 0 || plan.characters.length > 0 || plan.voices.length > 0 || plan.references.length > 0)) {
        attempted = true
        try {
          // Voices first: the renames and references are what mark an episode
          // converted, so a run that stops before them plans the voices again.
          const takeVoices = new Set(plan.voices.map((v) => v.fileId))
          result.voices = await writeLineVoices(db, plan.projectId, pairs.filter((p) => takeVoices.has(p.dubId)))
          result.written = await writeRenames(db, plan.projectId, plan.renames, author)
          // Only the episodes the plan accepted (a refused one is left alone).
          const accepted = new Set(plan.episodes.map((e) => e.dub.fileId))
          result.characters = await writeInheritedCharacters(db, plan.projectId, pairs.filter((p) => accepted.has(p.dubId)), author)
          result.references = await writeReferences(db, plan.projectId, plan.references, author)
          result.applied = true
        } catch (err) {
          result.error = err instanceof Error ? err.message : String(err)
        }
      }
      console.log(formatProjectPlan(plan, { attempted }))
      if (attempted) {
        console.log(`  ${result.applied ? "" : "WRITTEN BEFORE IT STOPPED: "}renamed ${result.written} file${result.written === 1 ? "" : "s"}; ` +
          `${result.characters} heard line${result.characters === 1 ? "" : "s"} given a character or camera; ` +
          `${result.voices} voice entr${result.voices === 1 ? "y" : "ies"} written; ` +
          `${result.references} reference list${result.references === 1 ? "" : "s"} written`)
      }
      if (result.error) {
        console.log(`  FAILED: ${result.error}\n` +
          `  What is counted above is saved, and the step that failed may have saved part of its own. ` +
          `Re-run the same command: it writes only what is still missing.`)
      }
      results.push(result)
    }

    const renames = results.reduce((sum, r) => sum + r.plan.renames.length, 0)
    const voiceEntries = results.reduce((sum, r) => sum + r.plan.voices.reduce((k, v) => k + v.entries.length, 0), 0)
    const referenceLists = results.reduce((sum, r) => sum + r.plan.references.length, 0)
    const episodes = results.reduce((sum, r) => sum + r.plan.episodes.filter((e) => e.status === "convert").length, 0)
    const refused = results.reduce((sum, r) => sum + r.plan.refused.length, 0)
    console.log(
      `${apply ? "APPLY" : "DRY RUN"}: ${episodes} episode(s) to convert, ${renames} rename(s), ${referenceLists} reference list(s), ${voiceEntries} voice entr${voiceEntries === 1 ? "y" : "ies"}, ` +
        `${refused} file(s) cannot convert, on ${results.length} project(s)`,
    )
    if (!apply && (renames > 0 || referenceLists > 0 || voiceEntries > 0)) {
      console.log("Nothing changes until the deploy runs it for real: " +
        `re-run with --apply ${voicesForConverted ? "--voices " : ""}--only <projectId> once this report is read.`)
    }
    if (outPath) {
      writeFileSync(
        outPath,
        JSON.stringify(
          {
            mode: apply ? "apply" : "dry-run",
            projects: results.map((r) => ({ ...r.plan, applied: r.applied, written: r.written, characters: r.characters, voicesWritten: r.voices, references: r.references, error: r.error })),
          },
          null,
          2,
        ) + "\n",
      )
      console.log(`wrote ${outPath}`)
    }
    if (results.some((r) => r.error)) process.exitCode = 1
  } finally {
    await db.close?.()
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
