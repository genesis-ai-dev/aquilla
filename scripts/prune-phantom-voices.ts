#!/usr/bin/env tsx
// Remove phantom voices from already-migrated projects (operator-run, idempotent).
//
// Projects migrated from legacy Codex before the AQU-813 guard got one Voice per
// distinct `cellLabel`. In a scripture project that label is the verse number,
// so the Voices panel fills with voices named "1", "2", "3" … each "voiced 0/N".
// The guard stops new ones being minted; this removes the ones already stored.
// What counts as a phantom is decided by `prunePhantomVoices` — see its comment.
//
// DRY-RUN BY DEFAULT: prints a before/after per project and writes nothing.
//
//   npx tsx scripts/prune-phantom-voices.ts <projectId> [<projectId> …]
//   npx tsx scripts/prune-phantom-voices.ts <projectId> --apply
//   npx tsx scripts/prune-phantom-voices.ts --ids-file projects.txt --apply
//
// Targets the local stack by default (SYNC_SECRET_KEY read from
// sync-worker/.dev.vars). For another environment set both SYNC_BASE and
// SYNC_SECRET_KEY explicitly.
//
// The settings row is overwritten whole, so a settings edit a user saves in the
// instant between this script's read and write would be lost. The read and the
// write are back to back to keep that window as small as it can be.

import fs from "node:fs"
import path from "node:path"
import { prunePhantomVoices } from "../src/lib/import/cast-from-speakers"
import { installMigrateRunnerHeader } from "./lib/migrate-runner-header"
import type { ProjectTtsSettings } from "../src/lib/parsers/types"

// AQU-1005: stamp every /migrate/* call with the runner id (fence audit).
installMigrateRunnerHeader()

const LOCAL_SYNC = "http://127.0.0.1:8789"

function readDevVar(file: string, key: string): string | null {
  if (!fs.existsSync(file)) return null
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/)
    if (m && m[1] === key) return m[2].trim().replace(/^["']|["']$/g, "")
  }
  return null
}

interface Args {
  projectIds: string[]
  apply: boolean
}

function parseArgs(argv: string[]): Args {
  const projectIds: string[] = []
  let apply = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--apply") apply = true
    else if (arg === "--ids-file") {
      const file = argv[++i]
      if (!file) throw new Error("--ids-file needs a path")
      for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        const id = line.trim()
        if (id && !id.startsWith("#")) projectIds.push(id)
      }
    } else if (arg.startsWith("--")) throw new Error(`unknown flag ${arg}`)
    else projectIds.push(arg)
  }
  return { projectIds: [...new Set(projectIds)], apply }
}

/** "1, 2, 3 … 176 (233 total)" — enough to recognise the pattern at a glance. */
function summarise(names: string[]): string {
  if (names.length <= 12) return names.join(", ")
  return `${names.slice(0, 8).join(", ")} … ${names.slice(-2).join(", ")}`
}

async function main(): Promise<void> {
  const { projectIds, apply } = parseArgs(process.argv.slice(2))
  if (projectIds.length === 0) {
    console.error("usage: prune-phantom-voices.ts <projectId> [<projectId> …] [--ids-file <path>] [--apply]")
    process.exit(2)
  }

  const base = process.env.SYNC_BASE ?? LOCAL_SYNC
  const secret = process.env.SYNC_SECRET_KEY
    ?? (base === LOCAL_SYNC ? readDevVar(path.join("sync-worker", ".dev.vars"), "SYNC_SECRET_KEY") : null)
  if (!secret) {
    console.error(base === LOCAL_SYNC
      ? "SYNC_SECRET_KEY not found in sync-worker/.dev.vars — is the dev stack set up?"
      : "SYNC_SECRET_KEY must be set when SYNC_BASE is not the local stack")
    process.exit(2)
  }
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${secret}` }

  console.log(`${apply ? "APPLY" : "DRY RUN"} against ${base}\n`)
  let changed = 0
  let failed = 0
  for (const projectId of projectIds) {
    try {
      const res = await fetch(`${base}/migrate/settings?projectId=${encodeURIComponent(projectId)}`, { headers })
      if (!res.ok) throw new Error(`settings GET HTTP ${res.status}`)
      const settings = ((await res.json()) as { settings?: Record<string, unknown> }).settings ?? {}
      const tts = settings.ttsSettings as ProjectTtsSettings | undefined
      const pruned = prunePhantomVoices(tts)
      const before = tts?.voices?.length ?? 0
      const assignmentsBefore = Object.keys(tts?.castAssignments ?? {}).length

      if (pruned.removedVoices.length === 0) {
        console.log(`${projectId}: nothing to remove (${before} voices)`)
        continue
      }
      changed++
      console.log(`${projectId}:`)
      console.log(`  voices            ${before} → ${pruned.settings.voices?.length ?? 0}`)
      console.log(`  line assignments  ${assignmentsBefore} → ${assignmentsBefore - pruned.removedAssignments}`)
      console.log(`  removing          ${summarise(pruned.removedVoices.map((v) => v.name))}`)
      console.log(`  keeping           ${summarise((pruned.settings.voices ?? []).map((v) => v.name)) || "(none — built-in Narrator applies)"}`)

      if (!apply) continue
      const write = await fetch(`${base}/migrate/settings`, {
        method: "POST",
        headers,
        body: JSON.stringify({ projectId, settings: { ...settings, ttsSettings: pruned.settings } }),
      })
      if (!write.ok) throw new Error(`settings POST HTTP ${write.status}: ${(await write.text()).slice(0, 200)}`)
      console.log("  written")
    } catch (err) {
      failed++
      console.error(`${projectId}: FAILED — ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  console.log(`\n${changed} of ${projectIds.length} project(s) ${apply ? "cleaned" : "would change"}${failed ? `, ${failed} failed` : ""}.`)
  if (!apply && changed > 0) console.log("Re-run with --apply to write.")
  if (failed) process.exit(1)
}

void main()
