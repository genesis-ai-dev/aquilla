'use no memo'
// The React Compiler would cache what this reads from the session and project stores, whose objects never change
// identity; it re-renders on every store change instead (useSession subscribes).

// The rows every menu, sheet and settings page is made of, so all menus look the same (meeting Dec 14: the editor's
// milestone ⋯ looked like desktop and unlike every other phone menu). HeroUI ListGroup items in groups, with a
// short label above each group. Row icons are the brand blue (the NitroUI look). A row that can't be used here stays
// at full strength (greyed rows made whole pages look switched off, Sam Dec 15): its icon goes quiet, a short note or
// an (i) sits on the right, and tapping it says why.

import { ListGroup, Separator, Switch } from 'heroui-native'
import { Info, Sparkles, WandSparkles, type LucideIcon } from 'lucide-react-native'
import { Children, isValidElement, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { Icon, IconBadge } from './Icon'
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
  return <Text className="px-1 pt-3 font-sans text-sm font-semibold leading-5 text-muted">{children}</Text>
}

type RowProps = {
  icon?: LucideIcon
  /** Drawn where the icon goes, in its place (an organization's own mark). */
  lead?: ReactNode
  /** Draws the icon in a soft round tint of this colour (tasks, notifications): what kind of thing it is at a glance. */
  badge?: 'accent' | 'success' | 'ai' | 'audio' | 'danger' | 'warning'
  title: string
  sub?: string
  /** A short value on the right ("3 lines", "Kept"). */
  right?: string
  /** Anything else on the right (a switch, a button). */
  trailing?: ReactNode
  /** Shows the › for rows that open another page or step. */
  next?: boolean
  tone?: 'danger' | 'accent' | 'ai' | 'audio'
  /** Can't be used here: quiet icon, an (i) unless `right` says why, and tapping says this. */
  disabledWhy?: string
  onPress?: () => void
}

export function Row({ icon, lead, badge, title, sub, right, trailing, next, tone, disabledWhy, onPress }: RowProps) {
  const off = disabledWhy !== undefined
  return (
    <ListGroup.Item onPress={off ? () => notify(disabledWhy) : onPress} disabled={!onPress && !off}>
      {lead ? (
        <ListGroup.ItemPrefix>{lead}</ListGroup.ItemPrefix>
      ) : icon ? (
        <ListGroup.ItemPrefix>
          {badge ? <IconBadge icon={icon} tone={badge} /> : <Icon icon={icon} tone={off ? 'muted' : (tone ?? toneOf(icon))} />}
        </ListGroup.ItemPrefix>
      ) : null}
      <ListGroup.ItemContent>
        <ListGroup.ItemTitle className={tone === 'danger' && !off ? 'text-danger' : tone === 'accent' && !off ? 'text-accent' : undefined}>{title}</ListGroup.ItemTitle>
        {sub ? <ListGroup.ItemDescription>{sub}</ListGroup.ItemDescription> : null}
      </ListGroup.ItemContent>
      {right ? (
        <Text className="max-w-[45%] font-sans text-sm leading-5 text-muted" numberOfLines={1}>
          {right}
        </Text>
      ) : null}
      {off && !right && !trailing ? <Icon icon={Info} size={18} /> : null}
      {trailing}
      {next && !off ? <ListGroup.ItemSuffix /> : null}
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
          <Icon icon={icon} tone={off ? 'muted' : toneOf(icon)} />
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

/** Row icons are Aquilla blue, except AI's sparkles, which are violet wherever they appear (one rule, no per-row tones). */
function toneOf(icon: LucideIcon): 'accent' | 'ai' {
  return icon === Sparkles || icon === WandSparkles ? 'ai' : 'accent'
}
