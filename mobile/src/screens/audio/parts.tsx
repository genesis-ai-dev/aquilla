'use no memo'
// Parts the audio screens share (areas 4–6), each named after the mock-up's CSS class it draws: the waveform
// (.wave), the live waveform while recording (.rc-live), the big record button (.rc-big), the side buttons beside
// it (.rc-side), the timed-line bar (.rc-win), the round plum play (.pl) and the error card (.rc-err).
//
// Waveforms are the recording's full shape (never bars), drawn natively from levels worked out once and kept on
// the phone (data/peaks.ts), never from the sound itself, so drawing costs the same for a 3-second line and a
// 30-minute reading.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AnimationCurve, Text, View, type ViewProps, type ViewRef } from 'nitro-ui-renderer'
import { fonts, useFace } from '../../design/type'
import { usePalette } from '../../design/aquilla'
import { useScheme, type ColorScheme } from '../../design/colors'
import { Icon, type IconName } from '../../ui/Icon'
import { Pressable } from '../../ui/parts'
import { T } from '../../ui/T'
import { usePan } from '../../ui/gestures'
import { Waveform } from 'app-medianative'
import { liveShape } from '../../data/liveWave'

/**
 * The laptop's colours for the pieces copied from it (the recorder, the timeline): _scratch-keep/phone-notes-1212/
 * desktop/README.md §1–2 and the approved mock-ups. A take is drawn in its track's hue, green by default.
 * Dark (Dec 14): grown from the app's dark tokens (design/colors.ts: paper #161D28, line #283245, ink #E8EDF5,
 * quiet #8C98AE) and the laptop's dark theme (primary #86BEEE on #0B1C2C); takes stay green, generated voice violet.
 */
const DESK_LIGHT = {
  primary: '#92BDE2',
  primaryInk: '#192A3C',
  link: '#1D9BE6',
  text: '#1D2430',
  sub: '#6B7280',
  faint: '#A2A8B1',
  line: '#E3E6EA',
  muted: '#EFF0F1',
  take: '#23C179',
  takeInk: '#169A5C',
  takeWash: '#DFF5EA',
  takeEdge: '#B9E8CF',
  takeRowWash: '#EFFAF4',
  takeRowEdge: '#9FE0BF',
  takeThumb: '#C9EFDB',
  durTrack: '#E6E9ED',
  red: '#E53935',
  redText: '#D93025',
  recDot: '#F28B82',
  stopWash: '#FBE9E9',
  stopInk: '#C0392B',
  emerald: '#00BC7D',
  ai: '#8E51FF',
  aiWash: '#F1EAFF',
  aiEdge: '#D8C6FF',
  aiThumb: '#E6DAFF',
  amber: '#D97706',
  // surfaces
  panel: '#FFFFFF',
  band: '#FAFAFB',
  ring: '#E4E4E6',
  outlineFill: 'rgba(239,240,241,0.3)',
  /** the grey of icons and small words at the given strength */
  greyRgb: '107,114,128',
  inkRgb: '29,36,48',
  head: '#1C2433',
  onHead: '#FFFFFF',
  // the timeline canvas's own (MediaNative TimelineCanvas)
  chipEdge: '#DFE3E8',
  chipSub: '#8A929C',
  takeBody: '#C2ECD6',
  takeEdgeTl: '#61CF98',
  takeStrip: '#5CC98F',
  aiBody: '#E4D8FF',
  aiEdgeTl: '#B79BFF',
  aiStrip: '#9F7AFF',
  aiWave: '#6E3FE0',
  srcBody: '#CFE7F7',
  srcEdge: '#7DB8E3',
  srcWave: '#0E9BD6',
  linesDot: '#8EC3EA',
  filmDot: '#43464E',
  empty: '#B8BFC8',
}

export type Desk = typeof DESK_LIGHT

const DESK_DARK: Desk = {
  primary: '#86BEEE',
  primaryInk: '#0B1C2C',
  link: '#78C6FF',
  text: '#E8EDF5',
  sub: '#8C98AE',
  faint: '#5E6A80',
  line: '#283245',
  muted: '#1B2432',
  take: '#23C179',
  takeInk: '#4FC78A',
  takeWash: '#16301F',
  takeEdge: '#2C6A49',
  takeRowWash: '#14261C',
  takeRowEdge: '#2C6A49',
  takeThumb: '#1F4A33',
  durTrack: '#2A3446',
  red: '#EF5350',
  redText: '#F28B82',
  recDot: '#F28B82',
  stopWash: '#3D1F22',
  stopInk: '#F28B82',
  emerald: '#34D399',
  ai: '#AE97FF',
  aiWash: '#251E3D',
  aiEdge: '#4B3D80',
  aiThumb: '#332A57',
  amber: '#F0A93B',
  panel: '#161D28',
  band: '#1B2432',
  ring: '#283245',
  outlineFill: 'rgba(27,36,50,0.6)',
  greyRgb: '140,152,174',
  inkRgb: '232,237,245',
  head: '#E8EDF5',
  onHead: '#0C1118',
  chipEdge: '#2A3446',
  chipSub: '#8C98AE',
  takeBody: '#1F4A33',
  takeEdgeTl: '#2F8A5C',
  takeStrip: '#2C7A52',
  aiBody: '#332A57',
  aiEdgeTl: '#6A55B8',
  aiStrip: '#5C47A8',
  aiWave: '#C7B6FF',
  srcBody: '#173248',
  srcEdge: '#2F6A99',
  srcWave: '#78C6FF',
  linesDot: '#4F86B5',
  filmDot: '#8C98AE',
  empty: '#4A5568',
}

/** The laptop's colours for this scheme. */
export function deskFor(scheme: ColorScheme): Desk {
  return scheme === 'dark' ? DESK_DARK : DESK_LIGHT
}

/** The laptop's colours in the scheme in use (follows Appearance in Preferences and the phone). */
export function useDesk(): Desk {
  return deskFor(useScheme())
}

/** Grey (or ink) at a strength, as rgba, for either scheme. */
export const greyA = (D: Desk, a: number) => `rgba(${D.greyRgb},${a})`
export const inkA = (D: Desk, a: number) => `rgba(${D.inkRgb},${a})`

type Layout = ViewProps['layout']

/**
 * .wave — a recording's FULL waveform (Sam, Dec 12: never bars): one filled shape mirrored about the middle, drawn
 * natively (MediaNative WaveformView) from levels worked out once and kept (data/peaks.ts; screens pass
 * `audio.waveform(take)`). Before `progress` (0–1) it is full colour, after it faded; outside `dim` it is faded.
 */
export function Wave({ levels, height = 44, progress = -1, color, dim, layout }: { levels: number[]; height?: number; progress?: number; color?: string; dim?: [number, number]; layout?: Layout }) {
  const p = usePalette()
  return (
    <Waveform
      peaks={levels}
      color={color ?? (p.plum as string)}
      progress={progress}
      dimFrom={dim ? dim[0] : 0}
      dimTo={dim ? dim[1] : 1}
      layout={{ height, ...layout }}
    />
  )
}

/**
 * The live waveform while recording: every level so far (fifty a second, data/liveWave.ts), the whole take from its
 * first second, scaled to its loudest moment as on the laptop, across a box `spanSec` long (the line's window, or
 * longer once the take outgrows it), with a red head where it is.
 */
export function LiveWave({ levels, height = 56, elapsed, spanSec, color, layout }: { levels: number[]; height?: number; elapsed: number; spanSec?: number; color?: string; layout?: Layout }) {
  const DESK = useDesk()
  const span = Math.max(4, spanSec ?? 0, elapsed * 1.15)
  const extent = Math.min(1, elapsed / span)
  // a fresh, thinned copy each tick: the recorder grows one list in place (the renderer skips an unchanged prop),
  // and a long take would otherwise send tens of thousands of levels ten times a second
  const shown = liveShape(levels)
  return <Waveform peaks={shown.length ? shown : [0]} color={color ?? DESK.takeInk} extent={Math.max(0.002, extent)} head={extent} headColor={DESK.red} layout={{ height, ...layout }} />
}

/**
 * Text in the laptop's sizes, for the pieces copied from it (the recorder): the app's own sans face at the weight the
 * laptop renders (its "semibold" draws at 500), or the system face for the laptop's monospaced counters and clocks.
 */
export function DT({ size, weight = 'regular', color, mono, upper, numberOfLines, align, lineHeight, layout, children }: { size: number; weight?: 'regular' | 'medium' | 'bold'; color: string; mono?: boolean; upper?: boolean; numberOfLines?: number; align?: 'start' | 'center' | 'end'; lineHeight?: number; layout?: Layout; children?: string | string[] }) {
  const text = Array.isArray(children) ? children.join('') : (children ?? '')
  const face = useFace()
  return (
    <Text
      font={mono ? undefined : face(weight === 'bold' ? fonts.grotBold : weight === 'medium' ? fonts.grotSemi : fonts.grot)}
      fontWeight={mono ? (weight === 'regular' ? 'regular' : 'medium') : undefined}
      fontSize={size}
      lineHeight={lineHeight ?? Math.round(size * 1.3 * 10) / 10}
      color={color}
      textAlign={align}
      numberOfLines={numberOfLines}
      ellipsizeMode={numberOfLines ? 'tail' : undefined}
      layout={layout}
    >
      {upper ? text.toUpperCase() : text}
    </Text>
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
export function TrimWave({ levels, duration, trim, onTrim, progress, height = 56, width, color, lineColor }: { levels: number[]; duration: number; trim: [number, number]; onTrim: (t: [number, number]) => void; progress?: number; height?: number; width: number; color?: string; lineColor?: string }) {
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
      <Wave levels={levels} height={height} progress={progress} dim={[a, b]} color={color} />
      {[a, b].map((x, i) => (
        <View key={i} layout={{ position: 'absolute', left: x * width - 10, top: 0, bottom: 0, width: 20, alignItems: 'center' }}>
          <View style={{ background: lineColor ?? p.plum }} layout={{ width: 3, flex: 1 }} />
          <View style={{ background: lineColor ?? p.plum, cornerRadius: 10 }} layout={{ position: 'absolute', bottom: 0, left: 0, width: 20, height: 20 }} />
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
