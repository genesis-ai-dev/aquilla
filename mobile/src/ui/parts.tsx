// Small parts the phone design repeats, each named after the mock-up's CSS class it draws.

import type { ReactNode } from 'react'
import { Text, View, type ColorValue, type ViewProps } from 'nitro-ui-renderer'
import { metrics, usePalette, useShadows } from '../design/aquilla'
import type { TypeName } from '../design/type'
import type { Run } from '../data/search'
import { Icon, type IconName } from './Icon'
import { T } from './T'
import { usePress } from './usePress'

type Layout = ViewProps['layout']

/** Anything tappable, with the design system's small press-down feedback. */
export function Pressable({
  onPress,
  isDisabled,
  layout,
  style,
  children,
  pressedScale,
}: {
  onPress?: () => void
  isDisabled?: boolean
  layout?: Layout
  style?: ViewProps['style']
  children?: ReactNode
  pressedScale?: number
}) {
  const gestures = usePress(isDisabled ? undefined : onPress, pressedScale)
  return (
    <View gestureRecognizers={onPress && !isDisabled ? gestures : undefined} layout={layout} style={style}>
      {children}
    </View>
  )
}

/** .cb — the round chip button (back, sheet close, ‹ ›). */
export function RoundButton({ icon, onPress, size = 42, iconSize, plain }: { icon: IconName; onPress?: () => void; size?: number; iconSize?: number; plain?: boolean }) {
  const p = usePalette()
  return (
    <Pressable
      onPress={onPress}
      pressedScale={0.92}
      style={{ background: plain ? undefined : p.chip, cornerRadius: size / 2 }}
      layout={{ width: size, height: size, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
    >
      <Icon name={icon} size={iconSize ?? Math.round(size * 0.52)} color={plain ? p.quiet : p.ink} />
    </Pressable>
  )
}

/** .tb — a header word button ("Read", "Select", "Done"); `soft` adds the pale blue fill. */
export function HeaderButton({ label, icon, onPress, soft }: { label: string; icon?: IconName; onPress?: () => void; soft?: boolean }) {
  const p = usePalette()
  return (
    <Pressable
      onPress={onPress}
      style={{ background: soft ? p.tint : undefined, cornerRadius: 14 }}
      layout={{ height: 42, paddingHorizontal: soft ? 14 : 6, flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 0 }}
    >
      {icon ? <Icon name={icon} size={19} color={p.blue} /> : null}
      <T t="headerButton" color={p.blue}>{label}</T>
    </Pressable>
  )
}

export type ButtonTone = 'plain' | 'primary' | 'ai' | 'leaf'

/** .btn — the big rounded button (54 high, 18 corners). */
export function BigButton({
  label,
  icon,
  tone = 'plain',
  onPress,
  isDisabled,
  layout,
  small,
}: {
  label: string
  icon?: IconName
  tone?: ButtonTone
  onPress?: () => void
  isDisabled?: boolean
  layout?: Layout
  small?: boolean
}) {
  const p = usePalette()
  const fill = tone === 'primary' ? p.blue : tone === 'ai' ? p.violet : tone === 'leaf' ? p.leaf : p.chip
  const ink = tone === 'plain' ? p.ink : tone === 'primary' ? p.onBlue : '#FFFFFF'
  return (
    <Pressable
      onPress={onPress}
      isDisabled={isDisabled}
      style={{ background: fill, cornerRadius: metrics.buttonRadius, opacity: isDisabled ? 0.45 : 1 }}
      layout={{ height: small ? 50 : metrics.buttonHeight, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: small ? 6 : 8, paddingHorizontal: small ? 10 : 14, flex: 1, ...layout }}
    >
      {icon ? <Icon name={icon} size={small ? 18 : 19} color={ink} /> : null}
      <T t={small ? 'buttonSmall' : 'button'} color={ink} numberOfLines={1} layout={{ flexShrink: 1 }}>{label}</T>
    </Pressable>
  )
}

/** .seg — a segmented switch (Translation · Source; Text · Media · Transcribe · Agent). */
export function Segmented<K extends string>({ options, value, onChange, layout }: { options: { key: K; label: string; flex?: number }[]; value: K; onChange: (k: K) => void; layout?: Layout }) {
  const p = usePalette()
  const shadows = useShadows()
  return (
    <View style={{ background: p.chip, cornerRadius: 14 }} layout={{ flexDirection: 'row', padding: 3, gap: 2, ...layout }}>
      {options.map((o) => {
        const on = o.key === value
        return (
          <Pressable
            key={o.key}
            onPress={() => onChange(o.key)}
            pressedScale={0.97}
            style={{ background: on ? p.paper : undefined, cornerRadius: 11, boxShadow: on ? shadows.card?.slice(0, 1) : undefined } as ViewProps['style']}
            layout={{ flex: o.flex ?? 1, height: 38, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }}
          >
            <T t="segment" color={on ? p.ink : p.quiet} numberOfLines={1}>{o.label}</T>
          </Pressable>
        )
      })}
    </View>
  )
}

/** .dot — the small status dot in the dock. */
export function Dot({ color, size = 8 }: { color: ColorValue; size?: number }) {
  return <View style={{ background: color, cornerRadius: size / 2 }} layout={{ width: size, height: size, flexShrink: 0 }} />
}

/** .av — a person's initial in a coloured circle. */
export function Avatar({ name, large }: { name: string; large?: boolean }) {
  const p = usePalette()
  const fill = name.startsWith('c') ? p.avatarC : name.startsWith('a') ? p.avatarA : name.startsWith('v') ? p.avatarV : p.avatarB
  const size = large ? 38 : 30
  return (
    <View style={{ background: fill, cornerRadius: size / 2 }} layout={{ width: size, height: size, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
      <Text fontSize={large ? 16 : 14} fontWeight="bold" color="#FFFFFF">{name.slice(0, 1).toUpperCase()}</Text>
    </View>
  )
}

/** .ck — the round tick beside a verse number while selecting, or on a replace match. */
export function Tick({ on }: { on: boolean }) {
  const p = usePalette()
  return (
    <View
      style={{ background: on ? p.blue : undefined, borderColor: on ? p.blue : p.quiet, cornerRadius: 13, opacity: on ? 1 : 0.8 }}
      layout={{ width: 26, height: 26, borderWidth: 2, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
    >
      {on ? <Icon name="check" size={16} color={p.onBlue} /> : null}
    </View>
  )
}

/** .bx — a square tick box with words (search options). */
export function CheckWord({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} layout={{ flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 36 }}>
      <View
        style={{ background: on ? p.blue : undefined, borderColor: on ? p.blue : p.quiet, cornerRadius: 7, opacity: on ? 1 : 0.8 }}
        layout={{ width: 22, height: 22, borderWidth: 2, alignItems: 'center', justifyContent: 'center' }}
      >
        {on ? <Icon name="check" size={14} color={p.onBlue} /> : null}
      </View>
      <T t="rowRight" color={p.ink}>{label}</T>
    </Pressable>
  )
}

/**
 * Text drawn as runs, so matched words can be marked (search) and changes struck out or added (replace).
 * NitroUI's Text has no inline spans, so each word is its own box in a wrapping row — fine for a short snippet.
 */
export function RunsText({ runs, t, color }: { runs: Run[]; t: TypeName; color: ColorValue }) {
  const p = usePalette()
  // One box per word so marks can wrap. The space after a word is part of the word (a plain word carries a real
  // space; a marked word a margin), so "wicked," stays together and no wrapped line starts indented. Every word
  // also ends in a hair space, because Android can measure a lone word a hair short and wrap its last letter away.
  const words: { text: string; kind: Run['kind']; key: string; gap: boolean }[] = []
  let spaceBefore = false
  runs.forEach((run, r) => {
    run.text.split(/(\s+)/).forEach((w, i) => {
      if (w === '') return
      if (/^\s+$/.test(w)) {
        spaceBefore = true
        return
      }
      const prev = words[words.length - 1]
      if (prev && spaceBefore) prev.gap = true
      words.push({ text: w, kind: run.kind, key: `${r}.${i}`, gap: false })
      spaceBefore = false
    })
  })
  return (
    <View layout={{ flexDirection: 'row', flexWrap: 'wrap' }}>
      {words.map((w) => (
        <View
          key={w.key}
          style={{
            background: w.kind === 'match' ? p.mark : w.kind === 'added' ? p.leafWash : undefined,
            cornerRadius: 3,
          }}
          layout={{ marginRight: w.gap && w.kind !== 'plain' ? 4.5 : 0, paddingHorizontal: w.kind === 'plain' ? 0 : 1, flexShrink: 0 }}
        >
          <T t={t} color={w.kind === 'removed' ? p.red : w.kind === 'added' ? p.leaf : color} layout={{ flexShrink: 0 }}>
            {w.text + (w.gap && w.kind === 'plain' ? ' ' : '\u200A')}
          </T>
          {w.kind === 'removed' ? (
            // Strike-through: a line drawn over the word (Text has no text decoration)
            <View style={{ background: p.red }} layout={{ position: 'absolute', left: 0, right: 0, top: '54%', height: 1.5 }} />
          ) : null}
        </View>
      ))}
    </View>
  )
}
