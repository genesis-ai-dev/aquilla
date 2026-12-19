import { Android, iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'

export * from '#nitro/TimelineView'

/**
 * Area 6's phone timeline, drawn natively so it stays smooth on a slow phone: only what is on screen is drawn, each
 * frame, from a model set once per change (q211–q213). The playhead stays still in the middle and the tracks slide;
 * pinch zooms; a picked clip has big grips with a magnifier, and sliding the finger up makes steps finer.
 */
@Android({ language: 'kotlin', implementation: { className: 'HybridTimelineView' } })
@iOS({ language: 'swift', implementation: { className: 'HybridTimelineView' } })
export declare class TimelineView extends View {
  public constructor()
  /** Everything drawn, as JSON (see src/data/timeline.ts TimelineModel). Set only when the content changes. */
  setModel(json: string): void
  /** The clock: where the playhead is and whether it moves on by itself (the view animates between calls). */
  sync(positionSec: number, playing: boolean, rate: number): void
  /** Points per second; the playhead stays where it is. */
  setZoom(pointsPerSecond: number): void
  /** The picked clip's id; '' for none. */
  selectedId: string
  /** A finger touched the tracks (the screen pauses). */
  onTouch: (() => void) | undefined
  /** The tracks were moved by a finger or a flick; `done` once they rest. */
  onScrub: ((positionSec: number, done: boolean) => void) | undefined
  /** A tap: kind is 'clip', 'empty' (a line with no recording), 'line', 'name' (a track's name) or 'none'. */
  onTap: ((kind: string, id: string) => void) | undefined
  /** A grip or a held clip moved: kind 'start' | 'end' (seconds into the file) or 'move' (the clip's new start on the clock). */
  onEdit: ((id: string, kind: string, valueSec: number, done: boolean) => void) | undefined
  /** A pinch changed the zoom. */
  onZoom: ((pointsPerSecond: number) => void) | undefined
}
