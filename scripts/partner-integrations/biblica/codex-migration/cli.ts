#!/usr/bin/env tsx
/**
 * Launcher for the Biblica Study Bible Codex → Aquilla migration.
 *
 *   npx tsx scripts/partner-integrations/biblica/codex-migration/cli.ts <codex-project-dir> [options]
 *
 * The migration reuses the app's own IDML code: the Biblica notes reader, the
 * slot stitcher, Align styles and the exporter. Those modules reach the partner
 * registry (`import.meta.glob`) and `import.meta.env`, so plain `tsx` cannot
 * load them. This launcher starts Vite's module runner in-process and loads
 * `main.ts` through it, with a DOM for the code that parses cell HTML.
 *
 * What is decided about a cell lives in
 * `src/partner-integrations/biblica/codex-migration/` and runs anywhere the app
 * does. This folder is the Node side: reading Codex off disk, calling the
 * Align styles model, and writing to Aquilla.
 *
 * The app's API hosts are pinned to an unroutable name. Nothing the migration
 * loads from the app may reach a server by its own default; every request the
 * migration makes goes through `apply.ts` to the hosts named in the environment.
 *
 * It is a heavy process: a whole project's notebooks and InDesign packages are
 * held in memory, and one book group peaks near 6 GB. Run it on a machine with
 * that much to spare, one project at a time.
 */
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import v8 from "node:v8"
import { Window } from "happy-dom"
import { createServer } from "vite"

// Placing a large file's edit history parses tens of thousands of HTML
// fragments, and Node's default heap does not hold a whole book group. Start
// again with room rather than fail four files into a project.
const HEAP_MB = 8192

function restartWithRoom(): void {
  if (process.env.CODEX_MIGRATION_HEAP === "1") return
  if (v8.getHeapStatistics().heap_size_limit >= HEAP_MB * 0.9 * 1024 * 1024) return
  const child = spawnSync(
    process.execPath,
    [...process.execArgv, `--max-old-space-size=${HEAP_MB}`, ...process.argv.slice(1)],
    { stdio: "inherit", env: { ...process.env, CODEX_MIGRATION_HEAP: "1" } },
  )
  process.exit(child.status ?? 1)
}

const DOM_GLOBALS = [
  "window",
  "document",
  "DOMParser",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLParagraphElement",
  "NodeFilter",
  "XMLSerializer",
  "navigator",
  "localStorage",
  "sessionStorage",
  "location",
  "MutationObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "CustomEvent",
  "Event",
  "matchMedia",
] as const

function installDom(): void {
  const window = new Window({ url: "http://localhost/" })
  const source = window as unknown as Record<string, unknown>
  for (const key of DOM_GLOBALS) {
    if (key in globalThis) continue
    Object.defineProperty(globalThis, key, {
      value: key === "window" ? window : source[key],
      configurable: true,
      writable: true,
    })
  }
}

async function main(): Promise<number> {
  installDom()
  const here = path.dirname(fileURLToPath(import.meta.url))
  const root = path.resolve(here, "../../../..")
  const server = await createServer({
    configFile: false,
    root,
    logLevel: "warn",
    appType: "custom",
    envDir: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: {
      alias: [
        {
          find: /^@aquilla\/idml-roundtrip\/worker$/,
          replacement: path.resolve(root, "packages/idml-roundtrip/src/worker.ts"),
        },
        {
          find: /^@aquilla\/idml-roundtrip$/,
          replacement: path.resolve(root, "packages/idml-roundtrip/src/index.ts"),
        },
        { find: /^@\//, replacement: `${path.resolve(root, "src")}/` },
      ],
    },
    define: {
      "import.meta.env.VITE_AUTH_BASE": JSON.stringify("http://codex-migration.invalid/identity"),
      "import.meta.env.VITE_CHAT_BASE": JSON.stringify("http://codex-migration.invalid/chat"),
      "import.meta.env.VITE_SYNC_WORKER_HOST": JSON.stringify("codex-migration.invalid"),
    },
  })
  try {
    const module = await server.ssrLoadModule(
      "/scripts/partner-integrations/biblica/codex-migration/main.ts",
    ) as { run: (argv: readonly string[]) => Promise<number> }
    return await module.run(process.argv.slice(2))
  } finally {
    await server.close()
  }
}

restartWithRoom()
main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    process.exit(1)
  },
)
