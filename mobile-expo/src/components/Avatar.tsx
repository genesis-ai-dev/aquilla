// A person's round initial, in a colour of their own (the NitroUI design's avatars: green, rose, amber, violet…), so
// a list of people or a comment thread tells people apart at a glance. The colour comes from the name, so the same
// person has the same colour everywhere.

import { Text, View } from 'react-native'

const HUES = ['#3E7C6B', '#C2577A', '#B2742F', '#7656C9', '#2F7FB2', '#5E8A2E', '#A2536B', '#4F6AC4']

export function personColor(name: string) {
  let h = 0
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return HUES[h % HUES.length]!
}

const SIZE = { sm: 36, md: 44, lg: 56 } as const

export function PersonAvatar({ name, size = 'sm' }: { name: string; size?: keyof typeof SIZE }) {
  const px = SIZE[size]
  return (
    <View accessibilityElementsHidden importantForAccessibility="no" className="items-center justify-center rounded-full" style={{ width: px, height: px, backgroundColor: personColor(name) }}>
      <Text className="font-sans font-semibold text-white" style={{ fontSize: Math.round(px * 0.42), lineHeight: Math.round(px * 0.6) }}>
        {(name.trim()[0] ?? '?').toUpperCase()}
      </Text>
    </View>
  )
}
