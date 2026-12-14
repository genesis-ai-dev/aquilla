'use no memo'
// Area 8, Preferences: yours, on every device. Look (theme, text size, app language), Working, Recording and
// Timeline, Notifications and This phone. Recording and timeline choices are the same ones the website keeps
// (GET/PATCH /api/v2/auth/me/preferences, the keys in src/lib/prefs/person-pref-list.ts), so a choice made here
// follows you to the computer. They save on the phone first and go out when there is a connection.

import { useEffect, useState, type ReactNode } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { useAdmin, useDataSaver, useSession, useUi, useUpdates } from '../../app/state'
import { useNav } from '../../app/routes'
import { Header, Page, SearchField } from '../../ui/frame'
import { Pressable, Segmented } from '../../ui/parts'
import { Hint } from '../../ui/sheet'
import { SettingGroup, SettingRow, Stepper } from '../../ui/settingRows'
import { T } from '../../ui/T'
import { Icon } from '../../ui/Icon'
import { ToastView } from '../common'
import { DATA_SAVER_BY_PHONE, DATA_SAVER_SUB, setSaveData } from '../connection'
import { appVersionName, openPhoneDataSettings } from '../../native/phone'
import type { UpdateStore } from '../../data/selfUpdate'
import { plural } from '../../ui/format'

/** The recorder's countdown, as the website stores it (off, fast, normal, slow). */
const COUNTDOWN: { key: string; label: string }[] = [
  { key: 'off', label: 'None' },
  { key: 'fast', label: '1 s' },
  { key: 'normal', label: '3 s' },
  { key: 'slow', label: '5 s' },
]

export function PreferencesScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const admin = useAdmin()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const [q, setQ] = useState('')
  const prefs = session.prefs
  const saver = useDataSaver(prefs.saveMobileData)
  const updates = useUpdates()
  const keptBytes = Object.values(session.kept).reduce((n, k) => n + k.bytes, 0)
  const spaceUsed = keptBytes < 1e6 ? `${Math.max(1, Math.round(keptBytes / 1e3))} KB` : `${(keptBytes / 1e6).toFixed(1)} MB`
  useEffect(() => {
    void admin.loadPrefs()
  }, [admin])
  const pref = <T,>(key: string, fallback: T) => admin.pref<T>(key, fallback)
  const setPref = (key: string, value: unknown) => admin.setPref(key, value)
  const setSize = (pct: number) => {
    const v = Math.round(pct) / 100
    session.setPrefs({ textSize: v })
    session.project?.updateSettings({ textScale: v })
  }

  const groups: { name: string; rows: { label: string; row: ReactNode }[] }[] = [
    {
      name: 'Look',
      rows: [
        {
          label: 'Theme',
          row: (
            <SettingRow icon="palette" label="Theme">
              <Segmented options={[{ key: 'system', label: 'Follow the phone', flex: 1.6 }, { key: 'light', label: 'Light' }, { key: 'dark', label: 'Dark' }]} value={prefs.theme} onChange={(k) => session.setPrefs({ theme: k })} />
            </SettingRow>
          ),
        },
        {
          label: 'Text size',
          row: (
            <SettingRow icon="a-arrow-up" label="Text size" sub="Inside a file, Aa changes it too">
              <Stepper value={Math.round(prefs.textSize * 100)} min={80} max={150} format={(v) => `${v}%`} step={10} onChange={setSize} />
            </SettingRow>
          ),
        },
        { label: 'App language', row: <SettingRow icon="globe" label="App language" sub="English" chevron onPress={() => nav.navigate('AppLanguage')} /> },
      ],
    },
    {
      name: 'Working',
      rows: [
        { label: 'Ask before AI rewrites', row: <SettingRow icon="shield-check" label="Ask before AI rewrites" info="The AI never replaces words a person wrote without asking you first." value={pref('phone.askBeforeAiRewrite', true)} onChange={(v) => setPref('phone.askBeforeAiRewrite', v)} /> },
        { label: 'About me, for the AI', row: <SettingRow icon="user-cog" label="About me, for the AI" sub="Answer language, background" info="What the AI knows about you is written on a computer, in your profile." computer /> },
      ],
    },
    {
      name: 'Recording',
      rows: [
        {
          label: 'Countdown before recording',
          row: (
            <SettingRow icon="mic" iconColor={p.plum} label="Countdown before recording">
              <Segmented options={COUNTDOWN} value={pref('recorder.countdown', 'normal')} onChange={(k) => setPref('recorder.countdown', k)} />
            </SettingRow>
          ),
        },
        { label: 'Beep on each count', row: <SettingRow icon="bell" label="Beep on each count" sub="Silent when the phone is" value={pref('recorder.countdownBeep', true)} onChange={(v) => setPref('recorder.countdownBeep', v)} /> },
        { label: 'Next line after keeping', row: <SettingRow icon="list-checks" label="Next line after keeping" value={pref('recorder.moveOnAfterSaving.v2', false)} onChange={(v) => setPref('recorder.moveOnAfterSaving.v2', v)} /> },
        { label: 'Keep the takes list open', row: <SettingRow icon="audio-lines" iconColor={p.plum} label="Keep the takes list open" sub="Under the recorder" value={pref('recorder.keepTakesDrawerOpen', true)} onChange={(v) => setPref('recorder.keepTakesDrawerOpen', v)} /> },
        {
          label: 'Recording quality',
          row: (
            <SettingRow icon="audio-lines" iconColor={p.plum} label="Recording quality">
              <Segmented options={[{ key: 'wav', label: 'Full (WAV)' }, { key: 'webm', label: 'Smaller files' }]} value={pref('recorder.format', 'wav')} onChange={(k) => setPref('recorder.format', k)} />
            </SettingRow>
          ),
        },
        { label: 'Film while recording', row: <SettingRow icon="film" label="Film while recording" sub="Timed lines only" value={!pref('recorder.filmCollapsed', false)} onChange={(v) => setPref('recorder.filmCollapsed', !v)} /> },
        { label: 'Film sound while recording', row: <SettingRow icon="volume-2" label="Film sound while recording" sub="Headphones only" value={pref('recorder.filmAudible', false)} onChange={(v) => setPref('recorder.filmAudible', v)} /> },
      ],
    },
    {
      name: 'Timeline',
      rows: [
        { label: 'Follow the playhead', row: <SettingRow icon="crosshair" label="Follow the playhead" sub="The view moves with what plays" value={pref('timeline.followPlayhead', true)} onChange={(v) => setPref('timeline.followPlayhead', v)} /> },
        { label: 'Snap to neighbours', row: <SettingRow icon="magnet" label="Snap to neighbours" sub="Edges stick to nearby edges" value={pref('timeline.snap', true)} onChange={(v) => setPref('timeline.snap', v)} /> },
      ],
    },
    {
      name: 'Notifications',
      rows: [{ label: 'Email me about comments', row: <SettingRow icon="mail" label="Email me about comments" sub="Replies and @mentions" value={prefs.notifyEmail} onChange={(v) => session.setPrefs({ notifyEmail: v })} /> }],
    },
    {
      name: 'This phone',
      rows: [
        { label: 'Use less memory', row: <SettingRow icon="brain" label="Use less memory" sub="For older phones: fewer chapters kept ready" value={prefs.lowMemory} onChange={(v) => session.setPrefs({ lowMemory: v })} /> },
      ],
    },
    {
      // Dec 12: Save data, as on the laptop (Preferences → Save data); the Live chip's popup has a shortcut switch
      name: 'Save data',
      rows: [
        {
          label: 'Data saver',
          row: (
            // On a metered network the phone's own Data Saver turns it on: shown on and greyed, with the reason and a
            // way to the phone's Unrestricted data page
            <SettingRow icon="wifi" label="Data saver" sub={DATA_SAVER_SUB} value={saver.on} onChange={saver.byPhone ? () => {} : (v) => setSaveData(session, v)} switchDisabled={saver.byPhone}>
              {saver.byPhone ? (
                <View>
                  <T t="rowSub" color={p.ink}>{DATA_SAVER_BY_PHONE}</T>
                  <Pressable onPress={() => openPhoneDataSettings() || uiStore.toast('The phone\u2019s settings couldn\u2019t open.')} layout={{ paddingVertical: 6 }}>
                    <T t="rowSub" color={p.blue}>Open phone settings</T>
                  </Pressable>
                </View>
              ) : null}
            </SettingRow>
          ),
        },
        { label: 'Space used by Aquilla', row: <SettingRow icon="smartphone" label="Space used by Aquilla" right={spaceUsed} /> },
        { label: 'Kept on this phone', row: <SettingRow icon="hard-drive" label="Kept on this phone" sub={plural(Object.keys(session.kept).length, 'project', 'projects')} chevron onPress={() => nav.navigate('Data')} /> },
        { label: 'Pretend there is no signal', row: <SettingRow icon="wifi-off" label="Pretend there is no signal" sub="To try working offline" value={session.pretendOffline} onChange={(v) => session.setPretendOffline(v)} /> },
      ],
    },
  ]
  const words = q.trim().toLowerCase()
  const shown = groups.map((g) => ({ ...g, rows: g.rows.filter((r) => !words || r.label.toLowerCase().includes(words) || g.name.toLowerCase().includes(words)) })).filter((g) => g.rows.length)
  return (
    <Page>
      <Header title="Preferences" sub="Yours, on every device" onBack={() => nav.goBack()} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingTop: 4, paddingBottom: insets.bottom + 40 }}>
          <View layout={{ paddingHorizontal: 12 }}>
            <SearchField value={q} onChange={setQ} placeholder="Find a preference" />
          </View>
          {updates.isEnabled && !words ? <UpdateRows updates={updates} /> : null}
          {shown.map((g) => (
            <View key={g.name}>
              <T t="section" color={p.quiet} layout={{ marginTop: 14, marginBottom: 8, marginHorizontal: 22 }}>{g.name}</T>
              <SettingGroup>{g.rows.map((r) => <View key={r.label}>{r.row}</View>)}</SettingGroup>
            </View>
          ))}
          {!shown.length ? <Hint icon="search">No preference matches.</Hint> : null}
          <Hint icon="info">{session.isSignedIn ? 'Recording and timeline choices follow you to the computer. This phone’s section stays on this phone.' : 'Sign in and these follow you to every device.'}</Hint>
        </ScrollViewContent>
      </ScrollView>
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}

/**
 * Test builds only (data/selfUpdate.ts): "Update available" with Update and a progress bar, and "Check for updates".
 * Nothing downloads until Update is tapped; a failure says what happened and offers to try again.
 */
function UpdateRows({ updates }: { updates: UpdateStore }) {
  const p = usePalette()
  const s = updates.get()
  const mb = (bytes: number) => (bytes > 0 ? ` · ${(bytes / 1024 / 1024).toFixed(0)} MB` : '')
  const button = (label: string, onPress: () => void) => (
    <Pressable onPress={onPress} style={{ background: p.blue, cornerRadius: 12 }} layout={{ height: 40, paddingHorizontal: 16, justifyContent: 'center', flexShrink: 0 }}>
      <T t="bodyStrong" color="#FFFFFF">{label}</T>
    </Pressable>
  )
  let top: ReactNode = null
  if (s.kind === 'available' || s.kind === 'downloading' || s.kind === 'ready' || (s.kind === 'failed' && s.latest)) {
    const latest = s.latest!
    const sub =
      s.kind === 'downloading'
        ? s.progress > 0
          ? `Downloading… ${Math.round(s.progress * 100)}%`
          : 'Downloading…'
        : s.kind === 'ready'
          ? s.waitingForPermission
            ? 'Allow installs from Aquilla in the page that opened, then come back.'
            : 'Downloaded. Android\u2019s installer opens to finish.'
          : s.kind === 'failed'
            ? s.message
            : `Build ${latest.versionName}${mb(latest.sizeBytes)}${latest.notes ? ` · ${latest.notes}` : ''}`
    top = (
      <View layout={{ paddingVertical: 12, paddingHorizontal: 16, gap: 10 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <Icon name="download" size={22} color={p.blue} />
          <View layout={{ flex: 1, minWidth: 0 }}>
            <T t="row" color={p.ink}>Update available</T>
            <T t="rowSub" color={s.kind === 'failed' ? p.red : p.quiet} layout={{ marginTop: 2 }}>{sub}</T>
          </View>
          {s.kind === 'available' ? button('Update', () => void updates.update()) : null}
          {s.kind === 'failed' ? button('Try again', () => void updates.update()) : null}
          {s.kind === 'ready' ? button('Install', () => updates.install()) : null}
        </View>
        {s.kind === 'downloading' ? (
          <View style={{ background: p.track, cornerRadius: 3 }} layout={{ height: 6, overflow: 'hidden' }}>
            <View style={{ background: p.blue, cornerRadius: 3 }} layout={{ height: 6, width: `${Math.round(Math.max(0.02, s.progress) * 100)}%` }} />
          </View>
        ) : null}
      </View>
    )
  }
  const version = appVersionName()
  const checkSub =
    s.kind === 'checking' ? 'Checking…' : s.kind === 'current' ? `Up to date${version ? ` (build ${version})` : ''}` : s.kind === 'failed' && !s.latest ? s.message : version ? `This is build ${version}` : 'Checks this build’s download page'
  return (
    <View>
      <T t="section" color={p.quiet} layout={{ marginTop: 14, marginBottom: 8, marginHorizontal: 22 }}>Updates</T>
      <SettingGroup>
        {top}
        <SettingRow icon="refresh-cw" label="Check for updates" sub={checkSub} onPress={() => void updates.check()} />
      </SettingGroup>
    </View>
  )
}
