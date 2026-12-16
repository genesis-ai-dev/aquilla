// The one bottom sheet (decision Dec 14, option B: HeroUI Native's BottomSheet, TrueSheet underneath; native on both
// platforms). Every menu, filter and multi-step flow opens from the bottom in this.
//   - Title row: ‹ when on a nested step, the title and one short line, an optional action (Search), and the CloseButton.
//   - The body scrolls; its scroll view is the sheet's scrollableRef, so a list hands off to the sheet's drag.
//   - The footer (the step's buttons) is the sheet's own sticky footer slot, which rises above the keyboard.
//   - Nested steps: on a step with ‹, Android Back steps back instead of closing, and dragging down still closes.
// Steps are plain state in the sheet's owner (useSteps below), never routes; Expo Router's formSheet is kept only for
// a sheet that has to open from a link.

import { BottomSheet, Button, type BottomSheetRef } from 'heroui-native'
import { ChevronLeft } from 'lucide-react-native'
import { useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { CloseButton } from './CloseButton'
import { Icon } from './Icon'

type Detents = NonNullable<React.ComponentProps<typeof BottomSheet>['detents']>

export type SheetProps = {
  sheetRef: RefObject<BottomSheetRef | null>
  title: string
  sub?: string
  /** A nested step: shows ‹, and Android Back comes here instead of closing the sheet. */
  onBack?: () => void
  /** The step's buttons, kept above the keyboard. */
  footer?: ReactNode
  /** Heights the sheet rests at, smallest first. Menus: ['auto', 1]; long lists: [0.6, 1]. */
  detents?: Detents
  /** False for a body that brings its own list (a LegendList); it then gets the whole height. */
  scroll?: boolean
  /** The body's scroll view, when the owner needs it (to scroll a field into view). */
  scrollRef?: RefObject<ComponentRef<typeof ScrollView> | null>
  onDismissed?: () => void
  /** One button in the title row, before the close button (e.g. Search). */
  action?: ReactNode
  children: ReactNode
}

export function Sheet({ sheetRef, title, sub, onBack, footer, detents = ['auto', 1], scroll = true, scrollRef, onDismissed, action, children }: SheetProps) {
  const ownScroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const body = scrollRef ?? ownScroll
  // A new step starts at its top, not where the last step was scrolled to
  useEffect(() => {
    body.current?.scrollTo({ y: 0, animated: false })
  }, [title, body])
  return (
    <BottomSheet
      ref={sheetRef}
      detents={detents}
      scrollableRef={scroll ? body : undefined}
      // On a nested step the sheet isn't dismissible, so TrueSheet reports the attempt instead: Android Back (no
      // native event) steps back, a drag down still closes
      dismissible={!onBack}
      onDismissAttempt={(e) => {
        if (!e?.nativeEvent && onBack) onBack()
        else void sheetRef.current?.dismiss()
      }}
      onDidDismiss={onDismissed}
      // The footer floats at the bottom and rises above the keyboard (a 'relative' footer stays behind it); the
      // scroll view gets the footer's height as bottom padding, so the last row still clears it
      footerOptions={{ position: 'absolute' }}
      style={{ flex: 1 }}
    >
      <BottomSheet.Content className="flex-1 px-0 pb-0">
        <BottomSheet.Header isSticky className="flex-row items-center gap-1 px-4 pb-2">
          {onBack ? (
            <Button variant="ghost" size="sm" isIconOnly accessibilityLabel="Back" onPress={onBack}>
              <Icon icon={ChevronLeft} tone="foreground" size={22} />
            </Button>
          ) : null}
          <View className="min-w-0 flex-1 py-1">
            <BottomSheet.Title className="font-sans text-lg font-semibold leading-7" numberOfLines={1}>
              {title}
            </BottomSheet.Title>
            {sub ? (
              <BottomSheet.Description className="font-sans text-sm leading-5" numberOfLines={1}>
                {sub}
              </BottomSheet.Description>
            ) : null}
          </View>
          {action}
          <CloseButton onPress={() => void sheetRef.current?.dismiss()} />
        </BottomSheet.Header>
        {scroll ? (
          <ScrollView ref={body} className="flex-1" contentContainerClassName="gap-3 px-4 pb-6 pt-1" keyboardShouldPersistTaps="handled" nestedScrollEnabled>
            {children}
          </ScrollView>
        ) : (
          <View className="flex-1">{children}</View>
        )}
        {footer ? (
          <BottomSheet.Footer isSticky className="flex-row gap-3 bg-overlay px-4 pb-4 pt-2">
            {footer}
          </BottomSheet.Footer>
        ) : null}
      </BottomSheet.Content>
    </BottomSheet>
  )
}

/**
 * A sheet's nested steps: the step shown now, go(step) to move on, back() to return, reset() when the sheet opens.
 * The first step is the sheet's root (no ‹).
 */
export function useSteps<S extends string>(root: S) {
  const [stack, setStack] = useState<S[]>([root])
  const step = stack[stack.length - 1]!
  return {
    step,
    isRoot: stack.length === 1,
    go: (s: S) => setStack((x) => [...x, s]),
    back: () => setStack((x) => (x.length > 1 ? x.slice(0, -1) : x)),
    reset: (to: S = root) => setStack([to]),
  }
}

/** A quiet sentence inside a sheet. */
export function SheetText({ children }: { children: ReactNode }) {
  return <Text className="px-1 font-sans text-sm leading-5 text-muted">{children}</Text>
}
