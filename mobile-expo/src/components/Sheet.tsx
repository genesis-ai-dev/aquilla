// The one bottom sheet (decision Dec 14, option B: HeroUI Native's BottomSheet, TrueSheet underneath; native on both
// platforms). Every menu, filter and multi-step flow opens from the bottom in this.
//   - Title row: the title and one short line; the CloseButton (X) only on a sheet with steps (q300, Sam Dec 17:
//     "keep it only on big sheets with steps"). Every other sheet closes by a drag down or a tap above it.
//   - A short sheet rises only as high as its content (q299): detents default to ['auto'] alone. Long lists pass
//     [0.6, 1] or similar.
//   - The body scrolls; its scroll view is the sheet's scrollableRef, so a list hands off to the sheet's drag.
//   - The footer (the step's buttons) is the sheet's own sticky footer slot, which rises above the keyboard.
//   - A next step opens as a NEW sheet on top (q301, "new sheet on top, everywhere"), never a page inside the same
//     sheet: useSteps keeps the stack and StepSheets draws one native sheet per step, each presented over the last.
//     Android Back or a drag down takes the top one away; the X closes the whole flow.
// Steps are plain state in the sheet's owner (useSteps below), never routes; Expo Router's formSheet is kept only for
// a sheet that has to open from a link.

import { BottomSheet, Button, type BottomSheetRef } from 'heroui-native'
import { ChevronLeft } from 'lucide-react-native'
import { createContext, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { CloseButton } from './CloseButton'
import { Icon } from './Icon'

type Detents = NonNullable<React.ComponentProps<typeof BottomSheet>['detents']>

export type SheetProps = {
  sheetRef: RefObject<BottomSheetRef | null>
  title: string
  sub?: string
  /**
   * A step's way back. Inside StepSheets the step is a sheet of its own, so this draws nothing (a drag down or Back
   * takes the sheet away); outside it (a sheet that swaps its own content) it shows ‹ and catches Android Back.
   */
  onBack?: () => void
  /** Shows the X: a big sheet with steps (q300). Sheets stacked on another in a step flow show it anyway. */
  closeX?: boolean
  /** The step's buttons, kept above the keyboard. */
  footer?: ReactNode
  /** Heights the sheet rests at, smallest first. Menus: ['auto'] (the default, q299); long lists: [0.6, 1]. */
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

export function Sheet({ sheetRef, title, sub, onBack: ownBack, closeX, footer, detents = ['auto'], scroll = true, scrollRef, onDismissed, action, children }: SheetProps) {
  const level = useContext(StepLevel)
  // In a step flow every step is its own sheet: no ‹, and the sheet is dismissible like any other
  const onBack = level ? undefined : ownBack
  // The X (q300) only on a big sheet with steps (its owner passes closeX) and on a sheet stacked on another, where
  // it closes the whole flow at once; short menus close by a drag down or a tap above
  const showX = closeX || level?.stacked === true
  const ownScroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const body = scrollRef ?? ownScroll
  // A new step starts at its top, not where the last step was scrolled to
  useEffect(() => {
    body.current?.scrollTo({ y: 0, animated: false })
  }, [title, body])
  // A sheet drawn inside this one's body is not a step of this flow. (Only the body: HeroUI finds the sticky
  // header and footer among BottomSheet.Content's direct children, so nothing may wrap Content itself.)
  const content = <StepLevel.Provider value={undefined}>{children}</StepLevel.Provider>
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
      onDidDismiss={() => {
        level?.onGone()
        onDismissed?.()
      }}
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
          {showX ? <CloseButton onPress={() => (level ? level.closeAll() : void sheetRef.current?.dismiss())} /> : null}
        </BottomSheet.Header>
        {scroll ? (
          <ScrollView ref={body} className="flex-1" contentContainerClassName="gap-3 px-4 pb-6 pt-1" keyboardShouldPersistTaps="handled" nestedScrollEnabled>
            {content}
          </ScrollView>
        ) : (
          <View className="flex-1">{content}</View>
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

type Level = { stacked: boolean; onGone: () => void; closeAll: () => void }
const StepLevel = createContext<Level | undefined>(undefined)

/**
 * A sheet's steps (q301): the stack of steps open now, go(step) to open the next one as a new sheet on top, back()
 * to take the top one away, reset() when the flow opens. The first step is the flow's root sheet.
 */
export function useSteps<S extends string>(root: S) {
  const [stack, setStack] = useState<S[]>([root])
  const tops = useRef(new Map<number, RefObject<BottomSheetRef | null>>())
  // Open from reset() until the root sheet is gone: a root step of another kind mounts a new sheet, which StepSheets
  // presents again while this is set
  const live = useRef(false)
  const top = stack.length - 1
  return {
    stack,
    step: stack[top]!,
    isRoot: top === 0,
    go: (s: S) => setStack((x) => [...x, s]),
    /** Slides the top sheet away (its dismissal then drops it from the stack). */
    back: () => {
      const r = tops.current.get(top)
      if (top > 0 && r?.current) void r.current.dismiss()
      else setStack((x) => (x.length > 1 ? x.slice(0, -1) : x))
    },
    reset: (to: S = root) => {
      live.current = true
      setStack([to])
    },
    live,
    /** For StepSheets: the sheet of each level above the root, and dropping every level from `n` up. */
    tops,
    truncate: (n: number) => setStack((x) => (x.length > n ? x.slice(0, Math.max(1, n)) : x)),
  }
}

export type Steps<S extends string> = ReturnType<typeof useSteps<S>>

/**
 * Draws a step flow: the root step in `sheetRef` (the owner presents it), and every later step as its own sheet,
 * presented on top of the one before. `render(step, ref)` returns that step's <Sheet sheetRef={ref}>.
 */
export function StepSheets<S extends string>({ steps, sheetRef, render }: { steps: Steps<S>; sheetRef: RefObject<BottomSheetRef | null>; render: (step: S, ref: RefObject<BottomSheetRef | null>) => ReactNode }) {
  const closeAll = () => void sheetRef.current?.dismiss()
  const onGone = () => {
    steps.live.current = false
    steps.truncate(1)
  }
  return (
    <>
      <RootStep key={steps.stack[0]} live={steps.live} sheetRef={sheetRef}>
        <StepLevel.Provider value={{ stacked: false, onGone, closeAll }}>{render(steps.stack[0]!, sheetRef)}</StepLevel.Provider>
      </RootStep>
      {steps.stack.slice(1).map((s, i) => (
        <StackedStep key={`${i + 1}:${s}`} level={i + 1} steps={steps} closeAll={closeAll}>
          {(ref) => render(s, ref)}
        </StackedStep>
      ))}
    </>
  )
}

/** The root step, keyed by its step: when the flow opens on a step of another kind, its new sheet mounts closed, so present it. */
function RootStep({ live, sheetRef, children }: { live: RefObject<boolean>; sheetRef: RefObject<BottomSheetRef | null>; children: ReactNode }) {
  useEffect(() => {
    if (live.current) void sheetRef.current?.present()
  }, [live, sheetRef])
  return <>{children}</>
}

function StackedStep<S extends string>({ level, steps, closeAll, children }: { level: number; steps: Steps<S>; closeAll: () => void; children: (ref: RefObject<BottomSheetRef | null>) => ReactNode }) {
  const ref = useRef<BottomSheetRef>(null)
  const tops = steps.tops
  useEffect(() => {
    const map = tops.current
    map.set(level, ref)
    void ref.current?.present()
    return () => {
      if (map.get(level) === ref) map.delete(level)
    }
  }, [level, tops])
  return <StepLevel.Provider value={{ stacked: true, onGone: () => steps.truncate(level), closeAll }}>{children(ref)}</StepLevel.Provider>
}

/** A quiet sentence inside a sheet. */
export function SheetText({ children }: { children: ReactNode }) {
  return <Text className="px-1 font-sans text-sm leading-5 text-muted">{children}</Text>
}
