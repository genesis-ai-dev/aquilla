// The pieces every Import flow shares (translation, source text, recordings):
//   - ImportHeader: ‹ (a step back, or out on the first step), the title and the project's name, an optional right side.
//   - StepBar: the steps as a row of short bars, the current one solid and named in full; blue for text, plum for
//     recordings. No animation.
//   - Footer: the step's buttons at the bottom, in the thumb zone, above the phone's own bar.
//   - DoneMessage: the big tick and two lines on the last step.
//   - usePaste: "Paste the text" as a bottom sheet (for when the file is in a message or email, or the phone can't
//     open its picker), with a text area and Use this text kept above the keyboard.
//   - useHardwareBack: Android's Back steps back through the flow like ‹.

import { Button, Description, Label, TextArea, TextField, type BottomSheetRef } from 'heroui-native'
import { ChevronLeft, CircleCheck } from 'lucide-react-native'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BackHandler, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon } from '../Icon'
import { Sheet } from '../Sheet'

export function ImportHeader({ title, sub, onBack, right }: { title: string; sub?: string; onBack?: () => void; right?: ReactNode }) {
  const insets = useSafeAreaInsets()
  return (
    <View className="flex-row items-center gap-1 px-2 pb-2" style={{ paddingTop: insets.top + 6 }}>
      {onBack ? (
        <Button variant="ghost" size="sm" isIconOnly accessibilityLabel="Back" onPress={onBack}>
          <Icon icon={ChevronLeft} tone="foreground" size={24} />
        </Button>
      ) : (
        <View className="w-3" />
      )}
      <View className="min-w-0 flex-1 py-1">
        <Text className="font-sans text-[21px] font-semibold leading-7 text-foreground" numberOfLines={1}>
          {title}
        </Text>
        {sub ? (
          <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
      {right}
    </View>
  )
}

export function StepBar({ steps, at, audio }: { steps: readonly string[]; at: number; /** Plum, for recordings. */ audio?: boolean }) {
  const solid = audio ? 'bg-progress-audio-validated' : 'bg-accent'
  return (
    <View className="flex-row gap-1.5 px-4 pb-2" accessibilityLabel={`Step ${at + 1} of ${steps.length}: ${steps[at] ?? ''}`}>
      {steps.map((s, i) => (
        <View key={s} className="flex-1 gap-1.5">
          <View className={`h-1.5 rounded-full ${i <= at ? solid : 'bg-surface-tertiary'} ${i < at ? 'opacity-50' : ''}`} />
          <Text className={`font-sans text-xs leading-4 ${i === at ? 'font-semibold text-foreground' : 'text-muted'}`} numberOfLines={1}>
            {s}
          </Text>
        </View>
      ))}
    </View>
  )
}

export function Footer({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets()
  return (
    <View className="flex-row gap-3 border-t border-separator bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
      {children}
    </View>
  )
}

export function DoneMessage({ title, children, audio }: { title: string; children: ReactNode; audio?: boolean }) {
  return (
    <View className="items-center gap-2.5 px-4 pt-8">
      {audio ? (
        <View className="h-16 w-16 items-center justify-center rounded-full bg-progress-audio-recorded">
          <Icon icon={CircleCheck} size={34} tone="foreground" />
        </View>
      ) : (
        <Icon icon={CircleCheck} size={44} tone="success" />
      )}
      <Text className="text-center font-sans text-xl font-semibold leading-7 text-foreground">{title}</Text>
      <Text className="text-center font-sans text-base leading-6 text-muted">{children}</Text>
    </View>
  )
}

/** A step's heading ("Upload files", "Which file does it translate?"). */
export function StepTitle({ children }: { children: ReactNode }) {
  return <Text className="px-1 pt-1 font-sans text-xl font-semibold leading-7 text-foreground">{children}</Text>
}

export type PasteParams = { title: string; placeholder: string; hint: string }

/** One "Paste the text" sheet a flow owns: open(params, onText) shows it; render `sheet` once. */
export function usePaste() {
  const ref = useRef<BottomSheetRef>(null)
  const [params, setParams] = useState<PasteParams | undefined>(undefined)
  const [text, setText] = useState('')
  const done = useRef<((t: string) => void) | undefined>(undefined)
  const [opened, setOpened] = useState(0)
  useEffect(() => {
    if (opened) void ref.current?.present()
  }, [opened])
  const open = (p: PasteParams, onText: (t: string) => void) => {
    done.current = onText
    setParams(p)
    setText('')
    setOpened((n) => n + 1)
  }
  const use = () => {
    void ref.current?.dismiss()
    const t = text.trim()
    if (t) done.current?.(t)
  }
  const sheet = (
    <Sheet
      sheetRef={ref}
      title={params?.title ?? ''}
      detents={[0.7, 1]}
      footer={
        <>
          <Button variant="secondary" className="flex-1" onPress={() => void ref.current?.dismiss()}>
            Cancel
          </Button>
          <Button className="flex-1" isDisabled={!text.trim()} onPress={use}>
            Use this text
          </Button>
        </>
      }
    >
      {params ? (
        <TextField>
          <Label>Text</Label>
          <TextArea value={text} onChangeText={setText} placeholder={params.placeholder} autoCapitalize="none" autoCorrect={false} autoFocus className="min-h-48" />
          <Description>{params.hint}</Description>
        </TextField>
      ) : null}
    </Sheet>
  )
  return { open, sheet }
}

/** Android's Back runs `back` (a step back) instead of leaving, while `active`. */
export function useHardwareBack(active: boolean, back: () => void) {
  const latest = useRef(back)
  useEffect(() => {
    latest.current = back
  })
  useEffect(() => {
    if (!active) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      latest.current()
      return true
    })
    return () => sub.remove()
  }, [active])
}
