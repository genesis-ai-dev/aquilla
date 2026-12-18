// NitroUI's TextInput in one of the design's type styles and colours (q268). NitroUI 0.3.0's field has no font or
// colour props, so Input sets them natively once the field is mounted (native/phone.ts → Modules/PhoneNative) and
// again whenever the style, colour or light/dark changes. Where that can't run, the field is NitroUI's plain one.

import { useCallback, useLayoutEffect, useRef, type Ref } from 'react'
import { processColor, TextInput, type ColorValue, type TextInputProps, type TextInputRef } from 'nitro-ui-renderer'
import { type as styles, useFace, type TypeName } from '../design/type'
import { setGhostText, styleTextInput } from '../native/phone'

export type InputProps = TextInputProps & {
  t: TypeName
  color: ColorValue
  placeholderColor: ColorValue
  /** Caret and selection colour. */
  accentColor?: ColorValue
  /** Scales scripture with the file's text size (A− A+). */
  scale?: number
  /** Grey words drawn straight after the typed text (q188), never part of the value. Multiline fields only. */
  ghost?: string
  ghostColor?: ColorValue
  /** A tap on the grey words, or Tab. */
  onAcceptGhost?: () => void
  /** The field can't draw grey words; the caller shows them some other way. */
  onGhostUnavailable?: () => void
}

export function Input({
  t,
  color,
  placeholderColor,
  accentColor,
  scale = 1,
  ghost = '',
  ghostColor,
  onAcceptGhost,
  onGhostUnavailable,
  ref,
  ...props
}: InputProps) {
  const own = useRef<TextInputRef | null>(null)
  const s = styles[t]
  const face = useFace()
  const look = {
    font: face(s.font) as string,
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

  // After the style, so the grey words are laid out in the field's font
  const accept = useRef(onAcceptGhost)
  accept.current = onAcceptGhost
  const unavailable = useRef(onGhostUnavailable)
  unavailable.current = onGhostUnavailable
  const ghostKey = JSON.stringify([ghost, ghostColor === undefined ? null : processColor(ghostColor), key])
  const ghostApplied = useRef<{ input: TextInputRef; key: string } | undefined>(undefined)
  useLayoutEffect(() => {
    const input = own.current
    if (!input || (ghostApplied.current?.input === input && ghostApplied.current.key === ghostKey)) return
    if (ghostApplied.current === undefined && ghost === '') return
    ghostApplied.current = { input, key: ghostKey }
    const ok = setGhostText(input, ghost, ghostColor === undefined ? 0 : (processColor(ghostColor) as number), () => accept.current?.())
    if (!ok && ghost !== '') unavailable.current?.()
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
