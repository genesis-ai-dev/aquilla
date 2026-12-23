// Tests for the cell-audio event grammar: projection SQL/bindings for
// cell.audio.attach / .select / .remove, and the per-file read route's
// grouping + selection logic.

import { describe, it, expect } from "vitest"
import { buildEventProjectionStmts, type PersistedEvent } from "../events/event-projection"
import { handleCellAudioReadRequest } from "../events/cell-audio-read-route"
import type { EventKind } from "../events/types"
import { makeTestToken } from "./helpers/auth"

const SECRET = "cell-audio-secret"

// ── Projection: a recording DB stub that captures (sql, args) ─────────────
interface RecordedStmt {
  sql: string
  args: unknown[]
}
function makeRecordingDb() {
  const recorded: RecordedStmt[] = []
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          recorded.push({ sql: sql.replace(/\s+/g, " ").trim(), args })
          return this
        },
      } as unknown as AquillaStatement
    },
  } as unknown as AquillaDb
  return { db, recorded }
}

function makeEvent<K extends EventKind>(kind: K, payload: unknown): PersistedEvent {
  return {
    id: "evt-audio-1",
    schemaVersion: 1,
    projectId: "p1",
    fileId: "f1",
    cellId: "c1",
    parentId: null,
    kind,
    author: "alice",
    payload,
    clientTs: 10,
    serverTs: 100,
    serverSeq: 5,
  }
}

describe("cell-audio projection", () => {
  it("attach: deselects siblings in the slot, then upserts selected+live", () => {
    const { db, recorded } = makeRecordingDb()
    const stmts: AquillaStatement[] = []
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.attach", {
        audioId: "audio-x.wav",
        url: "frontier-audio://audio-x.wav",
        slot: "generatedVoice",
        mimeType: "audio/wav",
        voiceId: "voice-clone-1",
        referenceAudioId: "ref-1.webm",
        durationMs: 5108,
        timings: [{ word: "hi", t0: 0, t1: 0.5, start: 0, end: 2 }],
      }),
      stmts,
    )
    expect(touches).toEqual(["cell_audio", "cell_audio_validators"])
    expect(stmts).toHaveLength(4)

    // First: deselect other clips in the same slot (never this audio_id) — and
    // AQU-1591, only in this take's own lane. The three trailing binds are the
    // lane predicate's (project, tag, tag); the event names no lane, so the tag
    // is '' — the default lane. A dub recorded in French no longer clears the
    // Swahili selection in the same slot; audio-lane-projection.test.ts asserts
    // on the rows that proves. AQU-1978: the two audio ids ahead of them look
    // the take up — a dub already on file deselects in its OWN stored lane,
    // and only a new take falls back to the event's tag.
    expect(recorded[0].sql).toContain("UPDATE cell_audio SET selected = 0")
    expect(recorded[0].sql).toContain("slot = ? AND audio_id != ?")
    expect(recorded[0].sql).toContain("lane_id")
    // AQU-1767: + the piece-group subquery's (project, file, cell, audio,
    // audio) — the attached take's own pieces are never deselected.
    expect(recorded[0].sql).toContain("COALESCE(piece_of, audio_id) <>")
    expect(recorded[0].args).toEqual([
      "p1", "f1", "c1", "generatedVoice", "audio-x.wav",
      "p1", "f1", "c1", "audio-x.wav", "audio-x.wav",
      "audio-x.wav", "audio-x.wav", "p1", "", "",
    ])

    // AQU-1571: then drop the take's votes, but only if this attach swaps its
    // audio (a different url) — votes were cast on the audio it used to play.
    expect(recorded[1].sql).toContain("DELETE FROM cell_audio_validators")
    expect(recorded[1].sql).toContain("a.url IS DISTINCT FROM ?")
    expect(recorded[1].args).toEqual(["p1", "f1", "c1", "audio-x.wav", "frontier-audio://audio-x.wav"])

    // Then: upsert this clip as selected + live, timings serialized.
    expect(recorded[2].sql).toContain("INSERT INTO cell_audio")
    expect(recorded[2].sql).toContain("ON CONFLICT(project_id, file_id, cell_id, audio_id)")
    // A swapped url is a new recording, credited to whoever attached it; any
    // other re-attach leaves the recorder alone (fill-only).
    expect(recorded[2].sql).toContain(
      "created_by = CASE WHEN cell_audio.url IS DISTINCT FROM excluded.url THEN excluded.created_by " +
        "ELSE COALESCE(cell_audio.created_by, excluded.created_by) END",
    )
    // Last: the take's vote count follows the reset.
    expect(recorded[3].sql).toContain("SET validator_count")
    const a = recorded[2].args
    expect(a[0]).toBe("p1")
    expect(a[3]).toBe("audio-x.wav")
    expect(a[4]).toBe("generatedVoice")
    expect(a[5]).toBe("frontier-audio://audio-x.wav")
    expect(a[6]).toBe("audio/wav")
    expect(a[7]).toBe("voice-clone-1")
    expect(a[8]).toBe("ref-1.webm")
    expect(a[9]).toBe(5108)
    expect(a[10]).toBeNull() // label (unset — COALESCE keeps any existing name)
    expect(a[11]).toBeNull() // trim_start_ms (unset)
    expect(a[12]).toBeNull() // trim_end_ms (unset)
    expect(a[13]).toBe(JSON.stringify([{ word: "hi", t0: 0, t1: 0.5, start: 0, end: 2 }]))
    // 0186: asr_text, asr_model, transcript_ai — unset on a plain attach.
    expect(a.slice(14, 17)).toEqual([null, null, null])
    // AQU-2733: transcript_by_person — words with no person's mark are the machine's.
    expect(a[17]).toBe(false)
    // AQU-2698: voice_model — unset when the attach names no model.
    expect(a[18]).toBeNull()
    expect(a[19]).toBe("evt-audio-1") // event_id
    expect(a[20]).toBe(100) // created_ts = serverTs
    expect(a[21]).toBe("dub") // role — nothing said 'source'
    // AQU-1591: lane_id's resolve subquery binds (project, role, role, tag).
    expect(a.slice(23, 27)).toEqual(["p1", "dub", "dub", ""])
    // AQU-1767: piece_of, last — null unless the attach is a piece being born.
    expect(a.slice(27)).toEqual([null])
  })

  // AQU-2698. WHY: a take was labelled with the model its voice uses today, so
  // choosing another model relabelled takes already made. The take now keeps
  // the model that made it. The transcription re-attaches every take ~800ms
  // after it is saved and names no model: that must not erase it. A re-attach
  // that swaps the audio is a different recording and takes what it states.
  it("attach: keeps the model that made the take through re-attaches of the same audio", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.attach", {
        audioId: "audio-tts-1.mp3",
        url: "frontier-audio://audio-tts-1.mp3",
        slot: "generatedVoice",
        voiceId: "mazen",
        voiceModel: "eleven_v3",
      }),
      [],
    )
    const insert = recorded.find((s) => s.sql.includes("INSERT INTO cell_audio"))!
    expect(insert.args[18]).toBe("eleven_v3")
    expect(insert.sql).toContain(
      "voice_model = CASE WHEN cell_audio.url IS DISTINCT FROM excluded.url THEN excluded.voice_model " +
        "ELSE COALESCE(cell_audio.voice_model, excluded.voice_model) END",
    )
  })

  it("attach: a model that is not a plain id is not stored", () => {
    for (const voiceModel of ["", "x".repeat(65), "eleven v3; DROP", 3, { id: "eleven_v3" }]) {
      const { db, recorded } = makeRecordingDb()
      buildEventProjectionStmts(
        db,
        makeEvent("cell.audio.attach", { audioId: "a.mp3", url: "frontier-audio://a.mp3", slot: "generatedVoice", voiceModel }),
        [],
      )
      expect(recorded.find((s) => s.sql.includes("INSERT INTO cell_audio"))!.args[18]).toBeNull()
    }
  })

  it("attach: binds NULL for optional fields the payload omits", () => {
    const { db, recorded } = makeRecordingDb()
    const stmts: AquillaStatement[] = []
    buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.attach", {
        audioId: "rec.webm",
        url: "frontier-audio://rec.webm",
        slot: "recording",
      }),
      stmts,
    )
    const a = recorded[2].args
    expect(a[6]).toBeNull() // mime_type
    expect(a[7]).toBeNull() // voice_id
    expect(a[8]).toBeNull() // reference_audio_id
    expect(a[9]).toBeNull() // duration_ms
    expect(a[11]).toBeNull() // timings_json (label took index 10 in round 8)
  })

  // SUB-49 — a re-attach may only ADD to what we know about a clip.
  //
  // Transcription re-attaches carrying ONLY its timings, and a trim carrying
  // only trims. While these columns were plain `excluded.x` assignments, a
  // NULL bind meant "erase", so finishing a transcription silently wiped a
  // recording's duration (its chip lost its length and fell back to the
  // section's width), its mime type and its voice — and the later re-attach
  // that restored the duration wiped the transcription's timings straight
  // back. Verified in the event log on a real take before this fix.
  it("attach: a partial re-attach PRESERVES the clip's descriptive fields", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.attach", {
        audioId: "rec.webm",
        url: "frontier-audio://rec.webm",
        slot: "recording",
        timings: [{ word: "hi", t0: 0, t1: 0.5, start: 0, end: 2 }],
      }),
      [],
    )
    const sql = recorded.find((s) => s.sql.includes("INSERT INTO cell_audio"))!.sql
    for (const col of ["duration_ms", "mime_type", "voice_id", "reference_audio_id", "timings_json", "label"]) {
      expect(sql).toContain(`${col} = COALESCE(excluded.${col}, cell_audio.${col})`)
    }
  })

  // Two-step transcription (0186). The cleanup step learns from pairs of
  // "ASR heard X → a person settled on Y". A correction is a partial re-attach
  // with new timings and no `asr`; if that nulled asr_text, every pair would be
  // destroyed by the very edit that creates it.
  it("attach: what ASR heard survives a correction, and only a new ASR run replaces it", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.attach", {
        audioId: "rec.webm",
        url: "frontier-audio://rec.webm",
        slot: "recording",
        timings: [{ word: "Yesu", t0: 0, t1: 0.5, start: 0, end: 4 }],
        asr: { text: "eema", model: "omni-ctc" },
      }),
      [],
    )
    const insert = recorded.find((s) => s.sql.includes("INSERT INTO cell_audio"))!
    expect(insert.sql).toContain("asr_text = COALESCE(excluded.asr_text, cell_audio.asr_text)")
    expect(insert.sql).toContain("asr_model = COALESCE(excluded.asr_model, cell_audio.asr_model)")
    expect(insert.args).toContain("eema")
    expect(insert.args).toContain("omni-ctc")
  })

  // The Transcribe lens's "Clear" (src/lib/transcript-cleanup/save.ts
  // clearTranscript) has no column-level NULL to send: both columns COALESCE.
  // It clears by sending an EMPTY asr text and EMPTY timings, which must bind
  // as values (not NULL), so they replace what was stored.
  it("attach: an empty asr text and empty timings replace the stored ones (Clear)", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.attach", {
        audioId: "rec.webm",
        url: "frontier-audio://rec.webm",
        slot: "recording",
        timings: [],
        asr: { text: "", model: "omni-ctc" },
      }),
      [],
    )
    const insert = recorded.find((s) => s.sql.includes("INSERT INTO cell_audio"))!
    expect(insert.args).toContain("[]")
    expect(insert.args).toContain("")
  })

  // The "Cleaned up" mark must describe the transcript as it reads NOW. Once a
  // person corrects it (new timings, no mark) it is theirs; a trim or a
  // duration heal (no timings) says nothing about the words and leaves it.
  it("attach: new timings without an AI mark clear it; an attach with no timings keeps it", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.attach", {
        audioId: "rec.webm",
        url: "frontier-audio://rec.webm",
        slot: "recording",
        timings: [{ word: "Yesu", t0: 0, t1: 0.5, start: 0, end: 4 }],
        transcriptAi: { model: "m", at: 5, changes: 1 },
      }),
      [],
    )
    const insert = recorded.find((s) => s.sql.includes("INSERT INTO cell_audio"))!
    expect(insert.sql).toContain(
      "transcript_ai = CASE WHEN excluded.transcript_ai IS NOT NULL THEN excluded.transcript_ai " +
        "WHEN excluded.timings_json IS NOT NULL THEN NULL ELSE cell_audio.transcript_ai END",
    )
    expect(insert.args).toContain(JSON.stringify({ model: "m", at: 5, changes: 1 }))
  })

  it("source commit of a transcription clears the segment's AI-cleanup mark", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("source.cell.commit", { transcription: "ni Yesu akaenda" }),
      [],
    )
    const clear = recorded.find((s) => s.sql.startsWith("UPDATE cell_audio SET transcript_ai = NULL"))
    expect(clear?.sql).toContain("role = 'source'")
    expect(clear?.args).toEqual(["p1", "f1", "c1"])
    // AQU-2733 review (Nov 28): and the words are now a person's.
    const mine = recorded.find((s) => s.sql.startsWith("UPDATE cell_audio SET transcript_by_person = true"))
    expect(mine?.sql).toContain("role = 'source'")
    expect(mine?.args).toEqual(["p1", "f1", "c1"])
  })

  // 2026-08-14: this test used to assert the OPPOSITE — that trims stayed a
  // plain overwrite "so dragging to the clip edge still CLEARS them". That
  // exemption was the last instance of the very bug the test above describes,
  // and it cost three takes in a row: an attach carrying only word timings
  // (the transcription's, ~800ms after a take is saved) nulled the trim window
  // the save had just written, and the take was left anchored a few hundred ms
  // early with nothing to undo the shift. Clearing now belongs to
  // cell.audio.trim, which states both ends and can therefore mean NULL out
  // loud — see audio-trim-projection.test.ts.
  it("attach: trims are COALESCEd too — an attach may SET a window, never wipe one", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.attach", {
        audioId: "rec.webm",
        url: "frontier-audio://rec.webm",
        slot: "recording",
      }),
      [],
    )
    const sql = recorded.find((s) => s.sql.includes("INSERT INTO cell_audio"))!.sql
    expect(sql).toContain("trim_start_ms = COALESCE(excluded.trim_start_ms, cell_audio.trim_start_ms)")
    expect(sql).toContain("trim_end_ms = COALESCE(excluded.trim_end_ms, cell_audio.trim_end_ms)")
  })

  it("select: deselects siblings then selects the target", () => {
    const { db, recorded } = makeRecordingDb()
    const stmts: AquillaStatement[] = []
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.select", { audioId: "audio-y.wav", slot: "recording" }),
      stmts,
    )
    expect(touches).toEqual(["cell_audio"])
    expect(stmts).toHaveLength(2)
    expect(recorded[0].sql).toContain("SET selected = 0")
    // AQU-1591: + the lane predicate's (project, tag, tag). A select switches
    // the active take in ONE lane; it used to empty the slot in all of them.
    // AQU-1767: + the piece-group subquery — other GROUPS are deselected.
    // AQU-1978: and the take's id twice ahead of the lane predicate — a dub
    // already on file is selected within its own stored lane, not the event's tag.
    expect(recorded[0].args).toEqual([
      "p1", "f1", "c1", "recording", "audio-y.wav",
      "p1", "f1", "c1", "audio-y.wav", "audio-y.wav",
      "audio-y.wav", "audio-y.wav", "p1", "", "",
    ])
    // The select itself is keyed on audio_id, which is unique without a lane —
    // and (AQU-1767) brings the take's live pieces with it. Rows are asserted
    // in cell-audio-cut.test.ts.
    expect(recorded[1].sql).toContain("SET selected = 1")
    expect(recorded[1].sql).toContain("deleted = CASE WHEN audio_id = ? THEN 0 ELSE deleted END")
    expect(recorded[1].args).toEqual([
      "audio-y.wav", "p1", "f1", "c1", "audio-y.wav",
      "p1", "f1", "c1", "audio-y.wav", "audio-y.wav",
    ])
  })

  // 2026-09-28: a line with no imported source clip switches to its generated
  // voice by emptying the recording slot — there is nothing to park it on.
  it("select with no take: empties the slot and selects nothing", () => {
    const { db, recorded } = makeRecordingDb()
    const stmts: AquillaStatement[] = []
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.select", { audioId: null, slot: "recording" }),
      stmts,
    )
    expect(touches).toEqual(["cell_audio"])
    expect(stmts).toHaveLength(1)
    expect(recorded[0].sql).toContain("SET selected = 0")
    expect(recorded[0].sql).not.toContain("audio_id")
    // AQU-1591: ...in this lane's slot only (project, tag, tag).
    expect(recorded[0].args).toEqual(["p1", "f1", "c1", "recording", "p1", "", ""])
  })

  it("remove: soft-deletes, deselects and stamps when (the sweep's keep window)", () => {
    const { db, recorded } = makeRecordingDb()
    const stmts: AquillaStatement[] = []
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.remove", { audioId: "audio-z.wav" }),
      stmts,
    )
    expect(touches).toEqual(["cell_audio"])
    expect(stmts).toHaveLength(1)
    expect(recorded[0].sql).toContain("SET deleted = 1, selected = 0")
    expect(recorded[0].sql).toContain("deleted_ts = CASE WHEN deleted = 1 THEN deleted_ts ELSE ? END")
    expect(recorded[0].args).toEqual([100, "p1", "f1", "c1", "audio-z.wav"])
  })

  // ── AQU-646 stage 3: cell.audio.place ────────────────────────────────────
  //
  // Where ONE take sits against the line it performs. Its own kind rather than
  // a field on attach, because absence has to keep meaning exactly one thing.

  it("place: writes the offset onto that take and nothing else", () => {
    const { db, recorded } = makeRecordingDb()
    const stmts: AquillaStatement[] = []
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.place", { audioId: "audio-z.wav", targetOffsetMs: -250 }),
      stmts,
    )
    expect(touches).toEqual(["cell_audio"])
    expect(stmts).toHaveLength(1)
    // AQU-2267: beside its place following the recordings, which this event
    // (like every event from before that) does not name — so NULL, and that
    // timing reads the one place given here.
    expect(recorded[0].sql).toContain("SET target_offset_ms = ?, recordings_offset_ms = ?")
    // Addressed by audio_id alone — it is part of the primary key, so naming
    // the take names the row and a slot term could only disagree with itself.
    expect(recorded[0].args).toEqual([-250, null, "p1", "f1", "c1", "audio-z.wav"])
    // It touches nothing else: not selection, not trims, not the cell.
    expect(recorded[0].sql).not.toContain("selected")
    expect(recorded[0].sql).not.toContain("trim_")
    expect(recorded[0].sql).not.toContain("UPDATE cells")
  })

  // `?? null`, never `|| null`. Zero is a take placed exactly on its line's
  // start — the commonest placement there is — and `||` would store it as
  // "never placed by hand".
  it("place: an offset of exactly 0 is stored as 0, not as NULL", () => {
    const { db, recorded } = makeRecordingDb()
    const stmts: AquillaStatement[] = []
    buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.place", { audioId: "audio-z.wav", targetOffsetMs: 0 }),
      stmts,
    )
    expect(recorded[0].args[0]).toBe(0)
  })

  it("place: null CLEARS the placement back to the line's start", () => {
    const { db, recorded } = makeRecordingDb()
    const stmts: AquillaStatement[] = []
    buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.place", { audioId: "audio-z.wav", targetOffsetMs: null }),
      stmts,
    )
    expect(recorded[0].args[0]).toBeNull()
  })

  // AQU-646: transcription rides cell.audio.attach (contributor floor) instead
  // of source.cell.create (lead floor + full-overwrite UPSERT would clobber
  // segment fields). The write is CONDITIONAL — attaches without the field
  // must not touch `cells` at all, so re-attaching a recorded take can never
  // blank out an existing transcript.
  it("attach with transcription: additionally updates the SOURCE cell's transcription", () => {
    const { db, recorded } = makeRecordingDb()
    const stmts: AquillaStatement[] = []
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.attach", {
        audioId: "clip.mp3",
        url: "frontier-audio://clip.mp3",
        slot: "recording",
        trimStartMs: 1000,
        trimEndMs: 4000,
        transcription: "hello imported world",
      }),
      stmts,
    )
    expect(touches).toEqual(["cell_audio", "cell_audio_validators", "cells"])
    expect(stmts).toHaveLength(5)
    expect(recorded[3].sql).toContain("UPDATE cells SET transcription = ?")
    expect(recorded[3].sql).toContain("side = 'source'")
    expect(recorded[3].args).toEqual(["hello imported world", "p1", "f1", "c1"])
  })

  it("attach without transcription: cells table is untouched", () => {
    const { db, recorded } = makeRecordingDb()
    const stmts: AquillaStatement[] = []
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("cell.audio.attach", {
        audioId: "take.webm",
        url: "frontier-audio://take.webm",
        slot: "recording",
        timings: [{ word: "hi", t0: 0, t1: 0.5, start: 0, end: 2 }],
      }),
      stmts,
    )
    expect(touches).toEqual(["cell_audio", "cell_audio_validators"])
    expect(stmts).toHaveLength(4)
    for (const r of recorded) expect(r.sql).not.toContain("UPDATE cells")
  })
})

// ── Read route: canned-rows DB stub ───────────────────────────────────────
interface AudioRow {
  cell_id: string
  audio_id: string
  slot: string
  url: string
  mime_type: string | null
  voice_id: string | null
  reference_audio_id: string | null
  duration_ms: number | null
  timings_json: string | null
  selected: number
  created_ts: number
  voice_model?: string | null
}
function makeReadDb(rows: AudioRow[]) {
  return {
    prepare() {
      return {
        bind() {
          return {
            all: async <T>() => ({ results: rows as unknown as T[] }),
          }
        },
      }
    },
  } as unknown as AquillaDb
}

async function readReq(env: { AQUILLA_PG?: AquillaDb; SYNC_SECRET_KEY?: string }, token?: string) {
  return handleCellAudioReadRequest(
    new Request("https://w/api/v1/projects/p1/files/f1/audio-attachments", {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }),
    env,
  )
}

describe("GET /api/v1/projects/:p/files/:f/audio-attachments", () => {
  it("returns null for unrelated paths", async () => {
    const res = await handleCellAudioReadRequest(
      new Request("https://w/audio/p1/f1/x.wav"),
      { AQUILLA_PG: makeReadDb([]), SYNC_SECRET_KEY: SECRET },
    )
    expect(res).toBeNull()
  })

  it("401 without a token", async () => {
    const res = (await readReq({ AQUILLA_PG: makeReadDb([]), SYNC_SECRET_KEY: SECRET }))!
    expect(res.status).toBe(401)
  })

  it("groups attachments per cell and maps selected per slot", async () => {
    const rows: AudioRow[] = [
      {
        cell_id: "c1", audio_id: "rec1.webm", slot: "recording", url: "frontier-audio://rec1.webm",
        mime_type: "audio/webm", voice_id: null, reference_audio_id: null, duration_ms: 1000,
        timings_json: null, selected: 1, created_ts: 1,
      },
      {
        cell_id: "c1", audio_id: "gen1.wav", slot: "generatedVoice", url: "frontier-audio://gen1.wav",
        mime_type: "audio/wav", voice_id: "v1", reference_audio_id: "ref1.webm", duration_ms: 2000,
        timings_json: JSON.stringify([{ word: "x", t0: 0, t1: 1, start: 0, end: 1 }]), selected: 1, created_ts: 2,
        voice_model: "eleven_v3",
      },
      {
        cell_id: "c2", audio_id: "rec2.webm", slot: "recording", url: "frontier-audio://rec2.webm",
        mime_type: "audio/webm", voice_id: null, reference_audio_id: null, duration_ms: 500,
        timings_json: null, selected: 0, created_ts: 3,
      },
    ]
    const token = await makeTestToken(SECRET, { projectId: "p1", fileId: "f1" })
    const res = (await readReq({ AQUILLA_PG: makeReadDb(rows), SYNC_SECRET_KEY: SECRET }, token))!
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      cells: Record<string, {
        attachments: Record<string, unknown>
        selectedAudioId: string | null
        selectedGeneratedVoiceAudioId: string | null
        audioTimings: Record<string, unknown>
      }>
    }
    expect(Object.keys(body.cells).sort()).toEqual(["c1", "c2"])
    expect(Object.keys(body.cells.c1.attachments).sort()).toEqual(["gen1.wav", "rec1.webm"])
    expect(body.cells.c1.selectedAudioId).toBe("rec1.webm")
    expect(body.cells.c1.selectedGeneratedVoiceAudioId).toBe("gen1.wav")
    expect(body.cells.c1.audioTimings["gen1.wav"]).toEqual([{ word: "x", t0: 0, t1: 1, start: 0, end: 1 }])
    // AQU-2698: the model that made a take rides along; a take with none says nothing.
    expect(body.cells.c1.attachments["gen1.wav"]).toMatchObject({ voiceModel: "eleven_v3" })
    expect(body.cells.c1.attachments["rec1.webm"]).not.toHaveProperty("voiceModel")
    // c2's only clip is unselected → both selections null.
    expect(body.cells.c2.selectedAudioId).toBeNull()
    expect(body.cells.c2.selectedGeneratedVoiceAudioId).toBeNull()
  })

  // ── AQU-646 stage 3: a selection on an ADDED target track ────────────────
  //
  // THIS ROUTE IS THE ONLY PLACE SUCH A SELECTION COULD BE LOST, and before
  // `selectedBySlot` it was: the two named pointers are an if/else over two
  // literals with no fallthrough, so a row selected in a third slot arrived
  // inside `attachments` with its slot intact and was pointed at by nothing.
  it("reports the selection in EVERY slot, not only the two well-known ones", async () => {
    const TRK = "019fd21a-a5a4-75d1-b8c4-3b60072a4fc2"
    const rows: AudioRow[] = [
      {
        cell_id: "c1", audio_id: "rec1.webm", slot: "recording", url: "frontier-audio://rec1.webm",
        mime_type: "audio/webm", voice_id: null, reference_audio_id: null, duration_ms: 1000,
        timings_json: null, selected: 1, created_ts: 1,
      },
      {
        cell_id: "c1", audio_id: "trk1.webm", slot: TRK, url: "frontier-audio://trk1.webm",
        mime_type: "audio/webm", voice_id: null, reference_audio_id: null, duration_ms: 900,
        timings_json: null, selected: 1, created_ts: 2,
      },
      {
        cell_id: "c1", audio_id: "trk0.webm", slot: TRK, url: "frontier-audio://trk0.webm",
        mime_type: "audio/webm", voice_id: null, reference_audio_id: null, duration_ms: 800,
        timings_json: null, selected: 0, created_ts: 3,
      },
    ]
    const token = await makeTestToken(SECRET, { projectId: "p1", fileId: "f1" })
    const res = (await readReq({ AQUILLA_PG: makeReadDb(rows), SYNC_SECRET_KEY: SECRET }, token))!
    const body = (await res.json()) as {
      cells: Record<string, {
        selectedBySlot: Record<string, string>
        selectedAudioId: string | null
        selectedGeneratedVoiceAudioId: string | null
      }>
    }
    expect(body.cells.c1.selectedBySlot).toEqual({ recording: "rec1.webm", [TRK]: "trk1.webm" })
    // …and the two named pointers stay EXACTLY what they were. They are pure
    // projections of the map now, which is what stops the two shapes drifting —
    // a third slot must never leak into either of them.
    expect(body.cells.c1.selectedAudioId).toBe("rec1.webm")
    expect(body.cells.c1.selectedGeneratedVoiceAudioId).toBeNull()
  })

  it("leaves selectedBySlot empty when nothing on the cell is selected", async () => {
    const rows: AudioRow[] = [
      {
        cell_id: "c9", audio_id: "a.webm", slot: "recording", url: "frontier-audio://a.webm",
        mime_type: null, voice_id: null, reference_audio_id: null, duration_ms: null,
        timings_json: null, selected: 0, created_ts: 1,
      },
    ]
    const token = await makeTestToken(SECRET, { projectId: "p1", fileId: "f1" })
    const res = (await readReq({ AQUILLA_PG: makeReadDb(rows), SYNC_SECRET_KEY: SECRET }, token))!
    const body = (await res.json()) as { cells: Record<string, { selectedBySlot: Record<string, string> }> }
    expect(body.cells.c9.selectedBySlot).toEqual({})
  })
})
