'use no memo'
// Area 8, a project's Overview: what needs you first, then four big numbers (each with an (i) that says how it is
// counted), the manager, deadline, Autopilot and the agent's suggestions, the language with its bars, the plan
// (every chapter, tap to open it), and the team. Everything is worked out on the phone from the project as it was
// downloaded, so it shows with no signal. Recording numbers come from the project's takes on this phone (the audio
// store, kept up to date from the server while the project is open); work handed to one person needs assignments.

import { useEffect, useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { useAdmin, useOpenAudio, useSession, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { ROLE_NAME } from '../../data/server'
import type { ProjectStore } from '../../data/store'
import { Icon } from '../../ui/Icon'
import type { IconName } from '../../ui/icons'
import { Avatar, HeaderButton, Pressable, RoundButton } from '../../ui/parts'
import { T } from '../../ui/T'
import { Header, Page, Panel, ProgressBar, Section, tint as tint_ } from '../../ui/frame'
import { Hint } from '../../ui/sheet'
import { SettingRow } from '../../ui/settingRows'
import { openChoice } from '../../ui/choice'
import { day } from '../../ui/format'
import { openPlace } from '../getin/open'
import { agentFor } from '../agent/agentState'
import { displayName } from '../people/PeopleScreen'
import { ToastView } from '../common'

function totals(store: ProjectStore) {
  let total = 0
  let validated = 0
  let translated = 0
  let ai = 0
  for (const f of Object.values(store.project.files))
    for (const c of f.chapterIds) {
      const s = store.chapterStats(c)
      total += s.total
      validated += s.validated
      translated += s.translated
      ai += s.ai
    }
  return { total, validated, translated, ai }
}

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0)

function BigNumber({ value, label, info, audio }: { value: string; label: string; info: string; audio?: boolean }) {
  const p = usePalette()
  const shadows = useShadows()
  const [open, setOpen] = useState(false)
  return (
    <Pressable onPress={() => setOpen((o) => !o)} pressedScale={0.98} style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ flex: 1, paddingVertical: 14, paddingHorizontal: 16, minHeight: 78 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'flex-start' }}>
        <T t="bigNumber" color={audio ? p.plum : p.blue} layout={{ flex: 1 }}>{value}</T>
        <Icon name="info" size={17} color={p.quiet} />
      </View>
      <T t="rowSub" color={p.quiet}>{label}</T>
      {open ? <T t="rowSub" color={p.slate} layout={{ marginTop: 6 }}>{info}</T> : null}
    </Pressable>
  )
}

function ChapterAudioBar({ ids }: { ids: string[] }) {
  const audio = useOpenAudio()
  const r = audio ? audio.stats(ids) : { approved: 0, toCheck: 0 }
  return <ProgressBar audio done={r.approved} waiting={r.toCheck} total={ids.length} />
}

function NeedRow({ icon, tint, title, sub, onPress, first }: { icon: IconName; tint: 'amber' | 'blue' | 'plum' | 'violet'; title: string; sub: string; onPress: () => void; first?: boolean }) {
  const p = usePalette()
  const color = tint === 'amber' ? p.amber : tint === 'plum' ? p.plum : tint === 'violet' ? p.violet : p.blue
  const soft = tint === 'plum' ? p.plumSoft : tint === 'amber' ? tint_(p.amber) : tint === 'violet' ? p.violetSoft : tint_(p.blue)
  return (
    <Pressable onPress={onPress} layout={{ minHeight: 66, paddingVertical: 10, paddingLeft: 14, paddingRight: 12, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      {!first ? <View style={{ background: p.line }} layout={{ position: 'absolute', top: 0, left: 66, right: 0, height: 1 }} /> : null}
      <View style={{ background: soft, cornerRadius: 19 }} layout={{ width: 38, height: 38, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={19} color={color} />
      </View>
      <View layout={{ flex: 1, minWidth: 0 }}>
        <T t="listTitle" color={p.ink} numberOfLines={1}>{title}</T>
        <T t="rowSub" color={p.quiet} numberOfLines={1}>{sub}</T>
      </View>
      <Icon name="chevron-right" size={20} color={p.quiet} />
    </Pressable>
  )
}

export function OverviewScreen() {
  const { projectId } = useParams('Overview')
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const admin = useAdmin()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const summary = session.projectById(projectId)
  const openAudio = useOpenAudio()
  const store = session.project && session.project.project.id === projectId ? session.project : undefined
  const x = admin.project(projectId)
  useEffect(() => {
    void admin.load(projectId)
  }, [admin, projectId])
  const name = x.name ?? summary?.name ?? store?.project.name ?? ''
  const go = (place: { chapterId?: string; fileId?: string }) => void openPlace(nav, session, uiStore, { projectId, ...place })

  if (!store)
    return (
      <Page>
        <Header title="Overview" sub={name} onBack={() => nav.goBack()} />
        <Hint icon="cloud-off">The overview is worked out from the project on this phone. Open the project once to download it.</Hint>
      </Page>
    )

  const t = totals(store)
  const chapters = Object.values(store.project.files).flatMap((f) => f.chapterIds.map((c) => store.project.chapters[c]!).filter(Boolean))
  const waitingCheck = chapters.map((c) => ({ c, s: store.chapterStats(c.id) })).filter((x) => x.s.translated > 0)
  const checkCount = waitingCheck.reduce((n, x) => n + x.s.translated, 0)
  const mine = session.assignments.filter((a) => a.to.projectId === projectId)
  const now = Date.now()
  const proposed = agentFor(store).state.memory.filter((m) => !m.accepted).length
  // Recording numbers: one per verse line, from the take that plays there (data/audio.ts)
  const audio = openAudio
  const verseIds = (chapterId: string) => store.chapterLines(chapterId).filter((l) => l.kind === 'verse').map((l) => l.id)
  const allVerses = chapters.flatMap((c) => verseIds(c.id))
  const rec = audio ? audio.stats(allVerses) : { recorded: 0, approved: 0, toCheck: 0 }
  const hasAudio = summary?.delivers === 'audio' || summary?.delivers === 'both' || rec.recorded > 0
  const deadline = x.settings && 'deadline' in x.settings.settings ? (x.settings.settings.deadline as string | null) : (summary?.deadline ?? null)
  const team = x.members ?? store.project.people.map((m) => ({ userId: m.id, username: m.name, role: m.role, isMe: m.id === store.me.id }))
  const needs: { icon: IconName; tint: 'amber' | 'blue' | 'plum' | 'violet'; title: string; sub: string; onPress: () => void }[] = [
    ...mine.map((a) => {
      const late = a.due && Date.parse(a.due) < now
      return { icon: (late ? 'circle-alert' : a.what === 'record' ? 'mic' : a.what === 'validate' ? 'check-check' : 'pencil') as IconName, tint: (late ? 'amber' : a.what === 'record' ? 'plum' : 'blue') as 'amber' | 'plum' | 'blue', title: late ? `Overdue: ${a.title}` : a.title, sub: `Yours${a.due ? ` · due ${day(Date.parse(a.due))}` : ''}`, onPress: () => void openPlace(nav, session, uiStore, a.to) }
    }),
    ...(checkCount ? [{ icon: 'check-check' as IconName, tint: 'blue' as const, title: `${checkCount} line${checkCount > 1 ? 's' : ''} waiting for a check`, sub: 'Translated, not validated yet', onPress: () => go({ fileId: waitingCheck[0]!.c.fileId, chapterId: waitingCheck[0]!.c.id }) }] : []),
    ...(t.ai ? [{ icon: 'sparkles' as IconName, tint: 'violet' as const, title: `${t.ai} AI draft${t.ai > 1 ? 's' : ''} to check`, sub: 'Keep, change or throw away', onPress: () => nav.navigate('Agent') }] : []),
  ]
  const menu = () =>
    openChoice(
      nav,
      { title: 'Overview', sub: name, options: [{ key: 'people', label: 'People', icon: 'users' }, { key: 'settings', label: 'Project settings', icon: 'settings' }, { key: 'refresh', label: 'Bring in others’ changes', icon: 'refresh-cw' }] },
      (k) => {
        if (k === 'people') nav.navigate('People', { projectId })
        else if (k === 'settings') nav.navigate('ProjectSettings', { projectId })
        else {
          void store.syncNow()
          void admin.load(projectId)
          uiStore.toast(session.canReach ? 'Up to date.' : 'Offline: it checks when you’re back.')
        }
      },
    )

  return (
    <Page>
      <Header title="Overview" sub={name} onBack={() => nav.goBack()} right={<RoundButton icon="ellipsis" onPress={menu} />} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: insets.bottom + 40 }}>
          {needs.length ? (
            <>
              <Section>Needs you</Section>
              <View style={{ background: p.paper, cornerRadius: 24, boxShadow: shadows.card }} layout={{ overflow: 'hidden' }}>
                {needs.map((n, i) => (
                  <NeedRow key={n.title} {...n} first={i === 0} />
                ))}
              </View>
            </>
          ) : (
            <Hint icon="check">Nothing needs you here right now.</Hint>
          )}

          <View layout={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
            <BigNumber value={`${pct(t.validated + t.translated, t.total)}%`} label="Translated" info={`Lines with words a person wrote or kept: ${t.validated + t.translated} of ${t.total}. AI drafts (${t.ai}) don’t count until someone keeps them.`} />
            <BigNumber value={`${pct(t.validated, t.total)}%`} label="Validated" info={`Lines that reached the validations this project asks for: ${t.validated} of ${t.total}.`} />
          </View>
          {hasAudio ? (
            <View layout={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
              <BigNumber audio value={`${pct(rec.recorded, allVerses.length)}%`} label="Recorded" info={`Lines with a take that plays: ${rec.recorded} of ${allVerses.length}. Headings don’t count.`} />
              <BigNumber audio value={`${pct(rec.approved, allVerses.length)}%`} label="Audio approved" info={`Lines whose take has the approvals this project asks for (${audio?.policy.approvalsNeeded ?? 1}): ${rec.approved} of ${allVerses.length}. ${rec.toCheck} more ${rec.toCheck === 1 ? 'waits' : 'wait'} for a check.`} />
            </View>
          ) : null}

          <View style={{ background: p.paper, cornerRadius: 24, boxShadow: shadows.card }} layout={{ overflow: 'hidden', marginTop: 14 }}>
            <SettingRow icon="user" label="Project manager" sub={summary?.managerName ? displayName(summary.managerName) : 'Not chosen'} info={summary?.managerName ? undefined : 'A manager is chosen on a computer.'} />
            <SettingRow icon="calendar" label="Deadline" sub={deadline ? day(Date.parse(deadline)) : 'None'} chevron onPress={() => nav.navigate('ProjectSettings', { projectId })} />
            <SettingRow icon="bot" label="Autopilot" sub={`${admin.setting(projectId, 'autopilotEnabled', false) ? 'On' : 'Off'} · set up on a computer`} info="What the agents may do by themselves is set up on a computer." />
            <SettingRow icon="bot" label="Suggestions for the agent" sub={proposed ? `${proposed} note${proposed > 1 ? 's' : ''} it would like to remember` : 'None waiting'} chevron onPress={() => nav.navigate('Agent')} />
          </View>

          <Section>Languages</Section>
          <View style={{ background: p.paper, cornerRadius: 24, boxShadow: shadows.card }} layout={{ padding: 16, gap: 10 }}>
            <View layout={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
              <Icon name="languages" size={22} color={p.blue} />
              <View layout={{ flex: 1 }}>
                <T t="listTitle" color={p.ink}>{summary?.targetLanguage || store.project.name}</T>
                <T t="rowSub" color={p.quiet}>{`${hasAudio ? 'Text and audio' : 'Text'} · ${team.length} ${team.length === 1 ? 'person' : 'people'} · ${pct(t.validated, t.total)}% validated`}</T>
              </View>
            </View>
            <ProgressBar done={t.validated} waiting={t.translated} total={t.total} />
            {hasAudio ? <ProgressBar audio done={rec.approved} waiting={rec.toCheck} total={allVerses.length} /> : null}
          </View>
          <Hint icon="info">Dark: validated. Pale: translated, not validated yet. Grey: still to do.</Hint>

          <Section>Plan</Section>
          <Panel inset={16}>
            {chapters.map((c) => {
              const s = store.chapterStats(c.id)
              return (
                <Pressable key={c.id} onPress={() => go({ fileId: c.fileId, chapterId: c.id })} layout={{ minHeight: 60, paddingVertical: 10, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <View layout={{ width: 110 }}>
                    <T t="lineSource" color={p.ink} numberOfLines={1}>{c.title}</T>
                    <T t="rowSub" color={p.quiet}>{`${s.total} lines`}</T>
                  </View>
                  <View layout={{ flex: 1, gap: 6 }}>
                    <ProgressBar done={s.validated} waiting={s.translated} total={s.total} />
                    {hasAudio ? <ChapterAudioBar ids={verseIds(c.id)} /> : null}
                  </View>
                  <Icon name="chevron-right" size={20} color={p.quiet} />
                </Pressable>
              )
            })}
          </Panel>

          <Section>Team</Section>
          <Panel inset={60}>
            {team.map((m) => (
              <View key={m.userId} layout={{ minHeight: 58, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Avatar name={m.username} large />
                <View layout={{ flex: 1 }}>
                  <T t="row" color={p.ink}>{`${displayName(m.username)}${m.isMe ? ' (you)' : ''}`}</T>
                  <T t="rowSub" color={p.quiet}>{ROLE_NAME[m.role]}</T>
                </View>
              </View>
            ))}
          </Panel>
          <SettingRow icon="plus" label="Assign work" info="Handing a passage to one person needs the server to keep assignments, which it doesn’t yet. Today work is shared per language, on a computer." locked=" " />
          <View layout={{ height: 8 }} />
          <HeaderButton label="People and access" icon="users" soft onPress={() => nav.navigate('People', { projectId })} />
        </ScrollViewContent>
      </ScrollView>
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}
