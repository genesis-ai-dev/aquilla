// One sheet for every "pick one" menu (filters, roles, sort orders, deadlines): a group of rows with a round mark
// on the chosen one. Each row may carry one short line (q221: roles say what they let someone do) and, when it
// can't be chosen, a greyed (i) with why. The caller gets the pick through a callback kept here by a token, since
// navigation params carry only data.

import { useNav, useParams } from '../app/routes'
import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { LabeledField, Radio } from './frame'
import { BigButton } from './parts'
import { Group, Hint, Row, SheetScreen } from './sheet'
import type { IconName } from './Icon'

export type ChoiceOption = { key: string; label: string; sub?: string; icon?: IconName; disabledWhy?: string }
export type ChoiceParams = { token: string; title: string; sub?: string; value?: string; options: ChoiceOption[]; hint?: string }

const callbacks = new Map<string, (key: string) => void>()
let next = 0

/** Opens the choice sheet; `onPick` runs with the chosen key after the sheet closes. */
export function openChoice(nav: { navigate: (name: 'Choice', params: ChoiceParams) => void }, params: Omit<ChoiceParams, 'token'>, onPick: (key: string) => void) {
  next += 1
  const token = `c${next}`
  callbacks.clear()
  callbacks.set(token, onPick)
  nav.navigate('Choice', { ...params, token })
}

export function ChoiceSheet() {
  const params = useParams('Choice')
  const nav = useNav()
  const pick = (key: string) => {
    const cb = callbacks.get(params.token)
    nav.goBack()
    cb?.(key)
  }
  return (
    <SheetScreen title={params.title} sub={params.sub} onClose={() => nav.goBack()}>
      <Group>
        {params.options.map((o) => (
          <Row key={o.key} icon={o.icon} label={o.label} sub={o.sub} disabledWhy={o.disabledWhy} onPress={() => pick(o.key)} trailing={o.disabledWhy ? undefined : <Radio on={o.key === params.value} />} />
        ))}
      </Group>
      {params.hint ? <Hint>{params.hint}</Hint> : null}
    </SheetScreen>
  )
}

/** One text to type and save (a project's name, the AI's project instructions). */
export type TextEditParams = { token: string; title: string; sub?: string; value: string; placeholder?: string; label?: string; hint?: string }
const textCallbacks = new Map<string, (text: string) => void>()

export function openTextEdit(nav: { navigate: (name: 'TextEdit', params: TextEditParams) => void }, params: Omit<TextEditParams, 'token'>, onSave: (text: string) => void) {
  next += 1
  const token = `t${next}`
  textCallbacks.clear()
  textCallbacks.set(token, onSave)
  nav.navigate('TextEdit', { ...params, token })
}

export function TextEditSheet() {
  const params = useParams('TextEdit')
  const nav = useNav()
  const [text, setText] = useState(params.value)
  const save = () => {
    const cb = textCallbacks.get(params.token)
    nav.goBack()
    cb?.(text.trim())
  }
  return (
    <SheetScreen title={params.title} sub={params.sub} onClose={() => nav.goBack()} pinned={<BigButton label="Save" tone="primary" isDisabled={text.trim() === params.value.trim()} onPress={save} />}>
      <View layout={{ paddingHorizontal: 16 }}>
        <LabeledField label={params.label ?? params.title} value={text} onChange={setText} placeholder={params.placeholder} autoFocus />
      </View>
      {params.hint ? <Hint>{params.hint}</Hint> : null}
    </SheetScreen>
  )
}
