import { Android, iOS, type HybridObject } from 'nitro-core'
import type { TextInput } from 'nitro-ui-renderer/hybrids'

export * from '#nitro/PhoneNative'

/** How a NitroUI TextInput draws its text. NitroUI 0.3.0's TextInput has no font or colour props (q268). */
export interface TextInputStyle {
  /** A bundled FontAsset name (from importing a .ttf). Unknown names keep the system font. */
  font?: string
  /** Points. */
  fontSize: number
  /** Points. Undefined keeps the platform's line height. */
  lineHeight?: number
  /** 0xRRGGBBAA, from processColor. */
  color: number
  /** 0xRRGGBBAA, from processColor. */
  placeholderColor: number
  /** 0xRRGGBBAA, from processColor. Undefined keeps the system caret and selection colour. */
  accentColor?: number
}

/** The app's small native helpers: text field styling, the clipboard, and the system share sheet. */
@iOS({ language: 'swift', implementation: { className: 'HybridPhoneNative' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridPhoneNative' } })
export declare class PhoneNative extends HybridObject {
  public constructor()
  /** Applies a font and colours to a mounted TextInput. Returns false when the input could not be styled. */
  styleTextInput(input: TextInput, style: TextInputStyle): boolean
  /** Puts plain text on the system clipboard. */
  copyText(text: string): void
  /** Opens the system share sheet with plain text. */
  shareText(text: string, title?: string): void
  /** Writes the contents to a temporary file and opens the system share sheet with it. */
  shareFile(fileName: string, contents: string, mimeType: string, title?: string): void
}
