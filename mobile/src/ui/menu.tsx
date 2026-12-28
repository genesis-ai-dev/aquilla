// The compact menu (Dec 12, Sam: "all menus look exactly the same"): the laptop's dropdown look for File options —
// one white surface, small grey section names, one line per item with a small icon, hairlines between sections,
// and no grey sub-lines. An item someone can't use stays, greyed, and tapping it says why in a line under it.

import { Children, Fragment, useState, type ReactNode } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette } from '../design/aquilla'
import { useUi } from '../app/state'
import { ToastView } from '../screens/common'
import { Icon, type IconName } from './Icon'
import { Pressable } from './parts'
import { T } from './T'

/** A sheet holding a compact menu (no title row: the sections say what it is). */
export function MenuSheet({ title, children }: { title?: string; children: ReactNode }) {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const [ui, uiStore] = useUi()
  const sections = Children.toArray(children).filter(Boolean)
  return (
    <View style={{ background: p.paper }} layout={{ flex: 1 }}>
      <ScrollView isNestedScrollingEnabled layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingTop: 10, paddingBottom: insets.bottom + 24 }}>
          {title ? <T t="popTitle" color={p.ink} layout={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 6 }}>{title}</T> : null}
          {sections.map((s, i) => (
            <Fragment key={i}>
              {i > 0 ? <View style={{ background: p.line }} layout={{ height: 1, marginVertical: 6 }} /> : null}
              {s}
            </Fragment>
          ))}
        </ScrollViewContent>
      </ScrollView>
      <ToastView ui={ui} uiStore={uiStore} bottom={insets.bottom + 16} />
    </View>
  )
}

export function MenuSection({ title, children }: { title?: string; children: ReactNode }) {
  const p = usePalette()
  return (
    <View>
      {title ? <T t="menuSection" color={p.quiet} layout={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 }}>{title}</T> : null}
      {children}
    </View>
  )
}

export function MenuItem({
  icon,
  label,
  right,
  trailing,
  tone,
  tint,
  disabledWhy,
  onPress,
}: {
  icon?: IconName
  label: string
  right?: string
  trailing?: ReactNode
  tone?: 'danger'
  /** Audio items are plum, as elsewhere. */
  tint?: string
  disabledWhy?: string
  onPress?: () => void
}) {
  const p = usePalette()
  const [isWhyOpen, setWhyOpen] = useState(false)
  const disabled = disabledWhy !== undefined
  const ink = disabled ? p.quiet : tone === 'danger' ? p.red : p.ink
  return (
    <Pressable onPress={disabled ? () => setWhyOpen((o) => !o) : onPress} pressedScale={0.99} layout={{ minHeight: 48, paddingVertical: 6, paddingHorizontal: 20, justifyContent: 'center' }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        {icon ? <Icon name={icon} size={20} color={disabled ? p.quiet : tone === 'danger' ? p.red : (tint ?? p.slate)} /> : null}
        <T t="menuItem" color={ink} numberOfLines={1} layout={{ flex: 1, minWidth: 0 }}>{label}</T>
        {right ? <T t="menuRight" color={p.quiet} numberOfLines={1} layout={{ flexShrink: 0 }}>{right}</T> : null}
        {disabled ? <Icon name="info" size={17} color={p.quiet} /> : null}
        {trailing}
      </View>
      {disabled && isWhyOpen ? <T t="rowSub" color={p.slate} layout={{ marginTop: 2, marginLeft: icon ? 34 : 0 }}>{disabledWhy}</T> : null}
    </Pressable>
  )
}
