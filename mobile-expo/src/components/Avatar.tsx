// A person's round initial, in a colour of their own (the NitroUI design's avatars: green, rose, amber, violet…), so
// a list of people or a comment thread tells people apart at a glance. The colour comes from the name, so the same
// person has the same colour everywhere.

import { Image } from 'expo-image'
import { Home } from 'lucide-react-native'
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Icon } from './Icon'
import { orgColor, orgInitials } from '../data/orgMark'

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
        {initial(name)}
      </Text>
    </View>
  )
}

/** The first letter as a person sees it: a whole character (not half of a surrogate pair), with its accents. */
export function initial(name: string): string {
  const chars = Array.from(name.trim())
  if (!chars.length) return '?'
  let first = chars[0]!
  for (const c of chars.slice(1)) {
    if (/[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F\u200D\uFE0F]/.test(c)) first += c
    else break
  }
  return first.toUpperCase()
}

// ── Organizations ────────────────────────────────────────────────────────────────────────────────────────────────
// An organization's mark, the website's InitialsAvatar (src/components/InitialsAvatar.tsx + src/lib/avatar-utils.ts)
// letter for letter: a rounded square in a colour worked out from the whole name, with two white letters, so the same
// organization looks the same on both apps. The personal workspace is a grey square with a house, as in the
// website's organization switcher. When the organization has its own image (q307), the image covers the letters once
// it loads; if it can't load (offline, an old link), the letters stay.

/** xs/sm/md/lg are the website's 20/24/32/40 px; xl is the phone's own, for a page's identity row. */
const ORG_SIZE = { xs: 20, sm: 24, md: 32, lg: 40, xl: 56 } as const
export type OrgAvatarSize = keyof typeof ORG_SIZE

export { orgColor, orgInitials }

export function OrgAvatar({ name, imageUrl, personal, size = 'md' }: { name: string; imageUrl?: string | null; personal?: boolean; size?: OrgAvatarSize }) {
  const px = ORG_SIZE[size]
  // Kept by URL, so a new picture is tried afresh with no effect resetting state
  const [failedUrl, setFailedUrl] = useState<string>()
  const [loadedUrl, setLoadedUrl] = useState<string>()
  const showImage = !!imageUrl && imageUrl !== failedUrl
  // Once the picture is in, the letters and colour go (a logo with a transparent background shows only itself, as
  // on the website); until then, or if it fails, they stay
  const imageIn = showImage && loadedUrl === imageUrl
  // The website's rounded-md (about 5 px), opening up a little on the larger phone sizes
  const radius = Math.max(5, Math.round(px * 0.15))
  // The website's text-[10px] on its two small sizes, text-sm (14 px on 32) above
  const fontSize = px <= 24 ? 10 : Math.round(px * 0.44)
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      // The website's avatar has a hairline edge too; it keeps a picture close to the page colour visible
      className={`items-center justify-center overflow-hidden border-border ${personal && !imageIn ? 'bg-default' : ''}`}
      style={{ width: px, height: px, borderRadius: radius, borderWidth: StyleSheet.hairlineWidth, ...(personal || imageIn ? null : { backgroundColor: orgColor(name) }) }}
    >
      {imageIn ? null : personal ? (
        <Icon icon={Home} size={Math.round(px * 0.6)} tone="muted" />
      ) : (
        <Text className="font-sans font-semibold text-white" style={{ fontSize, lineHeight: Math.round(fontSize * 1.2) }}>
          {orgInitials(name)}
        </Text>
      )}
      {showImage ? (
        <Image
          source={{ uri: imageUrl }}
          style={{ position: 'absolute', width: px, height: px }}
          contentFit="cover"
          cachePolicy="disk"
          onLoad={() => setLoadedUrl(imageUrl)}
          onError={() => setFailedUrl(imageUrl)}
        />
      ) : null}
    </View>
  )
}
