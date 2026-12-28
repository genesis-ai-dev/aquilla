// A known signal for the waveform tests: speech-like syllables, pauses, a quiet word and a sine sweep, as a WAV.

export const RATE = 48000

/** 9 s: a quiet word, then syllables with pauses, a sweep, then silence to the end (the S23 take's shape). */
export function speechLike(seconds = 9, rate = RATE): Int16Array {
  const s = new Int16Array(Math.round(seconds * rate))
  let seed = 7
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const burst = (from: number, len: number, amp: number, f0: number) => {
    const a = Math.round(from * rate)
    const n = Math.round(len * rate)
    for (let i = 0; i < n && a + i < s.length; i++) {
      const t = i / rate
      // a syllable: quick rise, slower fall, voiced (a fundamental and two harmonics) with a little noise
      const env = Math.sin((Math.PI * i) / n) ** 0.6 * Math.exp((-1.5 * i) / n)
      const v = Math.sin(2 * Math.PI * f0 * t) * 0.6 + Math.sin(2 * Math.PI * 2 * f0 * t) * 0.25 + Math.sin(2 * Math.PI * 3 * f0 * t) * 0.1 + (rnd() - 0.5) * 0.1
      s[a + i] = Math.max(-32767, Math.min(32767, Math.round(v * env * amp * 32767)))
    }
  }
  burst(0.4, 0.2, 0.08, 160)
  let t = 2.0
  while (t < 5.2) {
    const len = 0.12 + rnd() * 0.18
    burst(t, len, 0.35 + rnd() * 0.55, 140 + rnd() * 60)
    t += len + (rnd() < 0.25 ? 0.25 : 0.03)
  }
  // a rising sweep, 200 Hz to 4 kHz, at a steady level
  const a = Math.round(5.6 * rate)
  const n = Math.round(0.8 * rate)
  for (let i = 0; i < n; i++) {
    const tt = i / rate
    s[a + i] = Math.round(Math.sin(2 * Math.PI * (200 * tt + ((4000 - 200) * tt * tt) / 1.6)) * 0.3 * 32767 * Math.min(1, i / 2000, (n - i) / 2000))
  }
  return s
}

export function wavBytes(samples: Int16Array, rate = RATE): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2)
  const v = new DataView(out.buffer)
  const str = (o: number, x: string) => [...x].forEach((c, i) => (out[o + i] = c.charCodeAt(0)))
  str(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  str(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  str(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, samples[i]!, true)
  return out
}

