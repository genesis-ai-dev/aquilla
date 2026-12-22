import { Android, iOS, type HybridObject } from 'nitro-core'
import type { TextInput, View } from 'nitro-ui-renderer/hybrids'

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

/** A file the person picked (import, area 9). Text files under the size limit come with their text. */
export interface PickedFile {
  name: string
  /** Bytes. */
  size: number
  mimeType: string
  /** The file's text (UTF-8), for text files up to the limit; empty otherwise. */
  text: string
  /** Where the file is, for reading it later (audio). */
  uri: string
}

/** The phone's network as the app's Data saver sees it (Android: ConnectivityManager). */
export interface PhoneDataState {
  /** The network in use is charged by the byte (mobile data, a metered hotspot). True when there is no network. */
  metered: boolean
  /**
   * The phone's own Data Saver for this app: 'enabled' (Data Saver on and the app is held back), 'whitelisted'
   * (Data Saver on, but the app is on the phone's "Unrestricted data" list) or 'disabled' (Data Saver off).
   */
  restrictBackground: string
}

/** This build's own version (Android versionCode / versionName). */
export interface AppVersion {
  code: number
  name: string
}

/** The app's small native helpers: text field styling, the clipboard, and the system share sheet. */
@iOS({ language: 'swift', implementation: { className: 'HybridPhoneNative' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridPhoneNative' } })
export declare class PhoneNative extends HybridObject {
  public constructor()
  /** Applies a font and colours to a mounted TextInput. Returns false when the input could not be styled. */
  styleTextInput(input: TextInput, style: TextInputStyle): boolean
  /**
   * Draws grey words straight after a mounted TextInput's typed text, on the same line, wrapping like the text
   * (q188). They are never part of the field's value and never move the cursor. An empty string removes them.
   * onAccept runs when the grey words are tapped or Tab is pressed. Returns false when the input can't show them.
   */
  setGhostText(input: TextInput, ghost: string, color: number, onAccept: () => void): boolean
  /**
   * Puts the caret (or a selection) at UTF-16 offsets in a mounted TextInput, clamped to its text. NitroUI's setText
   * keeps the old caret index, which leaves the caret behind text inserted before it. Returns false when it can't.
   */
  setSelection(input: TextInput, start: number, end: number): boolean
  /**
   * What a mounted TextInput is for: 'password' hides the letters, 'email' and 'number' bring up the matching
   * keyboard, 'text' is the plain field. NitroUI 0.3.0's TextInput has no such props (sign-in, the PIN fallback).
   * 'password-shown' is a password field showing its letters (the eye button); switching between the two keeps
   * the keyboard and the caret where they are.
   */
  setInputKind(input: TextInput, kind: string): boolean
  /** What a screen reader says for a mounted view (an icon-only button). NitroUI 0.3.0 has no accessibility props. */
  setViewLabel(view: View, label: string): boolean
  /** Puts plain text on the system clipboard. */
  copyText(text: string): void
  /** Opens the system share sheet with plain text. */
  shareText(text: string, title?: string): void
  /** Writes the contents to a temporary file and opens the system share sheet with it. */
  shareFile(fileName: string, contents: string, mimeType: string, title?: string): void
  /**
   * Opens the system file picker (area 9's import). mimeTypes limits what can be picked ('*\/*' for anything);
   * text files up to maxTextBytes come back with their text. Resolves with [] when the person cancels.
   */
  pickFiles(mimeTypes: string[], multiple: boolean, maxTextBytes: number): Promise<PickedFile[]>
  /**
   * Whether sealText/openText work on this phone: a storage key made once (random AES-256), kept wrapped by an
   * Android Keystore key and unwrapped for this launch. False when there is no Keystore (the app then stores in the clear).
   */
  canSeal(): boolean
  /** Encrypts text with the storage key (AES-GCM); the result is plain ASCII. Throws when canSeal() is false. */
  sealText(text: string): string
  /** The network and the phone's Data Saver, now. */
  phoneDataState(): PhoneDataState
  /**
   * Calls onChange with the new state whenever the network changes or the phone's Data Saver is turned on or off, or
   * the app is put on or taken off its "Unrestricted data" list. A second call replaces the first one's onChange.
   */
  watchPhoneData(onChange: (state: PhoneDataState) => void): void
  /** Opens the phone's mobile-data page for this app (falls back to the app's details page). False when it can't. */
  openDataSettings(): boolean
  /** This build's versionCode and versionName. */
  appVersion(): AppVersion
  /** Calls onForeground whenever the app comes back to the front (an Activity starts). */
  watchForeground(onForeground: () => void): void
  /**
   * Calls onChange(true) when the app comes to the front and onChange(false) when it goes to the background (its
   * Activity starts and stops). A second call replaces the first one's onChange. The Live socket closes with it.
   */
  watchAppState(onChange: (isFront: boolean) => void): void
  /**
   * Test builds only: true when the manifest asks for REQUEST_INSTALL_PACKAGES, which only the test-build patch adds
   * (Google Play restricts that permission). False in a Play Store build, where every self-update call below refuses.
   */
  canSelfUpdate(): boolean
  /** Test builds: downloads a new build's APK into the app's cache; resolves with its path. One at a time. */
  downloadUpdate(url: string, fileName: string): Promise<string>
  /** How far the download is: 0 to 1, or -1 when the size isn't known. */
  updateProgress(): number
  /**
   * Test builds: hands a downloaded APK to Android's installer. 'installing' when the installer opened,
   * 'needs-permission' when Android first needs "Allow from this source" (its settings page was opened instead),
   * 'unavailable' when this build can't update itself.
   */
  installUpdate(path: string): string
  /** Reverses sealText. Throws when the text wasn't sealed with this phone's key (or was changed). */
  openText(sealed: string): string
}
