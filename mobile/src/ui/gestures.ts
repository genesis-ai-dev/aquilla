// Native gesture recognizers as hooks. Each keeps the latest callback in a ref, so the native recognizer is made
// once per view and never rebuilt on render; it is disposed when the view goes away.

import { useEffect, useMemo, useRef } from 'react'
import {
  GestureRecognizerState,
  LongPressGestureRecognizer,
  PanGestureRecognizer,
  TapGestureRecognizer,
  type ViewSpec,
} from 'nitro-ui-renderer'

function useLatest<T>(value: T) {
  const ref = useRef(value)
  ref.current = value
  return ref
}

// NitroUI 0.3.0 has no "require the inner gesture to fail", so on Android a tap on a button inside a tappable
// card fires both. A button press claims the tap; a container's tap waits a moment and yields to a claim.
let lastClaim = 0
export function claimTap() {
  lastClaim = Date.now()
}
const YIELD_MS = 60

export function useTap(onTap: (() => void) | undefined) {
  const latest = useLatest(onTap)
  const gesture = useMemo(() => {
    const g = new TapGestureRecognizer()
    g.onTap = () => {
      const at = Date.now()
      setTimeout(() => {
        if (lastClaim >= at - YIELD_MS) return
        latest.current?.()
      }, YIELD_MS)
    }
    return g
  }, [latest])
  useEffect(() => () => gesture.dispose(), [gesture])
  return gesture
}

export function useLongPress(onLongPress: (() => void) | undefined, seconds = 0.45) {
  const latest = useLatest(onLongPress)
  const gesture = useMemo(() => {
    const g = new LongPressGestureRecognizer()
    g.minimumPressDuration = seconds
    g.onLongPress = (r) => {
      if (r.state === GestureRecognizerState.Began) latest.current?.()
    }
    return g
  }, [latest, seconds])
  useEffect(() => () => gesture.dispose(), [gesture])
  return gesture
}

export type PanHandlers = {
  /** Finger moved; dx/dy are from where it started, in points. */
  onMove?: (dx: number, dy: number, view: ViewSpec) => void
  /** Finger lifted (or the system cancelled); vx/vy are points per second. */
  onEnd?: (dx: number, dy: number, vx: number, vy: number, view: ViewSpec, cancelled: boolean) => void
}

/**
 * A one-axis drag. It only starts when the finger moves mostly along `axis`, so a horizontal swipe on a card
 * leaves vertical scrolling to the list, and the other way round.
 */
export function usePan(axis: 'x' | 'y', handlers: PanHandlers) {
  const latest = useLatest(handlers)
  const gesture = useMemo(() => {
    const g = new PanGestureRecognizer()
    g.maximumNumberOfTouches = 1
    g.gestureRecognizerShouldBegin = (r, view) => {
      const v = r.velocity(view)
      const t = r.translation(view)
      const ax = Math.abs(v.x) + Math.abs(t.x)
      const ay = Math.abs(v.y) + Math.abs(t.y)
      return axis === 'x' ? ax > ay * 1.3 : ay > ax * 1.3
    }
    g.onPan = (r, view) => {
      const t = r.translation(view)
      if (r.state === GestureRecognizerState.Began || r.state === GestureRecognizerState.Changed) {
        latest.current.onMove?.(t.x, t.y, view)
      } else if (r.state === GestureRecognizerState.Ended || r.state === GestureRecognizerState.Cancelled || r.state === GestureRecognizerState.Failed) {
        const v = r.velocity(view)
        latest.current.onEnd?.(t.x, t.y, v.x, v.y, view, r.state !== GestureRecognizerState.Ended)
      }
    }
    return g
  }, [latest, axis])
  useEffect(() => () => gesture.dispose(), [gesture])
  return gesture
}

/**
 * Hold or tap on one button (Record on the timeline): `onHold` fires once the finger has stayed down `seconds`;
 * `onUp(wasHold)` fires when it lifts (or the system cancels), so a tap and the end of a hold are told apart.
 */
export function usePressHold(handlers: { onHold: () => void; onUp: (wasHold: boolean) => void }, seconds = 0.42) {
  const latest = useLatest(handlers)
  const gesture = useMemo(() => {
    const g = new LongPressGestureRecognizer()
    g.minimumPressDuration = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let held = false
    g.onLongPress = (r) => {
      if (r.state === GestureRecognizerState.Began) {
        held = false
        timer = setTimeout(() => {
          held = true
          latest.current.onHold()
        }, seconds * 1000)
      } else if (r.state === GestureRecognizerState.Ended || r.state === GestureRecognizerState.Cancelled || r.state === GestureRecognizerState.Failed) {
        if (timer !== undefined) clearTimeout(timer)
        timer = undefined
        claimTap()
        latest.current.onUp(held)
        held = false
      }
    }
    return g
  }, [latest, seconds])
  useEffect(() => () => gesture.dispose(), [gesture])
  return gesture
}
