// The app going to the background and coming back (React Native's AppState), for the session.
//
// - 'background': the open project's changes are saved at once (Android may stop the app any time from here), and
//   after a short moment the Live socket closes (it opens again, with one full sync, on coming back). The moment
//   lets a quick trip out and back (the share sheet, a permission prompt) close nothing.
// - 'inactive' (iOS: a file picker, a call, the app switcher starting) does nothing: the app is still on screen.
// - 'active': Live opens again if it was closed.

import type { SessionStore } from './session'

type Session = Pick<SessionStore, 'setInBackground'> & { project?: { flush(): void } }

export const BACKGROUND_CLOSE_MS = 1_500

export function watchAppState(
  session: Session,
  add: (listener: (state: string) => void) => { remove(): void },
  delayMs = BACKGROUND_CLOSE_MS,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const sub = add((state) => {
    if (state === 'background') {
      try {
        session.project?.flush()
      } catch {
        // saving is tried again on the next change
      }
      if (timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined
          session.setInBackground(true)
        }, delayMs)
      }
    } else if (state === 'active') {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
        return
      }
      session.setInBackground(false)
    }
  })
  return () => {
    if (timer !== undefined) clearTimeout(timer)
    sub.remove()
  }
}
