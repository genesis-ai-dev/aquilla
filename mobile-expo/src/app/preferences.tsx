'use no memo'
// Preferences: yours, on every device. Look (theme, font, text size, app language), Working, Recording, Timeline,
// Notifications, Data (Data saver on the phone's real network, what's kept on this phone), Updates, and for admin
// accounts the server. Recording and timeline choices are the website's own (GET/PATCH /api/v2/auth/me/preferences
// through state/admin.ts), so they follow you to the computer; they save on the phone first.
// Meeting Dec 14: one short line per setting at most, no info buttons; Theme is a pick-one card; Data saver is a real
// switch; "Use phone's font"; the dev-server switch for admins only, also in production builds.

import { Stack } from 'expo-router'
import { Button } from 'heroui-native'
import { AArrowUp, ALargeSmall, AudioLines, Bell, Brain, Crosshair, Film, Gauge, Globe, HardDrive, Languages, ListChecks, Magnet, Mail, Mic, RefreshCw, Server, ShieldCheck, Smartphone, Timer, Volume2, WifiOff } from 'lucide-react-native'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { BottomSheetRef } from 'heroui-native'
import { Text, View } from 'react-native'
import { Group, GroupLabel, Hint, Row, SwitchRow } from '../components/rows'
import { Sheet } from '../components/Sheet'
import { bytes, plural, RadioCard, SearchBox, SettingsPage, Stepper, useChoice } from '../components/settings/parts'
import { notify } from '../components/toast'
import { useAppUpdate } from '../components/UpdateBanner'
import { isPlatformAdmin } from '../data/adminAccount'
import { dataSaverRow, setDataSaver } from '../data/dataSaver'
import { transportWord, useNetworkState } from '../platform/network'
import { useAdmin, useDataSaver, useSession } from '../state/app'
import { serverIdOf, setNextServer } from '../state/serverChoice'
import { setAdminServerChoice } from '../platform/testBuild'
import { SERVERS } from '../state/session'

const COUNTDOWN = [
  { key: 'off', label: 'None' },
  { key: 'fast', label: '1 second' },
  { key: 'normal', label: '3 seconds' },
  { key: 'slow', label: '5 seconds' },
]
const LANGUAGES = ['English', 'Español', 'Français', 'Português', 'Bahasa Indonesia', 'العربية']

export default function Preferences() {
  const session = useSession()
  const admin = useAdmin()
  const choice = useChoice()
  const kept = useRef<BottomSheetRef>(null)
  const net = useNetworkState()
  const update = useAppUpdate()
  const [q, setQ] = useState('')
  const [isAdmin, setAdmin] = useState(false)
  const prefs = session.prefs
  const saver = useDataSaver(prefs.saveMobileData)
  const saverRow = dataSaverRow(saver)
  useEffect(() => {
    void admin.loadPrefs()
  }, [admin])
  useEffect(() => {
    let live = true
    void isPlatformAdmin(session.session).then((yes) => live && setAdmin(yes))
    return () => {
      live = false
    }
  }, [session.session])

  const pref = <T,>(key: string, fallback: T) => admin.pref<T>(key, fallback)
  const setPref = (key: string, value: unknown) => admin.setPref(key, value)
  const setSize = (pct: number) => {
    const v = Math.round(pct) / 100
    session.setPrefs({ textSize: v })
    session.project?.updateSettings({ textScale: v })
  }
  const keptBytes = Object.values(session.kept).reduce((n, k) => n + k.bytes, 0)
  const serverId = serverIdOf(session.session?.server)
  const pickServer = () =>
    choice.open(
      { title: 'Server', sub: 'Switching signs you out, then you sign in there', value: serverId, options: SERVERS.map((s) => ({ key: s.id, label: s.label, sub: s.identity })) },
      (k) => {
        if (k === serverId) return
        setNextServer(k as (typeof SERVERS)[number]['id'])
        // kept, so Sign in shows the picker for this admin on any build
        setAdminServerChoice(k as (typeof SERVERS)[number]['id'])
        void session.signOut()
      },
    )

  // Every row with the words a search matches on
  const groups: { name: string; rows: [string, ReactElement][] }[] = [
    {
      name: 'Look',
      rows: [
        ['Text size', <Row key="size" icon={AArrowUp} title="Text size" trailing={<Stepper value={Math.round(prefs.textSize * 100)} min={80} max={150} step={10} format={(v) => `${v}%`} onChange={setSize} />} />],
        ["Use phone's font", <SwitchRow key="font" icon={ALargeSmall} title="Use phone’s font" sub="Instead of Aquilla’s" value={!!prefs.systemFont} onChange={(v) => session.setPrefs({ systemFont: v })} />],
        ['App language', <Row key="lang" icon={Globe} title="App language" right="English" next onPress={() => choice.open({ title: 'App language', sub: 'The app’s words, not your project', value: 'English', options: LANGUAGES.map((l) => ({ key: l, label: l })) }, (k) => k !== 'English' && notify('The phone app is in English for now; the website has the others.'))} />],
      ],
    },
    {
      name: 'Working',
      rows: [['Ask before AI rewrites', <SwitchRow key="ai" icon={ShieldCheck} title="Ask before AI rewrites" sub="Never replaces your words unasked" value={pref('phone.askBeforeAiRewrite', true)} onChange={(v) => setPref('phone.askBeforeAiRewrite', v)} />]],
    },
    {
      name: 'Recording',
      rows: [
        ['Countdown before recording', <Row key="cd" icon={Timer} title="Countdown" right={COUNTDOWN.find((c) => c.key === pref('recorder.countdown', 'normal'))?.label} next onPress={() => choice.open({ title: 'Countdown before recording', value: pref('recorder.countdown', 'normal'), options: COUNTDOWN }, (k) => setPref('recorder.countdown', k))} />],
        ['Beep on each count', <SwitchRow key="beep" icon={Bell} title="Beep on each count" sub="Silent when the phone is" value={pref('recorder.countdownBeep', true)} onChange={(v) => setPref('recorder.countdownBeep', v)} />],
        ['Next line after keeping', <SwitchRow key="next" icon={ListChecks} title="Next line after keeping" value={pref('recorder.moveOnAfterSaving.v2', false)} onChange={(v) => setPref('recorder.moveOnAfterSaving.v2', v)} />],
        ['Keep the takes list open', <SwitchRow key="takes" icon={AudioLines} title="Keep the takes list open" value={pref('recorder.keepTakesDrawerOpen', true)} onChange={(v) => setPref('recorder.keepTakesDrawerOpen', v)} />],
        ['Recording quality', <Row key="q" icon={Mic} title="Recording quality" right={pref('recorder.format', 'wav') === 'wav' ? 'Full (WAV)' : 'Smaller files'} next onPress={() => choice.open({ title: 'Recording quality', value: pref('recorder.format', 'wav'), options: [{ key: 'wav', label: 'Full (WAV)', sub: 'Best for publishing' }, { key: 'webm', label: 'Smaller files', sub: 'Uploads faster on weak signal' }] }, (k) => setPref('recorder.format', k))} />],
        ['Film while recording', <SwitchRow key="film" icon={Film} title="Film while recording" sub="Timed lines only" value={!pref('recorder.filmCollapsed', false)} onChange={(v) => setPref('recorder.filmCollapsed', !v)} />],
        ['Film sound while recording', <SwitchRow key="filmsound" icon={Volume2} title="Film sound while recording" sub="Headphones only" value={pref('recorder.filmAudible', false)} onChange={(v) => setPref('recorder.filmAudible', v)} />],
      ],
    },
    {
      name: 'Timeline',
      rows: [
        ['Follow the playhead', <SwitchRow key="follow" icon={Crosshair} title="Follow the playhead" value={pref('timeline.followPlayhead', true)} onChange={(v) => setPref('timeline.followPlayhead', v)} />],
        ['Snap to neighbours', <SwitchRow key="snap" icon={Magnet} title="Snap to neighbours" value={pref('timeline.snap', true)} onChange={(v) => setPref('timeline.snap', v)} />],
      ],
    },
    {
      name: 'Notifications',
      rows: [['Email me about comments', <SwitchRow key="mail" icon={Mail} title="Email me about comments" sub="Replies and @mentions" value={prefs.notifyEmail} onChange={(v) => session.setPrefs({ notifyEmail: v })} />]],
    },
    {
      name: 'Data',
      rows: [
        [
          'Data saver mobile data wifi',
          <SwitchRow
            key="saver"
            icon={Gauge}
            title={saverRow.label}
            // The phone's real connection now (Dec 14 bug: airplane mode + Wi-Fi still said mobile data)
            sub={saver.byPhone ? saverRow.sub : `On ${transportWord(net)} now${saver.holdBack ? ': holding back downloads' : ''}`}
            value={saverRow.value}
            disabledWhy={saverRow.switchDisabled ? 'Your phone’s own Data Saver turns this on.' : undefined}
            onChange={(v) => setDataSaver(session, v)}
          />,
        ],
        ['Use less memory', <SwitchRow key="mem" icon={Brain} title="Use less memory" sub="For older phones" value={prefs.lowMemory} onChange={(v) => session.setPrefs({ lowMemory: v })} />],
        ['Kept on this phone space used', <Row key="kept" icon={HardDrive} title="Kept on this phone" right={`${plural(Object.keys(session.kept).length, 'project', 'projects')} · ${bytes(keptBytes)}`} next onPress={() => void kept.current?.present()} />],
        ...(session.pretendAllowed ? [['Pretend there is no signal', <SwitchRow key="pretend" icon={WifiOff} title="Pretend there is no signal" sub="To try working offline" value={session.pretendOffline} onChange={(v) => session.setPretendOffline(v)} />] as [string, ReactElement]] : []),
      ],
    },
    {
      name: 'Updates',
      rows: [
        [
          'Updates check version',
          <Row
            key="upd"
            icon={RefreshCw}
            title={update.isAvailable ? 'Update available' : 'Check for updates'}
            sub={update.line}
            trailing={update.isAvailable ? <Button size="sm" isDisabled={update.isBusy} onPress={update.update}>Update</Button> : undefined}
            onPress={update.isAvailable ? update.update : update.check}
          />,
        ],
      ],
    },
    ...(isAdmin
      ? [{ name: 'Admin', rows: [['Server dev', <Row key="server" icon={Server} title="Server" sub="Admin accounts only" right={session.server.label} next onPress={pickServer} />]] as [string, ReactElement][] }]
      : []),
  ]
  const words = q.trim().toLowerCase()
  const shown = groups.map((g) => ({ ...g, rows: g.rows.filter(([label]) => !words || label.toLowerCase().includes(words) || g.name.toLowerCase().includes(words)) })).filter((g) => g.rows.length)

  return (
    <SettingsPage>
      <Stack.Screen options={{ headerShown: true, title: 'Preferences' }} />
      <SearchBox value={q} onChange={setQ} placeholder="Find a preference" />
      {!words ? (
        <View className="gap-1.5">
          <GroupLabel>Theme</GroupLabel>
          <ThemeChoice />
        </View>
      ) : null}
      {shown.map((g) => (
        <Group key={g.name} label={g.name}>
          {g.rows.map(([, row]) => row)}
        </Group>
      ))}
      {!shown.length ? <Hint>No preference matches.</Hint> : null}
      <Hint>{session.isSignedIn ? 'Recording and timeline choices follow you to the computer.' : 'Sign in and these follow you to every device.'}</Hint>
      {choice.sheet}
      <KeptSheet sheetRef={kept} />
    </SettingsPage>
  )
}

/** Theme: follows the phone unless overridden. A checkmark on the chosen row (q296). */
function ThemeChoice() {
  const session = useSession()
  return (
    <RadioCard
      value={session.prefs.theme}
      options={[
        { key: 'system', label: 'Follow the phone', sub: 'Light or dark as the phone is' },
        { key: 'light', label: 'Light' },
        { key: 'dark', label: 'Dark' },
      ]}
      onChange={(k) => session.setPrefs({ theme: k })}
    />
  )
}

/** The projects kept on this phone, each with Remove (refused while changes still wait to send). */
function KeptSheet({ sheetRef }: { sheetRef: React.RefObject<BottomSheetRef | null> }) {
  const session = useSession()
  const kept = Object.entries(session.kept)
  return (
    <Sheet sheetRef={sheetRef} title="Kept on this phone" sub={session.server.label}>
      <Group>
        {kept.map(([id, k]) => (
          <Row
            key={id}
            icon={Smartphone}
            title={session.projectById(id)?.name ?? id}
            sub={bytes(k.bytes)}
            trailing={
              <Button
                size="sm"
                variant="danger-soft"
                onPress={() => {
                  const r = session.removeKept(id)
                  notify(r.ok ? 'Removed from this phone.' : (r.reason ?? ''))
                }}
              >
                Remove
              </Button>
            }
          />
        ))}
      </Group>
      {kept.length === 0 ? <Text className="px-1 font-sans text-sm leading-5 text-muted">Nothing yet. A project is kept here once you open it.</Text> : null}
      <Hint icon={Languages}>Kept projects open and save with no signal.</Hint>
    </Sheet>
  )
}
