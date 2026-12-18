'use no memo'
// The phone's own date picker for one exact day (a project's deadline). Android: Material's date dialog (Expo UI,
// opens as soon as it mounts, closes itself). iOS: the inline calendar in a bottom sheet, with Save at the bottom.
// The day is handed back as YYYY-MM-DD in the phone's own time zone (the website stores the deadline that way).

import { DateTimePicker } from '@expo/ui/community/datetime-picker'
import { Button, ListGroup, useThemeColor, type BottomSheetRef } from 'heroui-native'
import type { LucideIcon } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import { Dropdown } from '../choice'
import { useUniwind } from 'uniwind'
import { Icon } from '../Icon'
import { Sheet } from '../Sheet'
import { notify } from '../toast'
import { dayFrom, isoDay } from './pick'
import { dayOf } from './parts'

export { isoDay }

/**
 * open(value, onPick) shows the picker; render `picker` once in the page. Picking a day closes it and hands back
 * "YYYY-MM-DD"; Cancel hands back nothing.
 */
export function useDatePick(title: string) {
  const [shown, setShown] = useState<Date | undefined>(undefined)
  const [day, setDay] = useState<Date>(new Date())
  const done = useRef<((iso: string) => void) | undefined>(undefined)
  const ref = useRef<BottomSheetRef>(null)
  const [accent] = useThemeColor(['accent'])
  const { theme } = useUniwind()
  useEffect(() => {
    if (shown && Platform.OS !== 'android') void ref.current?.present()
  }, [shown])
  const open = (value: string | null | undefined, onPick: (iso: string) => void) => {
    done.current = onPick
    const d = dayFrom(value)
    setDay(d)
    setShown(d)
  }
  const pick = (d: Date) => {
    setShown(undefined)
    done.current?.(isoDay(d))
  }
  const picker =
    Platform.OS === 'android' ? (
      shown ? (
        <DateTimePicker
          value={shown}
          mode="date"
          presentation="dialog"
          accentColor={accent}
          themeVariant={theme === 'dark' ? 'dark' : 'light'}
          positiveButton={{ label: 'Save' }}
          negativeButton={{ label: 'Cancel' }}
          onValueChange={(_e, d) => pick(d)}
          onDismiss={() => setShown(undefined)}
        />
      ) : null
    ) : (
      <Sheet
        sheetRef={ref}
        title={title}
        onDismissed={() => setShown(undefined)}
        footer={
          <>
            <Button variant="secondary" className="flex-1" onPress={() => void ref.current?.dismiss()}>
              Cancel
            </Button>
            <Button
              className="flex-1"
              onPress={() => {
                void ref.current?.dismiss()
                pick(day)
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <DateTimePicker value={day} mode="date" display="inline" accentColor={accent} themeVariant={theme === 'dark' ? 'dark' : 'light'} onValueChange={(_e, d) => setDay(d)} />
      </Sheet>
    )
  return { open, picker }
}

/**
 * A date on a settings row (q303, as phone settings do): the label on the left, the day on the right. Tapping the row
 * opens the phone's own date picker straight away; Clear takes the date off. `disabledWhy`: can't be changed here,
 * and a tap says why.
 */
export function DateRow({ icon, title, value, onOpen, onClear, empty = 'None', disabledWhy, quick, onQuick }: { icon?: LucideIcon; title: string; value: string | null | undefined; onOpen: () => void; onClear?: () => void; empty?: string; disabledWhy?: string; quick?: QuickDay[]; onQuick?: (day: string) => void }) {
  const off = disabledWhy !== undefined
  // With quick choices ("In 3 months"), a tap opens a small dropdown of them; its last row, Pick a date…, opens the
  // phone's calendar
  if (quick?.length && onQuick && !off) return <QuickDateRow icon={icon} title={title} value={value} empty={empty} quick={quick} onQuick={onQuick} onOpen={onOpen} onClear={onClear} />
  return (
    <ListGroup.Item onPress={() => (off ? notify(disabledWhy) : onOpen())} accessibilityHint="Opens the phone’s calendar">
      {icon ? (
        <ListGroup.ItemPrefix>
          <Icon icon={icon} tone={off ? 'muted' : 'accent'} />
        </ListGroup.ItemPrefix>
      ) : null}
      <ListGroup.ItemContent>
        <ListGroup.ItemTitle>{title}</ListGroup.ItemTitle>
      </ListGroup.ItemContent>
      {value && onClear && !off ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Clear ${title.toLowerCase()}`} hitSlop={8} onPress={onClear} className="h-11 justify-center px-2 active:opacity-60">
          <Text className="font-sans text-sm leading-5 text-muted">Clear</Text>
        </Pressable>
      ) : null}
      {/* The day in the accent once set, in the same size as every row's value */}
      <Text className={`font-sans text-sm leading-5 ${value && !off ? 'font-medium text-accent' : 'text-muted'}`} numberOfLines={1}>
        {value ? dayOf(value) : empty}
      </Text>
    </ListGroup.Item>
  )
}

export type QuickDay = { label: string; day: string }

/** Deadlines a few months out, each with its day: "In 3 months (Mar 17)". */
export function monthsFromNow(months: number[], now = new Date()): QuickDay[] {
  return months.map((m) => {
    const d = new Date(now.getFullYear(), now.getMonth() + m, now.getDate())
    return { label: `In ${m} month${m > 1 ? 's' : ''} (${dayOf(isoDay(d))})`, day: isoDay(d) }
  })
}

function QuickDateRow({ icon, title, value, empty, quick, onQuick, onOpen, onClear }: { icon?: LucideIcon; title: string; value: string | null | undefined; empty: string; quick: QuickDay[]; onQuick: (day: string) => void; onOpen: () => void; onClear?: () => void }) {
  // The menu's host sizes itself to what it wraps, so the row gets the group's full width (as DropdownRow does)
  const [width, setWidth] = useState(0)
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} className="flex-row items-center">
      <Dropdown title={title} value={value ?? undefined} options={quick.map((q) => ({ key: q.day, label: q.label }))} onChange={onQuick} extra={{ label: 'Pick a date…', run: onOpen }}>
        <View pointerEvents="none" accessible accessibilityRole="button" accessibilityLabel={`${title}, ${value ? dayOf(value) : empty}`} style={width ? { width: onClear && value ? width - 64 : width } : undefined}>
          <ListGroup.Item>
            {icon ? (
              <ListGroup.ItemPrefix>
                <Icon icon={icon} tone="accent" />
              </ListGroup.ItemPrefix>
            ) : null}
            <ListGroup.ItemContent>
              <ListGroup.ItemTitle>{title}</ListGroup.ItemTitle>
            </ListGroup.ItemContent>
            <Text className={`font-sans text-sm leading-5 ${value ? 'font-medium text-accent' : 'text-muted'}`} numberOfLines={1}>
              {value ? dayOf(value) : empty}
            </Text>
          </ListGroup.Item>
        </View>
      </Dropdown>
      {value && onClear ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Clear ${title.toLowerCase()}`} hitSlop={8} onPress={onClear} className="h-11 w-16 items-center justify-center active:opacity-60">
          <Text className="font-sans text-sm leading-5 text-muted">Clear</Text>
        </Pressable>
      ) : null}
    </View>
  )
}
