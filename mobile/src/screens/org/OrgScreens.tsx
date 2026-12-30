'use no memo'
// Area 8, the organization (m-org*): reached from the organization's name on Home → Overview / People and access /
// Organization settings.
//   - Organization: tabs Overview (getting started, big numbers, projects, team workload), Comments (newest across
//     its projects), Mine (work handed to me) and Archived (the Owner restores).
//   - People and access: search, invited people with Cancel, members (a person: their role and projects), give
//     access by email, the list as a spreadsheet.
//   - Organization settings: the organization (name, teams, leave), who can do what in every project (twelve rows,
//     Owner only), what new projects start with (with "N projects changed this" and Reset), and the set-ups that stay
//     on a computer.
// Everything reads the server through session.server.org (data/org.ts) and keeps the last answer in memory, so
// going back and forth shows it at once; changes need a connection and say so.

import { useEffect, useState, type ReactNode } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { useSession, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { ROLE_NAME, ROLE_ORDER, atLeast, type ProjectSummary } from '../../data/server'
import type { Role } from '../../data/types'
import type { OrgInvite, OrgMember, OrgSettings, OrgTeam, OrgWork } from '../../data/org'
import type { CommentRecord } from '../../data/cells'
import { fromWireMentions, lineIdOf } from '../../data/cells'
import { Icon } from '../../ui/Icon'
import type { IconName } from '../../ui/icons'
import { Avatar, BigButton, Pressable, RoundButton, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { EmptyNote, Header, LabeledField, ListRow, Page, Panel, SearchField, Section } from '../../ui/frame'
import { Group, Hint, Row, SheetScreen, GroupLabel } from '../../ui/sheet'
import { SettingGroup, SettingRow, Stepper } from '../../ui/settingRows'
import { openChoice, openTextEdit } from '../../ui/choice'
import { ago, day } from '../../ui/format'
import { openPlace } from '../getin/open'
import { displayName, chooseRole } from '../people/PeopleScreen'
import { ToastView } from '../common'
import { shareFile } from '../../native/phone'

// ---------------------------------------------------------------- loading, with the last answer kept

const kept = new Map<string, unknown>()
const stale = new Set<(key: string) => void>()
/** Reads a list again wherever it shows (after a change made on another page or sheet). */
function invalidate(key: string) {
  for (const l of stale) l(key)
}

function useLoad<T>(key: string, load: () => Promise<T>) {
  const session = useSession()
  const [, bump] = useState(0)
  const [state, setState] = useState<{ loading: boolean; error?: string }>({ loading: false })
  const reload = () => {
    if (!session.canReach) return setState({ loading: false, error: kept.has(key) ? undefined : 'Offline: this shows when you’re back online.' })
    setState({ loading: true })
    load().then(
      (v) => {
        kept.set(key, v)
        setState({ loading: false })
        bump((n) => n + 1)
      },
      (e: unknown) => setState({ loading: false, error: e instanceof Error ? e.message : 'It didn’t load.' }),
    )
  }
  useEffect(reload, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const l = (k: string) => k === key && reload()
    stale.add(l)
    return () => {
      stale.delete(l)
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return { data: kept.get(key) as T | undefined, ...state, reload }
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

function useOrg() {
  const session = useSession()
  const params = useParams('Org') as { orgId?: string } | undefined
  const org = session.orgs.find((o) => o.id === params?.orgId) ?? session.org
  return { session, org }
}

function Big({ value, label, audio, ink }: { value: string; label: string; audio?: boolean; ink?: boolean }) {
  const p = usePalette()
  const shadows = useShadows()
  return (
    <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ flex: 1, paddingVertical: 14, paddingHorizontal: 16, minHeight: 78 }}>
      <T t="bigNumber" color={ink ? p.ink : audio ? p.plum : p.blue}>{value}</T>
      <T t="rowSub" color={p.quiet}>{label}</T>
    </View>
  )
}

// ---------------------------------------------------------------- the Organization page

type OrgTab = 'overview' | 'comments' | 'mine' | 'archived'

export function OrgScreen() {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const nav = useNav()
  const [ui, uiStore] = useUi()
  const { session, org } = useOrg()
  const [tab, setTab] = useState<OrgTab>('overview')
  const orgId = org?.id ?? ''
  const members = useLoad(`members:${orgId}`, () => session.server.org.members(orgId))
  const work = useLoad(`work:${orgId}`, () => session.server.org.workload(orgId))
  useEffect(() => {
    for (const x of session.orgProjects(orgId)) void session.loadProgress(x.id)
  }, [orgId]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!org) return <Page><Header title="Organization" onBack={() => nav.goBack()} /><Hint>No organization is open.</Hint></Page>

  const menu = () =>
    openChoice(
      nav,
      { title: org.name, sub: 'Organization', options: [{ key: 'people', label: 'People and access', icon: 'users' }, { key: 'settings', label: 'Organization settings', icon: 'settings' }, { key: 'refresh', label: 'Check for changes', icon: 'refresh-cw' }] },
      (k) => {
        if (k === 'people') nav.navigate('OrgPeople', { orgId })
        else if (k === 'settings') nav.navigate('OrgSettings', { orgId })
        else {
          members.reload()
          work.reload()
          void session.refresh()
          uiStore.toast(session.canReach ? 'Up to date.' : 'Offline: it checks when you’re back.')
        }
      },
    )

  return (
    <Page>
      <Header title={org.name} sub="Organization" onBack={() => nav.goBack()} right={<RoundButton icon="ellipsis" onPress={menu} />} />
      <View layout={{ paddingHorizontal: 12, paddingBottom: 6 }}>
        <Segmented
          options={[
            { key: 'overview', label: 'Overview' },
            { key: 'comments', label: 'Comments' },
            { key: 'mine', label: 'Mine' },
            { key: 'archived', label: 'Archived' },
          ]}
          value={tab}
          onChange={setTab}
        />
      </View>
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: insets.bottom + 40 }}>
          {tab === 'overview' ? <OrgOverview orgId={orgId} members={members.data} work={work.data} workError={work.error} /> : null}
          {tab === 'comments' ? <OrgComments orgId={orgId} /> : null}
          {tab === 'mine' ? <OrgMine orgId={orgId} /> : null}
          {tab === 'archived' ? <OrgArchived orgId={orgId} /> : null}
          <View style={{ background: p.mist, boxShadow: shadows.card }} layout={{ height: 0 }} />
        </ScrollViewContent>
      </ScrollView>
      <ToastView ui={ui} uiStore={uiStore} bottom={insets.bottom + 16} />
    </Page>
  )
}

function OrgOverview({ orgId, members, work, workError }: { orgId: string; members?: OrgMember[]; work?: OrgWork[]; workError?: string }) {
  const p = usePalette()
  const shadows = useShadows()
  const nav = useNav()
  const [, uiStore] = useUi()
  const session = useSession()
  const projects = session.orgProjects(orgId)
  const files = projects.flatMap((x) => session.filesOf(x.id).map((f) => ({ f, x })))
  const lines = sum(files.map(({ f }) => f.lines))
  const audioFiles = files.filter(({ x }) => x.delivers !== 'text')
  const audioLines = sum(audioFiles.map(({ f }) => f.lines))
  const languages = new Set(projects.map((x) => x.targetLanguage).filter(Boolean))
  const hidden = (session.prefs.hiddenGettingStarted ?? []).includes(orgId)
  const steps: { label: string; done: boolean; icon: IconName; go?: () => void }[] = [
    { label: 'Make your first project', done: projects.length > 0, icon: 'folder-input', go: () => uiStore.toast('New projects are made on Home, with + New.') },
    { label: 'Invite a teammate', done: (members?.length ?? 0) > 1, icon: 'user-plus', go: () => nav.navigate('OrgPeople', { orgId }) },
    { label: 'Bring in a source text', done: lines > 0, icon: 'file-plus', go: () => (projects[0] ? nav.navigate('Import', { projectId: projects[0].id }) : undefined) },
    { label: 'Hand out work', done: (work?.length ?? 0) > 0, icon: 'user-plus', go: () => uiStore.toast('Handing out work is done on a computer for now.') },
  ]
  const done = steps.filter((s) => s.done).length
  const now = Date.now()
  const byPerson = new Map<string, OrgWork[]>()
  for (const w of work ?? []) byPerson.set(w.username, [...(byPerson.get(w.username) ?? []), w])
  return (
    <>
      {!hidden && done < steps.length ? (
        <View style={{ background: p.paper, cornerRadius: 26, boxShadow: shadows.card }} layout={{ padding: 18, marginBottom: 14 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'flex-start' }}>
            <View layout={{ flex: 1 }}>
              <T t="agentTitle" color={p.ink}>Getting started</T>
              <T t="rowSub" color={p.quiet} layout={{ marginTop: 2 }}>{`${done} of ${steps.length} done`}</T>
            </View>
            <RoundButton icon="x" size={36} iconSize={19} onPress={() => session.setPrefs({ hiddenGettingStarted: [...(session.prefs.hiddenGettingStarted ?? []), orgId] })} />
          </View>
          {steps.map((s, i) => (
            <Pressable key={s.label} onPress={s.done ? undefined : s.go} layout={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: i === 0 ? 10 : 0 }}>
              <Icon name={s.done ? 'check-check' : s.icon} size={22} color={p.blue} />
              <T t="row" color={s.done ? p.quiet : p.ink} layout={{ flex: 1 }}>{s.label}</T>
              {s.done ? null : <Icon name="chevron-right" size={18} color={p.quiet} />}
            </Pressable>
          ))}
        </View>
      ) : null}
      <View layout={{ flexDirection: 'row', gap: 10, marginBottom: 10 }}>
        <Big ink value={String(projects.length)} label={`Project${projects.length === 1 ? '' : 's'}, ${languages.size} language${languages.size === 1 ? '' : 's'}`} />
        <Big value={`${pct(sum(files.map(({ f }) => f.translated)), lines)}%`} label="Translated" />
      </View>
      <View layout={{ flexDirection: 'row', gap: 10, marginBottom: 10 }}>
        <Big value={`${pct(sum(files.map(({ f }) => f.validated)), lines)}%`} label="Validated" />
        {audioLines ? <Big audio value={`${pct(sum(audioFiles.map(({ f }) => f.recorded ?? 0)), audioLines)}%`} label="Recorded" /> : <Big ink value={String(members?.length ?? '—')} label="People" />}
      </View>
      {audioLines ? (
        <View layout={{ flexDirection: 'row', gap: 10, marginBottom: 10 }}>
          <Big audio value={`${pct(sum(audioFiles.map(({ f }) => f.approved ?? 0)), audioLines)}%`} label="Audio approved" />
          <Big ink value={String(members?.length ?? '—')} label="People" />
        </View>
      ) : null}

      <Section>Projects</Section>
      <Panel>
        {projects.map((x) => (
          <ListRow key={x.id} plain title={x.name} sub={projectLine(x, session.filesOf(x.id), work ?? [], now)} right={<Icon name="chevron-right" size={20} color={p.quiet} />} onPress={() => nav.navigate('Project', { projectId: x.id })} />
        ))}
        {projects.length === 0 ? <ListRow plain title="No projects yet" sub="Make one on Home with + New" /> : null}
      </Panel>

      <Section>Team workload</Section>
      {workError ? <Hint icon="eye-off">{workError}</Hint> : null}
      <Panel inset={70}>
        {(members ?? []).map((m) => {
          const mine = byPerson.get(m.username) ?? []
          const late = mine.filter((w) => w.deadline && Date.parse(w.deadline) < now && w.done < w.total).length
          return (
            <View key={m.userId} layout={{ minHeight: 64, paddingVertical: 10, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              <Avatar name={m.username} large />
              <View layout={{ flex: 1, minWidth: 0 }}>
                <T t="row" color={p.ink}>{`${displayName(m.username)}${m.isMe ? ' (you)' : ''}`}</T>
                <View layout={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  <T t="rowSub" color={p.quiet}>{mine.length ? `${mine.length} assignment${mine.length === 1 ? '' : 's'}: ${mine.map((w) => w.label).join(', ')}` : 'Nothing assigned'}</T>
                  {late ? <T t="rowSub" color={p.amber}>{` · ${late} overdue`}</T> : null}
                </View>
              </View>
            </View>
          )
        })}
        {!members ? <ListRow plain title="Getting the team…" /> : null}
      </Panel>
      <Section>Usage this month</Section>
      <SettingGroup>
        <SettingRow icon="mic" iconColor={p.plum} label="Audio minutes, AI words and plan" computer info="Usage and billing are on the organization’s Plan page on a computer." />
      </SettingGroup>
    </>
  )
}

function projectLine(x: ProjectSummary, files: { lines: number; validated: number; translated: number }[], work: OrgWork[], now: number) {
  const lines = sum(files.map((f) => f.lines))
  const done = pct(sum(files.map((f) => f.validated)), lines)
  const late = work.filter((w) => w.projectId === x.id && w.deadline && Date.parse(w.deadline) < now && w.done < w.total).length
  const due = x.deadline ? `due ${new Date(x.deadline).toLocaleDateString('en', { month: 'short', year: 'numeric' })}` : 'no deadline'
  return [x.targetLanguage || 'Language not set', `${done}% done`, late ? `${late} overdue` : x.paused ? 'paused' : due].join(' · ')
}

function OrgComments({ orgId }: { orgId: string }) {
  const p = usePalette()
  const nav = useNav()
  const [, uiStore] = useUi()
  const session = useSession()
  const projects = session.orgProjects(orgId).slice(0, 12)
  const server = session.server as unknown as { comments?: (projectId: string) => Promise<CommentRecord[]> }
  const all = useLoad(`comments:${orgId}`, async () => {
    if (!server.comments) return []
    const lists = await Promise.all(projects.map((x) => server.comments!(x.id).then((cs) => cs.map((c) => ({ c, x }))).catch(() => [])))
    return lists.flat().filter(({ c }) => !c.deletedAt && c.scopeKind === 'cell').sort((a, b) => b.c.createdAt - a.c.createdAt).slice(0, 60)
  })
  if (!server.comments) return <Hint icon="message-square">In the sample, open a project’s Comments from its page.</Hint>
  const open = (all.data ?? []).filter(({ c }) => !c.resolved)
  return (
    <>
      {all.error ? <Hint icon="cloud-off">{all.error}</Hint> : null}
      <Section>{`Newest across ${projects.length} project${projects.length === 1 ? '' : 's'}`}</Section>
      <Panel inset={60}>
        {open.map(({ c, x }) => (
          <Pressable
            key={c.commentId}
            onPress={() => void openPlace(nav, session, uiStore, { projectId: x.id, fileId: c.fileId ?? undefined, lineId: c.fileId && c.cellId ? lineIdOf(c.fileId, c.cellId) : undefined })}
            layout={{ minHeight: 64, paddingVertical: 10, paddingHorizontal: 16, flexDirection: 'row', gap: 12 }}
          >
            <Avatar name={c.authorLabel ?? c.authorId} />
            <View layout={{ flex: 1, minWidth: 0 }}>
              <T t="rowSub" color={p.quiet} numberOfLines={1}>{`${displayName(c.authorLabel ?? c.authorId)} · ${x.name} · ${c.cellId ?? ''} · ${ago(c.createdAt)}`}</T>
              <T t="row" color={p.ink} numberOfLines={2}>{fromWireMentions(c.body)}</T>
            </View>
          </Pressable>
        ))}
        {all.data && open.length === 0 ? <ListRow plain title="No open comments" sub="Resolved ones stay in each project’s Comments" /> : null}
        {!all.data && all.loading ? <ListRow plain title="Getting comments…" /> : null}
      </Panel>
    </>
  )
}

function OrgMine({ orgId }: { orgId: string }) {
  const p = usePalette()
  const nav = useNav()
  const [, uiStore] = useUi()
  const session = useSession()
  const mine = useLoad(`mine:${orgId}`, () => session.server.org.mine(orgId))
  const now = Date.now()
  return (
    <>
      {mine.error ? <Hint icon="cloud-off">{mine.error}</Hint> : null}
      <Section>Assigned to me</Section>
      <Panel>
        {(mine.data ?? []).map((w) => {
          const late = w.deadline && Date.parse(w.deadline) < now && w.done < w.total
          return (
            <ListRow
              key={w.id}
              round
              icon={w.kind === 'record' ? 'mic' : w.kind === 'validate' ? 'check-check' : 'pencil'}
              iconTone={late ? p.amber : w.kind === 'record' ? p.plum : p.blue}
              title={`${w.kind === 'validate' ? 'Validate' : w.kind === 'record' ? 'Record' : 'Translate'} ${w.label}`}
              sub={`${w.projectName} · ${w.done} of ${w.total}${w.deadline ? ` · due ${day(Date.parse(w.deadline))}` : ''}`}
              subColor={late ? p.amber : undefined}
              onPress={() => void openPlace(nav, session, uiStore, { projectId: w.projectId, fileId: w.fileId ?? undefined })}
            />
          )
        })}
        {mine.data && mine.data.length === 0 ? <ListRow plain title="Nothing is assigned to you here" sub="Work a lead hands you shows up here and on Home" /> : null}
        {!mine.data && mine.loading ? <ListRow plain title="Getting your work…" /> : null}
      </Panel>
    </>
  )
}

function OrgArchived({ orgId }: { orgId: string }) {
  const p = usePalette()
  const [, uiStore] = useUi()
  const session = useSession()
  const org = session.orgs.find((o) => o.id === orgId)
  const isOwner = org?.role === 'owner'
  const archived = session.projects.filter((x) => x.orgId === orgId && x.archived)
  const restore = async (x: ProjectSummary) => {
    if (!session.canReach) return uiStore.toast('Restoring a project needs a connection.')
    try {
      await session.server.org.restoreProject(x.id)
      await session.refresh()
      uiStore.toast(`${x.name} is back on Home.`)
    } catch (e) {
      uiStore.toast(e instanceof Error ? e.message : 'It didn’t restore.')
    }
  }
  return (
    <>
      <Section>Archived projects</Section>
      <Panel>
        {archived.map((x) => (
          <ListRow
            key={x.id}
            icon="archive"
            iconTone={p.quiet}
            title={x.name}
            sub={isOwner ? `${x.targetLanguage || 'Language not set'} · read-only` : 'The Owner restores it'}
            right={
              isOwner ? (
                <Pressable onPress={() => void restore(x)} layout={{ height: 44, paddingHorizontal: 8, justifyContent: 'center' }}>
                  <T t="rowRightStrong" color={p.blue}>Restore</T>
                </Pressable>
              ) : undefined
            }
          />
        ))}
        {archived.length === 0 ? <ListRow plain title="No archived projects" /> : null}
      </Panel>
      <SettingGroup>
        <SettingRow icon="trash-2" label="Deleted files" computer info="Files deleted in the last 30 days are listed and brought back on a computer." />
      </SettingGroup>
    </>
  )
}

// ---------------------------------------------------------------- People and access

export function OrgPeopleScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const nav = useNav()
  const [ui, uiStore] = useUi()
  const { session, org } = useOrg()
  const orgId = org?.id ?? ''
  const [q, setQ] = useState('')
  const members = useLoad(`members:${orgId}`, () => session.server.org.members(orgId))
  const invites = useLoad(`invites:${orgId}`, () => session.server.org.invites(orgId))
  const teams = useLoad(`teams:${orgId}`, () => session.server.org.teams(orgId))
  const canInvite = !!org && atLeast(org.role, 'maintainer')
  const words = q.trim().toLowerCase()
  const shown = (members.data ?? []).filter((m) => !words || `${m.username} ${m.email ?? ''}`.toLowerCase().includes(words))
  const waiting = (invites.data ?? []).filter((i) => !words || (i.email ?? '').toLowerCase().includes(words))
  const cancel = async (i: OrgInvite) => {
    if (!session.canReach) return uiStore.toast('Cancelling an invitation needs a connection.')
    try {
      await session.server.org.cancelInvite(orgId, i.token)
      invites.reload()
      uiStore.toast(`The invitation to ${i.email ?? 'them'} is cancelled.`)
    } catch (e) {
      uiStore.toast(e instanceof Error ? e.message : 'It didn’t cancel.')
    }
  }
  const exportList = () => {
    const rows = [['Name', 'Email', 'Role', 'Last active'], ...(members.data ?? []).map((m) => [m.username, m.email ?? '', ROLE_NAME[m.role], m.lastActiveAt ?? '']), ...(invites.data ?? []).map((i) => [`(invited) ${i.email ?? ''}`, i.email ?? '', ROLE_NAME[i.role], ''])]
    const csv = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n')
    if (!shareFile(`${(org?.name ?? 'people').replace(/[^\w-]+/g, '-')}-people.csv`, csv, 'text/csv', 'People and access')) uiStore.toast('This phone can’t share files from here.')
  }
  const teamCount = teams.data?.length ?? 0
  return (
    <Page>
      <Header title="People and access" sub={org?.name} onBack={() => nav.goBack()} right={canInvite ? <RoundButton icon="user-plus" onPress={() => nav.navigate('OrgInvite', { orgId })} /> : undefined} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: insets.bottom + 40 }}>
          <SearchField value={q} onChange={setQ} placeholder="Name or email" />
          {members.error ? <Hint icon="cloud-off">{members.error}</Hint> : null}
          {waiting.length ? (
            <>
              <Section>Invited, not joined yet</Section>
              <Panel inset={60}>
                {waiting.map((i) => (
                  <ListRow
                    key={i.token}
                    plain
                    icon="mail"
                    title={i.email ?? 'Anyone with the link'}
                    sub={`${ROLE_NAME[i.role]} in the organization${i.createdAt ? ` · sent ${day(Date.parse(i.createdAt))}` : ''}`}
                    right={
                      canInvite ? (
                        <Pressable onPress={() => void cancel(i)} layout={{ height: 44, paddingHorizontal: 8, justifyContent: 'center' }}>
                          <T t="rowRightStrong" color={p.blue}>Cancel</T>
                        </Pressable>
                      ) : undefined
                    }
                  />
                ))}
              </Panel>
            </>
          ) : null}
          <Section>Members</Section>
          <Panel inset={74}>
            {shown.map((m) => (
              <Pressable key={m.userId} onPress={() => nav.navigate('OrgPerson', { orgId, userId: m.userId })} layout={{ minHeight: 66, paddingVertical: 10, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                <Avatar name={m.username} large />
                <View layout={{ flex: 1, minWidth: 0 }}>
                  <T t="listTitle" color={p.ink}>{`${displayName(m.username)}${m.isMe ? ' (you)' : ''}`}</T>
                  <T t="listSub" color={p.quiet}>{`${ROLE_NAME[m.role]}${m.lastActiveAt ? ` · active ${ago(Date.parse(m.lastActiveAt))}` : ''}`}</T>
                </View>
                <Icon name="chevron-right" size={20} color={p.quiet} />
              </Pressable>
            ))}
            {!members.data && members.loading ? <ListRow plain title="Getting the members…" /> : null}
            {members.data && shown.length === 0 ? <ListRow plain title="Nobody matches" /> : null}
          </Panel>
          <Section>Places</Section>
          <Panel inset={52}>
            <ListRow plain icon="building" title={org?.name ?? ''} sub={`${session.orgProjects(orgId).length} projects in ${teamCount} team${teamCount === 1 ? '' : 's'}`} right={<Icon name="chevron-right" size={20} color={p.quiet} />} onPress={() => nav.navigate('OrgTeams', { orgId })} />
            <ListRow plain icon="file-down" title="Print or export the list" sub="Everyone, their roles (CSV)" right={<Icon name="chevron-right" size={20} color={p.quiet} />} onPress={exportList} />
          </Panel>
          <SettingGroup>
            <SettingRow icon="history" label="Access history" computer info="Who was given or lost access, and when, is a long table: it opens on a computer." />
          </SettingGroup>
        </ScrollViewContent>
      </ScrollView>
      <ToastView ui={ui} uiStore={uiStore} bottom={insets.bottom + 16} />
    </Page>
  )
}

/** One person: their role here and every project they're in. */
export function OrgPersonSheet() {
  const p = usePalette()
  const nav = useNav()
  const { orgId, userId } = useParams('OrgPerson')
  const session = useSession()
  const org = session.orgs.find((o) => o.id === orgId)
  const m = (kept.get(`members:${orgId}`) as OrgMember[] | undefined)?.find((x) => x.userId === userId)
  const projects = useLoad(`person:${orgId}:${userId}`, () => session.server.org.memberProjects(orgId, userId))
  if (!m) return <SheetScreen title="Person" onClose={() => nav.goBack()}><Hint>This person isn’t in the organization any more.</Hint></SheetScreen>
  return (
    <SheetScreen title={`${displayName(m.username)}${m.isMe ? ' (you)' : ''}`} sub={m.email} onClose={() => nav.goBack()}>
      <Group>
        <Row icon="shield-check" label={`${ROLE_NAME[m.role]} in ${org?.name ?? 'the organization'}`} sub={m.lastActiveAt ? `Last active ${ago(Date.parse(m.lastActiveAt))}` : 'Not active yet'} />
      </Group>
      <GroupLabel>Where they can go</GroupLabel>
      <Group>
        {(projects.data ?? []).map((x) => (
          <Row key={x.id} icon="folder" label={x.name} right={ROLE_NAME[x.role]} onPress={() => { nav.goBack(); nav.navigate('People', { projectId: x.id }) }} />
        ))}
        {projects.error ? <Row icon="eye-off" label="Their projects" sub={projects.error} /> : null}
        {projects.data && projects.data.length === 0 ? <Row label="No project of their own; they reach projects through the organization role." /> : null}
      </Group>
      <Hint>{`A project role is changed from that project’s People. Changing someone’s organization role, or removing them from the organization, is done on a computer, where every way in is listed first.`}</Hint>
      <View style={{ background: p.sheet }} layout={{ height: 8 }} />
    </SheetScreen>
  )
}

/** Give access: an email and a role in the organization; the server sends the invitation. */
export function OrgInviteSheet() {
  const nav = useNav()
  const { orgId } = useParams('OrgInvite')
  const [, uiStore] = useUi()
  const session = useSession()
  const org = session.orgs.find((o) => o.id === orgId)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>('contributor')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    if (!session.canReach) return uiStore.toast('Inviting someone needs a connection.')
    setBusy(true)
    try {
      await session.server.org.invite(orgId, { email: email.trim(), role })
      invalidate(`invites:${orgId}`)
      nav.goBack()
      uiStore.toast(`Invitation sent to ${email.trim()}.`)
    } catch (e) {
      uiStore.toast(e instanceof Error ? e.message : 'It didn’t send.')
    } finally {
      setBusy(false)
    }
  }
  const mine = org?.role ?? 'viewer'
  return (
    <SheetScreen title="Give access" sub={org?.name} onClose={() => nav.goBack()} pinned={<BigButton label={busy ? 'Sending…' : 'Send the invitation'} tone="primary" isDisabled={busy || !/^\S+@\S+\.\S+$/.test(email.trim())} onPress={() => void send()} />}>
      <View layout={{ paddingHorizontal: 16 }}>
        <LabeledField label="Email" value={email} onChange={setEmail} keyboard="email" placeholder="name@example.org" />
      </View>
      <GroupLabel>Role in the organization</GroupLabel>
      <Group>
        <Row icon="shield-check" label={ROLE_NAME[role]} rightIcon="chevron-right" onPress={() => chooseRole(nav, mine === 'owner' ? 'maintainer' : mine, role, 'Role in the organization', setRole)} />
      </Group>
      <Hint>An organization role reaches every project in it. To give one project only, use that project’s People.</Hint>
    </SheetScreen>
  )
}

export function OrgTeamsSheet() {
  const nav = useNav()
  const { orgId } = useParams('OrgTeams')
  const session = useSession()
  const teams = useLoad(`teams:${orgId}`, () => session.server.org.teams(orgId))
  return (
    <SheetScreen title="Teams" sub="Folders that group projects" onClose={() => nav.goBack()}>
      <Group>
        {(teams.data ?? []).map((t: OrgTeam) => (
          <Row key={t.id} icon="folder" label={t.name} sub={`${t.members} member${t.members === 1 ? '' : 's'} · ${t.projects} project${t.projects === 1 ? '' : 's'}`} />
        ))}
        {teams.data && teams.data.length === 0 ? <Row label="No teams yet." /> : null}
        {teams.error ? <Row icon="cloud-off" label={teams.error} /> : null}
      </Group>
      <Hint>Making a team, renaming it and moving a project into one are done on a computer.</Hint>
    </SheetScreen>
  )
}

// ---------------------------------------------------------------- Organization settings

/** The twelve "who can" rows (Owner only), as the website's Security tab. Defaults are the server's when unset. */
const WHO_CAN: { key: string; icon: IconName; label: string; info: string; fallback: number | boolean; kind?: 'switch' }[] = [
  { key: 'assignmentMinRole', icon: 'clipboard-list', label: 'Hand out work', info: 'Who can assign passages to people.', fallback: 500 },
  { key: 'allowSelfAssignment', icon: 'hand', label: 'Take work themselves', info: 'Whether people below the line above can pick up unassigned work.', fallback: false, kind: 'switch' },
  { key: 'allowScopedLaneAssignment', icon: 'languages', label: 'Coordinators assign', info: 'Whether a language’s coordinator can hand out work in their own language.', fallback: false, kind: 'switch' },
  { key: 'commentCreateMinRole', icon: 'message-square', label: 'Comment', info: 'Who can start a comment thread.', fallback: 200 },
  { key: 'commentResolveMinRole', icon: 'list-checks', label: 'Resolve others’ comments', info: 'Who can resolve or reopen a thread someone else started.', fallback: 400 },
  { key: 'exportMinRole', icon: 'upload', label: 'Export', info: 'Who can export a project’s text or audio. Unset: everyone who can read it.', fallback: 100 },
  { key: 'importMinRole', icon: 'file-up', label: 'Import', info: 'Who can bring files into a project.', fallback: 500 },
  { key: 'egressMinRole', icon: 'hard-drive-download', label: 'Data egress', info: 'Who can use the organization-wide data export.', fallback: 700 },
  { key: 'languageEditMinRole', icon: 'languages', label: 'Change languages', info: 'Who can add, rename or archive a project’s languages.', fallback: 500 },
  { key: 'termbaseEditMinRole', icon: 'book-open', label: 'Manage terminology', info: 'Who can change a project’s key terms.', fallback: 500 },
  { key: 'rosterViewMinRole', icon: 'users', label: 'See the member list', info: 'Who can see who is in a project.', fallback: 400 },
  { key: 'memberProgressViewMinRole', icon: 'chart-bar', label: 'See each person’s progress', info: 'Who can see named progress and the team workload.', fallback: 600 },
]
const levelRole = (n: number): Role => ROLE_ORDER[Math.max(0, Math.min(6, Math.round(n / 100) - 1))]!
const roleLevelOf = (r: Role) => (ROLE_ORDER.indexOf(r) + 1) * 100

const NEW_PROJECTS: { key: string; icon: IconName; label: string; sub: string; kind: 'switch' | 'count'; fallback: boolean | number }[] = [
  { key: 'countStructuralCells', icon: 'hash', label: 'Headings count as lines', sub: 'They show in progress', kind: 'switch', fallback: true },
  { key: 'validationCount', icon: 'check-check', label: 'Validations per line', sub: 'Before a line counts as done', kind: 'count', fallback: 1 },
  { key: 'validationCountAudio', icon: 'mic', label: 'Approvals per recording', sub: 'Before a recording counts as done', kind: 'count', fallback: 1 },
  { key: 'autoPropagateRepetitions', icon: 'repeat', label: 'Fill in repeated lines', sub: 'A line written once fills its repeats', kind: 'switch', fallback: true },
]

export function OrgSettingsScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const nav = useNav()
  const [ui, uiStore] = useUi()
  const { session, org } = useOrg()
  const orgId = org?.id ?? ''
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<string | undefined>(undefined)
  const loaded = useLoad(`settings:${orgId}`, () => session.server.org.settings(orgId))
  const [saving, setSaving] = useState(false)
  const s = loaded.data
  const isOwner = org?.role === 'owner'
  const canDefaults = !!org && atLeast(org.role, 'maintainer')
  const save = async (key: string, value: unknown, label: string) => {
    if (!s) return
    if (!session.canReach) return uiStore.toast('Organization settings change with a connection; nothing was changed.')
    const before = s.settings[key]
    setSaving(true)
    try {
      const next = await session.server.org.saveSettings(orgId, { ...s.settings, [key]: value }, s.version)
      kept.set(`settings:${orgId}`, next)
      uiStore.toast(label, {
        label: 'Undo',
        run: () => {
          const cur = kept.get(`settings:${orgId}`) as OrgSettings
          const back = { ...cur.settings }
          if (before === undefined) delete back[key]
          else back[key] = before
          void session.server.org.saveSettings(orgId, back, cur.version).then((v) => { kept.set(`settings:${orgId}`, v); loaded.reload() }, (e: unknown) => uiStore.toast(e instanceof Error ? e.message : 'Undo didn’t go through.'))
        },
      })
    } catch (e) {
      uiStore.toast(e instanceof Error ? e.message : 'It didn’t save.')
      loaded.reload()
    } finally {
      setSaving(false)
    }
  }
  const reset = async (key: string, label: string) => {
    if (!session.canReach) return uiStore.toast('Resetting projects needs a connection.')
    try {
      await session.server.org.resetOverrides(orgId, key)
      loaded.reload()
      uiStore.toast(`Every project follows the organization’s “${label}” now.`)
    } catch (e) {
      uiStore.toast(e instanceof Error ? e.message : 'It didn’t reset.')
    }
  }
  const words = q.trim().toLowerCase()
  const match = (label: string) => !words || label.toLowerCase().includes(words)
  const sections: { title: string; rows: { label: string; row: ReactNode }[] }[] = [
    {
      title: 'The organization',
      rows: [
        {
          label: 'Name',
          row: (
            <SettingRow
              icon="building"
              label="Name"
              sub={org?.name}
              chevron={isOwner}
              locked={isOwner ? undefined : 'The Owner renames the organization.'}
              onPress={() =>
                openTextEdit(nav, { title: 'Organization name', value: org?.name ?? '', label: 'Name' }, (name) => {
                  if (!name.trim() || name.trim() === org?.name) return
                  session.server.org.rename(orgId, name.trim()).then(
                    () => {
                      void session.refresh()
                      uiStore.toast('Renamed.')
                    },
                    (e: unknown) => uiStore.toast(e instanceof Error ? e.message : 'It didn’t rename.'),
                  )
                })
              }
            />
          ),
        },
        { label: 'Teams', row: <SettingRow icon="layers" label="Teams" sub="Folders that group projects" chevron onPress={() => nav.navigate('OrgTeams', { orgId })} /> },
        {
          label: 'Leave the organization',
          row: (
            <SettingRow
              icon="log-out"
              tone="danger"
              label="Leave the organization"
              locked={isOwner ? 'An Owner can’t leave; hand the organization to another Owner on a computer first.' : undefined}
              onPress={() =>
                openChoice(nav, { title: `Leave ${org?.name}?`, sub: 'You lose every project in it until someone invites you again.', options: [{ key: 'leave', label: 'Leave', icon: 'log-out' }, { key: 'stay', label: 'Stay' }] }, (k) => {
                  if (k !== 'leave') return
                  session.server.org.leave(orgId).then(
                    () => {
                      void session.refresh()
                      nav.reset({ index: 0, routes: [{ name: 'Tabs' }] })
                    },
                    (e: unknown) => uiStore.toast(e instanceof Error ? e.message : 'It didn’t go through.'),
                  )
                })
              }
            />
          ),
        },
      ],
    },
    {
      title: 'Who can, in every project',
      rows: WHO_CAN.map((w) => {
        const raw = s?.settings[w.key]
        const lockedWhy = !isOwner ? 'Only the organization’s Owner changes who can do what.' : saving ? ' ' : undefined
        if (w.kind === 'switch') {
          const v = typeof raw === 'boolean' ? raw : (w.fallback as boolean)
          return { label: w.label, row: <SettingRow icon={w.icon} label={w.label} info={w.info} value={v} locked={lockedWhy} onChange={(nv) => void save(w.key, nv, `${w.label}: ${nv ? 'on' : 'off'}.`)} /> }
        }
        const v = typeof raw === 'number' ? raw : (w.fallback as number)
        const role = levelRole(v)
        return {
          label: w.label,
          row: (
            <SettingRow
              icon={w.icon}
              label={w.label}
              sub={`${ROLE_NAME[role]}${role === 'owner' ? ' only' : ' and up'}`}
              info={w.info}
              chevron={isOwner}
              locked={lockedWhy}
              onPress={() => chooseRole(nav, 'owner', role, w.label, (r) => void save(w.key, roleLevelOf(r), `${w.label}: ${ROLE_NAME[r]}${r === 'owner' ? ' only' : ' and up'}.`))}
            />
          ),
        }
      }),
    },
    {
      title: 'New projects start with',
      rows: NEW_PROJECTS.map((n) => {
        const raw = s?.settings[n.key]
        const changed = s?.overrides[n.key] ?? 0
        const lockedWhy = !canDefaults ? 'Maintainers and the Owner set what new projects start with.' : undefined
        const note = changed ? `${changed} project${changed === 1 ? '' : 's'} changed this` : n.sub
        const resetLink = changed && canDefaults ? (
          <Pressable onPress={() => void reset(n.key, n.label)} layout={{ height: 36, justifyContent: 'center', alignSelf: 'flex-start' }}>
            <T t="rowRightStrong" color={p.blue}>Reset them to this</T>
          </Pressable>
        ) : null
        if (n.kind === 'switch') {
          const v = typeof raw === 'boolean' ? raw : (n.fallback as boolean)
          return { label: n.label, row: <SettingRow icon={n.icon} label={n.label} sub={note} value={v} locked={lockedWhy} onChange={(nv) => void save(n.key, nv, `${n.label}: ${nv ? 'on' : 'off'} for new projects.`)}>{resetLink}</SettingRow> }
        }
        const v = typeof raw === 'number' ? raw : (n.fallback as number)
        return {
          label: n.label,
          row: (
            <SettingRow icon={n.icon} label={n.label} sub={note} locked={lockedWhy}>
              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8 }}>
                <Stepper value={v} min={1} max={5} isDisabled={!!lockedWhy} onChange={(nv) => void save(n.key, nv, `${n.label}: ${nv} for new projects.`)} />
                {resetLink}
              </View>
            </SettingRow>
          ),
        }
      }),
    },
    {
      title: 'Plan, rules, connections',
      rows: [
        { label: 'Plan and billing', row: <SettingRow icon="gauge" label="Plan and billing" computer info="The plan, AI usage and credits are managed on a computer." /> },
        { label: 'AI keys', row: <SettingRow icon="key-round" label="The organization’s AI keys" computer info="Provider keys are pasted and checked on a computer." /> },
        { label: 'Translation rules and knowledge base', row: <SettingRow icon="book-open" label="Translation rules and knowledge base" computer info="Rules and the knowledge base are long documents: they are edited on a computer. The agent reads them on the phone too." /> },
        { label: 'Monday.com', row: <SettingRow icon="calendar" label="Monday.com" computer info="Connecting another service needs its own sign-in and field mapping." /> },
        { label: 'Airtable', row: <SettingRow icon="file-spreadsheet" label="Airtable" computer info="Connecting another service needs its own sign-in and field mapping." /> },
      ],
    },
  ]
  const shown = sections.filter((x) => !only || x.title === only).map((x) => ({ ...x, rows: x.rows.filter((r) => match(r.label) || match(x.title)) })).filter((x) => x.rows.length)
  return (
    <Page>
      <Header title="Organization settings" sub={org?.name} onBack={() => nav.goBack()} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingTop: 4, paddingBottom: insets.bottom + 40 }}>
          <View layout={{ paddingHorizontal: 12 }}>
            <SearchField value={q} onChange={setQ} placeholder="Find a setting" />
          </View>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, paddingHorizontal: 20, marginTop: 4 }}>
            {sections.map((x) => (
              <Pressable key={x.title} onPress={() => setOnly((o) => (o === x.title ? undefined : x.title))} layout={{ paddingVertical: 10 }}>
                <T t="rowRightStrong" color={only && only !== x.title ? p.quiet : p.blue}>{x.title}</T>
              </Pressable>
            ))}
          </View>
          {!s && loaded.loading ? <Hint icon="refresh-cw">Getting the organization’s settings…</Hint> : null}
          {loaded.error ? <Hint icon="cloud-off">{loaded.error}</Hint> : null}
          {s
            ? shown.map((x) => (
                <View key={x.title}>
                  <T t="section" color={p.quiet} layout={{ marginTop: 14, marginBottom: 8, marginHorizontal: 22 }}>{x.title}</T>
                  <SettingGroup>{x.rows.map((r) => <View key={r.label}>{r.row}</View>)}</SettingGroup>
                </View>
              ))
            : null}
          {s && !shown.length ? <Hint icon="search">No setting matches.</Hint> : null}
          {s && !isOwner ? <Hint>Only the Owner changes who can do what; you see them as they are.</Hint> : null}
        </ScrollViewContent>
      </ScrollView>
      <ToastView ui={ui} uiStore={uiStore} bottom={insets.bottom + 16} />
    </Page>
  )
}

export { EmptyNote }
