'use no memo'
// The three tabs in the dock (q197: Home, Inbox, You; no Library on the phone, Nov 30). One screen with the dock
// floating over it; switching tabs swaps the page in place, as the mock-up's tab dock does, and the stack above
// (a project, a file) pushes over all of it.

import { useLayoutEffect, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { useApp, useSession, useUi, useUpdates } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { aRole, DELIVERS_NAME, type NoticeKind, type ProjectSummary } from '../../data/server'
import { Icon, type IconName } from '../../ui/Icon'
import { BigButton, Dot, Pressable, RoundButton } from '../../ui/parts'
import { T } from '../../ui/T'
import { LineMarks, BigTitle, EmptyNote, ListRow, Page, Panel, ProgressBar, Scroll, SearchField, Section, TabDock, type Tab } from '../../ui/frame'
import { Segmented } from '../../ui/parts'
import { ToastView } from '../common'
import { openPlace } from '../getin/open'
import { ago } from '../../ui/format'
import { DataSaverRow } from '../connection'

export function TabsScreen() {
  const params = useParams('Tabs')
  const [tab, setTab] = useState<Tab>(params?.tab ?? 'home')
  const asked = params?.tab
  useLayoutEffect(() => {
    if (asked) setTab(asked)
  }, [asked])
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const session = useSession()
  useLayoutEffect(() => {
    if (session.isSignedIn && session.canReach && Date.now() - (session.listsAt ?? 0) > 30_000) void session.refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab])
  // System Back on Inbox or You goes to Home first, then leaves the app
  useLayoutEffect(() => {
    nav.setOptions({ onAndroidBackPress: tab !== 'home' ? () => setTab('home') : undefined })
  }, [nav, tab])
  return (
    <Page>
      {tab === 'home' ? <HomePage /> : tab === 'inbox' ? <InboxPage /> : <YouPage />}
      <TabDock tab={tab} onTab={setTab} />
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}

// ------------------------------------------------------------------ Home

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

export function projectNumbers(files: { lines: number; validated: number; translated: number; recorded?: number; approved?: number }[]) {
  const n = files.reduce((a, f) => a + f.lines, 0)
  const v = files.reduce((a, f) => a + f.validated, 0)
  const t = files.reduce((a, f) => a + f.translated, 0)
  const rec = files.reduce((a, f) => a + (f.recorded ?? 0), 0)
  const aok = files.reduce((a, f) => a + (f.approved ?? 0), 0)
  return { n, v, t, rec, aok }
}

/** Bars and words for a project (q201): blue text, plum recordings; the number is the part validated / approved. */
export function ProjectProgress({ p, bare }: { p: ProjectSummary; bare?: boolean }) {
  const pal = usePalette()
  const session = useSession()
  const s = projectNumbers(session.filesOf(p.id))
  const pct = (a: number) => Math.round((a / Math.max(1, s.n)) * 100)
  return (
    <View layout={{ marginTop: 8 }}>
      <View layout={{ gap: 5 }}>
        {p.delivers !== 'audio' ? <ProgressBar done={s.v} waiting={s.t - s.v} total={s.n} /> : null}
        {p.delivers !== 'text' ? <ProgressBar done={s.aok} waiting={s.rec - s.aok} total={s.n} audio /> : null}
      </View>
      {bare ? null : <View layout={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, marginTop: 6 }}>
        {p.delivers !== 'audio' ? <T t="pct" color={pal.blue}>{`Text ${pct(s.v)}% validated`}</T> : null}
        {p.delivers !== 'text' ? <T t="pct" color={pal.plum}>{`Recordings ${pct(s.aok)}% approved`}</T> : null}
      </View>}
    </View>
  )
}

function HomePage() {
  const p = usePalette()
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const [searching, setSearching] = useState(false)
  const [q, setQ] = useState('')
  const [legend, setLegend] = useState(false)
  const prefs = session.prefs
  const org = session.org
  const show = prefs.homeShow
  const all = session.projects.filter((x) => !x.archived)
  let list = show === 'all' ? all : show === 'shared' ? all.filter((x) => x.isNewlyShared) : all.filter((x) => x.orgId === org?.id)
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
  const recent = session.recent.filter((r) => show === 'all' || session.projectById(r.projectId)?.orgId === org?.id || !org)
  const first = recent[0]
  const assigned = session.assignments.filter((a) => show === 'all' || a.orgId === org?.id)
  const fileHits = ql
    ? all.flatMap((x) => session.filesOf(x.id).filter((f) => f.name.toLowerCase().includes(ql)).map((f) => ({ x, f }))).slice(0, 6)
    : []
  const sortWord = { recent: 'Recent', updated: 'Changed', name: 'A–Z', progress: 'Most done' }[prefs.homeSort]
  const go = (place: Parameters<typeof openPlace>[3]) => void openPlace(nav, session, ui, place)

  return (
    <View layout={{ flex: 1 }}>
      {/* .hd: the organization's name opens the organization sheet; search on the right */}
      <View layout={{ height: 56, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 12, paddingRight: 14 }}>
        <Pressable onPress={() => nav.navigate('OrgSheet')} layout={{ flex: 1, minWidth: 0, height: 44, flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 8 }}>
          <T t="orgSwitch" color={p.ink} numberOfLines={1} layout={{ flexShrink: 1 }}>{show === 'all' ? 'All organizations' : (org?.name ?? 'No organization yet')}</T>
          <Icon name="chevron-down" size={18} color={p.quiet} />
        </Pressable>
        <RoundButton
          icon={searching ? 'x' : 'search'}
          onPress={() => {
            setSearching(!searching)
            if (searching) setQ('')
          }}
        />
      </View>
      <Scroll>
        {searching ? (
          <View layout={{ marginBottom: 14 }}>
            <SearchField value={q} onChange={setQ} placeholder="Projects, files, languages, managers" />
          </View>
        ) : (
          <BigTitle>{`${greeting()}, ${session.me?.name ?? ''}`}</BigTitle>
        )}
        {session.listError ? (
          <Panel>
            <ListRow icon="circle-alert" iconTone={p.amber} title="The list didn’t load" sub={session.listError} onPress={() => (session.listError?.startsWith('Your session') ? nav.navigate('SignIn') : void session.refresh())} right={<T t="rowRightStrong" color={p.blue}>{session.listError.startsWith('Your session') ? 'Sign in' : 'Retry'}</T>} />
          </Panel>
        ) : null}
        {!ql && first ? (
          <View style={{ background: p.paper, cornerRadius: 24 }} layout={{ marginBottom: 14, overflow: 'hidden' }}>
            <Pressable onPress={() => go(first)} layout={{ paddingTop: 16, paddingHorizontal: 18, paddingBottom: 4 }}>
              <T t="pct" color={p.quiet}>Pick up where you left off</T>
              <T t="pickTitle" color={p.ink} layout={{ marginTop: 4 }}>{first.title}</T>
              <T t="meterCaption" color={p.quiet}>{`${first.projectName}${first.total ? ` · ${first.validated ?? 0} of ${first.total} validated` : ''}`}</T>
              {first.total ? (
                <View layout={{ marginTop: 12, marginBottom: 4 }}>
                  {first.marks ? <LineMarks marks={first.marks} /> : <ProgressBar done={first.validated ?? 0} waiting={0} total={first.total} />}
                </View>
              ) : null}
            </Pressable>
            <View layout={{ flexDirection: 'row', paddingTop: 10, paddingHorizontal: 14, paddingBottom: 14 }}>
              <BigButton label="Continue" tone="primary" small onPress={() => go(first)} />
            </View>
            {recent.slice(1, 3).map((r) => (
              <View key={`${r.projectId}/${r.chapterId}`}>
                <View style={{ background: p.line }} layout={{ height: 1 }} />
                <ListRow icon="book-open" title={r.title} sub={r.projectName} onPress={() => go(r)} />
              </View>
            ))}
            {recent.length > 1 ? (
              <View>
                <View style={{ background: p.line }} layout={{ height: 1 }} />
                <Pressable onPress={() => nav.navigate('RecentSheet')} layout={{ minHeight: 50, justifyContent: 'center', paddingHorizontal: 16 }}>
                  <T t="listTitle" color={p.blue}>All recent places</T>
                </Pressable>
              </View>
            ) : null}
          </View>
        ) : null}
        {!ql ? (
          <>
            <Section action={assigned.length > 2 ? `All ${assigned.length}` : undefined} onAction={() => nav.navigate('AssignedSheet')}>Assigned to you</Section>
            {assigned.length ? (
              <Panel>
                {assigned.slice(0, 2).map((a) => (
                  <ListRow key={a.id} round icon={a.what === 'record' ? 'mic' : a.what === 'validate' ? 'check' : 'pencil'} iconTone={a.what === 'record' ? p.plum : a.what === 'validate' ? p.leaf : p.blue} title={a.title} sub={a.sub} onPress={() => go(a.to)} />
                ))}
              </Panel>
            ) : (
              <Panel>
                <T t="hint" color={p.quiet} align="center" layout={{ paddingVertical: 18, paddingHorizontal: 16 }}>{`Nothing is assigned to you in ${org?.name ?? 'this organization'}. You’re ${org ? aRole(org.role) : 'a member'} here.`}</T>
              </Panel>
            )}
          </>
        ) : null}
        {fileHits.length > 0 ? (
          <>
            <Section>Files and chapters</Section>
            <Panel>
              {fileHits.map(({ x, f }) => (
                <ListRow key={x.id + f.id} icon="book-open" title={f.name} sub={x.name} onPress={() => go({ projectId: x.id, fileId: f.id })} />
              ))}
            </Panel>
          </>
        ) : null}
        <Section
          extra={
            <Pressable onPress={() => setLegend(!legend)} style={{ background: legend ? p.tint : undefined, cornerRadius: 12 }} layout={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="info" size={17} color={legend ? p.blue : p.quiet} />
            </Pressable>
          }
          action={`${show === 'org' ? 'All' : show === 'all' ? 'Everywhere' : 'Shared'} · ${sortWord}`}
          onAction={() => nav.navigate('HomeFilterSheet')}
          chevron
          right={
            <Pressable onPress={() => ui.toast('New projects are made on a computer for now: they need a source text, languages and a team.')} layout={{ height: 44, marginLeft: 14, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Icon name="plus" size={18} color={p.blue} />
              <T t="section" color={p.blue}>New</T>
            </Pressable>
          }
        >
          Projects
        </Section>
        {legend ? <T t="hint" color={p.slate} layout={{ paddingHorizontal: 8, paddingBottom: 10 }}>Blue is text, plum is recordings. The number is the part validated (text) or approved (recordings). On the bar, the solid part is done and the faint part waits for a check.</T> : null}
        {list.length ? (
          <Panel>
            {list.map((x) => (
              <ProjectRow key={x.id} x={x} showOrg={show === 'all'} />
            ))}
          </Panel>
        ) : (
          <Panel>
            <T t="body" color={p.quiet} align="center" layout={{ padding: 28 }}>
              {ql ? `No project matches “${q}”.` : session.isRefreshing ? 'Loading your projects…' : show !== 'org' ? 'No project fits these filters.' : `No projects in ${org?.name ?? 'this organization'} yet.`}
            </T>
          </Panel>
        )}
        {session.listsAt && !session.canReach ? <T t="small" color={p.quiet} align="center">{`Lists as of ${ago(session.listsAt)}. They refresh when you’re back online.`}</T> : null}
      </Scroll>
    </View>
  )
}

function ProjectRow({ x, showOrg }: { x: ProjectSummary; showOrg: boolean }) {
  const p = usePalette()
  const session = useSession()
  const nav = useNav()
  const kept = session.isKept(x.id)
  const sub = `${showOrg ? `${x.orgName} · ` : ''}${x.targetLanguage || 'Language not set'} · ${DELIVERS_NAME[x.delivers]}${x.isNewlyShared ? ' · shared with you' : ''}${kept ? ' · on this phone' : ''}`
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'flex-start', paddingRight: 4 }}>
      <Pressable onPress={() => nav.navigate('Project', { projectId: x.id })} layout={{ flex: 1, minWidth: 0, paddingVertical: 12, paddingLeft: 16 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <T t="listTitle" color={p.ink} layout={{ flexShrink: 1 }}>{x.name}</T>
          {x.isNewlyShared ? <T t="pct" color={p.blue}>New</T> : null}
        </View>
        <T t="listSub" color={p.quiet} layout={{ marginTop: 2 }}>{sub}</T>
        {!session.canReach && !kept ? <T t="pct" color={p.amber} layout={{ marginTop: 2 }}>Not on this phone: opens when you’re back online</T> : null}
        <ProjectProgress p={x} />
      </Pressable>
      <Pressable onPress={() => nav.navigate('ProjectRowMenu', { projectId: x.id })} layout={{ width: 44, height: 44, marginTop: 8, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="ellipsis" size={22} color={p.quiet} />
      </Pressable>
    </View>
  )
}

// ------------------------------------------------------------------ Inbox

const KIND: Record<NoticeKind, [IconName, 'blue' | 'plum' | 'leaf']> = { mention: ['at-sign', 'blue'], reply: ['message-square', 'blue'], assign: ['clipboard-list', 'plum'], validate: ['check-check', 'leaf'] }

function InboxPage() {
  const p = usePalette()
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const [unreadOnly, setUnreadOnly] = useState(false)
  const notices = session.notices.filter((n) => !unreadOnly || !n.read)
  const orgName = (id: string) => session.orgs.find((o) => o.id === id)?.name ?? 'Aquilla'
  return (
    <Scroll>
      <BigTitle right={<Pressable onPress={() => nav.navigate('InboxMenu')} layout={{ height: 42, paddingHorizontal: 14, justifyContent: 'center' }}><T t="headerButton" color={p.blue}>Edit</T></Pressable>}>Inbox</BigTitle>
      <View layout={{ paddingBottom: 12 }}>
        <Segmented options={[{ key: 'a', label: 'Everything' }, { key: 'u', label: `Unread (${session.unreadCount})` }]} value={unreadOnly ? 'u' : 'a'} onChange={(k) => setUnreadOnly(k === 'u')} />
      </View>
      {session.invitations.length ? <Panel>
        <ListRow round icon="mail" title="Invitations" sub={session.invitations.length ? `${session.invitations.length} waiting for you` : 'None waiting'} onPress={() => nav.navigate('InvitationsSheet')} right={<Icon name="chevron-right" size={20} color={p.quiet} />} />
      </Panel> : null}
      {notices.length ? (
        <Panel inset={66}>
          {notices.map((n) => {
            const [icon, tone] = KIND[n.kind]
            return (
              <View key={n.id} layout={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                <Pressable
                  onPress={() => {
                    session.markNotice(n.id, true)
                    void openPlace(nav, session, ui, n.to)
                  }}
                  layout={{ flex: 1, minWidth: 0, flexDirection: 'row', gap: 14, paddingVertical: 12, paddingLeft: 16 }}
                >
                  <View style={{ background: `${String(p[tone])}24`, cornerRadius: 18 }} layout={{ width: 36, height: 36, marginTop: 2, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name={icon} size={18} color={p[tone]} />
                  </View>
                  <View layout={{ flex: 1, minWidth: 0 }}>
                    <T t={n.read ? 'row' : 'listTitle'} color={p.ink}>{n.text}</T>
                    {n.sub ? <T t="listSub" color={p.slate} numberOfLines={1} layout={{ marginTop: 2 }}>{n.sub}</T> : null}
                    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 }}>
                      <T t="listSub" color={p.quiet}>{`${orgName(n.orgId)} · ${ago(n.at)}`}</T>
                      {!n.read ? <View style={{ background: p.blue, cornerRadius: 4 }} layout={{ width: 8, height: 8 }} /> : null}
                    </View>
                  </View>
                </Pressable>
                <Pressable onPress={() => nav.navigate('NoticeMenu', { id: n.id })} layout={{ width: 44, height: 40, marginTop: 10, marginRight: 4, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="ellipsis" size={20} color={p.quiet} />
                </Pressable>
              </View>
            )
          })}
        </Panel>
      ) : (
        <EmptyNote icon="check-check" title="You’re all caught up" text="Mentions, replies and work handed to you show up here." />
      )}
    </Scroll>
  )
}

// ------------------------------------------------------------------ You

function YouPage() {
  const p = usePalette()
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const me = session.me
  const waiting = session.project?.waitingCount ?? 0
  const updates = useUpdates()
  const row = (icon: IconName, label: string, sub: string | undefined, onPress: () => void, opts: { danger?: boolean; right?: string; chevron?: boolean; dot?: boolean } = {}) => (
    <Pressable onPress={onPress} pressedScale={0.99} layout={{ minHeight: 54, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      <Icon name={icon} size={22} color={opts.danger ? p.red : p.blue} />
      <View layout={{ flex: 1, minWidth: 0 }}>
        <T t="row" color={opts.danger ? p.red : p.ink}>{label}</T>
        {sub ? <T t="rowSub" color={p.quiet} layout={{ marginTop: 2 }}>{sub}</T> : null}
      </View>
      {opts.right ? <T t="rowRight" color={p.quiet} numberOfLines={1} layout={{ flexShrink: 0 }}>{opts.right}</T> : null}
      {opts.dot ? <Dot color={p.blue} size={9} /> : null}
      {opts.chevron ? <Icon name="chevron-right" size={18} color={p.quiet} /> : null}
    </Pressable>
  )
  return (
    <Scroll>
      <BigTitle>You</BigTitle>
      <Panel>
        <Pressable onPress={() => nav.navigate('AccountsSheet')} layout={{ flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16 }}>
          <View style={{ background: p.avatarA, cornerRadius: 22 }} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <T t="headerTitle" color="#FFFFFF">{(me?.name ?? '?').slice(0, 1).toUpperCase()}</T>
          </View>
          <View layout={{ flex: 1, minWidth: 0 }}>
            <T t="headerTitle" color={p.ink}>{me?.name ?? ''}</T>
            <T t="listSub" color={p.quiet} numberOfLines={1}>{`${me?.email || me?.username || ''}${session.org ? ` · ${session.org.name}` : ''}`}</T>
          </View>
          <Icon name="chevron-right" size={20} color={p.quiet} />
        </Pressable>
      </Panel>
      <Section>Yours</Section>
      <Panel inset={52}>
        {row('settings', 'Preferences', updates.hasUpdate ? 'Update available' : 'Theme, text size, recording, language', () => nav.navigate('Prefs'), { chevron: true, dot: updates.hasUpdate })}
        {/* Dec 14: a real switch here (it used to open Preferences), the same one Preferences shows */}
        <DataSaverRow session={session} />
        {row('clipboard-list', 'Assigned to me', undefined, () => nav.navigate('AssignedSheet'), { chevron: true })}
      </Panel>
      {session.org ? (
        <>
          <Section>{session.org.name}</Section>
          <Panel inset={52}>{row('building', 'Switch organization', undefined, () => nav.navigate('OrgSheet'), { chevron: true })}</Panel>
        </>
      ) : null}
      <Section>Help</Section>
      <Panel inset={52}>
        {row('book-open', 'Help and guides', undefined, () => ui.toast('Help opens in the browser.'), { chevron: true })}
        {row('message-circle-question-mark', 'Send feedback or report a problem', undefined, () => nav.navigate('Feedback'), { chevron: true })}
        {row('life-buoy', 'Contact support', 'support@aquilla.app', () => ui.toast('Write to support@aquilla.app from your email app.'))}
        {row('compass', 'Take the tour', 'Six short steps for your role', () => nav.navigate('Tour'))}
        {row('languages', 'App language', undefined, () => nav.navigate('AppLanguage'), { right: 'English' })}
        {row('info', 'Version', undefined, () => nav.navigate('Beta'), { right: 'Android · Beta', chevron: true })}
      </Panel>
      <Section>Testing</Section>
      <Panel inset={52}>
        {session.pretendAllowed ? row('cloud-off', 'Pretend to be offline', 'Work keeps saving on the phone', () => session.setPretendOffline(!session.pretendOffline), { right: session.pretendOffline ? 'On' : 'Off' }) : null}
        {row('bell', 'Show an example message', 'Every banner and prompt the app can show', () => nav.navigate('Messages'), { chevron: true })}
      </Panel>
      <View layout={{ marginTop: 14 }}>
        <Panel inset={52}>{row('log-out', 'Sign out', undefined, () => nav.navigate('SignOut'), { danger: true })}</Panel>
      </View>
    </Scroll>
  )
}
