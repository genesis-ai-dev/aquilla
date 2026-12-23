// AQU-1856 — the R2 orphan sweep, its nightly entrypoint, and its admin route.
//
// The sweep DELETES user media unattended, so these tests are weighted toward
// what it must never touch: anything referenced, anything inside the grace
// period, anything in a namespace it does not own, and anything at all in a
// project whose reference read failed.
//
// All three surfaces live in ONE file on purpose. Every file that calls
// makeTestDb() spins up its own PGlite (WASM) instance, and this package's
// suite runs 3 workers wide on a slow box where `merge-sibling-large-donor`
// already finishes within ~1% of its own 120s timeout. Three files here were
// enough extra parallel load to tip that test over, so the three describes
// share a single database instead.

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import {
  classifyKey,
  formatR2GcReport,
  sweepOrphanedR2Objects,
  DEFAULT_GRACE_MS,
} from "../r2-gc"
import { runR2GcSweep, readGcCursors, writeGcCursors, R2_GC_CRON } from "../r2-gc-cron"
import { handleAdminRequest } from "../admin"
import { makeTestDb, type TestDb } from "./helpers/pg-test-db"
import { REMOVED_AUDIO_KEEP_MS, REMOVED_BEFORE_STAMPS_TS } from "../../../db/shared/media-refs"
import { buildEventProjectionStmts, type PersistedEvent } from "../events/event-projection"
import type { EventKind } from "../events/types"

const NOW = 1_760_000_000_000
/** Comfortably older than the 24h grace period. */
const OLD = NOW - DEFAULT_GRACE_MS - 60_000
/** Inside the grace period. */
const FRESH = NOW - 60_000
const ADMIN = "admin-secret-value"

interface StubObject {
  key: string
  size: number
  uploaded: Date
  /** Kept so the cursor object round-trips through get()/put(). */
  body: string
}

function makeStubBucket(seed: Array<{ key: string; size?: number; uploaded?: number; body?: string }> = []) {
  const store = new Map<string, StubObject>()
  for (const s of seed) {
    store.set(s.key, {
      key: s.key,
      size: s.size ?? 1024,
      uploaded: new Date(s.uploaded ?? OLD),
      body: s.body ?? "",
    })
  }
  return {
    async list({
      prefix = "",
      cursor,
      delimiter,
    }: { prefix?: string; cursor?: string; delimiter?: string } = {}) {
      const matching = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix))
        .sort()
      if (delimiter) {
        // Mirror R2: keys with the delimiter after `prefix` collapse into
        // delimitedPrefixes and drop out of `objects`.
        const prefixes = new Set<string>()
        const objects: StubObject[] = []
        for (const k of matching) {
          const rest = k.slice(prefix.length)
          const i = rest.indexOf(delimiter)
          if (i === -1) objects.push(store.get(k)!)
          else prefixes.add(prefix + rest.slice(0, i + delimiter.length))
        }
        return {
          objects,
          delimitedPrefixes: Array.from(prefixes).sort(),
          truncated: false,
          cursor: undefined,
        }
      }
      // Paginate at 3 so the cursor loops are exercised; real R2 is 1000.
      const start = cursor ? Number(cursor) : 0
      const slice = matching.slice(start, start + 3)
      const next = start + slice.length
      const truncated = next < matching.length
      return {
        objects: slice.map((k) => store.get(k)!),
        delimitedPrefixes: [] as string[],
        truncated,
        cursor: truncated ? String(next) : undefined,
      }
    },
    async get(key: string) {
      const obj = store.get(key)
      return obj ? { text: async () => obj.body } : null
    },
    async put(key: string, value: unknown) {
      store.set(key, { key, size: 1, uploaded: new Date(NOW), body: String(value) })
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k)
    },
    _keys: () => Array.from(store.keys()).sort(),
    _has: (k: string) => store.has(k),
    _body: (k: string) => store.get(k)?.body,
  }
}

type StubBucket = ReturnType<typeof makeStubBucket>

function take(over: Record<string, unknown> = {}) {
  return {
    project_id: "p1",
    file_id: "f1",
    cell_id: "GEN 1:1",
    audio_id: "take-live.webm",
    slot: "target",
    url: "/audio/p1/f1/take-live.webm",
    deleted: 0,
    event_id: "e1",
    created_ts: 1000,
    // Removed long ago, unless a test says when.
    deleted_ts: over.deleted ? 2000 : null,
    ...over,
  }
}

function artifactRow(over: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    project_id: "p1",
    uploaded_by_user_id: "7",
    name: "original.usfm",
    size_bytes: 10,
    sha256: "abc",
    r2_key: "artifacts/p1/11111111-1111-1111-1111-111111111111",
    ...over,
  }
}

/** Project settings carrying a voice library that pins a reference clip. */
function settingsWithVoiceRef(refId: string | null, projectId = "p1") {
  const voices = refId
    ? [{ id: "v1", name: "Narrator", referenceAudioId: refId }]
    : [{ id: "v1", name: "Narrator" }]
  return {
    project_id: projectId,
    settings: JSON.stringify({ ttsSettings: { voices } }),
  }
}

// One PGlite for the whole file — see the header note.
let tdb: TestDb

beforeAll(async () => {
  tdb = await makeTestDb()
})
beforeEach(async () => {
  await tdb.reset()
})
afterAll(async () => {
  await tdb?.close()
})

async function seed(table: string, rows: ReadonlyArray<object>) {
  const cols = Object.keys(rows[0] as object)
  for (const row of rows) {
    const vals = cols.map((c) => (row as Record<string, unknown>)[c])
    await tdb.pg.query(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols
        .map((_, i) => `$${i + 1}`)
        .join(", ")})`,
      vals,
    )
  }
}

function envFor(bucket: StubBucket, over: Record<string, unknown> = {}) {
  return {
    SNAPSHOTS: bucket as unknown as R2Bucket,
    AQUILLA_PG: tdb.db,
    ...over,
  }
}

describe("classifyKey", () => {
  it("recognizes the three swept namespaces", () => {
    expect(classifyKey("projects/p1/files/f1/audio/a.webm")).toEqual({
      namespace: "audio",
      projectId: "p1",
      ref: "f1/a.webm",
    })
    expect(classifyKey("projects/p1/voices/ref.webm")).toEqual({
      namespace: "voice",
      projectId: "p1",
      ref: "ref.webm",
    })
    expect(classifyKey("artifacts/p1/art-1")).toEqual({
      namespace: "artifact",
      projectId: "p1",
      ref: "art-1",
    })
    expect(classifyKey("artifacts/p1/art-1/original.usfm")).toEqual({
      namespace: "artifact",
      projectId: "p1",
      ref: "art-1",
    })
  })

  it("maps the Inworld clone cache onto the clip it was derived from", () => {
    expect(classifyKey("projects/p1/voices/ref.webm.inworld.json")).toEqual({
      namespace: "voice",
      projectId: "p1",
      ref: "ref.webm",
    })
  })

  // AQU-2095: the stored waveform is the clip's shape, not a clip. No
  // cell_audio row will ever name it, so classified on its own it would read
  // as orphaned the night after it was written — and a list of takes would
  // start paying for whole recordings again, silently.
  it("maps a peaks sidecar onto the clip it describes", () => {
    expect(classifyKey("projects/p1/files/f1/audio/a.webm.peaks")).toEqual({
      namespace: "audio",
      projectId: "p1",
      ref: "f1/a.webm",
    })
  })

  // AQU-2671: no row names an AI voice's full-quality WAV; it is matched by
  // base id to the live take beside it, whatever that take's extension.
  it("maps a .wav onto its base id, and leaves other audio keys alone", () => {
    expect(classifyKey("projects/p1/files/f1/audio/a.wav")?.ref).toBe("f1/a#lossless-sibling")
    expect(classifyKey("projects/p1/files/f1/audio/a.WAV")?.ref).toBe("f1/a#lossless-sibling")
    expect(classifyKey("projects/p1/files/f1/audio/a.wav.peaks")?.ref).toBe("f1/a#lossless-sibling")
    expect(classifyKey("projects/p1/files/f1/audio/a.opus")?.ref).toBe("f1/a.opus")
    expect(classifyKey("projects/p1/voices/ref.wav")?.ref).toBe("ref.wav")
  })

  // The allowlist is the sweep's primary safety property: a namespace it has
  // not been taught about must be invisible to it, not fair game.
  it.each([
    "projects/p1/files/f1/tail/0001",
    "projects/p1/files/f1/checkpoints/snap",
    "projects/p1/files/f1/attachments/att-1.png",
    "projects/p1/files/f1/source/original.usfm",
    "projects/p1/files/f1/audio/nested/deeper.webm",
    "gc/r2-gc-cursor.json",
    "feedback/p1/note.json",
    "",
  ])("does not recognize %s", (key) => {
    expect(classifyKey(key)).toBeNull()
  })
})

describe("sweepOrphanedR2Objects", () => {
  it("deletes a TTS clip that was generated but never attached", async () => {
    // AC1: the tab closed before `cell.audio.attach`, so no cell_audio row
    // ever referenced the bytes.
    await seed("cell_audio", [take()])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-live.webm" },
      { key: "projects/p1/files/f1/audio/tts-orphan.wav", size: 4096 },
    ])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })

    expect(report.deleted).toBe(1)
    expect(report.orphaned).toBe(1)
    expect(report.bytes).toBe(4096)
    expect(report.byNamespace.audio).toEqual({ orphaned: 1, bytes: 4096 })
    expect(bucket._has("projects/p1/files/f1/audio/take-live.webm")).toBe(true)
    expect(bucket._has("projects/p1/files/f1/audio/tts-orphan.wav")).toBe(false)
  })

  it("keeps attached audio, and collects the take a regeneration replaced", async () => {
    // AC2. `deleted = 1` is the soft-delete the projection writes when a take
    // is regenerated — its bytes are exactly what this sweep is for.
    await seed("cell_audio", [
      take(),
      take({ audio_id: "take-superseded.webm", deleted: 1, event_id: "e2" }),
    ])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-live.webm" },
      { key: "projects/p1/files/f1/audio/take-superseded.webm" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })

    expect(bucket._has("projects/p1/files/f1/audio/take-live.webm")).toBe(true)
    expect(bucket._has("projects/p1/files/f1/audio/take-superseded.webm")).toBe(false)
  })

  it("keeps a live take's peaks sidecar, and collects a dead take's", async () => {
    // AQU-2095. The sidecar is the clip's waveform: kept while the clip is
    // live (or the Audio view goes back to downloading recordings to draw
    // them), gone with it (or every deleted take leaves litter behind).
    await seed("cell_audio", [
      take(),
      take({ audio_id: "take-superseded.webm", deleted: 1, event_id: "e2" }),
    ])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-live.webm" },
      { key: "projects/p1/files/f1/audio/take-live.webm.peaks", size: 328 },
      { key: "projects/p1/files/f1/audio/take-superseded.webm.peaks", size: 328 },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })

    expect(bucket._has("projects/p1/files/f1/audio/take-live.webm.peaks")).toBe(true)
    expect(bucket._has("projects/p1/files/f1/audio/take-superseded.webm.peaks")).toBe(false)
  })

  // AQU-1767 cut pieces. WHY: `cell.audio.cut` gives each later piece a new id
  // but the original take's url, so every piece plays the ORIGINAL bytes. With
  // the first piece (the original row) deleted, nothing live had the original's
  // id any more, and the sweep deleted the audio the surviving pieces play.
  it("keeps the audio a cut take's surviving pieces play after its first piece is deleted", async () => {
    await seed("cell_audio", [
      take({ audio_id: "take-orig.webm", url: "frontier-audio://take-orig.webm", deleted: 1 }),
      take({ audio_id: "take-orig-p2.webm", url: "frontier-audio://take-orig.webm", piece_of: "take-orig.webm", event_id: "e2" }),
    ])
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/take-orig.webm" }])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/take-orig.webm")).toBe(true)
  })

  it("keeps whatever object a live take's url plays, even with no piece mark", async () => {
    await seed("cell_audio", [
      take({ audio_id: "take-new.webm", url: "frontier-audio://take-shared.webm" }),
    ])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-shared.webm" },
      { key: "projects/p1/files/f1/audio/nobody.webm" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/take-shared.webm")).toBe(true)
    expect(bucket._has("projects/p1/files/f1/audio/nobody.webm")).toBe(false)
  })

  it("still collects a cut take's bytes once no live piece plays them", async () => {
    await seed("cell_audio", [
      take({ audio_id: "take-orig.webm", url: "frontier-audio://take-orig.webm", deleted: 1 }),
      take({ audio_id: "take-orig-p2.webm", url: "frontier-audio://take-orig.webm", piece_of: "take-orig.webm", deleted: 1, event_id: "e2" }),
    ])
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/take-orig.webm" }])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/take-orig.webm")).toBe(false)
  })

  // AQU-2671: an AI voice made in the browser uploads its compressed take plus
  // the original WAV under the same base id (src/lib/audio/lossless-sibling.ts),
  // and no cell_audio row names the WAV — on purpose. Unmapped, every sibling
  // read as orphaned and was deleted the night after it was made.
  it("keeps a live AI voice's full-quality WAV beside its webm", async () => {
    await seed("cell_audio", [take()])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-live.webm" },
      { key: "projects/p1/files/f1/audio/take-live.wav", size: 57344 },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/take-live.wav")).toBe(true)
  })

  it("keeps the WAV beside an opus or mp3 take, matching case-insensitively", async () => {
    await seed("cell_audio", [
      take({ audio_id: "take-o.opus", url: "frontier-audio://take-o.opus" }),
      take({ audio_id: "take-m.MP3", url: "frontier-audio://take-m.MP3", event_id: "e2" }),
    ])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-o.wav" },
      { key: "projects/p1/files/f1/audio/take-m.WAV" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/take-o.wav")).toBe(true)
    expect(bucket._has("projects/p1/files/f1/audio/take-m.WAV")).toBe(true)
  })

  it("collects a deleted take's WAV with it", async () => {
    await seed("cell_audio", [
      take(),
      take({ audio_id: "take-superseded.webm", url: "frontier-audio://take-superseded.webm", deleted: 1, event_id: "e2" }),
    ])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-superseded.webm" },
      { key: "projects/p1/files/f1/audio/take-superseded.wav" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/take-superseded.webm")).toBe(false)
    expect(bucket._has("projects/p1/files/f1/audio/take-superseded.wav")).toBe(false)
  })

  it("keeps a WAV whose only live take sits in another file and plays it from here", async () => {
    // The take's own row is in f2, but its url plays f1's object, so f1's WAV
    // sibling is still the full-quality copy of what that take plays.
    await seed("cell_audio", [
      take({ file_id: "f2", audio_id: "take-moved.webm", url: "/audio/p1/f1/take-live.webm" }),
    ])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-live.webm" },
      { key: "projects/p1/files/f1/audio/take-live.wav" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/take-live.webm")).toBe(true)
    expect(bucket._has("projects/p1/files/f1/audio/take-live.wav")).toBe(true)
  })

  it("collects a WAV no live take shares a base with", async () => {
    await seed("cell_audio", [take()])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-live.webm" },
      { key: "projects/p1/files/f1/audio/stranger.wav" },
      // Same base, other file: only the take's own file is its sibling's home.
      { key: "projects/p1/files/f2/audio/take-live.wav" },
      // A prefix of the take's base is not the take's base.
      { key: "projects/p1/files/f1/audio/take.wav" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/stranger.wav")).toBe(false)
    expect(bucket._has("projects/p1/files/f2/audio/take-live.wav")).toBe(false)
    expect(bucket._has("projects/p1/files/f1/audio/take.wav")).toBe(false)
  })

  it("still keeps a live take that is itself a WAV, and collects a dead one", async () => {
    await seed("cell_audio", [
      take({ audio_id: "rec-live.wav", url: "frontier-audio://rec-live.wav" }),
      take({ audio_id: "rec-dead.wav", url: "frontier-audio://rec-dead.wav", deleted: 1, event_id: "e2" }),
    ])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/rec-live.wav" },
      { key: "projects/p1/files/f1/audio/rec-live.wav.peaks", size: 328 },
      { key: "projects/p1/files/f1/audio/rec-dead.wav" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/rec-live.wav")).toBe(true)
    expect(bucket._has("projects/p1/files/f1/audio/rec-live.wav.peaks")).toBe(true)
    expect(bucket._has("projects/p1/files/f1/audio/rec-dead.wav")).toBe(false)
  })

  it("keeps the WAV the cut pieces of a deleted first piece still play", async () => {
    await seed("cell_audio", [
      take({ audio_id: "take-orig.webm", url: "frontier-audio://take-orig.webm", deleted: 1 }),
      take({ audio_id: "take-orig-p2.webm", url: "frontier-audio://take-orig.webm", piece_of: "take-orig.webm", event_id: "e2" }),
    ])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-orig.webm" },
      { key: "projects/p1/files/f1/audio/take-orig.wav" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/take-orig.webm")).toBe(true)
    expect(bucket._has("projects/p1/files/f1/audio/take-orig.wav")).toBe(true)
  })

  it("keeps a quick-clone clip a voice in the project library still points at", async () => {
    // AC2, the case that is only visible in the settings blob: the user
    // uploaded a reference clip and assigned it to a voice, but has not voiced
    // a single line yet, so nothing in cell_audio mentions it (an Inworld quick
    // clone, or a pre-AQU-2291 clone whose blob has not been rewritten).
    await seed("project_settings", [settingsWithVoiceRef("ref-in-use.webm")])
    const bucket = makeStubBucket([
      { key: "projects/p1/voices/ref-in-use.webm" },
      { key: "projects/p1/voices/ref-in-use.webm.inworld.json" },
      { key: "projects/p1/voices/ref-abandoned.webm" },
      { key: "projects/p1/voices/ref-abandoned.webm.inworld.json" },
    ])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })

    expect(bucket._has("projects/p1/voices/ref-in-use.webm")).toBe(true)
    // The clone cache lives or dies with its clip.
    expect(bucket._has("projects/p1/voices/ref-in-use.webm.inworld.json")).toBe(true)
    expect(bucket._has("projects/p1/voices/ref-abandoned.webm")).toBe(false)
    expect(bucket._has("projects/p1/voices/ref-abandoned.webm.inworld.json")).toBe(false)
    expect(report.byNamespace.voice.orphaned).toBe(2)
  })

  // The settings blob's other voices/ reference: the Inworld voice-design
  // preview a voice plays when opened.
  it("keeps a voice-design preview clip a voice in the project library points at", async () => {
    await seed("project_settings", [{
      project_id: "p1",
      settings: JSON.stringify({
        ttsSettings: { voices: [{ id: "v1", name: "Pirate", designPreviewAudioId: "design-preview.wav" }] },
      }),
    }])
    const bucket = makeStubBucket([
      { key: "projects/p1/voices/design-preview.wav" },
      { key: "projects/p1/voices/design-abandoned.wav" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/voices/design-preview.wav")).toBe(true)
    expect(bucket._has("projects/p1/voices/design-abandoned.wav")).toBe(false)
  })

  // Custom-voice training recordings sit in the same voices/ store and no
  // Postgres row names them — only the consent record (custom-voice.ts) does.
  // They are a real person's voice and the evidence that record describes.
  it("keeps custom-voice training recordings its consent record names, and the record", async () => {
    const consent = "projects/p1/voices/custom/c-0123456789ab/consent.json"
    const bucket = makeStubBucket([
      { key: consent, body: JSON.stringify({ voiceId: "c-0123456789ab", referenceAudioIds: ["rec-1.webm", "rec-2.webm"] }) },
      { key: "projects/p1/voices/rec-1.webm" },
      { key: "projects/p1/voices/rec-2.webm" },
      { key: "projects/p1/voices/stray.webm" },
    ])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has(consent)).toBe(true)
    expect(bucket._has("projects/p1/voices/rec-1.webm")).toBe(true)
    expect(bucket._has("projects/p1/voices/rec-2.webm")).toBe(true)
    expect(bucket._has("projects/p1/voices/stray.webm")).toBe(false)
    expect(report.byNamespace.voice.orphaned).toBe(1)
  })

  it("sweeps no voice clip of a project whose consent record is unreadable", async () => {
    const bucket = makeStubBucket([
      { key: "projects/p1/voices/custom/c-0123456789ab/consent.json", body: "{not json" },
      { key: "projects/p1/voices/rec-1.webm" },
      { key: "projects/p1/files/f1/audio/tts-orphan.wav" },
    ])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    // Fail closed for the voice namespace only; audio is still judged.
    expect(bucket._has("projects/p1/voices/rec-1.webm")).toBe(true)
    expect(bucket._has("projects/p1/files/f1/audio/tts-orphan.wav")).toBe(false)
    expect(report.errors.some((e) => /consent record unreadable/.test(e))).toBe(true)
  })

  it("keeps a clip a surviving take records as its source", async () => {
    // "Revert to source" on a denoised/cloned take follows reference_audio_id.
    await seed("cell_audio", [take({ reference_audio_id: "ref-source.webm" })])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-live.webm" },
      { key: "projects/p1/voices/ref-source.webm" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/voices/ref-source.webm")).toBe(true)
  })

  it("keeps audio a queued diarization job still has to fetch", async () => {
    await seed("diarization_jobs", [
      {
        id: "job-1",
        project_id: "p1",
        file_id: "f1",
        audio_object: "pending-diarize.webm",
        fetch_token: "t",
        status: "queued",
        created_at: 1,
        updated_at: 1,
      },
    ])
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/pending-diarize.webm" }])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/pending-diarize.webm")).toBe(true)
  })

  it("keeps audio bytes an audio artifact row owns", async () => {
    // Agent-API audio artifacts store bytes in the per-file audio layout with
    // the artifact id standing in for the file id (schema.sql, 0064).
    await seed("artifacts", [artifactRow({ kind: "audio", audio_id: "clip.wav", r2_key: "unused" })])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/11111111-1111-1111-1111-111111111111/audio/clip.wav" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(
      bucket._has("projects/p1/files/11111111-1111-1111-1111-111111111111/audio/clip.wav"),
    ).toBe(true)
  })

  it("deletes an uploaded original whose artifacts row never landed", async () => {
    await seed("artifacts", [artifactRow()])
    const bucket = makeStubBucket([
      { key: "artifacts/p1/11111111-1111-1111-1111-111111111111" },
      { key: "artifacts/p1/22222222-2222-2222-2222-222222222222/original.usfm", size: 2048 },
    ])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })

    expect(bucket._has("artifacts/p1/11111111-1111-1111-1111-111111111111")).toBe(true)
    expect(bucket._has("artifacts/p1/22222222-2222-2222-2222-222222222222/original.usfm")).toBe(
      false,
    )
    expect(report.byNamespace.artifact).toEqual({ orphaned: 1, bytes: 2048 })
  })

  it("keeps an artifact whose key spells its UUID in upper case", async () => {
    // `uuid::text` comes back canonical lowercase. A key written in another
    // spelling must not read as orphaned: a false keep costs storage, a false
    // delete costs the user their uploaded original.
    const id = "33333333-3333-3333-3333-333333333333"
    await seed("artifacts", [artifactRow({ id, r2_key: `artifacts/p1/${id}` })])
    const bucket = makeStubBucket([{ key: `artifacts/p1/${id.toUpperCase()}` }])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })

    expect(report.orphaned).toBe(0)
    expect(bucket._has(`artifacts/p1/${id.toUpperCase()}`)).toBe(true)
  })

  it("never touches an object inside the grace period", async () => {
    // AC: the attach still in flight. Unreferenced, but too young to judge.
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/just-uploaded.wav", uploaded: FRESH },
    ])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })

    expect(report.skippedInGrace).toBe(1)
    expect(report.scanned).toBe(0)
    expect(report.orphaned).toBe(0)
    expect(bucket._has("projects/p1/files/f1/audio/just-uploaded.wav")).toBe(true)
  })

  it("leaves every namespace it does not own alone", async () => {
    const untouched = [
      "projects/p1/files/f1/tail/0001",
      "projects/p1/files/f1/checkpoints/snap",
      "projects/p1/files/f1/attachments/att-1.png",
      "projects/p1/files/f1/source/original.usfm",
      "gc/r2-gc-cursor.json",
    ]
    const bucket = makeStubBucket(untouched.map((key) => ({ key })))
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })

    expect(report.orphaned).toBe(0)
    expect(report.deleted).toBe(0)
    for (const key of untouched) expect(bucket._has(key)).toBe(true)
  })

  it("dry run reports counts and bytes and deletes nothing", async () => {
    // AC3.
    await seed("cell_audio", [take()])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-live.webm" },
      { key: "projects/p1/files/f1/audio/orphan-a.wav", size: 1000 },
      { key: "projects/p1/files/f1/audio/orphan-b.wav", size: 2000 },
    ])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW, dryRun: true })

    expect(report.dryRun).toBe(true)
    expect(report.orphaned).toBe(2)
    expect(report.bytes).toBe(3000)
    expect(report.deleted).toBe(0)
    expect(report.samples).toEqual([
      "projects/p1/files/f1/audio/orphan-a.wav",
      "projects/p1/files/f1/audio/orphan-b.wav",
    ])
    expect(bucket._keys()).toHaveLength(3)
    expect(formatR2GcReport(report)).toContain("dry-run")
  })

  it("deletes nothing for a project whose reference read fails", async () => {
    // The one unrecoverable bug in a sweep like this is reading a FAILED query
    // as "nothing is referenced". Fail closed instead.
    const exploding = {
      prepare() {
        return {
          bind() {
            return this
          },
          all() {
            return Promise.reject(new Error("connection reset"))
          },
        }
      },
    } as unknown as AquillaDb
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/take-live.webm" }])
    const report = await sweepOrphanedR2Objects(
      { SNAPSHOTS: bucket as unknown as R2Bucket, AQUILLA_PG: exploding },
      { now: NOW },
    )

    expect(report.projectsFailed).toBe(1)
    expect(report.orphaned).toBe(0)
    expect(report.deleted).toBe(0)
    expect(report.errors[0]).toContain("connection reset")
    expect(bucket._has("projects/p1/files/f1/audio/take-live.webm")).toBe(true)
  })

  it("refuses to sweep with no database handle", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const report = await sweepOrphanedR2Objects({ SNAPSHOTS: bucket as unknown as R2Bucket })

    expect(report.deleted).toBe(0)
    expect(report.errors[0]).toContain("AQUILLA_PG not bound")
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(true)
  })

  it("honours the R2_KEY_PREFIX used for preview isolation", async () => {
    await seed("cell_audio", [take()])
    const bucket = makeStubBucket([
      { key: "pr-42/projects/p1/files/f1/audio/take-live.webm" },
      { key: "pr-42/projects/p1/files/f1/audio/orphan.wav" },
      // Another prefix's object must be outside this sweep entirely.
      { key: "pr-99/projects/p1/files/f1/audio/orphan.wav" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket, { R2_KEY_PREFIX: "pr-42" }), { now: NOW })

    expect(bucket._has("pr-42/projects/p1/files/f1/audio/take-live.webm")).toBe(true)
    expect(bucket._has("pr-42/projects/p1/files/f1/audio/orphan.wav")).toBe(false)
    expect(bucket._has("pr-99/projects/p1/files/f1/audio/orphan.wav")).toBe(true)
  })

  it("stops at maxProjects and reports a cursor the next run resumes from", async () => {
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/orphan.wav" },
      { key: "projects/p2/files/f1/audio/orphan.wav" },
      { key: "projects/p3/files/f1/audio/orphan.wav" },
    ])
    const first = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW, maxProjects: 1 })
    expect(first.deleted).toBe(1)
    expect(first.truncated).toBe(true)
    expect(first.nextCursors.projects).toBe("projects/p1/")
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(false)
    expect(bucket._has("projects/p2/files/f1/audio/orphan.wav")).toBe(true)

    const second = await sweepOrphanedR2Objects(envFor(bucket), {
      now: NOW,
      maxProjects: 1,
      cursors: first.nextCursors,
    })
    expect(second.deleted).toBe(1)
    expect(bucket._has("projects/p2/files/f1/audio/orphan.wav")).toBe(false)
    expect(bucket._has("projects/p3/files/f1/audio/orphan.wav")).toBe(true)
  })

  it("clears the cursor once the listing has drained, so the next run restarts", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(report.truncated).toBe(false)
    expect(report.nextCursors.projects).toBeUndefined()
  })

  it("isolates projects from each other's reference sets", async () => {
    // p2 has an identically-named take; p1's row must not keep p2's bytes alive.
    await seed("cell_audio", [take()])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-live.webm" },
      { key: "projects/p2/files/f1/audio/take-live.webm" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })

    expect(bucket._has("projects/p1/files/f1/audio/take-live.webm")).toBe(true)
    expect(bucket._has("projects/p2/files/f1/audio/take-live.webm")).toBe(false)
  })

  it("tolerates a settings blob whose voices key is not an array", async () => {
    // A malformed blob must not throw the whole project into fail-closed; the
    // SQL guards jsonb_array_elements with a typeof check.
    await seed("project_settings", [
      { project_id: "p1", settings: JSON.stringify({ ttsSettings: { voices: {} } }) },
    ])
    const bucket = makeStubBucket([{ key: "projects/p1/voices/ref.webm" }])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })

    expect(report.projectsFailed).toBe(0)
    expect(report.orphaned).toBe(1)
  })
})

// Library step 2, slice 0. Undo brings a removed take back by choosing it
// (cell.audio.select un-deletes the row). The sweep used to keep only live
// rows' bytes, with its grace counted from the UPLOAD, so a take removed more
// than a day after it was made lost its audio the next night while Undo still
// offered it back. A removed take now keeps its audio for
// REMOVED_AUDIO_KEEP_MS after its removal (`deleted_ts`).
describe("a removed take keeps its audio while Undo can bring it back", () => {
  const DAY = 24 * 60 * 60 * 1000
  const KEY = "projects/p1/files/f1/audio/take-old.webm"
  let seq = 0

  async function project<K extends EventKind>(kind: K, payload: unknown, serverTs: number) {
    seq += 1
    const event = {
      id: `gc-evt-${seq}`,
      schemaVersion: 1,
      projectId: "p1",
      fileId: "f1",
      cellId: "GEN 1:1",
      parentId: null,
      kind,
      author: "sam",
      payload,
      clientTs: serverTs,
      serverTs,
      serverSeq: seq,
    } as PersistedEvent<K>
    const stmts: AquillaStatement[] = []
    buildEventProjectionStmts(tdb.db, event, stmts)
    await tdb.db.batch(stmts)
  }

  const row = async () =>
    (await tdb.pg.query<{ deleted: number; selected: number; deleted_ts: string | null }>(
      `SELECT deleted, selected, deleted_ts FROM cell_audio WHERE audio_id = 'take-old.webm'`,
    )).rows[0]

  it("survives the sweep the night after it is removed, and Undo brings back a take that still plays", async () => {
    // Recorded ten days ago, removed two days ago: past the upload grace,
    // well inside the keep window.
    const madeAt = NOW - 10 * DAY
    const removedAt = NOW - 2 * DAY
    await project("cell.audio.attach", { audioId: "take-old.webm", url: "frontier-audio://take-old.webm", slot: "recording", durationMs: 6_000 }, madeAt)
    await project("cell.audio.remove", { audioId: "take-old.webm" }, removedAt)
    expect(await row()).toMatchObject({ deleted: 1, selected: 0 })
    expect(Number((await row())!.deleted_ts)).toBe(removedAt)

    const bucket = makeStubBucket([{ key: KEY, uploaded: madeAt }])
    const report = await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(report.errors).toEqual([])
    expect(bucket._has(KEY)).toBe(true)

    // The Undo: choosing the removed take brings its row back, over bytes
    // that are still there.
    await project("cell.audio.select", { audioId: "take-old.webm", slot: "recording" }, NOW)
    expect(await row()).toMatchObject({ deleted: 0, selected: 1 })
    expect(bucket._has(KEY)).toBe(true)
  })

  it("is swept once the keep window has passed", async () => {
    const removedAt = NOW - REMOVED_AUDIO_KEEP_MS - DAY
    await project("cell.audio.attach", { audioId: "take-old.webm", url: "frontier-audio://take-old.webm", slot: "recording", durationMs: 6_000 }, removedAt - DAY)
    await project("cell.audio.remove", { audioId: "take-old.webm" }, removedAt)
    const bucket = makeStubBucket([{ key: KEY, uploaded: removedAt - DAY }])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has(KEY)).toBe(false)
  })

  it("keeps the audio of every take on a line deleted inside the window", async () => {
    const removedAt = NOW - 3 * DAY
    await project("cell.audio.attach", { audioId: "take-old.webm", url: "frontier-audio://take-old.webm", slot: "recording", durationMs: 6_000 }, NOW - 10 * DAY)
    await project("source.cell.delete", {}, removedAt)
    expect(await row()).toMatchObject({ deleted: 1 })
    expect(Number((await row())!.deleted_ts)).toBe(removedAt)
    const bucket = makeStubBucket([{ key: KEY }])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has(KEY)).toBe(true)
  })

  it("removing a take again keeps the first removal's time", async () => {
    const first = NOW - REMOVED_AUDIO_KEEP_MS - DAY
    await project("cell.audio.attach", { audioId: "take-old.webm", url: "frontier-audio://take-old.webm", slot: "recording", durationMs: 6_000 }, first - DAY)
    await project("cell.audio.remove", { audioId: "take-old.webm" }, first)
    await project("cell.audio.remove", { audioId: "take-old.webm" }, NOW - DAY)
    expect(Number((await row())!.deleted_ts)).toBe(first)
  })

  it("keeps a cut piece's shared bytes and a voice clip while a removed take that names them is restorable", async () => {
    await seed("cell_audio", [
      take({ audio_id: "take-orig-p2.webm", url: "frontier-audio://take-orig.webm", piece_of: "take-orig.webm", reference_audio_id: "ref-source.webm", deleted: 1, deleted_ts: NOW - 5 * DAY }),
    ])
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/take-orig.webm" },
      { key: "projects/p1/voices/ref-source.webm" },
    ])
    await sweepOrphanedR2Objects(envFor(bucket), { now: NOW })
    expect(bucket._has("projects/p1/files/f1/audio/take-orig.webm")).toBe(true)
    expect(bucket._has("projects/p1/voices/ref-source.webm")).toBe(true)
  })

  it("gives a take removed before the removal time was recorded its window from one fixed day, then collects it", async () => {
    await seed("cell_audio", [take({ audio_id: "take-old.webm", url: "frontier-audio://take-old.webm", deleted: 1, deleted_ts: null })])
    const bucket = makeStubBucket([{ key: KEY }])
    await sweepOrphanedR2Objects(envFor(bucket), { now: REMOVED_BEFORE_STAMPS_TS + REMOVED_AUDIO_KEEP_MS - DAY })
    expect(bucket._has(KEY)).toBe(true)
    await sweepOrphanedR2Objects(envFor(bucket), { now: REMOVED_BEFORE_STAMPS_TS + REMOVED_AUDIO_KEEP_MS + DAY })
    expect(bucket._has(KEY)).toBe(false)
  })
})

describe("runR2GcSweep", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(console, "log").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })

  it("matches the cron expression declared in wrangler.toml", () => {
    expect(R2_GC_CRON).toBe("17 3 * * *")
  })

  it("R2_GC_MODE=off skips the sweep entirely", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const report = await runR2GcSweep(envFor(bucket, { R2_GC_MODE: "off" }), { now: NOW })

    expect(report).toBeNull()
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(true)
  })

  it("R2_GC_MODE=dry-run reports without deleting", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const report = await runR2GcSweep(envFor(bucket, { R2_GC_MODE: "dry-run" }), { now: NOW })

    expect(report?.dryRun).toBe(true)
    expect(report?.orphaned).toBe(1)
    expect(report?.deleted).toBe(0)
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(true)
  })

  it("refuses to sweep when the profile and the worker name disagree", async () => {
    // A development-profile deploy carrying the production worker name is
    // exactly the mismatch that would GC the wrong environment's media.
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const report = await runR2GcSweep(
      envFor(bucket, {
        ENVIRONMENT: "development",
        DEPLOYMENT_WORKER_NAME: "aquilla-sync-worker",
      }),
      { now: NOW },
    )

    expect(report).toBeNull()
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(true)
  })

  it("sweeps when the deployed profile and worker name agree", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const report = await runR2GcSweep(
      envFor(bucket, {
        ENVIRONMENT: "development",
        DEPLOYMENT_WORKER_NAME: "aquilla-sync-worker-dev",
      }),
      { now: NOW },
    )

    expect(report?.deleted).toBe(1)
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(false)
  })

  it("persists the cursor it stopped at and resumes from it next run", async () => {
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/orphan.wav" },
      { key: "projects/p2/files/f1/audio/orphan.wav" },
    ])
    const first = await runR2GcSweep(envFor(bucket), { now: NOW, maxProjects: 1 })
    expect(first?.nextCursors.projects).toBe("projects/p1/")
    expect(await readGcCursors(envFor(bucket))).toEqual({ projects: "projects/p1/" })
    expect(bucket._has("projects/p2/files/f1/audio/orphan.wav")).toBe(true)

    // No cursor passed in — it must come off the bucket.
    const second = await runR2GcSweep(envFor(bucket), { now: NOW, maxProjects: 1 })
    expect(second?.deleted).toBe(1)
    expect(bucket._has("projects/p2/files/f1/audio/orphan.wav")).toBe(false)
  })

  it("the cursor object itself is never swept", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    await writeGcCursors(envFor(bucket), { projects: "projects/p1/" })
    await runR2GcSweep(envFor(bucket), { now: NOW })
    expect(bucket._has("gc/r2-gc-cursor.json")).toBe(true)
  })

  it("treats a corrupt cursor object as 'start from the top'", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    await bucket.put("gc/r2-gc-cursor.json", "not json{")
    expect(await readGcCursors(envFor(bucket))).toEqual({})

    const report = await runR2GcSweep(envFor(bucket), { now: NOW })
    expect(report?.deleted).toBe(1)
  })

  it("skips the sweep rather than guessing when HYPERDRIVE is unbound too", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const report = await runR2GcSweep({ SNAPSHOTS: bucket as unknown as R2Bucket }, { now: NOW })

    expect(report).toBeNull()
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(true)
  })
})

describe("POST /admin/r2-gc", () => {
  // The route is operator-only and destructive by default, so the gates matter
  // as much as the report.
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(console, "log").mockImplementation(() => {})
  })

  const req = (url: string, method = "POST", auth = `Bearer ${ADMIN}`) =>
    new Request(`https://sync.example${url}`, { method, headers: { Authorization: auth } })

  const adminEnv = (bucket: StubBucket, over: Record<string, unknown> = {}) =>
    envFor(bucket, { ADMIN_SECRET: ADMIN, ...over })

  it("rejects a caller without the admin bearer", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const res = await handleAdminRequest(
      req("/admin/r2-gc", "POST", "Bearer nope"),
      adminEnv(bucket),
    )

    expect(res?.status).toBe(401)
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(true)
  })

  it("is POST-only — a GET must not be able to trigger a destructive sweep", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const res = await handleAdminRequest(req("/admin/r2-gc", "GET"), adminEnv(bucket))

    expect(res?.status).toBe(405)
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(true)
  })

  it("?dryRun=1 returns a reviewable report and deletes nothing", async () => {
    const bucket = makeStubBucket([
      { key: "projects/p1/files/f1/audio/orphan-a.wav", size: 2048 },
      { key: "projects/p1/files/f1/audio/orphan-b.wav", size: 2048 },
    ])
    const res = await handleAdminRequest(req("/admin/r2-gc?dryRun=1"), adminEnv(bucket))
    const body = (await res!.json()) as {
      ok: boolean
      summary: string
      report: { dryRun: boolean; orphaned: number; bytes: number; deleted: number; samples: string[] }
    }

    expect(res?.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.report.dryRun).toBe(true)
    expect(body.report.orphaned).toBe(2)
    expect(body.report.bytes).toBe(4096)
    expect(body.report.deleted).toBe(0)
    expect(body.report.samples).toHaveLength(2)
    expect(body.summary).toContain("dry-run")
    expect(bucket._has("projects/p1/files/f1/audio/orphan-a.wav")).toBe(true)
  })

  it("without dryRun it actually sweeps", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const res = await handleAdminRequest(req("/admin/r2-gc"), adminEnv(bucket))
    const body = (await res!.json()) as { report: { deleted: number } }

    expect(body.report.deleted).toBe(1)
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(false)
  })

  it("?graceHours widens the grace period so recent objects are spared", async () => {
    // The admin route has no injectable clock, so this one dates the object
    // against the real one: a week old, which the default 24h grace would
    // collect and a 30-day grace must not.
    const bucket = makeStubBucket([
      {
        key: "projects/p1/files/f1/audio/orphan.wav",
        uploaded: Date.now() - 7 * 24 * 60 * 60 * 1000,
      },
    ])
    const res = await handleAdminRequest(req("/admin/r2-gc?graceHours=720"), adminEnv(bucket))
    const body = (await res!.json()) as { report: { deleted: number; skippedInGrace: number } }

    expect(body.report.deleted).toBe(0)
    expect(body.report.skippedInGrace).toBe(1)
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(true)
  })

  it("reports a skipped sweep as 503 rather than a clean empty result", async () => {
    const bucket = makeStubBucket([{ key: "projects/p1/files/f1/audio/orphan.wav" }])
    const res = await handleAdminRequest(
      req("/admin/r2-gc"),
      adminEnv(bucket, { R2_GC_MODE: "off" }),
    )

    expect(res?.status).toBe(503)
    expect(bucket._has("projects/p1/files/f1/audio/orphan.wav")).toBe(true)
  })
})

describe("playedObject", () => {
  it("reads the object a take plays from either url form, and nothing else", async () => {
    const { playedObject } = await import("../r2-gc")
    expect(playedObject("frontier-audio://a.webm")).toEqual({ fileId: null, name: "a.webm" })
    expect(playedObject("/audio/p1/f%201/a.webm")).toEqual({ fileId: "f 1", name: "a.webm" })
    expect(playedObject("https://example.org/a.mp3")).toBeNull()
    expect(playedObject("frontier-audio://../x")).toBeNull()
    expect(playedObject(null)).toBeNull()
  })
})
