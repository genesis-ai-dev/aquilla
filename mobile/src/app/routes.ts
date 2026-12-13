// Every screen and sheet in area 3. Screens are full pages (`card`); sheets are native bottom sheets (`modal`).

import { useNavigation, useRoute } from 'nitro-ui-navigation'
import type { RouteProp } from '@react-navigation/core'
import type { StackNavigationProp } from 'nitro-ui-navigation'

export type Routes = {
  // The frame and getting in (areas 1 and 2)
  Tabs: { tab?: 'home' | 'inbox' | 'you' } | undefined
  SignIn: undefined
  PinLink: { code: string }
  Project: { projectId: string }
  Data: undefined
  Prefs: undefined
  Feedback: undefined
  OrgSheet: undefined
  RecentSheet: undefined
  AssignedSheet: undefined
  HomeFilterSheet: undefined
  ProjectRowMenu: { projectId: string }
  ProjectMenu: { projectId: string }
  FileRowMenu: { projectId: string; fileId: string }
  NoticeMenu: { id: string }
  InboxMenu: undefined
  InvitationsSheet: undefined
  AccountsSheet: undefined
  SignOut: undefined
  AppLanguage: undefined
  Beta: undefined
  Messages: undefined
  Tour: undefined
  // A file (area 3)
  Work: undefined
  Read: undefined
  Editor: { lineId: string; editSource?: boolean }
  Search: { tab?: SearchTab }
  // Sheets
  LineMenu: { lineId: string; half: 'source' | 'target' }
  OtherBibles: { lineId: string }
  Chapters: undefined
  ViewOptions: undefined
  FileMenu: undefined
  FileMore: undefined
  Export: undefined
  EditorSettings: undefined
  Comments: { lineId: string }
  History: { lineId: string }
  UndoHistory: undefined
  SelectionMore: undefined
  Label: { lineId: string }
  ReadingText: undefined
  ConfirmDelete: undefined
  // Area 7: comments and the agent
  CommentsPage: { projectId: string }
  CommentsMenu: { count: number; filters: string; q: string }
  CommentMenu: { lineId: string; commentId: string; isHead: boolean }
  /** inFile: opened from a chapter's view switcher (it shows the switcher); else from the project screen. */
  Agent: { inFile?: boolean } | undefined
  AgentMenu: undefined
  // Area 8: people, settings, overview, preferences
  People: { projectId: string }
  Member: { projectId: string; userId: string }
  AddPeople: { projectId: string }
  NewInvite: { projectId: string }
  InviteLink: { projectId: string; token: string }
  NewPin: { projectId: string }
  PinMade: { projectId: string; token: string }
  ProjectSettings: { projectId: string }
  Import: { projectId: string; fileId?: string }
  ProjectExport: { projectId: string; fileId?: string }
  Overview: { projectId: string }
  Preferences: undefined
  // Area 8: the organization
  Org: { orgId?: string } | undefined
  OrgPeople: { orgId: string }
  OrgPerson: { orgId: string; userId: string }
  OrgInvite: { orgId: string }
  OrgTeams: { orgId: string }
  OrgSettings: { orgId: string }
  TextEdit: import('../ui/choice').TextEditParams
  /** Any "pick one" menu (ui/choice.tsx). */
  Choice: import('../ui/choice').ChoiceParams
  // Audio (areas 4–6): screens
  Record: { lineId: string }
  ReadThrough: { chapterId: string }
  Listen: { lineId: string }
  Station: { takeId: string }
  Media: { chapterId: string }
  // Audio: sheets
  Takes: { lineId: string }
  TakeMenu: { takeId: string }
  RecordSettings: { locked?: boolean }
  RecordTrack: { lineId: string }
  ListenOptions: undefined
  ListenSpeed: undefined
  MediaMenu: { chapterId: string }
  MoveClip: { takeId: string }
  TrackSheet: { chapterId: string; track: string }
  HiddenTracks: { chapterId: string }
  EvenOut: { chapterId: string }
  // Library (area 7): a screen and its sheets
  Library: undefined
  LibFilter: { which: 'kind' | 'placed' }
  LibClip: { id: string }
  LibRename: { id: string }
  LibPlace: { id: string }
  LibAsk: { id: string; lineId: string }
  LibVoice: { id: string }
  LibAdd: undefined
  LibRecord: undefined
  LibPicker: { lineId: string }
  /** A function that keeps its place here but whose screen another area designs. */
  Elsewhere: { title: string; text: string }
}

export type SearchTab = 'search' | 'passages' | 'replace' | 'bible'

export type Nav = StackNavigationProp<Routes>

export function useNav(): Nav {
  return useNavigation<Nav>()
}

/** Sheet heights, as fractions of the screen (Android allows three). */
export const sheetHeights = {
  half: [0.62, 0.95],
  tall: [0.85, 0.95],
  short: [0.5, 0.95],
} as const

/** The current screen's params. */
export function useParams<K extends keyof Routes>(_name: K): Routes[K] {
  return useRoute<RouteProp<Routes, K>>().params as Routes[K]
}
