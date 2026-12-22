// A tab's page: the theme background, safe-area top, and a large title row: a big title in the interface sans ("Inbox", "You"),
// or, when the title is a switcher (Home's organization), a bold name with a ⌄. No custom animation.

import { ChevronDown } from 'lucide-react-native'
import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon } from './Icon'
import { TitleSkeleton } from './Skeletons'

/** `onTitlePress`: the title is a switcher (Home's organization), shown with a ⌄ beside it; `titleLead` goes before it (the organization's mark). */
export function TabPage({ title, right, onTitlePress, titleLabel, titleLoading, titleLead, children }: { title: string; right?: ReactNode; onTitlePress?: () => void; titleLabel?: string; titleLoading?: boolean; titleLead?: ReactNode; children: ReactNode }) {
  const insets = useSafeAreaInsets()
  // A title that hasn't loaded (Home's organization) is a grey bar, not a made-up name
  const text = titleLoading ? (
    <TitleSkeleton />
  ) : onTitlePress ? (
    // leading keeps descenders (g, y, p) inside the line on every phone font
    <Text className="shrink font-sans text-lg font-bold leading-7 text-foreground" numberOfLines={1}>
      {title}
    </Text>
  ) : (
    <Text className="shrink font-sans text-[34px] font-semibold leading-[42px] text-foreground" numberOfLines={1}>
      {title}
    </Text>
  )
  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="flex-row items-center gap-3 px-4 pb-2 pt-3">
        {onTitlePress ? (
          <Pressable accessibilityRole="button" accessibilityLabel={titleLabel} onPress={onTitlePress} className="min-h-11 min-w-0 flex-1 flex-row items-center gap-1 active:opacity-70">
            {titleLead && !titleLoading ? <View className="mr-1.5">{titleLead}</View> : null}
            {text}
            <Icon icon={ChevronDown} />
          </Pressable>
        ) : (
          <View className="min-w-0 flex-1">{text}</View>
        )}
        {right}
      </View>
      {children}
    </View>
  )
}
