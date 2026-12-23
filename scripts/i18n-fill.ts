/**
 * The fill: translate what dev's English has that a locale does not (AQU-2792).
 *
 *   pnpm i18n:fill [dir] [--locale <code>]… [--backlog] [--dry-run]   (default dir: i18n-todo/)
 *
 * A pull request adds English and its context notes and nothing else. Once it
 * is on dev, .github/workflows/i18n-fill.yml runs this, and it does what an
 * author used to do by hand in every branch:
 *
 *   1. `pnpm i18n:todo --new` writes one packet per locale: every string the
 *      translation baseline does not allow to be English.
 *   2. A model translates each packet (scripts/lib/i18n-fill.ts has the prompt
 *      and the checks an answer must pass).
 *   3. `pnpm i18n:import-todo` writes the catalogs, the source hashes and the
 *      baseline, the same generated files a hand import writes.
 *   4. A string the model returned unchanged (a product name, a format) is
 *      recorded in the baseline as deliberately English, and the baseline is
 *      pruned of entries that are no longer gaps.
 *
 * The result is unreviewed machine translation, as every catalog is today
 * (docs/swarm/I18N-TRANSLATION-PROVENANCE.md). A native-speaker review replaces
 * it through the same import.
 *
 * It exits 0 when it ran, whatever it could not translate: those strings are
 * listed, left in English, and tried again by the next run. `pnpm
 * i18n:coverage` is the command that fails while any are left.
 *
 * The model is reached through three variables, all required, none defaulted:
 * an unset base URL once sent a key to the wrong provider (#716).
 *
 *   I18N_FILL_API_KEY    the key
 *   I18N_FILL_BASE_URL   an OpenAI-compatible endpoint, e.g. https://openrouter.ai/api/v1
 *   I18N_FILL_MODEL      the model id at that endpoint
 *
 * `--dry-run` stops after step 2 and leaves the filled packets in `dir` to read.
 *
 * `--locale` narrows the run to the locales it names, and only their catalogs
 * are written.
 *
 * `--backlog` is the sweep. The baseline was written with every string that
 * was untranslated on the day (2,000 to 5,000 a locale), and step 1 leaves
 * those out, so the fill after a merge never translates them. With `--backlog`
 * step 1 runs without `--new` and the packet is everything the locale still
 * shows in English or has out of date. The rest is the same run: the same
 * checks, the same import, and the baseline pruned of what was filled. A
 * backlog packet is over a hundred requests a locale, so they go several at a
 * time. Nothing starts a backlog run but a person: `gh workflow run
 * i18n-fill.yml -f backlog=true -f locales="zh-Hant zh-Hans"`, or this command.
 * A string a backlog run could not translate stays in the baseline, so only
 * the next backlog run tries it again.
 */
import { spawnSync } from "node:child_process"
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { CATALOG_SOURCE_ROOT } from "../src/lib/i18n/catalog-export"
import { DEFAULT_LOCALE, isSupportedLocale } from "../src/lib/i18n/locales"
import { CATALOGS } from "../src/lib/i18n/messages/all"
import {
  FatalModelError,
  fillPacket,
  formatUsage,
  keptKeys,
  parseFillArgs,
  type Complete,
  type FillArgs,
  type FillResult,
  type FillUsage,
  type Packet,
} from "./lib/i18n-fill"
import { loadGlossary } from "./lib/i18n-glossary"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const DEFAULT_DIR = "i18n-todo"
/** Locales translated at once. Each is its own sequence of requests. */
const LOCALES_AT_ONCE = 4
/**
 * Requests in flight for one locale during a backlog run, so at most
 * LOCALES_AT_ONCE times this many in all. One at a time, a 5,000-string packet
 * is 125 requests end to end and outlasts the workflow.
 */
const BACKLOG_BATCHES_AT_ONCE = 4
/** A packet of more batches than this says how far it has got. */
const PROGRESS_EVERY = 10
const REQUEST_TIMEOUT_MS = 240_000

function fail(message: string): never {
  console.error(`i18n-fill: ${message}`)
  process.exit(1)
}

/** Run one of the sibling i18n commands, in a fresh process so it reads the files as they now are. */
function run(script: string, args: string[]): void {
  const result = spawnSync(process.execPath, ["--import", "tsx", join(REPO_ROOT, "scripts", script), ...args], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  })
  if (result.status !== 0) fail(`${script} ${args.join(" ")} exited ${result.status ?? result.signal}`)
}

const FATAL_HTTP_STATUSES = new Set([401, 402, 403, 404])

function modelFromEnv(): { complete: Complete; usage: () => FillUsage } {
  const key = process.env.I18N_FILL_API_KEY?.trim()
  const baseUrl = process.env.I18N_FILL_BASE_URL?.trim().replace(/\/+$/, "")
  const model = process.env.I18N_FILL_MODEL?.trim()
  if (!key || !baseUrl || !model) {
    fail("set I18N_FILL_API_KEY, I18N_FILL_BASE_URL and I18N_FILL_MODEL (see the top of scripts/i18n-fill.ts)")
  }
  let requests = 0
  let promptTokens = 0
  let completionTokens = 0
  let costUsd = 0
  let sawCost = false

  const complete: Complete = async (messages, options) => {
    const maxTokens = options?.maxTokens ?? 4_096
    for (let attempt = 0; ; attempt++) {
      requests++
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (response.ok) {
        const body = (await response.json()) as {
          choices?: Array<{ message?: { content?: unknown } }>
          usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; cost?: unknown }
        }
        if (typeof body.usage?.prompt_tokens === "number") promptTokens += body.usage.prompt_tokens
        if (typeof body.usage?.completion_tokens === "number") completionTokens += body.usage.completion_tokens
        if (typeof body.usage?.cost === "number") {
          costUsd += body.usage.cost
          sawCost = true
        }
        const text = body.choices?.[0]?.message?.content
        if (typeof text === "string" && text.length > 0) return text
        throw new Error("the model returned no text")
      }
      const busy = response.status === 429 || response.status >= 500
      if (!busy || attempt === 2) {
        const message = `HTTP ${response.status} from the model: ${(await response.text()).slice(0, 300)}`
        if (FATAL_HTTP_STATUSES.has(response.status)) throw new FatalModelError(response.status, message)
        throw new Error(message)
      }
      await new Promise((done) => setTimeout(done, 2_000 * 2 ** attempt))
    }
  }
  return {
    complete,
    usage: () => ({ requests, promptTokens, completionTokens, ...(sawCost ? { costUsd } : {}) }),
  }
}

const PACKET_FILE = /^(.+)\.todo(?:\.notes)?\.json$/

/** The packets in `dir` that have work in them, for `only` (every locale when it is empty). */
function readPackets(dir: string, only: string[]): Packet[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".todo.json"))
    .map((name) => name.slice(0, -".todo.json".length))
    .filter((locale) => isSupportedLocale(locale) && locale !== DEFAULT_LOCALE)
    .filter((locale) => only.length === 0 || only.includes(locale))
    .sort()
    .map((locale) => {
      const file = JSON.parse(readFileSync(join(dir, `${locale}.todo.json`), "utf8")) as Record<string, Record<string, string>>
      const notes = JSON.parse(readFileSync(join(dir, `${locale}.todo.notes.json`), "utf8")) as Record<string, string>
      return { locale, messages: file[CATALOG_SOURCE_ROOT] ?? {}, notes }
    })
    // Without --new, i18n:todo writes a packet for a locale with nothing left.
    .filter((packet) => Object.keys(packet.messages).length > 0)
}

/**
 * Remove every packet file in `dir` but those of `keep`. `import-todo` imports
 * whatever packets the directory holds and rewrites each one's catalog, so the
 * directory must hold the locales this run translates and no other.
 */
function keepOnlyPackets(dir: string, keep: Packet[]): void {
  const locales = new Set(keep.map((packet) => packet.locale))
  for (const name of readdirSync(dir)) {
    const locale = PACKET_FILE.exec(name)?.[1]
    if (locale !== undefined && !locales.has(locale)) rmSync(join(dir, name))
  }
}

async function inGroups<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const at = next++
        results[at] = await work(items[at])
      }
    }),
  )
  return results
}

/** The run in words: the step summary, and the body of the pull request the workflow opens. */
function summarize(results: FillResult[], packets: Packet[], model: string, backlog: boolean, usage: FillUsage): string {
  const total = (pick: (r: FillResult) => number) => results.reduce((sum, r) => sum + pick(r), 0)
  const translated = total((r) => Object.keys(r.translated).length)
  const lines = [
    `Translated ${translated} string(s) across ${results.length} locale(s) with \`${model}\`. ` +
      `These are unreviewed machine translations, like the rest of each catalog.`,
    "",
    formatUsage(usage),
    "",
    ...(backlog
      ? [
          "This was a backlog run: it translated the strings the translation baseline still allowed in English, " +
            "and revised the translations whose English has changed since, for the locales below.",
          "",
        ]
      : []),
    "| Locale | Translated | Kept in English | Not translated |",
    "| --- | ---: | ---: | ---: |",
    ...results.map((r) => `| ${r.locale} | ${Object.keys(r.translated).length} | ${r.kept.length} | ${r.failed.length} |`),
  ]
  const keptByKey = new Map<string, string[]>()
  results.forEach((r, at) => {
    for (const key of keptKeys(packets[at], r)) keptByKey.set(key, [...(keptByKey.get(key) ?? []), r.locale])
  })
  if (keptByKey.size > 0) {
    lines.push("", "**Kept in English** (the model returned these unchanged; recorded in `translation-baseline.json`):", "")
    for (const [key, locales] of keptByKey) lines.push(`- \`${key}\`: ${locales.join(", ")}`)
  }
  const failed = results.flatMap((r) => r.failed.map((f) => `- ${r.locale} \`${f.leaf}\`: ${f.issue}`))
  if (failed.length > 0) {
    lines.push(
      "",
      backlog
        ? "**Not translated** (left as they were; the next backlog run tries again):"
        : "**Not translated** (left in English; the next run tries again):",
      "",
      ...failed.slice(0, 200),
    )
    if (failed.length > 200) lines.push(`- … and ${failed.length - 200} more`)
  }
  return lines.join("\n") + "\n"
}

async function main(): Promise<void> {
  let parsed: FillArgs
  try {
    parsed = parseFillArgs(process.argv.slice(2))
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
  const { backlog, dryRun, locales: only } = parsed
  const dir = resolve(REPO_ROOT, parsed.dir ?? DEFAULT_DIR)

  // A packet left by an earlier run would be imported again with whatever it held.
  mkdirSync(dir, { recursive: true })
  for (const name of readdirSync(dir)) if (PACKET_FILE.test(name)) rmSync(join(dir, name))
  // --new is what the baseline does not allow. Without it the packet is the
  // locale's whole backlog, which is what --backlog asks for.
  run("i18n-todo.ts", backlog ? [dir] : [dir, "--new"])

  const packets = readPackets(dir, only)
  keepOnlyPackets(dir, packets)
  const summaryPath = join(dir, "fill-summary.md")
  if (packets.length === 0) {
    console.log("i18n-fill: nothing to translate.")
    if (!dryRun) run("i18n-catalog.ts", ["baseline"])
    writeFileSync(summaryPath, "Nothing to translate. The translation baseline was pruned of entries that are no longer gaps.\n", "utf8")
    return
  }
  if (backlog) {
    const leaves = packets.reduce((sum, packet) => sum + Object.keys(packet.messages).length, 0)
    console.log(`i18n-fill: backlog run. ${leaves} string(s) across ${packets.map((packet) => packet.locale).join(", ")}.`)
  }

  const { complete, usage } = modelFromEnv()
  const model = process.env.I18N_FILL_MODEL?.trim() ?? ""
  const abort = new AbortController()
  const results = await inGroups(packets, LOCALES_AT_ONCE, async (packet) => {
    const result = await fillPacket(packet, CATALOGS[packet.locale] ?? {}, complete, {
      glossary: loadGlossary(packet.locale),
      batchesAtOnce: backlog ? BACKLOG_BATCHES_AT_ONCE : 1,
      signal: abort.signal,
      onFatalError: (error) => {
        if (!abort.signal.aborted) {
          console.error(`i18n-fill: stopping remaining requests after ${error.message}`)
          abort.abort(error.message)
        }
      },
      onBatch: (done, total) => {
        if (total > PROGRESS_EVERY && (done % PROGRESS_EVERY === 0 || done === total)) {
          console.log(`i18n-fill: ${packet.locale} — ${done} of ${total} requests answered`)
        }
      },
    })
    console.log(
      `i18n-fill: ${packet.locale} — ${Object.keys(result.translated).length} translated, ` +
        `${result.kept.length} kept in English, ${result.failed.length} not translated`,
    )
    return result
  })

  results.forEach((result, at) => {
    const messages = { ...packets[at].messages, ...result.translated }
    writeFileSync(
      join(dir, `${result.locale}.todo.json`),
      JSON.stringify({ [CATALOG_SOURCE_ROOT]: messages }, null, 2) + "\n",
      "utf8",
    )
  })

  const summary = summarize(results, packets, model, backlog, usage())
  writeFileSync(summaryPath, summary, "utf8")
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary, "utf8")
  console.log(`\n${summary}`)
  if (dryRun) {
    console.log(`i18n-fill: dry run. The filled packets are in ${dir}; nothing was imported.`)
    return
  }

  run("i18n-catalog.ts", ["import-todo", dir])
  // The importer drops a value equal to English, so "deliberately English" can
  // only be recorded in the baseline. One locale at a time: a key kept in
  // French is still a gap to translate in Thai.
  results.forEach((result, at) => {
    const keys = keptKeys(packets[at], result)
    if (keys.length > 0) run("i18n-catalog.ts", ["baseline", "--allow", ...keys, "--locale", result.locale])
  })
  run("i18n-catalog.ts", ["baseline"])

  const left = results.reduce((sum, r) => sum + r.failed.length, 0)
  if (left > 0) {
    console.log(
      `\ni18n-fill: ${left} string(s) were not translated. ` +
        (backlog
          ? "They are still in the baseline: pnpm i18n:todo --locale <code> lists what a locale has left."
          : "pnpm i18n:coverage lists what is left."),
    )
  }
}

await main()
