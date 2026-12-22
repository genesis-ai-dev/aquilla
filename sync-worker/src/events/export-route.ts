// GET /api/v1/projects/:projectId/files/:fileId/source
// GET /api/v1/projects/:projectId/files/:fileId/preview-source
//
// Reconstructs the source file (USFM, plain text, SRT) by:
//   1. Reading the imported raw bytes from `file_source_blobs`
//   2. Reading the file's target-side cells (current translations)
//   3. Running the lossless serializer to substitute each verse's text
//
// Returns text/plain with a content-disposition that suggests the original
// file name. The translator's in-progress state is what gets exported —
// empty cells fall back to the source verse so the file stays valid USFM.
//
// `?mode=raw` skips the parse/serialize overlay and returns the stored
// original upload verbatim (X-Export-Mode: raw-original). Only USFM, plain
// text and SRT need the branch — binary sidecar formats and unserialized
// formats already return their stored bytes as-is.
//
// `?chapter=N` (AQU-2561, USFM only) returns the book's front matter followed
// by that one chapter instead of the whole file — see `lib/usfm-chapter.ts`.
// Every other format ignores it, and so does `?mode=raw`: the original upload
// is the original upload. The external Agent API route builds its own query
// string and never forwards this parameter.
//
// Auth: sync-token JWT scoped to projectId; role floor = max(MAINTAINER, org
// exportMinRole setting). Default org floor = MAINTAINER (600) per spec Q32.
// Org owners can RAISE the floor (e.g., OWNER only) or LOWER it (e.g.,
// CONTRIBUTOR) via org settings — see AQU-253. Current behavior (maintainer)
// is preserved when no exportMinRole is set.
//
// AQU-2930: `…/preview-source` is the SAME bytes for an on-screen preview, and
// is NOT an export — it is gated by read access to the file in the requested
// lane (preview-access.ts) instead of by the export floor, so everyone who can
// open the file in the editor can see what it looks like. It serves no
// deliverable the plain route would not, refuses `?inject=1`, and the export
// floor on `…/source` — Export, Download original, the originals bundle and
// the Agent API's export, which builds that path itself — is untouched.
//
// Returns null if the URL doesn't match (chainable in the fetch dispatcher).

import { attachmentDisposition } from "./content-disposition"
import { verifyTokenForProject } from "../auth"
import { canReadRequestedLane, visibleLanesForRead } from "./lane-read-wall"
import { withCors } from "../cors"
import { ROLE } from "./role-policy"
import { resolveExportFloor } from "./export-floor"
import { previewReadRefusal } from "./preview-access"
import { parseUsfmLossless } from "../lib/usfm-lossless"
import { countLossyVersesWithLayout, serializeUsfmWithLayout } from "../../../db/shared/usfm-layout"
import { findUsfmChapter, serializeUsfmChapter } from "../lib/usfm-chapter"
import { buildUsfmExportPlan } from "./usfm-export-plan"
import { buildPlainTextExport } from "./plaintext-export"
import { buildSrtExport } from "./subtitle-export"
import { buildDocxExport, buildIdmlExport } from "./package-export"
import { readOriginalSourceBytes } from "./original-source"
import { detectTextFidelity } from "../../../src/lib/export/text-fidelity"

export interface ExportRouteEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  /** AQU-730: "1" or "true" turns the lane read wall on. */
  LANE_READ_WALL?: string
  SNAPSHOTS: R2Bucket
}

const PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/files\/([^/]+)\/(source|preview-source)$/

export async function handleExportSourceRequest(
  request: Request,
  env: ExportRouteEnv,
): Promise<Response | null> {
  const url = new URL(request.url)
  const match = PATH_RE.exec(url.pathname)
  if (!match) return null
  if (request.method !== "GET") {
    return withCors(new Response("method not allowed", { status: 405 }), request)
  }
  if (!env.SYNC_SECRET_KEY) {
    return withCors(new Response("SYNC_SECRET_KEY not configured", { status: 500 }), request)
  }
  if (!env.AQUILLA_PG) {
    return withCors(new Response("AQUILLA_PG binding not configured", { status: 500 }), request)
  }
  const projectId = decodeURIComponent(match[1])
  const fileId = decodeURIComponent(match[2])
  // AQU-2930: the on-screen preview's read path. Same bytes, read-access gate.
  const previewMode = match[3] === "preview-source"
  // AQU-538: exports are lane-specific. An omitted lane preserves the legacy
  // single-target contract by selecting the default lane (`target_lang = ''`).
  const lane = url.searchParams.get("lane") ?? ""
  // ?mode=raw — return the byte-exact original upload, no translation overlay.
  const rawMode = url.searchParams.get("mode") === "raw"
  // AQU-1148: ?validated=1 — overlay ONLY translations that meet the project's
  // validation threshold. Unvalidated drafts keep the client's original words
  // rather than shipping as approved text. Absent/0 preserves today's contract.
  const validatedOnly = url.searchParams.get("validated") === "1"
  // AQU-2561: ?chapter=N — one chapter of a USFM file. Read here, refused
  // below only where it means something, so a caller that sends it for another
  // format gets that format's whole file rather than an error.
  const chapterParam = url.searchParams.get("chapter")
  // ?inject=1 — run server-side translation injection for DOCX/IDML (used by
  // external Agent API and server-side cloud folder write-back). Omitted keeps
  // `X-Export-Mode: raw-sidecar` so SPA callers can inject client-side.
  const inject = url.searchParams.get("inject") === "1"
  const db = env.AQUILLA_PG

  const authHeader = request.headers.get("Authorization") ?? ""
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null
  const auth = await verifyTokenForProject(token, projectId, env.SYNC_SECRET_KEY)
  if (!auth.ok) {
    return withCors(new Response(auth.reason, { status: auth.status }), request)
  }
  if (previewMode) {
    // AQU-2930: a preview is a read, not an export. Read access to the file in
    // this lane decides it; the export floor says nothing here. Server-side
    // injection belongs to the export path only — the preview injects in the
    // browser, so a preview asking for it is a caller mistake, not a format.
    if (inject) {
      return withCors(new Response("inject is not available on the preview path", { status: 400 }), request)
    }
    const refusal = await previewReadRefusal({
      db,
      laneReadWall: env.LANE_READ_WALL,
      claims: auth.claims,
      projectId,
      fileId,
      lane,
    })
    if (refusal) {
      return withCors(new Response(refusal.reason, { status: refusal.status }), request)
    }
  } else {
    // AQU-253: resolve the org-level export floor. Default = MAINTAINER (600).
    // The org may raise it (e.g., OWNER) or lower it (e.g., CONTRIBUTOR).
    const exportFloor = await resolveExportFloor(db, projectId)
    if (auth.claims.role < exportFloor) {
      const floorName = exportFloor === ROLE.MAINTAINER ? "maintainer" : `role level ${exportFloor}`
      return withCors(
        new Response(`${floorName} role required to export`, { status: 403 }),
        request,
      )
    }

    // AQU-730 read wall: an org may lower the export floor below Maintainer, and
    // the export overlays `lane`'s translation, which is the caller's choice.
    if (!rawMode && !(await canReadRequestedLane(db, projectId, visibleLanesForRead(env.LANE_READ_WALL, auth.claims), lane))) {
      return withCors(new Response("lane not readable", { status: 403 }), request)
    }
  }

  const blob = await db
    .prepare(
      `SELECT format, raw_source, r2_key FROM file_source_blobs
        WHERE file_id = ? AND project_id = ?`,
    )
    .bind(fileId, projectId)
    .first<{ format: string; raw_source: string | null; r2_key: string | null }>()
  if (!blob) {
    return withCors(
      new Response(
        "no source blob recorded for this file — re-import to enable export",
        { status: 404 },
      ),
      request,
    )
  }

  // File name for the download
  const fileMeta = await db
    .prepare(`SELECT name FROM files WHERE id = ? AND project_id = ?`)
    .bind(fileId, projectId)
    .first<{ name: string }>()
  const fileName = fileMeta?.name || `${fileId}.sfm`

  if (blob.format === "docx" || blob.format === "pptx" || blob.format === "idml") {
    // AQU-233: For binary zip-of-XML formats (DOCX/PPTX/IDML) the server
    // serves the raw side-car bytes as-is (base64-decoded back to binary). The
    // client is responsible for XML-injection of translations using JSZip —
    // the worker lacks a ZIP reader library and adding jszip would be a new
    // heavy dependency (flagged per HARD LIMITS). The raw bytes are sufficient
    // for a client-side "open in Word with structure intact" export.
    //
    // SWARM-TODO(AQU-233-server-inject): if a future wave adds jszip to the
    // sync-worker (or implements a DecompressionStream-based ZIP reader), the
    // client-side injection path can be replaced by a lossless server-side
    // serializer that mirrors serializeUsfmLossless.
    const mimeType = blob.format === "docx"
      ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      : blob.format === "pptx"
        ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        : "application/vnd.adobe.indesign-idml-package"
    const ext = `.${blob.format}`
    const downloadName = fileName.endsWith(ext) ? fileName : `${fileName}${ext}`

    // Resolve binary bytes: prefer R2 (r2_key), fall back to legacy base64 raw_source.
    let binary: Uint8Array
    if (blob.r2_key) {
      const obj = await env.SNAPSHOTS.get(blob.r2_key)
      if (!obj) {
        return withCors(
          new Response("source bytes missing from storage — re-import", { status: 404 }),
          request,
        )
      }
      binary = new Uint8Array(await obj.arrayBuffer())
    } else if (blob.raw_source) {
      // Legacy path: base64-encoded bytes stored inline in file_source_blobs.
      try {
        const cleaned = blob.raw_source.replace(/\s/g, "")
        const b64 = atob(cleaned)
        binary = new Uint8Array(b64.length)
        for (let i = 0; i < b64.length; i++) binary[i] = b64.charCodeAt(i)
      } catch {
        return withCors(
          new Response("side-car bytes corrupted — re-import to restore", { status: 500 }),
          request,
        )
      }
    } else {
      return withCors(
        new Response("no source bytes recorded — re-import to enable export", { status: 404 }),
        request,
      )
    }

    if (inject && !rawMode && (blob.format === "docx" || blob.format === "idml")) {
      try {
        const out = blob.format === "docx"
          ? await buildDocxExport(db, env.SNAPSHOTS, projectId, fileId, lane, binary, { validatedOnly })
          : await buildIdmlExport(db, env.SNAPSHOTS, projectId, fileId, lane, binary, { validatedOnly })
        return withCors(
          new Response(out.bytes, {
            status: 200,
            headers: {
              "Content-Type": mimeType,
              "Content-Disposition": attachmentDisposition(downloadName),
              "X-Export-Mode": out.untouched ? "raw-sidecar" : "server-injected",
            },
          }),
          request,
        )
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return withCors(new Response(message, { status: 422 }), request)
      }
    }

    return withCors(
      new Response(binary, {
        status: 200,
        headers: {
          "Content-Type": mimeType,
          "Content-Disposition": attachmentDisposition(downloadName),
          // Signal to client: this is a raw side-car, not injection-substituted.
          // The client should perform its own XML injection using the cells it holds.
          "X-Export-Mode": "raw-sidecar",
        },
      }),
      request,
    )
  }

  if (blob.format === "custom-original") {
    if (blob.r2_key) {
      const object = await env.SNAPSHOTS.get(blob.r2_key)
      if (!object) return withCors(new Response("original source bytes are missing", { status: 404 }), request)
      return withCors(new Response(await object.arrayBuffer(), {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": attachmentDisposition(fileName),
          "X-Export-Mode": "raw-original",
        },
      }), request)
    }
    if (blob.raw_source == null) return withCors(new Response("original source text is missing", { status: 404 }), request)
    return withCors(
      new Response(blob.raw_source, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": attachmentDisposition(fileName),
          // The exact original is recoverable, but translated cells have not
          // been injected. The import manifest reports content-only fidelity.
          "X-Export-Mode": "raw-original",
        },
      }),
      request,
    )
  }

  // AQU-1472: plain text has a target serializer — the same paragraph rules as
  // the in-app export, built from the projection. `?mode=raw` skips it and
  // falls through to the stored upload below, which is what the project
  // export's "source documents" folder asks for.
  //
  // AQU-2383: the serializer rebuilds the file from cells, so it returns the
  // parser's normalized form — segments rejoined by the paragraph rules, LF
  // terminators, no byte-order mark. That is the right answer for a target
  // somebody has translated and the WRONG answer for one nobody has touched,
  // where the only honest export is the upload itself. So resolve the stored
  // blob first and let it decide:
  //
  //   - the rebuild says nothing the upload does not (no translation went in
  //     and no cell was hidden or filtered out) → return the stored bytes
  //     verbatim (`raw-original`), which is byte-identical by construction;
  //   - otherwise → rebuild, but put the source's mark and line terminator
  //     back around the new text.
  //
  // A file with no stored blob (imported before blobs were kept, or swept)
  // keeps the old behavior rather than failing: a normalized export beats no
  // export at all.
  if (blob.format === "txt" && !rawMode) {
    const stored = await readOriginalSourceBytes(blob, env.SNAPSHOTS)
    // `ignoreBOM: true` KEEPS the mark in the decoded string (the flag name
    // reads backwards): the default strips it, which would hide the very thing
    // the envelope detection is looking for. `fatal: false` is the default,
    // spelled out because workers-types declares both fields required.
    const storedText = stored.ok
      ? new TextDecoder("utf-8", { ignoreBOM: true, fatal: false }).decode(stored.bytes)
      : null
    const { body, untouched } = await buildPlainTextExport(
      db,
      projectId,
      fileId,
      lane,
      {
        validatedOnly,
        ...(storedText != null ? { fidelity: detectTextFidelity(storedText) } : {}),
      },
      env.SNAPSHOTS,
    )
    if (untouched && stored.ok) {
      return withCors(
        new Response(stored.bytes, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": attachmentDisposition(fileName),
            "X-Export-Mode": "raw-original",
          },
        }),
        request,
      )
    }
    return withCors(
      new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": attachmentDisposition(fileName),
        },
      }),
      request,
    )
  }

  // AQU-2645: SRT has a target serializer — the same cue rules as the in-app
  // export, built from the projection. Before it, every subtitle file came
  // back as the preserved upload (`raw-original`), so the one thing a
  // subtitle partner needs from the Agent API — the target transcript with
  // the original cue timings — could not be produced at all.
  //
  // Same honesty rule as the `.txt` branch above (AQU-2383): the rebuild
  // renumbers cues and rewrites every timestamp to strict `HH:MM:SS,mmm`, so
  // a target nobody has touched is served as the stored upload instead, and a
  // rebuild carries the upload's byte-order mark and line terminator.
  //
  // `?mode=raw` skips the rebuild and falls through to the stored upload
  // below, which is what the project export's "source documents" folder asks
  // for. VTT deliberately does NOT come through here: its in-app exporter
  // reconstructs `<v Speaker>` voice tags from the project's cast assignments
  // and TTS settings, which this route does not read, so a server-side VTT
  // would silently drop speaker labels the upload carried. It keeps returning
  // the preserved original until that serializer exists.
  if (blob.format === "srt" && !rawMode) {
    const stored = await readOriginalSourceBytes(blob, env.SNAPSHOTS)
    // `ignoreBOM: true` KEEPS the mark in the decoded string (the flag name
    // reads backwards), which is the very thing the envelope detection looks
    // for. See the note on the `.txt` branch above.
    const storedText = stored.ok
      ? new TextDecoder("utf-8", { ignoreBOM: true, fatal: false }).decode(stored.bytes)
      : null
    const { body, untouched } = await buildSrtExport(db, projectId, fileId, lane, {
      validatedOnly,
      ...(storedText != null ? { fidelity: detectTextFidelity(storedText) } : {}),
    }, env.SNAPSHOTS)
    if (untouched && stored.ok) {
      return withCors(
        new Response(stored.bytes, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": attachmentDisposition(fileName),
            "X-Export-Mode": "raw-original",
          },
        }),
        request,
      )
    }
    return withCors(
      new Response(body, {
        status: 200,
        headers: {
          // text/plain, not application/x-subrip: an SRT is text, and the MCP
          // `export_file` tool can only carry a `text/*` body inline — a
          // subtitle format served under an application type is exactly the
          // failure AQU-2645 was filed for.
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": attachmentDisposition(fileName),
        },
      }),
      request,
    )
  }

  // Formats without a verified target serializer still retain their exact
  // source artifact. Returning it explicitly as raw-original is honest about
  // fidelity while ensuring VTT/SRT/XLIFF/TMX/CSV/TSV/document sources are
  // never discarded during normalization.
  if (blob.format !== "usfm" && blob.r2_key) {
    const object = await env.SNAPSHOTS.get(blob.r2_key)
    if (!object) return withCors(new Response("original source bytes are missing", { status: 404 }), request)
    return withCors(new Response(await object.arrayBuffer(), {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": attachmentDisposition(fileName),
        "X-Export-Mode": "raw-original",
      },
    }), request)
  }

  if (blob.format !== "usfm") {
    return withCors(
      new Response(`export not yet supported for format "${blob.format}"`, { status: 501 }),
      request,
    )
  }

  const downloadName = fileName.toLowerCase().endsWith(".sfm")
    ? fileName
    : fileName.toLowerCase().endsWith(".usfm")
      ? fileName
      : `${fileName}.SFM`

  // Refused before any cell is read: a malformed chapter must never fall
  // through to the whole file, which would hand somebody who asked for one
  // chapter a whole book under a one-chapter filename.
  const wantsChapter = chapterParam !== null && !rawMode
  if (wantsChapter && !/^\d{1,3}$/.test(chapterParam)) {
    return withCors(new Response("chapter must be a chapter number", { status: 400 }), request)
  }

  if (rawMode) {
    // Byte-exact original upload: resolve the stored bytes (inline column or
    // R2, same precedence as the injected path below) and return them
    // verbatim — no parse, no serialize, no cells read.
    let body: string | ArrayBuffer | null = blob.raw_source || null
    if (body == null && blob.r2_key) {
      const object = await env.SNAPSHOTS.get(blob.r2_key)
      if (!object) {
        return withCors(
          new Response("source bytes missing from storage — re-import", { status: 404 }),
          request,
        )
      }
      body = await object.arrayBuffer()
    }
    if (body == null) {
      return withCors(
        new Response("no source text recorded — re-import to enable export", { status: 404 }),
        request,
      )
    }
    return withCors(
      new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": attachmentDisposition(downloadName),
          "X-Export-Mode": "raw-original",
        },
      }),
      request,
    )
  }

  // Translations, plus what the editor did to the file's structure: content
  // added under a verse, and verses removed outright. AQU-1068 moved all three
  // into one shared builder because export-bundle-route.ts (since removed) carried a
  // character-for-character copy of the translations query with nothing
  // enforcing the duplication.
  const { overrides, edits } = await buildUsfmExportPlan(db, projectId, fileId, lane, { validatedOnly }, env.SNAPSHOTS)

  // Safe re-imports intentionally move the immutable original to R2 and
  // atomically repoint file_source_blobs. Resolve either storage generation so
  // round-trip export keeps working after a reconcile.
  let rawSource = blob.raw_source
  if (!rawSource && blob.r2_key) {
    const object = await env.SNAPSHOTS.get(blob.r2_key)
    if (!object) {
      return withCors(
        new Response("source bytes missing from storage — re-import", { status: 404 }),
        request,
      )
    }
    rawSource = new TextDecoder().decode(await object.arrayBuffer())
  }
  if (!rawSource) {
    return withCors(
      new Response("no source text recorded — re-import to enable export", { status: 404 }),
      request,
    )
  }
  const doc = parseUsfmLossless(rawSource)
  let lossyVerseCount: number
  let out: string
  if (wantsChapter) {
    const chapter = Number(chapterParam)
    const range = findUsfmChapter(rawSource, chapter)
    if (!range) {
      return withCors(
        new Response(`chapter ${chapter} is not in this file`, { status: 404 }),
        request,
      )
    }
    const sliced = serializeUsfmChapter(doc, range, overrides, edits)
    out = sliced.text
    lossyVerseCount = sliced.lossyVerseCount
  } else {
    // AQU-2559: the layout serializer, shared with the SPA's live export
    // preview. A translated verse keeps the paragraph lines after it.
    lossyVerseCount = countLossyVersesWithLayout(doc, overrides)
    out = serializeUsfmWithLayout(doc, overrides, edits)
  }

  return withCors(
    new Response(out, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": attachmentDisposition(downloadName),
        // AQU-276: number of translated verses whose original span contained
        // intra-verse markers (footnotes, poetry, character markers) that the
        // plain-text substitution dropped. 0 = clean round-trip. The client
        // reads this to surface a per-export warning in ExportDialog.
        "X-Usfm-Lossy-Verse-Count": String(lossyVerseCount),
      },
    }),
    request,
  )
}

// resolveExportFloor is in ./export-floor.ts (shared with originals-bundle-route.ts).
// Imported above — see AQU-253 note in that module for behavior and caveats.
