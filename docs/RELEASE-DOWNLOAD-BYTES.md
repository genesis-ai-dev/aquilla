# Release download bytes

How much a release makes a returning browser fetch again, how it is measured, and what the
measurements have said so far. **AQU-2994.**

Tool: `scripts/release-download-bytes.mjs` (`pnpm check:download-bytes`).
CI: `.github/workflows/release-download-bytes.yml`.

## Why bytes, not build size

`dist/` is about 23 MB and that number barely moves. It is also not what anyone downloads.
Every asset URL is immutable and content-hashed, so:

- a file whose **bytes** are unchanged but whose **name** changed is a full re-download;
- a file that changed only because it **mentions** a renamed sibling is a full re-download too;
- a lazy route nobody visits is never downloaded at all, however large.

So the measurement compares two build trees file by file and reports what a tab that already
holds the first one has to fetch to run the second.

## The two kinds of number, never mixed

| Label | What it is | Trust |
| --- | --- | --- |
| `comparison: "exact"` — `full`, `incremental`, `entry` | byte-for-byte comparison of two trees, each file gzipped at level 9 | the number to act on |
| `referenceOnly` (`estimate: true`) | of the changed files, how many match a baseline file *after* hashed references inside them are normalized | diagnostic only |

The estimate is never subtracted from the exact figures, and **nothing is remapped**: no runtime
module remapping was introduced, and none should be without separate evidence. Normalizing a
reference cannot prove two chunks are interchangeable — a real edit can coincide with a renamed
import — so it only ever answers "how much of this churn looks like reference cascade".

Gzip at a fixed level 9 is a comparable proxy, not a prediction: the CDN serves brotli. Run-to-run
comparisons are the point.

## What CI reports and what it fails on

The workflow builds the same commit twice, varying only the baked-in build identity
(`DEPLOY_REF_NAME`, `WORKERS_CI_COMMIT_SHA` → `scripts/build-info.ts`), and reports: full
compressed bytes, incremental compressed bytes, reused file count, renamed-but-identical count,
removed count, entry size, and every changed URL.

It fails on exactly one thing — **a metadata-only rebuild that moves executable bytes**
(`--metadata-only`). `index.html` and `version.json` are allowed to differ; `.js`, `.mjs`, `.cjs`
and `.wasm` are not, and neither is anything else (CSS included). A missing or unreadable tree
fails the gate too: "nothing changed" measured against a baseline that was never there is not
evidence.

**There is no 1 MB limit.** A small edit downloading under 1 MB is a target to design toward, not
a correctness constraint, and this check never imposes one.

The report is written outside both build trees. A file inside `dist/` would ship, and
`scripts/desktop-dist-snapshot.mjs` would archive it (AQU-2985).

## The baseline lives outside the input tree

Tailwind v4 detects its own sources from the project tree. With git ignore rules in play `dist/`
is skipped, but in an exported source snapshot without them a baseline kept beside the sources
**is** scanned: build two picked up class names from build one's output and emitted 7,550 CSS
bytes nothing in `src/` asked for, so two identical inputs "differed". Moving the baseline outside
the input tree restored identical content across differing timestamps, branches and commits.

`assertBaselineOutsideInputTree()` refuses an inside-the-tree baseline rather than relying on the
workflow to keep remembering; CI parks the baseline in `$RUNNER_TEMP`.

## Measurements

### This harness, against `dev` at `a7ec0444` (19 December 2026)

Three production-mode `vite build` runs of the same commit, measured by this script. The
baseline was parked in a temp dir outside the checkout each time.

| Probe | Reused | Incremental gzip | Verdict |
| --- | --- | --- | --- |
| Two builds, **identical** metadata | 496 of 496 | **0 bytes**, 0 files | gate passes — the build is deterministic |
| Two builds, metadata differing in branch + sha | 335 of 496 | **2,844.7 KiB** across 161 files, of which 2,841.6 KiB in 159 scripts | gate **fails** |

In the second probe only `index.html` and `version.json` changed in place; the other 159 files
arrived as new URLs with 159 old ones removed, and **all 159 match a baseline file once hashed
references in them are normalized** (2,908,278 gzip bytes — estimate, nothing remapped).

Read together, those two rows say precisely one thing: the churn is not nondeterminism and not
code. It is build identity baked into a chunk, cascading through the hashed references of
everything that imports it. That is what **AQU-2993** fixes, and the gate on `dev` is expected to
stay red until PR #2445 lands — its first green run is the proof that the fix works. The numbers
also reproduce the earlier hand measurement (337 of 501 files reused, a 2,903,862-byte
reference-only estimate), so the harness and the manual probe agree.

### Earlier local probes, 18 December 2026 (AQU-2993/AQU-2994)

Whole-tree estimates of individually gzipped script bytes, not user traffic.

| Probe | Changed executable bytes |
| --- | --- |
| Rebuild with new metadata only, **with AQU-2993 applied** | **0** JavaScript bytes; `index.html` + `version.json` ≈ 3,442 gzip bytes, 500 of 502 files reused |
| Edit one editor test identifier | 2,902,877 |
| Edit one French string | 3,637,331 |

An earlier exact comparison of two production exports reused 337 of 501 files, leaving 2,918,530
individually gzipped bytes before inventory and protocol costs; an estimated 2,903,862 of those
matched only after hashed references were normalized (diagnostic — no remapping applied). A
separate local reconstruction with a throwaway signing key reproduced every target file: 164
missing compressed objects plus 111,741 bytes of signed inventory came to 3,030,271 bytes,
excluding the channel manifest and transport overhead.

Read together: once AQU-2993 lands, metadata churn is solved, and what remains is
**chunk-boundary cascade** — one edit in a shared graph renames a large share of the tree.

## Deferred, and the evidence a change needs first

Not done here, deliberately:

- **No chunk-boundary changes.** `vite.config.ts`'s `manualChunks` splits vendor groups
  (react, tiptap, yjs, lucide, …) by module id. Re-cutting those boundaries to shrink cascade is
  plausible and unproven. Compare any candidate against *both* probes above — the editor-identifier
  edit and the French-string edit — because a boundary that helps one can hurt the other.
- **No runtime module remapping.** The reference-only estimate suggests how much cascade is pure
  renaming; it is not a licence to rewrite asset references at runtime, and production assets are
  never rewritten.
- **Preserve what already works**: lazy routes, modulepreload, fonts, workers and offline startup.
  The entry is measured apart from the tree behind it (`entry` in the report) precisely so "keep the
  entry small" stays checkable while features stay lazy.
