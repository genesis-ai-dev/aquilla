'use no memo'
// The React Compiler would cache what this reads from the session and project stores, whose objects never change
// identity; it re-renders on every store change instead (useSession subscribes).

// The rows every menu, sheet and settings page is made of, so all menus look the same (meeting Dec 14: the editor's
// milestone ⋯ looked like desktop and unlike every other phone menu). HeroUI ListGroup items in groups, with a
// short label above each group. A row that can't be used right now stays visible, greyed, and says why when tapped.

import { ListGroup, Separator, Switch } from 'heroui-native'
import type { LucideIcon } from 'lucide-react-native'
import { Children, isValidElement, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { Icon } from './Icon'
import { notify } from './toast'

/** A group of rows on one card, with an optional short label above it. Separators go between rows. */
export function Group({ label, children, className }: { label?: string; children: ReactNode; className?: string }) {
  const items = Children.toArray(children).filter((c) => isValidElement(c))
  if (items.length === 0) return null
  return (
    <View className={`gap-1.5 ${className ?? ''}`}>
      {label ? <GroupLabel>{label}</GroupLabel> : null}
      <ListGroup>
        {items.map((c, i) => (
          <View key={i}>
            {i > 0 ? <Separator className="mx-4" /> : null}
            {c}
          </View>
        ))}
      </ListGroup>
    </View>
  )
}

export function GroupLabel({ children }: { children: ReactNode }) {
  return <Text className="px-1 pt-2 font-sans text-sm font-medium leading-5 text-muted">{children}</Text>
}

type RowProps = {
  icon?: LucideIcon
  title: string
  sub?: string
  /** A short value on the right ("3 lines", "Kept"). */
  right?: string
  /** Anything else on the right (a switch, a button). */
  trailing?: ReactNode
  /** Shows the › for rows that open another page or step. */
  next?: boolean
  tone?: 'danger' | 'accent'
  /** Greyed, and tapping says this. */
  disabledWhy?: string
  onPress?: () => void
}

export function Row({ icon, title, sub, right, trailing, next, tone, disabledWhy, onPress }: RowProps) {
  const off = disabledWhy !== undefined
  return (
    <ListGroup.Item onPress={off ? () => notify(disabledWhy) : onPress} disabled={!onPress && !off} className={off ? 'opacity-50' : undefined}>
      {icon ? (
        <ListGroup.ItemPrefix>
          <Icon icon={icon} tone={tone === 'danger' ? 'danger' : tone === 'accent' ? 'accent' : 'muted'} />
        </ListGroup.ItemPrefix>
      ) : null}
      <ListGroup.ItemContent>
        <ListGroup.ItemTitle className={tone === 'danger' ? 'text-danger' : tone === 'accent' ? 'text-accent' : undefined}>{title}</ListGroup.ItemTitle>
        {sub ? <ListGroup.ItemDescription>{sub}</ListGroup.ItemDescription> : null}
      </ListGroup.ItemContent>
      {right ? (
        <Text className="max-w-[45%] font-sans text-sm leading-5 text-muted" numberOfLines={1}>
          {right}
        </Text>
      ) : null}
      {trailing}
      {next ? <ListGroup.ItemSuffix /> : null}
    </ListGroup.Item>
  )
}

/** A row that is a real switch: tapping the row or the switch flips it. */
export function SwitchRow({ icon, title, sub, value, onChange, disabledWhy }: { icon?: LucideIcon; title: string; sub?: string; value: boolean; onChange: (v: boolean) => void; disabledWhy?: string }) {
  const off = disabledWhy !== undefined
  return (
    <ListGroup.Item onPress={() => (off ? notify(disabledWhy) : onChange(!value))} accessibilityRole="switch" accessibilityState={{ checked: value, disabled: off }}>
      {icon ? (
        <ListGroup.ItemPrefix>
          <Icon icon={icon} />
        </ListGroup.ItemPrefix>
      ) : null}
      <ListGroup.ItemContent>
        <ListGroup.ItemTitle>{title}</ListGroup.ItemTitle>
        {sub ? <ListGroup.ItemDescription>{sub}</ListGroup.ItemDescription> : null}
      </ListGroup.ItemContent>
      <Switch isSelected={value} isDisabled={off} onSelectedChange={onChange} />
    </ListGroup.Item>
  )
}

/** One quiet sentence under or between groups. */
export function Hint({ children, icon }: { children: ReactNode; icon?: LucideIcon }) {
  return (
    <View className="flex-row gap-2 px-1 py-1">
      {icon ? <Icon icon={icon} size={16} /> : null}
      <Text className="flex-1 font-sans text-sm leading-5 text-muted">{children}</Text>
    </View>
  )
}

/** A centred message for an empty list or a page with nothing yet. */
export function Empty({ children }: { children: ReactNode }) {
  return <Text className="p-8 text-center font-sans text-base leading-6 text-muted">{children}</Text>
}
