// The tab bar as a floating island (q292 + q293, Sam Dec 17: "like Linear's"): Home, Inbox and You on a see-through,
// blurred pill that floats above the bottom edge, with the lists scrolling underneath it. A soft blur always sits
// behind the island, from the bottom edge up past its top, and grows upward while a toast shows so the toast sits on
// it too.
//
// Android blurs what is drawn inside a BlurTargetView (expo-blur); iOS blurs whatever is behind. Weak phones: the
// blur is 'dimezisBlurViewSdk31Plus', so Android 11 and older get a plain see-through tint instead of a live blur
// (expo-blur's fallback), and the island stays readable on its own tint either way.

import { BlurTargetView, BlurView } from 'expo-blur'
import { TabList, TabSlot, TabTrigger, Tabs, type TabTriggerSlotProps } from 'expo-router/ui'
import { useThemeColor } from 'heroui-native'
import { House, Inbox, UserRound, type LucideIcon } from 'lucide-react-native'
import { forwardRef, useEffect, useRef, useState, type ComponentRef } from 'react'
import { Keyboard, Platform, Pressable, Text, View, useColorScheme } from 'react-native'
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { useToastShown } from './toast'

/** The island's height and its gap above the bottom edge (or the phone's own bottom inset). */
export const ISLAND_HEIGHT = 60
const ISLAND_GAP = 8
/** How much a toast adds to the blur behind the island. */
const TOAST_ROOM = 76

/** Space a tab's list leaves at its end so its last row can scroll clear of the island. */
export function useIslandSpace() {
  const insets = useSafeAreaInsets()
  return Math.max(insets.bottom, ISLAND_GAP) + ISLAND_HEIGHT + 16
}

const TABS: { name: string; href: '/' | '/inbox' | '/you'; label: string; icon: LucideIcon }[] = [
  { name: 'index', href: '/', label: 'Home', icon: House },
  { name: 'inbox', href: '/inbox', label: 'Inbox', icon: Inbox },
  { name: 'you', href: '/you', label: 'You', icon: UserRound },
]

export function IslandTabs({ unread }: { unread: number }) {
  const target = useRef<ComponentRef<typeof View>>(null)
  const typing = useKeyboardShown()
  return (
    <Tabs style={{ flex: 1 }}>
      <BlurTargetView ref={target} style={{ flex: 1 }}>
        <TabSlot />
      </BlurTargetView>
      {/* The window resizes for the keyboard (Android), so the island would ride up over the results: hide it */}
      {typing ? null : <BottomBlur target={target} />}
      {typing ? null : <Island target={target} unread={unread} />}
      {/* The routes the tabs switch between; the island above draws the buttons */}
      <TabList style={{ display: 'none' }}>
        {TABS.map((t) => (
          <TabTrigger key={t.name} name={t.name} href={t.href} />
        ))}
      </TabList>
    </Tabs>
  )
}

type Target = React.RefObject<ComponentRef<typeof View> | null>

/** The soft blur at the bottom edge: a blurred band that fades out upward, taller while a toast shows. */
function useKeyboardShown() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setShown(true))
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setShown(false))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])
  return shown
}

/** [top of the band in %, blur intensity]: a gentle ramp from nothing at the top to full at the bottom. */
// Android's blur view (Dimezis BlurView) always lays a faint grain over its blur, whatever the intensity, so the top of
// the first band is a small step in grain; it starts where the tint above it is already ~55%, which hides that step.
const BLUR_STEPS: readonly (readonly [number, number])[] = [
  [30, 2],
  [46, 4],
  [61, 7],
  [75, 11],
  [88, 14],
]
// Five bands, not more: each is a live blur, and weak phones pay for every one.

function BottomBlur({ target }: { target: Target }) {
  const insets = useSafeAreaInsets()
  const toast = useToastShown()
  const background = useThemeColor('background')
  const dark = useColorScheme() === 'dark'
  const base = Math.max(insets.bottom, ISLAND_GAP) + ISLAND_HEIGHT + 20
  const style = useAnimatedStyle(() => ({ height: withTiming(base + (toast ? TOAST_ROOM : 0), { duration: 220 }) }), [base, toast])
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, right: 0, bottom: 0, overflow: 'hidden' }, style]}>
      {/* The blur fills the lower part; the tint over it fades to nothing above, and is strongest where the blur
          begins, so the band has no hard top edge (every blur tint adds a colour layer) */}
      {/* Sam, Dec 17: one blur that starts at 45% left a hard line. The blur now ramps up in small steps (each band
          starts a little lower and blurs a little more), so no step is strong enough to read as an edge. */}
      {BLUR_STEPS.map(([top, intensity]) => (
        <BlurView
          key={top}
          blurTarget={target}
          blurMethod="dimezisBlurViewSdk31Plus"
          intensity={intensity}
          tint={dark ? 'dark' : 'light'}
          style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: `${top}%` }}
        />
      ))}
      <Svg style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={background} stopOpacity={0} />
            <Stop offset="0.3" stopColor={background} stopOpacity={0.55} />
            <Stop offset="0.65" stopColor={background} stopOpacity={0.6} />
            <Stop offset="1" stopColor={background} stopOpacity={0.65} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#fade)" />
      </Svg>
    </Animated.View>
  )
}

/** The floating pill with the three tabs. */
function Island({ target, unread }: { target: Target; unread: number }) {
  const insets = useSafeAreaInsets()
  const dark = useColorScheme() === 'dark'
  const [surface, border] = useThemeColor(['surface', 'border'])
  return (
    <View
      pointerEvents="box-none"
      style={{ position: 'absolute', left: 0, right: 0, bottom: Math.max(insets.bottom, ISLAND_GAP), alignItems: 'center' }}
    >
      <View
        style={{
          height: ISLAND_HEIGHT,
          borderRadius: ISLAND_HEIGHT / 2,
          overflow: 'hidden',
          borderWidth: 1,
          borderColor: border,
          // A soft shadow lifts it off the list (Android draws elevation outside the rounded clip)
          elevation: 10,
          shadowColor: '#0B1220',
          shadowOpacity: 0.14,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 6 },
          backgroundColor: Platform.OS === 'android' ? 'transparent' : undefined,
        }}
      >
        <BlurView
          blurTarget={target}
          blurMethod="dimezisBlurViewSdk31Plus"
          intensity={60}
          tint={dark ? 'dark' : 'light'}
          style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
        />
        {/* The see-through surface over the blur, so labels stay readable over any row */}
        <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: surface, opacity: 0.55 }} />
        <View className="h-full flex-row items-center gap-1 px-1.5">
          {TABS.map((t) => (
            <TabTrigger key={t.name} name={t.name} asChild>
              <IslandButton label={t.label} icon={t.icon} badge={t.name === 'inbox' && unread > 0 ? (unread > 99 ? '99+' : String(unread)) : undefined} />
            </TabTrigger>
          ))}
        </View>
      </View>
    </View>
  )
}

const IslandButton = forwardRef<ComponentRef<typeof Pressable>, TabTriggerSlotProps & { label: string; icon: LucideIcon; badge?: string }>(function IslandButton({ isFocused, label, icon: Glyph, badge, ...props }, ref) {
  const [accent, muted, accentFg] = useThemeColor(['accent', 'muted', 'accent-foreground'])
  return (
    <Pressable
      ref={ref}
      {...props}
      accessibilityRole="tab"
      accessibilityState={{ selected: !!isFocused }}
      accessibilityLabel={badge ? `${label}, ${badge} unread` : label}
      className={`h-12 min-w-20 items-center justify-center gap-0.5 rounded-full px-4 ${isFocused ? 'bg-accent-soft' : ''}`}
      // The icon over its name (the trigger's slot would otherwise lay them side by side)
      style={{ flexDirection: 'column' }}
    >
      <View>
        <Glyph size={22} color={isFocused ? accent : muted} strokeWidth={isFocused ? 2.1 : 1.75} />
        {/* The unread count in the app's blue: red is kept for real problems */}
        {badge ? (
          <View style={{ position: 'absolute', top: -4, right: -10, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, backgroundColor: accent, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: accentFg, fontSize: 11, lineHeight: 14, fontWeight: '700' }}>{badge}</Text>
          </View>
        ) : null}
      </View>
      <Text className={`font-sans text-[11px] font-semibold leading-4 ${isFocused ? 'text-accent' : 'text-muted'}`}>{label}</Text>
    </Pressable>
  )
})
