#!/usr/bin/env tsx
// AQU-2940 — move every project's voices and cast out of the settings document
// and into rows. Dry-run by default.
//
// A project moves by itself on its next settings save and on its first voice
// or cast edit. This is the backfill for the projects nobody is saving, so the
// settings document of an idle project with a 31,000-line cast does not stay
// 2 MB for good. It is never required for correctness: a project that has not
// moved reads exactly as before (the read is a union of the rows and the
// document; docs/decisions/0023-voices-and-cast-are-rows-edited-one-at-a-time.md).
//
//   pnpm neon:move-tts-to-rows:dev
//   pnpm neon:move-tts-to-rows:dev -- --apply --only <projectId>
//   pnpm neon:move-tts-to-rows:dev -- --apply --limit 20
//   pnpm neon:move-tts-to-rows:prod -- --only <projectId>
//   pnpm neon:move-tts-to-rows:prod -- --apply --production --only <projectId>
//
// The dry run lists each project with what would move, the size of its
// settings document before and after, and whether it would READ the same
// (`ttsReadingDifference`). A project that would not is never moved, with or
// without --apply. After a move the project is read back through the same
// reader the app uses and compared with what it read before; a mismatch is
// printed as FAILED and the script exits 1.
//
// The move is one transaction per project and does not bump the settings
// version, so it does not conflict with a save in flight. It shares its code
// with the worker (`migrateProjectTts`), so there is no second implementation.
//
// Needs migration 0226 applied on the branch it points at.
//
// Flags: --apply  --production  --only <id>  --limit <n>
import { loadProjectSettings } from "../db/shared/projects"
import {
  migrateProjectTts,
  previewProjectTtsMove,
  projectsWithDocumentTts,
  ttsReadingDifference,
} from "../db/shared/tts-settings-rows"
import { makeMaintenancePostgres } from "../db/shim/postgres"
import { decidePruneGate, PRODUCTION_FLAG } from "./phantom-voice-prune"

const APPLY_COMMAND = "pnpm neon:move-tts-to-rows"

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

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply")
  const production = process.argv.includes(PRODUCTION_FLAG)
  const onlyProject = flagValue("--only")
  const limit = positiveInt("--limit")

  const gate = decidePruneGate({
    apply,
    production,
    target: process.env.AQUILLA_NEON_TARGET?.trim() || undefined,
    localUrl: process.env.AQUILLA_LOCAL_PG_URL?.trim() || undefined,
    applyCommand: APPLY_COMMAND,
    action: "move voices and cast into rows",
    productionNote: "Each project is read back after its move and compared with what it read before.",
  })
  if (gate.kind === "refuse") {
    console.error(gate.message)
    process.exit(1)
  }
  if (gate.note) console.log(gate.note)

  const db = makeMaintenancePostgres(connectionString(), 1)
  let failed = 0
  try {
    const all = await projectsWithDocumentTts(db)
    const scoped = onlyProject ? all.filter((id) => id === onlyProject) : all
    const projects = limit === undefined ? scoped : scoped.slice(0, limit)
    console.log(
      `${all.length} project(s) still hold voices or cast in the settings document` +
        (projects.length === all.length ? "" : `; this run covers ${projects.length}`),
    )
    if (onlyProject && projects.length === 0) console.log(`  ${onlyProject}: nothing to move`)

    let moved = 0
    for (const projectId of projects) {
      const preview = await previewProjectTtsMove(db, projectId)
      if (!preview) {
        console.log(`  ${projectId}: nothing that can be a row, untouched`)
        continue
      }
      const line =
        `  ${projectId}: ${preview.voices} voice(s), ${preview.entries} per-line entry(ies)` +
        `${preview.retained ? `, ${preview.retained} kept in the document (cannot be rows)` : ""}` +
        `, document ${preview.documentBytesBefore} -> ${preview.documentBytesAfter} bytes`
      if (preview.difference) {
        failed++
        console.error(`${line} — NOT MOVED: it would read differently (${preview.difference})`)
        continue
      }
      if (!apply) {
        console.log(`${line}, reads the same`)
        continue
      }
      const before = await loadProjectSettings(db, projectId)
      const started = Date.now()
      const result = await migrateProjectTts(db, projectId)
      const after = await loadProjectSettings(db, projectId)
      const difference = ttsReadingDifference(before.settings.ttsSettings, after.settings.ttsSettings)
      if (difference) {
        failed++
        console.error(`${line} — FAILED: reads differently after the move (${difference})`)
        continue
      }
      if (after.version !== before.version) {
        // Somebody saved while this ran. Their save is the newer truth; the
        // comparison above was against it and passed.
        console.log(`    (version ${before.version} -> ${after.version}: saved by someone during the move)`)
      }
      if (result.migrated) moved++
      console.log(`${line} — ${result.migrated ? "moved" : "already moved"} in ${Date.now() - started}ms`)
    }
    if (apply) console.log(`\nmoved ${moved} project(s)${failed ? `, ${failed} FAILED` : ""}`)
    else console.log("\n(dry run — pass --apply to move)")
  } finally {
    await db.close?.()
  }
  if (failed > 0) process.exit(1)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
