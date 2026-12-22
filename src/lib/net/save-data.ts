// AQU-2836: the Save data switch (Preferences → General).
//
// Safari never tells a page that the link is slow or paid for, so every
// "go easy on a weak link" check (reference prefetch, the take warmer, the
// film-frame strip) was always open on iPads and iPhones. This switch feeds
// all of them, as if the browser's own Data Saver were on.
//
// It is kept on this device (a connection belongs to the device, not the
// person). It also turns itself on for the rest of the session when an upload
// measures under 1 Mbit/s, with one quiet note; the person's own choice in
// Preferences always wins over that guess (humans override the machine).

import { useSyncExternalStore } from "react"
import { onSlowUpload, slowUploadSeen } from "./upload-speed"

const STORAGE_KEY = "aq.save-data.v1"

export interface SaveDataState {
  /** In force now: the person's switch, or the session's own guess. */
  on: boolean
  /** The person switched it on. */
  chosen: boolean
  /** On for this session only, because an upload was slow. */
  auto: boolean
}

let stored: boolean | null | undefined
/** The person turned it off this session: no more guessing. */
let declined = false
let snapshot: SaveDataState | null = null
const listeners = new Set<() => void>()

function readStored(): boolean | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    return raw === "on" ? true : raw === "off" ? false : null
  } catch {
    return null
  }
}

function chosenValue(): boolean | null {
  if (stored === undefined) stored = readStored()
  return stored
}

function notify(): void {
  snapshot = null
  for (const l of listeners) l()
}

export function getSaveData(): SaveDataState {
  if (!snapshot) {
    const chosen = chosenValue()
    const auto = slowUploadSeen() && !declined && chosen == null
    snapshot = { on: chosen === true || auto, chosen: chosen === true, auto }
  }
  return snapshot
}

/** True when the app should load nothing ahead of time that it can skip. */
export function saveDataOn(): boolean {
  return getSaveData().on
}

/** The person's switch. Off clears the session's guess too, for good. */
export function setSaveData(on: boolean): void {
  stored = on
  if (!on) declined = true
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, on ? "on" : "off")
  } catch {
    // storage unavailable: it holds for this page
  }
  notify()
}

// The first slow upload of the session turns it on (unless the person has
// chosen either way), with one quiet note.
onSlowUpload(() => {
  if (declined || chosenValue() != null) return
  notify()
  void showAutoNote()
})

async function showAutoNote(): Promise<void> {
  try {
    const [{ toast }, { t }] = await Promise.all([import("@/components/ui/toast"), import("@/lib/i18n/standalone")])
    toast.add({ type: "info", title: t("settings.preferences.saveData.autoOn") })
  } catch {
    // no page to show it on (a worker, a test): the switch still holds
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSaveData(): SaveDataState {
  return useSyncExternalStore(subscribe, getSaveData, getSaveData)
}

/** Tests only. */
export function resetSaveDataForTests(): void {
  stored = undefined
  declined = false
  notify()
}
