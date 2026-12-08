// The phone's small native helpers (Modules/PhoneNative): text field font and colours (q268), the clipboard and
// the share sheet (q270). Every call degrades instead of throwing: if the module is missing (a platform without it)
// a field keeps NitroUI's plain look, and Copy or Share says it couldn't, rather than crashing the screen.

import { PhoneNative, type TextInputStyle } from 'app-phonenative'
import type { TextInputRef } from 'nitro-ui-renderer'

let native: PhoneNative | null | undefined

function phone(): PhoneNative | null {
  if (native === undefined) {
    try {
      native = new PhoneNative()
    } catch {
      native = null
    }
  }
  return native
}

export type { TextInputStyle }

/** Gives a mounted text field a font and colours. False = it keeps NitroUI's plain field. */
export function styleTextInput(input: TextInputRef, style: TextInputStyle): boolean {
  try {
    // A placeholder change asks NitroUI for a layout pass, which then measures the field in its new font
    const placeholder = input.placeholder
    input.placeholder = `${placeholder ?? ''} `
    input.placeholder = placeholder
    return phone()?.styleTextInput(input, style) ?? false
  } catch {
    return false
  }
}

/** Puts text on the clipboard. False = it couldn't. */
export function copyText(text: string): boolean {
  try {
    const p = phone()
    if (!p) return false
    p.copyText(text)
    return true
  } catch {
    return false
  }
}

/** Opens the system share sheet with a file. False = it couldn't. */
export function shareFile(fileName: string, contents: string, mimeType: string, title?: string): boolean {
  try {
    const p = phone()
    if (!p) return false
    p.shareFile(fileName, contents, mimeType, title)
    return true
  } catch {
    return false
  }
}

/** Opens the system share sheet with text. False = it couldn't. */
export function shareText(text: string, title?: string): boolean {
  try {
    const p = phone()
    if (!p) return false
    p.shareText(text, title)
    return true
  } catch {
    return false
  }
}
