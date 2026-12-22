// The phone's small native helpers (Modules/PhoneNative): text field font and colours (q268), the clipboard and
// the share sheet (q270). Every call degrades instead of throwing: if the module is missing (a platform without it)
// a field keeps NitroUI's plain look, and Copy or Share says it couldn't, rather than crashing the screen.

import { PhoneNative, type TextInputStyle } from 'app-phonenative'
import type { TextInputRef, ViewRef } from 'nitro-ui-renderer'
import { restrictWord, type PhoneData } from '../data/dataSaver'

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

// A placeholder change asks NitroUI for a layout pass, which then measures the field again
function relayout(input: TextInputRef) {
  const placeholder = input.placeholder
  input.placeholder = `${placeholder ?? ''} `
  input.placeholder = placeholder
}

/** Gives a mounted text field a font and colours. False = it keeps NitroUI's plain field. */
export function styleTextInput(input: TextInputRef, style: TextInputStyle): boolean {
  try {
    relayout(input)
    return phone()?.styleTextInput(input, style) ?? false
  } catch {
    return false
  }
}

/** Whether grey words can be drawn inside a field (q188). Without the module they keep their own line. */
export function ghostTextAvailable(): boolean {
  return phone() !== null
}

/**
 * Draws grey words straight after a multiline field's typed text, never part of its value (q188). An empty string
 * removes them; onAccept runs when they are tapped or Tab is pressed. False = it couldn't, so the caller shows them
 * on their own line instead.
 */
export function setGhostText(input: TextInputRef, ghost: string, color: number, onAccept: () => void): boolean {
  try {
    const p = phone()
    if (!p || !p.setGhostText(input, ghost, color, onAccept)) return false
    relayout(input)
    return true
  } catch {
    return false
  }
}

/** Puts the caret at a UTF-16 offset (after inserting text before it). False = it couldn't; the caret stays put. */
export function setCaret(input: TextInputRef, at: number): boolean {
  try {
    return phone()?.setSelection(input, at, at) ?? false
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

/**
 * Password, email or number field (NitroUI's field has no such props). 'password-shown' is a password field showing
 * its letters (the eye button). False = it stays a plain text field.
 */
export function setInputKind(input: TextInputRef, kind: 'password' | 'password-shown' | 'email' | 'number' | 'text'): boolean {
  try {
    return phone()?.setInputKind(input, kind) ?? false
  } catch {
    return false
  }
}

/** What a screen reader says for a view, such as an icon-only button. False = it couldn't. */
export function setViewLabel(view: ViewRef, label: string): boolean {
  try {
    return phone()?.setViewLabel(view, label) ?? false
  } catch {
    return false
  }
}

export type PickedFile = { name: string; size: number; mimeType: string; text: string; uri: string }

/** Opens the system file picker. [] when cancelled; undefined when this phone can't pick files (iPhone for now). */
export async function pickFiles(mimeTypes: string[], multiple: boolean, maxTextBytes = 8 * 1024 * 1024): Promise<PickedFile[] | undefined> {
  try {
    const p = phone()
    if (!p) return undefined
    return await p.pickFiles(mimeTypes, multiple, maxTextBytes)
  } catch {
    return undefined
  }
}

/**
 * Follows the phone's network and Data Saver (data/dataSaver.ts): calls onChange on every change and returns the
 * state now. Undefined when this phone can't say (no module), so the app falls back to its own switch.
 */
export function watchPhoneData(onChange: (state: PhoneData) => void): PhoneData | undefined {
  try {
    const p = phone()
    if (!p) return undefined
    const read = (s: { metered: boolean; restrictBackground: string }): PhoneData => ({ metered: s.metered, restrictBackground: restrictWord(s.restrictBackground) })
    p.watchPhoneData((s) => onChange(read(s)))
    return read(p.phoneDataState())
  } catch {
    return undefined
  }
}

/** Opens the phone's mobile-data page for this app (Unrestricted data). False = it couldn't. */
export function openPhoneDataSettings(): boolean {
  try {
    return phone()?.openDataSettings() ?? false
  } catch {
    return false
  }
}

// ---- Test builds' self-update (data/selfUpdate.ts). Each refuses quietly where the module or the permission is missing.

/** This build's versionCode; 0 when unknown. */
export function appVersionCode(): number {
  try {
    return phone()?.appVersion().code ?? 0
  } catch {
    return 0
  }
}

/** This build's versionName; empty when unknown. */
export function appVersionName(): string {
  try {
    return phone()?.appVersion().name ?? ''
  } catch {
    return ''
  }
}

/** True only in a test build whose manifest asks for REQUEST_INSTALL_PACKAGES. */
export function canSelfUpdate(): boolean {
  try {
    return phone()?.canSelfUpdate() ?? false
  } catch {
    return false
  }
}

export function downloadUpdate(url: string, fileName: string): Promise<string> {
  const p = phone()
  if (!p) return Promise.reject(new Error('No updates on this phone.'))
  return p.downloadUpdate(url, fileName)
}

export function updateProgress(): number {
  try {
    return phone()?.updateProgress() ?? -1
  } catch {
    return -1
  }
}

export function installUpdate(path: string): string {
  return phone()?.installUpdate(path) ?? 'unavailable'
}

/** Calls onChange(false) when the app goes to the background and onChange(true) when it comes back to the front. */
export function watchAppState(onChange: (isFront: boolean) => void) {
  try {
    phone()?.watchAppState(onChange)
  } catch {
    // no module (or an older build of it): the Live socket just stays open in the background
  }
}

/** Calls onForeground whenever the app comes back to the front. */
export function watchForeground(onForeground: () => void) {
  try {
    phone()?.watchForeground(onForeground)
  } catch {
    // no module: the hourly check on start still runs
  }
}
