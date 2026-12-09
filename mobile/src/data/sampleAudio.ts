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
  const t11 = take('ps1.1', 1, { dur: 5.1, approvals: [{ by: 'carol', at: now - 5 * HOUR }] })
  const t12 = take('ps1.2', 1, { dur: 4.2, approvals: [{ by: 'carol', at: now - 4 * HOUR }] })
  const t13 = take('ps1.3', 1, { dur: 6.9 })
  const t14a = take('ps1.4', 1, { dur: 4.0 })
  const t14b = take('ps1.4', 2, { dur: 3.7, by: 'alice', name: 'Take 2' })
  return {
    takes: { 'ps1.1': [t11], 'ps1.2': [t12], 'ps1.3': [t13], 'ps1.4': [t14b, t14a] },
    plays: { 'ps1.1': t11.id, 'ps1.2': t12.id, 'ps1.3': t13.id, 'ps1.4': t14b.id },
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
  }
}
