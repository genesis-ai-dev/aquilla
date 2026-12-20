# CLAUDE.md

Guidance for Claude Code working in this repo. See also **`AGENTS.md`** (testing/E2E rules,
shared by all AI assistants) and `docs/` (SYNC, AGENT-API, AGENT-SANDBOX, SEO, OPSEC,
FEATURE-STORIES, PARTNER-INTEGRATIONS, ZAPIER;
SPEC.md covers the separate VS Code Codex extension that uses Aquilla as a backend).

**Why a rule is the rule: `docs/decisions/INDEX.md`.** One page per decision that shapes
behaviour you cannot read off a single file — parser version stamps, byte-identical
exports, the inline-tag ladder, the partner seam, the event log's head compare-and-swap.
Claims there are *pinned* to a file (and an exported symbol), never a line number, and
`pnpm run check:doc-pins` fails when a pin stops resolving. New architecture decisions go
there rather than into a Leisure ticket quoted in a code comment.

## Layout — flat single-SPA trunk

This repo is a **single browser SPA at the repo root** plus a small set of Cloudflare Workers.
(An earlier `apps/*` "AD-11 monorepo" layout and a `packages/` shared-libs layout were both
abandoned — if you find docs or memory describing `apps/workspace/`, `packages/api-client`,
`chat-worker/`, `routes.json`, or `seed.sql`, they are stale. Verify against the tree.)

```
/
├── src/                # the workspace SPA
│   ├── App.tsx         # full route table; project views under /project/:id/...
│   ├── lib/            # ~50 subsystems. Core: sync, parsers, import, editor, rules,
│   │                   #   health, completion, agent, audio, comments, search, export,
│   │                   #   dcs, codex-editor, brief, credits, entitlements, store, …
│   ├── hooks/          # read hooks (useCells, useProject, …) + outbox flusher
│   ├── pages/ components/ context/ branding/
│   ├── partner-integrations/  # publisher-specific code; see PARTNER INTEGRATIONS below
│   └── test-setup.ts
├── auth-worker/        # identity + agent-API Worker — see Backend below
├── sync-worker/        # realtime/sync Worker — see Backend below
├── agent-worker/       # sandboxed agent code-execution Worker — see Backend below
├── monitor-worker/     # uptime cron → Discord alerts with @mentions (monitor-worker/README.md)
├── db/                 # LIVE Postgres schema: postgres/schema.sql, postgres/migrations/,
│                       #   postgres/rollout/, shim/ (D1-compatible executor over
│                       #   Hyperdrive), shared/ (logic the workers share, e.g.
│                       #   lane-progress.ts, link-file-provenance.ts)
├── worker/             # root SPA-serving Worker (index.ts + og/) for the production deploy
├── infra/modal/        # Modal services: voice_forge.py, diarization.py, omni_asr.py
├── src-tauri/          # Tauri desktop shell. Hot-bundle update channel: docs/superpowers/specs/
│                       #   2026-11-05-desktop-hot-bundle.md. Rust command/event/capability
│                       #   changes bump the tauri.conf.json version (= minShellVersion).
│                       #   Shell releases cut, verify and promote themselves: docs/DESKTOP-RELEASES.md.
├── e2e/                # Playwright specs + page objects + JOURNEYS.md (see AGENTS.md)
│                       #   specs/partner-integrations/<partner>/ is partner-owned
├── scripts/            # dev-stack.ts (local full stack), e2e-up.ts, brand/build helpers
└── vite.config.ts      # drives the SPA + Tauri build; @/ → ./src
```

`@/` resolves to `./src` (tsconfig + vite). Vitest runs in `happy-dom`; `src/test-setup.ts`
loads `fake-indexeddb/auto` so IDB/idb tests run without a browser.

The public marketing surface lives in the sibling **`aquilla-marketing`** repo. Its
Worker claims `/`, `/homepage`, `/beta`, `/bible-translation`, `/case-studies/*`,
`/privacy`, `/terms`, sitemap/robots, and `/mkt/*` ahead of this repo's
`aquilla.app/*` catch-all. This repo builds only `index.html`; marketing deploys do
not ride the app's QA-gated release cycle. See **`docs/SEO.md`**.

## Partner integrations — a folder you can delete

Publisher-specific code (Biblica's importers today, Martin's Bible-swap code when
it ports over) lives in **`src/partner-integrations/<partner>/`**, and any folder
named `partner-integrations` at any depth is partner-owned. Two rules, and AQU-1286
is where they come from:

1. **Nothing outside such a folder may import from inside one.** Generic code
   reaches partner code only through `src/lib/partners/registry.ts`, which
   discovers `register.ts` files with an `import.meta.glob` — a glob that matches
   nothing is an empty object, so the seam survives the folders being deleted. Do
   not replace it with a static import list.
2. **Deleting the folders must leave the app compiling, building and running**,
   with that partner's import options simply absent. `npx tsx
   scripts/make-public-copy.ts` produces the open-source copy by filtering them
   out, and fails if a partner copyright notice survives anywhere else.

Full convention, how to register one, and the known string-level gaps:
**`docs/PARTNER-INTEGRATIONS.md`**.

## Commands

```bash
pnpm i
pnpm dev          # tsx scripts/dev-stack.ts — full local stack (SPA + workers; agent-worker :8790)
pnpm dev:vite     # just the vite dev server
pnpm build        # pnpm typecheck && vite build && scripts/check-brand-build.ts aquilla
pnpm typecheck    # tsc -b with a 6 GiB heap (set in the script). Use it instead of a bare
                  #   `tsc -b`: the app project no longer fits Node's default ~4 GiB heap
pnpm lint         # eslint . with a 12 GiB heap cap (NODE_OPTIONS in the script; AQU-2084, AQU-2792)
pnpm test         # vitest run — root suite EXCLUDES e2e/** and all worker packages
                  #   (auth-worker, sync-worker, agent-worker, worker, parity)
pnpm test:watch

# E2E (Playwright) — see AGENTS.md; pre-push hook runs the smoke suite
pnpm test:e2e:smoke
pnpm test:e2e

# Worker tests run per-package (own package-lock, ESM):
cd sync-worker && npm test
cd auth-worker && npm test
cd agent-worker && npm test    # worker/ also has its own vitest suite
cd monitor-worker && npm test

# Run one test file / pattern
pnpm test src/lib/parsers/usfm.test.ts
pnpm test -t "splits by verse"
```

Other script families in `package.json` (look there before writing your own): `neon:*`
(Postgres migration status/apply/baseline), `seed:*` (seed data), `parity:*` / `roundtrip:*`
(acceptance suites), `tauri:*` (desktop), `deploy:aquilla:dev*`.

### Multi-brand

The SPA ships under several brands selected by the `BRAND` env var
(`aquilla` default, plus `codex`, `honeycomb`, `context`). Brand definitions live in
`src/branding/brands/`. Build/deploy variants: `pnpm dev:codex`, `pnpm build:honeycomb`,
`pnpm deploy:codex`, etc. The default app deploys to `aquilla.app`.

## Backend (Cloudflare Workers, all in this repo)

**Datastore: Postgres (Neon) via Hyperdrive.** The D1→Postgres cutover is **complete** — no
worker binds D1; workers fail fast if `HYPERDRIVE` is unbound and query through
`db/shim/postgres.ts`. Live schema/migrations are `db/postgres/`; `auth-worker/migrations/` is
retained only as a historical D1 record (sync-worker has no migrations directory).

- **`auth-worker/`** — Worker `aquilla-identity`. `/api/v2/*`: `auth/*`, `sync-token`,
  `users/*`, `orgs/*`, `projects/*` (+ invites, settings, source-linking, member-scopes,
  termbase, agent-memory, agent-artifacts), `admin/*` (platform admin), `changesets/*` (human
  approval gate for ask-mode agent changesets), `credentials` (PATs for the Agent API),
  `parse-document`. `/api/v1/*`: `chat` (OpenRouter proxy, folded in here), `ai/agent/run`
  (translation agent, SSE), `aquifer` (Bible Aquifer proxy), `usage`.
- **`sync-worker/`** — Worker `aquilla-sync-worker`, R2 `aquilla-snapshots`. Owns the
  append-only event log and its projection to `cells`/`files`, the per-project `ProjectSync`
  Durable Object (presence, focus-lock leases, `event.applied`/`event.stale` broadcast —
  hibernatable sockets; its only durable state is two DO-storage keys for leases and the
  member-removed denylist, no Postgres/R2 writes), comments (+ email notifications via CF
  Email Service), `/audio/*`, diarization, voice-convert, this worker's three crons — the
  nightly R2 orphan sweep (AQU-1856, `src/r2-gc-cron.ts`; `POST /admin/r2-gc?dryRun=1` for
  an on-demand report), the nightly projection-snapshot sweep (AQU-1833,
  `src/projection-snapshot-cron.ts`; `POST /admin/projection-snapshot?projectId=…` on
  demand) that keeps `/admin/projects/:id/rebuild-projection` from having to replay a
  project's whole history, and the nightly progress self-heal sweep (AQU-2145,
  `src/progress-selfheal-cron.ts`; `POST /admin/progress-selfheal?projectId=…` on demand)
  that re-projects files whose progress rows fell behind their own audio events — its
  `repaired=N` log line is the alarm for a write-path regression — and files missing a
  row for one of their project's lanes (`laneRows=N`, not an alarm: "Add language" and
  unarchive write those rows themselves via `db/shared/lane-progress.ts`, but imports
  and migrations that add a language leave them to the sweep) — plus the on-demand
  `POST /admin/link-provenance?projectId=…&dryRun=1` (AQU-2345,
  `src/events/link-provenance.ts`) that gives files a source link brought in their
  upstream type and a `file_source_blobs` pointer at the upstream's original (the
  rules: `db/shared/link-file-provenance.ts`; every mirror window applies them to
  the files it touches, this is the backfill), and their source cells the import
  envelope a link did not carry before AQU-1520 (`src/events/link-envelope.ts`: one
  `source.cell.metadata.patch` per cell whose `metadata` is NULL; every link sync
  does the same once its fold has caught up, `envelopes=N` in the log line) — and
  the external
  **Agent API** under `/api/v1/external/*`
  (changeset engine + apply gate, artifacts, tools-only MCP server, self-describing
  discovery — see `docs/AGENT-API.md`). Every PR DOES get its own per-branch sync-worker and
  auth-worker preview (`aquilla-sync-preview` / `aquilla-auth-preview`, deployed by
  `scripts/cloudflare-stack-preview.mjs` alongside `aquilla-web-preview`, sharing development
  Hyperdrive/R2). **But a preview sync-worker cannot call a preview auth-worker** — that
  subrequest 404s, so anything crossing the sync→auth seam (`AUTH_WORKER_URL`: DraftCells,
  brief-summary render, Monday push) is NOT exercisable on a preview. See
  "Preview limitations" in `docs/DEPLOYMENT-ENVIRONMENTS.md` before trusting a preview QA
  result for those paths.
- **`agent-worker/`** — Worker `aquilla-agent-sandbox`: container-backed Durable Object for
  sandboxed agent code execution (see `docs/AGENT-SANDBOX.md`). Server-side only — auth-worker
  calls it via `AGENT_SANDBOX_URL` + shared `AGENT_SANDBOX_KEY`; no zone routes. Reads
  artifacts from the same `aquilla-snapshots` R2 bucket. Local dev on `:8790`.

Monday.com nudge: `sync-worker/src/monday-notify.ts` fires best-effort throttled pushes from
the DO broadcast to auth-worker `/api/v2/monday/internal/push`, whose push engine is
`auth-worker/src/routes/monday.ts`.

Frontend hosts are wired at build time through `VITE_AUTH_BASE`, `VITE_CHAT_BASE`,
and `VITE_SYNC_WORKER_HOST`. Browser-facing API Workers mount at `/identity/*`,
`/chat/*`, and `/sync/*` on the environment's `api.*.aquilla.app` host. Routes and
bindings live in explicit named Wrangler profiles and are deployed by the guarded
repository commands; unnamed profiles use local-only Worker names. See
`docs/DEPLOYMENT-ENVIRONMENTS.md` for the executable production/staging/dev contract.

## Architecture (AD-2 / AD-3 / AD-9)

- **Source of truth:** the append-only `events` table in Postgres (owned by sync-worker).
  Every write is an event with a `parent_id` (prior winning event on the same
  `(project, file, cell)`); the projection (`cells`, `files`, `cell_validators`) lands as
  events apply. Cell events are `source.*` (importer) or `target.*` (contributor). Chain-mutating
  events (`*.cell.create|commit|delete|reorder`) are a **head compare-and-swap**: they project
  only if `parentId` is the cell's current head for that side/lane; stale siblings are
  logged, `200`-accepted, and reported in `stale[]` (AQU-1154).
- **Reads (thin client, AD-3):** read hooks under `src/lib/sync/*-read.ts` fetch from
  sync-worker HTTP on demand (`useCells`, `useProject`, `useCellHistory`, …). Plain
  `useState` + race-guarded `useEffect` — React Query is installed but only `useQueryClient`
  invalidation is used; never add `useQuery`/`useMutation` hooks. `useProject` is server-only
  (no IDB fallback — a miss is `not-found`). The outbox is a write buffer **only** — never
  replay it over server reads.
- **Writes:** flow through an IndexedDB outbox (`src/lib/sync/outbox.ts`) → either the
  per-project WebSocket reconciler (`ws-reconciler.ts` ↔ `sync-worker/src/project-do.ts`) or
  HTTP `POST /events` fallback (flushed by `src/hooks/useOutboxFlusher.ts`, idempotent UUIDv7
  ids). Typed emitters in `src/lib/sync/events-emit.ts`. All writes optimistic; a server ack /
  remote `event.applied` triggers `revalidate()`.
- **Live coordination (AD-1):** `useFocusLock` claims/renews/releases per-cell focus leases via
  the project DO; others see "X is editing." No CRDT/OT — the parent-chain rule resolves
  offline-divergent edits on reconcile.
- **Editor:** `TranslatedEditor` is plain TipTap (no Y.Doc binding); hydrates from
  `cell.translatedHtml`, debounces to idle, emits `target.cell.commit` chained on
  `targetEventId` and pinned to `sourceEventId` (AD-9 staleness pin).
- **Imports:** parsers in `src/lib/parsers/*` emit `TranslatableString[]`; `src/lib/import.ts`
  emits `file.create` + N `source.cell.create` events into the outbox. Source blobs go to R2.
- **Agent (AQU-AGENT):** `src/lib/agent/` is the in-app translation-agent harness (session
  store, run state, memory API, apply/undo). Agent writes land as **staged changesets** with a
  human approval gate — never direct commits. External agents use the Agent API/MCP surface
  (sync-worker `external/*`) with PAT credentials scoped org/project.
- **Other major subsystems:** comments (`src/lib/sync/comments-read.ts`, `useComments`),
  search (`src/lib/search/` dual-index + replace), DCS linked-project sync (`src/lib/dcs/`,
  Gitea catalog + delta import), audio/TTS stack (`src/lib/audio/`, Modal + Gemini/Inworld),
  export (`src/lib/export/`), rules/health/completion (`src/lib/rules|health|completion/`),
  local prefs (`src/lib/store/`, localStorage-backed).
- **React Compiler gotcha:** the compiler memoizes away version-only dependencies; when
  reading from a versioned store, wrap reads with `readAtVersion()`
  (`src/hooks/useActiveCellStore.ts`) so the version participates in the computation. Vitest
  runs with the compiler off, so tests won't catch violations.

## Code style

TypeScript, no `any`. ES6+ (`const`/`let`, arrow fns, async/await, `?.`/`??`). React 19 +
Tailwind v4 + shadcn/ui (`components.json`, primitives in `src/components/ui/`) + `@base-ui/react`;
icons are lucide. Use the `components.json` aliases (`@/components/ui`, `@/lib/utils`).
Target files under ~500 lines. See `AGENTS.md` for the (non-negotiable) testing rules.
When opening a PR, structure the title and body per `.github/pull_request_template.md`
(API-created PRs don't get GitHub's auto-fill — see AGENTS.md).
