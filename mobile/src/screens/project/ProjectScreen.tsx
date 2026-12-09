'use no memo'
// Area 2, a project's page: its name and progress, four tiles (Overview, People, Comments, Agent), then its files
// in their groups. Tapping a file opens its first chapter that still has work (q202); the › before a file opens its
// chapter list in place. Opening the page downloads the project (resumable) or opens the copy on this phone.

import { useLayoutEffect, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { useApp, useSession } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { DELIVERS_NAME, ROLE_NAME } from '../../data/server'
import { openThreads } from '../../data/types'
import { Icon, type IconName } from '../../ui/Icon'
import { BigButton, Pressable, RoundButton } from '../../ui/parts'
import { T } from '../../ui/T'
import { Group, Hint, Row, SheetScreen } from '../../ui/sheet'
import { ListRow, Page, Panel, ProgressBar, Scroll, Section, TabDock } from '../../ui/frame'
import { ToastView } from '../common'
import { useUi } from '../../app/state'
import { firstOpenChapter, showChapter } from '../getin/open'
import { ProjectProgress } from '../frame/TabsScreen'

export function ProjectScreen() {
  const { projectId } = useParams('Project')
  const p = usePalette()
  const shadows = useShadows()
  const session = useSession()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const [openFiles, setOpenFiles] = useState<Record<string, boolean>>({})
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({})
  const x = session.projectById(projectId)
  const open = session.open
  const store = open.kind === 'open' && open.projectId === projectId ? session.project : undefined

  useLayoutEffect(() => {
    if (!store && !(open.kind === 'downloading' && open.projectId === projectId)) void session.openProject(projectId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  const back = () => (nav.canGoBack() ? nav.goBack() : nav.reset({ index: 0, routes: [{ name: 'Tabs' }] }))
  const name = store?.project.name ?? x?.name ?? 'Project'
  const summaries = session.filesOf(projectId)
  const groupOf = (fileId: string) => summaries.find((f) => f.id === fileId)?.group ?? 'Files'
  const files = store ? Object.values(store.project.files) : []
  const groups = [...new Set(files.map((f) => groupOf(f.id)))]
  const role = x?.role ?? 'contributor'
  const comments = store ? Object.values(store.project.lines).reduce((n, l) => n + openThreads(l), 0) : 0

  const tiles: [string, IconName, string, () => void][] = [
    ['Overview', 'layout-grid', '', () => nav.navigate('Overview', { projectId })],
    ['People', 'users', '', () => nav.navigate('People', { projectId })],
    ['Comments', 'message-square', comments ? String(comments) : '', () => (store ? nav.navigate('CommentsPage', { projectId }) : uiStore.toast('The project is still downloading; its comments come with it.'))],
    ['Agent', 'sparkles', '', () => (store ? nav.navigate('Agent') : uiStore.toast('The project is still downloading; the agent reads it once it’s here.'))],
  ]

  const openFile = (fileId: string, chapterId?: string) => {
    if (!store) return
    const ch = chapterId ?? firstOpenChapter(store, fileId)
    if (!ch) return uiStore.toast('This file has no lines yet.')
    showChapter(session, uiStore, store, fileId, ch)
    nav.navigate('Work')
  }

  return (
    <Page>
      <View layout={{ height: 56, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 12, paddingRight: 14 }}>
        <RoundButton icon="chevron-left" onPress={back} />
        <View layout={{ flex: 1 }} />
        <RoundButton icon="ellipsis" onPress={() => nav.navigate('ProjectMenu', { projectId })} />
      </View>
      <Scroll>
        <View layout={{ paddingHorizontal: 8, paddingBottom: 6 }}>
          <T t="projectTitle" color={p.ink}>{name}</T>
          <T t="listSub" color={p.quiet} layout={{ marginTop: 4 }}>{x ? `${x.targetLanguage || 'Language not set'}${x.sourceLanguage ? ` from ${x.sourceLanguage}` : ''} · delivers ${DELIVERS_NAME[x.delivers].toLowerCase()} · you are ${ROLE_NAME[x.role].toLowerCase()}` : ''}</T>
          {x ? <ProjectProgress p={x} bare /> : null}
        </View>
        <View layout={{ flexDirection: 'row', gap: 8, marginTop: 14, marginBottom: 4 }}>
          {tiles.map(([label, icon, badge, go]) => (
            <Pressable key={label} onPress={go} style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ flex: 1, minHeight: 82, alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 12, paddingHorizontal: 2 }}>
              <Icon name={icon} size={24} color={label === 'Agent' ? p.violet : p.blue} />
              <T t="tileBig" color={p.ink} align="center" numberOfLines={1}>{label}</T>
              {badge ? <T t="tileSub" color={p.blue} layout={{ position: 'absolute', top: 10, right: 16 }}>{badge}</T> : null}
            </Pressable>
          ))}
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
                    <Panel inset={56}>
                      {inGroup.map((f) => {
                        let v = 0
                        let n = 0
                        for (const c of f.chapterIds) {
                          const s = store.chapterStats(c)
                          v += s.validated
                          n += s.total
                        }
                        const expanded = openFiles[f.id]
                        return (
                          <View key={f.id}>
                            <View layout={{ flexDirection: 'row', alignItems: 'center' }}>
                              <Pressable onPress={() => setOpenFiles({ ...openFiles, [f.id]: !expanded })} layout={{ width: 48, height: 66, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={20} color={p.quiet} />
                              </Pressable>
                              <Pressable onPress={() => openFile(f.id)} layout={{ flex: 1, minWidth: 0, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                                <View layout={{ flex: 1, minWidth: 0 }}>
                                  <T t="fileTitle" color={p.ink} numberOfLines={1}>{f.targetBook || f.book}</T>
                                  <T t="listSub" color={p.quiet} layout={{ marginTop: 2 }}>{`${v} of ${n} validated${f.chapterIds.length > 1 ? ` · ${f.chapterIds.length} chapters` : ''}`}</T>
                                </View>
                                <ProgressBar done={v} waiting={0} total={n} width={80} />
                              </Pressable>
                              <Pressable onPress={() => nav.navigate('FileRowMenu', { projectId, fileId: f.id })} layout={{ width: 44, height: 44, marginRight: 4, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="ellipsis" size={20} color={p.quiet} />
                              </Pressable>
                            </View>
                            {expanded
                              ? f.chapterIds.map((c) => {
                                  const s = store.chapterStats(c)
                                  return (
                                    <Pressable key={c} onPress={() => openFile(f.id, c)} layout={{ minHeight: 48, paddingLeft: 56, paddingRight: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                      <T t="row" color={p.ink} layout={{ flex: 1 }}>{store.chapter(c).targetTitle || store.chapter(c).title}</T>
                                      <T t="rowSub" color={s.validated === s.total && s.total ? p.leaf : p.quiet}>{`${s.validated}/${s.total}`}</T>
                                      <ProgressBar done={s.validated} waiting={0} total={s.total} width={60} />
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
        {store ? (
          <Panel inset={56}>
            <ListRow plain icon="file-up" title="Import files" onPress={() => (store ? nav.navigate('Import', { projectId }) : uiStore.toast('The project is still downloading; import matches lines once it’s here.'))} right={<Icon name="chevron-right" size={20} color={p.quiet} />} />
            <ListRow plain icon="share" title="Export" onPress={() => (store ? nav.navigate('ProjectExport', { projectId }) : uiStore.toast('The project is still downloading; the export is made from it once it’s here.'))} right={<Icon name="chevron-right" size={20} color={p.quiet} />} />
          </Panel>
        ) : null}
        {store && files.length === 0 ? <Hint>This project has no files yet. Files are added on a computer.</Hint> : null}
      </Scroll>
      <TabDock tab={undefined} onTab={(t) => nav.navigate('Tabs', { tab: t })} />
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}

export function ProjectMenu() {
  const { projectId } = useParams('ProjectMenu')
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const x = session.projectById(projectId)
  const kept = session.isKept(projectId)
  const pal = usePalette()
  return (
    <SheetScreen title={x?.name ?? 'Project'} sub={x ? `${x.targetLanguage} · ${DELIVERS_NAME[x.delivers]}` : undefined} onClose={() => nav.goBack()}>
      <Group>
        <Row icon="refresh-cw" label="Bring in others’ changes" sub={session.canReach ? 'Checks the server now' : 'Waits until you’re back online'} onPress={() => {
          nav.goBack()
          void session.project?.syncNow()
          ui.toast(session.canReach ? 'Up to date.' : 'Offline: it checks when you’re back.')
        }} />
        <Row icon="wifi" label="Connection and data" rightIcon="chevron-right" onPress={() => {
          nav.goBack()
          nav.navigate('Data')
        }} />
        <Row icon="hard-drive" label="Kept on this phone" right={kept ? 'Yes' : 'No'} />
      </Group>
      <Group>
        <Row icon="folder-input" label="Import" rightIcon="chevron-right" onPress={() => {
          nav.goBack()
          nav.navigate('Import', { projectId })
        }} />
        <Row icon="share" label="Export" rightIcon="chevron-right" onPress={() => {
          nav.goBack()
          nav.navigate('ProjectExport', { projectId })
        }} />
        <Row icon="settings" label="Project settings" rightIcon="chevron-right" onPress={() => {
          nav.goBack()
          nav.navigate('ProjectSettings', { projectId })
        }} />
      </Group>
      <Group>
        <Row tint={pal.plum} icon="book-marked" label="Library" sub="Voices and recordings to place on lines" rightIcon="chevron-right" disabledWhy={session.project?.project.id === projectId ? undefined : 'Opens once this project is on the phone.'} onPress={() => {
          nav.goBack()
          nav.navigate('Library')
        }} />
      </Group>
    </SheetScreen>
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
