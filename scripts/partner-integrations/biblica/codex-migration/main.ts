/**
 * Biblica Study Bible: one Codex project → one new Aquilla project
 * ("French BSB", "Arabic BSB", "Hindi BSB") in Biblica's organization.
 *
 * Loaded by `cli.ts`, which supplies the DOM and Vite's module runner. A run
 * without `--apply` writes nothing to Aquilla: it reads the Codex project,
 * plans every file, proves each plan against the app's own IDML export and
 * prints what it found.
 */

import fs from "node:fs"
import path from "node:path"
import {
  alignPendingCells,
  copiesOfOneFile,
  planFile,
  proveExport,
  readBiblicaPackage,
  type FilePlan,
} from "@/partner-integrations/biblica/codex-migration/plan-file"
import {
  blockers,
  reportDocument,
  reportLines,
} from "@/partner-integrations/biblica/codex-migration/report"
import { currentBsbStems } from "@/partner-integrations/biblica/codex-migration/current-files"
import { bsbProjectId, bsbProjectName } from "@/partner-integrations/biblica/codex-migration/destination"
import { alignModelFromEnvironment, modelAsk } from "./align-model"
import { checkDestination, sessionToken, type AquillaSession, type Destination } from "./aquilla-project"
import { applyMigration, readApplyEnvironment, type ApplyEnvironment } from "./apply"
import type { CodexFilePair, OriginalPackage } from "@/partner-integrations/biblica/codex-migration/types"
import { OriginalPackages, readCodexProject } from "./codex-project"

const USAGE = `Biblica Study Bible: migrate one Codex project into one Aquilla project.

  npx tsx scripts/partner-integrations/biblica/codex-migration/cli.ts <codex-project-dir> [options]

Without --apply nothing is written to Aquilla. With it, the migration creates
a new project of its own; it never writes into an existing one. For the
French, Hindi and Arabic study Bibles it migrates the nine files open in
Codex and leaves the earlier copies in the repository.

  --originals <dir>          another Codex project or folder to look for the
                             original InDesign packages in (repeatable;
                             packages are matched by the sha256 Codex
                             recorded, never by name)
  --only <text>              only files whose name contains <text>
  --skip <text>              leave out files whose name contains <text>
                             (repeatable; for the earlier copy Codex kept of
                             a file that was imported again)
  --report <dir>             where report.json and the Align styles answers go
                             (default .codex-migration/<codex project id>)
  --heuristic-without-model  let the no-model Align styles place translations
                             that have no style runs in Codex
  --apply                    create the Aquilla project and write to it
                             (needs --org)
  --org <id or name>         the Aquilla organization the new project is
                             created in (Biblica's)
  --project-name <name>      default: "French BSB", "Arabic BSB" or
                             "Hindi BSB", by the Codex project's language
  --source-language <tag>    default eng
  --target-language <tag>    default: what Codex recorded
  --audio                    also upload the cells' recordings
  --force                    apply although the report lists blockers

Environment
  FRONTIER_USERNAME + FRONTIER_PASSWORD, or FRONTIER_TOKEN + GITLAB_URL
      only for a fresh git clone: git holds pointers to the InDesign
      packages, and the packages themselves are fetched from GitLab
  ALIGN_LLM_API_KEY, ALIGN_LLM_MODEL [, ALIGN_LLM_BASE_URL]
      the Align styles model, for translations Codex kept no style runs for
  AQUILLA_SYNC_BASE, AQUILLA_AUTH_BASE, SYNC_SECRET_KEY, AQUILLA_ACCESS_TOKEN
      where --apply writes, and as whom
`

interface Options {
  projectDir?: string
  originals: string[]
  only?: string
  skip: string[]
  report?: string
  org?: string
  projectName?: string
  sourceLanguage?: string
  targetLanguage?: string
  heuristicWithoutModel: boolean
  audio: boolean
  apply: boolean
  force: boolean
  help: boolean
}

function parseOptions(argv: readonly string[]): Options {
  const options: Options = {
    originals: [], skip: [], heuristicWithoutModel: false, audio: false, apply: false, force: false, help: false,
  }
  const value = (index: number, flag: string): string => {
    const next = argv[index + 1]
    if (next === undefined || next.startsWith("--")) throw new Error(`${flag} needs a value`)
    return next
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!
    switch (argument) {
      case "--originals": options.originals.push(value(index, argument)); index += 1; break
      case "--only": options.only = value(index, argument); index += 1; break
      case "--skip": options.skip.push(value(index, argument)); index += 1; break
      case "--report": options.report = value(index, argument); index += 1; break
      case "--org": options.org = value(index, argument); index += 1; break
      case "--project-name": options.projectName = value(index, argument); index += 1; break
      case "--aquilla-project":
        throw new Error("--aquilla-project is gone: the migration creates its own project. Name the organization with --org.")
      case "--source-language": options.sourceLanguage = value(index, argument); index += 1; break
      case "--target-language": options.targetLanguage = value(index, argument); index += 1; break
      case "--heuristic-without-model": options.heuristicWithoutModel = true; break
      case "--audio": options.audio = true; break
      case "--apply": options.apply = true; break
      case "--force": options.force = true; break
      case "--help": case "-h": options.help = true; break
      default:
        if (argument.startsWith("--")) throw new Error(`unknown option ${argument}`)
        if (options.projectDir) throw new Error("give one Codex project folder; run the migration once per project")
        options.projectDir = argument
    }
  }
  return options
}

export async function run(argv: readonly string[]): Promise<number> {
  let options: Options
  try {
    options = parseOptions(argv)
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`)
    return 2
  }
  if (options.help || !options.projectDir) {
    console.log(USAGE)
    return options.help ? 0 : 2
  }
  if (options.apply && !options.org) {
    console.error("--apply needs --org <id or name>: the organization the new project is created in")
    return 2
  }

  const project = readCodexProject(path.resolve(options.projectDir))
  const projectName = options.projectName?.trim()
    || bsbProjectName(options.targetLanguage ?? project.targetLanguageTag)
  if (!projectName) {
    console.error(`No project name is known for target language "${options.targetLanguage ?? project.targetLanguageTag ?? "?"}". Pass --project-name.`)
    return 2
  }
  const projectId = bsbProjectId(project.legacyId)
  console.log(`Destination: a new Aquilla project "${projectName}" (${projectId})`)

  // Planning a project takes minutes. Find out now, not afterwards, that the
  // apply has nowhere to write. This only reads.
  let apply: { environment: ApplyEnvironment; session: AquillaSession; destination: Destination } | undefined
  if (options.apply) {
    try {
      const environment = readApplyEnvironment()
      const session = {
        authBase: environment.authBase,
        jwt: await sessionToken(environment.authBase, environment.accessToken),
      }
      const destination = await checkDestination(session, { org: options.org!, projectId, name: projectName })
      console.log(destination.exists
        ? `  in ${destination.orgName}: made by an earlier run, which this one continues`
        : `  in ${destination.orgName}: will be created once the plan passes`)
      apply = { environment, session, destination }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      return 2
    }
  }

  const reportDir = path.resolve(options.report ?? path.join(".codex-migration", project.legacyId))
  fs.mkdirSync(reportDir, { recursive: true })
  const model = alignModelFromEnvironment(path.join(reportDir, "align-styles"))
  const ask = model ? modelAsk(model) : undefined
  console.log(model
    ? `Align styles model: ${model.model}`
    : "Align styles model: none (set ALIGN_LLM_API_KEY and ALIGN_LLM_MODEL)")

  const packages = new OriginalPackages([project.dir, ...options.originals.map((dir) => path.resolve(dir))])
  // These three projects keep earlier imports of the same files in the
  // repository. Only the nine files open in Codex are migrated.
  const current = currentBsbStems(project.legacyId)
  let chosen = project.pairs
  if (current) {
    const wanted = new Set(current)
    const missing = current.filter((stem) => !project.pairs.some((pair) => pair.stem === stem))
    if (missing.length > 0) {
      console.error("\nThis Codex project is missing files that are part of the migration:")
      for (const stem of missing) console.error(`  - ${stem}`)
      console.error("Use a clone that still has the nine files open in Codex.")
      return 1
    }
    const earlier = project.pairs.filter((pair) => !wanted.has(pair.stem))
    if (earlier.length > 0) {
      console.log(`\nLeaving out ${earlier.length} earlier ${earlier.length === 1 ? "copy" : "copies"} Codex kept beside the current files:`)
      for (const pair of earlier) console.log(`  - "${pair.displayName}"  ${pair.stem}`)
    }
    chosen = project.pairs.filter((pair) => wanted.has(pair.stem))
  }
  const named = (pair: CodexFilePair, text: string): boolean => (
    pair.displayName.toLowerCase().includes(text.toLowerCase()) || pair.stem.toLowerCase().includes(text.toLowerCase())
  )
  const pairs = chosen.filter((pair) => (
    (!options.only || named(pair, options.only)) && !options.skip.some((text) => named(pair, text))
  ))
  if (pairs.length === 0) {
    console.error("No Codex file matches.")
    return 1
  }
  const copies = copiesOfOneFile(pairs)
  if (copies.length > 0) {
    console.error("\nCodex holds more than one copy of these files (an earlier import kept beside the re-import):")
    for (const group of copies) {
      for (const stem of group) {
        const pair = pairs.find((candidate) => candidate.stem === stem)!
        console.error(`  - "${pair.displayName}"  ${stem}`)
      }
      console.error("")
    }
    console.error("Migrating every copy would put the file into Aquilla more than once.\nLeave the ones that are not the current translation out with --skip <part of the name>.")
    return 2
  }

  const plans: FilePlan[] = []
  const withoutPackage: string[] = []
  for (const pair of pairs) {
    let original: OriginalPackage | undefined
    let why = ""
    try {
      original = pair.originalHash ? await packages.find(pair.originalHash) : undefined
    } catch (error) {
      why = `; fetching it failed: ${error instanceof Error ? error.message : String(error)}`
    }
    if (!original) {
      withoutPackage.push(`${pair.displayName} (${pair.originalName || "no package named"}, sha256 ${pair.originalHash || "not recorded"}${why})`)
      continue
    }
    console.log(`Planning ${pair.displayName} from ${original.name}`)
    const parsed = await readBiblicaPackage(original.bytes)
    const plan = await planFile({ pair, original, parsed })
    await alignPendingCells(plan, parsed, {
      ...(ask ? { ask } : {}),
      heuristicWithoutModel: options.heuristicWithoutModel,
      onProgress: (done, total) => process.stdout.write(`\r  Align styles: ${done}/${total}${done === total ? "\n" : ""}`),
    })
    plan.exportProof = await proveExport(plan)
    plans.push(plan)
  }

  for (const line of reportLines(project, plans)) console.log(line)
  if (withoutPackage.length > 0) {
    console.log("\nNo original InDesign package with the recorded sha256 was found for:")
    for (const entry of withoutPackage) console.log(`  - ${entry}`)
    console.log("  Pass the Codex project or folder that holds it with --originals <dir>.")
  }
  const reportPath = path.join(reportDir, "report.json")
  fs.writeFileSync(reportPath, JSON.stringify({ ...reportDocument(project, plans), withoutPackage }, null, 2))
  console.log(`\nFull report: ${reportPath}`)

  const blocking = blockers(plans)
  if (!apply) {
    console.log(`\nDry run: nothing was written to Aquilla. Add --apply --org <id or name> to create "${projectName}" and migrate.`)
    return blocking.length > 0 || withoutPackage.length > 0 ? 1 : 0
  }
  if ((blocking.length > 0 || withoutPackage.length > 0) && !options.force) {
    console.error("\nNot applied: resolve what the report lists, or pass --force to migrate as planned.")
    return 1
  }
  if (plans.length === 0) {
    console.error("\nNot applied: no file could be planned.")
    return 1
  }
  const mismatched = await applyMigration({
    ...apply,
    project,
    plans,
    ...(options.sourceLanguage ? { sourceLanguage: options.sourceLanguage } : {}),
    ...(options.targetLanguage ? { targetLanguage: options.targetLanguage } : {}),
    audio: options.audio,
  })
  if (mismatched > 0) {
    console.error(`\n${mismatched} file(s) read back differently from the plan.`)
    return 1
  }
  console.log("\nMigrated. Every file reads back as planned.")
  return 0
}
