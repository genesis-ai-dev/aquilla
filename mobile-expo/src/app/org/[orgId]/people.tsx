'use no memo'
// People and access: search, invitations not taken yet (with Cancel), members (a person opens their sheet: their
// role and every project they're in), Give access (an email and a role, in a sheet with Send above the keyboard), and
// the list as a spreadsheet. Changes need a connection and say so. Logic as the NitroUI app's OrgPeopleScreen.

import { OrgAvatar, PersonAvatar } from '../../../components/Avatar'
import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, ListGroup, type BottomSheetRef } from 'heroui-native'
import { Building2, FileDown, Folder, History, Languages, Layers, Mail, ShieldCheck, UserPlus } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { Share, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon } from '../../../components/Icon'
import { Group, GroupLabel, Hint, Row } from '../../../components/rows'
import { Sheet } from '../../../components/Sheet'
import { ago, day, displayName, Field, roleChoice, SearchBox, useChoice } from '../../../components/settings/parts'
import { invalidate, keptValue, useLoad } from '../../../components/settings/useLoad'
import { notify } from '../../../components/toast'
import type { OrgInvite, OrgMember } from '../../../data/org'
import type { Grant, HistoryEntry } from '../../../data/manage'
import { atLeast, ROLE_NAME } from '../../../data/server'
import type { Role } from '../../../data/types'
import { useSession } from '../../../state/app'
import { RowsSkeleton } from '../../../components/Skeletons'

export default function OrgPeople() {
  const { orgId } = useLocalSearchParams<{ orgId: string }>()
  const session = useSession()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const org = session.orgs.find((o) => o.id === orgId)
  const [q, setQ] = useState('')
  const [person, setPerson] = useState<string | undefined>(undefined)
  const personSheet = useRef<BottomSheetRef>(null)
  const inviteSheet = useRef<BottomSheetRef>(null)
  const members = useLoad(`members:${orgId}`, () => session.server.org.members(orgId))
  const invites = useLoad(`invites:${orgId}`, () => session.server.org.invites(orgId))
  const canInvite = !!org && atLeast(org.role, 'maintainer')
  const words = q.trim().toLowerCase()
  const shown = (members.data ?? []).filter((m) => !words || `${m.username} ${m.email ?? ''}`.toLowerCase().includes(words))
  const waiting = (invites.data ?? []).filter((i) => !words || (i.email ?? '').toLowerCase().includes(words))
  const cancel = async (i: OrgInvite) => {
    if (!session.canReach) return notify('Cancelling an invitation needs a connection.')
    try {
      await session.server.org.cancelInvite(orgId, i.token)
      invites.reload()
      notify(`The invitation to ${i.email ?? 'them'} is cancelled.`)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'It didn’t cancel.')
    }
  }
  const exportList = () => {
    const rows = [['Name', 'Email', 'Role', 'Last active'], ...(members.data ?? []).map((m) => [m.username, m.email ?? '', ROLE_NAME[m.role], m.lastActiveAt ?? '']), ...(invites.data ?? []).map((i) => [`(invited) ${i.email ?? ''}`, i.email ?? '', ROLE_NAME[i.role], ''])]
    const csv = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n')
    void Share.share({ message: csv, title: `${org?.name ?? 'People'}: people and access` }).catch(() => notify('This phone can’t share from here.'))
  }
  const open = (userId: string) => {
    setPerson(userId)
    void personSheet.current?.present()
  }

  const header = (
    <View className="gap-4 px-4 pb-3 pt-2">
      <SearchBox value={q} onChange={setQ} placeholder="Name or email" />
      {members.error ? <Hint>{members.error}</Hint> : null}
      {waiting.length ? (
        <Group label="Invited, not joined yet">
          {waiting.map((i) => (
            <Row
              key={i.token}
              icon={Mail}
              title={i.email ?? 'Anyone with the link'}
              sub={`${ROLE_NAME[i.role]}${i.createdAt ? ` · sent ${day(Date.parse(i.createdAt))}` : ''}`}
              trailing={canInvite ? <Button size="sm" variant="secondary" onPress={() => void cancel(i)}>Cancel</Button> : undefined}
            />
          ))}
        </Group>
      ) : null}
      <GroupLabel>Members</GroupLabel>
    </View>
  )
  const footer = (
    <View className="gap-4 px-4 pt-4">
      <Group>
        <Row icon={Layers} title="Teams" sub="Folders that group projects" next onPress={() => router.push({ pathname: '/org/[orgId]/teams', params: { orgId } })} />
        <Row icon={FileDown} title="Export the list" sub="Everyone and their roles (CSV)" next onPress={exportList} />
      </Group>
    </View>
  )

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ headerShown: true, title: 'People and access' }} />
      <LegendList
        data={shown}
        keyExtractor={(m) => m.userId}
        estimatedItemSize={68}
        recycleItems
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        contentContainerStyle={{ paddingBottom: insets.bottom + 100 }}
        renderItem={({ item: m }) => (
          <View className="px-4">
            <ListGroup className="mb-2">
              <ListGroup.Item onPress={() => open(m.userId)}>
                <ListGroup.ItemPrefix>
                  <PersonAvatar name={m.username} />
                </ListGroup.ItemPrefix>
                <ListGroup.ItemContent>
                  <ListGroup.ItemTitle>{`${displayName(m.username)}${m.isMe ? ' (you)' : ''}`}</ListGroup.ItemTitle>
                  <ListGroup.ItemDescription>{`${ROLE_NAME[m.role]}${m.lastActiveAt ? ` · active ${ago(Date.parse(m.lastActiveAt))}` : ''}`}</ListGroup.ItemDescription>
                </ListGroup.ItemContent>
                <ListGroup.ItemSuffix />
              </ListGroup.Item>
            </ListGroup>
          </View>
        )}
        ListEmptyComponent={
          !members.data && members.loading ? (
            <View className="px-4">
              <RowsSkeleton rows={4} />
            </View>
          ) : members.data ? (
            <Text className="px-4 py-2 font-sans text-sm leading-5 text-muted">Nobody matches.</Text>
          ) : null
        }
      />
      {/* Give access sits in the thumb zone */}
      {canInvite ? (
        <View className="absolute bottom-0 left-0 right-0 bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
          <Button onPress={() => void inviteSheet.current?.present()}>
            <Icon icon={UserPlus} tone="accent-foreground" size={18} />
            <Button.Label>Give access</Button.Label>
          </Button>
        </View>
      ) : null}
      <PersonSheet sheetRef={personSheet} orgId={orgId} userId={person} />
      <InviteSheet sheetRef={inviteSheet} orgId={orgId} />
    </View>
  )
}

const PLACE_ICON = { org: Building2, team: Layers, project: Folder, lane: Languages } as const
const historyLine = (h: HistoryEntry) => {
  const place = h.path[h.path.length - 1]?.name ?? 'somewhere'
  const what = h.kind === 'granted' ? `Given ${h.after ? ROLE_NAME[h.after] : 'access'}` : h.kind === 'removed' ? 'Removed' : `${h.before ? ROLE_NAME[h.before] : '?'} → ${h.after ? ROLE_NAME[h.after] : '?'}`
  return { title: `${what} · ${place}`, sub: `${day(Date.parse(h.at))}${h.by ? ` · by ${displayName(h.by)}` : ''}` }
}

/** One person: their organization role (the Owner changes it), how they get in, their history, and their projects. */
function PersonSheet({ sheetRef, orgId, userId }: { sheetRef: React.RefObject<BottomSheetRef | null>; orgId: string; userId?: string }) {
  const session = useSession()
  const router = useRouter()
  const choice = useChoice()
  const org = session.orgs.find((o) => o.id === orgId)
  const isOwner = org?.role === 'owner'
  const canEdit = !!org && atLeast(org.role, 'maintainer')
  const m = keptValue<OrgMember[]>(`members:${orgId}`)?.find((x) => x.userId === userId)
  const projects = useLoad(`person:${orgId}:${userId ?? ''}`, () => (userId ? session.server.org.memberProjects(orgId, userId) : Promise.resolve([])))
  const access = useLoad(`person-access:${orgId}:${userId ?? ''}`, () => (userId ? session.server.manage.personAccess(orgId, userId) : Promise.resolve(undefined)))
  const changeRole = () => {
    if (!m) return
    if (!isOwner) return notify('Only the organization’s Owner changes organization roles.')
    if (m.isMe) return notify('Someone else changes your own organization role.')
    choice.open({ ...roleChoice('owner', m.role, `${displayName(m.username)} in ${org?.name ?? 'the organization'}`), sub: 'Owner hands them the organization too' }, async (k) => {
      const r = k as Role
      if (r === m.role) return
      if (!session.canReach) return notify('Changing a role needs a connection; nothing was changed.')
      try {
        await session.server.manage.setOrgRole(orgId, m.username, r)
        invalidate(`members:${orgId}`)
        invalidate(`person-access:${orgId}:${m.userId}`)
        const was = m.role
        notify(`${displayName(m.username)} is ${ROLE_NAME[r].toLowerCase()} in ${org?.name ?? 'the organization'} now.`, {
          label: 'Undo',
          run: () => void session.server.manage.setOrgRole(orgId, m.username, was).then(() => invalidate(`members:${orgId}`), (e: unknown) => notify(e instanceof Error ? e.message : 'Undo didn’t go through.')),
        })
      } catch (e) {
        notify(e instanceof Error ? e.message : 'It didn’t change.')
      }
    })
  }
  const remove = (g: Grant) => {
    if (!m) return
    const place = g.path[g.path.length - 1]?.name ?? 'there'
    choice.open(
      { title: `Remove ${displayName(m.username)}’s way in?`, sub: g.grant.type === 'org' ? `Out of ${place} and all its projects` : `Out of ${place}`, options: [{ key: 'keep', label: 'Keep it' }, { key: 'remove', label: 'Remove' }] },
      async (k) => {
        if (k !== 'remove') return
        if (!session.canReach) return notify('Removing access needs a connection; nothing was changed.')
        try {
          await session.server.manage.removeGrant(orgId, m.userId, g.grant)
          invalidate(`person-access:${orgId}:${m.userId}`)
          invalidate(`members:${orgId}`)
          if (g.grant.type === 'org') void sheetRef.current?.dismiss()
          notify(`${displayName(m.username)} no longer has access through ${place}.`)
        } catch (e) {
          notify(e instanceof Error ? e.message : 'It wasn’t removed.')
        }
      },
    )
  }
  const history = access.data?.history ?? []
  return (
    <>
    <Sheet sheetRef={sheetRef} title={m ? `${displayName(m.username)}${m.isMe ? ' (you)' : ''}` : 'Person'} sub={m?.email} detents={[0.6, 1]}>
      {m ? (
        <>
          <Group>
            <Row icon={ShieldCheck} title={`${ROLE_NAME[m.role]} in ${org?.name ?? 'the organization'}`} sub={m.lastActiveAt ? `Last active ${ago(Date.parse(m.lastActiveAt))}` : 'Not active yet'} next={isOwner && !m.isMe} onPress={changeRole} />
          </Group>
          {access.data?.grants.length ? (
            <Group label="How they get in">
              {access.data.grants.map((g) => (
                <Row
                  key={`${g.grant.type}:${g.grant.id}`}
                  icon={PLACE_ICON[g.grant.type]}
                  lead={g.grant.type === 'org' && org ? <OrgAvatar name={org.name} imageUrl={org.imageUrl} personal={org.personal} size="sm" /> : undefined}
                  title={g.path[g.path.length - 1]?.name ?? 'Access'}
                  sub={`${ROLE_NAME[g.role]}${g.grantedBy ? ` · by ${displayName(g.grantedBy)}` : ''}${g.grantedAt ? `, ${day(Date.parse(g.grantedAt))}` : ''}`}
                  trailing={canEdit && !m.isMe ? <Button size="sm" variant="danger-soft" onPress={() => remove(g)}>Remove</Button> : undefined}
                />
              ))}
            </Group>
          ) : null}
          {access.error ? <Hint>{access.error}</Hint> : null}
          <Group label="Where they can go">
            {(projects.data ?? []).map((x) => (
              <Row
                key={x.id}
                icon={Folder}
                title={x.name}
                right={ROLE_NAME[x.role]}
                next
                onPress={() => {
                  void sheetRef.current?.dismiss()
                  router.push({ pathname: '/project-settings/[projectId]/members', params: { projectId: x.id } })
                }}
              />
            ))}
          </Group>
          {projects.error ? <Hint>{projects.error}</Hint> : null}
          {projects.data && projects.data.length === 0 ? <Hint>No project of their own; they reach projects through the organization role.</Hint> : null}
          {history.length ? (
            <Group label="Access history">
              {history.slice(0, 12).map((h, i) => {
                const l = historyLine(h)
                return <Row key={`${h.at}-${i}`} icon={History} title={l.title} sub={l.sub} />
              })}
            </Group>
          ) : null}
          {access.loading && !access.data ? <Hint>Getting their access…</Hint> : null}
          <Hint>{isOwner ? 'A project role is changed in that project’s Members.' : 'The Owner changes organization roles; a project role is changed in that project’s Members.'}</Hint>
        </>
      ) : (
        <Hint>This person isn’t in the organization any more.</Hint>
      )}
    </Sheet>
    {choice.sheet}
    </>
  )
}

/** Give access: an email and a role in the organization; the server sends the invitation. */
function InviteSheet({ sheetRef, orgId }: { sheetRef: React.RefObject<BottomSheetRef | null>; orgId: string }) {
  const session = useSession()
  const choice = useChoice()
  const org = session.orgs.find((o) => o.id === orgId)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>('contributor')
  const [busy, setBusy] = useState(false)
  const mine = org?.role ?? 'viewer'
  const send = async () => {
    if (!session.canReach) return notify('Inviting someone needs a connection.')
    setBusy(true)
    try {
      await session.server.org.invite(orgId, { email: email.trim(), role })
      invalidate(`invites:${orgId}`)
      void sheetRef.current?.dismiss()
      notify(`Invitation sent to ${email.trim()}.`)
      setEmail('')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'It didn’t send.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Sheet
        sheetRef={sheetRef}
        title="Give access"
        sub={org?.name}
        footer={
          <Button className="flex-1" isDisabled={busy || !/^\S+@\S+\.\S+$/.test(email.trim())} onPress={() => void send()}>
            {busy ? 'Sending…' : 'Send the invitation'}
          </Button>
        }
      >
        <Field label="Email" value={email} onChange={setEmail} keyboard="email-address" placeholder="name@example.org" />
        <Group label="Role in the organization">
          <Row icon={ShieldCheck} title={ROLE_NAME[role]} next onPress={() => choice.open(roleChoice(mine === 'owner' ? 'maintainer' : mine, role, 'Role in the organization'), (k) => setRole(k as Role))} />
        </Group>
        <Hint>An organization role reaches every project in it. For one project only, use that project’s Members.</Hint>
      </Sheet>
      {choice.sheet}
    </>
  )
}
