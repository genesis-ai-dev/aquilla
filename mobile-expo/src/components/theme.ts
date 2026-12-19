// Colours for the parts that aren't HeroUI components (the native stack's header, the native tabs): read from the
// same theme variables (global.css), so light and dark follow the phone and match HeroUI.

import { useThemeColor } from 'heroui-native'

export function useNavTheme() {
  const [background, card, text, border, primary, muted] = useThemeColor(['background', 'surface', 'foreground', 'border', 'accent', 'muted'])
  return { background, card, text, border, primary, notification: primary, muted }
}
