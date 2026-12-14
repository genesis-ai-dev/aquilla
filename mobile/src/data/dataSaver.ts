// Data saver (Sam, Dec 14; it was "Save mobile data"). One rule: while Data saver is on, the app downloads nothing it
// doesn't have to (waveforms, films, other Bibles) on a METERED network; on Wi-Fi it downloads as usual.
//
// It is on when the app's own switch is on, or when the phone's Data Saver holds this app back on a metered
// network. Android: ConnectivityManager.getRestrictBackgroundStatus() is ENABLED when Data Saver is on and the app is
// not on the phone's "Unrestricted data" list (WHITELISTED), DISABLED when Data Saver is off.

export type RestrictBackground = 'enabled' | 'whitelisted' | 'disabled'

/** What the phone says (Modules/PhoneNative phoneDataState). */
export type PhoneData = { metered: boolean; restrictBackground: RestrictBackground }

export type DataSaver = {
  /** What the switch shows. */
  on: boolean
  /** The phone's Data Saver turns it on: the switch shows on and greyed, with a line saying why. */
  byPhone: boolean
  /** Downloads that can wait, wait now (on, and the network is metered). */
  holdBack: boolean
}

/** Without the phone's word (no native module, iPhone for now) the network counts as mobile data: today's behaviour. */
export function combineDataSaver(appOn: boolean, phone: PhoneData | undefined): DataSaver {
  const metered = phone?.metered ?? true
  const byPhone = !!phone && phone.restrictBackground === 'enabled' && metered
  const on = appOn || byPhone
  return { on, byPhone, holdBack: on && metered }
}

export function restrictWord(word: string): RestrictBackground {
  return word === 'enabled' || word === 'whitelisted' ? word : 'disabled'
}

type Listener = () => void

/** The phone's latest word, for screens (useSyncExternalStore) and the waveform cache. */
export class PhoneDataStore {
  private value: PhoneData | undefined
  private revision = 0
  private listeners = new Set<Listener>()
  get = (): PhoneData | undefined => this.value
  getRevision = () => this.revision
  set(next: PhoneData | undefined) {
    if (next && this.value && next.metered === this.value.metered && next.restrictBackground === this.value.restrictBackground) return
    this.value = next
    this.revision++
    for (const l of [...this.listeners]) l()
  }
  subscribe = (l: Listener) => {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }
}

export const phoneData = new PhoneDataStore()
