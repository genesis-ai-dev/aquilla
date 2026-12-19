import { Android, iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'

export * from '#nitro/FilmView'

/**
 * The film, playback only (area 5 recorder, area 6 media). It never plays by itself: the app's one clock tells it
 * where to be with sync(), and it follows between calls. Until `loaded` is true it shows only the still (`poster`),
 * so nothing of the film is downloaded while Data saver holds downloads back (q214). A URL streams around what plays (q142).
 */
@Android({ language: 'kotlin', implementation: { className: 'HybridFilmView' } })
@iOS({ language: 'swift', implementation: { className: 'HybridFilmView' } })
export declare class FilmView extends View {
  public constructor()
  /** A file path or an http(s) URL; '' for none. */
  source: string
  /** A still picture (a file path) shown until the film has a frame to show. */
  poster: string
  /** False shows only the still and opens nothing. */
  loaded: boolean
  muted: boolean
  /** Where the film should be (seconds) and whether it plays; it re-seeks only when it drifts more than 0.25 s. */
  sync(positionSec: number, playing: boolean, rate: number): void
  /** Called once the film can play, with its length; or with -1 when it can't be opened. */
  onReady: ((durationSec: number) => void) | undefined
}
