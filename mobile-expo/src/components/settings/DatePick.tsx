'use no memo'
// The phone's own date picker for one exact day (a project's deadline). Android: Material's date dialog (Expo UI,
// opens as soon as it mounts, closes itself). iOS: the inline calendar in a bottom sheet, with Save at the bottom.
// The day is handed back as YYYY-MM-DD in the phone's own time zone (the website stores the deadline that way).

import { DateTimePicker } from '@expo/ui/community/datetime-picker'
import { Button, useThemeColor, type BottomSheetRef } from 'heroui-native'
import { useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import { useUniwind } from 'uniwind'
import { Sheet } from '../Sheet'
import { dayFrom, isoDay } from './pick'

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
