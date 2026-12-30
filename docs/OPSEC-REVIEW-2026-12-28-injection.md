# Operational Security Review — 2026-12-28 (input validation & injection)

_Continues the standing series. Most recent entry: `docs/OPSEC-REVIEW-2026-12-28.md`
(OPS-66…OPS-67, auth & session management, merged as #2573 earlier today).
New findings continue the **OPS-n** series at **OPS-68**._

**Scope for this pass: input validation & injection attacks** — the Wednesday theme in
the rotating cycle (auth/session Mon, authz/access Tue, **injection Wed**, API/data
exposure Thu, infra Fri). The routine fired a second time today; the Monday slot had
already run this morning and reached `dev` at 11:10 UTC, so repeating it would have
re-read the same routes. The injection theme was last scoped by name on
**2026-09-23** (OPS-35/OPS-36) — three months and roughly 25 migrations ago — so this
pass re-reads that surface, concentrating on what landed since: the organization file
library, fonts and image, the knowledge base, published Bibles, courseware, and the
email-delivery tables.

One finding, fixed. Everything else the pass checked is recorded below with what was
actually verified.

Every finding is labelled **FACT** (verified against a file or a reproduced exploit at
this commit) or **JUDGMENT** (reasoned inference).

---

## OPS-68 — The organization file library served an upload as whatever content type its uploader declared, inline — **FIXED** [FACT on the behaviour, JUDGMENT on reachability]

`GET /api/v2/orgs/:orgId/files/:nodeId/content` (and its `/versions/:n/content`
sibling) in `auth-worker/src/routes/org-files.ts` answered with

```
Content-Type: <org_file_nodes.mime_type>
Content-Disposition: inline; filename="<name>"
```

`mime_type` is `File.type` off the multipart part, copied verbatim in
`readMultipartUpload` (`const mimeType = fileEntry.type || "application/octet-stream"`),
and the uploader sets it. There is no extension allow-list either —
`sanitizeOrgFileName` takes the leaf of the path, strips control characters and cuts at
200 bytes, and the library is deliberately a general one (IDML, USFM, docx, zip, PDF).
So an org member who can upload could store bytes of their choosing and have the worker
label them `text/html` and ask the browser to render them.

**Reproduced.** A file named `notes.txt` uploaded with `type: "text/html"` came back

```
status 200
Content-Type: text/html
Content-Disposition: inline; filename="notes.txt"
X-Content-Type-Options: nosniff
```

The `nosniff` is the baseline middleware in `auth-worker/src/index.ts` and does nothing
here: it stops the browser *guessing* a type, and this type was not guessed.

**This was not exploitable as it stood, and the reason is worth stating.** Both routes
sit behind `authMiddleware`, which reads an `Authorization: Bearer` header and nothing
else — no cookie. So the URL cannot be navigated to: not by a link, an `<img>`, an
`<iframe>`, or a lured click; all of those arrive without the header and get a 401. The
only caller in the repo is `fetchOrgFileContent` in
`src/components/org/files/org-files-api.ts`, which reads `res.arrayBuffer()`; nothing
in `src/`, `e2e/` or `src-tauri/` builds a blob URL or opens a window on this response,
and the one place the stored `mimeType` reaches a `new File(...)`
(`org-file-project-link.ts`) hands it to the importer, not to a renderer.
**[JUDGMENT: that is the state of the callers at this commit, not a property of the
route.]**

**So why fix it.** Because the thing making it safe is not what the route relies on.
Four other routes in these two workers serve stored upload bytes, and each one already
refuses this exact pair in its own words:

| Route | What it does |
|---|---|
| `auth-worker/src/routes/knowledge.ts` | `attachment` + nosniff, because "the bytes are user-uploaded (a PDF has a scripting model), so they must never render inline on the API origin. The SPA reads this as a blob, so forcing a download costs no UX." |
| …and its `KB_CONTENT_TYPE_BY_EXTENSION` | derives the type from the validated extension, because otherwise "a caller could … upload a .md/.txt file with Content-Type: text/html and get stored XSS served from the worker origin." |
| `sync-worker/src/cell-attachments.ts` | an allow-list re-checked **on read**, "so an object stored before this route existed … can never be served as active content"; only an allow-listed `image/*` is inline. |
| `auth-worker/src/routes/org-image.ts` | types the bytes from their first bytes, "never the declared type, so no SVG or HTML ever gets served from here", plus a `default-src 'none'; sandbox` CSP. |

`org-files.ts` followed none of them. One route against four is drift, and the layer
that happened to cover it — header-only auth on this particular path — is one
`window.open` or one shared download link away from being gone.

**Fix.** The rule now lives once, in `shared/served-upload-headers.ts`:

- `servedUploadContentType` — an **allow-list** of types that may be served as
  declared, everything else `application/octet-stream`. An allow-list rather than a
  deny-list of `text/html`: browsers render more markup types than anyone remembers
  (`image/svg+xml`, `application/xhtml+xml`, `text/xml`), so the unknown case has to be
  the safe one. A format a browser does not recognise already arrives with an empty
  type and lands on octet-stream by itself.
- `uploadAttachmentDisposition` — always `attachment`, with the name RFC 5987-encoded
  (knowledge.ts's form). This also fixes a smaller thing in passing: the old header
  replaced every non-ASCII byte of the name with `_`, so `Études.docx` downloaded as
  `_tudes.docx`.
- `servedUploadHeaders` — the three headers together, including a restated `nosniff` so
  a route that moves worker keeps it.

`org-files.ts`'s content handler spreads that in. The allow-list is applied **on read**,
cell-attachments' pattern, so a row already holding `text/html` from an upload before
today is covered with no migration and no backfill.

**What a user sees:** nothing. The bytes are unchanged, the status is unchanged, and
the SPA reads an `ArrayBuffer`, which a disposition header does not affect. Anyone who
curls the endpoint now gets a download instead of a render.

**Drift guard.** `scripts/upload-disposition-coverage.test.ts` — the same shape as
`scripts/rls-coverage.test.ts`. Every `Content-Disposition` any worker sets must be an
attachment or be listed in `INLINE_BY_DESIGN` with a reason; there is one entry
(cell-attachments' image-only inline, after its read-side allow-list). A stale entry
fails the test too, and so does a scan that stops matching — a guard that silently
finds nothing is the failure mode `rls-coverage.test.ts`'s own header argues against.

---

## Reviewed, no new finding

Each item was checked against the code at this commit, not assumed safe by category.

- **Content type echoed back from storage, everywhere else.** All four other routes
  above verified by reading them, plus `sync-worker/src/audio.ts`,
  `voice-convert.ts`, `term-pronunciation.ts`, `diarization.ts` and
  `transcription-examples-route.ts`, which all pass R2 metadata through
  `safeAudioContentType()` on read; `org-fonts.ts` serves `attachment` + nosniff;
  `external/artifacts-route.ts` carries a prior pass's `attachmentDisposition(row.name)`
  fix. `events/export-route.ts`'s `mimeType` comes from the export format table, not
  from input.
- **Raw SQL construction.** Every `${…}` inside a `prepare()` across
  `auth-worker/src/routes/` and the newest `sync-worker` routes is a `?`-repeated
  placeholder string paired with `.bind()`, a compile-time column list, a literal-union
  parameter, or a numeric constant (`ROLE.MAINTAINER`, `LIST_LIMIT`). The two
  `org-accounts.ts` interpolations build an *activity-log message*, bound as a
  parameter, not query text. Matches 09-23's conclusion; nothing new has drifted.
- **CSV / spreadsheet formula injection.** `neutralizeFormulaLeader`
  (`src/lib/export/exporters/csv-safety.ts`) is called by every delimited writer in the
  repo — `csv.ts`, `tsv.ts`, `metadata-csv.ts`, `as-heard/write.ts`, `progress-csv.ts`,
  `plan-csv.ts`, `terminology/csv.ts`, `org-access-data.ts`, and the i18n review script.
  `xlsx-write.ts` is not on that list and does not need to be: it writes every string
  as `t="inlineStr"` with `escapeXml`, never `<f>`, so a leading `=` is text.
- **HTML in outbound email.** `sync-worker/src/notification-email.ts` and
  `auth-worker/src/services/email.ts` escape every interpolated value —
  author and project names, thread topics, comment bodies, invite and org names,
  admin-report headings and bodies, and both sides of a link — through their
  `escapeHtml`, with a comment on each keeping the two copies in step.
- **The public published-Bible surface** (`sync-worker/src/published/`) returns JSON
  only; no route there emits HTML, and the whole mount is still behind a flag that
  `sync-worker/src/index.ts` documents as local-only.
- **The org image route**, read in full while comparing conventions: magic-byte
  sniffing with a fixed extension→type map, a UUID key matched against a regex that
  pins the extension to png/jpg/webp, the current key only, a `sandbox` CSP, and the
  size cap read through a counting stream. It is the strongest of the upload routes and
  the shape the others should be read against.
- **Path traversal in the new R2 keys.** `org-files`' key is
  `org-files/<orgId>/<nodeId>/v<n>/<safeName>`: `orgId` is `/^\d+$/`, `nodeId` is a
  server-generated id matched against the loaded node list, `v<n>` is a checked integer,
  and `sanitizeOrgFileName` takes the leaf after splitting on both separators. `org-fonts`
  and `org-images` key on a server-generated id.

## Reported, not changed

1. **`mime_type` is still stored as the uploader sent it.** The fix is on the read side
   on purpose — it covers the rows already there. The column remains a verbatim copy of
   request input, which is fine while every consumer treats it as a label (the DTO, the
   preview dialog's icon, and the `File` handed to the importer all do), and would stop
   being fine the moment one of them picks a renderer by it. Deriving it from the
   validated extension on write, knowledge.ts's approach, is the fuller fix and wants a
   backfill decision for existing rows.
2. **No content sniffing on the org file library.** `org-image.ts` checks the bytes;
   `org-files.ts` trusts the name. That is defensible for a library that deliberately
   accepts arbitrary publisher formats, but it means "this is a .docx" is never actually
   checked anywhere in the upload path.
3. **The RLS ledger's blanket reason is still unresolved and is still the largest open
   item on the data layer** (`scripts/rls-coverage.test.ts`, carried from 09-23 and
   09-28): 19 project-scoped tables were never granted to `app_runtime`, so the role
   the workers connect as cannot be `app_runtime`, so every policy written
   `TO app_runtime` may be inert in production. This pass did not touch it — it is a
   deployment question this repo cannot answer, as `db/postgres/RLS.md` § Deployment
   status says — but three months on, it deserves naming again rather than another
   citation.

---

## Risk assessment

| ID | Finding | Likelihood | Impact | Risk | State |
|---|---|---|---|---|---|
| OPS-68 | Upload served as its declared content type, inline | Low — no navigable path to the route today; needs an org member *and* a future caller that renders the response | High if reached — script on the identity-worker origin, behind the same host the SPA sends its bearer token to | **Medium** | Fixed |
| (1) | `mime_type` stored verbatim | Low | Low while every consumer treats it as a label | Low | Reported |
| (2) | No byte-level type check on org uploads | Medium | Low — the formats are arbitrary by design | Low | Reported |
| (3) | RLS policies possibly inert in production | Unknown | High | **Unknown — needs a person** | Carried, 3rd pass |

## Countermeasures applied in this change

- `shared/served-upload-headers.ts` — one statement of the rule for serving stored
  upload bytes, with the four routes it was distilled from named in its header.
- `auth-worker/src/routes/org-files.ts` — the content handler uses it; the allow-list is
  applied on read, so already-stored rows are covered.
- `scripts/upload-disposition-coverage.test.ts` — the drift guard, with a ledger that
  fails when it goes stale and a test that fails if the scan stops finding anything.
- `shared/served-upload-headers.test.ts` — the allow-list rejects every markup type this
  pass could name, *and* a structural assertion over the list itself, so a later entry
  cannot reopen the hole.

## Verification

- `auth-worker` → `npm test -- src/__tests__/org-files.test.ts`: 6 passed. With the
  route reverted, the two new assertions fail with
  `expected 'text/html' to be 'application/octet-stream'` and
  `expected 'inline; filename="Study-Guide.txt"' to be 'attachment; …'`, which is the
  reproduction above turned into a guard.
- root → `pnpm test shared/served-upload-headers.test.ts
  scripts/upload-disposition-coverage.test.ts`: 12 passed.
- `pnpm typecheck` and `pnpm lint` clean.
