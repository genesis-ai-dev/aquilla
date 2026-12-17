'use no memo'
// The choice controls every page shares (Sam, Dec 17):
//   - Tick (q295): a plain filled checkbox, blue with a white tick when on, light grey when off. No outline and no
//     animation, so nothing "slides into a box".
//   - CheckList (q296): pick one thing from a list. The chosen row carries a checkmark; the others carry nothing (no
//     radio circles).
//   - Dropdown (q298): 2–5 short options with no explanations open the phone's own small menu next to the control,
//     not a bottom sheet (Expo UI's MenuView: Material's dropdown on Android, the system menu on iPhone).

import { AppMenu as MenuView } from './menu/AppMenu'
import { Separator } from 'heroui-native'
import { Check, Info, type LucideIcon } from 'lucide-react-native'
import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Icon } from './Icon'
import { notify } from './toast'

/** A plain filled checkbox (q295). Tapping it flips it; leave out onChange when the whole row is the control. */
export function Tick({ on, onChange, label }: { on: boolean; onChange?: (on: boolean) => void; label?: string }) {
  const box = (
    <View className={`h-[22px] w-[22px] items-center justify-center rounded-md ${on ? 'bg-accent' : 'bg-default'}`}>
      {on ? <Icon icon={Check} size={16} tone="accent-foreground" strokeWidth={3} /> : null}
    </View>
  )
  if (!onChange) return <View accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={label}>{box}</View>
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={label} hitSlop={10} onPress={() => onChange(!on)}>
      {box}
    </Pressable>
  )
}

export type CheckOption<K extends string> = { key: K; label: string; sub?: string; icon?: LucideIcon; /** Drawn in the icon's place (an organization's own mark). */ lead?: ReactNode; disabledWhy?: string }

/**
 * Pick one (q296): each option a row, a checkmark on the chosen one. A row that can't be chosen here stays readable,
 * with an (i) on the right, and tapping it says why (the rows' rule). `bare`: no card around it (inside a card already).
 */
export function CheckList<K extends string>({ value, options, onChange, isDisabled, bare }: { value: K | undefined; options: CheckOption<K>[]; onChange: (k: K) => void; isDisabled?: boolean; bare?: boolean }) {
  const rows = options.map((o, i) => {
    const chosen = o.key === value
    const off = o.disabledWhy !== undefined
    return (
      <View key={o.key}>
        {i > 0 ? <Separator className="mx-4" /> : null}
        <Pressable
          accessibilityRole="radio"
          accessibilityState={{ checked: chosen, disabled: isDisabled }}
          accessibilityHint={o.disabledWhy}
          disabled={isDisabled}
          onPress={() => (off ? notify(o.disabledWhy!) : onChange(o.key))}
          className="min-h-12 flex-row items-center gap-3 px-4 py-3 active:bg-default"
        >
          {o.lead ?? (o.icon ? <Icon icon={o.icon} tone={off ? 'muted' : 'accent'} /> : null)}
          <View className="min-w-0 flex-1">
            <Text className={`font-sans text-base leading-6 ${isDisabled ? 'text-muted' : 'text-foreground'} ${chosen ? 'font-medium' : ''}`}>{o.label}</Text>
            {o.sub ? <Text className="font-sans text-sm leading-5 text-muted">{o.sub}</Text> : null}
          </View>
          {off ? <Icon icon={Info} size={20} /> : chosen ? <Icon icon={Check} size={22} tone="accent" strokeWidth={2.5} /> : <View className="w-[22px]" />}
        </Pressable>
      </View>
    )
  })
  if (bare) return <View>{rows}</View>
  return <View className="overflow-hidden rounded-3xl bg-surface">{rows}</View>
}

export type DropdownOption<K extends string> = { key: K; label: string; disabled?: boolean }

/**
 * A short choice (q298: 2–5 options, no explanations) as the phone's own dropdown menu, anchored to `children` (the
 * control that shows the current value). The chosen option carries the menu's checkmark.
 */
export function Dropdown<K extends string>({ value, options, onChange, children, title, extra }: { value: K | undefined; options: DropdownOption<K>[]; onChange: (k: K) => void; children: ReactNode; title?: string; extra?: { label: string; run: () => void } }) {
  const EXTRA = '__extra__'
  return (
    <MenuView
      title={title}
      shouldOpenOnLongPress={false}
      actions={(() => {
        const opts = options.map((o) => ({ id: o.key, title: o.label, state: o.key === value ? ('on' as const) : ('off' as const), attributes: o.disabled ? { disabled: true } : undefined }))
        // The extra row ("More filters…") sits in a group of its own under the options
        return extra ? [{ id: '__options__', title: '', displayInline: true, subactions: opts }, { id: EXTRA, title: extra.label }] : opts
      })()}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === EXTRA) extra?.run()
        else onChange(nativeEvent.event as K)
      }}
    >
      {children}
    </MenuView>
  )
}
