// NitroUI's TextInput in one of the design's type styles and colours (q268). NitroUI 0.3.0's field has no font or
// colour props, so Input sets them natively once the field is mounted (native/phone.ts → Modules/PhoneNative) and
// again whenever the style, colour or light/dark changes. Where that can't run, the field is NitroUI's plain one.

import { useCallback, useLayoutEffect, useRef, type Ref } from 'react'
import { processColor, TextInput, type ColorValue, type TextInputProps, type TextInputRef } from 'nitro-ui-renderer'
import { type as styles, type TypeName } from '../design/type'
import { styleTextInput } from '../native/phone'

export type InputProps = TextInputProps & {
  t: TypeName
  color: ColorValue
  placeholderColor: ColorValue
  /** Caret and selection colour. */
  accentColor?: ColorValue
  /** Scales scripture with the file's text size (A− A+). */
  scale?: number
}

export function Input({ t, color, placeholderColor, accentColor, scale = 1, ref, ...props }: InputProps) {
  const own = useRef<TextInputRef | null>(null)
  const s = styles[t]
  const look = {
    font: s.font as string,
    fontSize: s.size * scale,
    // A one-line field keeps its own line height, so its text stays centred
    lineHeight: props.multiline ? s.lineHeight * scale : undefined,
    color: processColor(color),
    placeholderColor: processColor(placeholderColor),
    accentColor: accentColor === undefined ? undefined : processColor(accentColor),
  }
  const key = JSON.stringify(look)
  const applied = useRef<{ input: TextInputRef; key: string } | undefined>(undefined)

  useLayoutEffect(() => {
    const input = own.current
    if (!input || (applied.current?.input === input && applied.current.key === key)) return
    styleTextInput(input, look)
    applied.current = { input, key }
  })

  const attach = useCallback(
    (input: TextInputRef | null) => {
      own.current = input
      setRef(ref, input)
    },
    [ref],
  )
  return <TextInput {...props} ref={attach} />
}

function setRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === 'function') ref(value)
  else if (ref) (ref as { current: T | null }).current = value
}
