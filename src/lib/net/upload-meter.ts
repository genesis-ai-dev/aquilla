// AQU-2837: how fast a big upload is going and how long it has left, for the
// import's progress line ("512 MB of 1.5 GB · 0.6 MB/s · about 25 minutes
// left"). The speed is over the last WINDOW_MS, so it follows a hotspot that
// speeds up or slows down instead of averaging the whole upload.

/** The stretch the speed is measured over. */
export const UPLOAD_METER_WINDOW_MS = 20_000
/** No speed until this much time has passed (the first part's ramp). */
const MIN_SPAN_MS = 2_000

export class UploadMeter {
  private samples: Array<{ at: number; sent: number }> = []

  /** Bytes sent so far, at a moment (ms). */
  note(sent: number, at: number): void {
    const last = this.samples.at(-1)
    if (last && sent < last.sent) this.samples = []
    this.samples.push({ at, sent })
    const from = at - UPLOAD_METER_WINDOW_MS
    while (this.samples.length > 2 && this.samples[1]!.at <= from) this.samples.shift()
  }

  /** Forget what was measured: a pause, or a restart, is not the link's speed. */
  reset(): void {
    this.samples = []
  }

  /** Bytes a second, or null while there is too little to say. */
  bytesPerSec(): number | null {
    const first = this.samples[0]
    const last = this.samples.at(-1)
    if (!first || !last || last.at - first.at < MIN_SPAN_MS) return null
    return ((last.sent - first.sent) * 1000) / (last.at - first.at)
  }

  /** Seconds left for `total`, or null while the speed is unknown. */
  secondsLeft(total: number): number | null {
    const rate = this.bytesPerSec()
    const last = this.samples.at(-1)
    if (rate == null || !last) return null
    if (rate <= 0) return null
    return Math.max(0, (total - last.sent) / rate)
  }
}
