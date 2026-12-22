'use no memo'
// Waveforms (Sam, Dec 12: the recording's full shape, never bars), drawn natively (modules/aquilla-audio WaveformView)
// from levels worked out once and kept on the phone (data/peaks.ts), so drawing costs the same for a 3-second line
// and a 30-minute reading.
//   - Wave: a take's waveform; faded after `progress` (still to play) and outside `dim` (what a trim leaves out).
//   - LiveWave: while recording, every level so far, the whole take from its first second, with a red head.
//   - TrimWave: a take's waveform with two real trim handles (Dec 14: HeroUI's range Slider laid over the wave, its
//     thumbs as grips the full height of the wave); the parts outside the handles fade.

import { Slider } from 'heroui-native'
import { useState } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import { WaveformView } from '../../../modules/aquilla-audio'
import { liveShape } from '../../data/liveWave'
import { useAudioColors } from './colors'

export function Wave({ levels, height = 44, progress = -1, color, dim, style }: { levels: number[]; height?: number; progress?: number; color?: string; dim?: [number, number]; style?: StyleProp<ViewStyle> }) {
  const c = useAudioColors()
  return <WaveformView peaks={levels.length ? levels : [0]} color={color ?? c.takeInk} progress={progress} dimFrom={dim ? dim[0] : 0} dimTo={dim ? dim[1] : 1} style={[{ height }, style]} />
}

/**
 * The live waveform: every level so far (fifty a second, data/liveWave.ts) scaled to the loudest moment, across a box
 * `spanSec` long (the line's window, or longer once the take outgrows it), with a red head where it is.
 */
export function LiveWave({ levels, height = 64, elapsed, spanSec, color }: { levels: number[]; height?: number; elapsed: number; spanSec?: number; color?: string }) {
  const c = useAudioColors()
  const span = Math.max(4, spanSec ?? 0, elapsed * 1.15)
  const extent = Math.min(1, elapsed / span)
  // a fresh, thinned copy each tick: the recorder grows one list in place
  const shown = liveShape(levels)
  return <WaveformView peaks={shown.length ? shown : [0]} color={color ?? c.takeInk} extent={Math.max(0.002, extent)} head={extent} headColor={c.rec} style={{ height }} />
}

/** The trim handles' width: the wave is inset by half of it each side so a handle's middle sits on its trim point. */
const GRIP = 22

export function TrimWave({ levels, duration, trim, onTrim, progress = -1, height = 72, color }: { levels: number[]; duration: number; trim: [number, number]; onTrim: (t: [number, number]) => void; progress?: number; height?: number; color?: string }) {
  const c = useAudioColors()
  const [dragging, setDragging] = useState(false)
  const d = Math.max(0.01, duration)
  const minGap = Math.min(0.2, d / 4)
  return (
    <View style={{ height }}>
      <View style={{ position: 'absolute', left: GRIP / 2, right: GRIP / 2, top: 6, bottom: 6 }}>
        <Wave levels={levels} height={height - 12} progress={dragging ? -1 : progress} dim={[trim[0] / d, trim[1] / d]} color={color} />
      </View>
      <Slider
        value={[trim[0], trim[1]]}
        minValue={0}
        maxValue={d}
        step={0.01}
        aria-label="Trim"
        onChange={(v) => {
          if (!Array.isArray(v)) return
          setDragging(true)
          let [a, b] = v as [number, number]
          if (b - a < minGap) {
            if (a !== trim[0]) a = Math.max(0, b - minGap)
            else b = Math.min(d, a + minGap)
          }
          onTrim([a, b])
        }}
        onChangeEnd={() => setDragging(false)}
        style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
      >
        <Slider.Track className="rounded-none bg-transparent" style={{ height }}>
          {({ state }) => (
            <>
              <Slider.Fill className="rounded-none border-y-2 bg-transparent" style={{ borderColor: c.takeInk }} />
              {state.values.map((_, i) => (
                <Slider.Thumb
                  key={i}
                  index={i}
                  aria-label={i === 0 ? 'Trim start' : 'Trim end'}
                  classNames={{ thumbContainer: 'items-center justify-center rounded-lg', thumbKnob: 'rounded-full' }}
                  styles={{ thumbContainer: { width: GRIP, height, backgroundColor: c.takeInk }, thumbKnob: { width: 4, height: 22, backgroundColor: '#FFFFFF' } }}
                />
              ))}
            </>
          )}
        </Slider.Track>
      </Slider>
    </View>
  )
}

/** "1:04.6" / "0:04.6": the laptop's clock with tenths. */
export function tenths(s: number) {
  const v = Math.max(0, s)
  const m = Math.floor(v / 60)
  return `${m}:${(v - m * 60).toFixed(1).padStart(4, '0')}`
}
