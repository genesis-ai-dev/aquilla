// AQU-2501 (stage 1): a long recording read a window at a time. Each window's
// clip must hold exactly the recording's own samples from the second it says
// it starts at, or a take played across a join would skip or repeat a moment.
// The fixtures carry their own position — a WAV's samples their frame number,
// an MP3's frames their ordinal — so these check where each window really
// falls in the recording, not what the arithmetic says it should.

import { describe, expect, it } from "vitest"
import { MP3_EDGE_FRAMES, mp3Windows, pcm16Bytes, pcm16Window, toPcm16, WAV_HEAD_BYTES, WINDOW_EDGE_SEC, wavWindows } from "./memory-windows"
import { decodeWavFixture, FIXTURE_WAV_RATE, wavFixtureBytes } from "./__fixtures__/wav-recording"
import { buildMp3Fixture, fixtureFrameOrdinal, FIXTURE_FRAME_BYTES, FIXTURE_ID3_BYTES, FIXTURE_SAMPLES_PER_FRAME, FIXTURE_SAMPLE_RATE } from "./__fixtures__/mp3-stream"

const W = 8

describe("a long WAV, a window at a time", () => {
  const SEC = 110
  const range = async (a: number, b: number) => wavFixtureBytes("rec", SEC, a, b)
  const cutter = () => wavWindows(wavFixtureBytes("rec", SEC, 0, WAV_HEAD_BYTES)!, SEC, range)!

  it("knows its length from its header", () => {
    expect(cutter().durationSec).toBeCloseTo(SEC, 6)
  })

  it("each window's clip starts on the recording frame its second names, and runs an edge past its end", async () => {
    const c = cutter()
    for (const k of [0, 1, 7, 13]) {
      const read = c.read(k, W)!
      const decoded = decodeWavFixture((await read.clip())!.slice().buffer)!
      expect(decoded.id).toBe("rec")
      // Its first sample IS the recording frame at `fromSec`, and that is an
      // edge before the window (none before the recording's start).
      expect(decoded.frameAt(0)).toBe(Math.round(read.fromSec * FIXTURE_WAV_RATE))
      expect(read.fromSec).toBeCloseTo(Math.max(0, k * W - WINDOW_EDGE_SEC), 4)
      // …and it reaches the window's end and an edge more (or the recording's).
      const last = decoded.frameAt(decoded.length - 1) + 1
      expect(last).toBe(Math.min(SEC * FIXTURE_WAV_RATE, (k + 1) * W * FIXTURE_WAV_RATE + Math.round(WINDOW_EDGE_SEC * FIXTURE_WAV_RATE)))
    }
  })

  it("two windows overlap at their join, holding the same frames there", async () => {
    const c = cutter()
    const a = decodeWavFixture((await c.read(2, W)!.clip())!.slice().buffer)!
    const b = decodeWavFixture((await c.read(3, W)!.clip())!.slice().buffer)!
    const join = 3 * W * FIXTURE_WAV_RATE
    const inA = join - Math.round(c.read(2, W)!.fromSec * FIXTURE_WAV_RATE)
    const inB = join - Math.round(c.read(3, W)!.fromSec * FIXTURE_WAV_RATE)
    expect(a.frameAt(inA)).toBe(join)
    expect(b.frameAt(inB)).toBe(join)
  })

  it("the last window is what is left; past the end there is none", async () => {
    const c = cutter()
    const k = Math.floor(SEC / W)
    const last = decodeWavFixture((await c.read(k, W)!.clip())!.slice().buffer)!
    expect(last.frameAt(last.length - 1)).toBe(SEC * FIXTURE_WAV_RATE - 1)
    expect(c.read(k + 1, W)).toBeNull()
  })

  it("reads only the window's bytes, never the rest of the file", async () => {
    const asked: [number, number][] = []
    const c = wavWindows(wavFixtureBytes("rec", SEC, 0, WAV_HEAD_BYTES)!, SEC, async (a, b) => { asked.push([a, b]); return wavFixtureBytes("rec", SEC, a, b) })!
    await c.read(5, W)!.clip()
    expect(asked).toHaveLength(1)
    const [a, b] = asked[0]
    // (8 s + two edges) of 16-bit stereo at 48 kHz.
    expect(b - a).toBe(Math.round((W + 2 * WINDOW_EDGE_SEC) * FIXTURE_WAV_RATE) * 4)
  })

  it("is not a WAV it can read: none", () => {
    expect(wavWindows(new TextEncoder().encode("not a wav at all"), SEC, range)).toBeNull()
  })

  it("a compressed WAV (IMA ADPCM, MP3 inside a WAV) cannot be cut by its bytes: none, so it is decoded whole", () => {
    // (Stage 1 review, finding 5): its block of samples was counted as one frame.
    for (const [format, blockAlign] of [[0x11, 1024], [0x55, 1], [0x02, 512]]) {
      const head = wavFixtureBytes("rec", SEC, 0, WAV_HEAD_BYTES)!
      const dv = new DataView(head.buffer, head.byteOffset)
      dv.setUint16(20, format, true)
      dv.setUint16(32, blockAlign, true)
      expect(wavWindows(head, SEC, range)).toBeNull()
    }
  })

  it("at 44.1 and 96 kHz every window starts a whole number of the audio clock's samples before its join", () => {
    // (Stage 1 review, finding 9): a float floored, so a quarter of the joins
    // fell between two samples of the 48 kHz clock.
    for (const rate of [44100, 96000, 22050]) {
      const head = wavFixtureBytes("rec", 7200, 0, WAV_HEAD_BYTES)!
      const dv = new DataView(head.buffer, head.byteOffset)
      dv.setUint32(24, rate, true)
      dv.setUint32(28, rate * 4, true)
      const c = wavWindows(head, null, range)!
      for (let k = 1; k * W < c.durationSec; k++) {
        const into = (k * W - c.read(k, W)!.fromSec) * 48000
        expect(Math.abs(into - Math.round(into))).toBeLessThan(1e-6)
      }
    }
  })

  it("µ-law, A-law and float WAVs are cut by their bytes like plain PCM", () => {
    for (const format of [3, 6, 7]) {
      const head = wavFixtureBytes("rec", SEC, 0, WAV_HEAD_BYTES)!
      new DataView(head.buffer, head.byteOffset).setUint16(20, format, true)
      expect(wavWindows(head, SEC, range)?.durationSec).toBeCloseTo(SEC, 6)
    }
  })
})

describe("a long MP3, a window at a time, on its frames", () => {
  const spf = FIXTURE_SAMPLES_PER_FRAME
  const rate = FIXTURE_SAMPLE_RATE
  const FRAMES = Math.ceil((40 * rate) / spf) // 40 s

  it("each window's clip starts on a frame, the one its second names, an edge before the window", async () => {
    const c = mp3Windows(buildMp3Fixture(FRAMES))!
    expect(c.durationSec).toBeCloseTo((FRAMES * spf) / rate, 6)
    for (const k of [0, 1, 3]) {
      const read = c.read(k, W)!
      const clip = (await read.clip())!
      const first = fixtureFrameOrdinal(clip)
      // (Stage 1 review, finding 4): the edge is counted in FRAMES — at least
      // MP3_EDGE_FRAMES whole frames before the frame the window starts in,
      // and never less than WINDOW_EDGE_SEC: a decoder settles over frames,
      // and at 8-16 kHz a tenth of a second is under three of them.
      const startFrame = Math.floor((k * W * rate) / spf)
      const edgeFrames = Math.max(MP3_EDGE_FRAMES, Math.ceil((WINDOW_EDGE_SEC * rate) / spf))
      expect(first).toBe(Math.max(0, startFrame - edgeFrames))
      expect(read.fromSec).toBeCloseTo((first * spf) / rate, 9)
      // Whole frames only.
      expect(clip.byteLength % FIXTURE_FRAME_BYTES).toBe(0)
      const frames = clip.byteLength / FIXTURE_FRAME_BYTES
      expect(first + frames).toBe(Math.min(FRAMES, Math.ceil(((k + 1) * W * rate) / spf) + edgeFrames))
    }
  })

  it("at 16 kHz the edge holds eight whole frames before the window, not the three a tenth of a second is", async () => {
    const c = mp3Windows(buildMp3Fixture(FRAMES))!
    const read = c.read(2, W)!
    const first = fixtureFrameOrdinal((await read.clip())!)
    const startFrame = Math.floor((2 * W * rate) / spf)
    expect(startFrame - first).toBeGreaterThanOrEqual(8)
  })

  it("a file joined from parts, each behind its own ID3 tag, or with junk between frames, is read to its end, and a window holds only frames", async () => {
    // (Stage 1 review, finding 6): a chapter MP3 made by joining verse files.
    const part = buildMp3Fixture(FRAMES)
    const junk = new Uint8Array(37).fill(0x41)
    const joined = new Uint8Array(part.byteLength * 2 + junk.byteLength)
    joined.set(part)
    joined.set(junk, part.byteLength)
    joined.set(part, part.byteLength + junk.byteLength)
    const c = mp3Windows(joined)!
    expect(c.durationSec).toBeCloseTo((2 * FRAMES * spf) / rate, 6)
    // A window across the join: whole frames, the tag and the junk left out,
    // the second part's frames following the first's.
    const joinSec = (FRAMES * spf) / rate
    const k = Math.floor(joinSec / W)
    const clip = (await c.read(k, W)!.clip())!
    expect(clip.byteLength % FIXTURE_FRAME_BYTES).toBe(0)
    const ordinals = Array.from({ length: clip.byteLength / FIXTURE_FRAME_BYTES }, (_, i) => fixtureFrameOrdinal(clip.subarray(i * FIXTURE_FRAME_BYTES)))
    const wrap = ordinals.findIndex((o, i) => i > 0 && o < ordinals[i - 1])
    expect(wrap).toBeGreaterThan(0)
    expect(ordinals[wrap - 1]).toBe(FRAMES - 1)
    expect(ordinals[wrap]).toBe(0)
    // The last window reaches the second part's last frame.
    const last = (await c.read(Math.floor((c.durationSec - 0.001) / W), W)!.clip())!
    expect(fixtureFrameOrdinal(last.subarray(last.byteLength - FIXTURE_FRAME_BYTES))).toBe(FRAMES - 1)
  })

  it("a trailing ID3v1 tag ends it, and is never read as audio", () => {
    const part = buildMp3Fixture(FRAMES)
    const withTag = new Uint8Array(part.byteLength + 128)
    withTag.set(part)
    withTag.set(new TextEncoder().encode("TAG"), part.byteLength)
    expect(mp3Windows(withTag)!.durationSec).toBeCloseTo((FRAMES * spf) / rate, 6)
  })

  it("keeps its bytes (it can only be cut by reading them) and counts them", () => {
    const bytes = buildMp3Fixture(FRAMES)
    expect(mp3Windows(bytes)!.heldBytes).toBe(bytes.byteLength)
  })

  it("a LAME tag frame is never decoded, and its delays are taken off its start", async () => {
    const bytes = buildMp3Fixture(FRAMES)
    // Frame 0 becomes an "Info" frame whose LAME extension gives a delay of 576.
    const at = FIXTURE_ID3_BYTES + 4 + 17
    for (const [i, ch] of [..."Info"].entries()) bytes[at + i] = ch.charCodeAt(0)
    bytes.fill(0, at + 4, at + 8) // no optional fields
    for (const [i, ch] of [..."LAME3.100"].entries()) bytes[at + 8 + i] = ch.charCodeAt(0)
    const d = at + 8 + 21
    bytes[d] = 576 >> 4
    bytes[d + 1] = (576 & 0x0f) << 4
    bytes[d + 2] = 0
    const c = mp3Windows(bytes)!
    const read = c.read(1, W)!
    const first = fixtureFrameOrdinal((await read.clip())!)
    expect(first).toBeGreaterThan(0)
    // Second 0 is the first real sample: 576 + 529 into the first audio frame.
    const origin = 576 + 529
    expect(read.fromSec).toBeCloseTo(((first - 1) * spf - origin) / rate, 9)
    expect((first - 1) * spf - origin).toBeLessThanOrEqual((W - WINDOW_EDGE_SEC) * rate)
    expect(c.read(0, W)!.fromSec).toBeCloseTo(-origin / rate, 9)
    expect(fixtureFrameOrdinal((await c.read(0, W)!.clip())!)).toBe(1)
  })
})

describe("a recording decoded whole, kept as 16-bit", () => {
  const fakeBuffer = (frames: number, channels: number) => {
    const data = Array.from({ length: channels }, (_, ch) => Float32Array.from({ length: frames }, (_, i) => ((i % 200) - 100) / 100 * (ch ? -1 : 1)))
    return { length: frames, numberOfChannels: channels, sampleRate: 48000, getChannelData: (ch: number) => data[ch] } as unknown as AudioBuffer
  }
  const ctx = {
    createBuffer: (channels: number, frames: number, sampleRate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(frames))
      return { length: frames, numberOfChannels: channels, sampleRate, duration: frames / sampleRate, getChannelData: (ch: number) => data[ch] }
    },
  } as unknown as BaseAudioContext

  it("costs half a decoded buffer", () => {
    const pcm = toPcm16(fakeBuffer(4800, 2))
    expect(pcm16Bytes(pcm)).toBe(4800 * 2 * 2)
  })

  it("a window of it is its own samples, to within 16-bit rounding", () => {
    const src = fakeBuffer(4800, 1)
    const win = pcm16Window(ctx, toPcm16(src), 1000, 500)!
    expect(win.length).toBe(500)
    for (const i of [0, 1, 250, 499]) expect(win.getChannelData(0)[i]).toBeCloseTo(src.getChannelData(0)[1000 + i], 4)
  })

  it("the last window is what is left", () => {
    expect(pcm16Window(ctx, toPcm16(fakeBuffer(4800, 1)), 4500, 500)!.length).toBe(300)
    expect(pcm16Window(ctx, toPcm16(fakeBuffer(4800, 1)), 4800, 500)).toBeNull()
  })
})
