// The sample project's recordings: Psalms 1 has takes in every audio state (approved, waiting for approval, two
// takes, none), so Listen and the recorder have something to show. Their sound files are `sample-<line>.m4a` in the
// phone's takes folder; when a file isn't there (a fresh install), playing it says so instead of failing silently.

import type { AudioData, Take } from './audio'

/** A speech-like waveform: words as bumps, short pauses between them. Deterministic per seed. */
export function samplePeaks(seed: number, count = 96): number[] {
  let x = seed * 9301 + 49297
  const rand = () => {
    x = (x * 9301 + 49297) % 233280
    return x / 233280
  }
  const out: number[] = []
  let word = 0
  for (let i = 0; i < count; i++) {
    if (word <= 0) word = 3 + Math.floor(rand() * 7)
    word -= 1
    const pause = word === 0 || rand() < 0.06
    out.push(pause ? 0.05 + rand() * 0.06 : 0.3 + rand() * 0.65)
  }
  return out
}

export function makeSampleAudio(dir: string, now = Date.now()): AudioData {
  const HOUR = 3600 * 1000
  const take = (lineId: string, n: number, opts: Partial<Take> & { dur: number }): Take => ({
    id: `sample-${lineId}-${n}`,
    lineId,
    name: `Take ${n}`,
    by: 'bob',
    at: now - (10 - n) * HOUR,
    file: `${dir}/sample-${lineId}${n > 1 ? `-${n}` : ''}.m4a`,
    url: `sample://takes/sample-${lineId}-${n}`,
    format: 'm4a',
    durationSec: opts.dur,
    sizeBytes: Math.round(opts.dur * 8200),
    trim: [0, opts.dur],
    peaks: samplePeaks(lineId.length * 31 + n * 7 + opts.dur),
    approvals: [],
    track: 'main',
    history: [{ what: 'Recorded on a phone', by: 'bob', at: now - (10 - n) * HOUR }],
    ...opts,
  })
  const t11 = take('ps1.1', 1, { dur: 5.1, approvals: [{ by: 'carol', at: now - 5 * HOUR }], libraryId: 'lib-ps1.1' })
  const t12 = take('ps1.2', 1, { dur: 4.2, approvals: [{ by: 'carol', at: now - 4 * HOUR }] })
  const t13 = take('ps1.3', 1, { dur: 6.9 })
  const t14a = take('ps1.4', 1, { dur: 4.0 })
  const t14b = take('ps1.4', 2, { dur: 3.7, by: 'alice', name: 'Take 2' })
  // Psalms 2 (the timed file with the demo film) borrows the Psalms 1 sound files: one runs long, one is approved
  const t21 = take('ps2.1', 1, { dur: 5.1, file: `${dir}/sample-ps1.1.m4a` })
  const t22 = take('ps2.2', 1, { dur: 4.2, file: `${dir}/sample-ps1.2.m4a`, approvals: [{ by: 'carol', at: now - 3 * HOUR }] })
  const t23 = take('ps2.3', 1, { dur: 3.7, file: `${dir}/sample-ps1.4-2.m4a`, by: 'alice' })
  return {
    takes: { 'ps1.1': [t11], 'ps1.2': [t12], 'ps1.3': [t13], 'ps1.4': [t14b, t14a], 'ps2.1': [t21], 'ps2.2': [t22], 'ps2.3': [t23] },
    plays: { 'ps1.1': t11.id, 'ps1.2': t12.id, 'ps1.3': t13.id, 'ps1.4': t14b.id, 'ps2.1': t21.id, 'ps2.2': t22.id, 'ps2.3': t23.id },
    tracks: [
      { id: 'main', name: 'Main track' },
      { id: 'narrator', name: 'Narrator track' },
    ],
    policy: { selfApprove: true, approvalsNeeded: 1 },
    // Psalms 2 stands in for a timed file (a read-along film): each verse has its place and length in the film
    windows: Object.fromEntries([3.5, 4.2, 5.0, 6.1, 4.4, 5.2, 4.8, 5.5, 3.9, 4.6, 4.1, 6.0].map((len, i, all) => {
      const start = 2 + all.slice(0, i).reduce((s, x) => s + x + 0.6, 0)
      return [`ps2.${i + 1}`, [Math.round(start * 10) / 10, Math.round((start + len) * 10) / 10] as [number, number]]
    })),
    // English recordings of the source for Psalms 2 (made with the Mac's own voice; tools/audio-samples/source-*.m4a),
    // so its timeline has all four tracks: Lines, Orrin, English, Film pictures
    sources: Object.fromEntries([3.24, 4.06, 3.76, 4.06, 3.73, 3.32, 4.65, 5.2, 3.69, 4.26, 3.45, 6.04].map((dur, i) => [
      `ps2.${i + 1}`,
      { file: `${dir}/source-ps2.${i + 1}.m4a`, url: `sample://sources/ps2.${i + 1}`, durationSec: dur, peaks: samplePeaks(700 + i * 13, Math.round(dur * 20)) },
    ])),
    // The organization's Library: three recordings (one already placed on Psalms 1:1) and two AI voices. The sound
    // files are the sample takes' own; the voices' samples too
    library: {
      recordings: [
        { id: 'lib-ps1.1', name: 'Psalms 1:1, take 1', by: 'bob', at: now - 30 * HOUR, file: `${dir}/sample-ps1.1.m4a`, url: 'sample://library/ps1.1', format: 'm4a', durationSec: 5.1, sizeBytes: 41_800, peaks: samplePeaks(911) },
        { id: 'lib-ps1.3b', name: 'Psalms 1:3, take 2', by: 'alice', at: now - 26 * HOUR, file: `${dir}/sample-ps1.3.m4a`, url: 'sample://library/ps1.3b', format: 'm4a', durationSec: 6.9, sizeBytes: 56_600, peaks: samplePeaks(913) },
        { id: 'lib-ps2.6', name: 'Psalms 2:6, read by Carol', by: 'carol', at: now - 20 * HOUR, file: `${dir}/sample-ps1.4.m4a`, url: 'sample://library/ps2.6', format: 'm4a', durationSec: 4.0, sizeBytes: 32_800, peaks: samplePeaks(917) },
      ],
      voices: [
        { id: 'voice-narrator', name: 'Narrator (Alice)', role: 'Narrator', from: 'alice', sample: `${dir}/sample-ps1.2.m4a`, speed: 'Normal', delivery: 'Balanced', quality: 'Standard', language: 'Orrin', description: 'Trained from 14 approved takes' },
        { id: 'voice-shepherd', name: 'Shepherd', role: 'Character', sample: `${dir}/sample-ps1.4-2.m4a`, speed: 'Slower', delivery: 'Calm', quality: 'Standard', language: 'Orrin', description: 'An older man, warm and unhurried' },
      ],
    },
    // A made-up demo film for Psalms 2 (tools/film-sample in the hand-off folder): a still and a strip of small
    // pictures sit beside it, so the media screen can show them without loading the film
    films: {
      ps2: {
        name: 'The Two Paths (demo film)',
        file: `${dir}/demo-film.mp4`,
        url: 'sample://films/demo-film',
        still: `${dir}/demo-film-still.jpg`,
        thumbs: `${dir}/demo-film-thumbs.jpg`,
        thumbEvery: 2,
        thumbCount: 34,
        durationSec: 68,
        sizeBytes: 609_394,
      },
    },
  }
}
