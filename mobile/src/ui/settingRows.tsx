'use no memo'
// Rows for settings pages (area 8): one short visible line per setting and the rest behind a click (i) that opens
// in place. A setting I can't change stays visible, greyed, and its (i) says why and who can. A set-up that is
// only done on a computer (q220) shows its current state and "Computer" on the right.

import { useState, type ReactNode } from 'react'
import { View, type ColorValue } from 'nitro-ui-renderer'
import { usePalette } from '../design/aquilla'
import { metrics } from '../design/aquilla'
import { Icon } from './Icon'
import type { IconName } from './icons'
import { Pressable } from './parts'
import { SheetSwitch } from './sheet'
import { T } from './T'

export function SettingRow({
  icon,
  iconColor,
  label,
  sub,
  info,
  locked,
  computer,
  value,
  switchDisabled,
  onChange,
  onPress,
  chevron,
  right,
  tone,
  children,
}: {
  icon?: IconName
  iconColor?: ColorValue
  label: string
  sub?: string
  /** A longer explanation, opened in place by the (i). */
  info?: string
  /** Set when I can't change it: greyed, and the (i) says why. */
  locked?: string
  /** Set up only on a computer (q220): shows "Computer" on the right. */
  computer?: boolean
  /** A switch on the right. */
  value?: boolean
  /** The switch alone is greyed and fixed (something else decides it; the row says what). */
  switchDisabled?: boolean
  onChange?: (v: boolean) => void
  onPress?: () => void
  chevron?: boolean
  right?: string
  tone?: 'danger'
  /** Controls under the label (a stepper, a segmented choice). */
  children?: ReactNode
}) {
  const p = usePalette()
  const [isOpen, setOpen] = useState(false)
  const why = [info, locked].filter(Boolean).join(' ')
  const dim = !!locked
  const ink = tone === 'danger' ? p.red : dim ? p.quiet : p.ink
  const body = (
    <View layout={{ minHeight: metrics.rowHeight, paddingVertical: 10, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
      {icon ? <Icon name={icon} size={22} color={tone === 'danger' ? p.red : dim ? p.quiet : (iconColor ?? p.blue)} layout={{ marginTop: 1 }} /> : null}
      <View layout={{ flex: 1, minWidth: 0 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <T t="row" color={ink} layout={{ flexShrink: 1 }}>{label}</T>
          {why ? (
            <Pressable onPress={() => setOpen((o) => !o)} layout={{ padding: 4 }}>
              <Icon name="info" size={17} color={p.quiet} />
            </Pressable>
          ) : null}
        </View>
        {sub ? <T t="rowSub" color={p.quiet} layout={{ marginTop: 2 }}>{sub}</T> : null}
        {why && isOpen ? <T t="rowSub" color={p.slate} layout={{ marginTop: 4 }}>{why}</T> : null}
        {children ? <View style={{ opacity: dim ? 0.55 : 1 }} layout={{ marginTop: 10 }}>{children}</View> : null}
      </View>
      {computer ? (
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
          <Icon name="monitor" size={17} color={p.quiet} />
          <T t="rowSub" color={p.quiet}>Computer</T>
        </View>
      ) : onChange ? (
        <View layout={{ marginTop: 2 }}>
          <SheetSwitch value={!!value} onChange={onChange} isDisabled={dim || switchDisabled} />
        </View>
      ) : right ? (
        <T t="rowRight" color={p.quiet} layout={{ marginTop: 2 }}>{right}</T>
      ) : null}
      {chevron && !computer ? <Icon name="chevron-right" size={20} color={p.quiet} layout={{ marginTop: 2 }} /> : null}
    </View>
  )
  return onPress && !dim && !computer ? (
    <Pressable onPress={onPress} pressedScale={0.99}>
      {body}
    </Pressable>
  ) : (
    body
  )
}

/** − n + */
export function Stepper({ value, min, max, step = 1, onChange, isDisabled, format }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; isDisabled?: boolean; format?: (v: number) => string }) {
  const p = usePalette()
  const button = (icon: IconName, next: number, can: boolean) => (
    <Pressable onPress={!isDisabled && can ? () => onChange(next) : undefined} style={{ background: p.track, cornerRadius: 22, opacity: can ? 1 : 0.4 }} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={18} color={p.ink} />
    </Pressable>
  )
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      {button('minus', Math.max(min, value - step), value > min)}
      <T t="rowStrong" color={p.ink} layout={{ minWidth: 48 }} align="center">{format ? format(value) : String(value)}</T>
      {button('plus', Math.min(max, value + step), value < max)}
    </View>
  )
}

/** A group card holding setting rows (no hairlines, as the settings mock-ups). */
export function SettingGroup({ children }: { children: ReactNode }) {
  const p = usePalette()
  const rows = (Array.isArray(children) ? children : [children]).flat().filter(Boolean)
  return (
    <View style={{ background: p.paper, cornerRadius: 24 }} layout={{ marginHorizontal: 14, marginBottom: 8, overflow: 'hidden' }}>
      {rows.map((r, i) => (
        <View key={i}>
          {r}
        </View>
      ))}
    </View>
  )
}
