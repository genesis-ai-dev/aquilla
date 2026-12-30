// The React side of the film and the timeline. Props that change rarely are props; the clock is not: screens call
// sync() on the view (through a ref) a few times a second, and the view moves itself between calls.
import { registerView, viewPropsSetters, type SharedViewProps } from 'nitro-ui-renderer'
import { FilmView as FilmViewHybrid } from './FilmView.nitro'
import { TimelineView as TimelineViewHybrid } from './TimelineView.nitro'
import { WaveformView as WaveformViewHybrid } from './WaveformView.nitro'

export type FilmViewProps = Omit<SharedViewProps, 'children'> & {
  source: string
  poster?: string
  loaded: boolean
  muted?: boolean
  onReady?: (durationSec: number) => void
}

export type TimelineViewProps = Omit<SharedViewProps, 'children'> & {
  selectedId?: string
  onTouch?: () => void
  onScrub?: (positionSec: number, done: boolean) => void
  onTap?: (kind: string, id: string) => void
  onEdit?: (id: string, kind: string, valueSec: number, done: boolean) => void
  onZoom?: (pointsPerSecond: number) => void
}

export type WaveformViewProps = Omit<SharedViewProps, 'children'> & {
  peaks: number[]
  color: string
  extent?: number
  progress?: number
  dimFrom?: number
  dimTo?: number
  head?: number
  headColor?: string
}

declare module 'nitro-ui-renderer' {
  interface ViewDefinitionMap {
    AquillaWaveformView: { view: WaveformViewHybrid; props: WaveformViewProps }
    AquillaFilmView: { view: FilmViewHybrid; props: FilmViewProps }
    AquillaTimelineView: { view: TimelineViewHybrid; props: TimelineViewProps }
  }
}

export const Film = registerView('AquillaFilmView', () => new FilmViewHybrid(), {
  ...viewPropsSetters,
  source: (v, x) => { v.source = x },
  poster: (v, x) => { v.poster = x ?? '' },
  loaded: (v, x) => { v.loaded = x },
  muted: (v, x) => { v.muted = x ?? false },
  onReady: (v, x) => { v.onReady = x },
})

export const Timeline = registerView('AquillaTimelineView', () => new TimelineViewHybrid(), {
  ...viewPropsSetters,
  selectedId: (v, x) => { v.selectedId = x ?? '' },
  onTouch: (v, x) => { v.onTouch = x },
  onScrub: (v, x) => { v.onScrub = x },
  onTap: (v, x) => { v.onTap = x },
  onEdit: (v, x) => { v.onEdit = x },
  onZoom: (v, x) => { v.onZoom = x },
})

export const Waveform = registerView('AquillaWaveformView', () => new WaveformViewHybrid(), {
  ...viewPropsSetters,
  peaks: (v, x) => { v.peaks = x },
  color: (v, x) => { v.color = x },
  extent: (v, x) => { v.extent = x ?? 1 },
  progress: (v, x) => { v.progress = x ?? -1 },
  dimFrom: (v, x) => { v.dimFrom = x ?? 0 },
  dimTo: (v, x) => { v.dimTo = x ?? 1 },
  head: (v, x) => { v.head = x ?? -1 },
  headColor: (v, x) => { v.headColor = x ?? '#E53935' },
})
