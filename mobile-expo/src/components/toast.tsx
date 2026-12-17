// The message at the bottom (meeting Dec 14: HeroUI's Toast). One function, notify(), that any action can call,
// with an optional action such as Undo. Toasts sit at the bottom, in the thumb zone, above the tab bar and docks.

import { useToast } from 'heroui-native'
import { useEffect } from 'react'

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
  t.show({
    label: text,
    placement: 'bottom',
    duration: action ? 5000 : 3200,
    ...(action
      ? {
          actionLabel: action.label,
          onActionPress: ({ hide }) => {
            action.run()
            hide()
          },
        }
      : {}),
  })
}

/** "Done" with Undo, or the reason it didn't happen: the shape every store action returns. */
export function report(r: { ok: true } | { ok: false; reason: string }, done: string, undo?: () => void) {
  if (r.ok) notify(done, undo ? { label: 'Undo', run: undo } : undefined)
  else notify(r.reason)
}
