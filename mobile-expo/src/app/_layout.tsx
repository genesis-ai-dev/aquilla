// The root: providers, then one native stack. Signed out, only Sign in is reachable; signed in, the three tabs,
// a project, and the sheets. Sheets that are routes use Expo Router's native formSheet presentation.

import '../global.css'

import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router'
import { Stack } from 'expo-router/stack'
import { StatusBar } from 'expo-status-bar'
import { HeroUINativeProvider } from 'heroui-native'
import { useState } from 'react'
import { useColorScheme } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { AppProvider, createApp, useSession } from '../state/app'
import { useNavTheme } from '../components/theme'

export default function RootLayout() {
  const [app] = useState(createApp)
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <HeroUINativeProvider config={{ devInfo: { stylingPrinciples: false } }}>
        <AppProvider app={app}>
          <Routes />
        </AppProvider>
      </HeroUINativeProvider>
    </GestureHandlerRootView>
  )
}

function Routes() {
  const session = useSession()
  const scheme = useColorScheme()
  const nav = useNavTheme()
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme
  return (
    <ThemeProvider value={{ ...base, colors: { ...base.colors, ...nav } }}>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: nav.background } }}>
        <Stack.Protected guard={session.isSignedIn}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="project/[id]" options={{ headerShown: true, title: '' }} />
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
