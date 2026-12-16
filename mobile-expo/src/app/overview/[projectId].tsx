'use no memo'
// A project's Overview (as the NitroUI app's OverviewScreen): what needs you first, then the big numbers (each opens
// how it is counted in place), the manager, deadline, Autopilot and the agent's suggestions, the language with its
// bars, the plan (every chapter, tap to open it), and the team. Worked out on the phone from the project as it was
// downloaded, so it shows with no signal. Recording numbers come from the open project's takes (the audio store).
// The ⋯ (a bottom sheet): People, Project settings, Bring in others' changes.

import { PersonAvatar } from '../../components/Avatar'
import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, Card, type BottomSheetRef } from 'heroui-native'
import { Bot, Calendar, Check, CheckCheck, ChevronRight, CircleAlert, CloudOff, Ellipsis, Info, Languages, Mic, Pencil, Plus, RefreshCw, Settings, Sparkles, User, Users, type LucideIcon } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { agentFor } from '../../state/agentState'
import { Icon } from '../../components/Icon'
import { ProgressBar } from '../../components/ProgressBar'
import { Group, GroupLabel, Hint, Row } from '../../components/rows'
import { Sheet } from '../../components/Sheet'
import { notify } from '../../components/toast'
import { atLeast, ROLE_NAME, type Place } from '../../data/server'
import { AssignSheet } from '../../components/manage/AssignSheet'
import { useChoice } from '../../components/settings/parts'
import type { ProjectStore } from '../../data/store'
import { lineState, type Chapter, type Role } from '../../data/types'
import { useAdmin, useApp, useSession } from '../../state/app'
import { plural } from '../../data/words'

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
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
/** "bea" → "Bea"; a full name stays as written. */
export function displayName(name: string) {
  return name === name.toLowerCase() ? name.charAt(0).toUpperCase() + name.slice(1) : name
}

type Need = { icon: LucideIcon; tone: 'warning' | 'accent' | 'success'; title: string; sub: string; onPress: () => void }
type Item = { kind: 'needs' } | { kind: 'numbers' } | { kind: 'facts' } | { kind: 'language' } | { kind: 'head'; text: string } | { kind: 'chapter'; c: Chapter } | { kind: 'member'; userId: string; username: string; role: Role; isMe: boolean } | { kind: 'end' }

export default function Overview() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>()
  const session = useSession()
  const admin = useAdmin()
  const { ui } = useApp()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const menu = useRef<BottomSheetRef>(null)
  const assignRef = useRef<BottomSheetRef>(null)
  const choice = useChoice()
  const summary = session.projectById(projectId)
  const maintainer = !!summary && atLeast(summary.role, 'maintainer')
  const lead = !!summary && atLeast(summary.role, 'project_lead')
  /** The project manager (Maintainer and up, the server's rule): anyone in the project; they become at least a Project lead. */
  const pickManager = () => {
    if (!maintainer) return notify(summary?.managerName ? `${displayName(summary.managerName)} manages this project. A Maintainer or Owner changes it.` : 'A Maintainer or Owner chooses the manager.')
    const people = x.members ?? []
    if (!people.length) return notify(session.canReach ? 'Getting the people in this project…' : 'The people show once this phone has been online here.')
    const current = people.find((m) => m.username === summary?.managerName)?.userId ?? 'none'
    choice.open(
      { title: 'Project manager', sub: 'They become at least a Project lead', value: current, options: [...people.map((m) => ({ key: m.userId, label: `${displayName(m.username)}${m.isMe ? ' (you)' : ''}`, sub: ROLE_NAME[m.role] })), { key: 'none', label: 'No manager' }] },
      async (k) => {
        if (k === current) return
        if (!session.canReach) return notify('Choosing the manager needs a connection; nothing was changed.')
        try {
          await session.server.manage.setManager(projectId, k === 'none' ? null : k)
          await session.refresh()
          void admin.load(projectId)
          const who = people.find((m) => m.userId === k)
          notify(who ? `${displayName(who.username)} manages this project now.` : 'This project has no manager now.')
        } catch (e) {
          notify(e instanceof Error ? e.message : 'It didn’t change.')
        }
      },
    )
  }
  const store = session.project && session.project.project.id === projectId ? session.project : undefined
  const x = admin.project(projectId)
  useEffect(() => {
    void admin.load(projectId)
  }, [admin, projectId])
  const name = x.name ?? summary?.name ?? store?.project.name ?? ''

  /** Opens a chapter in the file screen: the project's copy points the file screen at it, then the file opens. */
  const go = (place: Place) => {
    if (!store) return
    let fileId = place.fileId
    let chapterId = place.chapterId
    if (place.lineId) {
      const line = store.line(place.lineId)
      if (line) {
        chapterId = line.chapterId
        fileId = store.chapter(chapterId).fileId
      }
    }
    fileId = fileId ?? Object.keys(store.project.files)[0]
    if (!fileId || !store.project.files[fileId]) return notify('That file isn’t in this project any more.')
    const file = store.project.files[fileId]!
    chapterId = chapterId && store.project.chapters[chapterId] ? chapterId : (file.chapterIds.find((c) => store.chapterLines(c).some((l) => l.kind === 'verse' && lineState(l) !== 'validated')) ?? file.chapterIds[0])
    if (!chapterId) return
    ui.set({ fileId, chapterId, selection: undefined, focus: undefined })
    if (place.lineId) ui.reveal(place.lineId)
    router.push('/file' as never)
  }

  const header = (
    <Stack.Screen
      options={{
        headerShown: true,
        title: 'Overview',
        headerRight: () => (
          <Button variant="ghost" size="sm" isIconOnly accessibilityLabel="Overview menu" onPress={() => void menu.current?.present()}>
            <Icon icon={Ellipsis} tone="foreground" />
          </Button>
        ),
      }}
    />
  )

  const sheet = (
    <Sheet sheetRef={menu} title="Overview" sub={name}>
      <Group>
        <Row icon={Users} title="People" next onPress={() => { void menu.current?.dismiss(); router.push({ pathname: '/project-settings/[projectId]', params: { projectId } } as never) }} />
        <Row icon={Settings} title="Project settings" next onPress={() => { void menu.current?.dismiss(); router.push({ pathname: '/project-settings/[projectId]', params: { projectId } } as never) }} />
        <Row
          icon={RefreshCw}
          title="Bring in others’ changes"
          onPress={() => {
            void menu.current?.dismiss()
            void store?.syncNow()
            void admin.load(projectId)
            notify(session.canReach ? 'Up to date.' : 'Offline: it checks when you’re back.')
          }}
        />
      </Group>
    </Sheet>
  )

  if (!store)
    return (
      <View className="flex-1 bg-background px-4 pt-4">
        {header}
        <Text className="pb-2 font-sans text-base font-medium leading-6 text-foreground">{name}</Text>
        <Hint icon={CloudOff}>The overview is worked out from the project on this phone. Open the project once to download it.</Hint>
        {sheet}
      </View>
    )

  const t = totals(store)
  const chapters = Object.values(store.project.files).flatMap((f) => f.chapterIds.map((c) => store.project.chapters[c]!).filter(Boolean))
  const waitingCheck = chapters.map((c) => ({ c, s: store.chapterStats(c.id) })).filter((y) => y.s.translated > 0)
  const checkCount = waitingCheck.reduce((n, y) => n + y.s.translated, 0)
  const mine = session.assignments.filter((a) => a.to.projectId === projectId)
  const now = Date.now()
  const proposed = agentFor(store).state.memory.filter((m) => !m.accepted).length
  const audio = session.audio
  const verseIds = (chapterId: string) => store.chapterLines(chapterId).filter((l) => l.kind === 'verse').map((l) => l.id)
  const allVerses = chapters.flatMap((c) => verseIds(c.id))
  const rec = audio ? audio.stats(allVerses) : { recorded: 0, approved: 0, toCheck: 0 }
  const hasAudio = summary?.delivers === 'audio' || summary?.delivers === 'both' || rec.recorded > 0
  const deadline = x.settings && 'deadline' in x.settings.settings ? (x.settings.settings.deadline as string | null) : (summary?.deadline ?? null)
  const team = x.members ?? store.project.people.map((m) => ({ userId: m.id, username: m.name, role: m.role, isMe: m.id === store.me.id }))
  const needs: Need[] = [
    ...mine.map((a) => {
      const late = !!a.due && Date.parse(a.due) < now
      return { icon: late ? CircleAlert : a.what === 'record' ? Mic : a.what === 'validate' ? CheckCheck : Pencil, tone: late ? ('warning' as const) : ('accent' as const), title: late ? `Overdue: ${a.title}` : a.title, sub: `Yours${a.due ? ` · due ${day(Date.parse(a.due))}` : ''}`, onPress: () => go(a.to) }
    }),
    ...(checkCount ? [{ icon: CheckCheck, tone: 'accent' as const, title: `${plural(checkCount, 'line')} waiting for a check`, sub: 'Translated, not validated yet', onPress: () => go({ projectId, fileId: waitingCheck[0]!.c.fileId, chapterId: waitingCheck[0]!.c.id }) }] : []),
    ...(t.ai ? [{ icon: Sparkles, tone: 'accent' as const, title: `${t.ai} AI draft${t.ai > 1 ? 's' : ''} to check`, sub: 'Keep, change or throw away', onPress: () => router.push({ pathname: '/agent', params: { projectId } } as never) }] : []),
  ]

  const items: Item[] = [
    { kind: 'needs' },
    { kind: 'numbers' },
    { kind: 'facts' },
    { kind: 'head', text: 'Languages' },
    { kind: 'language' },
    { kind: 'head', text: 'Plan' },
    ...chapters.map((c) => ({ kind: 'chapter' as const, c })),
    { kind: 'head', text: 'Team' },
    ...team.map((m) => ({ kind: 'member' as const, userId: m.userId, username: m.username, role: m.role, isMe: !!m.isMe })),
    { kind: 'end' },
  ]

  return (
    <View className="flex-1 bg-background">
      {header}
      <LegendList
        data={items}
        keyExtractor={(it, i) => (it.kind === 'chapter' ? it.c.id : it.kind === 'member' ? it.userId : `${it.kind}${i}`)}
        estimatedItemSize={72}
        extraData={[store.getRevision(), admin.getRev(), session.getRevision()]}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: insets.bottom + 40 }}
        ListHeaderComponent={<Text className="pb-2 font-sans text-sm leading-5 text-muted" numberOfLines={1}>{name}</Text>}
        renderItem={({ item }) => {
          switch (item.kind) {
            case 'needs':
              return needs.length ? (
                <Group label="Needs you">
                  {needs.map((n) => (
                    <Row key={n.title} icon={n.icon} tone={n.tone === 'warning' ? 'danger' : undefined} title={n.title} sub={n.sub} next onPress={n.onPress} />
                  ))}
                </Group>
              ) : (
                <Hint icon={Check}>Nothing needs you here right now.</Hint>
              )
            case 'numbers':
              return (
                <View className="mt-3 gap-2.5">
                  <View className="flex-row gap-2.5">
                    <BigNumber value={`${pct(t.validated + t.translated, t.total)}%`} label="Translated" info={`Lines with words a person wrote or kept: ${t.validated + t.translated} of ${t.total}. AI drafts (${t.ai}) don’t count until someone keeps them.`} />
                    <BigNumber value={`${pct(t.validated, t.total)}%`} label="Validated" info={`Lines that reached the validations this project asks for: ${t.validated} of ${t.total}.`} />
                  </View>
                  {hasAudio ? (
                    <View className="flex-row gap-2.5">
                      <BigNumber audio value={`${pct(rec.recorded, allVerses.length)}%`} label="Recorded" info={`Lines with a take that plays: ${rec.recorded} of ${allVerses.length}. Headings don’t count.`} />
                      <BigNumber audio value={`${pct(rec.approved, allVerses.length)}%`} label="Audio approved" info={`Lines whose take has the approvals this project asks for (${audio?.policy.approvalsNeeded ?? 1}): ${rec.approved} of ${allVerses.length}. ${rec.toCheck} more ${rec.toCheck === 1 ? 'waits' : 'wait'} for a check.`} />
                    </View>
                  ) : null}
                </View>
              )
            case 'facts':
              return (
                <Group className="mt-3">
                  <Row icon={User} title="Project manager" sub={summary?.managerName ? displayName(summary.managerName) : 'Not chosen'} next={maintainer} onPress={pickManager} />
                  <Row icon={Calendar} title="Deadline" sub={deadline ? day(Date.parse(deadline)) : 'None'} next onPress={() => router.push({ pathname: '/project-settings/[projectId]', params: { projectId } } as never)} />
                  <Row icon={Bot} title="Autopilot" sub={`${admin.setting(projectId, 'autopilotEnabled', false) ? 'On' : 'Off'} · set up on a computer`} onPress={() => notify('What the agents may do by themselves is set up on a computer.')} />
                  <Row icon={Bot} title="Suggestions for the agent" sub={proposed ? `${proposed} note${proposed > 1 ? 's' : ''} it would like to remember` : 'None waiting'} next onPress={() => router.push({ pathname: '/agent', params: { projectId } } as never)} />
                </Group>
              )
            case 'language':
              return (
                <View className="gap-1.5">
                  <Card className="gap-2.5">
                    <View className="flex-row items-start gap-3">
                      <Icon icon={Languages} size={22} tone="accent" />
                      <View className="flex-1">
                        <Text className="font-sans text-base font-medium leading-6 text-foreground">{summary?.targetLanguage || store.project.name}</Text>
                        <Text className="font-sans text-sm leading-5 text-muted">{`${hasAudio ? 'Text and audio' : 'Text'} · ${team.length} ${team.length === 1 ? 'person' : 'people'} · ${pct(t.validated, t.total)}% validated`}</Text>
                      </View>
                    </View>
                    <ProgressBar done={t.validated} waiting={t.translated} total={t.total} />
                    {hasAudio ? <ProgressBar audio done={rec.approved} waiting={rec.toCheck} total={allVerses.length} /> : null}
                  </Card>
                  <Hint icon={Info}>Dark: validated. Pale: translated, not validated yet. Grey: still to do.</Hint>
                </View>
              )
            case 'head':
              return <View className="pt-3"><GroupLabel>{item.text}</GroupLabel></View>
            case 'chapter': {
              const s = store.chapterStats(item.c.id)
              const ids = hasAudio ? verseIds(item.c.id) : []
              const r = hasAudio && audio ? audio.stats(ids) : undefined
              return (
                <Pressable onPress={() => go({ projectId, fileId: item.c.fileId, chapterId: item.c.id })} className="mt-1.5 min-h-14 flex-row items-center gap-3 rounded-2xl bg-surface px-4 py-2.5 active:opacity-80" accessibilityRole="button">
                  <View className="w-28">
                    <Text className="font-sans text-base leading-6 text-foreground" numberOfLines={1}>{item.c.title}</Text>
                    <Text className="font-sans text-sm leading-5 text-muted">{plural(s.total, 'line')}</Text>
                  </View>
                  <View className="flex-1 gap-1.5">
                    <ProgressBar done={s.validated} waiting={s.translated} total={s.total} />
                    {r ? <ProgressBar audio done={r.approved} waiting={r.toCheck} total={ids.length} /> : null}
                  </View>
                  <Icon icon={ChevronRight} />
                </Pressable>
              )
            }
            case 'member':
              return (
                <View className="mt-1.5 min-h-14 flex-row items-center gap-3 rounded-2xl bg-surface px-4 py-2">
                  <PersonAvatar name={displayName(item.username)} />
                  <View className="flex-1">
                    <Text className="font-sans text-base leading-6 text-foreground">{`${displayName(item.username)}${item.isMe ? ' (you)' : ''}`}</Text>
                    <Text className="font-sans text-sm leading-5 text-muted">{ROLE_NAME[item.role]}</Text>
                  </View>
                </View>
              )
            case 'end':
              return (
                <View className="mt-3 gap-3">
                  <Group>
                    <Row icon={Plus} title="Assign work" sub="A file or chapters, to one person" next={lead} disabledWhy={lead ? undefined : 'Project leads and up hand out work.'} onPress={() => void assignRef.current?.present()} />
                  </Group>
                  <Button variant="secondary" onPress={() => router.push({ pathname: '/project-settings/[projectId]', params: { projectId } } as never)}>
                    <Icon icon={Users} tone="accent" size={18} />
                    <Button.Label>People and access</Button.Label>
                  </Button>
                </View>
              )
          }
        }}
      />
      {sheet}
      {choice.sheet}
      <AssignSheet sheetRef={assignRef} projectId={projectId} />
    </View>
  )
}

/** A big number; tapping it says how it is counted, in place. */
function BigNumber({ value, label, info, audio }: { value: string; label: string; info: string; audio?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <Pressable onPress={() => setOpen((o) => !o)} className="min-h-20 flex-1 rounded-2xl bg-surface px-4 py-3.5 active:opacity-80" accessibilityRole="button" accessibilityHint="Says how it is counted">
      <View className="flex-row items-start">
        <Text className={`flex-1 font-serif-strong text-[32px] leading-[45px] ${audio ? 'text-progress-audio-validated' : 'text-progress-text-validated'}`}>{value}</Text>
      </View>
      <Text className="font-sans text-sm leading-5 text-muted">{label}</Text>
      {open ? <Text className="mt-1.5 font-sans text-sm leading-5 text-foreground">{info}</Text> : null}
    </Pressable>
  )
}
