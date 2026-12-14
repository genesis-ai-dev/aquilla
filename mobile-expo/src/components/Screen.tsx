// A tab's page: the theme background, safe-area top, and a large title row. No custom animation.

import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

export function TabPage({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  const insets = useSafeAreaInsets()
  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="flex-row items-center px-4 pt-3 pb-2 gap-3">
        <Text className="flex-1 font-sans text-3xl font-semibold text-foreground" numberOfLines={1}>
          {title}
        </Text>
        {right}
      </View>
      {children}
    </View>
  )
}
