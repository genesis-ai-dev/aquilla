// Aquilla on the phone. Signed out, the app starts at Sign in; signed in, at the tabs (Home, Inbox, You). A project
// pushes over the tabs and a file over the project, so ‹ walks back up. Screens are full pages; menus are native
// bottom sheets.

import { useState } from 'react'
import { NavigationContainer, createStackNavigator } from 'nitro-ui-navigation'
import { AppProvider, createApp } from './app/state'
import { TabsScreen } from './screens/frame/TabsScreen'
import { SignInScreen, PinLinkScreen } from './screens/getin/SignInScreen'
import { ProjectScreen, ProjectMenu, FileRowMenu } from './screens/project/ProjectScreen'
import {
  AccountsSheet,
  AppLanguageSheet,
  AssignedSheet,
  BetaSheet,
  DataSheet,
  FeedbackSheet,
  HomeFilterSheet,
  InboxMenu,
  InvitationsSheet,
  MessagesSheet,
  NoticeMenu,
  OrgSheet,
  ProjectRowMenu,
  RecentSheet,
  SignOutSheet,
  TourSheet,
} from './screens/frame/FrameSheets'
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
import { CommentMenuSheet, CommentsMenuSheet, CommentsScreen } from './screens/comments/CommentsScreen'
import { ChoiceSheet, TextEditSheet } from './ui/choice'
import { PreferencesScreen } from './screens/settings/PreferencesScreen'
import { OverviewScreen } from './screens/overview/OverviewScreen'
import { ImportScreen } from './screens/io/ImportScreen'
import { ExportScreen } from './screens/io/ExportScreen'
import { ProjectSettingsScreen } from './screens/settings/ProjectSettingsScreen'
import { OrgInviteSheet, OrgPeopleScreen, OrgPersonSheet, OrgScreen, OrgSettingsScreen, OrgTeamsSheet } from './screens/org/OrgScreens'
import { AddPeopleSheet, InviteLinkSheet, MemberSheet, NewInviteSheet, NewPinSheet, PeopleScreen, PinMadeSheet } from './screens/people/PeopleScreen'
import { AgentMenuSheet, AgentScreen } from './screens/agent/AgentScreen'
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
  const [app] = useState(createApp)
  return (
    <AppProvider app={app}>
      <NavigationContainer>
        <Stack.Navigator screenOptions={{ headerShown: false }} initialRouteName={app.session.isSignedIn ? 'Tabs' : 'SignIn'}>
          <Stack.Screen name="Tabs" component={TabsScreen} />
          <Stack.Screen name="SignIn" component={SignInScreen} />
          <Stack.Screen name="PinLink" component={PinLinkScreen} />
          <Stack.Screen name="Project" component={ProjectScreen} />
          <Stack.Screen name="Data" component={DataSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="Prefs" component={PreferencesScreen} />
          <Stack.Screen name="Feedback" component={FeedbackSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="OrgSheet" component={OrgSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="RecentSheet" component={RecentSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="AssignedSheet" component={AssignedSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="HomeFilterSheet" component={HomeFilterSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="ProjectRowMenu" component={ProjectRowMenu} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="ProjectMenu" component={ProjectMenu} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="FileRowMenu" component={FileRowMenu} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="NoticeMenu" component={NoticeMenu} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="InboxMenu" component={InboxMenu} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="InvitationsSheet" component={InvitationsSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="AccountsSheet" component={AccountsSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="SignOut" component={SignOutSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="AppLanguage" component={AppLanguageSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="Beta" component={BetaSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="Messages" component={MessagesSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="Tour" component={TourSheet} options={sheet(sheetHeights.half)} />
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
          <Stack.Screen name="CommentsPage" component={CommentsScreen} />
          <Stack.Screen name="CommentsMenu" component={CommentsMenuSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="CommentMenu" component={CommentMenuSheet} options={sheet(sheetHeights.short)} />
          <Stack.Screen name="Agent" component={AgentScreen} />
          <Stack.Screen name="AgentMenu" component={AgentMenuSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="People" component={PeopleScreen} />
          <Stack.Screen name="Member" component={MemberSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="AddPeople" component={AddPeopleSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="NewInvite" component={NewInviteSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="InviteLink" component={InviteLinkSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="NewPin" component={NewPinSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="PinMade" component={PinMadeSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="ProjectSettings" component={ProjectSettingsScreen} />
          <Stack.Screen name="Overview" component={OverviewScreen} />
          <Stack.Screen name="Import" component={ImportScreen} />
          <Stack.Screen name="ProjectExport" component={ExportScreen} />
          <Stack.Screen name="TextEdit" component={TextEditSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="Choice" component={ChoiceSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="Org" component={OrgScreen} />
          <Stack.Screen name="OrgPeople" component={OrgPeopleScreen} />
          <Stack.Screen name="OrgPerson" component={OrgPersonSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="OrgInvite" component={OrgInviteSheet} options={sheet(sheetHeights.tall)} />
          <Stack.Screen name="OrgTeams" component={OrgTeamsSheet} options={sheet(sheetHeights.half)} />
          <Stack.Screen name="OrgSettings" component={OrgSettingsScreen} />
        </Stack.Navigator>
      </NavigationContainer>
    </AppProvider>
  )
}

/** The Library as a pushed screen (with a back button); the shell's dock tab renders <LibraryScreen inDock />. */
function LibraryRoute() {
  return <LibraryScreen />
}
