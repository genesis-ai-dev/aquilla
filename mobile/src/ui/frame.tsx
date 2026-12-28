'use no memo'
// The app frame's parts (area 1, fresh mock-up): the floating tab dock (Home, Inbox, You: q197, Library removed Nov
// 30), the thin amber offline strip that pushes the screen down (q200), the screen header with its round ‹, and the
// list parts Home and a project's page share (.sec, .panel, .lrow, the progress bars). Each is named after the
// mock-up's CSS class.

import { Children, Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ScrollView, ScrollViewContent, type TextInputRef, type ViewProps, type ViewRef, useKeyboardInset, useSafeAreaInsets, View, type ColorValue } from 'nitro-ui-renderer'
import { metrics, usePalette, useShadows } from '../design/aquilla'
import { useApp, useSession, useUpdates } from '../app/state'
import { Icon, type IconName } from './Icon'
import { Input } from './Input'
import { setCaret, setInputKind, setViewLabel } from '../native/phone'
import { reveal } from './reveal'
import { Pressable, RoundButton } from './parts'
import { T } from './T'

export type Tab = 'home' | 'inbox' | 'you'

/** .tabdock — Home, Inbox (blue dot when something is unread, q198), You. */
export function TabDock({ tab, onTab }: { tab: Tab | undefined; onTab: (t: Tab) => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const unread = session.unreadCount
  // test builds: a newer build waits (data/selfUpdate.ts)
  const updates = useUpdates()
  const tabs: [Tab, string, IconName, number][] = [
    ['home', 'Home', 'house', 0],
    ['inbox', 'Inbox', 'inbox', unread],
    ['you', 'You', 'circle-user', updates.hasUpdate ? 1 : 0],
  ]
  return (
    <View
      style={{ background: p.dock, cornerRadius: metrics.dockRadius, boxShadow: shadows.float }}
      layout={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + metrics.dockBottom, height: metrics.dockHeight, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 5 }}
    >
      {tabs.map(([key, label, icon, n]) => {
        const on = key === tab
        return (
          <Pressable
            key={key}
            onPress={() => onTab(key)}
            pressedScale={0.94}
            style={{ background: on ? p.tint : undefined, cornerRadius: 16 }}
            layout={{ flex: 1, height: 56, marginHorizontal: 6, alignItems: 'center', justifyContent: 'center', gap: 3 }}
          >
            <Icon name={icon} size={24} color={on ? p.blue : p.quiet} />
            <T t="tabDock" color={on ? p.blue : p.quiet}>{label}</T>
            {n > 0 ? <View style={{ background: p.blue, cornerRadius: 5 }} layout={{ position: 'absolute', top: 7, left: '58%', width: 9, height: 9 }} /> : null}
          </Pressable>
        )
      })}
    </View>
  )
}

/** The strip while a test build pretends to be offline: what it says, then the tap's action. */
export const PRETEND_STRIP_WORDS = ['Pretending to be offline ·', 'Turn off'] as const

/**
 * The amber strip under the status bar while offline (q200). It takes its own height, so the screen moves down
 * rather than hiding under it. Says how many changes wait when a project is open.
 */
export function OfflineStrip() {
  const p = usePalette()
  const session = useSession()
  const insets = useSafeAreaInsets()
  if (!session.isSignedIn) return <View layout={{ height: insets.top }} />
  // A test build's "Pretend to be offline": its own look (ink, not the real offline amber), and a tap turns it off
  if (session.pretendOffline) {
    return (
      <View layout={{ paddingTop: insets.top }}>
        <Pressable
          onPress={() => session.setPretendOffline(false)}
          style={{ background: p.inverse }}
          layout={{ height: 28, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}
        >
          <Icon name="flask-conical" size={15} color={p.onInverse} />
          <T t="strip" color={p.onInverse}>{PRETEND_STRIP_WORDS[0]}</T>
          <T t="strip" color={p.inverseLink}>{PRETEND_STRIP_WORDS[1]}</T>
        </Pressable>
      </View>
    )
  }
  if (session.canReach) return <View layout={{ height: insets.top }} />
  const waiting = session.project?.waitingCount ?? 0
  return (
    <View layout={{ paddingTop: insets.top }}>
      <View style={{ background: p.amber }} layout={{ height: 28, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
        <Icon name="cloud-off" size={15} color={p.onAmber} />
        <T t="strip" color={p.onAmber}>{waiting > 0 ? `Offline: ${waiting} change${waiting === 1 ? '' : 's'} waiting to send` : 'Offline: your work is saved on this phone'}</T>
      </View>
    </View>
  )
}

/**
 * A full page: the mist canvas, the offline strip on top, then the page. While the keyboard is up the page ends
 * above it, so a reply box or search field low on the page stays in sight (the scroll view scrolls to it).
 */
export function Page({ children, background }: { children: ReactNode; background?: ColorValue }) {
  const p = usePalette()
  const keyboard = useKeyboardInset()
  return (
    <View style={{ background: background ?? p.mist }} layout={{ flex: 1 }}>
      <OfflineStrip />
      <View layout={{ flex: 1 }}>{children}</View>
      {keyboard > 0 ? <View layout={{ height: keyboard }} /> : null}
    </View>
  )
}

/** .hd — the round ‹ (back one level, q197), a title, and buttons on the right. */
export function Header({ title, sub, onBack, right }: { title?: string; sub?: string; onBack?: () => void; right?: ReactNode }) {
  const p = usePalette()
  return (
    <View layout={{ height: metrics.headerHeight, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 12, paddingRight: 14 }}>
      {onBack ? <RoundButton icon="chevron-left" onPress={onBack} /> : null}
      <View layout={{ flex: 1, minWidth: 0 }}>
        {title ? <T t="headerTitle" color={p.ink} numberOfLines={1}>{title}</T> : null}
        {sub ? <T t="headerSub" color={p.quiet} numberOfLines={1} layout={{ marginTop: 2 }}>{sub}</T> : null}
      </View>
      {right}
    </View>
  )
}

/** A scrolling page body with room at the bottom for the dock. */
export function Scroll({ children, bottom = 150, padded = true }: { children: ReactNode; bottom?: number; padded?: boolean }) {
  const insets = useSafeAreaInsets()
  return (
    <ScrollView layout={{ flex: 1 }}>
      <ScrollViewContent layout={{ paddingHorizontal: padded ? metrics.gutter : 0, paddingTop: 4, paddingBottom: insets.bottom + bottom }}>{children}</ScrollViewContent>
    </ScrollView>
  )
}

/** .bigt h1 — a top-level page's big Literata title. */
export function BigTitle({ children, right }: { children: string; right?: ReactNode }) {
  const p = usePalette()
  return (
    <View layout={{ paddingTop: 8, paddingHorizontal: 8, paddingBottom: 14, flexDirection: 'row', alignItems: 'flex-end', gap: 10 }}>
      <T t="heroTitle" color={p.ink} layout={{ flex: 1, minWidth: 0 }}>{children}</T>
      {right}
    </View>
  )
}

/** .sec — a section label, with an optional blue action on the right. */
export function Section({ children, action, onAction, extra, chevron, right }: { children: string; action?: string; onAction?: () => void; extra?: ReactNode; chevron?: boolean; right?: ReactNode }) {
  const p = usePalette()
  return (
    <View layout={{ paddingTop: 16, paddingBottom: 8, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}>
      <T t="section" color={p.quiet} layout={{ flexShrink: 1 }}>{children}</T>
      {extra}
      <View layout={{ flex: 1 }} />
      {action ? (
        <Pressable onPress={onAction} layout={{ height: 44, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <T t="section" color={p.blue}>{action}</T>
          {chevron ? <Icon name="chevron-down" size={16} color={p.blue} /> : null}
        </Pressable>
      ) : null}
      {right}
    </View>
  )
}

/** .panel — a white rounded card holding rows, with hairlines between them. */
export function Panel({ children, inset = 16 }: { children: ReactNode; inset?: number }) {
  const p = usePalette()
  const shadows = useShadows()
  const rows = Children.toArray(children).filter(Boolean)
  return (
    <View style={{ background: p.paper, cornerRadius: 24, boxShadow: shadows.card }} layout={{ marginBottom: 14, overflow: 'hidden' }}>
      {rows.map((row, i) => (
        <Fragment key={i}>
          {i > 0 ? <View style={{ background: p.line }} layout={{ height: 1, marginLeft: inset }} /> : null}
          {row}
        </Fragment>
      ))}
    </View>
  )
}

/** .lrow — a list row: an icon (or a tinted round icon), title and small line, then whatever goes on the right. */
export function ListRow({
  icon,
  iconTone,
  round,
  title,
  sub,
  subColor,
  dim,
  onPress,
  right,
  children,
  plain,
}: {
  /** A regular-weight title (menu-like rows such as Import files). */
  plain?: boolean
  icon?: IconName
  iconTone?: ColorValue
  /** The icon sits in a tinted circle (.cb.sm), as in the Inbox and Assigned to you. */
  round?: boolean
  title: string
  sub?: string
  subColor?: ColorValue
  dim?: boolean
  onPress?: () => void
  right?: ReactNode
  children?: ReactNode
}) {
  const p = usePalette()
  const tone = iconTone ?? p.blue
  return (
    <Pressable onPress={onPress} pressedScale={0.99} style={{ opacity: dim ? 0.62 : 1 }} layout={{ minHeight: 66, paddingVertical: 10, paddingLeft: 16, paddingRight: 12, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      {icon && round ? (
        <View style={{ background: tint(tone), cornerRadius: 18 }} layout={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <Icon name={icon} size={19} color={tone} />
        </View>
      ) : icon ? (
        <Icon name={icon} size={20} color={tone} />
      ) : null}
      <View layout={{ flex: 1, minWidth: 0 }}>
        <T t={plain ? 'row' : 'listTitle'} color={p.ink}>{title}</T>
        {sub ? <T t="listSub" color={subColor ?? p.quiet} layout={{ marginTop: 2 }}>{sub}</T> : null}
        {children}
      </View>
      {right}
    </Pressable>
  )
}

/** A colour at 14% over the card, for the round icons (the mock-up's color-mix 14%). */
export function tint(color: ColorValue): ColorValue {
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return color
  return `${color}24`
}

/** .bar — progress: the solid part done (validated or approved), the faint part waiting for a check. */
export function ProgressBar({ done, waiting, total, audio, width }: { done: number; waiting: number; total: number; audio?: boolean; width?: number }) {
  const p = usePalette()
  const n = Math.max(1, total)
  const solid = audio ? p.plum : p.blue
  const faint = audio ? p.plumSoft : `${typeof p.blue === 'string' ? p.blue : '#0E6EAC'}59`
  return (
    <View style={{ background: p.track, cornerRadius: 4 }} layout={{ height: 8, flexDirection: 'row', overflow: 'hidden', width: width ?? '100%', flexShrink: 0 }}>
      <View style={{ background: solid }} layout={{ width: `${(done / n) * 100}%`, height: 8 }} />
      <View style={{ background: faint }} layout={{ width: `${(Math.max(0, waiting) / n) * 100}%`, height: 8 }} />
    </View>
  )
}

/** .empty-note — an icon in a grey circle, a Literata title, a quiet line, and what to do. */
export function EmptyNote({ icon, title, text, children }: { icon: IconName; title: string; text?: string; children?: ReactNode }) {
  const p = usePalette()
  return (
    <View layout={{ paddingVertical: 40, paddingHorizontal: 24, alignItems: 'center' }}>
      <View style={{ background: p.chip, cornerRadius: 32 }} layout={{ width: 64, height: 64, alignItems: 'center', justifyContent: 'center', marginBottom: 12 }}>
        <Icon name={icon} size={28} color={p.quiet} />
      </View>
      <T t="emptyTitle" color={p.ink} align="center">{title}</T>
      {text ? <T t="body" color={p.quiet} align="center" layout={{ marginTop: 6 }}>{text}</T> : null}
      {children}
    </View>
  )
}

/** .fld — a search field on a white rounded card. */
export function SearchField({ value, onChange, placeholder, flat }: { value: string; onChange: (v: string) => void; placeholder: string; flat?: boolean }) {
  const p = usePalette()
  const shadows = useShadows()
  return (
    <View style={{ background: p.paper, cornerRadius: 17, boxShadow: flat ? undefined : shadows.card }} layout={{ minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }}>
      <Icon name="search" size={20} color={p.quiet} />
      <Field value={value} onChange={onChange} placeholder={placeholder} layout={{ flex: 1, minWidth: 0, minHeight: 46 }} />
      {value ? (
        <Pressable onPress={() => onChange('')} layout={{ width: 36, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="x" size={18} color={p.quiet} />
        </Pressable>
      ) : null}
    </View>
  )
}

/** .radio — a round choice mark. */
export function Radio({ on }: { on: boolean }) {
  const p = usePalette()
  return <View style={{ borderColor: on ? p.blue : p.quiet, cornerRadius: 12, opacity: on ? 1 : 0.7 }} layout={{ width: 24, height: 24, borderWidth: on ? 7 : 2, flexShrink: 0 }} />
}

/** Shows a toast from anywhere in the frame. */
export function useToaster() {
  return useApp().ui
}

/**
 * A one-line field that follows `value` (NitroUI's field keeps its own text; this sets it when the value changes
 * from outside, such as Clear). `secure` hides the letters (passwords); `shown` shows a secure field's letters again
 * (the eye button), keeping the keyboard and the caret where they are.
 */
export function Field({
  value,
  onChange,
  placeholder,
  layout,
  secure,
  shown,
  keyboard,
  onSubmit,
  autoFocus,
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  layout?: ViewProps['layout']
  secure?: boolean
  shown?: boolean
  keyboard?: 'email' | 'number'
  onSubmit?: () => void
  autoFocus?: boolean
}) {
  const p = usePalette()
  const ref = useRef<TextInputRef | null>(null)
  // A value set from code (Clear, a picked @mention) puts the caret at its end. Mid-word on a composing keyboard,
  // NitroUI holds setText back until the word is confirmed, so the value and caret wait for that (as the editor does).
  const held = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const input = ref.current
    if (!input || input.text === value) return
    input.setText(value)
    if (input.markedTextRange) held.current = value
    else setCaret(input, value.length)
  }, [value])
  useLayoutEffect(() => {
    if (ref.current && (secure || keyboard)) setInputKind(ref.current, secure ? reveal(!!shown).kind : (keyboard ?? 'text'))
  }, [secure, shown, keyboard])
  useLayoutEffect(() => {
    if (autoFocus) setTimeout(() => ref.current?.focus(), 250)
  }, [autoFocus])
  void onSubmit
  return (
    <Input
      ref={ref}
      t="field"
      color={p.inputInk}
      placeholderColor={p.inputPlaceholder}
      accentColor={p.blue}
      defaultValue={value}
      placeholder={placeholder}
      onTextChanged={(c) => {
        const waiting = held.current
        if (waiting !== undefined && !c.markedTextRange) {
          held.current = undefined
          if (ref.current) {
            if (ref.current.text !== waiting) ref.current.setText(waiting)
            setCaret(ref.current, waiting.length)
          }
          onChange(waiting)
          return
        }
        onChange(c.text)
      }}
      layout={layout}
    />
  )
}

/** .tin — a field with a border on its own line, with a label above (.flabel). */
/** `compact` is the tighter one for pages that should fit on one screen (sign-in). */
/** A `secure` field has the eye button at its right end: hidden by default, a tap shows the letters. */
export function LabeledField(props: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; secure?: boolean; keyboard?: 'email' | 'number'; onSubmit?: () => void; autoFocus?: boolean; compact?: boolean }) {
  const p = usePalette()
  const c = props.compact
  const [shown, setShown] = useState(false)
  return (
    <View>
      <T t="section" color={p.quiet} layout={{ marginTop: c ? 8 : 14, marginBottom: c ? 4 : 6, marginHorizontal: 4 }}>{props.label}</T>
      <View style={{ background: p.paper, borderColor: p.line, cornerRadius: c ? 14 : 16 }} layout={{ minHeight: c ? 46 : 52, borderWidth: 1.5, paddingLeft: 14, paddingRight: props.secure ? 2 : 14, flexDirection: 'row', alignItems: 'center' }}>
        <Field value={props.value} onChange={props.onChange} placeholder={props.placeholder} secure={props.secure} shown={shown} keyboard={props.keyboard} onSubmit={props.onSubmit} autoFocus={props.autoFocus} layout={{ flex: 1, minWidth: 0, minHeight: c ? 42 : 48 }} />
        {props.secure ? <RevealButton shown={shown} onPress={() => setShown(!shown)} size={c ? 42 : 48} /> : null}
      </View>
    </View>
  )
}

/** The eye at the end of a password field: "Show password" / "Hide password" for screen readers, as on the laptop. */
function RevealButton({ shown, onPress, size }: { shown: boolean; onPress: () => void; size: number }) {
  const p = usePalette()
  const r = reveal(shown)
  const ref = useRef<ViewRef | null>(null)
  useLayoutEffect(() => {
    if (ref.current) setViewLabel(ref.current, r.label)
  }, [r.label])
  return (
    <View ref={ref} layout={{ width: size, height: size, flexShrink: 0 }}>
      <Pressable onPress={onPress} pressedScale={0.9} layout={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={r.icon} size={20} color={p.quiet} />
      </Pressable>
    </View>
  )
}

/** The pick-up card's bar: one rounded segment per line (validated, translated, AI draft, empty), as the mock-up. */
export function LineMarks({ marks }: { marks: string }) {
  const p = usePalette()
  const colour = (m: string) => (m === 'v' ? p.leaf : m === 't' ? p.leafSoft : m === 'a' ? p.violetSoft : p.track)
  return (
    <View layout={{ flexDirection: 'row', gap: marks.length > 30 ? 2 : 5, height: 8 }}>
      {[...marks].map((m, i) => (
        <View key={i} style={{ background: colour(m), cornerRadius: 4 }} layout={{ flex: 1, height: 8 }} />
      ))}
    </View>
  )
}
