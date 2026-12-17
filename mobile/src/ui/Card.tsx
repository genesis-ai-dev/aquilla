// Card adapted from HeroUI Native's Card and Surface (Apache-2.0, see design/HEROUI-NOTICE.md).
// Same parts: Card, Card.Header, Card.Body, Card.Footer, Card.Label, Card.Description.

import type { ReactNode } from 'react'
import { Text, View, type ViewProps } from 'nitro-ui-renderer'
import { shadows, useColors, useScheme } from '../design/colors'
import { card, cardVariants, type CardVariant } from '../design/variants'
import { space } from '../design/tokens'

type Layout = ViewProps['layout']

export type CardProps = { variant?: CardVariant; layout?: Layout; children?: ReactNode }

function CardRoot({ variant = 'default', layout, children }: CardProps) {
  const colors = useColors()
  const scheme = useScheme()
  const look = cardVariants[variant]
  return (
    <View
      style={{
        background: look.background ? colors[look.background] : undefined,
        cornerRadius: card.cornerRadius,
        boxShadow: look.hasShadow ? shadows(scheme).surface : undefined,
      }}
      layout={{ padding: card.padding, gap: space(3), ...layout }}
    >
      {children}
    </View>
  )
}

function Header({ layout, children }: { layout?: Layout; children?: ReactNode }) {
  return <View layout={{ alignItems: 'flex-start', gap: space(1), ...layout }}>{children}</View>
}

function Body({ layout, children }: { layout?: Layout; children?: ReactNode }) {
  return <View layout={{ gap: space(2), ...layout }}>{children}</View>
}

function Footer({ layout, children }: { layout?: Layout; children?: ReactNode }) {
  return <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space(2), ...layout }}>{children}</View>
}

function Label({ children }: { children?: string | string[] }) {
  const colors = useColors()
  const { fontSize, lineHeight, fontWeight, color } = card.label
  return <Text fontSize={fontSize} lineHeight={lineHeight} fontWeight={fontWeight} color={colors[color]}>{children}</Text>
}

function Description({ children }: { children?: string | string[] }) {
  const colors = useColors()
  const { fontSize, lineHeight, color } = card.description
  return <Text fontSize={fontSize} lineHeight={lineHeight} color={colors[color]}>{children}</Text>
}

export const Card = Object.assign(CardRoot, { Header, Body, Footer, Label, Description })
