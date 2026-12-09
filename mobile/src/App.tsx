// Aquilla on the phone, area 3: reading and editing text. The sample project (data/sample.ts) stands in for a
// downloaded project until the app talks to the sync API. Screens are full pages; menus are native bottom sheets.

import { useState } from 'react'
import { NavigationContainer, createStackNavigator } from 'nitro-ui-navigation'
import { AppProvider, createSampleApp } from './app/state'
import { sheetHeights, type Routes } from './app/routes'
import { WorkScreen } from './screens/work/WorkScreen'
import { ReadScreen } from './screens/read/ReadScreen'
import { EditorScreen } from './screens/editor/EditorScreen'
import { SearchScreen } from './screens/search/SearchScreen'
import { RecordScreen } from './screens/audio/RecordScreen'
import { ListenScreen } from './screens/audio/ListenScreen'
import { ReadThroughScreen } from './screens/audio/ReadThroughScreen'
import { StationSheet } from './screens/audio/StationScreen'
import { MediaScreen } from './screens/audio/MediaScreen'
import { MediaMenuSheet, MoveClipSheet } from './screens/audio/mediaSheets'
import { EvenOutSheet, HiddenTracksSheet, TrackSheet } from './screens/audio/trackSheets'
import { LibraryScreen } from './screens/library/LibraryScreen'
import { LibAddSheet, LibAskSheet, LibClipSheet, LibFilterSheet, LibPickerSheet, LibPlaceSheet, LibRecordSheet, LibRenameSheet, LibVoiceSheet } from './screens/library/librarySheets'
import { ListenOptionsSheet, ListenSpeedSheet } from './screens/audio/listenSheets'
import { RecordSettingsSheet, RecordTrackSheet, TakeMenuSheet, TakesSheet } from './screens/audio/sheets'
import { ElsewhereSheet } from './screens/sheets/Elsewhere'
import { CommentsSheet, HistorySheet, LabelSheet, LineMenuSheet, OtherBiblesSheet } from './screens/sheets/LineSheets'
import {
  ChaptersSheet,
  ConfirmDeleteSheet,
  ConnectionSheet,
  EditorSettingsSheet,
  ExportSheet,
  FileMenuSheet,
  ReadingTextSheet,
  SelectionMoreSheet,
  UndoHistorySheet,
  ViewOptionsSheet,
} from './screens/sheets/FileSheets'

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
          <Stack.Screen name="Read" component={ReadScreen} />
          <Stack.Screen name="Editor" component={EditorScreen} />
          <Stack.Screen name="Search" component={SearchScreen} />
          <Stack.Screen name="Record" component={RecordScreen} />
          <Stack.Screen name="Listen" component={ListenScreen} />
          <Stack.Screen name="ReadThrough" component={ReadThroughScreen} />
          <Stack.Screen name="Station" component={StationSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="Media" component={MediaScreen} />
          <Stack.Screen name="MediaMenu" component={MediaMenuSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="MoveClip" component={MoveClipSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="TrackSheet" component={TrackSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="HiddenTracks" component={HiddenTracksSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="EvenOut" component={EvenOutSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="Library" component={LibraryRoute} />
          <Stack.Screen name="LibFilter" component={LibFilterSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="LibClip" component={LibClipSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="LibRename" component={LibRenameSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="LibPlace" component={LibPlaceSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="LibAsk" component={LibAskSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="LibVoice" component={LibVoiceSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="LibAdd" component={LibAddSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="LibRecord" component={LibRecordSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="LibPicker" component={LibPickerSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="ListenOptions" component={ListenOptionsSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="ListenSpeed" component={ListenSpeedSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="Takes" component={TakesSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="TakeMenu" component={TakeMenuSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="RecordSettings" component={RecordSettingsSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="RecordTrack" component={RecordTrackSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="LineMenu" component={LineMenuSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="Comments" component={CommentsSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="History" component={HistorySheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="OtherBibles" component={OtherBiblesSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="Label" component={LabelSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="Chapters" component={ChaptersSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="ViewOptions" component={ViewOptionsSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="FileMenu" component={FileMenuSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="Export" component={ExportSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="EditorSettings" component={EditorSettingsSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="Connection" component={ConnectionSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="UndoHistory" component={UndoHistorySheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="SelectionMore" component={SelectionMoreSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="ReadingText" component={ReadingTextSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="ConfirmDelete" component={ConfirmDeleteSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="Elsewhere" component={ElsewhereSheet} options={sheet(sheetHeights.short)} />
        </Stack.Navigator>
      </NavigationContainer>
    </AppProvider>
  )
}

/** The Library as a pushed screen (with a back button); the shell's dock tab renders <LibraryScreen inDock />. */
function LibraryRoute() {
  return <LibraryScreen />
}
