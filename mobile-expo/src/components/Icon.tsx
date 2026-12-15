// Icons: Lucide, the set the website uses, coloured from the theme. Rows and menus draw them in the brand blue
// (as the NitroUI design did); muted is for quiet glyphs beside small text.

import type { LucideIcon } from 'lucide-react-native'
import { useThemeColor } from 'heroui-native'
import { View } from 'react-native'

export type Tone =
  | 'foreground'
  | 'muted'
  | 'accent'
  | 'danger'
  | 'success'
  | 'warning'
  | 'ai'
  | 'audio'
  | 'accent-foreground'
  | 'success-foreground'
  | 'danger-foreground'
  | 'audio-foreground'
  | 'bar-foreground'
  | 'bar-ai'

export function Icon({ icon: Glyph, size = 20, tone = 'muted', strokeWidth = 1.75 }: { icon: LucideIcon; size?: number; tone?: Tone; strokeWidth?: number }) {
  // 'ai' and 'audio' are Aquilla's own roles (global.css); useThemeColor reads any --color-* variable
  const color = useThemeColor(tone as 'muted')
  return <Glyph size={size} color={color} strokeWidth={strokeWidth} />
}

const BADGE_BG: Record<'accent' | 'success' | 'ai' | 'audio' | 'danger' | 'warning', string> = {
  accent: 'bg-accent-soft',
  success: 'bg-success-soft',
  ai: 'bg-ai-soft',
  audio: 'bg-audio-soft',
  danger: 'bg-danger-soft',
  warning: 'bg-warning/15',
}

/** An icon in a soft round tint of its own colour (a task, a notification, a stat): what kind of thing it is at a glance. */
export function IconBadge({ icon, tone = 'accent', size = 40 }: { icon: LucideIcon; tone?: keyof typeof BADGE_BG; size?: number }) {
  return (
    <View className={`items-center justify-center rounded-full ${BADGE_BG[tone]}`} style={{ width: size, height: size }}>
      <Icon icon={icon} tone={tone} size={Math.round(size * 0.5)} strokeWidth={2} />
    </View>
  )
}
