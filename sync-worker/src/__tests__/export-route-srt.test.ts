// AQU-2645: an `.srt` file exports its translations — the target transcript in
// cue order, with the upload's own timings — instead of handing back the
// preserved English upload (`X-Export-Mode: raw-original`), which is what an
// Agent API / MCP `export_file` on a subtitle file used to return.
//
// Served as `text/plain; charset=utf-8` on purpose: MCP's inline export can
// only carry a `text/*` body, and the `application/octet-stream` it used to
// get is the error this issue was filed for.
//
// The AQU-2383 honesty rule carries over from the `.txt` branch — a rebuild
// renumbers cues and rewrites every timestamp to strict `HH:MM:SS,mmm`, so a
// target nobody has touched is served as the stored upload, byte for byte.

import { describe, it, expect } from "vitest"
import { handleExportSourceRequest } from "../events/export-route"
import { sourceObjectKey } from "../events/source-upload-route"
import { makeTestDb } from "./helpers/pg-test-db"
import { makeTestToken } from "./helpers/auth"

const SECRET = "export-srt-test-secret"

function makeStubBucket() {
  const store = new Map<string, ArrayBuffer>()
  return {
    async get(key: string) {
      const obj = store.get(key)
      if (!obj) return null
      return { arrayBuffer: async () => obj }
    },
    _seed(key: string, bytes: Uint8Array) {
      store.set(key, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    },
  }
}

/** The upload, as a real SubRip file: CRLF, and cue numbering of its own. */
const ORIGINAL =
  "1\r\n00:00:00,000 --> 00:00:01,500\r\nGod has a dream.\r\n\r\n" +
  "2\r\n00:00:01,500 --> 00:00:03,000\r\nIt is for you.\r\n\r\n" +
  "3\r\n00:00:03,000 --> 00:00:04,250\r\nListen.\r\n"

const responseBytes = async (res: Response): Promise<Uint8Array> =>
  new Uint8Array(await res.arrayBuffer())

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s)

interface CellSeed {
  cell_id: string
  side: "source" | "target"
  value: string
  anchor_cell_id?: string | null
  start_ms?: number | null
  end_ms?: number | null
  lane_id?: string
  target_lang?: string
  validated?: number
  hidden_at?: number | null
  metadata?: Record<string, unknown> | null
}

function cell(seed: CellSeed) {
  return {
    project_id: "p1",
    file_id: "f1",
    value_html: null,
    type: "cue",
    anchor_cell_id: null,
    canonical_ref: null,
    event_id: `ev-${seed.cell_id}-${seed.side}`,
    source_event_id: null,
    last_editor: "test",
    last_edit_at: 1700000000000,
    validated: 0,
    word_count: 1,
    content_hash: null,
    target_lang: "",
    ...(seed.side === "source" ? { lane_id: "srclane1" } : { lane_id: "deflane1" }),
    ...seed,
  }
}

// The three cues as the subtitle importer writes them: timings on the source
// row (a target commit never writes `start_ms`). Seeded out of document order
// so only the anchor chain and the clock can order them.
const SOURCE_CELLS = [
  cell({ cell_id: "c2", side: "source", value: "It is for you.", anchor_cell_id: "c1", start_ms: 1500, end_ms: 3000 }),
  cell({ cell_id: "c1", side: "source", value: "God has a dream.", start_ms: 0, end_ms: 1500 }),
  cell({ cell_id: "c3", side: "source", value: "Listen.", anchor_cell_id: "c2", start_ms: 3000, end_ms: 4250 }),
]

async function exportSrtFile(
  cells: ReturnType<typeof cell>[],
  query = "",
  original: string = ORIGINAL,
): Promise<Response> {
  const SNAPSHOTS = makeStubBucket()
  const key = sourceObjectKey({ R2_KEY_PREFIX: "" }, "p1", "f1", "srt")
  SNAPSHOTS._seed(key, new TextEncoder().encode(original))
  const { db } = await makeTestDb({
    projects: [{ id: "p1", name: "Test Project", created_by: 1 }],
    lanes: [
      { id: "srclane1", project_id: "p1", role: "source", name: "Source", legacy_tag: "" },
      { id: "deflane1", project_id: "p1", role: "target", name: "Spanish", legacy_tag: "" },
      { id: "arlane01", project_id: "p1", role: "target", name: "Arabic", legacy_tag: "ar" },
    ],
    files: [{ id: "f1", project_id: "p1", name: "TS_01_Gods_Dream_EN.srt", event_id: "ev1" }],
    file_source_blobs: [
      { file_id: "f1", project_id: "p1", format: "srt", raw_source: null, r2_key: key },
    ],
    cells,
  })
  const token = await makeTestToken(SECRET, { projectId: "p1", fileId: "f1", role: 600 })
  const res = await handleExportSourceRequest(
    new Request(`https://x/api/v1/projects/p1/files/f1/source${query}`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
    { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET, SNAPSHOTS } as any,
  )
  return res!
}

describe("GET /source — SRT round-trip (AQU-2645)", () => {
  it("substitutes the translation into every cue, keeping the original timings", async () => {
    const res = await exportSrtFile([
      ...SOURCE_CELLS,
      cell({ cell_id: "c1", side: "target", value: "Dios tiene un sueño." }),
      cell({ cell_id: "c2", side: "target", value: "Es para ti." }),
      cell({ cell_id: "c3", side: "target", value: "Escucha." }),
    ])

    expect(res.status).toBe(200)
    // No X-Export-Mode header at all — MCP reads that absence as "round-trip",
    // i.e. translations WERE substituted.
    expect(res.headers.get("X-Export-Mode")).toBeNull()
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8")
    expect(res.headers.get("Content-Disposition")).toBe(
      "attachment; filename=\"TS_01_Gods_Dream_EN.srt\"; " +
        "filename*=UTF-8''TS_01_Gods_Dream_EN.srt",
    )
    // The upload is CRLF, so the rebuild carries its envelope back (AQU-2383).
    expect(await res.text()).toBe(
      "1\r\n00:00:00,000 --> 00:00:01,500\r\nDios tiene un sueño.\r\n\r\n" +
        "2\r\n00:00:01,500 --> 00:00:03,000\r\nEs para ti.\r\n\r\n" +
        "3\r\n00:00:03,000 --> 00:00:04,250\r\nEscucha.\r\n",
    )
  })

  it("keeps the source cue where a cell is untranslated", async () => {
    const res = await exportSrtFile([
      ...SOURCE_CELLS,
      cell({ cell_id: "c1", side: "target", value: "Dios tiene un sueño." }),
    ])

    const body = await res.text()
    expect(body).toContain("Dios tiene un sueño.")
    expect(body).toContain("It is for you.")
    expect(body).toContain("Listen.")
  })

  it("exports the requested lane only, and leaves right-to-left text untouched", async () => {
    const arabic = "لله حلم"
    const res = await exportSrtFile(
      [
        ...SOURCE_CELLS,
        cell({ cell_id: "c1", side: "target", value: "Dios tiene un sueño." }),
        cell({ cell_id: "c1", side: "target", value: arabic, lane_id: "arlane01", target_lang: "ar" }),
      ],
      "?lane=ar",
    )

    const body = await res.text()
    expect(body).toContain(arabic)
    expect(body).not.toContain("Dios tiene un sueño.")
    // No bidi control characters added around the Arabic run.
    expect([...body].some((ch) => ch >= "‎" && ch <= "‏")).toBe(false)
  })

  it("puts cues in TIME order even when the anchor chain disagrees", async () => {
    // A retimed cue keeps its chain position while its clock moves (AQU-646).
    // A subtitle file out of time order is a broken file.
    const retimed = SOURCE_CELLS.map((c) =>
      c.cell_id === "c3" ? { ...c, start_ms: 500, end_ms: 900 } : c,
    )
    const res = await exportSrtFile([
      ...retimed,
      cell({ cell_id: "c1", side: "target", value: "uno" }),
      cell({ cell_id: "c2", side: "target", value: "dos" }),
      cell({ cell_id: "c3", side: "target", value: "tres" }),
    ])

    const body = await res.text()
    expect(body.replace(/\r\n/g, "\n")).toBe(
      "1\n00:00:00,000 --> 00:00:01,500\nuno\n\n" +
        "2\n00:00:00,500 --> 00:00:00,900\ntres\n\n" +
        "3\n00:00:01,500 --> 00:00:03,000\ndos\n",
    )
  })

  it("emits one cue spanning both timings for a cell merged at import", async () => {
    // Two of the upload's cues became one cell, so the cell's own start/end is
    // the span of both — one cue, 0 → 3000, and the file renumbers to 2 cues.
    const merged = [
      cell({ cell_id: "m1", side: "source", value: "God has a dream. It is for you.", start_ms: 0, end_ms: 3000 }),
      cell({ cell_id: "c3", side: "source", value: "Listen.", anchor_cell_id: "m1", start_ms: 3000, end_ms: 4250 }),
    ]
    const res = await exportSrtFile([
      ...merged,
      cell({ cell_id: "m1", side: "target", value: "Dios tiene un sueño. Es para ti." }),
    ])

    expect((await res.text()).replace(/\r\n/g, "\n")).toBe(
      "1\n00:00:00,000 --> 00:00:03,000\nDios tiene un sueño. Es para ti.\n\n" +
        "2\n00:00:03,000 --> 00:00:04,250\nListen.\n",
    )
  })

  it("leaves hidden cells out and renumbers the cues that remain", async () => {
    const res = await exportSrtFile([
      ...SOURCE_CELLS.map((c) => (c.cell_id === "c2" ? { ...c, hidden_at: 1700000000001 } : c)),
      cell({ cell_id: "c1", side: "target", value: "uno" }),
    ])

    expect((await res.text()).replace(/\r\n/g, "\n")).toBe(
      "1\n00:00:00,000 --> 00:00:01,500\nuno\n\n" +
        "2\n00:00:03,000 --> 00:00:04,250\nListen.\n",
    )
  })

  it("?validated=1 omits every cue that is not validated", async () => {
    const res = await exportSrtFile(
      [
        ...SOURCE_CELLS,
        cell({ cell_id: "c1", side: "target", value: "uno", validated: 1 }),
        cell({ cell_id: "c2", side: "target", value: "dos" }),
      ],
      "?validated=1",
    )

    expect((await res.text()).replace(/\r\n/g, "\n")).toBe(
      "1\n00:00:00,000 --> 00:00:01,500\nuno\n",
    )
  })

  it("skips a cell with no timings, as the in-app exporter does", async () => {
    const res = await exportSrtFile([
      ...SOURCE_CELLS,
      cell({ cell_id: "c4", side: "source", value: "A note with no cue.", anchor_cell_id: "c3" }),
      cell({ cell_id: "c1", side: "target", value: "uno" }),
    ])

    const body = await res.text()
    expect(body).not.toContain("A note with no cue.")
    expect(body.replace(/\r\n/g, "\n").trimEnd().split("\n\n")).toHaveLength(3)
  })

  it("keeps a blank cue a person added over a silence", async () => {
    const res = await exportSrtFile([
      ...SOURCE_CELLS,
      cell({ cell_id: "c1", side: "target", value: "uno" }),
      cell({
        cell_id: "u1",
        side: "target",
        value: "",
        start_ms: 4250,
        end_ms: 5000,
        metadata: { aquillaOrigin: { version: 1, kind: "user-insert" } },
      }),
    ])

    expect((await res.text()).replace(/\r\n/g, "\n")).toContain(
      "4\n00:00:04,250 --> 00:00:05,000\n",
    )
  })

  it("?mode=raw still returns the untouched upload", async () => {
    const res = await exportSrtFile(
      [...SOURCE_CELLS, cell({ cell_id: "c1", side: "target", value: "uno" })],
      "?mode=raw",
    )

    expect(res.headers.get("X-Export-Mode")).toBe("raw-original")
    expect(await responseBytes(res)).toEqual(utf8(ORIGINAL))
  })
})

describe("GET /source — an untouched .srt target is byte-identical (AQU-2383)", () => {
  it("returns the stored upload when no cue carries a translation", async () => {
    const res = await exportSrtFile(SOURCE_CELLS)

    expect(res.status).toBe(200)
    expect(res.headers.get("X-Export-Mode")).toBe("raw-original")
    // The upload's own cue numbering, spacing and CRLF survive untouched.
    expect(await responseBytes(res)).toEqual(utf8(ORIGINAL))
  })

  it("returns the stored upload when the file has no cells at all", async () => {
    const res = await exportSrtFile([])

    expect(res.headers.get("X-Export-Mode")).toBe("raw-original")
    expect(await responseBytes(res)).toEqual(utf8(ORIGINAL))
  })

  it("keeps an LF upload's line endings and byte-order mark on a rebuild", async () => {
    const lfWithBom =
      "﻿1\n00:00:00,000 --> 00:00:01,500\nGod has a dream.\n\n" +
      "2\n00:00:01,500 --> 00:00:03,000\nIt is for you.\n\n" +
      "3\n00:00:03,000 --> 00:00:04,250\nListen.\n"
    const res = await exportSrtFile(
      [...SOURCE_CELLS, cell({ cell_id: "c1", side: "target", value: "uno" })],
      "",
      lfWithBom,
    )

    expect(res.headers.get("X-Export-Mode")).toBeNull()
    expect(await responseBytes(res)).toEqual(
      utf8(
        "﻿1\n00:00:00,000 --> 00:00:01,500\nuno\n\n" +
          "2\n00:00:01,500 --> 00:00:03,000\nIt is for you.\n\n" +
          "3\n00:00:03,000 --> 00:00:04,250\nListen.\n",
      ),
    )
  })

  it("rebuilds when a cue was hidden even though nothing was translated", async () => {
    // A hidden cue means a cue of the upload is deliberately missing, which is
    // a real edit even with no words translated.
    const res = await exportSrtFile(
      SOURCE_CELLS.map((c) => (c.cell_id === "c2" ? { ...c, hidden_at: 1700000000001 } : c)),
    )

    expect(res.headers.get("X-Export-Mode")).toBeNull()
    expect((await res.text()).replace(/\r\n/g, "\n")).toBe(
      "1\n00:00:00,000 --> 00:00:01,500\nGod has a dream.\n\n" +
        "2\n00:00:03,000 --> 00:00:04,250\nListen.\n",
    )
  })
})
