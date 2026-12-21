// The message at the bottom (meeting Dec 14: HeroUI's Toast). One function, notify(), that any action can call,
// with an optional action such as Undo. Toasts sit at the bottom, in the thumb zone, above the tab bar and docks.

import { Toast, useToast } from 'heroui-native'
import { useEffect, useSyncExternalStore } from 'react'
import { View } from 'react-native'

type Show = ReturnType<typeof useToast>['toast']

let current: Show | undefined

/** Mounted once under HeroUINativeProvider: hands the provider's toast to notify(). */
export function ToastBridge() {
  const { toast } = useToast()
  useEffect(() => {
    current = toast
    return () => {
      if (current === toast) current = undefined
    }
  }, [toast])
  return null
}

export type ToastAction = { label: string; run: () => void }

/** Shows a short message at the bottom for a few seconds, with an optional action (Undo). */
export function notify(text: string, action?: ToastAction) {
  const t = current
  if (!t) return
  t.hide('all')
  const id = `n${++serial}`
  shownId = id
  setShown(true)
  t.show({
    id,
    duration: action ? 5000 : 3200,
    onHide: () => {
      if (shownId === id) setShown(false)
    },
    // White, high-contrast, with a soft shadow, at the bottom above the island (q293, Sam Dec 17)
    component: (props) => (
      <Toast {...props} variant="default" placement="bottom" className="flex-row items-center gap-3 border border-border bg-surface py-3.5 shadow-lg">
        <View className="flex-1">
          <Toast.Title className="font-sans text-[15px] font-medium leading-5 text-foreground">{text}</Toast.Title>
        </View>
        {action ? (
          <Toast.Action
            variant="ghost"
            onPress={() => {
              action.run()
              props.hide?.(id)
            }}
          >
            {action.label}
          </Toast.Action>
        ) : null}
      </Toast>
    ),
  })
}

// Whether a toast is on screen, for the blur behind the tab island (IslandTabs): set as one shows, cleared by HeroUI's
// own onHide when it goes (its timer, a swipe, or the next toast replacing it)
let serial = 0
let shownId: string | undefined
let shown = false
const listeners = new Set<() => void>()
function setShown(v: boolean) {
  if (shown === v) return
  shown = v
  for (const l of listeners) l()
}
export function useToastShown(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => shown,
  )
}

/** "Done" with Undo, or the reason it didn't happen: the shape every store action returns. */
export function report(r: { ok: true } | { ok: false; reason: string }, done: string, undo?: () => void) {
  if (r.ok) notify(done, undo ? { label: 'Undo', run: undo } : undefined)
  else notify(r.reason)
}
