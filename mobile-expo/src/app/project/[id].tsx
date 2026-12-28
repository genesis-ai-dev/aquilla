'use no memo'
// The React Compiler would cache what this reads from the session and project stores, whose objects never change
// identity; it re-renders on every store change instead (useSession subscribes).

// A project (Dec 12, Sam: "like the laptop"): its languages and progress, the connection line, the files in their
// groups (a file with several chapters opens them in place), then the laptop sidebar's list: Overview, Agent,
// Comments, Terminology, Recently deleted, Export, Keep on this phone, Project settings. Pull down to refresh.
// Opening: the copy on the phone, or a download of its record and file list, then each file's lines one at a time
// while the list is already on screen. The download shows one clean bar and what it is doing, never "0 of 2 files"
// (meeting Dec 14).

import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, Card, Spinner, type BottomSheetRef } from 'heroui-native'
import {
  Bot,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FileText,
  FolderInput,
  HardDriveDownload,
  Info,
  LayoutGrid,
  MessagesSquare,
  Pencil,
  Plus,
  Settings,
  Share,
  Trash2,
  WifiOff,
} from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Icon, IconBadge } from '../../components/Icon'
import { NumbersPending, ProgressBar, projectNumbers } from '../../components/ProgressBar'
import { useRealRefresh } from '../../components/refresh'
import { Group, Hint, Row, SwitchRow } from '../../components/rows'
import { Sheet } from '../../components/Sheet'
import { SyncStatus } from '../../components/SyncStatus'
import { notify } from '../../components/toast'
import { DELIVERS_NAME, ROLE_NAME } from '../../data/server'
import type { ProjectStore } from '../../data/store'
import { fileTitle, openThreads } from '../../data/types'
import { useApp, useSession } from '../../state/app'
import { removeProjectRecordings } from '../../platform/audio'
import { openFile } from '../../state/open'
import { plural } from '../../data/words'
import { useChoice, useTextEdit } from '../../components/settings/parts'
import { atLeast } from '../../data/server'
import { useTextWork } from '../../state/textWork'
import { holdMenu } from '../../components/hold'
import { RowsSkeleton } from '../../components/Skeletons'

type Item = { kind: 'group'; key: string; name: string; count: number; closed: boolean } | { kind: 'file'; key: string; fileId: string } | { kind: 'chapter'; key: string; fileId: string; chapterId: string }

/** Choice keys in Move to a group that can't be a group's name. */
const NO_GROUP = '\u0000none'
const NEW_GROUP = '\u0000new'

export default function Project() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const session = useSession()
  const router = useRouter()
  const real = useRealRefresh()
  const [openFiles, setOpenFiles] = useState<Record<string, boolean>>({})
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({})
  const [menuFile, setMenuFile] = useState<string | undefined>(undefined)
  const fileSheet = useRef<BottomSheetRef>(null)
  const summary = session.projectById(id)
  const open = session.open
  const store = open.kind === 'open' && open.projectId === id ? session.project : undefined

  useEffect(() => {
    if (!(open.kind === 'downloading' && open.projectId === id)) void session.openProject(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, id])

  const tw = useTextWork()
  const files = store ? Object.values(store.project.files) : []
  const edit = useTextEdit()
  const choice = useChoice()
  const summaries = session.filesOf(id)
  // A group or name changed on this phone shows at once, before the server's list has it
  const groupOf = (fileId: string) => {
    const mine = tw.fileGroup(id, fileId)
    return mine !== undefined ? mine || 'Files' : summaries.find((f) => f.id === fileId)?.group || 'Files'
  }
  // A file leads with the name the computer shows first, its stored name (q318, Sam Dec 17), or the one given on this
  // phone; the other name (the book in the translation, "Gohu") sits under it when it differs
  const nameOf = (fileId: string) => tw.fileName(id, fileId) ?? summaries.find((f) => f.id === fileId)?.name
  const role = summary?.role ?? store?.me.role ?? 'viewer'
  const fileWhy = atLeast(role, 'contributor') ? undefined : `Contributors and up rename and group files. You are ${ROLE_NAME[role].toLowerCase()} here.`
  const renameFile = (fileId: string, now: string) =>
    edit.open({ title: 'Rename file', value: now, label: 'Name' }, (t) => {
      if (t && t !== now) notify(tw.rename(id, fileId, t))
    })
  const moveFile = (fileId: string) => {
    const now = groupOf(fileId)
    const known = [...new Set([...summaries.map((f) => f.group), ...files.map((f) => groupOf(f.id))].filter((g) => g && g !== 'Files'))]
    choice.open(
      { title: 'Move to a group', sub: 'Groups in this project', value: now === 'Files' ? NO_GROUP : now, options: [...known.map((g) => ({ key: g, label: g })), { key: NO_GROUP, label: 'No group' }, { key: NEW_GROUP, label: 'A new group…' }] },
      (k) => {
        if (k === NEW_GROUP) edit.open({ title: 'New group', value: '', label: 'Group name', placeholder: 'e.g. Gospels' }, (t) => t && notify(tw.moveToGroup(id, fileId, t)))
        else if (k !== now) notify(tw.moveToGroup(id, fileId, k === NO_GROUP ? null : k))
      },
    )
  }
  const groups = [...new Set(files.map((f) => groupOf(f.id)))]
  const items: Item[] = []
  for (const g of groups) {
    const inGroup = files.filter((f) => groupOf(f.id) === g)
    const closed = !!closedGroups[g]
    if (groups.length > 1 || g !== 'Files') items.push({ kind: 'group', key: `g:${g}`, name: g, count: inGroup.length, closed })
    if (closed) continue
    for (const f of inGroup) {
      items.push({ kind: 'file', key: f.id, fileId: f.id })
      if (openFiles[f.id]) for (const c of f.chapterIds) items.push({ kind: 'chapter', key: c, fileId: f.id, chapterId: c })
    }
  }
  const later = (what: string) => notify(`The project is still downloading; ${what} once it’s here.`)
  const { ui } = useApp()
  const go = (fileId: string, chapterId?: string) => store && void openFile(session, ui, router, store, fileId, chapterId)

  const header = (
    <View className="gap-3 px-4 pb-2">
      {summary ? (
        <View className="gap-2">
          <Text className="font-sans text-sm leading-5 text-muted">
            {`${summary.sourceLanguage ? `${summary.sourceLanguage} → ` : ''}${summary.targetLanguage || 'Language not set'} · ${DELIVERS_NAME[summary.delivers]} · you are ${ROLE_NAME[summary.role].toLowerCase()}`}
          </Text>
          <ProjectBars projectId={id} />
        </View>
      ) : null}
      <SyncStatus />
      {open.kind === 'downloading' && open.projectId === id ? <DownloadCard what={open.what} done={open.done} total={open.total} /> : null}
      {store ? <LinesCard store={store} /> : null}
      {open.kind === 'failed' && open.projectId === id ? (
        <Card className="gap-3">
          <View className="flex-row gap-3">
            <Icon icon={open.isOffline ? WifiOff : CircleAlert} tone="warning" />
            <Text className="flex-1 font-sans text-base leading-6 text-foreground">{open.message}</Text>
          </View>
          <Button isDisabled={!session.canReach} onPress={() => void session.openProject(id)}>
            Try again
          </Button>
        </Card>
      ) : null}
      {store && files.length === 0 ? <Hint>This project has no files yet.</Hint> : null}
      {/* The file list until the project is open on this phone (a download shows its own card) */}
      {!store && (open.kind === 'none' || (open.kind === 'open' && open.projectId === id)) ? <RowsSkeleton rows={4} /> : null}
      {/* Another project was opened over this page: its files come back with one tap, not an endless skeleton */}
      {open.kind !== 'none' && open.projectId !== id ? (
        <Button variant="secondary" onPress={() => void session.openProject(id)}>
          Open this project’s files
        </Button>
      ) : null}
    </View>
  )

  const comments = store ? Object.values(store.project.lines).reduce((n, l) => n + openThreads(l), 0) : 0
  const kept = session.isKept(id)
  const footer = (
    <View className="gap-4 px-4 pb-10 pt-4">
      <Group label="Project">
        <Row icon={LayoutGrid} title="Overview" next onPress={() => router.push({ pathname: '/overview/[projectId]', params: { projectId: id } })} />
        <Row icon={Bot} tone="ai" title="Agent" next onPress={() => (store ? router.push({ pathname: '/agent', params: { projectId: id } }) : later('the agent reads it'))} />
        <Row icon={MessagesSquare} title="Comments" right={comments ? `${comments} open` : undefined} next onPress={() => (store ? router.push({ pathname: '/comments/[projectId]', params: { projectId: id } }) : later('its comments come with it'))} />
        <Row icon={BookOpen} title="Terminology" right={tw.terms(id) ? String(tw.terms(id)!.length) : undefined} next onPress={() => router.push({ pathname: '/terms/[projectId]', params: { projectId: id } })} />
        <Row icon={Trash2} title="Recently deleted" next onPress={() => router.push({ pathname: '/deleted', params: { projectId: id } })} />
        <Row icon={Share} title="Export" next onPress={() => (store ? router.push({ pathname: '/export/[projectId]', params: { projectId: id } }) : later('export reads it'))} />
      </Group>
      <Group>
        <SwitchRow
          icon={HardDriveDownload}
          title="Keep on this phone"
          sub={kept ? 'Opens with no signal' : 'Download it to work offline'}
          value={kept}
          onChange={(v) => {
            if (v) void session.openProject(id)
            else {
              const r = session.removeKept(id)
              if (r.ok) removeProjectRecordings(id)
              if (!r.ok) notify(r.reason ?? 'It couldn’t be removed.')
              else router.back()
            }
          }}
        />
        <Row icon={Settings} title="Project settings" next onPress={() => router.push({ pathname: '/project-settings/[projectId]', params: { projectId: id } })} />
      </Group>
    </View>
  )

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen
        options={{
          title: summary?.name ?? store?.project.name ?? 'Project',
          // + Import: a source text, a translation or recordings
          headerRight: () => (
            <Button variant="ghost" size="sm" isIconOnly accessibilityLabel="Import" onPress={() => (store ? router.push({ pathname: '/import/[projectId]', params: { projectId: id } }) : later('import matches lines'))}>
              <Icon icon={Plus} size={24} tone="foreground" />
            </Button>
          ),
        }}
      />
      <LegendList
        data={items}
        keyExtractor={(x) => x.key}
        getItemType={(x) => x.kind}
        estimatedItemSize={64}
        recycleItems
        extraData={store?.getRevision()}
        refreshing={real.refreshing}
        onRefresh={() => void real.refresh()}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        contentContainerStyle={{ paddingTop: 8 }}
        renderItem={({ item }) => {
          if (!store) return null
          if (item.kind === 'group')
            return (
              <Pressable accessibilityRole="button" onPress={() => setClosedGroups({ ...closedGroups, [item.name]: !item.closed })} className="mt-3 flex-row items-center gap-2 px-5 py-2">
                <Icon icon={item.closed ? ChevronRight : ChevronDown} size={16} />
                <Text className="flex-1 font-sans text-sm font-semibold leading-5 text-muted">{item.name}</Text>
                <Text className="font-sans text-sm leading-5 text-muted">{`${item.count} ${item.count === 1 ? 'file' : 'files'}`}</Text>
              </Pressable>
            )
          if (item.kind === 'chapter') return <ChapterRow store={store} chapterId={item.chapterId} onPress={() => go(item.fileId, item.chapterId)} />
          return (
            <FileRow
              store={store}
              fileId={item.fileId}
              name={nameOf(item.fileId)}
              expanded={!!openFiles[item.fileId]}
              onOpen={() => go(item.fileId)}
              onExpand={() => setOpenFiles({ ...openFiles, [item.fileId]: !openFiles[item.fileId] })}
              onMenu={() => {
                setMenuFile(item.fileId)
                fileSheet.current?.present()
              }}
            />
          )
        }}
      />
      <FileSheet
        sheet={fileSheet}
        store={store}
        fileId={menuFile}
        name={menuFile ? nameOf(menuFile) : undefined}
        group={menuFile ? groupOf(menuFile) : undefined}
        why={fileWhy}
        onOpen={(f) => go(f)}
        onRename={renameFile}
        onMove={moveFile}
      />
      {edit.sheet}
      {choice.sheet}
    </View>
  )
}

function ProjectBars({ projectId }: { projectId: string }) {
  const session = useSession()
  const x = session.projectById(projectId)
  const numbers = session.numbersOf(projectId)
  // A project opened straight from Recent or a link asks for its numbers here
  useEffect(() => {
    if (numbers !== 'known' && session.canReach) void session.loadProgress(projectId)
  }, [numbers === 'known', session.canReach, session, projectId])
  if (!x) return null
  const s = projectNumbers(session.filesOf(projectId))
  const pct = (a: number) => Math.round((a / Math.max(1, s.n)) * 100)
  if (numbers !== 'known') return <NumbersPending state={numbers} bars={x.delivers === 'both' ? 2 : 1} offline={!session.canReach} />
  return (
    <View className="gap-1.5">
      {x.delivers !== 'audio' ? <ProgressBar done={s.v} waiting={s.t - s.v} total={s.n} /> : null}
      {x.delivers !== 'text' ? <ProgressBar done={s.aok} waiting={s.rec - s.aok} total={s.n} audio /> : null}
      <View className="flex-row flex-wrap gap-x-3">
        {x.delivers !== 'audio' ? <Text className="font-sans text-sm font-semibold leading-5 text-accent">{`Text ${pct(s.v)}% validated`}</Text> : null}
        {x.delivers !== 'text' ? <Text className="font-sans text-sm font-semibold leading-5 text-audio">{`Recordings ${pct(s.aok)}% approved`}</Text> : null}
      </View>
    </View>
  )
}

/** Opening a project that isn't on the phone yet: one bar and what it's doing now. */
function DownloadCard({ what, done, total }: { what: string; done: number; total: number }) {
  const known = total > 1
  return (
    <Card className="gap-3">
      <View className="flex-row items-center gap-3">
        <Spinner size="sm" />
        <View className="flex-1">
          <Card.Title>Downloading to this phone</Card.Title>
          <Card.Description numberOfLines={1}>{what || 'Getting the file list'}</Card.Description>
        </View>
        {known ? <Text className="font-sans text-sm leading-5 text-muted">{`${Math.round((done / total) * 100)}%`}</Text> : null}
      </View>
      {known ? <ProgressBar done={done} waiting={0} total={total} /> : null}
      <Text className="font-sans text-xs leading-4 text-muted">If the signal drops, it carries on where it stopped.</Text>
    </Card>
  )
}

/** After the file list: each file's lines come in one at a time; one bar for all of them, gone when they're in. */
function LinesCard({ store }: { store: ProjectStore }) {
  const ids = Object.keys(store.project.files)
  const waiting = ids.filter((f) => store.fileState(f).kind !== 'ready')
  const failed = ids.filter((f) => store.fileState(f).kind === 'failed')
  if (waiting.length === 0) return null
  if (failed.length > 0 && failed.length === waiting.length)
    return (
      <Card className="gap-3">
        <View className="flex-row gap-3">
          <Icon icon={CircleAlert} tone="warning" />
          <Text className="flex-1 font-sans text-base leading-6 text-foreground">Some files’ lines didn’t come in.</Text>
        </View>
        <Button variant="secondary" onPress={() => store.retryFiles()}>
          Try again
        </Button>
      </Card>
    )
  const ready = ids.length - waiting.length
  const now = waiting.find((f) => store.fileState(f).kind === 'loading')
  const name = now ? (store.project.files[now] ? fileTitle(store.project.files[now]) : undefined) : undefined
  return (
    <Card className="gap-3">
      <View className="flex-row items-center gap-3">
        <Spinner size="sm" />
        <View className="flex-1">
          <Card.Title>Getting the lines</Card.Title>
          <Card.Description numberOfLines={1}>{name ? `Now: ${name}. Open any file meanwhile.` : 'Open any file meanwhile.'}</Card.Description>
        </View>
        <Text className="font-sans text-sm leading-5 text-muted">{`${Math.round((ready / ids.length) * 100)}%`}</Text>
      </View>
      <ProgressBar done={ready} waiting={0} total={ids.length} />
    </Card>
  )
}

function fileNumbers(store: ProjectStore, fileId: string) {
  const f = store.project.files[fileId]!
  let v = 0
  let n = 0
  for (const c of f.chapterIds) {
    const st = store.chapterStats(c)
    v += st.validated
    n += st.total
  }
  return { v, n }
}

function FileRow({ store, fileId, name, expanded, onOpen, onExpand, onMenu }: { store: ProjectStore; fileId: string; name?: string; expanded: boolean; onOpen: () => void; onExpand: () => void; onMenu: () => void }) {
  const f = store.project.files[fileId]
  if (!f) return null
  const st = store.fileState(fileId)
  const { v, n } = fileNumbers(store, fileId)
  const many = f.chapterIds.length > 1
  const title = name ?? fileTitle(f)
  // The other name, when it says something the title doesn't
  const other = [fileTitle(f), f.book].find((n) => n && n.trim().toLowerCase() !== title.trim().toLowerCase())
  const sub =
    st.kind === 'loading'
      ? 'Getting its lines…'
      : st.kind === 'waiting'
        ? 'Lines come next · tap to get them now'
        : st.kind === 'failed'
          ? `${st.message} Tap to try again.`
          : `${other ? `${other} · ` : ''}${many ? `${f.chapterIds.length} chapters · ` : ''}${n ? Math.round((v / n) * 100) : 0}% validated`
  return (
    <View className="mx-4 mb-2 flex-row items-center rounded-3xl bg-surface shadow-surface">
      <Pressable accessibilityRole="button" onPress={onOpen} onLongPress={onMenu} accessibilityHint="Hold for the file’s menu" {...holdMenu(onMenu)} className={`min-w-0 flex-1 flex-row items-center gap-3 rounded-3xl py-3 pl-4 active:bg-default ${many ? '' : 'pr-4'}`}>
        <IconBadge icon={FileText} tone="accent" size={40} />
        <View className="min-w-0 flex-1">
          {/* A long name wraps to a second line, then ends in … */}
          <Text className="font-sans text-[19px] font-semibold leading-[26px] text-foreground" numberOfLines={2}>
            {title}
          </Text>
          <Text className={`font-sans text-sm leading-5 ${st.kind === 'failed' ? 'text-warning' : 'text-muted'}`} numberOfLines={2}>
            {sub}
          </Text>
        </View>
        {st.kind === 'loading' ? <Spinner size="sm" /> : null}
      </Pressable>
      {many ? (
        <Pressable accessibilityRole="button" accessibilityLabel={expanded ? 'Hide chapters' : 'Show chapters'} onPress={onExpand} className="h-12 w-11 items-center justify-center">
          <Icon icon={expanded ? ChevronDown : ChevronRight} />
        </Pressable>
      ) : null}
    </View>
  )
}

function ChapterRow({ store, chapterId, onPress }: { store: ProjectStore; chapterId: string; onPress: () => void }) {
  const c = store.chapter(chapterId)
  const st = store.chapterStats(chapterId)
  return (
    <Pressable accessibilityRole="button" onPress={onPress} className="mx-4 mb-2 ml-12 min-h-12 flex-row items-center gap-3 rounded-2xl bg-surface px-4 active:opacity-70">
      <Text className="min-w-0 flex-1 font-sans text-base leading-6 text-foreground" numberOfLines={1}>
        {c.title}
      </Text>
      <Text className={`font-sans text-sm leading-5 ${st.total && st.validated === st.total ? 'font-semibold text-progress-text-validated' : 'text-muted'}`}>{`${st.validated}/${st.total}`}</Text>
      <View className="w-14">
        <ProgressBar done={st.validated} waiting={0} total={st.total} />
      </View>
    </Pressable>
  )
}

/** A file's ⋯: its details, and what is done on a computer for now. */
function FileSheet({ sheet, store, fileId, name, group, why, onOpen, onRename, onMove }: { sheet: React.RefObject<BottomSheetRef | null>; store?: ProjectStore; fileId?: string; name?: string; group?: string; why?: string; onOpen: (fileId: string) => void; onRename: (fileId: string, now: string) => void; onMove: (fileId: string) => void }) {
  const f = fileId ? store?.project.files[fileId] : undefined
  const nums = f && store && fileId ? fileNumbers(store, fileId) : { v: 0, n: 0 }
  const close = (then: () => void) => {
    void sheet.current?.dismiss()
    then()
  }
  return (
    <Sheet sheetRef={sheet} title={f ? (name ?? fileTitle(f)) : 'File'} sub={f ? `${plural(nums.n, 'line')} · ${plural(f.chapterIds.length, 'chapter')}` : undefined}>
      {f && fileId ? (
        <Group>
          <Row
            icon={FileText}
            title="Open"
            onPress={() => {
              void sheet.current?.dismiss()
              onOpen(fileId)
            }}
          />
          <Row icon={Info} title="Details" sub={`${nums.v} of ${nums.n} validated · ${f.sourceLanguage} → ${f.targetLanguage}`} />
          <Row icon={Pencil} title="Rename" disabledWhy={why} onPress={() => close(() => onRename(fileId, name ?? fileTitle(f)))} />
          <Row icon={FolderInput} title="Move to a group" right={group} disabledWhy={why} onPress={() => close(() => onMove(fileId))} />
        </Group>
      ) : null}
    </Sheet>
  )
}
