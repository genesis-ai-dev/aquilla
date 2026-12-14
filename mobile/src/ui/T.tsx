// Text in one of the design's named styles (design/type.ts). Colour is always explicit: the mock-up gives every
// piece of text a colour name (ink, slate, quiet, blue…).

import { Text, type ColorValue, type TextProps } from 'nitro-ui-renderer'
import { type as styles, useFace, type TypeName } from '../design/type'

export type TProps = {
  t: TypeName
  color: ColorValue
  /** Overrides the style's size (pinch / A− A+ text size scales scripture). */
  scale?: number
  align?: 'start' | 'center' | 'end' | 'justify'
  numberOfLines?: number
  layout?: TextProps['layout']
  style?: TextProps['style']
  gestureRecognizers?: TextProps['gestureRecognizers']
  children?: string | string[]
}

export function T({ t, color, scale = 1, align, numberOfLines, layout, style, gestureRecognizers, children }: TProps) {
  const s = styles[t]
  const face = useFace()
  return (
    <Text
      font={face(s.font)}
      fontSize={s.size * scale}
      lineHeight={s.lineHeight * scale}
      color={color}
      textAlign={align}
      numberOfLines={numberOfLines}
      ellipsizeMode={numberOfLines ? 'tail' : undefined}
      layout={layout}
      style={style}
      gestureRecognizers={gestureRecognizers}
    >
      {children}
    </Text>
  )
}
