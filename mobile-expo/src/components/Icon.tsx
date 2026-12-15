// Icons: Lucide, the set the website uses, coloured from the theme (muted unless told otherwise).

import type { LucideIcon } from 'lucide-react-native'
import { useThemeColor } from 'heroui-native'

type Tone = 'foreground' | 'muted' | 'accent' | 'danger' | 'success' | 'warning' | 'accent-foreground' | 'success-foreground' | 'danger-foreground'

export function Icon({ icon: Glyph, size = 20, tone = 'muted' }: { icon: LucideIcon; size?: number; tone?: Tone }) {
  const color = useThemeColor(tone)
  return <Glyph size={size} color={color} strokeWidth={1.75} />
}
