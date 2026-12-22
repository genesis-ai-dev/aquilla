'use no memo'
// Parts the You tab, Preferences, Project settings, people and organization pages share: the page body, a stepper,
// a search box, the "pick one" sheet (a checkmark on the chosen row, q296) and the "type a value" sheet, the short
// choice as a dropdown row (q298), the role choice, and a few word helpers.

import { Button, Input, Label, SearchField, TextField, type BottomSheetRef } from 'heroui-native'
import { ChevronsUpDown, Minus, Plus, type LucideIcon } from 'lucide-react-native'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ROLE_LINE, ROLE_NAME, ROLE_ORDER } from '../../data/server'
import type { Role } from '../../data/types'
import { useSession } from '../../state/app'
import { CheckList, Dropdown } from '../choice'
import { Icon } from '../Icon'
import { Row } from '../rows'
import { Sheet } from '../Sheet'
import { notify } from '../toast'

// ---------------------------------------------------------------- words

export function ago(at: number) {
  const m = Math.round((Date.now() - at) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

export function day(at: number) {
  return new Date(at).toLocaleDateString('en', { day: 'numeric', month: 'short', year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}

/**
 * A stored day or time as `day` shows it. A plain day ("2026-12-30", how deadlines are kept) is that day on the
 * phone's calendar: Date.parse reads it as midnight UTC, which west of Greenwich is the day before.
 */
export function dayOf(value: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return day(m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : Date.parse(value))
}

export { plural } from '../../data/words'

export function bytes(b: number) {
  return b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${(b / 1e6).toFixed(1)} MB`
}

/** "ana" → "Ana"; a name with capitals stays as written. */
export function displayName(username: string) {
  return username === username.toLowerCase() ? username.charAt(0).toUpperCase() + username.slice(1) : username
}

/** My role in a project, as the server last said. */
export function useMyRole(projectId: string): Role {
  const session = useSession()
  return session.projectById(projectId)?.role ?? session.project?.me.role ?? 'viewer'
}

// ---------------------------------------------------------------- page

/** A settings page body: scrolls, groups spaced evenly, room at the bottom. */
export function SettingsPage({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const insets = useSafeAreaInsets()
  return (
    <View className="flex-1 bg-background">
      <ScrollView className="flex-1" contentContainerClassName="gap-4 px-4 pt-2" contentContainerStyle={{ paddingBottom: insets.bottom + (footer ? 16 : 40) }} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
      {footer ? (
        <View className="flex-row gap-3 border-t border-border bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
          {footer}
        </View>
      ) : null}
    </View>
  )
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <SearchField value={value} onChange={onChange}>
      <SearchField.Group>
        <SearchField.SearchIcon />
        <SearchField.Input placeholder={placeholder} />
        <SearchField.ClearButton />
      </SearchField.Group>
    </SearchField>
  )
}

/** − value + (HeroUI buttons). */
export function Stepper({ value, min, max, step = 1, format, isDisabled, onChange }: { value: number; min: number; max: number; step?: number; format?: (v: number) => string; isDisabled?: boolean; onChange: (v: number) => void }) {
  return (
    <View className="flex-row items-center gap-1">
      <Button size="sm" variant="secondary" isIconOnly accessibilityLabel="Less" isDisabled={isDisabled || value <= min} onPress={() => onChange(Math.max(min, value - step))}>
        <Icon icon={Minus} size={18} tone="foreground" />
      </Button>
      <Text className="min-w-12 text-center font-sans text-base font-medium leading-6 text-foreground">{format ? format(value) : String(value)}</Text>
      <Button size="sm" variant="secondary" isIconOnly accessibilityLabel="More" isDisabled={isDisabled || value >= max} onPress={() => onChange(Math.min(max, value + step))}>
        <Icon icon={Plus} size={18} tone="foreground" />
      </Button>
    </View>
  )
}

/**
 * Pick one, on one card (q296): the label and its short line on the left, a checkmark on the chosen row (no radio
 * circles). A choice that isn't available here stays readable with an (i), and a tap says why.
 */
export function RadioCard<K extends string>({ value, options, onChange, isDisabled }: { value: K; options: { key: K; label: string; sub?: string; disabledWhy?: string; lead?: ReactNode }[]; onChange: (k: K) => void; isDisabled?: boolean }) {
  return <CheckList value={value} options={options} onChange={onChange} isDisabled={isDisabled} />
}

/**
 * A settings row whose value is a short choice (q298: 2–5 options, no explanations): tapping it opens the phone's own
 * small dropdown next to it, the chosen option ticked, instead of a bottom sheet.
 */
export function DropdownRow<K extends string>({ icon, title, value, options, onChange, disabledWhy }: { icon?: LucideIcon; title: string; value: K; options: { key: K; label: string }[]; onChange: (k: K) => void; disabledWhy?: string }) {
  const right = options.find((o) => o.key === value)?.label
  if (disabledWhy !== undefined) return <Row icon={icon} title={title} right={right} disabledWhy={disabledWhy} />
  return <DropdownRowBody icon={icon} title={title} right={right} value={value} options={options} onChange={onChange} />
}

function DropdownRowBody<K extends string>({ icon, title, right, value, options, onChange }: { icon?: LucideIcon; title: string; right?: string; value: K; options: { key: K; label: string }[]; onChange: (k: K) => void }) {
  // The menu's host sizes itself to what it wraps, so the row is given the group's full width (measured) to keep
  // its value at the right edge like every other row
  const [width, setWidth] = useState(0)
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Dropdown value={value} options={options} onChange={onChange} title={title}>
        {/* The menu's own trigger takes the tap; the row only draws, read out as one button (the row's own press is hidden) */}
        <View pointerEvents="none" accessible accessibilityRole="button" accessibilityLabel={right ? `${title}, ${right}` : title} style={width ? { width } : undefined}>
          <Row icon={icon} title={title} right={right} trailing={<Icon icon={ChevronsUpDown} size={16} />} onPress={() => undefined} />
        </View>
      </Dropdown>
    </View>
  )
}

// ---------------------------------------------------------------- pick one, type a value (bottom sheets)

export type ChoiceOption = { key: string; label: string; sub?: string; disabledWhy?: string; /** In the icon's place (an organization's mark). */ lead?: ReactNode }
export type ChoiceParams = { title: string; sub?: string; value?: string; options: ChoiceOption[] }

/**
 * One "pick one" sheet a page owns: open({ title, options, value }, onPick) shows it from the bottom; picking closes
 * it. Render `sheet` once in the page.
 */
export function useChoice() {
  const ref = useRef<BottomSheetRef>(null)
  const [params, setParams] = useState<ChoiceParams | undefined>(undefined)
  const pick = useRef<((k: string) => void) | undefined>(undefined)
  // The choice is handed over once the sheet has gone: a next step that opens this same sheet again (Link a source
  // project → Use it as) would otherwise present it while it is still closing, which is ignored
  const chosen = useRef<string | undefined>(undefined)
  const [opened, setOpened] = useState(0)
  useEffect(() => {
    if (opened) void ref.current?.present()
  }, [opened])
  const open = (p: ChoiceParams, onPick: (k: string) => void) => {
    pick.current = onPick
    setParams(p)
    setOpened((n) => n + 1)
  }
  const handOver = () => {
    const k = chosen.current
    chosen.current = undefined
    if (k !== undefined) pick.current?.(k)
  }
  const sheet = (
    <Sheet sheetRef={ref} title={params?.title ?? ''} sub={params?.sub} onDismissed={handOver}>
      {params ? (
        <RadioCard
          value={params.value ?? ''}
          options={params.options}
          onChange={(k) => {
            const o = params.options.find((x) => x.key === k)
            if (o?.disabledWhy) return notify(o.disabledWhy)
            chosen.current = k
            void ref.current?.dismiss()
          }}
        />
      ) : null}
    </Sheet>
  )
  return { open, sheet }
}

export type TextEditParams = { title: string; sub?: string; value: string; label: string; placeholder?: string; multiline?: boolean; keyboard?: 'email-address' | 'default' }

/** One "type a value" sheet: the field, and Save kept above the keyboard (the sheet's footer). */
export function useTextEdit() {
  const ref = useRef<BottomSheetRef>(null)
  const [params, setParams] = useState<TextEditParams | undefined>(undefined)
  const [text, setText] = useState('')
  const done = useRef<((t: string) => void) | undefined>(undefined)
  const [opened, setOpened] = useState(0)
  useEffect(() => {
    if (opened) void ref.current?.present()
  }, [opened])
  const open = (p: TextEditParams, onSave: (t: string) => void) => {
    done.current = onSave
    setParams(p)
    setText(p.value)
    setOpened((n) => n + 1)
  }
  const save = () => {
    void ref.current?.dismiss()
    done.current?.(text.trim())
  }
  const sheet = (
    <Sheet
      sheetRef={ref}
      title={params?.title ?? ''}
      sub={params?.sub}
      footer={
        <>
          <Button variant="secondary" className="flex-1" onPress={() => void ref.current?.dismiss()}>
            Cancel
          </Button>
          <Button className="flex-1" onPress={save}>
            Save
          </Button>
        </>
      }
    >
      {params ? (
        <TextField>
          <Label>{params.label}</Label>
          <Input value={text} onChangeText={setText} placeholder={params.placeholder} multiline={params.multiline} keyboardType={params.keyboard} autoCapitalize={params.keyboard === 'email-address' ? 'none' : 'sentences'} autoFocus onSubmitEditing={params.multiline ? undefined : save} />
        </TextField>
      ) : null}
    </Sheet>
  )
  return { open, sheet }
}

/** The role choice (q221): every role with its one line; roles above your own greyed with who can give them. */
export function roleChoice(mine: Role, value: Role | undefined, title: string): ChoiceParams {
  return {
    title,
    value,
    options: ROLE_ORDER.map((r) => ({
      key: r,
      label: ROLE_NAME[r],
      sub: ROLE_LINE[r],
      disabledWhy: ROLE_ORDER.indexOf(r) > ROLE_ORDER.indexOf(mine) ? `Above your own role. ${r === 'owner' ? 'An Owner' : 'A Maintainer or Owner'} can give it.` : undefined,
    })),
  }
}

/** A plain labelled text field for forms in sheets and pages. */
export function Field({ label, value, onChange, placeholder, keyboard }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; keyboard?: 'email-address' | 'default' }) {
  return (
    <TextField>
      <Label>{label}</Label>
      <Input value={value} onChangeText={onChange} placeholder={placeholder} keyboardType={keyboard} autoCapitalize="none" autoCorrect={false} />
    </TextField>
  )
}
