// Switch adapted from HeroUI Native (Apache-2.0, see design/HEROUI-NOTICE.md): same sizes and prop names
// (isSelected, onSelectedChange, isDisabled). The thumb slides with NitroUI's animateSpring.

import { useLayoutEffect, useRef } from 'react'
import { View, type ViewRef } from 'nitro-ui-renderer'
import { shadows, useColors, useScheme } from '../design/colors'
import { disabledOpacity, motion } from '../design/tokens'
import { switchSize as size } from '../design/variants'
import { usePress } from './usePress'

export type SwitchProps = {
  isSelected?: boolean
  onSelectedChange?: (isSelected: boolean) => void
  isDisabled?: boolean
}

const thumbTravel = size.width - size.thumbWidth - size.thumbInset * 2

export function Switch({ isSelected = false, onSelectedChange, isDisabled = false }: SwitchProps) {
  const colors = useColors()
  const scheme = useScheme()
  const gestures = usePress(() => onSelectedChange?.(!isSelected), size.pressedScale)
  const thumb = useRef<ViewRef>(null)
  const isFirstDraw = useRef(true)

  // Place the thumb on first draw, then slide it whenever the value changes
  useLayoutEffect(() => {
    const view = thumb.current
    if (!view) return
    const x = isSelected ? thumbTravel : 0
    if (isFirstDraw.current) {
      isFirstDraw.current = false
      view.setTranslation(x, 0, 0)
      return
    }
    view.animateSpring(motion.switchDuration / 1000, motion.switchDampingRatio, () => view.setTranslation(x, 0, 0)).startAnimation()
  }, [isSelected])

  return (
    <View
      gestureRecognizers={isDisabled ? undefined : gestures}
      isUserInteractionEnabled={!isDisabled}
      style={{
        background: colors[isSelected ? size.trackOn : size.trackOff],
        cornerRadius: size.cornerRadius,
        opacity: isDisabled ? disabledOpacity : 1,
      }}
      layout={{ width: size.width, height: size.height, justifyContent: 'center', paddingHorizontal: size.thumbInset }}
    >
      <View
        ref={thumb}
        style={{
          background: colors[isSelected ? size.thumbOn : size.thumbOff],
          cornerRadius: size.cornerRadius,
          boxShadow: shadows(scheme).field,
        }}
        layout={{ width: size.thumbWidth, height: size.thumbHeight }}
      />
    </View>
  )
}
