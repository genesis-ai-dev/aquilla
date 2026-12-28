# 0024 — Build identity rides the served document; a content digest decides what is new

*Decided 2026-12-19 (AQU-2993).*

## Context

Two facts about a release were answered by the same value, the commit sha, and
both answers were wrong.

The sha was `define`-substituted into the bundle by `vite.config.ts`. A chunk
that mentions it therefore changes bytes whenever the commit changes, which
changes that chunk's content hash, which changes the filename its importers
reference, and the rename cascades through the import graph. Release 18.07 to
18.08 rewrote 161 files with no functional change in any of them — every open
tab re-downloading a build it already had.

The same sha was also what `useUpdateCheck` compared against `/version.json` to
decide whether to raise the "new version" indicator. A commit always differs, so
a release that changed nothing executable still interrupted every translator.

And the identity a tab *reports* has to be the identity of the build it is
*running*. `/version.json` is re-fetched every minute and starts describing the
next release the moment it is deployed, so it can never be that answer.

## Decision

**Build identity belongs to the document a tab was served, and "is this a new
build?" is answered by a digest over the output, not by the commit.**

- `vite.config.ts` defines `__APP_VERSION__` and nothing else about the build.
  `branch`, `sha` and `builtAt` are stamped into `index.html` as the
  `aq-build-*` meta tags (`scripts/content-digest.ts::renderBuildIdentityMeta`),
  never substituted into a chunk. Adding a `define` for a per-release value
  reintroduces the cascade.
- The running build is read from that document, once, and pinned:
  `src/lib/build-identity.ts::servedBuildIdentity`. Nothing displaying the
  running build may read `/version.json`.
- `version.json` carries `contentHash` alongside `sha`, `branch` and `builtAt`:
  a sha-256 over one line per emitted file, `<path> <sha-256 of its bytes>`,
  sorted by path (`scripts/content-digest.ts::computeContentDigest`). Paths are
  relative to the output directory, so where it was built does not change it.
- `index.html` is digested with the `aq-build-*` values blanked
  (`scripts/content-digest.ts::normalizeIndexHtml`), which is what lets the
  digest cover the document it is itself stamped into. `version.json` is
  excluded outright — it is metadata about the release, not content of it.
- `src/hooks/useUpdateCheck.ts::isNewBuildPublished` compares digests when the
  running document and `version.json` both carry a valid one, and falls back to
  the old sha comparison otherwise. Prompting too often is the safe failure;
  never prompting is not.

## Consequences

- `sha`, `branch` and `builtAt` stay in `version.json` unchanged, so every
  reader that only knows about `sha` — `scripts/tag-release.sh`,
  `scripts/adversarial-tests.ts`, `smart-tests/adversarial/state.ts` — keeps
  working with no coordination.
- A metadata-only release still rewrites `index.html` and `version.json`. Both
  are revalidated on every load and neither is executable, so the digest is
  identical and no asset is transferred.
- A build that fails to stamp the digest leaves the literal placeholder in the
  document. `parseContentHash` rejects it, which degrades to the sha comparison
  rather than to silence.
- Anything wanting the running build in a unit test has to stamp a document;
  there is no global to set any more
  (`src/lib/build-identity.ts::__resetServedBuildIdentityForTests`).

## Not covered yet

- The digest is computed from the output on disk after the bundle is written. It
  says two builds are the same; it does not say *which* files a real change
  touched, or how many bytes a client would actually transfer. That measurement,
  and the CI report over it, is AQU-2994.
- The desktop hot-bundle update channel picks its payload by release version,
  not by this digest (`docs/superpowers/specs/2026-11-05-desktop-hot-bundle.md`).
- Nothing yet fails a build whose digest moved when only metadata changed; the
  guarantee is held by `scripts/content-digest.test.ts`, not by a release gate.
