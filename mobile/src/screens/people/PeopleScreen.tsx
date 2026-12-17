'use no memo'
// Area 8, People: members with their role in blue words; tap one for their role (each role says in one line what
// it allows, q221), and removal. Invitation links (a role, when it ends, an optional email; each can be turned
// off) and personal links with a PIN (q219: project leads make them here; the link opens only this project after
// a 4-digit PIN). Changes to who can get in need a connection and say so.

import { useEffect, useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { useAdmin, useApp, useSession, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { atLeast, ROLE_LINE, ROLE_NAME, ROLE_ORDER } from '../../data/server'
import { inviteUrl, pinLinkUrl, type Member } from '../../data/admin'
import type { Role } from '../../data/types'
import { copyText, shareText } from '../../native/phone'
import { Icon } from '../../ui/Icon'
import { Avatar, BigButton, HeaderButton, Pressable, RoundButton } from '../../ui/parts'
import { T } from '../../ui/T'
import { EmptyNote, Field, Header, LabeledField, Page, Panel, SearchField, Section } from '../../ui/frame'
import { Group, GroupLabel, Hint, InfoCard, Row, SheetScreen } from '../../ui/sheet'
import { openChoice } from '../../ui/choice'
import { ago, day } from '../../ui/format'
import { ToastView } from '../common'

export function displayName(username: string) {
  return username === username.toLowerCase() ? username.charAt(0).toUpperCase() + username.slice(1) : username
}

/** My role in a project, as the server last said. */
export function useMyRole(projectId: string): Role {
  const session = useSession()
  return session.projectById(projectId)?.role ?? session.project?.me.role ?? 'viewer'
}

/** The role menu (q221): every role with one line; roles above your own greyed with who can give them. */
export function chooseRole(nav: ReturnType<typeof useNav>, mine: Role, value: Role | undefined, title: string, onPick: (r: Role) => void) {
  openChoice(
    nav,
    {
      title,
      value,
      options: ROLE_ORDER.map((r) => ({
        key: r,
        label: ROLE_NAME[r],
        sub: ROLE_LINE[r],
        disabledWhy: ROLE_ORDER.indexOf(r) > ROLE_ORDER.indexOf(mine) ? `Above your own role (${ROLE_NAME[mine]}). ${r === 'owner' ? 'An Owner' : 'A Maintainer or Owner'} can give it.` : undefined,
      })),
    },
    (k) => onPick(k as Role),
  )
}

export function PeopleScreen() {
  const { projectId } = useParams('People')
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const admin = useAdmin()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<'everyone' | Role>('everyone')
  const mine = useMyRole(projectId)
  const lead = atLeast(mine, 'project_lead')
  const x = admin.project(projectId)
  const project = session.projectById(projectId)
  useEffect(() => {
    void admin.load(projectId, { invites: lead })
  }, [admin, projectId, lead])
  const members = (x.members ?? []).filter((m) => (only === 'everyone' || m.role === only) && (!q || `${m.username} ${m.email ?? ''}`.toLowerCase().includes(q.toLowerCase())))
  const notLead = `Project leads and above. You are ${ROLE_NAME[mine].toLowerCase()} here.`
  return (
    <Page>
      {/* Dec 12: People is Project settings → Members, as on the laptop */}
      <Header
        title="Members"
        sub="Project settings"
        onBack={() => nav.goBack()}
        right={lead ? <RoundButton icon="user-plus" onPress={() => nav.navigate('AddPeople', { projectId })} /> : undefined}
      />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: insets.bottom + 40 }}>
          <SearchField value={q} onChange={setQ} placeholder="Name or email" />
          <Pressable
            onPress={() => openChoice(nav, { title: 'Show', value: only, options: [{ key: 'everyone', label: 'Everyone' }, ...ROLE_ORDER.map((r) => ({ key: r, label: `${ROLE_NAME[r]}s` }))] }, (k) => setOnly(k as typeof only))}
            layout={{ height: 44, flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 8, marginTop: 6 }}
          >
            <T t="rowRightStrong" color={p.blue}>{only === 'everyone' ? 'Everyone' : `${ROLE_NAME[only]}s`}</T>
            <Icon name="chevron-down" size={16} color={p.blue} />
          </Pressable>
          {x.membersError ? (
            <InfoCard>
              <T t="body" color={p.ink}>{x.membersError}</T>
            </InfoCard>
          ) : null}
          {!x.members && admin.loading.has(projectId) ? <Hint icon="refresh-cw">Getting the people in this project…</Hint> : null}
          {!x.members && !admin.loading.has(projectId) && !x.membersError ? <Hint icon="cloud-off">{session.canReach ? 'No people loaded yet.' : 'Offline: the people list shows once this phone has been online here.'}</Hint> : null}
          {members.length > 0 ? (
            <View style={{ background: p.paper, cornerRadius: 24, boxShadow: shadows.card }} layout={{ overflow: 'hidden', marginTop: 4 }}>
              {members.map((m, i) => (
                <MemberRow key={m.userId} m={m} first={i === 0} projectId={projectId} isManager={project?.managerName === m.username} />
              ))}
            </View>
          ) : null}
          {x.members && members.length === 0 ? <EmptyNote icon="users" title="Nobody matches" text="Try another name or role." /> : null}

          <Section>Invitation links</Section>
          <Panel inset={56}>
            {(x.invites ?? []).map((l) => (
              <Row key={l.token} icon="link-2" label={l.email ? `For ${l.email}` : 'Anyone with the link'} sub={`${ROLE_NAME[l.role]} · ${l.expiresAt ? `ends ${day(Date.parse(l.expiresAt))}` : 'never ends'}`} rightIcon="chevron-right" onPress={() => nav.navigate('InviteLink', { projectId, token: l.token })} />
            ))}
            {lead ? <Row icon="link-2" label="New invitation link" tone="primary" onPress={() => nav.navigate('NewInvite', { projectId })} /> : <Row icon="link-2" label="New invitation link" disabledWhy={notLead} />}
          </Panel>

          <Section>Personal links with a PIN</Section>
          <Panel inset={56}>
            {x.pinLinks.map((l) => (
              <Row key={l.token} icon="key-round" label={displayName(l.username)} sub={`${ROLE_NAME[l.role]} · only this project · ${l.revoked ? 'turned off' : `ends ${day(Date.parse(l.expiresAt))}`}`} rightIcon="chevron-right" onPress={() => nav.navigate('PinMade', { projectId, token: l.token })} />
            ))}
            {lead ? (
              <Row icon="key-round" label="Make a link for one person" sub="No email needed; they type a 4-digit PIN" tone="primary" onPress={() => nav.navigate('NewPin', { projectId })} />
            ) : (
              <Row icon="key-round" label="Make a link for one person" disabledWhy={notLead} />
            )}
          </Panel>
          <Panel inset={56}>
            <Row icon="eye" label="Who sees this list" sub="Set by the organization" disabledWhy="The organization’s settings choose who sees the member list; they’re changed on a computer." />
            <Row
              icon="log-out"
              label="Leave this project"
              tone="danger"
              onPress={() => {
                const me = x.members?.find((m) => m.isMe)
                if (!me) return uiStore.toast('You aren’t a direct member here; your access comes through the organization.')
                nav.navigate('Member', { projectId, userId: me.userId })
              }}
            />
          </Panel>
          {x.at ? <Hint icon="clock">{`Checked ${ago(x.at)}.`}</Hint> : null}
        </ScrollViewContent>
      </ScrollView>
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}

/** A member: their role (with what it allows), and removal with Undo. */
/**
 * A member (Dec 12, Sam's note #10): the name, and under it how they came in ("Via organization", "Direct invite",
 * the laptop's words); the role on the right with a ⌄, as on the laptop's Members table, so nothing runs under it.
 * The role opens the role choice when you may change it; the row opens the member.
 */
function MemberRow({ m, first, projectId, isManager }: { m: Member; first: boolean; projectId: string; isManager: boolean }) {
  const p = usePalette()
  const nav = useNav()
  const admin = useAdmin()
  const { ui } = useApp()
  const mine = useMyRole(projectId)
  const canChange = atLeast(mine, 'project_lead') && !m.isMe && ROLE_ORDER.indexOf(m.role) < ROLE_ORDER.indexOf(mine)
  const how = m.source === 'org' ? 'Via organization' : m.source && m.source !== 'direct' && m.source !== 'override' ? `Via ${m.source}` : 'Direct invite'
  const changeRole = () =>
    chooseRole(nav, mine, m.role, `Role for ${displayName(m.username)}`, async (r) => {
      if (r === m.role) return
      const was = m.role
      const err = await admin.setRole(projectId, m, r)
      if (err) return ui.toast(err)
      ui.toast(`${displayName(m.username)} is ${ROLE_NAME[r].toLowerCase()} now.`, { label: 'Undo', run: () => void admin.setRole(projectId, { ...m, role: r }, was) })
    })
  return (
    <Pressable onPress={() => nav.navigate('Member', { projectId, userId: m.userId })} layout={{ minHeight: 66, paddingVertical: 10, paddingLeft: 16, paddingRight: 8, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      {first ? null : <View style={{ background: p.line }} layout={{ position: 'absolute', top: 0, left: 70, right: 0, height: 1 }} />}
      <Avatar name={m.username} large />
      <View layout={{ flex: 1, minWidth: 0 }}>
        <T t="listTitle" color={p.ink} numberOfLines={1}>{`${displayName(m.username)}${m.isMe ? ' (you)' : ''}`}</T>
        <T t="rowSub" color={p.quiet} numberOfLines={1} layout={{ marginTop: 2 }}>{`${how}${isManager ? ' · Manager' : ''}`}</T>
      </View>
      <Pressable onPress={canChange ? changeRole : () => nav.navigate('Member', { projectId, userId: m.userId })} layout={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 8, flexShrink: 0 }}>
        <T t="rowRightStrong" color={canChange ? p.blue : p.slate} numberOfLines={1}>{ROLE_NAME[m.role]}</T>
        {canChange ? <Icon name="chevron-down" size={16} color={p.blue} /> : null}
      </Pressable>
    </Pressable>
  )
}

export function MemberSheet() {
  const { projectId, userId } = useParams('Member')
  const admin = useAdmin()
  const { ui } = useApp()
  const nav = useNav()
  const mine = useMyRole(projectId)
  const lead = atLeast(mine, 'project_lead')
  const m = admin.project(projectId).members?.find((x) => x.userId === userId)
  if (!m) return <SheetScreen title="Member" onClose={() => nav.goBack()}><Hint>This person isn’t in the project any more.</Hint></SheetScreen>
  const outranks = ROLE_ORDER.indexOf(m.role) > ROLE_ORDER.indexOf(mine) || (ROLE_ORDER.indexOf(m.role) >= ROLE_ORDER.indexOf(mine) && !m.isMe)
  const changeRole = () =>
    chooseRole(nav, mine, m.role, `Role for ${displayName(m.username)}`, async (r) => {
      if (r === m.role) return
      const was = m.role
      const err = await admin.setRole(projectId, m, r)
      if (err) return ui.toast(err)
      ui.toast(`${displayName(m.username)} is ${ROLE_NAME[r].toLowerCase()} now.`, { label: 'Undo', run: () => void admin.setRole(projectId, { ...m, role: r }, was) })
    })
  const remove = async () => {
    nav.goBack()
    const err = await admin.remove(projectId, m)
    if (err) return ui.toast(err)
    ui.toast(m.isMe ? 'You left the project.' : `${displayName(m.username)} was removed.`, m.isMe ? undefined : { label: 'Undo', run: () => void admin.addPerson(projectId, m.username, m.role) })
  }
  return (
    <SheetScreen title={`${displayName(m.username)}${m.isMe ? ' (you)' : ''}`} sub={m.email ?? undefined} onClose={() => nav.goBack()}>
      <Group>
        {lead && !outranks && !m.isMe ? (
          <Row icon="shield-check" label={`Role: ${ROLE_NAME[m.role]}`} sub={ROLE_LINE[m.role]} rightIcon="chevron-right" onPress={changeRole} />
        ) : (
          <Row icon="shield-check" label={`Role: ${ROLE_NAME[m.role]}`} sub={ROLE_LINE[m.role]} disabledWhy={m.isMe ? 'Someone else changes your own role.' : lead ? 'Their role is as high as yours or higher.' : 'Project leads and above change roles.'} />
        )}
        <Row icon="languages" label="Languages" sub={m.source && m.source !== 'direct' && m.source !== 'override' ? `Through the ${m.source === 'org' ? 'organization' : m.source}` : 'Every language in the project'} disabledWhy="Choosing languages per person is done on a computer for now." />
      </Group>
      <Group>
        {m.isMe ? (
          <Row icon="log-out" label="Leave this project" sub="Asks first: you’d need an invitation to come back" tone="danger" onPress={() => openChoice(nav, { title: 'Leave this project?', sub: 'You’d need a new invitation to come back.', options: [{ key: 'leave', label: 'Leave', icon: 'log-out' }, { key: 'stay', label: 'Stay' }] }, (k) => k === 'leave' && void remove())} />
        ) : lead && !outranks ? (
          <Row icon="trash-2" label="Remove from this project" sub="Access through the organization stays" tone="danger" onPress={() => void remove()} />
        ) : (
          <Row icon="trash-2" label="Remove from this project" disabledWhy={lead ? 'Their role is as high as yours or higher.' : 'Project leads and above remove people.'} />
        )}
      </Group>
      {!m.isMe ? <Hint>Removing every way in (organization, groups, links) is done on a computer, where each path is listed first.</Hint> : null}
    </SheetScreen>
  )
}

/** Add people: someone with an account (by username or email), with a role; or a link. */
export function AddPeopleSheet() {
  const { projectId } = useParams('AddPeople')
  const admin = useAdmin()
  const { ui } = useApp()
  const nav = useNav()
  const mine = useMyRole(projectId)
  const [who, setWho] = useState('')
  const [role, setRole] = useState<Role>('contributor')
  const [busy, setBusy] = useState(false)
  const add = async () => {
    setBusy(true)
    const err = await admin.addPerson(projectId, who.trim(), role)
    setBusy(false)
    if (err) return ui.toast(err)
    nav.goBack()
    ui.toast(`${displayName(who.trim())} was added as ${ROLE_NAME[role].toLowerCase()}.`)
  }
  return (
    <SheetScreen title="Add people" sub="Someone with an Aquilla account" onClose={() => nav.goBack()} pinned={<BigButton label={busy ? 'Adding…' : 'Add'} tone="primary" isDisabled={!who.trim() || busy} onPress={() => void add()} />}>
      <View layout={{ paddingHorizontal: 16 }}>
        <LabeledField label="Username" value={who} onChange={setWho} placeholder="Their Aquilla username" />
      </View>
      <GroupLabel>Role</GroupLabel>
      <Group>
        <Row icon="shield-check" label={ROLE_NAME[role]} sub={ROLE_LINE[role]} rightIcon="chevron-right" onPress={() => chooseRole(nav, mine, role, 'Role', setRole)} />
      </Group>
      <GroupLabel>No account yet?</GroupLabel>
      <Group>
        <Row icon="link-2" label="Make an invitation link" sub="They make an account when they open it" rightIcon="chevron-right" onPress={() => { nav.goBack(); nav.navigate('NewInvite', { projectId }) }} />
      </Group>
    </SheetScreen>
  )
}

/** A new invitation link: a role, when it ends, and an optional email. */
export function NewInviteSheet() {
  const { projectId } = useParams('NewInvite')
  const admin = useAdmin()
  const { ui } = useApp()
  const nav = useNav()
  const mine = useMyRole(projectId)
  const [role, setRole] = useState<Role>('contributor')
  const [days, setDays] = useState<number | null>(30)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const ends: [string, number | null][] = [['In 7 days', 7], ['In 30 days', 30], ['In 90 days', 90], ['Never', null]]
  const make = async () => {
    setBusy(true)
    const r = await admin.createInvite(projectId, { role, days, email: email.trim() || undefined })
    setBusy(false)
    if (typeof r === 'string') return ui.toast(r)
    nav.goBack()
    nav.navigate('InviteLink', { projectId, token: r.token })
  }
  return (
    <SheetScreen title="New invitation link" sub="Anyone who opens it joins with this role" onClose={() => nav.goBack()} pinned={<BigButton label={busy ? 'Making…' : 'Make the link'} tone="primary" isDisabled={busy} onPress={() => void make()} />}>
      <Group>
        <Row icon="shield-check" label={`Role: ${ROLE_NAME[role]}`} sub={ROLE_LINE[role]} rightIcon="chevron-right" onPress={() => chooseRole(nav, mine, role, 'Role', setRole)} />
        <Row icon="calendar" label="Ends" right={ends.find((e) => e[1] === days)?.[0]} rightIcon="chevron-right" onPress={() => openChoice(nav, { title: 'The link ends', value: String(days), options: ends.map(([l, d]) => ({ key: String(d), label: l })) }, (k) => setDays(k === 'null' ? null : Number(k)))} />
      </Group>
      <View layout={{ paddingHorizontal: 16 }}>
        <LabeledField label="Only for this email (optional)" value={email} onChange={setEmail} keyboard="email" placeholder="name@example.org" />
      </View>
      <Hint>With an email, only that person can use it, and the server sends it to them.</Hint>
    </SheetScreen>
  )
}

/** An invitation link: copy, share, turn it off. */
export function InviteLinkSheet() {
  const { projectId, token } = useParams('InviteLink')
  const admin = useAdmin()
  const { ui } = useApp()
  const nav = useNav()
  const l = admin.project(projectId).invites?.find((x) => x.token === token)
  if (!l) return <SheetScreen title="Invitation link" onClose={() => nav.goBack()}><Hint>This link was turned off.</Hint></SheetScreen>
  const url = inviteUrl(token)
  return (
    <SheetScreen title="Invitation link" sub={`${ROLE_NAME[l.role]} · ${l.expiresAt ? `ends ${day(Date.parse(l.expiresAt))}` : 'never ends'}`} onClose={() => nav.goBack()} pinned={<BigButton label="Copy the link" icon="copy" tone="primary" onPress={() => { copyText(url); ui.toast('Link copied.') }} />}>
      <InfoCard>
        <T t="small" color="#64748B">{url}</T>
      </InfoCard>
      <Group>
        <Row icon="share" label="Share it" onPress={() => shareText(url, 'Join the project on Aquilla')} />
        {l.email ? <Row icon="mail" label={`Made for ${l.email}`} sub="The server sent it to them" /> : null}
        <Row icon="ban" label="Turn it off" sub="Nobody new can join with it" tone="danger" onPress={async () => { const err = await admin.revokeInvite(projectId, token); nav.goBack(); ui.toast(err ?? 'Link turned off.') }} />
      </Group>
    </SheetScreen>
  )
}

/** A personal link with a PIN for one person in the project (q219). */
export function NewPinSheet() {
  const { projectId } = useParams('NewPin')
  const admin = useAdmin()
  const { ui } = useApp()
  const nav = useNav()
  const mine = useMyRole(projectId)
  const members = (admin.project(projectId).members ?? []).filter((m) => !m.isMe)
  const [who, setWho] = useState<Member | undefined>(undefined)
  const [role, setRole] = useState<Role>('contributor')
  const [busy, setBusy] = useState(false)
  const make = async () => {
    if (!who) return
    setBusy(true)
    const r = await admin.createPinLink(projectId, who, role)
    setBusy(false)
    if (typeof r === 'string') return ui.toast(r)
    nav.goBack()
    nav.navigate('PinMade', { projectId, token: r.token })
  }
  return (
    <SheetScreen title="A link for one person" sub="Opens only this project, after a 4-digit PIN" onClose={() => nav.goBack()} pinned={<BigButton label={busy ? 'Making…' : 'Make the link and PIN'} tone="primary" isDisabled={!who || busy} onPress={() => void make()} />}>
      <GroupLabel>Who it’s for</GroupLabel>
      <Group>
        <Row
          icon="user"
          label={who ? displayName(who.username) : 'Choose a person'}
          sub={who ? ROLE_NAME[who.role] : 'Someone with an account in this project'}
          rightIcon="chevron-right"
          onPress={() => openChoice(nav, { title: 'Who it’s for', value: who?.userId, options: members.map((m) => ({ key: m.userId, label: displayName(m.username), sub: ROLE_NAME[m.role] })) }, (k) => setWho(members.find((m) => m.userId === k)))}
        />
        <Row icon="shield-check" label={`Role through the link: ${ROLE_NAME[role]}`} sub={ROLE_LINE[role]} rightIcon="chevron-right" onPress={() => chooseRole(nav, mine, role, 'Role through the link', setRole)} />
      </Group>
      <Hint>For volunteers on shared or old phones: no email and no password, only the link and a PIN. The person needs an account first; a Maintainer makes one on a computer.</Hint>
    </SheetScreen>
  )
}

/** The PIN to send separately, and the link. Shown once: the server keeps only a scrambled copy of the PIN. */
export function PinMadeSheet() {
  const { projectId, token } = useParams('PinMade')
  const p = usePalette()
  const admin = useAdmin()
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const l = admin.project(projectId).pinLinks.find((x) => x.token === token)
  if (!l) return <SheetScreen title="Personal link" onClose={() => nav.goBack()}><Hint>This link is gone.</Hint></SheetScreen>
  const url = pinLinkUrl(token)
  const name = session.projectById(projectId)?.name ?? ''
  return (
    <SheetScreen
      title={`Link for ${displayName(l.username)}`}
      sub={l.revoked ? 'Turned off' : 'Send the link and the PIN separately'}
      onClose={() => nav.goBack()}
      pinned={l.revoked ? undefined : <BigButton label="Copy the link" icon="copy" tone="primary" onPress={() => { copyText(url); ui.toast('Link copied. Send the PIN another way.') }} />}
    >
      {l.pin && !l.revoked ? (
        <View style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, marginBottom: 10, paddingVertical: 18, flexDirection: 'row', justifyContent: 'center', gap: 28 }}>
          {l.pin.split('').map((d, i) => (
            <T key={i} t="pinDigit" color={p.ink}>{d}</T>
          ))}
        </View>
      ) : !l.revoked ? (
        <Hint icon="lock">The PIN was shown when the link was made. To give a new one, turn this link off and make another.</Hint>
      ) : null}
      <Group>
        <Row icon="key-round" label="Opens only this project" sub={`${name}, after the PIN`} />
        {!l.revoked ? <Row icon="ban" label="Turn it off" tone="danger" onPress={async () => { const err = await admin.revokePinLink(projectId, token); ui.toast(err ?? 'Link turned off.') }} /> : null}
      </Group>
    </SheetScreen>
  )
}

export { Field }
