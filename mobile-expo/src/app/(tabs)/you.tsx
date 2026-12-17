'use no memo'
// You: who is signed in and where. Tapping the account opens the account sheet (meeting Dec 14: Log out lives with
// the account, not as a button of its own), with a "Log out?" step inside it. Then Preferences (with a dot when an
// update is ready), Data saver as a real switch, the organization (its page and settings, switching), help, and
// Testing (the bottom-sheet comparison and the example messages).

import Constants from 'expo-constants'
import { useRouter } from 'expo-router'
import { Button, Card, type BottomSheetRef } from 'heroui-native'
import { BookOpen, Building, ChevronRight, CircleUser, Compass, Gauge, Info, Layers, LifeBuoy, LogOut, Mail, MessageCircleQuestionMark, MessageSquare, Repeat, Settings, TriangleAlert, UserPlus, Users, WifiOff } from 'lucide-react-native'
import { useRef } from 'react'
import { Linking, Pressable, ScrollView, Text, View } from 'react-native'
import { PersonAvatar } from '../../components/Avatar'
import { Icon } from '../../components/Icon'
import { Group, Hint, Row, SwitchRow } from '../../components/rows'
import { TabPage } from '../../components/Screen'
import { Sheet, useSteps } from '../../components/Sheet'
import { useChoice } from '../../components/settings/parts'
import { notify } from '../../components/toast'
import { useAppUpdate } from '../../components/UpdateBanner'
import { dataSaverRow, setDataSaver } from '../../data/dataSaver'
import { ROLE_NAME } from '../../data/server'
import { useApp, useDataSaver, useSession } from '../../state/app'
import { TEST_BUILD } from '../../platform/testBuild'

const MESSAGES: [string, string][] = [
  ['Session ended. Nothing you typed is lost.', 'Sign in'],
  ['This phone is almost full.', 'Open'],
  ['Offline. Your changes will send later.', ''],
  ['Bringing in other people’s changes…', ''],
  ['The server refused 1 change.', 'Retry'],
  ['You no longer have this project.', 'Remove'],
  ['This project is paused.', ''],
  ['You can read this project, not change it.', ''],
]

export default function You() {
  const session = useSession()
  const { storageKept } = useApp()
  const router = useRouter()
  const choice = useChoice()
  const account = useRef<BottomSheetRef>(null)
  const feedback = useRef<BottomSheetRef>(null)
  const messages = useRef<BottomSheetRef>(null)
  const update = useAppUpdate()
  const saver = useDataSaver(session.prefs.saveMobileData)
  const saverRow = dataSaverRow(saver)
  const me = session.me
  const org = session.org
  const switchOrg = () =>
    choice.open(
      { title: 'Organization', value: org?.id, options: session.orgs.map((o) => ({ key: o.id, label: o.name, sub: `${ROLE_NAME[o.role]}${o.personal ? ' · personal' : ''}` })) },
      (k) => session.setOrg(k),
    )

  return (
    <TabPage title="You">
      <ScrollView contentContainerClassName="gap-4 px-4 pb-10 pt-1">
        {/* The account: tap for the account sheet (switch, server, Log out) */}
        <Pressable accessibilityRole="button" accessibilityLabel="Account" onPress={() => void account.current?.present()}>
          <Card className="flex-row items-center gap-3">
            <PersonAvatar name={me?.name || me?.username || '?'} size="md" />
            <View className="min-w-0 flex-1">
              <Text className="font-sans text-lg font-semibold leading-7 text-foreground" numberOfLines={1}>
                {me?.name ?? ''}
              </Text>
              <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
                {`${me?.email || me?.username || ''}${org ? ` · ${org.name}` : ''}`}
              </Text>
            </View>
            <Icon icon={ChevronRight} />
          </Card>
        </Pressable>

        <Group label="Yours">
          <Row icon={Settings} title="Preferences" sub={update.isAvailable ? 'Update available' : 'Theme, text size, recording'} next onPress={() => router.push('/preferences')} />
          <SwitchRow icon={Gauge} title={saverRow.label} sub={saverRow.sub} value={saverRow.value} disabledWhy={saverRow.switchDisabled ? 'Your phone’s own Data Saver turns this on.' : undefined} onChange={(v) => setDataSaver(session, v)} />
        </Group>

        {org ? (
          <Group label={org.name}>
            <Row icon={Building} title="Organization" sub="Overview, people, settings" next onPress={() => router.push({ pathname: '/org/[orgId]', params: { orgId: org.id } })} />
            {session.orgs.length > 1 ? <Row icon={Repeat} title="Switch organization" right={`${session.orgs.length}`} next onPress={switchOrg} /> : null}
          </Group>
        ) : null}

        <Group label="Help">
          <Row icon={BookOpen} title="Help and guides" onPress={() => void Linking.openURL('https://aquilla.app/help').catch(() => notify('Help opens in the browser.'))} />
          <Row icon={MessageCircleQuestionMark} title="Send feedback" next onPress={() => void feedback.current?.present()} />
          <Row icon={LifeBuoy} title="Contact support" sub="support@aquilla.app" onPress={() => void Linking.openURL('mailto:support@aquilla.app').catch(() => notify('Write to support@aquilla.app from your email app.'))} />
          <Row icon={Compass} title="Take the tour" sub="Coming with the next build" onPress={() => notify('The tour comes with the next build.')} />
          <Row icon={Info} title="Version" right={`${Constants.expoConfig?.version ?? ''} · Beta`} />
        </Group>

        {/* Test builds only (platform/testBuild.ts) */}
        {TEST_BUILD ? (
        <Group label="Testing">
          {session.pretendAllowed ? <SwitchRow icon={WifiOff} title="Pretend to be offline" sub="Work keeps saving on the phone" value={session.pretendOffline} onChange={(v) => session.setPretendOffline(v)} /> : null}
          <Row icon={MessageSquare} title="Show an example message" next onPress={() => void messages.current?.present()} />
          <Row icon={Layers} title="Bottom-sheet comparison" sub="The line ⋯ menu, built three ways" next onPress={() => router.push('/sheet-lab')} />
        </Group>
        ) : null}

        {storageKept ? null : <Hint icon={TriangleAlert}>This phone’s storage didn’t open: nothing is kept after the app closes.</Hint>}
      </ScrollView>

      <AccountSheet sheetRef={account} />
      <Sheet sheetRef={feedback} title="Send feedback" sub="What works, what doesn’t">
        <Group>
          <Row icon={Mail} title="Email the team" sub="feedback@aquilla.app" onPress={() => void Linking.openURL('mailto:feedback@aquilla.app').catch(() => notify('Write to feedback@aquilla.app from your email app.'))} />
          <Row icon={Users} title="Join our Discord" onPress={() => notify('Discord opens in the browser.')} />
        </Group>
      </Sheet>
      <Sheet sheetRef={messages} title="Messages the app can show" sub="Tap one to see it">
        <Group>
          {MESSAGES.map(([t, a]) => (
            <Row
              key={t}
              title={t}
              right={a || undefined}
              onPress={() => {
                void messages.current?.dismiss()
                notify(t, a ? { label: a, run: () => notify('Done.') } : undefined)
              }}
            />
          ))}
        </Group>
      </Sheet>
      {choice.sheet}
    </TabPage>
  )
}

/** The account dropdown: who, where, another account, and Log out (asks first, in a step of the same sheet). */
function AccountSheet({ sheetRef }: { sheetRef: React.RefObject<BottomSheetRef | null> }) {
  const session = useSession()
  const steps = useSteps<'account' | 'logout'>('account')
  const me = session.me
  const waiting = session.project?.waitingCount ?? 0
  const logout = steps.step === 'logout'
  return (
    <Sheet
      sheetRef={sheetRef}
      title={logout ? 'Log out?' : 'Account'}
      sub={logout ? (waiting ? 'Your changes are saved on this phone' : 'You can log back in any time') : 'Signed in on this phone'}
      onBack={logout ? steps.back : undefined}
      onDismissed={() => steps.reset()}
      footer={
        logout ? (
          <>
            <Button variant="secondary" className="flex-1" onPress={steps.back}>
              Cancel
            </Button>
            <Button variant="danger" className="flex-1" onPress={() => void sheetRef.current?.dismiss().then(() => session.signOut())}>
              Log out
            </Button>
          </>
        ) : (
          <Button variant="secondary" className="flex-1 bg-surface shadow-surface" onPress={() => steps.go('logout')}>
            <Icon icon={LogOut} tone="danger" size={18} />
            <Button.Label className="font-semibold text-danger">Log out</Button.Label>
          </Button>
        )
      }
    >
      {logout ? (
        <Hint icon={waiting ? TriangleAlert : undefined}>
          {waiting ? `${waiting} change${waiting === 1 ? ' hasn’t' : 's haven’t'} been sent yet. They send when you log back in on this phone.` : 'Projects kept on this phone stay here for when you log back in.'}
        </Hint>
      ) : (
        <>
          <Group>
            <Row icon={CircleUser} title={me?.name ?? ''} sub={me?.email || me?.username} right="Signed in" />
            <Row icon={UserPlus} title="Add another account" disabledWhy="One account at a time for now: log out, then sign in with the other." />
          </Group>
          <Group label="Sign-in">
            <Row title="Username" right={me?.username} />
            <Row title="Server" right={session.server.label} />
          </Group>
        </>
      )}
    </Sheet>
  )
}
