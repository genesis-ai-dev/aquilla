// Upload-disposition drift guard (OPSEC review 2026-12-28, OPS-68).
//
// WHY THIS EXISTS. Bytes a user uploaded must not render on a worker origin:
// `auth-worker/src/routes/knowledge.ts`, `sync-worker/src/cell-attachments.ts`
// and `auth-worker/src/routes/org-image.ts` each say so in their own words, and
// `shared/served-upload-headers.ts` now holds the rule once. Nothing checked
// that a *new* route followed it, and for a year one did not:
// `auth-worker/src/routes/org-files.ts` served the uploader's own `File.type`
// with `Content-Disposition: inline`, which is the pair knowledge.ts's comment
// describes as stored XSS. A convention nobody measures is a convention the
// next route will miss, so this test measures it.
//
// Every `Content-Disposition` a worker sets must be an attachment, or be listed
// in INLINE_BY_DESIGN with a reason. A stale ledger entry fails too: an entry
// kept for a line that has changed would hide exactly the drift it was written
// to surface.
//
// This guards the disposition only. Whether the content type beside it is
// allow-listed is `shared/served-upload-headers.test.ts`'s job, and whether a
// route reaches for the helper at all is a review question — a route can still
// hand-roll safe headers, and three of them do.

import { describe, expect, it } from "vitest"
import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

const repoRoot = path.resolve(import.meta.dirname, "..")

/** Worker source trees — the code that answers a browser from a worker origin. */
const WORKER_DIRS = [
  "auth-worker/src",
  "sync-worker/src",
  "agent-worker/src",
  "worker",
]

/**
 * Dispositions that are deliberately not `attachment`, and why. Adding an entry
 * is a decision to render someone's upload inline on a worker origin; it needs
 * the same kind of reasoning the entry below carries.
 */
const INLINE_BY_DESIGN: Record<string, string> = {
  // The value is `contentType.startsWith("image/") ? "inline" : "attachment"`,
  // decided *after* the stored type has been forced onto
  // ALLOWED_ATTACHMENT_CONTENT_TYPES on read — so "inline" is reachable only
  // for an allow-listed image type, never for markup, and the route's own
  // comment explains why a PDF is pushed to attachment even though it is
  // allow-listed.
  "sync-worker/src/cell-attachments.ts:disposition":
    "image-only inline, after the read-side content-type allow-list",
}

const HEADER_LINE = /['"]Content-Disposition['"]\s*:\s*(.+?),?\s*$/

function sourceFiles(dir: string): string[] {
  const abs = path.join(repoRoot, dir)
  const out: string[] = []
  const walk = (current: string) => {
    for (const entry of readdirSync(current)) {
      const full = path.join(current, entry)
      if (statSync(full).isDirectory()) {
        if (entry === "node_modules" || entry === "__tests__" || entry === "dist") continue
        walk(full)
        continue
      }
      if (!entry.endsWith(".ts") || entry.endsWith(".test.ts") || entry.endsWith(".d.ts")) continue
      out.push(full)
    }
  }
  walk(abs)
  return out
}

interface Disposition {
  /** Repo-relative file path. */
  file: string
  line: number
  /** The value expression, verbatim. */
  value: string
}

const dispositions: Disposition[] = []
for (const dir of WORKER_DIRS) {
  for (const file of sourceFiles(dir)) {
    const rel = path.relative(repoRoot, file)
    readFileSync(file, "utf8").split("\n").forEach((text, i) => {
      const match = HEADER_LINE.exec(text)
      if (match) dispositions.push({ file: rel, line: i + 1, value: match[1]!.trim() })
    })
  }
}

const ledgerKey = (d: Disposition) => `${d.file}:${d.value}`

describe("upload disposition coverage", () => {
  it("finds the dispositions to check at all (the scan itself can rot)", () => {
    // A regex that stops matching would make every assertion below vacuous.
    expect(dispositions.length).toBeGreaterThanOrEqual(15)
    expect(new Set(dispositions.map((d) => d.file)).size).toBeGreaterThanOrEqual(5)
  })

  it("serves every upload as an attachment, or records why not", () => {
    const unexplained = dispositions
      .filter((d) => !/attachment/i.test(d.value))
      .filter((d) => !(ledgerKey(d) in INLINE_BY_DESIGN))
      .map((d) => `${d.file}:${d.line} → ${d.value}`)
    expect(
      unexplained,
      "user-uploaded bytes must not render on a worker origin: use " +
        "servedUploadHeaders() from shared/served-upload-headers.ts, or add an " +
        "INLINE_BY_DESIGN entry in this file with the reason",
    ).toEqual([])
  })

  it("keeps no ledger entry for a line that has changed", () => {
    const live = new Set(dispositions.map(ledgerKey))
    const stale = Object.keys(INLINE_BY_DESIGN).filter((key) => !live.has(key))
    expect(
      stale,
      "an INLINE_BY_DESIGN entry no longer matches any disposition — drop it, " +
        "or re-read the line it was written for",
    ).toEqual([])
  })
})
