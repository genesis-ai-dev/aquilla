/** Vertical measures of a face, as fractions of its point size. */
export interface FaceMetrics {
  readonly ascent: number
  readonly descent: number
  readonly capHeight: number
  readonly xHeight: number
}

/** Used until a face has been probed: a plain book serif. */
export const DEFAULT_FACE_METRICS: FaceMetrics = { ascent: 0.72, descent: 0.25, capHeight: 0.66, xHeight: 0.45 }

/**
 * What the composer asks about type. The browser is the only thing that knows
 * (it has the fonts and it will draw the text), so the real one is a cache
 * filled by a probe in the preview frame; tests inject fixed widths.
 */
export interface TextMeasurer {
  /** Advance of `text` set in `face` at a size of 1, unscaled and untracked. */
  width(face: number, text: string): number
  metrics(face: number): FaceMetrics
  /** How many answers so far were guesses. Text set while this grows has to be set again. */
  readonly guesses?: number
}

export interface MeasureRequest {
  readonly face: number
  readonly texts: readonly string[]
}

/**
 * Widths by face and token. A miss is answered with a guess and remembered,
 * so one pass over the text collects everything the probe has to measure and
 * a second pass composes with real numbers.
 */
export class WidthCache implements TextMeasurer {
  private readonly widths: Map<string, number>[] = []
  private readonly faceMetrics: FaceMetrics[] = []
  private readonly missing = new Map<number, Set<string>>()
  guesses = 0

  width(face: number, text: string): number {
    const known = this.widths[face]?.get(text)
    if (known !== undefined) return known
    let set = this.missing.get(face)
    if (!set) {
      set = new Set()
      this.missing.set(face, set)
    }
    set.add(text)
    this.guesses += 1
    return text.length * 0.5
  }

  metrics(face: number): FaceMetrics {
    return this.faceMetrics[face] ?? DEFAULT_FACE_METRICS
  }

  hasMetrics(face: number): boolean {
    return this.faceMetrics[face] !== undefined
  }

  get hasMisses(): boolean {
    return this.missing.size > 0
  }

  /** The tokens asked for and not known, grouped by face. Clears the list. */
  takeMisses(): MeasureRequest[] {
    const requests = [...this.missing].map(([face, texts]) => ({ face, texts: [...texts] }))
    this.missing.clear()
    return requests
  }

  store(face: number, texts: readonly string[], widths: ArrayLike<number>): void {
    let map = this.widths[face]
    if (!map) {
      map = new Map()
      this.widths[face] = map
    }
    for (let index = 0; index < texts.length; index += 1) {
      map.set(texts[index]!, widths[index] ?? 0)
    }
  }

  setMetrics(face: number, metrics: FaceMetrics): void {
    this.faceMetrics[face] = metrics
  }

  /** Forget every width: the fonts in the frame changed. */
  clear(): void {
    this.widths.length = 0
    this.faceMetrics.length = 0
    this.missing.clear()
  }
}
