// Test builds' APK self-update on Android (modules/aquilla-update): the NitroUI app's PhoneNative update calls.
// `AquillaUpdate` is null on iOS and the web, where every call below says "can't".

import { requireOptionalNativeModule } from 'expo'

type Native = {
  canSelfUpdate(): boolean
  versionCode(): number
  updateProgress(): number
  downloadUpdate(url: string, fileName: string): Promise<string>
  installUpdate(path: string): string
}

const native = requireOptionalNativeModule<Native>('AquillaUpdate')

/** The manifest asks for REQUEST_INSTALL_PACKAGES (test builds only). */
export function canSelfUpdate(): boolean {
  return native?.canSelfUpdate() ?? false
}
export function appVersionCode(): number {
  return native?.versionCode() ?? 0
}
export function updateProgress(): number {
  return native?.updateProgress() ?? -1
}
export function downloadUpdate(url: string, fileName: string): Promise<string> {
  return native ? native.downloadUpdate(url, fileName) : Promise.reject(new Error('No updates on this phone.'))
}
export function installUpdate(path: string): string {
  return native?.installUpdate(path) ?? 'unavailable'
}
