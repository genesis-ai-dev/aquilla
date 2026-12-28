// Sheet parts: "every menu is a sheet of rounded white groups on a soft grey, with 54 px rows, 17 px words and a
// coloured icon per row" (mock-up, Sheets that read like a phone's settings). The sheet itself is NitroUI's
// native modal (a bottom sheet on Android, a page sheet on iOS), so dragging the grabber and the system back
// gesture close it natively.

import { Children, Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View, type ViewRef } from 'nitro-ui-renderer'
import { metrics, usePalette } from '../design/aquilla'
import { Icon, type IconName } from './Icon'
import { Pressable, RoundButton } from './parts'
import { T } from './T'
import { usePress } from './usePress'
import { useUi } from '../app/state'
import { ToastView } from '../screens/common'

export function SheetScreen({
  title,
  sub,
  onClose,
  nav,
  pinned,
  children,
}: {
  title: string
  sub?: string
  onClose: () => void
  /** ‹ › to walk to the previous or next line without closing. */
  nav?: { onPrev?: () => void; onNext?: () => void }
  /** Stays at the bottom while the rest scrolls (Share, Reply, New milestone…). */
  pinned?: ReactNode
  children?: ReactNode
}) {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const [ui, uiStore] = useUi()
  return (
    <View style={{ background: p.sheet }} layout={{ flex: 1 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 14, paddingBottom: 10, paddingLeft: 22, paddingRight: 14 }}>
        <View layout={{ flex: 1, minWidth: 0 }}>
          <T t="sheetTitle" color={p.ink} numberOfLines={2}>{title}</T>
          {sub ? <T t="sheetSub" color={p.quiet} numberOfLines={1} layout={{ marginTop: 3 }}>{sub}</T> : null}
        </View>
        {nav ? <RoundButton icon="chevron-left" size={36} iconSize={20} onPress={nav.onPrev} /> : null}
        {nav ? <RoundButton icon="chevron-right" size={36} iconSize={20} onPress={nav.onNext} /> : null}
        <RoundButton icon="x" size={36} iconSize={19} onPress={onClose} />
      </View>
      <ScrollView isNestedScrollingEnabled layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingBottom: pinned ? 16 : insets.bottom + 40 }}>{children}</ScrollViewContent>
      </ScrollView>
      {pinned ? <View layout={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 16, flexDirection: 'row', gap: 10 }}>{pinned}</View> : null}
      {/* A sheet covers the page's own message, so the message (and its Undo) shows on the sheet too */}
      <ToastView ui={ui} uiStore={uiStore} bottom={insets.bottom + (pinned ? 84 : 16)} />
    </View>
  )
}

/** .gl — a group's label. */
export function GroupLabel({ children }: { children: string }) {
  const p = usePalette()
  return <T t="groupLabel" color={p.quiet} layout={{ paddingTop: 14, paddingBottom: 7, paddingHorizontal: 22 }}>{children}</T>
}

/** .grp — a rounded white group; rows get hairlines between them. */
export function Group({ children }: { children: ReactNode }) {
  const p = usePalette()
  const rows = Children.toArray(children).filter(Boolean)
  return (
    <View style={{ background: p.paper, cornerRadius: metrics.sheetGroupRadius }} layout={{ marginHorizontal: 14, marginBottom: 4, overflow: 'hidden' }}>
      {rows.map((row, i) => (
        <Fragment key={i}>
          {i > 0 ? <View style={{ background: p.line }} layout={{ height: 1, marginLeft: 52 }} /> : null}
          {row}
        </Fragment>
      ))}
    </View>
  )
}

export type RowTone = 'normal' | 'primary' | 'danger'

/**
 * .ro — one row: coloured icon, words, optional sub-line and right-hand value. A row someone can't use stays in
 * the list, greyed, with an (i); tapping it opens the reason in place (never a hover).
 */
export function Row({
  icon,
  label,
  sub,
  right,
  rightIcon,
  rightStrong,
  tone = 'normal',
  disabledWhy,
  onPress,
  trailing,
  tint,
}: {
  /** The icon's colour when it isn't the usual blue (audio rows are plum). */
  tint?: string
  icon?: IconName
  label: string
  sub?: string
  right?: string
  rightIcon?: IconName
  rightStrong?: boolean
  tone?: RowTone
  /** Set when I can't do this: the row greys out and its (i) explains why and who can. */
  disabledWhy?: string
  onPress?: () => void
  trailing?: ReactNode
}) {
  const p = usePalette()
  const [isWhyOpen, setWhyOpen] = useState(false)
  const disabled = disabledWhy !== undefined
  const color = disabled ? p.quiet : tone === 'danger' ? p.red : tone === 'primary' ? p.blue : p.ink
  const iconColor = disabled ? p.quiet : tone === 'danger' ? p.red : (tint ?? p.blue)
  const press = disabled ? () => setWhyOpen((o) => !o) : onPress
  return (
    <Pressable onPress={press} pressedScale={0.99} layout={{ minHeight: metrics.rowHeight, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      {icon ? (
        <View style={{ opacity: disabled ? 0.6 : 1 }}>
          <Icon name={icon} size={22} color={iconColor} />
        </View>
      ) : null}
      <View layout={{ flex: 1, minWidth: 0 }} style={{ opacity: disabled ? 0.75 : 1 }}>
        <T t={tone === 'primary' ? 'rowStrong' : 'row'} color={color}>{label}</T>
        {sub ? <T t="rowSub" color={p.quiet} layout={{ marginTop: 2 }}>{sub}</T> : null}
        {disabled && isWhyOpen ? <T t="rowSub" color={p.slate} layout={{ marginTop: 4 }}>{disabledWhy}</T> : null}
      </View>
      {right ? <T t={rightStrong ? 'rowRightStrong' : 'rowRight'} color={rightStrong ? p.blue : p.quiet} numberOfLines={1}>{right}</T> : null}
      {rightIcon ? <Icon name={rightIcon} size={18} color={p.quiet} /> : null}
      {disabled ? <Icon name="info" size={19} color={p.quiet} /> : null}
      {trailing}
    </Pressable>
  )
}

/** .sw — the sheet's on/off switch (green when on, as in the mock-up). */
export function SheetSwitch({ value, onChange, isDisabled }: { value: boolean; onChange: (v: boolean) => void; isDisabled?: boolean }) {
  const p = usePalette()
  const gestures = usePress(isDisabled ? undefined : () => onChange(!value), 0.96)
  const thumb = useRef<ViewRef>(null)
  const first = useRef(true)
  useLayoutEffect(() => {
    const v = thumb.current
    if (!v) return
    const x = value ? 20 : 0
    if (first.current) {
      first.current = false
      v.setTranslation(x, 0, 0)
      return
    }
    v.animateSpring(0.25, 1, () => v.setTranslation(x, 0, 0)).startAnimation()
  }, [value])
  return (
    <View
      gestureRecognizers={isDisabled ? undefined : gestures}
      style={{ background: value ? p.leaf : p.track, cornerRadius: 16, opacity: isDisabled ? 0.5 : 1 }}
      layout={{ width: 52, height: 32, padding: 3, flexShrink: 0 }}
    >
      <View ref={thumb} style={{ background: '#FFFFFF', cornerRadius: 13 }} layout={{ width: 26, height: 26 }} />
    </View>
  )
}

export function SwitchRow({ icon, label, sub, value, onChange, info, tint }: { icon?: IconName; label: string; sub?: string; value: boolean; onChange: (v: boolean) => void; info?: string; tint?: string }) {
  const p = usePalette()
  const [isInfoOpen, setInfoOpen] = useState(false)
  return (
    <View layout={{ minHeight: metrics.rowHeight, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      {icon ? <Icon name={icon} size={22} color={tint ?? p.blue} /> : null}
      <View layout={{ flex: 1, minWidth: 0 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <T t="row" color={p.ink} layout={{ flexShrink: 1 }}>{label}</T>
          {info ? (
            <Pressable onPress={() => setInfoOpen((o) => !o)} layout={{ padding: 4 }}>
              <Icon name="info" size={17} color={p.quiet} />
            </Pressable>
          ) : null}
        </View>
        {sub ? <T t="rowSub" color={p.quiet} layout={{ marginTop: 2 }}>{sub}</T> : null}
        {info && isInfoOpen ? <T t="rowSub" color={p.slate} layout={{ marginTop: 4 }}>{info}</T> : null}
      </View>
      <SheetSwitch value={value} onChange={onChange} />
    </View>
  )
}

/** .hint — a quiet note with an icon. */
export function Hint({ icon = 'info', children }: { icon?: IconName; children: string }) {
  const p = usePalette()
  return (
    <View layout={{ flexDirection: 'row', gap: 9, alignItems: 'flex-start', paddingTop: 4, paddingBottom: 10, paddingHorizontal: 20 }}>
      <Icon name={icon} size={17} color={p.quiet} layout={{ marginTop: 2 }} />
      <T t="hint" color={p.quiet} layout={{ flex: 1 }}>{children}</T>
    </View>
  )
}

/** .sinfo — the status card at the top of a sheet. */
export function InfoCard({ children, onPress }: { children: ReactNode; onPress?: () => void }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} pressedScale={0.99} style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, marginBottom: 4, paddingVertical: 14, paddingHorizontal: 16, gap: 6 }}>
      {children}
    </Pressable>
  )
}
