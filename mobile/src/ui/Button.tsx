// Button adapted from HeroUI Native (Apache-2.0, see design/HEROUI-NOTICE.md): same variant, size and prop names.

import type { ReactNode } from 'react'
import { Text, View, type ViewProps } from 'nitro-ui-renderer'
import { useColors } from '../design/colors'
import { disabledOpacity } from '../design/tokens'
import { buttonLabelWeight, buttonSizes, buttonVariants, type ButtonSize, type ButtonVariant } from '../design/variants'
import { usePress } from './usePress'

export type ButtonProps = {
  variant?: ButtonVariant
  size?: ButtonSize
  isDisabled?: boolean
  /** Square button for a single icon (pass the icon as children). */
  isIconOnly?: boolean
  onPress?: () => void
  layout?: ViewProps['layout']
  /** A string becomes the label; anything else (an Image, say) is drawn as-is. */
  children?: ReactNode
}

export function Button({ variant = 'primary', size = 'md', isDisabled = false, isIconOnly = false, onPress, layout, children }: ButtonProps) {
  const colors = useColors()
  const look = buttonVariants[variant]
  const sizing = buttonSizes[size]
  const gestures = usePress(onPress)

  return (
    <View
      gestureRecognizers={isDisabled ? undefined : gestures}
      isUserInteractionEnabled={!isDisabled}
      style={{
        background: look.background ? colors[look.background] : undefined,
        borderColor: look.border ? colors[look.border] : undefined,
        cornerRadius: sizing.cornerRadius,
        opacity: isDisabled ? disabledOpacity : 1,
      }}
      layout={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        height: sizing.height,
        gap: sizing.gap,
        borderWidth: look.border ? 1 : 0,
        ...(isIconOnly ? { width: sizing.height } : { paddingHorizontal: sizing.paddingHorizontal }),
        ...layout,
      }}
    >
      {typeof children === 'string' ? (
        <Text fontSize={sizing.fontSize} lineHeight={sizing.lineHeight} fontWeight={buttonLabelWeight} color={colors[look.label]}>
          {children}
        </Text>
      ) : (
        children
      )}
    </View>
  )
}
