// Footnote repair command line.
// Default is a dry run. A write needs --write, the confirmation phrase,
// FOOTNOTE_REPAIR_WRITE=1 (or RW=1), and a matching AQUILLA_EXPECTED_ENDPOINT.

import { redactSecrets } from "./db"
import { runApply, runClassify, runContext, runDry, runFinalize, runPlan, runReview, runScan, runSnapshot } from "./run"
import { WRITE_CONFIRMATION } from "./types"

const COMMANDS = ["scan", "classify", "context", "finalize", "plan", "review", "dry-run", "snapshot", "apply"] as const

function usage(): string {
  return `Usage: pnpm footnote:repair <command> --dir <output-dir> [options]

Commands:
  scan       Read-only scan into --dir. Needs AQUILLA_PROJECT_ID, or --all-projects.
  classify   hits_raw.json from the scan files. No database.
  context    refs.json and hist.json. Read-only database.
  finalize   hits.csv and totals. No database.
  plan       plan.json. No database.
  review     human-review.csv and review-list.csv. No database.
  dry-run    classify, finalize, plan, and review from scan files. No database.
  snapshot   before-snapshot.json for planned cells. Read-only database.
  apply      Dry-run unless every write switch is on. Snapshot, then write.

Write switches (all required):
  --write
  --confirm "${WRITE_CONFIRMATION}"
  FOOTNOTE_REPAIR_WRITE=1    (RW=1 is also accepted, and is not enough on its own)

Other options:
  --dir <path>          Required. Files are written here, not into the repo.
  --all-projects        Scan every project. There is no default project id.
  --org <name>          Apply only this org's rows.
  --grants <file.json>  Projects in this file are not granted a lane; untagged
                        rows are held back.

Environment:
  DATABASE_URL                 Required for scan, context, snapshot, and a real apply.
  AQUILLA_PROJECT_ID           Optional project limit for scan. No default.
  AQUILLA_EXPECTED_ENDPOINT    Required before any write. Must match neon.endpoint_id.
  HOSTADDR                     Optional host appended to DATABASE_URL. Never printed.
  FOOTNOTE_REPAIR_WRITE=1      Write switch. RW=1 is the other accepted switch.

Nothing in this tool prints a connection string.`
}

function flags(argv: string[]): { command: string; dir: string; write: boolean; confirm?: string; all: boolean; org?: string; grants?: string } {
  const command = argv[0] ?? ""
  let dir = ""
  let write = false
  let confirm: string | undefined
  let all = false
  let org: string | undefined
  let grants: string | undefined
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!
    const next = argv[i + 1]
    if (arg === "--dir" && next) {
      dir = next
      i++
    } else if (arg === "--confirm" && next) {
      confirm = next
      i++
    } else if (arg === "--org" && next) {
      org = next
      i++
    } else if (arg === "--grants" && next) {
      grants = next
      i++
    } else if (arg === "--write") write = true
    else if (arg === "--all-projects") all = true
    else if (arg === "--help" || arg === "-h") {
      console.log(usage())
      process.exit(0)
    } else throw new Error(`unknown argument ${arg}`)
  }
  if (!COMMANDS.includes(command as (typeof COMMANDS)[number])) throw new Error(`unknown command ${command || "(none)"}\n\n${usage()}`)
  if (!dir) throw new Error("--dir is required\n\n" + usage())
  return { command, dir, write, confirm, all, org, grants }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    console.log(usage())
    return
  }
  const parsed = flags(argv)
  if (parsed.command === "scan") {
    const projectId = process.env.AQUILLA_PROJECT_ID?.trim() || null
    if (!projectId && !parsed.all) throw new Error("scan needs AQUILLA_PROJECT_ID, or pass --all-projects")
    await runScan(parsed.dir, projectId)
    return
  }
  if (parsed.command === "classify") {
    await runClassify(parsed.dir)
    return
  }
  if (parsed.command === "context") {
    await runContext(parsed.dir)
    return
  }
  if (parsed.command === "finalize") {
    await runFinalize(parsed.dir)
    return
  }
  if (parsed.command === "plan") {
    await runPlan(parsed.dir)
    return
  }
  if (parsed.command === "review") {
    await runReview(parsed.dir)
    return
  }
  if (parsed.command === "dry-run") {
    await runDry(parsed.dir)
    return
  }
  if (parsed.command === "snapshot") {
    await runSnapshot(parsed.dir)
    return
  }
  await runApply(parsed.dir, {
    writeFlag: parsed.write,
    confirm: parsed.confirm,
    repairWrite: process.env.FOOTNOTE_REPAIR_WRITE,
    rw: process.env.RW,
  }, { org: parsed.org, grantsPath: parsed.grants })
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err)
  console.error(redactSecrets(message).slice(0, 500))
  process.exitCode = 1
})
