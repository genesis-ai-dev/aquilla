// The root: providers, then one native stack. Signed out, only Sign in is reachable; signed in, the three tabs and
// every page above them (a project, a file, the line editor, settings pages). Menus and multi-step flows are
// HeroUI bottom sheets owned by the page that opens them (components/Sheet.tsx), not routes.
// Theme: follows the phone unless Preferences → Theme overrides it (state/app.tsx applies it to Uniwind and the
// phone's own parts); the navigation colours come from the same tokens.

import '../global.css'

import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router'
import { Stack } from 'expo-router/stack'
import { StatusBar } from 'expo-status-bar'
import { HeroUINativeProvider } from 'heroui-native'
import { useLayoutEffect, useState } from 'react'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { useUniwind } from 'uniwind'
import { ToastBridge } from '../components/toast'
import { AppProvider, createApp, useSession } from '../state/app'
import { useNavTheme } from '../components/theme'

export default function RootLayout() {
  const [app] = useState(createApp)
  useLayoutEffect(() => app.start(), [app])
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <HeroUINativeProvider
        config={{
          devInfo: { stylingPrinciples: false },
          // Bottom toasts clear the tab bar and the file's dock (thumb zone, Dec 14)
          toast: { insets: { bottom: 104 }, maxVisibleToasts: 1 },
          // Large phone text sizes still fit their rows
          textProps: { maxFontSizeMultiplier: 1.6 },
        }}
      >
        <ToastBridge />
        <AppProvider app={app}>
          <Routes />
        </AppProvider>
      </HeroUINativeProvider>
    </GestureHandlerRootView>
  )
}

function Routes() {
  const session = useSession()
  const { theme } = useUniwind()
  const nav = useNavTheme()
  const base = theme === 'dark' ? DarkTheme : DefaultTheme
  return (
    <ThemeProvider value={{ ...base, colors: { ...base.colors, ...nav } }}>
      <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: nav.background },
          headerStyle: { backgroundColor: nav.background },
          headerShadowVisible: false,
          headerTitleStyle: { fontFamily: 'Geist', fontWeight: '600' },
          headerTintColor: nav.text,
        }}
      >
        <Stack.Protected guard={session.isSignedIn}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="project/[id]" options={{ headerShown: true, title: '' }} />
          <Stack.Screen name="file" />
          <Stack.Screen name="editor/[lineId]" />
          <Stack.Screen name="sheet-lab" options={{ headerShown: true, title: 'Sheet comparison' }} />
          <Stack.Screen
            name="line-menu-sheet"
            options={{
              presentation: 'formSheet',
              sheetAllowedDetents: [0.5, 1],
              sheetGrabberVisible: true,
              sheetCornerRadius: 28,
              headerShown: false,
            }}
          />
        </Stack.Protected>
        <Stack.Protected guard={!session.isSignedIn}>
          <Stack.Screen name="sign-in" />
        </Stack.Protected>
      </Stack>
    </ThemeProvider>
  )
}
