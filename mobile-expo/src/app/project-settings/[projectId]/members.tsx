'use no memo'
// Project settings → Members: everyone in the project with their role (tap the role to change it, tap the person for
// their sheet), invitation links and personal links with a PIN (q219). All the adding happens in ONE bottom sheet with
// nested steps (Add people → or make an invitation link → the link; Make a PIN link → the PIN), so Back steps back
// and the step's button stays above the keyboard. Changes to who can get in need a connection and say so.
// Logic as the NitroUI app's PeopleScreen and its sheets.

import { OrgAvatar, PersonAvatar } from '../../../components/Avatar'
import * as Clipboard from 'expo-clipboard'
import { Stack, useLocalSearchParams } from 'expo-router'
import { Button, ListGroup, type BottomSheetRef } from 'heroui-native'
import { Ban, Building2, Calendar, ChevronDown, Copy, Eye, KeyRound, Languages, Layers, Link2, LogOut, Mail, Share as ShareIcon, ShieldCheck, Trash2, User, UserPlus } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Share, Text, View } from 'react-native'
import { Icon } from '../../../components/Icon'
import { Group, Hint, Row } from '../../../components/rows'
import { Sheet, StepSheets, useSteps } from '../../../components/Sheet'
import { ago, day, displayName, DropdownRow, Field, roleChoice, SearchBox, SettingsPage, useChoice, useMyRole } from '../../../components/settings/parts'
import { notify } from '../../../components/toast'
import { inviteUrl, pinLinkUrl, type Member } from '../../../data/admin'
import type { Grant } from '../../../data/manage'
import { invalidate, useLoad } from '../../../components/settings/useLoad'
import { atLeast, ROLE_LINE, ROLE_NAME, ROLE_ORDER } from '../../../data/server'
import type { Role } from '../../../data/types'
import { useAdmin, useSession } from '../../../state/app'
import { Tick } from '../../../components/choice'
import { RowsSkeleton } from '../../../components/Skeletons'

type Step = 'member' | 'languages' | 'add' | 'newInvite' | 'invite' | 'newPin' | 'pin'

export default function Members() {
  const { projectId, add } = useLocalSearchParams<{ projectId: string; add?: string }>()
  const session = useSession()
  const admin = useAdmin()
  const choice = useChoice()
  const sheet = useRef<BottomSheetRef>(null)
  const addedOnce = useRef(false)
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<'everyone' | Role>('everyone')
  const [target, setTarget] = useState<{ step: Step; userId?: string; token?: string }>({ step: 'add' })
  const mine = useMyRole(projectId)
  const lead = atLeast(mine, 'project_lead')
  const x = admin.project(projectId)
  const project = session.projectById(projectId)
  useEffect(() => {
    // Asks again when the connection comes back (a page opened offline would otherwise wait forever)
    if (session.canReach) void admin.load(projectId, { invites: lead })
  }, [admin, projectId, lead, session.canReach])
  const members = (x.members ?? []).filter((m) => (only === 'everyone' || m.role === only) && (!q || `${m.username} ${m.email ?? ''}`.toLowerCase().includes(q.toLowerCase())))
  const notLead = `Project leads and above. You are ${ROLE_NAME[mine].toLowerCase()} here.`
  const open = (step: Step, extra: { userId?: string; token?: string } = {}) => {
    setTarget({ step, ...extra })
    void sheet.current?.present()
  }
  // Home's ⋯ → Add a person lands here with the add sheet open
  useEffect(() => {
    if (add !== '1' || addedOnce.current || !lead) return
    addedOnce.current = true
    const t = setTimeout(() => open('add'), 350)
    return () => clearTimeout(t)
  }, [add, lead]) // eslint-disable-line react-hooks/exhaustive-deps
  const changeRole = (m: Member) =>
    choice.open(roleChoice(mine, m.role, `Role for ${displayName(m.username)}`), async (k) => {
      const r = k as Role
      if (r === m.role) return
      const was = m.role
      const err = await admin.setRole(projectId, m, r)
      if (err) return notify(err)
      notify(`${displayName(m.username)} is ${ROLE_NAME[r].toLowerCase()} now.`, { label: 'Undo', run: () => void admin.setRole(projectId, { ...m, role: r }, was) })
    })

  return (
    <SettingsPage
      footer={
        lead ? (
          <Button className="flex-1" onPress={() => open('add')}>
            <Icon icon={UserPlus} tone="foreground" size={18} />
            <Button.Label>Add people</Button.Label>
          </Button>
        ) : undefined
      }
    >
      <Stack.Screen options={{ headerShown: true, title: 'Members' }} />
      <SearchBox value={q} onChange={setQ} placeholder="Name or email" />
      <Group>
        <Row
          icon={Eye}
          title="Show"
          right={only === 'everyone' ? 'Everyone' : `${ROLE_NAME[only]}s`}
          next
          onPress={() => choice.open({ title: 'Show', value: only, options: [{ key: 'everyone', label: 'Everyone' }, ...ROLE_ORDER.map((r) => ({ key: r, label: `${ROLE_NAME[r]}s` }))] }, (k) => setOnly(k as typeof only))}
        />
      </Group>
      {x.membersError ? <Hint>{x.membersError}</Hint> : null}
      {/* Rows shaped like people until the list comes; never "no people" before it has */}
      {admin.error && !x.members ? <Hint>{admin.error}</Hint> : null}
      {!x.members && !x.membersError && !admin.error && session.canReach ? <RowsSkeleton rows={4} /> : null}
      {!x.members && !x.membersError && !session.canReach ? <Hint>Offline: the list shows once this phone has been online here.</Hint> : null}
      {members.length ? (
        <ListGroup>
          {members.map((m) => {
            const canChange = lead && !m.isMe && ROLE_ORDER.indexOf(m.role) < ROLE_ORDER.indexOf(mine)
            const how = m.source === 'org' ? 'Via organization' : m.source && m.source !== 'direct' && m.source !== 'override' ? `Via ${m.source}` : 'Direct invite'
            return (
              <ListGroup.Item key={m.userId} onPress={() => open('member', { userId: m.userId })}>
                <ListGroup.ItemPrefix>
                  <PersonAvatar name={m.username} />
                </ListGroup.ItemPrefix>
                <ListGroup.ItemContent>
                  <ListGroup.ItemTitle>{`${displayName(m.username)}${m.isMe ? ' (you)' : ''}`}</ListGroup.ItemTitle>
                  <ListGroup.ItemDescription>{`${how}${project?.managerName === m.username ? ' · Manager' : ''}`}</ListGroup.ItemDescription>
                </ListGroup.ItemContent>
                {/* The role as words, blue with a ⌄ when it can be changed (no pill buttons, Sam's rule) */}
                <Pressable accessibilityRole="button" accessibilityLabel={`${ROLE_NAME[m.role]}${canChange ? ', change role' : ''}`} disabled={!canChange} onPress={() => changeRole(m)} className="min-h-11 flex-row items-center gap-1 pl-2 active:opacity-60">
                  <Text className={`font-sans text-sm font-semibold leading-5 ${canChange ? 'text-accent' : 'text-muted'}`}>{ROLE_NAME[m.role]}</Text>
                  {canChange ? <Icon icon={ChevronDown} size={16} tone="accent" /> : null}
                </Pressable>
              </ListGroup.Item>
            )
          })}
        </ListGroup>
      ) : null}
      {x.members && members.length === 0 ? <Hint>Nobody matches.</Hint> : null}

      <Group label="Invitation links">
        {(x.invites ?? []).map((l) => (
          <Row key={l.token} icon={Link2} title={l.email ? `For ${l.email}` : 'Anyone with the link'} sub={`${ROLE_NAME[l.role]} · ${l.expiresAt ? `ends ${day(Date.parse(l.expiresAt))}` : 'never ends'}`} next onPress={() => open('invite', { token: l.token })} />
        ))}
        <Row icon={Link2} tone="accent" title="New invitation link" disabledWhy={lead ? undefined : notLead} onPress={() => open('newInvite')} />
      </Group>
      <Group label="Personal links with a PIN">
        {x.pinLinks.map((l) => (
          <Row key={l.token} icon={KeyRound} title={displayName(l.username)} sub={`${ROLE_NAME[l.role]} · ${l.revoked ? 'turned off' : `ends ${day(Date.parse(l.expiresAt))}`}`} next onPress={() => open('pin', { token: l.token })} />
        ))}
        <Row icon={KeyRound} tone="accent" title="Make a link for one person" sub="No email needed; they type a PIN" disabledWhy={lead ? undefined : notLead} onPress={() => open('newPin')} />
      </Group>
      <Group>
        <Row icon={Eye} title="Who sees this list" right="Organization" disabledWhy="The organization’s settings choose who sees the member list." />
        <Row
          icon={LogOut}
          tone="danger"
          title="Leave this project"
          onPress={() => {
            const me = x.members?.find((m) => m.isMe)
            if (!me) return notify('You aren’t a direct member here; your access comes through the organization.')
            open('member', { userId: me.userId })
          }}
        />
      </Group>
      {x.at ? <Hint>{`Checked ${ago(x.at)}.`}</Hint> : null}
      <PeopleSheet sheetRef={sheet} projectId={projectId} initial={target} onRole={changeRole} />
      {choice.sheet}
    </SettingsPage>
  )
}

/** The sheets for a member and for adding people and links: each next step opens as a sheet on top (q301). */
function PeopleSheet({ sheetRef, projectId, initial, onRole }: { sheetRef: React.RefObject<BottomSheetRef | null>; projectId: string; initial: { step: Step; userId?: string; token?: string }; onRole: (m: Member) => void }) {
  const session = useSession()
  const admin = useAdmin()
  const choice = useChoice()
  const steps = useSteps<Step>(initial.step)
  const [userId, setUserId] = useState(initial.userId)
  const [token, setToken] = useState(initial.token)
  const [who, setWho] = useState('')
  const [role, setRole] = useState<Role>('contributor')
  const [days, setDays] = useState<number | null>(30)
  const [email, setEmail] = useState('')
  const [pinFor, setPinFor] = useState<Member | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [laneSel, setLaneSel] = useState<string[] | undefined>(undefined)
  const mine = useMyRole(projectId)
  const lead = atLeast(mine, 'project_lead')
  const x = admin.project(projectId)
  const orgId = session.projectById(projectId)?.orgId
  const projectOrg = session.orgs.find((o) => o.id === orgId)
  const asked = steps.stack.includes('member') || steps.stack.includes('languages')
  const memberLanes = useLoad(`member-lanes:${projectId}:${asked && lead ? (userId ?? '') : ''}`, () => (asked && lead && userId ? session.server.manage.memberLanes(projectId, userId) : Promise.resolve(undefined)))
  const access = useLoad(`person-access:${orgId ?? ''}:${asked && lead ? (userId ?? '') : ''}`, () => (asked && lead && userId && orgId ? session.server.manage.personAccess(orgId, userId) : Promise.resolve(undefined)))
  // Each opening starts at the step the page asked for
  useEffect(() => {
    steps.reset(initial.step)
    setUserId(initial.userId)
    setToken(initial.token)
    setWho('')
    setEmail('')
    setPinFor(undefined)
    setLaneSel(undefined)
    setRole('contributor')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial])
  const close = () => void sheetRef.current?.dismiss()
  const ends: [string, number | null][] = [['In 7 days', 7], ['In 30 days', 30], ['In 90 days', 90], ['Never', null]]
  const pickRole = (title: string) => choice.open(roleChoice(mine, role, title), (k) => setRole(k as Role))
  const removeWay = (m: Member, g: Grant) => {
    const place = g.path[g.path.length - 1]?.name ?? 'there'
    choice.open(
      {
        title: `Remove ${displayName(m.username)}’s way in?`,
        sub: g.grant.type === 'org' ? `Out of ${place} and all its projects` : g.grant.type === 'team' ? `Out of the team ${place}` : `No more ${place}`,
        options: [{ key: 'keep', label: 'Keep it' }, { key: 'remove', label: 'Remove' }],
      },
      async (k) => {
        if (k !== 'remove' || !orgId || !userId) return
        if (!session.canReach) return notify('Removing access needs a connection; nothing was changed.')
        try {
          await session.server.manage.removeGrant(orgId, userId, g.grant)
          invalidate(`person-access:${orgId}:${userId}`)
          void admin.load(projectId, { invites: lead })
          notify(`${displayName(m.username)} no longer has access through ${place}.`)
        } catch (e) {
          notify(e instanceof Error ? e.message : 'It wasn’t removed.')
        }
      },
    )
  }

  const render = (step: Step, ref: React.RefObject<BottomSheetRef | null>) => {
  let title = ''
  let sub: string | undefined
  let footer: React.ReactNode
  let body: React.ReactNode

  if (step === 'member') {
    const m = x.members?.find((y) => y.userId === userId)
    title = m ? `${displayName(m.username)}${m.isMe ? ' (you)' : ''}` : 'Member'
    sub = m?.email
    if (!m) body = <Hint>This person isn’t in the project any more.</Hint>
    else {
      const outranks = ROLE_ORDER.indexOf(m.role) > ROLE_ORDER.indexOf(mine) || (ROLE_ORDER.indexOf(m.role) >= ROLE_ORDER.indexOf(mine) && !m.isMe)
      const allLanguages = atLeast(m.role, 'maintainer')
      const names = (memberLanes.data?.laneIds ?? []).map((id) => memberLanes.data?.lanes.find((l) => l.id === id)?.name ?? id)
      const langWords = allLanguages || (memberLanes.data && !names.length) ? 'Every language in the project' : memberLanes.data ? names.join(', ') : lead ? 'Not loaded yet' : 'Every language in the project'
      // The ways in that aren't this project's own membership (that one is "Remove from this project" below)
      const others = m.isMe || !lead ? [] : (access.data?.grants ?? []).filter((g: Grant) => g.grant.type === 'org' || g.grant.type === 'team' || (g.grant.type === 'lane' && g.path.some((p) => p.type === 'project' && p.id === projectId)))
      const remove = async () => {
        close()
        const err = await admin.remove(projectId, m)
        if (err) return notify(err)
        notify(m.isMe ? 'You left the project.' : `${displayName(m.username)} was removed.`, m.isMe ? undefined : { label: 'Undo', run: () => void admin.addPerson(projectId, m.username, m.role) })
      }
      body = (
        <>
          <Group>
            <Row icon={ShieldCheck} title={`Role: ${ROLE_NAME[m.role]}`} sub={ROLE_LINE[m.role]} next={lead && !outranks && !m.isMe} disabledWhy={lead && !outranks && !m.isMe ? undefined : m.isMe ? 'Someone else changes your own role.' : lead ? 'Their role is as high as yours or higher.' : 'Project leads and above change roles.'} onPress={() => onRole(m)} />
            <Row
              icon={Languages}
              title="Languages"
              sub={langWords}
              next={lead && !allLanguages && !!memberLanes.data}
              disabledWhy={
                allLanguages
                  ? 'Maintainers and Owners work in every language.'
                  : !lead
                    ? 'Project leads and up choose people’s languages.'
                    : memberLanes.data
                      ? undefined
                      : (memberLanes.error ?? (session.canReach ? 'Getting their languages…' : 'Their languages show once this phone is online.'))
              }
              onPress={() => {
                // Opened only once their languages are here: an empty choice saved before they load would give every language
                if (!memberLanes.data) return
                setLaneSel(memberLanes.data.laneIds)
                steps.go('languages')
              }}
            />
          </Group>
          {others.length ? (
            <Group label="Other ways in">
              {others.map((g) => (
                <Row
                  key={`${g.grant.type}:${g.grant.id}`}
                  icon={g.grant.type === 'org' ? Building2 : g.grant.type === 'team' ? Layers : Languages}
                  lead={g.grant.type === 'org' ? <OrgAvatar name={projectOrg?.name ?? g.path[g.path.length - 1]?.name ?? '?'} imageUrl={projectOrg?.imageUrl} personal={projectOrg?.personal} size="sm" /> : undefined}
                  title={g.path[g.path.length - 1]?.name ?? 'Access'}
                  sub={`${g.grant.type === 'org' ? 'The organization: every project in it' : g.grant.type === 'team' ? 'A team: its projects' : 'One language'} · ${ROLE_NAME[g.role]}`}
                  trailing={
                    <Button size="sm" variant="danger-soft" onPress={() => removeWay(m, g)}>
                      Remove
                    </Button>
                  }
                />
              ))}
            </Group>
          ) : null}
          {access.error && !m.isMe && lead ? <Hint>{access.error}</Hint> : null}
        </>
      )
      footer = m.isMe ? (
        <Button variant="danger" className="flex-1" onPress={() => choice.open({ title: 'Leave this project?', sub: 'You’d need a new invitation to come back', options: [{ key: 'stay', label: 'Stay' }, { key: 'leave', label: 'Leave' }] }, (k) => k === 'leave' && void remove())}>
          Leave this project
        </Button>
      ) : lead && !outranks ? (
        <Button variant="danger-soft" className="flex-1" onPress={() => void remove()}>
          <Icon icon={Trash2} tone="danger" size={18} />
          <Button.Label>Remove from this project</Button.Label>
        </Button>
      ) : undefined
    }
  } else if (step === 'languages') {
    const m = x.members?.find((y) => y.userId === userId)
    const lanes = memberLanes.data?.lanes ?? []
    const sel = laneSel ?? memberLanes.data?.laneIds ?? []
    title = 'Languages'
    sub = m ? `What ${displayName(m.username)} works in` : undefined
    const flip = (id: string) => setLaneSel(sel.includes(id) ? sel.filter((y) => y !== id) : [...sel, id])
    const save = async () => {
      if (!m || !userId) return
      if (!session.canReach) return notify('Changing languages needs a connection. Your choice stays here.')
      setBusy(true)
      try {
        await session.server.manage.setMemberLanes(projectId, userId, sel)
        invalidate(`member-lanes:${projectId}:${userId}`)
        steps.back()
        notify(sel.length ? `${displayName(m.username)} works in ${sel.length === 1 ? 'one language' : `${sel.length} languages`} now.` : `${displayName(m.username)} works in every language now.`)
      } catch (e) {
        notify(e instanceof Error ? e.message : 'It didn’t change.')
      } finally {
        setBusy(false)
      }
    }
    body = (
      <>
        <Group>
          {lanes.map((l) => {
            const on = sel.includes(l.id)
            return (
              <Pressable key={l.id} accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => flip(l.id)} className="min-h-12 flex-row items-center gap-3 px-4 py-2 active:opacity-70">
                <View pointerEvents="none">
                  <Tick on={on} />
                </View>
                <Text className="flex-1 font-sans text-base leading-6 text-foreground">{l.name}</Text>
              </Pressable>
            )
          })}
        </Group>
        {memberLanes.loading && !memberLanes.data ? <Hint>Getting the languages…</Hint> : null}
        {memberLanes.error ? <Hint>{memberLanes.error}</Hint> : null}
        <Hint>None ticked: every language in the project, now and later.</Hint>
      </>
    )
    footer = (
      <Button className="flex-1" isDisabled={busy || !memberLanes.data} onPress={() => void save()}>
        {busy ? 'Saving…' : 'Save'}
      </Button>
    )
  } else if (step === 'add') {
    title = 'Add people'
    sub = 'Someone with an Aquilla account'
    const add = async () => {
      setBusy(true)
      const err = await admin.addPerson(projectId, who.trim(), role)
      setBusy(false)
      if (err) return notify(err)
      close()
      notify(`${displayName(who.trim())} was added as ${ROLE_NAME[role].toLowerCase()}.`)
    }
    body = (
      <>
        <Field label="Username" value={who} onChange={setWho} placeholder="Their Aquilla username" />
        <Group label="Role">
          <Row icon={ShieldCheck} title={ROLE_NAME[role]} sub={ROLE_LINE[role]} next onPress={() => pickRole('Role')} />
        </Group>
        <Group label="No account yet?">
          <Row icon={Link2} title="Make an invitation link" sub="They make an account when they open it" next onPress={() => steps.go('newInvite')} />
        </Group>
      </>
    )
    footer = (
      <Button className="flex-1" isDisabled={!who.trim() || busy} onPress={() => void add()}>
        {busy ? 'Adding…' : 'Add'}
      </Button>
    )
  } else if (step === 'newInvite') {
    title = 'New invitation link'
    sub = 'Anyone who opens it joins with this role'
    const make = async () => {
      setBusy(true)
      const r = await admin.createInvite(projectId, { role, days, email: email.trim() || undefined })
      setBusy(false)
      if (typeof r === 'string') return notify(r)
      setToken(r.token)
      steps.go('invite')
    }
    body = (
      <>
        <Group>
          <Row icon={ShieldCheck} title={`Role: ${ROLE_NAME[role]}`} sub={ROLE_LINE[role]} next onPress={() => pickRole('Role')} />
          <DropdownRow icon={Calendar} title="Ends" value={String(days)} options={ends.map(([l, d]) => ({ key: String(d), label: l }))} onChange={(k) => setDays(k === 'null' ? null : Number(k))} />
        </Group>
        <Field label="Only for this email (optional)" value={email} onChange={setEmail} keyboard="email-address" placeholder="name@example.org" />
        <Hint>With an email, only that person can use it, and the server sends it to them.</Hint>
      </>
    )
    footer = (
      <Button className="flex-1" isDisabled={busy} onPress={() => void make()}>
        {busy ? 'Making…' : 'Make the link'}
      </Button>
    )
  } else if (step === 'invite') {
    const l = x.invites?.find((y) => y.token === token)
    title = 'Invitation link'
    sub = l ? `${ROLE_NAME[l.role]} · ${l.expiresAt ? `ends ${day(Date.parse(l.expiresAt))}` : 'never ends'}` : undefined
    const url = token ? inviteUrl(token) : ''
    body = l ? (
      <>
        <Text selectable className="rounded-2xl bg-surface-secondary p-3 font-sans text-sm leading-5 text-muted">
          {url}
        </Text>
        <Group>
          <Row icon={ShareIcon} title="Share it" onPress={() => void Share.share({ message: url, title: 'Join the project on Aquilla' })} />
          {l.email ? <Row icon={Mail} title={`Made for ${l.email}`} sub="The server sent it to them" /> : null}
          <Row
            icon={Ban}
            tone="danger"
            title="Turn it off"
            sub="Nobody new can join with it"
            onPress={async () => {
              const err = await admin.revokeInvite(projectId, l.token)
              close()
              notify(err ?? 'Link turned off.')
            }}
          />
        </Group>
      </>
    ) : (
      <Hint>This link was turned off.</Hint>
    )
    footer = l ? (
      <Button className="flex-1" onPress={() => void Clipboard.setStringAsync(url).then(() => notify('Link copied.'))}>
        <Icon icon={Copy} tone="foreground" size={18} />
        <Button.Label>Copy the link</Button.Label>
      </Button>
    ) : undefined
  } else if (step === 'newPin') {
    title = 'A link for one person'
    sub = 'Opens only this project, after a 4-digit PIN'
    const people = (x.members ?? []).filter((m) => !m.isMe)
    const make = async () => {
      if (!pinFor) return
      setBusy(true)
      const r = await admin.createPinLink(projectId, pinFor, role)
      setBusy(false)
      if (typeof r === 'string') return notify(r)
      setToken(r.token)
      steps.go('pin')
    }
    body = (
      <>
        <Group label="Who it’s for">
          <Row icon={User} title={pinFor ? displayName(pinFor.username) : 'Choose a person'} sub={pinFor ? ROLE_NAME[pinFor.role] : 'Someone with an account in this project'} next onPress={() => choice.open({ title: 'Who it’s for', value: pinFor?.userId, options: people.map((m) => ({ key: m.userId, label: displayName(m.username), sub: ROLE_NAME[m.role] })) }, (k) => setPinFor(people.find((m) => m.userId === k)))} />
          <Row icon={ShieldCheck} title={`Role through the link: ${ROLE_NAME[role]}`} sub={ROLE_LINE[role]} next onPress={() => pickRole('Role through the link')} />
        </Group>
        <Hint>For volunteers on shared or old phones: no email or password, only the link and a PIN.</Hint>
      </>
    )
    footer = (
      <Button className="flex-1" isDisabled={!pinFor || busy} onPress={() => void make()}>
        {busy ? 'Making…' : 'Make the link and PIN'}
      </Button>
    )
  } else {
    const l = x.pinLinks.find((y) => y.token === token)
    title = l ? `Link for ${displayName(l.username)}` : 'Personal link'
    sub = l ? (l.revoked ? 'Turned off' : 'Send the link and the PIN separately') : undefined
    const url = token ? pinLinkUrl(token) : ''
    body = l ? (
      <>
        {l.pin && !l.revoked ? (
          <View className="flex-row justify-center gap-7 rounded-2xl bg-surface py-4">
            {l.pin.split('').map((d, i) => (
              <Text key={i} className="font-sans text-4xl font-semibold leading-[48px] text-foreground">
                {d}
              </Text>
            ))}
          </View>
        ) : !l.revoked ? (
          <Hint>The PIN was shown when the link was made. For a new one, turn this link off and make another.</Hint>
        ) : null}
        <Group>
          <Row icon={KeyRound} title="Opens only this project" sub={`${session.projectById(projectId)?.name ?? ''}, after the PIN`} />
          {!l.revoked ? (
            <Row
              icon={Ban}
              tone="danger"
              title="Turn it off"
              onPress={async () => {
                const err = await admin.revokePinLink(projectId, l.token)
                notify(err ?? 'Link turned off.')
              }}
            />
          ) : null}
        </Group>
      </>
    ) : (
      <Hint>This link is gone.</Hint>
    )
    footer = l && !l.revoked ? (
      <Button className="flex-1" onPress={() => void Clipboard.setStringAsync(url).then(() => notify('Link copied. Send the PIN another way.'))}>
        <Icon icon={Copy} tone="foreground" size={18} />
        <Button.Label>Copy the link</Button.Label>
      </Button>
    ) : undefined
  }

  return (
    <Sheet sheetRef={ref} title={title} sub={sub} footer={footer}>
      {body}
    </Sheet>
  )
  }

  return (
    <>
      <StepSheets steps={steps} sheetRef={sheetRef} render={render} />
      {choice.sheet}
    </>
  )
}
