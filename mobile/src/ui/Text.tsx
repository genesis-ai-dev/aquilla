// Typography presets adapted from HeroUI Native's Text (Apache-2.0, see design/HEROUI-NOTICE.md).

import { Text as NativeText, View, type ViewProps } from 'nitro-ui-renderer'
import { useColors } from '../design/colors'
import { fontWeight as weights } from '../design/tokens'
import { codeBox, textTypes, type TextType } from '../design/variants'

export type TextProps = {
  /** Heading level, body size or code. Defaults to body. */
  type?: TextType
  /** `default` is the main text colour, `muted` the quiet one. */
  color?: 'default' | 'muted'
  weight?: keyof typeof weights
  align?: 'start' | 'center' | 'end' | 'justify'
  numberOfLines?: number
  layout?: ViewProps['layout']
  children?: string | string[]
}

export function Text({ type = 'body', color = 'default', weight, align, numberOfLines, layout, children }: TextProps) {
  const colors = useColors()
  const preset = textTypes[type]
  const text = (
    <NativeText
      fontSize={preset.fontSize}
      lineHeight={preset.lineHeight}
      fontWeight={weight ? weights[weight] : preset.fontWeight}
      color={color === 'muted' ? colors.muted : colors.foreground}
      textAlign={align}
      numberOfLines={numberOfLines}
      layout={type === 'code' ? undefined : layout}
    >
      {children}
    </NativeText>
  )
  if (type !== 'code') return text
  // Code sits in a small grey box that hugs the text
  return (
    <View
      style={{ background: colors[codeBox.background], cornerRadius: codeBox.cornerRadius }}
      layout={{ alignSelf: 'flex-start', paddingHorizontal: codeBox.paddingHorizontal, paddingVertical: codeBox.paddingVertical, ...layout }}
    >
      {text}
    </View>
  )
}
