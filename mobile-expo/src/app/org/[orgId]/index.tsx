'use no memo'
// The organization (reached from You → Organization). Meeting Dec 14: no row of blue text links at the top; its other
// pages (People and access, Organization settings, Teams) are rows with › like every other menu, and the page's own
// views (Overview, Comments, Mine, Archived) are HeroUI Tabs. Logic as the NitroUI app's OrgScreen.

import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, Card, Tabs, type BottomSheetRef, Skeleton } from 'heroui-native'
import { AssignSheet } from '../../../components/manage/AssignSheet'
import { NewProjectSheet } from '../../../components/manage/MakeSheets'
import { CloseButton } from '../../../components/CloseButton'
import { NumbersPending } from '../../../components/ProgressBar'
import { Archive, CheckCheck, ClipboardList, FilePlus, FolderInput, Layers, Mic, Pencil, Settings, Trash2, UserPlus, Users } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Icon } from '../../../components/Icon'
import { Group, Hint, Row } from '../../../components/rows'
import { ago, day, dayOf, displayName, plural, SettingsPage } from '../../../components/settings/parts'
import { useLoad } from '../../../components/settings/useLoad'
import { notify } from '../../../components/toast'
import type { CommentRecord } from '../../../data/cells'
import { fromWireMentions } from '../../../data/cells'
import type { OrgMember, OrgWork } from '../../../data/org'
import { atLeast, type OrgSummary, type ProjectSummary } from '../../../data/server'
import { titleFont, useApp, useSession } from '../../../state/app'
import { OrgAvatar } from '../../../components/Avatar'
import { openPlace } from '../../../state/open'
import { ListStateLine, RowsSkeleton } from '../../../components/Skeletons'

type OrgTab = 'overview' | 'comments' | 'mine' | 'archived'

/** The page title: the organization's mark (its image, or its coloured letters) before its name, in the header's font. */
function OrgTitle({ org }: { org: OrgSummary }) {
  const session = useSession()
  return (
    <View className="max-w-full shrink flex-row items-center gap-2.5">
      <OrgAvatar name={org.name} imageUrl={org.imageUrl} personal={org.personal} size="sm" />
      <Text className="shrink text-foreground" style={{ fontFamily: titleFont(session.prefs.systemFont), fontSize: 21 }} numberOfLines={1}>
        {org.name}
      </Text>
    </View>
  )
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

export default function Organization() {
  const { orgId } = useLocalSearchParams<{ orgId: string }>()
  const session = useSession()
  const router = useRouter()
  const [tab, setTab] = useState<OrgTab>('overview')
  const org = session.orgs.find((o) => o.id === orgId) ?? session.org
  const id = org?.id ?? ''
  const members = useLoad(`members:${id}`, () => session.server.org.members(id))
  const work = useLoad(`work:${id}`, () => session.server.org.workload(id))
  // Asks again when the connection comes back
  useEffect(() => {
    if (!session.canReach) return
    for (const x of session.orgProjects(id)) void session.loadProgress(x.id)
  }, [id, session.canReach]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!org) {
    return (
      <SettingsPage>
        <Stack.Screen options={{ headerShown: true, title: 'Organization' }} />
        <Hint>No organization is open.</Hint>
      </SettingsPage>
    )
  }
  return (
    <SettingsPage>
      <Stack.Screen options={{ headerShown: true, title: org.name, headerTitle: () => <OrgTitle org={org} /> }} />
      <Group>
        <Row icon={Users} title="People and access" sub="Members, invitations" next onPress={() => router.push({ pathname: '/org/[orgId]/people', params: { orgId: id } })} />
        <Row icon={Settings} title="Organization settings" sub="Who can do what, new projects" next onPress={() => router.push({ pathname: '/org/[orgId]/settings', params: { orgId: id } })} />
        <Row icon={Layers} title="Teams" sub="Folders that group projects" next onPress={() => router.push({ pathname: '/org/[orgId]/teams', params: { orgId: id } })} />
      </Group>
      <Tabs value={tab} onValueChange={(v) => setTab(v as OrgTab)} variant="secondary">
        <Tabs.List>
          <Tabs.Indicator />
          {(['overview', 'comments', 'mine', 'archived'] as const).map((t) => (
            <Tabs.Trigger key={t} value={t} className="flex-1 px-1">
              <Tabs.Label numberOfLines={1} adjustsFontSizeToFit className="text-[15px]">{t === 'overview' ? 'Overview' : t === 'comments' ? 'Comments' : t === 'mine' ? 'Mine' : 'Archived'}</Tabs.Label>
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs>
      {tab === 'overview' ? <Overview orgId={id} members={members.data} membersLoading={members.loading} membersError={members.error} work={work.data} workError={work.error} /> : null}
      {tab === 'comments' ? <OrgComments orgId={id} /> : null}
      {tab === 'mine' ? <Mine orgId={id} /> : null}
      {tab === 'archived' ? <Archived orgId={id} /> : null}
    </SettingsPage>
  )
}

/** One overview number; `value` undefined while it isn't known yet shows a skeleton, never 0% (q308). */
function Big({ value, label, tone }: { value?: string; label: string; tone?: 'text' | 'audio' }) {
  return (
    <Card className="min-h-20 flex-1 gap-0.5 px-4 py-3">
      {value === undefined ? <Skeleton className="my-1.5 h-7 w-16 rounded-md" /> : <Text className={`font-serif-strong text-[28px] leading-10 ${tone === 'audio' ? 'text-progress-audio-validated' : tone === 'text' ? 'text-progress-text-validated' : 'text-foreground'}`}>{value}</Text>}
      <Text className="font-sans text-sm leading-5 text-muted">{label}</Text>
    </Card>
  )
}

function Overview({
  orgId,
  members,
  membersLoading,
  membersError,
  work,
  workError,
}: {
  orgId: string
  members?: OrgMember[]
  membersLoading: boolean
  membersError?: string
  work?: OrgWork[]
  workError?: string
}) {
  const session = useSession()
  const router = useRouter()
  const projects = session.orgProjects(orgId)
  const files = projects.flatMap((x) => session.filesOf(x.id).map((f) => ({ f, x })))
  const lines = sum(files.map(({ f }) => f.lines))
  const audioFiles = files.filter(({ x }) => x.delivers !== 'text')
  const audioLines = sum(audioFiles.map(({ f }) => f.lines))
  // Percentages wait for every project's numbers (q308)
  const states = projects.map((x) => session.numbersOf(x.id))
  const known = states.every((x) => x === 'known')
  // Offline, or a project whose numbers didn't load: a dash and one line saying so, never a skeleton forever
  const stuck = !known && (!session.canReach || states.includes('failed'))
  const pctOr = (a: number, b: number) => (known ? `${pct(a, b)}%` : stuck ? '—' : undefined)
  const languages = new Set(projects.map((x) => x.targetLanguage).filter(Boolean))
  const hidden = (session.prefs.hiddenGettingStarted ?? []).includes(orgId)
  const newProject = useRef<BottomSheetRef>(null)
  const assign = useRef<BottomSheetRef>(null)
  const leads = projects.some((x) => atLeast(x.role, 'project_lead'))
  const handOut = () => (leads ? void assign.current?.present() : notify('Project leads and up hand out work; you lead no project here.'))
  const steps = [
    { label: 'Make your first project', done: projects.length > 0, icon: FolderInput, go: () => void newProject.current?.present() },
    { label: 'Invite a teammate', done: (members?.length ?? 0) > 1, icon: UserPlus, go: () => router.push({ pathname: '/org/[orgId]/people', params: { orgId } }) },
    { label: 'Bring in a source text', done: lines > 0, icon: FilePlus, go: () => projects[0] && router.push({ pathname: '/project/[id]', params: { id: projects[0].id } }) },
    { label: 'Hand out work', done: (work?.length ?? 0) > 0, icon: ClipboardList, go: handOut },
  ]
  const done = steps.filter((s) => s.done).length
  const now = Date.now()
  const byPerson = new Map<string, OrgWork[]>()
  for (const w of work ?? []) byPerson.set(w.username, [...(byPerson.get(w.username) ?? []), w])
  return (
    <>
      {!hidden && done < steps.length ? (
        <Card className="gap-1">
          <View className="flex-row items-start">
            <View className="flex-1">
              <Card.Title className="leading-6">Getting started</Card.Title>
              <Text className="font-sans text-sm leading-5 text-muted">{`${done} of ${steps.length} done`}</Text>
            </View>
            <CloseButton accessibilityLabel="Hide" onPress={() => session.setPrefs({ hiddenGettingStarted: [...(session.prefs.hiddenGettingStarted ?? []), orgId] })} />
          </View>
          {steps.map((s) => (
            <Pressable key={s.label} disabled={s.done} onPress={s.go} className="min-h-12 flex-row items-center gap-3">
              <Icon icon={s.done ? CheckCheck : s.icon} tone={s.done ? 'success' : 'accent'} />
              <Text className={`flex-1 font-sans text-base leading-6 ${s.done ? 'text-muted' : 'text-foreground'}`}>{s.label}</Text>
            </Pressable>
          ))}
        </Card>
      ) : null}
      {/* Projects and people first, then the two text cards side by side, then the two audio cards (q322) */}
      <View className="flex-row gap-3">
        <Big value={String(projects.length)} label={`${projects.length === 1 ? 'Project' : 'Projects'}, ${plural(languages.size, 'language', 'languages')}`} />
        <Big value={String(members?.length ?? '—')} label="People" />
      </View>
      <View className="flex-row gap-3">
        <Big tone="text" value={pctOr(sum(files.map(({ f }) => f.translated)), lines)} label="Translated" />
        <Big tone="text" value={pctOr(sum(files.map(({ f }) => f.validated)), lines)} label="Validated" />
      </View>
      {audioLines ? (
        <View className="flex-row gap-3">
          <Big tone="audio" value={pctOr(sum(audioFiles.map(({ f }) => f.recorded ?? 0)), audioLines)} label="Recorded" />
          <Big tone="audio" value={pctOr(sum(audioFiles.map(({ f }) => f.approved ?? 0)), audioLines)} label="Audio approved" />
        </View>
      ) : null}
      {stuck ? <NumbersPending state="failed" bars={0} offline={!session.canReach} /> : null}

      <Group label="Projects">
        {projects.map((x) => (
          <Row key={x.id} title={x.name} sub={projectLine(x, session.filesOf(x.id), work ?? [], now, session.numbersOf(x.id), session.canReach)} next onPress={() => router.push({ pathname: '/project/[id]', params: { id: x.id } })} />
        ))}
      </Group>
      {projects.length === 0 ? (session.listsState === 'known' ? <Hint>No projects yet.</Hint> : session.listsState === 'loading' ? <RowsSkeleton rows={2} icon={false} /> : <ListStateLine state={session.listsState} what="Projects" pull={false} />) : null}

      <Group label="Team workload">
        {(members ?? []).map((m) => {
          const mine = byPerson.get(m.username) ?? []
          const late = mine.filter((w) => w.deadline && Date.parse(w.deadline) < now && w.done < w.total).length
          return <Row key={m.userId} title={`${displayName(m.username)}${m.isMe ? ' (you)' : ''}`} sub={`${mine.length ? `${plural(mine.length, 'assignment', 'assignments')}: ${mine.map((w) => w.label).join(', ')}` : 'Nothing assigned'}${late ? ` · ${late} overdue` : ''}`} />
        })}
      </Group>
      {leads ? (
        <Group>
          <Row icon={ClipboardList} title="Assign work" sub="A file or chapters, to one person" next onPress={handOut} />
        </Group>
      ) : null}
      {workError ? <Hint>{workError}</Hint> : null}
      {!members && membersError ? <Hint>{membersError}</Hint> : null}
      {!members && membersLoading ? <RowsSkeleton rows={3} icon={false} /> : null}
      <NewProjectSheet sheetRef={newProject} orgId={orgId} />
      <AssignSheet sheetRef={assign} orgId={orgId} />
      <Group label="Usage this month">
        <Row icon={Mic} title="Audio minutes, AI words and plan" right="Computer" disabledWhy="Usage and billing are on the organization’s Plan page on a computer." />
      </Group>
    </>
  )
}

function projectLine(x: ProjectSummary, files: { lines: number; validated: number }[], work: OrgWork[], now: number, numbers: 'known' | 'loading' | 'failed', online: boolean) {
  const lines = sum(files.map((f) => f.lines))
  const done = pct(sum(files.map((f) => f.validated)), lines)
  const late = work.filter((w) => w.projectId === x.id && w.deadline && Date.parse(w.deadline) < now && w.done < w.total).length
  const due = x.deadline ? `due ${new Date(x.deadline).toLocaleDateString('en', { month: 'short', year: 'numeric' })}` : 'no deadline'
  return [x.targetLanguage || 'Language not set', numbers === 'known' ? `${done}% done` : numbers === 'failed' || !online ? 'progress not loaded' : 'progress loading…', late ? `${late} overdue` : x.paused ? 'paused' : due].join(' · ')
}

function OrgComments({ orgId }: { orgId: string }) {
  const session = useSession()
  const { ui } = useApp()
  const router = useRouter()
  const projects = session.orgProjects(orgId).slice(0, 12)
  const server = session.server as unknown as { comments?: (projectId: string) => Promise<CommentRecord[]> }
  const all = useLoad(`comments:${orgId}`, async () => {
    if (!server.comments) return []
    const lists = await Promise.all(projects.map((x) => server.comments!(x.id).then((cs) => cs.map((c) => ({ c, x }))).catch(() => [])))
    return lists.flat().filter(({ c }) => !c.deletedAt && c.scopeKind === 'cell').sort((a, b) => b.c.createdAt - a.c.createdAt).slice(0, 60)
  })
  if (!server.comments) return <Hint>In the sample, open a project’s Comments from its page.</Hint>
  const open = (all.data ?? []).filter(({ c }) => !c.resolved)
  return (
    <>
      {all.error ? <Hint>{all.error}</Hint> : null}
      <Group label={`Newest across ${plural(projects.length, 'project', 'projects')}`}>
        {open.map(({ c, x }) => (
          <Row
            key={c.commentId}
            title={fromWireMentions(c.body)}
            sub={`${displayName(c.authorLabel ?? c.authorId)} · ${x.name} · ${ago(c.createdAt)}`}
            onPress={() => void openPlace(session, ui, router, { projectId: x.id, fileId: c.fileId ?? undefined, lineId: c.fileId && c.cellId ? `${c.fileId}|${c.cellId}` : undefined })}
          />
        ))}
      </Group>
      {all.data && open.length === 0 ? <Hint>No open comments. Resolved ones stay in each project’s Comments.</Hint> : null}
      {!all.data && all.loading ? <RowsSkeleton rows={3} /> : null}
    </>
  )
}

function Mine({ orgId }: { orgId: string }) {
  const session = useSession()
  const { ui } = useApp()
  const router = useRouter()
  const mine = useLoad(`mine:${orgId}`, () => session.server.org.mine(orgId))
  const now = Date.now()
  return (
    <>
      {mine.error ? <Hint>{mine.error}</Hint> : null}
      <Group label="Assigned to me">
        {(mine.data ?? []).map((w) => {
          const late = w.deadline && Date.parse(w.deadline) < now && w.done < w.total
          return (
            <Row
              key={w.id}
              icon={w.kind === 'record' ? Mic : w.kind === 'validate' ? CheckCheck : Pencil}
              title={`${w.kind === 'validate' ? 'Validate' : w.kind === 'record' ? 'Record' : 'Translate'} ${w.label}`}
              sub={`${w.projectName} · ${w.done} of ${w.total}${w.deadline ? ` · due ${dayOf(w.deadline)}${late ? ', overdue' : ''}` : ''}`}
              next
              onPress={() => void openPlace(session, ui, router, { projectId: w.projectId, fileId: w.fileId ?? undefined })}
            />
          )
        })}
      </Group>
      {mine.data && mine.data.length === 0 ? <Hint>Nothing is assigned to you here. Work a lead hands you shows here and on Home.</Hint> : null}
      {!mine.data && mine.loading ? <RowsSkeleton rows={2} /> : null}
    </>
  )
}

function Archived({ orgId }: { orgId: string }) {
  const session = useSession()
  const router = useRouter()
  const archived = session.projects.filter((x) => x.orgId === orgId && x.archived)
  const restore = async (x: ProjectSummary) => {
    if (!session.canReach) return notify('Restoring a project needs a connection.')
    try {
      await session.server.org.restoreProject(x.id)
      await session.refresh()
      notify(`${x.name} is back on Home.`)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'It didn’t restore.')
    }
  }
  return (
    <>
      <Group label="Archived projects">
        {archived.map((x) => (
          <Row
            key={x.id}
            icon={Archive}
            title={x.name}
            sub={atLeast(x.role, 'maintainer') ? `${x.targetLanguage || 'Language not set'} · read-only` : 'Its Maintainers and Owners restore it'}
            trailing={atLeast(x.role, 'maintainer') ? <Button size="sm" variant="secondary" onPress={() => void restore(x)}>Restore</Button> : undefined}
          />
        ))}
      </Group>
      {archived.length === 0 ? <Hint>No archived projects.</Hint> : null}
      <Group>
        <Row icon={Trash2} title="Deleted files" sub="Bring back a file deleted lately" next onPress={() => router.push({ pathname: '/deleted', params: { orgId } })} />
      </Group>
    </>
  )
}
