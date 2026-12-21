/// <reference types="vitest" />
import path from "path"
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { defineConfig } from "vite"
import react, { reactCompilerPreset } from "@vitejs/plugin-react"
import babel from "@rolldown/plugin-babel"
import tailwindcss from "@tailwindcss/vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"
import { brandingHtmlPlugin } from "./scripts/vite-html-branding.ts"
import { catalogAssets } from "./scripts/vite-catalog-assets.ts"
import { stripI18nContextPlugin } from "./scripts/vite-strip-i18n-context.ts"
import { resolveBuildBranch, resolveBuildDate, resolveBuildSha } from "./scripts/build-info.ts"
import { injectBuildIdentityMeta, stampContentDigest } from "./scripts/content-digest.ts"
import { TRANSFORMERS_ORT_SPECIFIER, resolveTransformersOrtExternWasm } from "./scripts/transformers-ort-extern-wasm.ts"
import { BRAND_DATA, BRAND_DATA_IDS } from "./src/branding/brands/data.ts"
import type { BrandId } from "./src/branding/types.ts"

// CI (Cloudflare Workers Builds) exports the branch/commit; locally we fall back
// to git so dev shells still show something useful. Precedence and the
// detached-HEAD guard live in scripts/build-info.ts so they can be unit-tested.
function git(args: string[]): string {
  try {
    return execFileSync("git", args, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim()
  } catch {
    return ""
  }
}
// One version number for the product: the desktop shell's, in tauri.conf.json.
// package.json and Cargo.toml carry copies (scripts/app-version.test.ts keeps
// them equal). Inside the desktop shell the footer swaps this baked value for
// the installed shell's own version (src/components/VersionBadge.tsx).
const appVersion = JSON.parse(readFileSync("./src-tauri/tauri.conf.json", "utf8")).version as string
const buildBranch = resolveBuildBranch(process.env, git(["rev-parse", "--abbrev-ref", "HEAD"]))
const buildSha = resolveBuildSha(process.env, git(["rev-parse", "HEAD"]))
const buildDate = resolveBuildDate(git(["log", "-1", "--format=%cI"]))

function resolveBuildBrand(): BrandId {
  const raw = process.env.BRAND ?? "aquilla"
  if ((BRAND_DATA_IDS as string[]).includes(raw)) return raw as BrandId
  console.warn(`[branding] unknown BRAND="${raw}"; falling back to aquilla`)
  return "aquilla"
}

const brandId = resolveBuildBrand()
const brand = BRAND_DATA[brandId]

// Public marketing documents are built in the sibling aquilla-marketing repo.
// Keeping this value exported gives the ownership contract a direct unit-test
// seam instead of relying on source-text inspection.
export const APP_HTML_INPUTS = Object.freeze({
  index: path.resolve(import.meta.dirname, "index.html"),
})

export default defineConfig(({ mode }) => ({
  clearScreen: false,
  envPrefix: ["VITE_", "TAURI_ENV_"],
  define: {
    "import.meta.env.VITE_BRAND": JSON.stringify(brandId),
    "import.meta.env.VITE_BETA_FLAG": JSON.stringify(process.env.VITE_BETA_FLAG ?? "1"),
    __APP_VERSION__: JSON.stringify(appVersion),
    // AQU-2993: `branch`/`sha`/`builtAt` are deliberately NOT defined here. A
    // value substituted into the bundle changes the bytes of every chunk that
    // mentions it on a metadata-only rebuild, which changes that chunk's
    // content hash and the filename its importers reference, and the rename
    // cascades through the import graph. They ride the served document instead
    // (the `aq-build-*` meta tags below), which is where a running tab should
    // read its own identity from anyway. src/lib/build-identity.ts.
  },
  server: {
    // Bind to 127.0.0.1 explicitly; "localhost" can resolve to ::1 on
    // macOS, which Vite then can't bind, leaving Tauri's HTTP probe
    // hanging.
    host: "127.0.0.1",
    // Allow Vite's dev server to serve font files that live inside the pnpm
    // content-addressable store (node_modules/.pnpm/…). Without this entry,
    // requests for Geist Variable woff2 files return 403s in the browser
    // console during dev — alarming during screen-share demos. Production
    // builds inline/copy the files at build time, so this is dev-only.
    fs: {
      allow: [".", "node_modules/.pnpm"],
    },
    // Tauri owns 1420 for its webview shell and needs HMR on a separate
    // socket (1421). For plain web dev (`pnpm dev` / `pnpm dev:vite`) Vite
    // picks the port via --port (dev-stack passes 5173) and HMR rides on
    // the same socket — overriding it here would mismatch the bundled
    // client. `tauri dev` sets TAURI_ENV_PLATFORM, so gate on that.
    ...(process.env.TAURI_ENV_PLATFORM
      ? {
          port: 1420,
          strictPort: true,
          hmr: { protocol: "ws", host: "127.0.0.1", port: 1421 },
        }
      : {}),
    watch: {
      // Worktrees contain their own copies of tsconfig.json; any touch there
      // triggers Vite's "changed tsconfig" path which clears the cache and
      // forces a full reload — that's the white-screen on project click.
      // Worker mock emails and bundles are runtime output, not SPA source.
      // Watching their HTML reloads the page in the middle of signup.
      ignored: ["**/src-tauri/**", "**/.worktrees/**", "**/.claude/worktrees/**", "**/.wrangler/**"],
    },
  },
  plugins: [
    react(),
    // Keep routine tests cheap, but let typing diagnostics exercise the same
    // compiler as the normal local/release app: E2E_REACT_COMPILER=1.
    ...(mode === "test" && process.env.E2E_REACT_COMPILER !== "1"
      ? [] : [babel({ presets: [reactCompilerPreset()] })]),
    tailwindcss(),
    // isomorphic-git pulls in node:crypto, node:buffer, etc.
    nodePolyfills({
      include: ["crypto", "buffer", "stream", "util", "events", "path"],
      globals: { Buffer: true, global: true, process: true },
    }),
    brandingHtmlPlugin(brand),
    // AQU-2090: translator notes are for the catalog tooling, never the browser.
    stripI18nContextPlugin(),
    catalogAssets(),
    {
      name: "build-identity",
      // The dev server has no writeBundle step. Give reconnect recovery
      // the same identity as the served HTML instead of the SPA fallback.
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.method !== "GET" || req.url?.split("?")[0] !== "/version.json") return next()
          res.setHeader("Content-Type", "application/json")
          res.setHeader("Cache-Control", "no-store")
          res.end(JSON.stringify({ sha: buildSha, branch: buildBranch, builtAt: buildDate }))
        })
      },
      // AQU-1023 / AQU-2993: the build's identity goes into the document it is
      // served as, so an already-loaded tab keeps reporting the build it
      // actually loaded and a release published afterwards cannot impersonate
      // it. In dev there is no bundle to digest, so the content-hash tag (whose
      // value is a placeholder until `stampContentDigest` fills it in) is left
      // out rather than left unreplaced.
      transformIndexHtml: {
        order: "post" as const,
        handler(html: string, ctx: { server?: unknown }) {
          return injectBuildIdentityMeta(
            html,
            { sha: buildSha, branch: buildBranch, builtAt: buildDate },
            { contentHash: !ctx.server },
          )
        },
      },
      writeBundle(options: { dir?: string }) {
        const outDir = options.dir ?? path.resolve(import.meta.dirname, "dist")
        mkdirSync(outDir, { recursive: true })
        // Desktop window behaviour this build handles. The Tauri shell reads it
        // from a downloaded hot bundle before building the window and turns a
        // feature on only when it is listed, since that bundle may predate the
        // shell (src-tauri/src/hot_bundle/mod.rs `serves_feature`).
        // "mac-titlebar-overlay": src/hooks/useMacTitlebarOverlay.ts.
        // Written before the digest, because the digest covers it: a build that
        // serves different shell features is a different build.
        const generation = readFileSync("src/lib/offline/schema.ts", "utf8")
          .match(/^export const OFFLINE_DATA_GENERATION = ([1-9]\d*)$/m)?.[1]
        const features = ["mac-titlebar-overlay", "verified-boot-v1", "update-activity-v1"]
        if (generation) features.push(`refresh-generation-${generation}`)
        writeFileSync(path.join(outDir, "shell-features.json"), JSON.stringify(features))
        // `sha` drives every legacy reader (scripts/tag-release.ts, the
        // adversarial runner); `contentHash` is what useUpdateCheck compares, so
        // a release that changed nothing executable prompts nobody.
        stampContentDigest(outDir, { sha: buildSha, branch: buildBranch, builtAt: buildDate })
      },
    },
  ],
  // format: "es" is required by LiveStore's web adapter (its leader worker entry
  // is an ES module, imported via the `?worker` suffix in src/lib/offline/store.ts).
  worker: {
    format: "es",
  },
  resolve: {
    alias: [
      // The SPA consumes live workspace source during dev/tests/build, while
      // external package consumers resolve the published dist exports. A clean
      // checkout therefore never needs gitignored package output before tests.
      {
        find: /^@aquilla\/idml-roundtrip\/worker$/,
        replacement: path.resolve(import.meta.dirname, "./packages/idml-roundtrip/src/worker.ts"),
      },
      {
        find: /^@aquilla\/idml-roundtrip$/,
        replacement: path.resolve(import.meta.dirname, "./packages/idml-roundtrip/src/index.ts"),
      },
      { find: "@", replacement: path.resolve(import.meta.dirname, "./src") },
      // transformers.js fetches its ONNX Runtime WASM from jsDelivr at runtime,
      // so the copy its default onnxruntime-web build makes Vite emit is dead
      // weight — and at 25.6 MiB under transformers 4.3.0 it is over the
      // Cloudflare Workers per-asset limit. Exact match on purpose: mms-worker's
      // own `onnxruntime-web/wasm` import still needs its bundled WASM. See
      // scripts/transformers-ort-extern-wasm.ts.
      {
        find: new RegExp(`^${TRANSFORMERS_ORT_SPECIFIER}$`),
        replacement: resolveTransformersOrtExternWasm(import.meta.dirname),
      },
    ],
  },
  optimizeDeps: {
    exclude: ["@frontierrnd/translation-consistency", "@frontierrnd/translation-naturalness"],
    // Shims are injected by vite-plugin-node-polyfills at transform time, so
    // Vite's static scanner misses them. Pre-including them avoids a second
    // optimization pass that re-hashes every shared chunk mid-page-load.
    include: [
      "vite-plugin-node-polyfills/shims/buffer",
      "vite-plugin-node-polyfills/shims/global",
      "vite-plugin-node-polyfills/shims/process",
      // Base UI sub-paths reachable only from ProjectWorkspace. Without
      // pre-inclusion, navigating from Dashboard → /project/:id triggers a
      // mid-flight re-optimize that re-hashes every shared chunk and forces
      // a reload (white screen).
      "@base-ui/react/button",
      "@base-ui/react/dialog",
      "@base-ui/react/input",
      "@base-ui/react/menu",
      "@base-ui/react/scroll-area",
      // Audio AI deps imported only inside Web Workers. transformers stays
      // pre-bundled so the first transcribe click does not re-optimize the
      // main graph.
      "@huggingface/transformers",
      // src/lib/offline/store.ts isn't statically reachable yet (Tauri-only,
      // not wired into App.tsx), so Vite's crawler never discovers this deep
      // Effect-based dependency tree on cold start. Without pre-inclusion,
      // the first call to getOfflineStore() triggers a mid-session
      // re-optimize + full reload (white screen, cleared console).
      "@livestore/livestore",
      "@livestore/adapter-web",
      "@livestore/react",
      // Imported only by the leader worker (livestore.worker.ts), which the
      // crawler doesn't reach either. Pre-bundled with the rest so the first
      // boot doesn't re-optimize, and so Effect resolves to one shared chunk.
      "@livestore/adapter-web/worker",
      "@livestore/utils/effect",
      "@livestore/common", // opfs-handles.ts (storage format version)
    ],
  },
  build: {
    // AQU-2377: WebKit can retain failed modulepreload responses across a
    // document reload after an offline navigation. Let dynamic imports load
    // their JS graph normally; retain initial HTML preloads and Vite's CSS
    // loading/error helper (including vite:preloadError).
    // https://bugs.webkit.org/show_bug.cgi?id=270357
    // Tradeoff: cold lazy routes discover JS dependencies through imports,
    // rather than fetching the whole dependency graph in parallel up front.
    modulePreload: {
      resolveDependencies: (_filename, deps, { hostType }) => hostType === "html" ? deps : [],
    },
    // hls.js (~508kB), dash.js (~961kB), and web-worker AI bundles (whisper,
    // mms) are intentionally large and non-initial (lazy route or
    // worker). Raise the threshold so vite doesn't warn about things we
    // can't reasonably split further.
    chunkSizeWarningLimit: 1000,
    // Split large third-party deps out of the main bundle. Without this the
    // app bundle balloons past 2 MB, which trips Cloudflare Pages' asset
    // upload path (observed as repeated ECONNRESET at 26/27 files).
    rolldownOptions: {
      // SPA shell only. More-specific Cloudflare zone routes send the public
      // marketing surface to the independently deployed aquilla-marketing Worker.
      input: APP_HTML_INPUTS,
      output: {
        // Keep source module names out of emitted chunk URLs. Brave/EasyList can
        // block app-critical chunks whose filenames look like tracking scripts,
        // which blanks the SPA before React mounts. Entry files keep their
        // configured page names.
        chunkFileNames: "assets/app-chunk-[hash].js",
        manualChunks: (id: string) => {
          if (!id.includes("node_modules")) return
          if (id.includes("/yjs/") || id.includes("/y-indexeddb/") || id.includes("/y-partyserver/") || id.includes("/partyserver/")) return "yjs"
          if (id.includes("/isomorphic-git/")) return "git"
          if (id.includes("/@tiptap/")) return "tiptap"
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/react-router")) return "react"
          // react-player coordination layer — hls.js and dash.js are already
          // split by rolldown into their own chunks (they're too large to merge).
          if (id.includes("/react-player/")) return "react-player"
          // lucide ships hundreds of icons; split it out so the main chunk isn't bloated
          if (id.includes("/lucide-react/") || id.includes("/lucide/")) return "lucide"
          // base-ui is a shared UI primitive layer — worth isolating
          if (id.includes("/@base-ui/")) return "base-ui"
          // tanstack query/virtual
          if (id.includes("/@tanstack/")) return "tanstack"
        },
      },
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "app",
          environment: "happy-dom",
          setupFiles: ["./src/test-setup.ts"],
          // Stall watchdogs, not speed limits (AGENTS.md rule 15, AQU-1749). A
          // passing test is unaffected; a stalled one fails after a minute.
          // Each wait inside a test has 10 s (STALL_WATCHDOG_MS,
          // src/test-utils/timeouts.ts), so these ceilings stay above the sum
          // of a test's waits.
          testTimeout: 60_000,
          hookTimeout: 60_000,
          passWithNoTests: false,
          exclude: [
            "**/node_modules/**",
            "dist/**",
            ".worktrees/**",
            ".claude/worktrees/**",
            ".claire/**",
            "e2e/**",
            "smart-tests/journeys/**",
            "smart-tests/adversarial/journeys/**",
            "smart-tests/.venv/**",
            // Each worker has its own vitest config + local node_modules. Running
            // their tests from root pulls in worker-local deps the root install
            // doesn't have. deploy-workers.yml runs each worker's tests in its
            // own directory.
            "auth-worker/**",
            "sync-worker/**",
            "agent-worker/**",
            "monitor-worker/**",
            "worker/**",
            // The Zapier app has its own package.json + jest suite (cd zapier && npm test).
            "zapier/**",
            // The phone apps (mobile-expo/, and the earlier mobile/) run their own suites with bun test
            // (cd mobile-expo && bun test); their tests import bun:test.
            "mobile/**",
            "mobile-expo/**",
            // Parity-run acceptance/roundtrip suites run via `pnpm parity:score` /
            // `pnpm roundtrip:score` with parity/vitest.config.ts — rows there are
            // red by design until implemented, so they must not fail the default
            // suite.
            "parity/**",
            // Owned by the "scripts-node" project below. The .ts files here
            // import node:url / node:path; the app project's browser polyfill
            // makes fileURLToPath's dirname "." on Windows, so repo-root
            // lookups walk up out of the checkout.
            "scripts/**/*.test.mjs",
            "scripts/lib/e2e-lock.test.ts",
            "scripts/lib/worktree-install-guard.test.ts",
            "scripts/lib/spawn-command.test.ts",
            "scripts/lib/playwright-loader-env.test.ts",
            "scripts/lib/listening-pids.test.ts",
            "scripts/lib/desktop-bundle*.test.ts",
            "scripts/lib/desktop-release.test.ts",
            // Owned by the "qa-biblica-python" project below: a Node-env test
            // that shells out to the QA runner's Python suite (AQU-2365).
            "agents/**",
          ],
        },
      },
      // `scripts/*.mjs` are plain Node modules run with `node`, never through a
      // bundler, so they are tested against the real Node built-ins — see
      // `scripts/vitest.config.mts`. It is a SEPARATE CONFIG FILE on purpose:
      // an inline project here shares this file's resolved `resolve.alias`, so
      // vite-plugin-node-polyfills' browser shims reached it regardless of what
      // the inline entry declared (AQU-1431; AQU-1273 had it inline).
      "./scripts/vitest.config.mts",
      // Runs agents/qa-biblica's stdlib `unittest` suite, so the Biblica QA
      // runner is covered by `pnpm test` like everything else (AQU-2365).
      "./agents/qa-biblica/vitest.config.mts",
    ],
  },
}))
