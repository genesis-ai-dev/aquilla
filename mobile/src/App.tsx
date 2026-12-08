// Aquilla on the phone, area 3: reading and editing text. The sample project (data/sample.ts) stands in for a
// downloaded project until the app talks to the sync API.

import { useState } from 'react'
import { NavigationContainer, createStackNavigator } from 'nitro-ui-navigation'
import { AppProvider, createSampleApp } from './app/state'
import { sheetHeights, type Routes } from './app/routes'
import { WorkScreen } from './screens/work/WorkScreen'
import { ElsewhereSheet } from './screens/sheets/Elsewhere'

const Stack = createStackNavigator<Routes>()

const sheet = (heights: readonly number[]) => ({
  presentation: 'modal' as const,
  sheetAllowedDetents: [...heights],
  sheetGrabberVisible: true,
  sheetCornerRadius: 30,
})

export function App() {
  const [app] = useState(createSampleApp)
  return (
    <AppProvider app={app}>
      <NavigationContainer>
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="Work" component={WorkScreen} />
          <Stack.Screen name="Elsewhere" component={ElsewhereSheet} options={sheet(sheetHeights.short)} />
        </Stack.Navigator>
      </NavigationContainer>
    </AppProvider>
  )
}
