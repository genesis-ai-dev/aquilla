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
import { useEffect, useLayoutEffect, useState } from 'react'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { useUniwind } from 'uniwind'
import { ToastBridge } from '../components/toast'
import { AppProvider, createApp, TITLE_FONT, useSession } from '../state/app'
import { useNavTheme } from '../components/theme'
import { sweepProjectRecordings } from '../platform/audio'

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
  // A project opened: the recorder's files in its folder that nothing uses go (a take thrown away just before the
  // app was killed). Once per opening, after its left-behind recordings were adopted.
  const openedAudio = session.audio
  const openedId = session.open.kind === 'open' ? session.open.projectId : undefined
  useEffect(() => {
    if (openedAudio && openedId) sweepProjectRecordings(openedId, openedAudio)
  }, [openedAudio, openedId])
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
          // Page titles in the interface's sans (q325: only the Bible text and two display titles are serif)
          headerTitleStyle: { ...TITLE_FONT, fontSize: 21 },
          headerTintColor: nav.text,
          // iOS writes the last screen's name beside the back arrow ("(tabs)" from Home); the arrow alone, as on Android
          headerBackButtonDisplayMode: 'minimal',
        }}
      >
        <Stack.Protected guard={session.isSignedIn}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="project/[id]" options={{ headerShown: true, title: '' }} />
          <Stack.Screen name="file" />
          <Stack.Screen name="editor/[lineId]" />
          <Stack.Screen name="sheet-lab" options={{ headerShown: true, title: 'Sheet comparison' }} />
          <Stack.Screen name="import/[projectId]" />
          <Stack.Screen name="export/[projectId]" />
          <Stack.Screen name="library" />
          <Stack.Screen name="read-through/[chapterId]" />
          {/* Every signed-in page is listed here: a page left out stays reachable after Log out (the Agent page then
              reopened the project for ever, Dec 14) */}
          <Stack.Screen name="agent" />
          <Stack.Screen name="comments/[projectId]" />
          <Stack.Screen name="listen" />
          <Stack.Screen name="search" />
          <Stack.Screen name="preferences" />
          <Stack.Screen name="overview/[projectId]" />
          <Stack.Screen name="record/[lineId]" />
          <Stack.Screen name="station/[takeId]" />
          <Stack.Screen name="org/[orgId]/index" />
          <Stack.Screen name="org/[orgId]/people" />
          <Stack.Screen name="org/[orgId]/settings" />
          <Stack.Screen name="org/[orgId]/audit" />
          <Stack.Screen name="org/[orgId]/teams" />
          <Stack.Screen name="project-settings/[projectId]/index" />
          <Stack.Screen name="project-settings/[projectId]/members" />
          <Stack.Screen name="autopilot/[projectId]" />
          <Stack.Screen name="ai-model/[projectId]" />
          {/* Every screen is named here: one left out sits outside the guard, and a signed-out phone opened on it (found Dec 16: Check file instead of Sign in) */}
          <Stack.Screen name="check" />
          <Stack.Screen name="deleted" />
          <Stack.Screen name="terms/[projectId]" />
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
