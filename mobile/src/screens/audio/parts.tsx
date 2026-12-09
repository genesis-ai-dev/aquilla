'use no memo'
// Parts the audio screens share (areas 4–6), each named after the mock-up's CSS class it draws: the waveform
// (.wave), the live waveform while recording (.rc-live), the big record button (.rc-big), the side buttons beside
// it (.rc-side), the timed-line bar (.rc-win), the round plum play (.pl) and the error card (.rc-err).
//
// Waveforms are rows of thin bars drawn as plain views from a take's saved levels (about 100), never from the
// sound itself, so drawing costs the same for a 3-second line and a 30-minute reading.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AnimationCurve, View, type ViewProps, type ViewRef } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { resample } from '../../data/audio'
import { Icon, type IconName } from '../../ui/Icon'
import { Pressable } from '../../ui/parts'
import { T } from '../../ui/T'
import { usePan } from '../../ui/gestures'

type Layout = ViewProps['layout']

/** .wave — bars from levels; bars before `progress` (0–1) are full plum, the rest pale. */
export function Wave({ levels, bars = 56, height = 44, progress = -1, color, rest, dim, layout }: { levels: number[]; bars?: number; height?: number; progress?: number; color?: string; /** Not-yet-played bars in their own colour (Listen's pale bars) instead of faded plum. */ rest?: string; dim?: [number, number]; layout?: Layout }) {
  const p = usePalette()
  const ink = color ?? p.plum
  const values = resample(levels, bars)
  return (
    <View layout={{ height, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', ...layout }}>
      {values.map((v, i) => {
        const at = (i + 0.5) / bars
        const outside = dim ? at < dim[0] || at > dim[1] : false
        const played = progress >= 0 && at <= progress
        return (
          <View
            key={i}
            style={{ background: rest && !played ? rest : ink, cornerRadius: 1.5, opacity: outside ? 0.22 : rest || progress < 0 || played ? 1 : 0.42 }}
            layout={{ width: 3, height: Math.max(3, Math.min(1, v * 1.15) * height) }}
          />
        )
      })}
    </View>
  )
}

/** .rc-live — the live waveform: newest on the right, older bars fading out to the left. */
export function LiveWave({ levels, height = 70 }: { levels: number[]; height?: number }) {
  const p = usePalette()
  const n = 52
  const shown = levels.slice(-n)
  const pad = new Array(Math.max(0, n - shown.length)).fill(0)
  const all = [...pad, ...shown]
  return (
    <View layout={{ height, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginHorizontal: 4 }}>
      {all.map((v, i) => (
        <View key={i} style={{ background: p.plum, cornerRadius: 2, opacity: 0.35 + (i / n) * 0.65 }} layout={{ width: 4, height: Math.max(4, Math.min(1, Math.sqrt(v) * 1.1) * height) }} />
      ))}
    </View>
  )
}

/** .rc-big — the big round button: plum with a white dot to start, red with a white square to stop. */
export function BigRecordButton({ mode, count, onPress, isDisabled, size = 96 }: { mode: 'record' | 'stop' | 'count'; count?: number; onPress?: () => void; isDisabled?: boolean; size?: number }) {
  const p = usePalette()
  const fill = mode === 'stop' ? p.red : p.plum
  const halo = useRef<ViewRef>(null)
  // The halo pulses while recording, so it is plain from across a room that the phone is listening
  useLayoutEffect(() => {
    const v = halo.current
    if (!v) return
    if (mode !== 'stop') {
      v.setScale(1, 1, 1)
      return
    }
    let alive = true
    let big = false
    const step = () => {
      if (!alive) return
      big = !big
      v.animate(0.7, AnimationCurve.EaseInOut, () => v.setScale(big ? 1.08 : 1, big ? 1.08 : 1, big ? 1.08 : 1)).startAnimation()
      setTimeout(step, 720)
    }
    step()
    return () => {
      alive = false
    }
  }, [mode])
  const ring = size + 18
  return (
    <View layout={{ width: ring, height: ring, alignItems: 'center', justifyContent: 'center' }}>
      <View ref={halo} style={{ background: mode === 'stop' ? 'rgba(200,40,40,0.16)' : p.plumSoft, cornerRadius: ring / 2 }} layout={{ position: 'absolute', left: 0, top: 0, width: ring, height: ring }} />
      <Pressable onPress={onPress} isDisabled={isDisabled} pressedScale={0.94} style={{ background: fill, cornerRadius: size / 2 }} layout={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
        {mode === 'count' ? (
          <T t="bigCount" color="#FFFFFF">{String(count ?? '')}</T>
        ) : mode === 'stop' ? (
          <View style={{ background: '#FFFFFF', cornerRadius: 8 }} layout={{ width: size * 0.32, height: size * 0.32 }} />
        ) : (
          <View style={{ background: '#FFFFFF', cornerRadius: size * 0.18 }} layout={{ width: size * 0.36, height: size * 0.36 }} />
        )}
      </Pressable>
    </View>
  )
}

/** .rc-side — Upload, Takes · 2, Cancel beside the big button: icon over a short word on a soft square. */
export function SideButton({ icon, label, onPress, isDisabled, wide }: { icon: IconName; label: string; onPress?: () => void; isDisabled?: boolean; wide?: boolean }) {
  const p = usePalette()
  return (
    <Pressable
      onPress={onPress}
      isDisabled={isDisabled}
      style={{ background: p.chip, cornerRadius: 18, opacity: isDisabled ? 0.45 : 1 }}
      layout={{ width: wide ? 112 : 84, height: 62, alignItems: 'center', justifyContent: 'center', gap: 5 }}
    >
      <Icon name={icon} size={20} color={p.ink} />
      <T t="sideLabel" color={p.ink} numberOfLines={1}>{label}</T>
    </Pressable>
  )
}

/** .rc-win — the timed line's bar: plum, amber past 85 %, red past the window. */
export function TimeBar({ used, window }: { used: number; window: number }) {
  const p = usePalette()
  const r = window > 0 ? used / window : 0
  const color = r > 1 ? p.red : r > 0.85 ? p.amber : p.plum
  return (
    <View style={{ background: p.track, cornerRadius: 3 }} layout={{ height: 6, marginTop: 6, marginBottom: 8, overflow: 'hidden' }}>
      <View style={{ background: color, cornerRadius: 3 }} layout={{ height: 6, width: `${Math.min(100, Math.max(0, r * 100))}%` }} />
    </View>
  )
}

/** .pl — the round plum play / pause. `soft` is the pale version used on take rows. */
export function PlayCircle({ isPlaying, onPress, size = 52, soft }: { isPlaying: boolean; onPress: () => void; size?: number; soft?: boolean }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} pressedScale={0.92} style={{ background: soft ? p.plumSoft : p.plum, cornerRadius: size / 2 }} layout={{ width: size, height: size, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
      <Icon name={isPlaying ? 'pause' : 'play'} size={Math.round(size * 0.44)} color={soft ? p.plum : '#FFFFFF'} layout={isPlaying ? undefined : { marginLeft: 2 }} />
    </Pressable>
  )
}

/** .rc-err — a card in place of the big button: what's wrong, what to do, one or two actions. */
export function ProblemCard({ icon, iconColor, title, children, actions }: { icon: IconName; iconColor: string; title: string; children?: ReactNode; actions?: ReactNode }) {
  const p = usePalette()
  return (
    <View style={{ background: p.paper, cornerRadius: 22, borderColor: p.line }} layout={{ borderWidth: 1, padding: 16, gap: 6 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon name={icon} size={20} color={iconColor} />
        <T t="bodyStrong" color={p.ink} layout={{ flex: 1 }}>{title}</T>
      </View>
      {children}
      {actions ? <View layout={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>{actions}</View> : null}
    </View>
  )
}

/** A soft or solid pill-free button for audio actions (.btn.au is solid plum). */
export function AudioButton({ label, icon, tone = 'plain', onPress, isDisabled, layout, small }: { label: string; icon?: IconName; tone?: 'plain' | 'plum' | 'blue' | 'danger'; onPress?: () => void; isDisabled?: boolean; layout?: Layout; small?: boolean }) {
  const p = usePalette()
  const fill = tone === 'plum' ? p.plum : tone === 'blue' ? p.blue : tone === 'danger' ? p.red : p.chip
  const ink = tone === 'plain' ? p.ink : tone === 'blue' ? p.onBlue : '#FFFFFF'
  return (
    <Pressable
      onPress={onPress}
      isDisabled={isDisabled}
      style={{ background: fill, cornerRadius: small ? 16 : 18, opacity: isDisabled ? 0.45 : 1 }}
      layout={{ height: small ? 48 : 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 14, flex: 1, ...layout }}
    >
      {icon ? <Icon name={icon} size={small ? 18 : 20} color={ink} /> : null}
      <T t={small ? 'buttonSmall' : 'button'} color={ink} numberOfLines={1} layout={{ flexShrink: 1 }}>{label}</T>
    </Pressable>
  )
}

/**
 * A waveform with two plum trim handles (.rc-trim). NitroUI's gestures report movement, not where a finger landed,
 * and a handle that moves under the finger measures nothing, so the drags sit on two still halves of the wave:
 * dragging on the left half moves Start, on the right half moves End. Arrows beside Start and End do the same.
 */
export function TrimWave({ levels, duration, trim, onTrim, progress, height = 56, width }: { levels: number[]; duration: number; trim: [number, number]; onTrim: (t: [number, number]) => void; progress?: number; height?: number; width: number }) {
  const p = usePalette()
  const a = duration > 0 ? trim[0] / duration : 0
  const b = duration > 0 ? trim[1] / duration : 1
  const latest = useRef({ trim, onTrim, duration, width })
  latest.current = { trim, onTrim, duration, width }
  const from = useRef<number | undefined>(undefined)
  const drag = (which: 0 | 1) => ({
    onMove: (dx: number) => {
      const l = latest.current
      if (from.current === undefined) from.current = l.trim[which]
      const s = from.current + (dx / l.width) * l.duration
      if (which === 0) l.onTrim([Math.max(0, Math.min(s, l.trim[1] - 0.2)), l.trim[1]])
      else l.onTrim([l.trim[0], Math.min(l.duration, Math.max(s, l.trim[0] + 0.2))])
    },
    onEnd: () => {
      from.current = undefined
    },
  })
  const left = usePan('x', drag(0))
  const right = usePan('x', drag(1))
  const hit = { background: 'rgba(255,255,255,0.01)' }
  return (
    <View layout={{ height: height + 24, justifyContent: 'center' }}>
      <Wave levels={levels} bars={Math.max(20, Math.floor(width / 6))} height={height} progress={progress} dim={[a, b]} />
      {[a, b].map((x, i) => (
        <View key={i} layout={{ position: 'absolute', left: x * width - 10, top: 0, bottom: 0, width: 20, alignItems: 'center' }}>
          <View style={{ background: p.plum }} layout={{ width: 3, flex: 1 }} />
          <View style={{ background: p.plum, cornerRadius: 10 }} layout={{ position: 'absolute', bottom: 0, left: 0, width: 20, height: 20 }} />
        </View>
      ))}
      <View gestureRecognizers={[left]} style={hit} layout={{ position: 'absolute', left: -12, top: 0, bottom: 0, width: width / 2 + 12 }} />
      <View gestureRecognizers={[right]} style={hit} layout={{ position: 'absolute', right: -12, top: 0, bottom: 0, width: width / 2 + 12 }} />
    </View>
  )
}

/** A view's width once it is laid out (NitroUI has no onLayout): measured after mount and after each change. */
export function useMeasuredWidth(fallback: number): [React.RefObject<ViewRef | null>, number] {
  const ref = useRef<ViewRef>(null)
  const [width, setWidth] = useState(fallback)
  useLayoutEffect(() => {
    const measure = () => {
      const w = ref.current?.getFrame().width
      if (w && Math.abs(w - width) > 0.5) setWidth(w)
    }
    measure()
    const t = setTimeout(measure, 60)
    return () => clearTimeout(t)
  })
  return [ref, width]
}
