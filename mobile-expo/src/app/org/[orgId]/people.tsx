'use no memo'
// People and access: search, invitations not taken yet (with Cancel), members (a person opens their sheet: their
// role and every project they're in), Give access (an email and a role, in a sheet with Send above the keyboard), and
// the list as a spreadsheet. Changes need a connection and say so. Logic as the NitroUI app's OrgPeopleScreen.

import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Avatar, Button, ListGroup, type BottomSheetRef } from 'heroui-native'
import { FileDown, Folder, History, Layers, Mail, ShieldCheck, UserPlus } from 'lucide-react-native'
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
import { atLeast, ROLE_NAME } from '../../../data/server'
import type { Role } from '../../../data/types'
import { useSession } from '../../../state/app'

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
        <Row icon={History} title="Access history" right="Computer" disabledWhy="Who was given or lost access, and when, opens on a computer." />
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
                  <Avatar alt={m.username} size="sm">
                    <Avatar.Fallback>{m.username.slice(0, 1).toUpperCase()}</Avatar.Fallback>
                  </Avatar>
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
        ListEmptyComponent={<Text className="px-4 py-2 font-sans text-sm leading-5 text-muted">{!members.data && members.loading ? 'Getting the members…' : 'Nobody matches.'}</Text>}
      />
      {/* Give access sits in the thumb zone */}
      {canInvite ? (
        <View className="absolute bottom-0 left-0 right-0 bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
          <Button onPress={() => void inviteSheet.current?.present()}>
            <Icon icon={UserPlus} tone="foreground" size={18} />
            <Button.Label>Give access</Button.Label>
          </Button>
        </View>
      ) : null}
      <PersonSheet sheetRef={personSheet} orgId={orgId} userId={person} />
      <InviteSheet sheetRef={inviteSheet} orgId={orgId} />
    </View>
  )
}

/** One person: their role here and every project they're in. */
function PersonSheet({ sheetRef, orgId, userId }: { sheetRef: React.RefObject<BottomSheetRef | null>; orgId: string; userId?: string }) {
  const session = useSession()
  const router = useRouter()
  const org = session.orgs.find((o) => o.id === orgId)
  const m = keptValue<OrgMember[]>(`members:${orgId}`)?.find((x) => x.userId === userId)
  const projects = useLoad(`person:${orgId}:${userId ?? ''}`, () => (userId ? session.server.org.memberProjects(orgId, userId) : Promise.resolve([])))
  return (
    <Sheet sheetRef={sheetRef} title={m ? `${displayName(m.username)}${m.isMe ? ' (you)' : ''}` : 'Person'} sub={m?.email}>
      {m ? (
        <>
          <Group>
            <Row icon={ShieldCheck} title={`${ROLE_NAME[m.role]} in ${org?.name ?? 'the organization'}`} sub={m.lastActiveAt ? `Last active ${ago(Date.parse(m.lastActiveAt))}` : 'Not active yet'} />
          </Group>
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
          <Hint>A project role is changed in that project’s Members. Changing an organization role is done on a computer.</Hint>
        </>
      ) : (
        <Hint>This person isn’t in the organization any more.</Hint>
      )}
    </Sheet>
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
