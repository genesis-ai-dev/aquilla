// Press handling with HeroUI Native's scale feedback (Apache-2.0, see design/HEROUI-NOTICE.md): the pressed view
// shrinks a little while a finger is down and springs back on release. Uses NitroUI's view.animate.

import { claimTap } from './gestures'
import { useEffect, useMemo, useRef } from 'react'
import { AnimationCurve, GestureRecognizerState, LongPressGestureRecognizer, type ViewSpec } from 'nitro-ui-renderer'
import { motion } from '../design/tokens'

/**
 * Returns gesture recognizers for a pressable view. A long press with no delay reports finger down (Began) and
 * finger up (Ended), which a plain tap recognizer doesn't. Moving more than 10 points cancels, so scrolling still works.
 */
export function usePress(onPress: (() => void) | undefined, pressedScale: number = motion.pressScale) {
  // Keep the latest callback without rebuilding the native recognizer on every render
  const latest = useRef({ onPress, pressedScale })
  latest.current = { onPress, pressedScale }

  const recognizer = useMemo(() => {
    const gesture = new LongPressGestureRecognizer()
    gesture.minimumPressDuration = 0
    gesture.onLongPress = (recognizer, view) => {
      if (recognizer.state === GestureRecognizerState.Began) {
        scaleTo(view, latest.current.pressedScale, motion.pressDuration / 1000)
      } else if (recognizer.state === GestureRecognizerState.Ended) {
        scaleTo(view, 1, motion.pressDuration / 1000)
        claimTap()
        latest.current.onPress?.()
      } else if (recognizer.state === GestureRecognizerState.Cancelled || recognizer.state === GestureRecognizerState.Failed) {
        scaleTo(view, 1, motion.pressDuration / 1000)
      }
    }
    return gesture
  }, [])

  useEffect(() => () => recognizer.dispose(), [recognizer])

  return useMemo(() => [recognizer], [recognizer])
}

function scaleTo(view: ViewSpec, scale: number, seconds: number) {
  // Android rejects a different Z scale, so all three axes move together
  view.animate(seconds, AnimationCurve.EaseOut, () => view.setScale(scale, scale, scale)).startAnimation()
}
