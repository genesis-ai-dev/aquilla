'use no memo'
// A project's page (Dec 12, Sam: "like the laptop"): the laptop's top bar and sidebar on one screen. + Import and
// Project settings at the top right (People are Settings → Members there); the Live and Synced chips, which open the
// Connection and Pending changes popups; the files in their groups; the laptop sidebar's list (Overview, Voices,
// Agent, Comments, Terminology, Recently deleted, Export); and you, with Preferences. Pull down to refresh.

import { useLayoutEffect, useMemo, useEffect, useState } from 'react'
import { createListDataSource, List, useSafeAreaInsets, View, type ListItem } from 'nitro-ui-renderer'
import { metrics, usePalette } from '../../design/aquilla'
import { useSession } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { DELIVERS_NAME, ROLE_NAME } from '../../data/server'
import { openThreads } from '../../data/types'
import { Icon } from '../../ui/Icon'
import { Avatar, BigButton, Pressable, RoundButton } from '../../ui/parts'
import { T } from '../../ui/T'
import { Group, Hint, Row, SheetScreen } from '../../ui/sheet'
import { ListRow, Page, Panel, ProgressBar, Section, TabDock } from '../../ui/frame'
import { ToastView, useRealRefresh } from '../common'
import { useUi } from '../../app/state'
import { firstOpenChapter, showChapter } from '../getin/open'
import { ProjectProgress } from '../frame/TabsScreen'
import { ConnectionChips, ConnectionPopup, type ChipKind } from '../connection'

type Items = { body: { rev: number } }

export function ProjectScreen() {
  const { projectId } = useParams('Project')
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const real = useRealRefresh()
  const [chip, setChip] = useState<ChipKind | undefined>(undefined)
  const x = session.projectById(projectId)
  const open = session.open
  const store = open.kind === 'open' && open.projectId === projectId ? session.project : undefined

  useLayoutEffect(() => {
    if (!store && !(open.kind === 'downloading' && open.projectId === projectId)) void session.openProject(projectId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  const back = () => (nav.canGoBack() ? nav.goBack() : nav.reset({ index: 0, routes: [{ name: 'Tabs' }] }))
  const name = store?.project.name ?? x?.name ?? 'Project'
  const later = (what: string) => uiStore.toast(`The project is still downloading; ${what} once it’s here.`)

  // The page is one List row, so it gets the List's pull to refresh (ScrollView has none)
  const dataSource = useMemo(() => createListDataSource<Items>({ isContentEqualByType: { body: () => false } }), [])
  const rev = (store?.getRevision() ?? 0) + session.getRevision()
  useEffect(() => {
    dataSource.replaceData([{ type: 'body', key: 'body', data: { rev } }] as ListItem<Items>[])
  }, [dataSource, rev])
  const renderers = useMemo(() => ({ body: () => <ProjectBody projectId={projectId} /> }), [projectId])

  return (
    <Page>
      <View layout={{ height: metrics.headerHeight, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 12 }}>
        <RoundButton icon="chevron-left" onPress={back} />
        <View layout={{ flex: 1, minWidth: 0 }}>
          <T t="headerTitle" color={p.ink} numberOfLines={1}>{name}</T>
          {x ? <T t="headerSub" color={p.quiet} numberOfLines={1} layout={{ marginTop: 2 }}>{x.targetLanguage || 'Language not set'}</T> : null}
        </View>
        <Pressable onPress={() => (store ? nav.navigate('Import', { projectId }) : later('import matches lines'))} pressedScale={0.9} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="plus" size={24} color={p.ink} />
        </Pressable>
        <Pressable onPress={() => nav.navigate('ProjectSettings', { projectId })} pressedScale={0.9} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="settings" size={22} color={p.ink} />
        </Pressable>
      </View>
      <View layout={{ paddingHorizontal: 16, paddingBottom: 4 }}>
        <ConnectionChips open={chip} onOpen={setChip} />
      </View>
      <List
        dataSource={dataSource}
        renderers={renderers}
        estimatedItemSize={900}
        contentPadding={{ left: metrics.gutter, right: metrics.gutter, top: 4, bottom: insets.bottom + 150 }}
        refreshControl={{ refreshing: real.refreshing, tintColor: p.blue, onRefresh: () => void real.refresh() }}
        layout={{ flex: 1 }}
      />
      {chip ? <ConnectionPopup kind={chip} top={metrics.headerHeight + 46} onClose={() => setChip(undefined)} /> : null}
      <TabDock tab={undefined} onTab={(t) => nav.navigate('Tabs', { tab: t })} />
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}

function ProjectBody({ projectId }: { projectId: string }) {
  const p = usePalette()
  const session = useSession()
  const [, uiStore] = useUi()
  const nav = useNav()
  const [openFiles, setOpenFiles] = useState<Record<string, boolean>>({})
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({})
  const x = session.projectById(projectId)
  const open = session.open
  const store = open.kind === 'open' && open.projectId === projectId ? session.project : undefined
  const summaries = session.filesOf(projectId)
  const groupOf = (fileId: string) => summaries.find((f) => f.id === fileId)?.group ?? 'Files'
  const files = store ? Object.values(store.project.files) : []
  const groups = [...new Set(files.map((f) => groupOf(f.id)))]
  const comments = store ? Object.values(store.project.lines).reduce((n, l) => n + openThreads(l), 0) : 0
  const later = (what: string) => uiStore.toast(`The project is still downloading; ${what} once it’s here.`)
  const me = session.me

  const openFile = async (fileId: string, chapterId?: string) => {
    if (!store) return
    // A file whose lines aren't on the phone yet: read them now (ahead of the rest), then open it
    const st = store.fileState(fileId)
    if (st.kind !== 'ready') {
      if (st.kind !== 'loading') uiStore.toast('Getting this file’s lines…')
      const r = await store.loadFile(fileId)
      if (!r.ok) return uiStore.toast(r.reason)
      if (session.project !== store) return
    }
    const ch = chapterId ?? firstOpenChapter(store, fileId)
    if (!ch) return uiStore.toast('This file has no lines yet.')
    showChapter(session, uiStore, store, fileId, ch)
    nav.navigate('Work')
  }
  const chevron = <Icon name="chevron-right" size={18} color={p.quiet} />
  const rightText = (t: string) => <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><T t="listSub" color={p.quiet} numberOfLines={1}>{t}</T>{chevron}</View>
  const computer = (title: string, text: string) => () => nav.navigate('Elsewhere', { title, text })

  return (
    <View>
      <View layout={{ paddingHorizontal: 8, paddingBottom: 2 }}>
        {x ? <T t="listSub" color={p.quiet}>{`${x.sourceLanguage ? `From ${x.sourceLanguage} · ` : ''}delivers ${DELIVERS_NAME[x.delivers].toLowerCase()} · you are ${ROLE_NAME[x.role].toLowerCase()}`}</T> : null}
        {x ? <ProjectProgress p={x} bare /> : null}
      </View>

      {open.kind === 'downloading' && open.projectId === projectId ? (
        <Panel>
          <View layout={{ padding: 18 }}>
            <T t="listTitle" color={p.ink}>Downloading to this phone…</T>
            <T t="listSub" color={p.quiet} layout={{ marginTop: 2, marginBottom: 10 }}>{open.what ? `${open.what} · ${open.done} of ${open.total} files` : 'Getting the file list'}</T>
            <ProgressBar done={open.done} waiting={0} total={open.total} />
            <T t="small" color={p.quiet} layout={{ marginTop: 10 }}>If the signal drops, it carries on where it stopped.</T>
          </View>
        </Panel>
      ) : null}
      {open.kind === 'failed' && open.projectId === projectId ? (
        <Panel>
          <View layout={{ padding: 18, gap: 12 }}>
            <View layout={{ flexDirection: 'row', gap: 10 }}>
              <Icon name={open.isOffline ? 'cloud-off' : 'circle-alert'} size={22} color={p.amber} />
              <T t="body" color={p.ink} layout={{ flex: 1 }}>{open.message}</T>
            </View>
            <BigButton label="Try again" tone="primary" small isDisabled={!session.canReach} onPress={() => void session.openProject(projectId)} layout={{ flex: 0 }} />
          </View>
        </Panel>
      ) : null}

      {store
        ? groups.map((g) => {
            const inGroup = files.filter((f) => groupOf(f.id) === g)
            const closed = closedGroups[g]
            return (
              <View key={g}>
                <Pressable onPress={() => setClosedGroups({ ...closedGroups, [g]: !closed })}>
                  <Section extra={<Icon name={closed ? 'chevron-right' : 'chevron-down'} size={16} color={p.quiet} />} right={<T t="listSub" color={p.quiet}>{`${inGroup.length} file${inGroup.length === 1 ? '' : 's'}`}</T>}>
                    {g}
                  </Section>
                </Pressable>
                {closed ? null : (
                  <Panel inset={52}>
                    {inGroup.map((f) => {
                      let v = 0
                      let n = 0
                      for (const c of f.chapterIds) {
                        const st = store.chapterStats(c)
                        v += st.validated
                        n += st.total
                      }
                      const expanded = openFiles[f.id]
                      const many = f.chapterIds.length > 1
                      const st = store.fileState(f.id)
                      const sub =
                        st.kind === 'loading'
                          ? 'Downloading its lines…'
                          : st.kind === 'waiting'
                            ? 'Lines come next · tap to get them now'
                            : st.kind === 'failed'
                              ? `${st.message} Tap to try again.`
                              : `${many ? `${f.chapterIds.length} chapters · ` : ''}${n ? Math.round((v / n) * 100) : 0}% validated`
                      return (
                        <View key={f.id}>
                          <View layout={{ flexDirection: 'row', alignItems: 'center' }}>
                            <Pressable onPress={() => void openFile(f.id)} layout={{ flex: 1, minWidth: 0, paddingVertical: 12, paddingLeft: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                              <Icon name="file-text" size={22} color={p.blue} />
                              <View layout={{ flex: 1, minWidth: 0 }}>
                                <T t="fileTitle" color={p.ink} numberOfLines={1}>{f.targetBook || f.book}</T>
                                <T t="listSub" color={st.kind === 'failed' ? p.amber : p.quiet} numberOfLines={2} layout={{ marginTop: 2 }}>{sub}</T>
                              </View>
                            </Pressable>
                            {/* Its chapters open in place; ⋯ holds the file's details */}
                            {many ? (
                              <Pressable onPress={() => setOpenFiles({ ...openFiles, [f.id]: !expanded })} layout={{ width: 40, height: 52, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={20} color={p.quiet} />
                              </Pressable>
                            ) : null}
                            <Pressable onPress={() => nav.navigate('FileRowMenu', { projectId, fileId: f.id })} layout={{ width: 40, height: 52, marginRight: 4, alignItems: 'center', justifyContent: 'center' }}>
                              <Icon name="ellipsis" size={20} color={p.quiet} />
                            </Pressable>
                          </View>
                          {expanded
                            ? f.chapterIds.map((c) => {
                                const st = store.chapterStats(c)
                                return (
                                  <Pressable key={c} onPress={() => void openFile(f.id, c)} layout={{ minHeight: 48, paddingLeft: 52, paddingRight: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                    <T t="row" color={p.ink} numberOfLines={1} layout={{ flex: 1, minWidth: 0 }}>{store.chapter(c).targetTitle || store.chapter(c).title}</T>
                                    <T t="rowSub" color={st.validated === st.total && st.total ? p.leaf : p.quiet}>{`${st.validated}/${st.total}`}</T>
                                    <ProgressBar done={st.validated} waiting={0} total={st.total} width={60} />
                                  </Pressable>
                                )
                              })
                            : null}
                        </View>
                      )
                    })}
                  </Panel>
                )}
              </View>
            )
          })
        : null}
      {store && files.length === 0 ? <Hint>This project has no files yet. Use + to import one.</Hint> : null}

      <Section>Project</Section>
      <Panel inset={52}>
        <ListRow plain icon="layout-grid" iconTone={p.slate} title="Overview" onPress={() => nav.navigate('Overview', { projectId })} right={chevron} />
        <ListRow plain icon="audio-lines" iconTone={p.plum} title="Voices" onPress={() => (store ? nav.navigate('Library') : later('its voices come with it'))} right={chevron} />
        <ListRow plain icon="bot" iconTone={p.violet} title="Agent" onPress={() => (store ? nav.navigate('Agent') : later('the agent reads it'))} right={chevron} />
        <ListRow plain icon="messages-square" iconTone={p.slate} title="Comments" onPress={() => (store ? nav.navigate('CommentsPage', { projectId }) : later('its comments come with it'))} right={comments ? rightText(`${comments} open`) : chevron} />
        <ListRow plain icon="book-open" iconTone={p.slate} title="Terminology" onPress={computer('Terminology', 'The project’s key terms and their agreed renderings. On the computer for now.')} right={rightText('Computer')} />
        <ListRow plain icon="trash-2" iconTone={p.slate} title="Recently deleted" onPress={computer('Recently deleted', 'Files deleted in the last 30 days, to bring back. On the computer for now.')} right={rightText('Computer')} />
        <ListRow plain icon="share" iconTone={p.slate} title="Export" onPress={() => (store ? nav.navigate('ProjectExport', { projectId }) : later('the export is made from it'))} right={chevron} />
      </Panel>

      <Section>You</Section>
      <Panel inset={52}>
        <Pressable onPress={() => nav.navigate('Prefs')} layout={{ minHeight: 56, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Avatar name={me?.username ?? 'you'} />
          <T t="listTitle" color={p.ink} numberOfLines={1} layout={{ flex: 1, minWidth: 0 }}>{me?.name || me?.username || 'You'}</T>
          {rightText('Preferences')}
        </Pressable>
      </Panel>
    </View>
  )
}

export function FileRowMenu() {
  const { fileId } = useParams('FileRowMenu')
  const session = useSession()
  const nav = useNav()
  const store = session.project
  const f = store?.project.files[fileId]
  if (!store || !f) return <SheetScreen title="File" onClose={() => nav.goBack()}><Hint>This file isn’t open.</Hint></SheetScreen>
  let v = 0
  let n = 0
  for (const c of f.chapterIds) {
    const s = store.chapterStats(c)
    v += s.validated
    n += s.total
  }
  return (
    <SheetScreen title={f.targetBook || f.book} sub={`${n} lines · ${f.chapterIds.length} chapter${f.chapterIds.length === 1 ? '' : 's'}`} onClose={() => nav.goBack()}>
      <Group>
        <Row icon="info" label="Details" sub={`${v} of ${n} validated · ${f.sourceLanguage} → ${f.targetLanguage}`} />
        <Row icon="pencil" label="Rename" disabledWhy="Renaming a file is done on a computer for now." />
        <Row icon="folder-input" label="Move to a group" disabledWhy="Groups are arranged on a computer for now." />
      </Group>
    </SheetScreen>
  )
}
