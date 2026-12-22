// A blue verse number at the start of scripture text, "as in a printed Bible" (mock-up). NitroUI's Text has no
// inline spans, so the number is its own Text laid over the start of the first line, and the scripture begins with
// enough no-break spaces to leave room for it. The rest of the paragraph wraps under the number, as in the mock-up.

import { Text, View, type ColorValue } from 'nitro-ui-renderer'
import { fontMode, type as styles, useFace, type TypeName } from '../design/type'

// Advance widths of Schibsted Grotesk Bold's digits, as a fraction of the font size
const DIGIT: Record<string, number> = { '0': 0.632, '1': 0.404, '2': 0.597, '3': 0.603, '4': 0.627, '5': 0.616, '6': 0.616, '7': 0.568, '8': 0.612, '9': 0.617 }
// Literata's no-break space is 0.2 em
const NBSP_EM = 0.2
// With "Use phone's font": Roboto Bold's digits are all 0.562 em, Noto Serif's no-break space 0.26 em
const SYSTEM_DIGIT_EM = 0.562
const SYSTEM_NBSP_EM = 0.26

export function indentFor(label: string, numberSize: number, textSize: number, gap: number, systemFont = fontMode.get()): string {
  const width = [...label].reduce((sum, ch) => sum + (systemFont ? SYSTEM_DIGIT_EM : (DIGIT[ch] ?? 0.6)) * numberSize, 0) + gap
  return ' '.repeat(Math.max(1, Math.round(width / ((systemFont ? SYSTEM_NBSP_EM : NBSP_EM) * textSize))))
}

export function NumberedText({
  number,
  text,
  t,
  numberT,
  color,
  numberColor,
  scale = 1,
  gap = 8,
  paddingRight,
  superscript,
}: {
  number: string
  text: string
  t: TypeName
  numberT: TypeName
  color: ColorValue
  numberColor: ColorValue
  scale?: number
  gap?: number
  paddingRight?: number
  /** Raise the number to the top of the line, like a printed Bible's verse numbers. */
  superscript?: boolean
}) {
  const s = styles[t]
  const n = styles[numberT]
  const face = useFace()
  const indent = indentFor(number, n.size * scale, s.size * scale, gap, face(s.font) !== s.font)
  return (
    <View layout={{ paddingRight }}>
      <Text font={face(s.font)} fontSize={s.size * scale} lineHeight={s.lineHeight * scale} color={color}>
        {indent + text}
      </Text>
      <Text
        font={face(n.font)}
        fontSize={n.size * scale}
        lineHeight={(superscript ? n.lineHeight : s.lineHeight) * scale}
        color={numberColor}
        layout={{ position: 'absolute', left: 0, top: superscript ? ((s.lineHeight - s.size) / 2) * scale : 0 }}
      >
        {number}
      </Text>
    </View>
  )
}
