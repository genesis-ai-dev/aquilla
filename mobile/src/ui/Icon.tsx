// A Lucide icon, tinted. The SVGs become native vector drawables (Android) and asset-catalog vectors (iOS).

import { Image, type ColorValue, type ViewProps } from 'nitro-ui-renderer'
import { icons, type IconName } from './icons'

export type { IconName }

export function Icon({ name, size = 22, color, layout }: { name: IconName; size?: number; color: ColorValue; layout?: ViewProps['layout'] }) {
  return <Image image={icons[name]} resizeMode="contain" style={{ tintColor: color }} layout={{ width: size, height: size, flexShrink: 0, ...layout }} />
}
