import { Android, iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'

export * from '#nitro/WaveformView'

/**
 * A recording's FULL waveform, the laptop's look (Sam, Dec 12: never bars): one filled shape mirrored about the
 * middle, drawn natively from levels the app worked out once and kept (src/data/peaks.ts). It draws only when a
 * property changes, so a list of takes costs nothing while it scrolls.
 */
@Android({ language: 'kotlin', implementation: { className: 'HybridWaveformView' } })
@iOS({ language: 'swift', implementation: { className: 'HybridWaveformView' } })
export declare class WaveformView extends View {
  public constructor()
  /** Levels 0–1, evenly across the part of the width given by `extent`. */
  peaks: number[]
  /** How much of the width the levels cover, 0–1 (a recording still being made grows across its box); 1 normally. */
  extent: number
  /** The shape's colour, '#RRGGBB' or '#AARRGGBB'. */
  color: string
  /** 0–1: the part after it is drawn faded (what is still to play); below 0 draws it all in full colour. */
  progress: number
  /** 0–1: outside [dimFrom, dimTo] is faded (the parts a trim leaves out). */
  dimFrom: number
  dimTo: number
  /** 0–1: a line across the shape at this point (the live head, the playhead); below 0 for none. */
  head: number
  headColor: string
}
