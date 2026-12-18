'use no memo'
// Home (q199, meeting Dec 14): the organization (its name opens the organization sheet), a greeting, an Update card
// when one is waiting, Pick up where you left off, Assigned to you, and the organization's projects. The sort is a
// small dropdown (q298) whose last row, More filters, opens a sheet with whose projects show and the archived ones. Only the selected organization's projects are on the page; another organization's
// progress loads when its row comes into view ("All organizations"), never every organization's at once.

import { LegendList } from '@legendapp/list/react-native'
import { useRouter } from 'expo-router'
import { Button, Card, SearchField, Spinner, type BottomSheetRef } from 'heroui-native'
import {
  Archive,
  BookOpen,
  Check,
  ChevronDown,
  CircleAlert,
  ClipboardList,
  HardDriveDownload,
  LayoutGrid,
  Mic,
  Pencil,
  Plus,
  Search,
  Settings,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react-native'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { Pressable, Text, View } from 'react-native'
import { CheckList, Dropdown } from '../../components/choice'
import { CloseButton } from '../../components/CloseButton'
import { Icon } from '../../components/Icon'
import { NumbersPending, ProgressBar, projectNumbers } from '../../components/ProgressBar'
import { usePullRefresh } from '../../components/refresh'
import { Group, GroupLabel, Hint, Row, SwitchRow } from '../../components/rows'
import { TabPage } from '../../components/Screen'
import { Sheet } from '../../components/Sheet'
import { notify } from '../../components/toast'
import { UpdateBanner } from '../../components/UpdateBanner'
import { AssignSheet } from '../../components/manage/AssignSheet'
import { NewOrgSheet, NewProjectSheet } from '../../components/manage/MakeSheets'
import { OrgAvatar } from '../../components/Avatar'
import { useChoice } from '../../components/settings/parts'
import { atLeast, DELIVERS_NAME, ROLE_NAME, type Assignment, type Place, type ProjectSummary } from '../../data/server'
import { useApp, useSession } from '../../state/app'
import { removeProjectRecordings } from '../../platform/audio'
import { openPlace } from '../../state/open'
import { LIST_FAILED_LINE, type Prefs } from '../../state/session'
import { useIslandSpace } from '../../components/IslandTabs'
import { holdMenu } from '../../components/hold'
import { ContinueSkeleton, ListStateLine, ProjectCardSkeleton, RowsSkeleton } from '../../components/Skeletons'

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

function ago(at: number) {
  const m = Math.round((Date.now() - at) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 60 * 24 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}

const SORT_WORD: Record<Prefs['homeSort'], string> = { recent: 'Recent', updated: 'Changed', name: 'A–Z', progress: 'Most done' }
const SORTS: [Prefs['homeSort'], string][] = [
  ['recent', 'Recently opened'],
  ['updated', 'Last changed'],
  ['name', 'A to Z'],
  ['progress', 'Most done first'],
]
const WHAT_ICON: Record<Assignment['what'], LucideIcon> = { translate: Pencil, validate: Check, record: Mic }
const WHAT_TONE: Record<Assignment['what'], 'accent' | 'success' | 'audio'> = { translate: 'accent', validate: 'success', record: 'audio' }

type Sheets = {
  org: RefObject<BottomSheetRef | null>
  filter: RefObject<BottomSheetRef | null>
  assigned: RefObject<BottomSheetRef | null>
  recent: RefObject<BottomSheetRef | null>
  row: RefObject<BottomSheetRef | null>
  newProject: RefObject<BottomSheetRef | null>
  newOrg: RefObject<BottomSheetRef | null>
  assign: RefObject<BottomSheetRef | null>
}

export default function Home() {
  const islandSpace = useIslandSpace()
  const session = useSession()
  const { ui } = useApp()
  const router = useRouter()
  const [searching, setSearching] = useState(false)
  const [q, setQ] = useState('')
  const [menuFor, setMenuFor] = useState<string>()
  // The pull spinner shows only for a pull (a real refresh, as on the project page); Home's own background refreshes
  // (start, back online) no longer draw it over the greeting (Sam, Dec 15)
  const real = usePullRefresh()
  const sheets: Sheets = {
    org: useRef<BottomSheetRef>(null),
    filter: useRef<BottomSheetRef>(null),
    assigned: useRef<BottomSheetRef>(null),
    recent: useRef<BottomSheetRef>(null),
    row: useRef<BottomSheetRef>(null),
    newProject: useRef<BottomSheetRef>(null),
    newOrg: useRef<BottomSheetRef>(null),
    assign: useRef<BottomSheetRef>(null),
  }
  const [assignFor, setAssignFor] = useState<string>()
  const prefs = session.prefs
  const org = session.org
  const show = prefs.homeShow
  const inView = (orgId: string) => show === 'all' || orgId === org?.id
  // Only the projects on show are filtered and sorted: the selected organization's unless "All" is picked
  let list = session.projects.filter((x) => !x.archived && (show === 'shared' ? x.isNewlyShared : inView(x.orgId)))
  const ql = q.trim().toLowerCase()
  if (ql) list = list.filter((x) => `${x.name} ${x.targetLanguage} ${x.managerName ?? ''} ${session.filesOf(x.id).map((f) => f.name).join(' ')}`.toLowerCase().includes(ql))
  if (prefs.homeSort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name))
  if (prefs.homeSort === 'updated') list = [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  if (prefs.homeSort === 'progress') {
    const done = (x: ProjectSummary) => {
      const s = projectNumbers(session.filesOf(x.id))
      return s.v / Math.max(1, s.n)
    }
    list = [...list].sort((a, b) => done(b) - done(a))
  }
  if (prefs.homeSort === 'recent') {
    const rank = (x: ProjectSummary) => {
      const i = session.recent.findIndex((r) => r.projectId === x.id)
      return i < 0 ? 999 : i
    }
    list = [...list].sort((a, b) => rank(a) - rank(b))
  }
  const recent = session.recent.filter((r) => !org || inView(session.projectById(r.projectId)?.orgId ?? ''))
  const first = recent[0]
  const assigned = session.assignments.filter((a) => inView(a.orgId))
  const fileHits = ql ? list.flatMap((x) => session.filesOf(x.id).filter((f) => f.name.toLowerCase().includes(ql)).map((f) => ({ x, f }))).slice(0, 6) : []
  const go = (place: Place) => void openPlace(session, ui, router, place)
  const showWord = show === 'org' ? 'All' : show === 'all' ? 'Everywhere' : 'Shared'

  const header = (
    <View className="gap-4 px-4 pb-2">
      {searching ? (
        <SearchField value={q} onChange={setQ}>
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder="Projects, files, languages, managers" autoFocus />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
      ) : (
        <Text className="pb-1 pt-2 font-display text-[36px] leading-[51px] text-foreground">{session.me?.name?.trim() ? `${greeting()},\n${session.me.name.trim()}` : greeting()}</Text>
      )}
      <UpdateBanner />
      {/* The failed card: whenever the lists failed with the server reachable (Projects below leans on it, so it never
          stands blank); offline, the offline lines say it instead */}
      {session.sessionEnded || (session.canReach && (session.listError || session.listsState === 'failed')) ? (
        <Card variant="secondary" className="flex-row items-center gap-3">
          <Icon icon={CircleAlert} tone="warning" />
          <View className="flex-1">
            <Card.Title className="leading-6">The list didn’t load</Card.Title>
            <Card.Description>{session.listError ?? LIST_FAILED_LINE}</Card.Description>
          </View>
          <Button size="sm" variant="secondary" onPress={() => (session.sessionEnded ? void session.signOut() : void session.refresh())}>
            {session.sessionEnded ? 'Sign in' : 'Retry'}
          </Button>
        </Card>
      ) : null}

      {!ql && !first && session.listsState === 'loading' ? <ContinueSkeleton /> : null}
      {!ql && first ? (
        <Card className="gap-0 p-0">
          <Pressable accessibilityRole="button" onPress={() => go(first)} className="gap-1 px-4 pb-1 pt-4 active:opacity-80">
            <Text className="font-sans text-sm font-medium leading-5 text-muted">Pick up where you left off</Text>
            <Text className="font-sans text-[25px] font-semibold leading-8 text-foreground" numberOfLines={1}>{first.title}</Text>
            <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
              {`${first.projectName}${first.total ? ` · ${first.validated ?? 0} of ${first.total} validated` : ''}`}
            </Text>
            {first.total ? (
              <View className="mt-2">
                <ProgressBar done={first.validated ?? 0} waiting={0} total={first.total} />
              </View>
            ) : null}
          </Pressable>
          <View className="px-4 pb-4 pt-3">
            <Button size="lg" onPress={() => go(first)}>Continue</Button>
          </View>
          {recent.length > 1 ? (
            <Group className="px-1 pb-1">
              {recent.slice(1, 3).map((r) => (
                <Row key={`${r.projectId}/${r.chapterId}`} icon={BookOpen} title={r.title} sub={r.projectName} onPress={() => go(r)} />
              ))}
              <Row title="All recent places" tone="accent" next onPress={() => sheets.recent.current?.present()} />
            </Group>
          ) : null}
        </Card>
      ) : null}

      {!ql ? (
        <View className="gap-2">
          <SectionHead title="Assigned to you" action={assigned.length > 2 ? `All ${assigned.length}` : undefined} onAction={() => sheets.assigned.current?.present()} />
          {assigned.length ? (
            <Group>
              {assigned.slice(0, 2).map((a) => (
                <Row key={a.id} icon={WHAT_ICON[a.what]} badge={WHAT_TONE[a.what]} title={a.title} sub={a.sub} next onPress={() => go(a.to)} />
              ))}
            </Group>
          ) : session.assignmentsState !== 'known' ? (
            session.assignmentsState === 'loading' ? <RowsSkeleton rows={2} /> : <ListStateLine state={session.assignmentsState} what="Assignments" />
          ) : (
            <Hint>{`Nothing is assigned to you in ${show === 'all' ? 'any organization' : (org?.name ?? 'this organization')}.`}</Hint>
          )}
        </View>
      ) : null}

      {fileHits.length ? (
        <Group label="Files">
          {fileHits.map(({ x, f }) => (
            <Row key={x.id + f.id} icon={BookOpen} title={f.name} sub={x.name} next onPress={() => go({ projectId: x.id, fileId: f.id })} />
          ))}
        </Group>
      ) : null}

      <SectionHead
        title="Projects"
        action={`${showWord} · ${SORT_WORD[prefs.homeSort]}`}
        chevron
        // The four sort orders in a small dropdown (q298); whose projects and the archived ones behind More filters
        menu={(trigger) => (
          <Dropdown value={prefs.homeSort} options={SORTS.map(([key, label]) => ({ key, label }))} onChange={(k) => session.setPrefs({ homeSort: k })} title="Sort projects" extra={{ label: 'More filters…', run: () => void sheets.filter.current?.present() }}>
            {trigger}
          </Dropdown>
        )}
        extra={
          <Pressable accessibilityRole="button" accessibilityLabel="New project" onPress={() => void sheets.newProject.current?.present()} className="h-11 flex-row items-center gap-1 pl-3">
            <Icon icon={Plus} size={18} tone="accent" />
            <Text className="font-sans text-sm font-medium leading-5 text-accent">New</Text>
          </Pressable>
        }
      />
    </View>
  )

  return (
    <TabPage
      title={show === 'all' ? 'All organizations' : (org?.name ?? (session.listsState === 'known' ? 'No organization yet' : 'Organizations'))}
      titleLoading={show !== 'all' && !org && session.listsState === 'loading'}
      titleLead={show !== 'all' && org ? <OrgAvatar name={org.name} imageUrl={org.imageUrl} personal={org.personal} size="sm" /> : undefined}
      onTitlePress={() => sheets.org.current?.present()}
      titleLabel="Change organization"
      right={
        searching ? (
          <CloseButton onPress={() => { setSearching(false); setQ('') }} />
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Search" onPress={() => setSearching(true)} className="h-11 w-11 items-center justify-center">
            <Icon icon={Search} tone="foreground" />
          </Pressable>
        )
      }
    >
      <LegendList
        data={list}
        keyExtractor={(x) => x.id}
        estimatedItemSize={104}
        recycleItems
        ListHeaderComponent={header}
        refreshing={real.refreshing}
        onRefresh={() => void real.refresh()}
        // The list runs under the floating island; its end leaves room to scroll clear of it
        contentContainerStyle={{ paddingBottom: islandSpace }}
        renderItem={({ item }) => (
          <ProjectRow
            x={item}
            showOrg={show !== 'org'}
            onMenu={() => {
              setMenuFor(item.id)
              void sheets.row.current?.present()
            }}
          />
        )}
        ListEmptyComponent={
          // Until the server has answered: cards shaped like projects, or one line offline (a failed load has the
          // card above, which shows whenever listsState is 'failed'); never "No projects" before it knows
          !ql && session.listsState !== 'known' ? (
            session.listsState === 'loading' ? (
              <View>
                <ProjectCardSkeleton />
                <ProjectCardSkeleton />
                <ProjectCardSkeleton />
              </View>
            ) : session.listsState === 'offline' ? (
              <ListStateLine state="offline" what="Your projects" />
            ) : null
          ) : (
            <Text className="p-8 text-center font-sans text-base leading-6 text-muted">
              {ql ? `No project matches “${q}”.` : show !== 'org' ? 'No project fits these filters.' : `No projects in ${org?.name ?? 'this organization'} yet.`}
            </Text>
          )
        }
        ListFooterComponent={
          session.listsAt && !session.canReach ? (
            <Text className="p-4 text-center font-sans text-xs leading-4 text-muted">{`Lists as of ${ago(session.listsAt)}. They refresh when you’re back online.`}</Text>
          ) : null
        }
      />
      {/* A next step opens as a sheet on top of the one it came from (q301) */}
      <OrgSheet sheets={sheets} onNewOrg={() => void sheets.newOrg.current?.present()} />
      <FilterSheet sheetRef={sheets.filter} />
      <AssignedSheet sheetRef={sheets.assigned} go={go} />
      <RecentSheet sheetRef={sheets.recent} go={go} />
      <ProjectMenu
        sheetRef={sheets.row}
        projectId={menuFor}
        onAssign={(id) => {
          setAssignFor(id)
          requestAnimationFrame(() => void sheets.assign.current?.present())
        }}
      />
      <NewProjectSheet sheetRef={sheets.newProject} orgId={show === 'org' ? org?.id : undefined} />
      <NewOrgSheet sheetRef={sheets.newOrg} />
      <AssignSheet sheetRef={sheets.assign} projectId={assignFor} />
    </TabPage>
  )
}

/** `menu`: the action is a dropdown's trigger (the dropdown takes the tap), not a button of its own. */
function SectionHead({ title, action, chevron, onAction, extra, menu }: { title: string; action?: string; chevron?: boolean; onAction?: () => void; extra?: React.ReactNode; menu?: (trigger: React.ReactNode) => React.ReactNode }) {
  const words = (
    <>
      <Text className="font-sans text-sm font-medium leading-5 text-accent">{action}</Text>
      {chevron ? <Icon icon={ChevronDown} size={16} tone="accent" /> : null}
    </>
  )
  return (
    <View className="min-h-11 flex-row items-center pt-2">
      <Text className="flex-1 font-sans text-sm font-medium leading-5 text-muted">{title}</Text>
      {action && menu ? menu(<View accessible accessibilityRole="button" accessibilityLabel={`${title}: ${action}`} className="h-11 flex-row items-center gap-1">{words}</View>) : null}
      {action && !menu ? (
        <Pressable accessibilityRole="button" onPress={onAction} className="h-11 flex-row items-center gap-1 active:opacity-70">
          {words}
        </Pressable>
      ) : null}
      {extra}
    </View>
  )
}

function ProjectRow({ x, showOrg, onMenu }: { x: ProjectSummary; showOrg: boolean; onMenu: () => void }) {
  const session = useSession()
  const router = useRouter()
  // Progress for a row outside the selected organization loads when the row is drawn (the list only draws what
  // is on screen), so "All organizations" never asks for every project's numbers at once
  const hasNumbers = session.progress[x.id] !== undefined
  useEffect(() => {
    if (!hasNumbers && session.canReach) void session.loadProgress(x.id)
  }, [hasNumbers, session, session.canReach, x.id])
  const s = projectNumbers(session.filesOf(x.id))
  const numbers = session.numbersOf(x.id)
  const pct = (a: number) => Math.round((a / Math.max(1, s.n)) * 100)
  const kept = session.isKept(x.id)
  const open = session.open
  const downloading = open.kind === 'downloading' && open.projectId === x.id
  const sub = `${showOrg ? `${x.orgName} · ` : ''}${x.targetLanguage || 'Language not set'} · ${DELIVERS_NAME[x.delivers]}${x.isNewlyShared ? ' · shared with you' : ''}${kept ? ' · on this phone' : ''}`
  return (
    <View className="mx-4 mb-3 flex-row rounded-3xl bg-surface shadow-surface">
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push({ pathname: '/project/[id]', params: { id: x.id } })}
        // Hold for the project's menu (q302: no ⋯ on rows)
        onLongPress={onMenu}
        accessibilityHint="Hold for the project’s menu"
        {...holdMenu(onMenu)}
        className="min-w-0 flex-1 rounded-3xl py-4 pl-4 pr-4 active:bg-default"
      >
        <Text className="font-sans text-[17px] font-semibold leading-6 text-foreground" numberOfLines={2}>{x.name}</Text>
        <Text className="mt-0.5 font-sans text-sm leading-5 text-muted" numberOfLines={1}>{sub}</Text>
        {!session.canReach && !kept ? <Text className="mt-0.5 font-sans text-xs leading-4 text-warning">Not on this phone: opens when you’re back online</Text> : null}
        {downloading ? (
          <View className="mt-2 flex-row items-center gap-2">
            <Spinner size="sm" />
            <Text className="flex-1 font-sans text-xs leading-4 text-muted" numberOfLines={1}>
              {`Downloading${open.total > 1 ? ` · ${Math.round((open.done / open.total) * 100)}%` : ''}`}
            </Text>
          </View>
        ) : null}
        {numbers !== 'known' ? (
          <View className="mt-2">
            <NumbersPending state={numbers} bars={x.delivers === 'both' ? 2 : 1} offline={!session.canReach} />
          </View>
        ) : (
          <>
            <View className="mt-2 gap-1.5">
              {x.delivers !== 'audio' ? <ProgressBar done={s.v} waiting={s.t - s.v} total={s.n} /> : null}
              {x.delivers !== 'text' ? <ProgressBar done={s.aok} waiting={s.rec - s.aok} total={s.n} audio /> : null}
            </View>
            <View className="mt-1.5 flex-row flex-wrap gap-x-3">
              {x.delivers !== 'audio' ? <Text className="font-sans text-sm font-semibold leading-5 text-accent">{`Text ${pct(s.v)}% validated`}</Text> : null}
              {x.delivers !== 'text' ? <Text className="font-sans text-sm font-semibold leading-5 text-audio">{`Recordings ${pct(s.aok)}% approved`}</Text> : null}
            </View>
          </>
        )}
      </Pressable>
    </View>
  )
}

/** Organizations: switch, or go to this organization's pages. */
function OrgSheet({ sheets, onNewOrg }: { sheets: Sheets; onNewOrg: () => void }) {
  const session = useSession()
  const router = useRouter()
  const org = session.org
  const all = session.prefs.homeShow === 'all'
  const value = all ? 'all' : (org?.id ?? '')
  const close = () => void sheets.org.current?.dismiss()
  const goOrg = (path: '/org/[orgId]' | '/org/[orgId]/people' | '/org/[orgId]/settings' | '/org/[orgId]/audit') => {
    if (!org) return
    close()
    router.push({ pathname: path, params: { orgId: org.id } })
  }
  const lead = org ? atLeast(org.role, 'maintainer') : false
  // Search (as in Linear's workspace list): the magnifier in the title row opens a field above the list; typing narrows
  // the organizations by name or role, and the rest of the sheet steps aside until the search is cleared or closed
  const [searching, setSearching] = useState(false)
  const [q, setQ] = useState('')
  const ql = q.trim().toLowerCase()
  const orgs = ql ? session.orgs.filter((o) => `${o.name} ${ROLE_NAME[o.role]}${o.personal ? ' personal' : ''}`.toLowerCase().includes(ql)) : session.orgs
  const stopSearch = () => {
    setSearching(false)
    setQ('')
  }
  return (
    <Sheet
      sheetRef={sheets.org}
      title="Organizations"
      sub="Switch, or go to this organization’s pages"
      onDismissed={stopSearch}
      action={
        <Button variant="ghost" size="sm" isIconOnly accessibilityLabel={searching ? 'Close search' : 'Search organizations'} onPress={() => (searching ? stopSearch() : setSearching(true))}>
          <Icon icon={searching ? X : Search} tone="foreground" size={20} />
        </Button>
      }
    >
      <View className="gap-4">
        {searching ? (
          <SearchField value={q} onChange={setQ}>
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input placeholder="Organization name or your role" autoFocus />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
        ) : null}
        {ql && orgs.length === 0 ? <Hint>{`No organization matches “${q.trim()}”.`}</Hint> : null}
        {orgs.length ? (
        <CheckList
          value={value}
          onChange={(v) => {
            if (v === 'all') session.setPrefs({ homeShow: 'all' })
            else session.setOrg(v)
            close()
          }}
          options={[
            ...orgs.map((o) => {
              const n = session.projects.filter((x) => x.orgId === o.id && !x.archived).length
              return { key: o.id, lead: <OrgAvatar name={o.name} imageUrl={o.imageUrl} personal={o.personal} />, label: o.personal ? `${o.name} (personal)` : o.name, sub: `${ROLE_NAME[o.role]} · ${n} project${n === 1 ? '' : 's'}` }
            }),
            ...(ql ? [] : [{ key: 'all', icon: LayoutGrid, label: 'All organizations', sub: 'Every project you can reach' }]),
          ]}
        />
        ) : null}
        {ql ? null : (
        <Group>
          <Row
            icon={Plus}
            title="New organization"
            sub="You’ll be its Owner"
            next
            onPress={onNewOrg}
          />
        </Group>
        )}
        {org && !ql ? (
          <Group label={org.name}>
            <Row icon={LayoutGrid} title="Overview" next onPress={() => goOrg('/org/[orgId]')} />
            <Row icon={Users} title="People and access" next onPress={() => goOrg('/org/[orgId]/people')} />
            <Row icon={Settings} title="Organization settings" next onPress={() => goOrg('/org/[orgId]/settings')} />
            <Row
              icon={ClipboardList}
              title="Assigned to me"
              next
              onPress={() => {
                close()
                void sheets.assigned.current?.present()
              }}
            />
            <Row
              icon={Archive}
              title="Archived projects"
              right={String(session.projects.filter((x) => x.orgId === org.id && x.archived).length)}
              next
              onPress={() => {
                close()
                void sheets.filter.current?.present()
              }}
            />
            {lead ? <Row icon={ClipboardList} title="Access audit" sub="Everyone’s access in one list" next onPress={() => goOrg('/org/[orgId]/audit')} /> : null}
          </Group>
        ) : null}
      </View>
    </Sheet>
  )
}

/** More filters (q298): whose projects show, and the archived ones to restore; remembered on this phone. */
function FilterSheet({ sheetRef }: { sheetRef: RefObject<BottomSheetRef | null> }) {
  const session = useSession()
  const choice = useChoice()
  const restore = (x: ProjectSummary) =>
    choice.open({ title: `Restore ${x.name}?`, sub: 'It comes back on everyone’s Home, editable again', options: [{ key: 'keep', label: 'Keep it archived' }, { key: 'restore', label: 'Restore it' }] }, async (k) => {
      if (k !== 'restore') return
      if (!session.canReach) return notify('Restoring a project needs a connection.')
      try {
        await session.server.org.restoreProject(x.id)
        await session.refresh()
        notify(`${x.name} is back on Home.`)
      } catch (e) {
        notify(e instanceof Error ? e.message : 'It didn’t restore.')
      }
    })
  const prefs = session.prefs
  const org = session.org
  const archived = session.projects.filter((x) => x.archived && (prefs.homeShow === 'all' || x.orgId === org?.id))
  const whose: [Prefs['homeShow'], string][] = [
    ['org', `${org?.name ?? 'This organization'}’s projects`],
    ['all', 'Every organization’s projects'],
    ['shared', 'Shared with me from elsewhere'],
  ]
  return (
    <>
    <Sheet
      sheetRef={sheetRef}
      title="More filters"
      sub="Remembered on this phone"
      footer={
        <>
          <Button variant="secondary" className="flex-1" onPress={() => session.setPrefs({ homeShow: 'org', homeSort: 'recent' })}>
            Clear filters
          </Button>
          <Button className="flex-1" onPress={() => void sheetRef.current?.dismiss()}>
            Done
          </Button>
        </>
      }
    >
      <View className="gap-4">
        <Choice label="Whose" value={prefs.homeShow} options={whose} onChange={(v) => session.setPrefs({ homeShow: v })} />
        <Group label="Archived">
          {archived.map((x) => (
            <Row
              key={x.id}
              icon={Archive}
              title={x.name}
              sub={`${x.targetLanguage || 'Language not set'} · read only`}
              trailing={atLeast(x.role, 'maintainer') ? <Button size="sm" variant="secondary" onPress={() => restore(x)}>Restore</Button> : undefined}
            />
          ))}
          {archived.length === 0 ? <Row title="No archived projects here." /> : null}
        </Group>
        {archived.some((x) => !atLeast(x.role, 'maintainer')) ? <Hint>A project’s Maintainers and Owners restore it.</Hint> : null}
      </View>
    </Sheet>
    {choice.sheet}
    </>
  )
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <View>
      <GroupLabel>{label}</GroupLabel>
      <CheckList value={value} options={options.map(([key, l]) => ({ key, label: l }))} onChange={onChange} />
    </View>
  )
}

function AssignedSheet({ sheetRef, go }: { sheetRef: RefObject<BottomSheetRef | null>; go: (p: Place) => void }) {
  const session = useSession()
  const [q, setQ] = useState('')
  const all = session.prefs.homeShow === 'all'
  const list = session.assignments.filter((a) => (all || a.orgId === session.org?.id) && `${a.title} ${a.sub}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <Sheet sheetRef={sheetRef} title="Assigned to you" sub="Soonest first" detents={[0.6, 1]}>
      <View className="gap-3">
        <SearchField value={q} onChange={setQ}>
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder="Project, file or language" />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
        <Group>
          {list.map((a) => (
            <Row
              key={a.id}
              icon={WHAT_ICON[a.what]}
              badge={WHAT_TONE[a.what]}
              title={a.title}
              sub={all ? `${session.orgs.find((o) => o.id === a.orgId)?.name ?? ''} · ${a.sub}` : a.sub}
              next
              onPress={() => {
                void sheetRef.current?.dismiss()
                go(a.to)
              }}
            />
          ))}
          {list.length === 0 ? <Row title={q ? `Nothing matches “${q}”.` : 'Nothing is assigned to you here.'} /> : null}
        </Group>
        <Hint>Each one opens at the first line still to do.</Hint>
      </View>
    </Sheet>
  )
}

function RecentSheet({ sheetRef, go }: { sheetRef: RefObject<BottomSheetRef | null>; go: (p: Place) => void }) {
  const session = useSession()
  const pick = (p: Place) => {
    void sheetRef.current?.dismiss()
    go(p)
  }
  return (
    <Sheet sheetRef={sheetRef} title="Recent places" sub="Where you were lately, newest first" detents={[0.6, 1]}>
      <View className="gap-4">
        <Group>
          {session.recent.map((r) => (
            <Row key={`${r.projectId}/${r.chapterId}`} icon={BookOpen} title={r.title} sub={`${r.projectName} · ${ago(r.at)}`} next onPress={() => pick(r)} />
          ))}
          {session.recent.length === 0 ? <Row title="Nowhere yet. Open a file and it shows here." /> : null}
        </Group>
        <Group label="Projects">
          {[...new Set(session.recent.map((r) => r.projectId))].slice(0, 3).map((id) => (
            <Row key={id} icon={LayoutGrid} title={session.projectById(id)?.name ?? id} next onPress={() => pick({ projectId: id })} />
          ))}
        </Group>
      </View>
    </Sheet>
  )
}

/** A project row's ⋯: open it, keep it on this phone, and the computer-only actions greyed with why. */
function ProjectMenu({ sheetRef, projectId, onAssign }: { sheetRef: RefObject<BottomSheetRef | null>; projectId?: string; onAssign: (projectId: string) => void }) {
  const session = useSession()
  const router = useRouter()
  const choice = useChoice()
  const x = projectId ? session.projectById(projectId) : undefined
  if (!x) return <Sheet sheetRef={sheetRef} title="Project"><Hint>This project isn’t in your list any more.</Hint></Sheet>
  const lead = atLeast(x.role, 'project_lead')
  const kept = session.isKept(x.id)
  const openIt = () => {
    void sheetRef.current?.dismiss()
    router.push({ pathname: '/project/[id]', params: { id: x.id } })
  }
  const archive = () =>
    choice.open({ title: `Archive ${x.name}?`, sub: 'It turns read-only; Maintainers can restore it', options: [{ key: 'keep', label: 'Keep it' }, { key: 'archive', label: 'Archive it' }] }, async (k) => {
      if (k !== 'archive') return
      if (!session.canReach) return notify('Archiving needs a connection; nothing was changed.')
      try {
        await session.server.manage.archiveProject(x.id)
        void sheetRef.current?.dismiss()
        await session.refresh()
        notify(`${x.name} is archived. Restore it from Show and sort.`)
      } catch (e) {
        notify(e instanceof Error ? e.message : 'It wasn’t archived.')
      }
    })
  return (
    <>
    <Sheet sheetRef={sheetRef} title={x.name} sub={`${x.targetLanguage} · ${DELIVERS_NAME[x.delivers]} · you are ${ROLE_NAME[x.role].toLowerCase()}`}>
      <View className="gap-4">
        <Group>
          <Row icon={LayoutGrid} title="Open" sub="Its files, tools and people" next onPress={openIt} />
          <Row icon={ClipboardList} title="Assign work" next={lead} disabledWhy={lead ? undefined : 'Project leads and up hand out work.'} onPress={() => onAssign(x.id)} />
          <Row
            icon={Users}
            title="Add a person"
            next={lead}
            disabledWhy={lead ? undefined : 'Project leads and up add people.'}
            onPress={() => {
              void sheetRef.current?.dismiss()
              router.push({ pathname: '/project-settings/[projectId]/members', params: { projectId: x.id, add: '1' } })
            }}
          />
        </Group>
        <Group label="On this phone">
          <SwitchRow
            icon={HardDriveDownload}
            title="Keep on this phone"
            sub={kept ? 'Opens and edits with no signal' : 'Downloads the text so it opens with no signal'}
            value={kept}
            onChange={(on) => {
              if (on) {
                openIt()
                void session.openProject(x.id).then((s) => s && notify(`${x.name} is kept on this phone.`))
              } else {
                const r = session.removeKept(x.id)
                if (r.ok) removeProjectRecordings(x.id)
                notify(r.ok ? 'Removed from this phone. It downloads again when you open it.' : (r.reason ?? ''))
              }
            }}
          />
        </Group>
        <Group>
          <Row icon={Archive} title="Archive project" tone="danger" disabledWhy={atLeast(x.role, 'maintainer') ? undefined : 'A project’s Maintainers and Owners archive it.'} onPress={archive} />
        </Group>
      </View>
    </Sheet>
    {choice.sheet}
    </>
  )
}
