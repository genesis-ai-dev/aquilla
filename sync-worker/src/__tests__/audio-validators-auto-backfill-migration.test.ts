// AQU-2733 — the one-time data fix (db/postgres/rollout/
// aqu2733-validators-auto-backfill.sql) marks the recorder votes the app cast before
// 0214 shipped as automatic.
//
// WHY: a fresh recording gets its recorder's approval from the app (AQU-490).
// From 0214 on the app says so on the vote (`auto: true`), but every take
// recorded before that carries an unmarked vote, which the transcript check
// counts as a person's approval. Those are the recordings Jade's team
// reported (Patani Malay, Nov 23): correct takes with no "words differ" line
// to catch a misread verse, because the app had "approved" them.
//
// Marking too much would be worse than marking too little: a vote a person
// gave on purpose would stop counting. So a vote is marked only when its own
// logged event shows it is the app's: sent by the take's recorder, with no
// `auto` key of its own (a client that has the key already said which),
// within 1 s on the same device clock of the take's first attach, and that
// first attach is a recording (not a transcript save, a cut piece's words, a
// Station version, a generated voice or programme audio). The app's vote
// follows its recording by a few milliseconds (2-10 ms measured on the Nov 27
// evidence pass, dev's own recorder); a person's click needs far longer.
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { makeTestDb, type TestDb } from "./helpers/pg-test-db"

const MIGRATION = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../db/postgres/rollout/aqu2733-validators-auto-backfill.sql",
  ),
  "utf8",
)

const PROJECT = "proj-0215"
const FILE = "file-1"

let t: TestDb | undefined
afterEach(async () => {
  await t?.close()
  t = undefined
})

let seq = 0
async function event(
  td: TestDb,
  e: { cell: string; kind: string; author: string; payload: Record<string, unknown>; clientTs: number; serverTs: number },
): Promise<void> {
  seq += 1
  await td.pg.query(
    `INSERT INTO events (id, schema_version, project_id, file_id, cell_id, kind, author, payload, client_ts, server_ts, server_seq)
     VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [`ev-${seq}`, PROJECT, FILE, e.cell, e.kind, e.author, JSON.stringify(e.payload), e.clientTs, e.serverTs, seq],
  )
}

async function take(td: TestDb, cell: string, audioId: string, recorder: string, url = `https://r2.test/${audioId}`): Promise<void> {
  await td.pg.query(
    `INSERT INTO cell_audio (project_id, file_id, cell_id, audio_id, slot, url, event_id, created_ts, role, created_by, selected)
     VALUES ($1, $2, $3, $4, 'main', $5, 'ev-take-' || $4, 1000, 'dub', $6, 1)`,
    [PROJECT, FILE, cell, audioId, url, recorder],
  )
}

async function vote(td: TestDb, cell: string, audioId: string, username: string, decidedTs: number, auto = false): Promise<void> {
  await td.pg.query(
    `INSERT INTO cell_audio_validators (project_id, file_id, cell_id, audio_id, username, decided_ts, auto)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [PROJECT, FILE, cell, audioId, username, decidedTs, auto],
  )
}

/** A recording as the pre-0214 recorder made it: attach, then its own vote ms later. */
async function recorded(
  td: TestDb,
  o: { cell: string; audioId: string; recorder: string; attachClientTs: number; voteClientTs: number; voteServerTs: number; attachExtra?: Record<string, unknown>; votePayload?: Record<string, unknown> },
): Promise<void> {
  await take(td, o.cell, o.audioId, o.recorder)
  await event(td, {
    cell: o.cell, kind: "cell.audio.attach", author: o.recorder,
    payload: { audioId: o.audioId, url: `https://r2.test/${o.audioId}`, slot: "main", label: "Take 1", durationMs: 3200, mimeType: "audio/wav", ...o.attachExtra },
    clientTs: o.attachClientTs, serverTs: o.attachClientTs + 300,
  })
  await event(td, {
    cell: o.cell, kind: "cell.audio.validate", author: o.recorder,
    payload: o.votePayload ?? { audioId: o.audioId },
    clientTs: o.voteClientTs, serverTs: o.voteServerTs,
  })
  await vote(td, o.cell, o.audioId, o.recorder, o.voteServerTs)
}

async function autoOf(td: TestDb): Promise<Record<string, boolean>> {
  const { rows } = await td.pg.query<{ k: string; auto: boolean; decided_ts: string }>(
    `SELECT cell_id || '/' || audio_id || '/' || username AS k, auto, decided_ts::text AS decided_ts
       FROM cell_audio_validators WHERE project_id = $1 ORDER BY 1`,
    [PROJECT],
  )
  return Object.fromEntries(rows.map((r) => [r.k, r.auto]))
}

describe("rollout aqu2733-validators-auto-backfill", () => {
  it("marks only the recorder votes the app cast on a fresh take, and is safe to re-run", async () => {
    const td = (t = await makeTestDb())

    // 1. The reported case: recorded, the app's vote 40 ms later.
    await recorded(td, { cell: "c1", audioId: "a1.webm", recorder: "jade", attachClientTs: 10_000, voteClientTs: 10_040, voteServerTs: 10_500 })
    // 2. Recorded offline and sent an hour later: the device clocks still agree.
    await recorded(td, { cell: "c2", audioId: "a2.webm", recorder: "jade", attachClientTs: 20_000, voteClientTs: 20_030, voteServerTs: 3_620_000 })
    // 3. The recorder approved it on purpose, a minute after recording.
    await recorded(td, { cell: "c3", audioId: "a3.webm", recorder: "jade", attachClientTs: 30_000, voteClientTs: 90_000, voteServerTs: 90_400 })
    // 4. Somebody else's vote right after the take was made is a person's.
    await take(td, "c4", "a4.webm", "jade")
    await event(td, { cell: "c4", kind: "cell.audio.attach", author: "jade", payload: { audioId: "a4.webm", url: "https://r2.test/a4.webm" }, clientTs: 40_000, serverTs: 40_300 })
    await event(td, { cell: "c4", kind: "cell.audio.validate", author: "ana", payload: { audioId: "a4.webm" }, clientTs: 40_050, serverTs: 40_400 })
    await vote(td, "c4", "a4.webm", "ana", 40_400)
    // 5. The app's vote was taken back and given again later: the standing vote is the later one.
    await recorded(td, { cell: "c5", audioId: "a5.webm", recorder: "jade", attachClientTs: 50_000, voteClientTs: 50_020, voteServerTs: 50_300 })
    await event(td, { cell: "c5", kind: "cell.audio.unvalidate", author: "jade", payload: { audioId: "a5.webm" }, clientTs: 70_000, serverTs: 70_300 })
    await event(td, { cell: "c5", kind: "cell.audio.validate", author: "jade", payload: { audioId: "a5.webm" }, clientTs: 71_000, serverTs: 71_300 })
    await td.pg.query(`UPDATE cell_audio_validators SET decided_ts = 71300 WHERE cell_id = 'c5'`)
    // 1b. The transcription's re-attach lands ~800 ms after the recording; the first attach is still the recording.
    await event(td, { cell: "c1", kind: "cell.audio.attach", author: "jade", payload: { audioId: "a1.webm", url: "https://r2.test/a1.webm", wordsOnly: true, timings: [], asr: { text: "x" } }, clientTs: 10_800, serverTs: 11_000 })
    // 6. A piece of a cut, approved by the person who cut it, at once.
    await recorded(td, { cell: "c6", audioId: "a6.webm", recorder: "jade", attachClientTs: 60_000, voteClientTs: 60_500, voteServerTs: 60_900, attachExtra: { pieceOf: "a0.webm" } })
    // 7. A vote that already says what it is (a client with the marker) is left alone.
    await recorded(td, { cell: "c7", audioId: "a7.webm", recorder: "jade", attachClientTs: 70_000, voteClientTs: 70_010, voteServerTs: 70_200, votePayload: { audioId: "a7.webm", auto: false } })
    // 8. A vote for a different take than the one just attached.
    await take(td, "c8", "a8.webm", "jade")
    await event(td, { cell: "c8", kind: "cell.audio.attach", author: "jade", payload: { audioId: "other.webm", url: "https://r2.test/other.webm" }, clientTs: 80_000, serverTs: 80_300 })
    await event(td, { cell: "c8", kind: "cell.audio.validate", author: "jade", payload: { audioId: "a8.webm" }, clientTs: 80_010, serverTs: 80_400 })
    await vote(td, "c8", "a8.webm", "jade", 80_400)
    // 9. The recorder approved it on purpose seconds after a later re-attach
    //    (a trim), long after the take was first made.
    await recorded(td, { cell: "c9", audioId: "a9.webm", recorder: "jade", attachClientTs: 90_000, voteClientTs: 400_000, voteServerTs: 400_300 })
    await event(td, { cell: "c9", kind: "cell.audio.attach", author: "jade", payload: { audioId: "a9.webm", url: "https://r2.test/a9.webm", trimStartMs: 100 }, clientTs: 399_000, serverTs: 399_300 })
    // 11. A real cut piece has no attach of its own; its first attach is the
    //     words of a transcript correction, and the recorder approves it at once.
    await take(td, "c11", "a11.webm", "jade")
    await event(td, { cell: "c11", kind: "cell.audio.attach", author: "jade", payload: { audioId: "a11.webm", url: "https://r2.test/a11.webm", wordsOnly: true, timings: [{ word: "x" }] }, clientTs: 110_000, serverTs: 110_300 })
    await event(td, { cell: "c11", kind: "cell.audio.validate", author: "jade", payload: { audioId: "a11.webm" }, clientTs: 110_300, serverTs: 110_600 })
    await vote(td, "c11", "a11.webm", "jade", 110_600)
    // 12. A Station version saved, then approved right away with the button beside Save.
    await recorded(td, { cell: "c12", audioId: "a12.webm", recorder: "jade", attachClientTs: 120_000, voteClientTs: 120_400, voteServerTs: 120_700, attachExtra: { referenceAudioId: "a0.webm", versionChanges: ["noise"] } })
    // 13. A generated voice approved at once by the person who made it.
    await recorded(td, { cell: "c13", audioId: "a13.webm", recorder: "jade", attachClientTs: 130_000, voteClientTs: 130_300, voteServerTs: 130_600, attachExtra: { voiceId: "voice-1" } })
    // 14. A recording approved by hand 1.5 s after it was made: a person's click.
    await recorded(td, { cell: "c14", audioId: "a14.webm", recorder: "jade", attachClientTs: 140_000, voteClientTs: 141_500, voteServerTs: 141_800 })
    // 15. Programme audio attached as source.
    await recorded(td, { cell: "c15", audioId: "a15.webm", recorder: "jade", attachClientTs: 150_000, voteClientTs: 150_005, voteServerTs: 150_300, attachExtra: { role: "source" } })
    // 16. A selection approve that names where it came from, at once.
    await recorded(td, { cell: "c16", audioId: "a16.webm", recorder: "jade", attachClientTs: 160_000, voteClientTs: 160_005, voteServerTs: 160_300, votePayload: { audioId: "a16.webm", surface: "selection" } })
    // 17. The recorder's own vote naming itself.
    await recorded(td, { cell: "c17", audioId: "a17.webm", recorder: "jade", attachClientTs: 170_000, voteClientTs: 170_005, voteServerTs: 170_300, votePayload: { audioId: "a17.webm", surface: "recorder" } })
    // 10. Already marked by a 0214 client: stays marked.
    await take(td, "c10", "a10.webm", "jade")
    await vote(td, "c10", "a10.webm", "jade", 100_000, true)

    await td.pg.exec(MIGRATION)
    const after = await autoOf(td)
    expect(after).toEqual({
      "c1/a1.webm/jade": true,
      "c10/a10.webm/jade": true,
      "c11/a11.webm/jade": false,
      "c12/a12.webm/jade": false,
      "c13/a13.webm/jade": false,
      "c14/a14.webm/jade": false,
      "c15/a15.webm/jade": false,
      "c16/a16.webm/jade": false,
      "c17/a17.webm/jade": true,
      "c2/a2.webm/jade": true,
      "c3/a3.webm/jade": false,
      "c4/a4.webm/ana": false,
      "c5/a5.webm/jade": false,
      "c6/a6.webm/jade": false,
      "c7/a7.webm/jade": false,
      "c8/a8.webm/jade": false,
      "c9/a9.webm/jade": false,
    })

    // A correction, not a vote: the time of each vote stays.
    const { rows } = await td.pg.query<{ decided_ts: string }>(
      `SELECT decided_ts::text AS decided_ts FROM cell_audio_validators WHERE cell_id = 'c1'`,
    )
    expect(rows[0].decided_ts).toBe("10500")

    await td.pg.exec(MIGRATION)
    expect(await autoOf(td)).toEqual(after)
  })
})
