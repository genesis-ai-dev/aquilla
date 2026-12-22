'use no memo'
// Organization settings: the organization (name, teams, leave), who can do what in every project (Owner only), what
// new projects start with (with "N projects changed this" and Reset), and the set-ups that stay on a computer.
// Meeting Dec 14: no blue section links at the top; one page of groups with a search. Short lines, no info buttons.
// Logic as the NitroUI app's OrgSettingsScreen; changes need a connection, save as one versioned write, with Undo.

import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button } from 'heroui-native'
import { BookOpen, Calendar, ChartBar, CheckCheck, ClipboardList, FileSpreadsheet, FileUp, Gauge, Hand, HardDriveDownload, Hash, KeyRound, Languages, Layers, ListChecks, LogOut, type LucideIcon, MessageSquare, Mic, PenLine, Repeat, Upload, Users } from 'lucide-react-native'
import { useState, type ReactElement } from 'react'
import { Platform, View } from 'react-native'
import { Group, Hint, Row, SwitchRow } from '../../../components/rows'
import { roleChoice, SearchBox, SettingsPage, Stepper, useChoice, useTextEdit } from '../../../components/settings/parts'
import { invalidate, keepValue, keptValue, useLoad } from '../../../components/settings/useLoad'
import { displayName } from '../../../components/settings/parts'
import { notify } from '../../../components/toast'
import { ORG_IMAGE_MAX_BYTES, ORG_IMAGE_TYPES, type OrgSettings } from '../../../data/org'
import { OrgAvatar } from '../../../components/Avatar'
import { dropPickedCopy, fileSize, pickFiles, readBytes } from '../../../platform/files'
import { atLeast, ROLE_NAME, ROLE_ORDER } from '../../../data/server'
import type { Role } from '../../../data/types'
import { useSession } from '../../../state/app'

const WHO_CAN: { key: string; icon: LucideIcon; label: string; fallback: number | boolean; kind?: 'switch' }[] = [
  { key: 'assignmentMinRole', icon: ClipboardList, label: 'Hand out work', fallback: 500 },
  { key: 'allowSelfAssignment', icon: Hand, label: 'Take work themselves', fallback: false, kind: 'switch' },
  { key: 'allowScopedLaneAssignment', icon: Languages, label: 'Coordinators assign', fallback: false, kind: 'switch' },
  { key: 'commentCreateMinRole', icon: MessageSquare, label: 'Comment', fallback: 200 },
  { key: 'commentResolveMinRole', icon: ListChecks, label: 'Resolve others’ comments', fallback: 400 },
  { key: 'exportMinRole', icon: Upload, label: 'Export', fallback: 100 },
  { key: 'importMinRole', icon: FileUp, label: 'Import', fallback: 500 },
  { key: 'egressMinRole', icon: HardDriveDownload, label: 'Data egress', fallback: 700 },
  { key: 'languageEditMinRole', icon: Languages, label: 'Change languages', fallback: 500 },
  { key: 'termbaseEditMinRole', icon: BookOpen, label: 'Manage terminology', fallback: 500 },
  { key: 'rosterViewMinRole', icon: Users, label: 'See the member list', fallback: 400 },
  { key: 'memberProgressViewMinRole', icon: ChartBar, label: 'See each person’s progress', fallback: 600 },
]
const levelRole = (n: number): Role => ROLE_ORDER[Math.max(0, Math.min(6, Math.round(n / 100) - 1))]!
const roleLevelOf = (r: Role) => (ROLE_ORDER.indexOf(r) + 1) * 100

const NEW_PROJECTS: { key: string; icon: LucideIcon; label: string; sub: string; kind: 'switch' | 'count'; fallback: boolean | number }[] = [
  { key: 'countStructuralCells', icon: Hash, label: 'Headings count as lines', sub: 'They show in progress', kind: 'switch', fallback: true },
  { key: 'validationCount', icon: CheckCheck, label: 'Validations per line', sub: 'Before a line counts as done', kind: 'count', fallback: 1 },
  { key: 'validationCountAudio', icon: Mic, label: 'Approvals per recording', sub: 'Before a recording counts as done', kind: 'count', fallback: 1 },
  { key: 'autoPropagateRepetitions', icon: Repeat, label: 'Fill in repeated lines', sub: 'A line written once fills its repeats', kind: 'switch', fallback: true },
]

export default function OrgSettingsPage() {
  const { orgId } = useLocalSearchParams<{ orgId: string }>()
  const session = useSession()
  const router = useRouter()
  const choice = useChoice()
  const edit = useTextEdit()
  const org = session.orgs.find((o) => o.id === orgId)
  const [q, setQ] = useState('')
  const [saving, setSaving] = useState(false)
  const loaded = useLoad(`settings:${orgId}`, () => session.server.org.settings(orgId))
  const s = loaded.data
  const isOwner = org?.role === 'owner'
  const canDefaults = !!org && atLeast(org.role, 'maintainer')
  // q307: Owners and Admins change the picture, and only once the server sends pictures (imageUrl null or a URL; a
  // server without them leaves it undefined, and the row stays away)
  const canImage = !!org && atLeast(org.role, 'maintainer') && org.imageUrl !== undefined
  const [imageBusy, setImageBusy] = useState(false)

  const save = async (key: string, value: unknown, label: string) => {
    if (!s) return
    if (!session.canReach) return notify('Organization settings change with a connection; nothing was changed.')
    const before = s.settings[key]
    setSaving(true)
    try {
      const next = await session.server.org.saveSettings(orgId, { ...s.settings, [key]: value }, s.version)
      keepValue(`settings:${orgId}`, next)
      notify(label, {
        label: 'Undo',
        run: () => {
          const cur = keptValue<OrgSettings>(`settings:${orgId}`)!
          const back = { ...cur.settings }
          if (before === undefined) delete back[key]
          else back[key] = before
          void session.server.org.saveSettings(orgId, back, cur.version).then(
            (v) => {
              keepValue(`settings:${orgId}`, v)
              loaded.reload()
            },
            (e: unknown) => notify(e instanceof Error ? e.message : 'Undo didn’t go through.'),
          )
        },
      })
    } catch (e) {
      notify(e instanceof Error ? e.message : 'It didn’t save.')
      loaded.reload()
    } finally {
      setSaving(false)
    }
  }
  const reset = async (key: string, label: string) => {
    if (!session.canReach) return notify('Resetting projects needs a connection.')
    try {
      await session.server.org.resetOverrides(orgId, key)
      loaded.reload()
      notify(`Every project follows “${label}” now.`)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'It didn’t reset.')
    }
  }
  const rename = () =>
    edit.open({ title: 'Organization name', value: org?.name ?? '', label: 'Name' }, (name) => {
      if (!name || name === org?.name) return
      session.server.org.rename(orgId, name).then(
        () => {
          void session.refresh()
          notify('Renamed.')
        },
        (e: unknown) => notify(e instanceof Error ? e.message : 'It didn’t rename.'),
      )
    })
  const members = useLoad(`members:${orgId}`, () => session.server.org.members(orgId))
  /** An Owner hands the organization to someone first (the server keeps at least one Owner), then leaves. */
  const handOver = () => {
    const others = (members.data ?? []).filter((m) => !m.isMe)
    if (!others.length) return notify(members.loading ? 'Getting the members…' : 'Nobody else is in the organization to hand it to. Invite someone first.')
    const owners = others.filter((m) => m.role === 'owner')
    choice.open(
      {
        title: 'Hand over the organization',
        sub: owners.length ? 'Someone is already an Owner; you can leave now too' : 'They become an Owner, then you can leave',
        options: [...(owners.length ? [{ key: '__leave', label: 'Leave now', sub: `${owners.map((o) => displayName(o.username)).join(', ')} stays as Owner` }] : []), ...others.filter((m) => m.role !== 'owner').map((m) => ({ key: m.userId, label: displayName(m.username), sub: ROLE_NAME[m.role] }))],
      },
      async (k) => {
        if (k === '__leave') return leave()
        const to = others.find((m) => m.userId === k)
        if (!to) return
        if (!session.canReach) return notify('Handing over needs a connection; nothing was changed.')
        try {
          await session.server.manage.setOrgRole(orgId, to.username, 'owner')
          invalidate(`members:${orgId}`)
          notify(`${displayName(to.username)} is an Owner now.`)
          setTimeout(leave, 400)
        } catch (e) {
          notify(e instanceof Error ? e.message : 'It didn’t go through.')
        }
      },
    )
  }
  const leave = () =>
    choice.open({ title: `Leave ${org?.name}?`, sub: 'You lose its projects until someone invites you again', options: [{ key: 'stay', label: 'Stay' }, { key: 'leave', label: 'Leave the organization' }] }, (k) => {
      if (k !== 'leave') return
      session.server.org.leave(orgId).then(
        () => {
          void session.refresh()
          router.dismissTo('/you')
        },
        (e: unknown) => notify(e instanceof Error ? e.message : 'It didn’t go through.'),
      )
    })

  const tooBig = 'That picture is over 2 MB. Choose a smaller one.'
  const pickImage = async () => {
    if (!session.canReach) return notify('Changing the picture needs a connection.')
    // Busy from the first tap, so a second tap while the picker is open starts nothing
    setImageBusy(true)
    let picked: string | undefined
    try {
      const files = await pickFiles(ORG_IMAGE_TYPES, false, false)
      if (files === undefined) return notify('This build can’t open the phone’s files.')
      const f = files[0]
      if (!f) return
      picked = f.uri
      // The picker doesn't always know the size: ask the file before reading a possibly huge one into memory
      const size = f.size || fileSize(f.uri)
      if (size === undefined || size > ORG_IMAGE_MAX_BYTES) return notify(size === undefined ? 'The picture couldn’t be read.' : tooBig)
      const bytes = await readBytes(f.uri)
      if (!bytes) return notify('The picture couldn’t be read.')
      if (bytes.length > ORG_IMAGE_MAX_BYTES) return notify(tooBig)
      const url = await session.server.org.setImage(orgId, { bytes, type: f.mimeType || 'image/jpeg', name: f.name })
      session.setOrgImage(orgId, url)
      notify('The organization has its picture now.')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'It didn’t go through.')
    } finally {
      if (picked) dropPickedCopy(picked)
      setImageBusy(false)
    }
  }
  const removeImage = async () => {
    if (!session.canReach) return notify('Changing the picture needs a connection.')
    setImageBusy(true)
    try {
      await session.server.org.removeImage(orgId)
      session.setOrgImage(orgId, null)
      notify('The organization shows its letters again.')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'It didn’t go through.')
    } finally {
      setImageBusy(false)
    }
  }
  const changeImage = () => {
    if (!org || imageBusy) return
    const has = !!org.imageUrl
    choice.open(
      {
        title: 'Organization picture',
        sub: 'A PNG, JPEG or WebP up to 2 MB, shown as a square',
        options: [
          // Android's picker offers the gallery beside files; the iPhone's opens Files only
          { key: 'pick', label: has ? 'Choose another picture' : 'Choose a picture', sub: Platform.OS === 'android' ? 'From your photos or files' : 'From your files' },
          ...(has ? [{ key: 'remove', label: 'Use its letters again', sub: 'The first letters of its name on a colour' }] : []),
        ],
      },
      (k) => {
        if (k === 'pick') void pickImage()
        if (k === 'remove') void removeImage()
      },
    )
  }

  const notOwner = isOwner ? (saving ? 'Saving…' : undefined) : 'Only the organization’s Owner changes this.'
  const sections: { title: string; rows: [string, ReactElement][] }[] = [
    {
      title: 'The organization',
      rows: [
        ['Name', <Row key="name" icon={PenLine} title="Name" right={org?.name} next={isOwner} disabledWhy={isOwner ? undefined : 'The Owner renames the organization.'} onPress={rename} />],
        ...(canImage && org
          ? ([['Picture', <Row key="image" lead={<OrgAvatar name={org.name} imageUrl={org.imageUrl} personal={org.personal} size="sm" />} title="Picture" sub="Shown beside its name" right={imageBusy ? 'Saving…' : undefined} next onPress={changeImage} />]] as [string, ReactElement][])
          : []),
        ['Teams', <Row key="teams" icon={Layers} title="Teams" next onPress={() => router.push({ pathname: '/org/[orgId]/teams', params: { orgId } })} />],
        ['Leave the organization', <Row key="leave" icon={LogOut} tone="danger" title="Leave the organization" sub={isOwner ? 'Hand it to someone first' : undefined} onPress={isOwner ? handOver : leave} />],
      ],
    },
    {
      title: 'Who can, in every project',
      rows: WHO_CAN.map((w): [string, ReactElement] => {
        const raw = s?.settings[w.key]
        if (w.kind === 'switch') {
          const v = typeof raw === 'boolean' ? raw : (w.fallback as boolean)
          return [w.label, <SwitchRow key={w.key} icon={w.icon} title={w.label} value={v} disabledWhy={notOwner} onChange={(nv) => void save(w.key, nv, `${w.label}: ${nv ? 'on' : 'off'}.`)} />]
        }
        const role = levelRole(typeof raw === 'number' ? raw : (w.fallback as number))
        const words = `${ROLE_NAME[role]}${role === 'owner' ? ' only' : ' and up'}`
        return [
          w.label,
          <Row key={w.key} icon={w.icon} title={w.label} right={words} next={isOwner} disabledWhy={notOwner} onPress={() => choice.open(roleChoice('owner', role, w.label), (k) => void save(w.key, roleLevelOf(k as Role), `${w.label}: ${ROLE_NAME[k as Role]}${k === 'owner' ? ' only' : ' and up'}.`))} />,
        ]
      }),
    },
    {
      title: 'New projects start with',
      rows: NEW_PROJECTS.map((n): [string, ReactElement] => {
        const raw = s?.settings[n.key]
        const changed = s?.overrides[n.key] ?? 0
        const locked = canDefaults ? undefined : 'Maintainers and the Owner set what new projects start with.'
        const sub = changed ? `${changed} project${changed === 1 ? '' : 's'} changed this` : n.sub
        const resetButton = changed && canDefaults ? <Button size="sm" variant="ghost" onPress={() => void reset(n.key, n.label)}>Reset them</Button> : null
        if (n.kind === 'switch') {
          const v = typeof raw === 'boolean' ? raw : (n.fallback as boolean)
          return [
            n.label,
            <View key={n.key}>
              <SwitchRow icon={n.icon} title={n.label} sub={sub} value={v} disabledWhy={locked} onChange={(nv) => void save(n.key, nv, `${n.label}: ${nv ? 'on' : 'off'} for new projects.`)} />
              {resetButton ? <View className="items-start px-12 pb-2">{resetButton}</View> : null}
            </View>,
          ]
        }
        const v = typeof raw === 'number' ? raw : (n.fallback as number)
        return [
          n.label,
          <View key={n.key}>
            <Row icon={n.icon} title={n.label} sub={sub} trailing={<Stepper value={v} min={1} max={5} isDisabled={!!locked} onChange={(nv) => void save(n.key, nv, `${n.label}: ${nv} for new projects.`)} />} />
            {resetButton ? <View className="items-start px-12 pb-2">{resetButton}</View> : null}
          </View>,
        ]
      }),
    },
    {
      title: 'Plan, rules, connections',
      rows: [
        ['Plan and billing', <Row key="plan" icon={Gauge} title="Plan and billing" right="Computer" disabledWhy="The plan, AI usage and credits are managed on a computer." />],
        ['AI keys', <Row key="keys" icon={KeyRound} title="AI keys" right="Computer" disabledWhy="Provider keys are pasted and checked on a computer." />],
        ['Translation rules and knowledge base', <Row key="rules" icon={BookOpen} title="Rules and knowledge base" right="Computer" disabledWhy="Rules and the knowledge base are edited on a computer; the agent reads them on the phone too." />],
        ['Monday.com', <Row key="monday" icon={Calendar} title="Monday.com" right="Computer" disabledWhy="Connecting another service needs its own sign-in, on a computer." />],
        ['Airtable', <Row key="airtable" icon={FileSpreadsheet} title="Airtable" right="Computer" disabledWhy="Connecting another service needs its own sign-in, on a computer." />],
      ],
    },
  ]
  const words = q.trim().toLowerCase()
  const shown = sections.map((x) => ({ ...x, rows: x.rows.filter(([label]) => !words || label.toLowerCase().includes(words) || x.title.toLowerCase().includes(words)) })).filter((x) => x.rows.length)

  return (
    <SettingsPage>
      <Stack.Screen options={{ headerShown: true, title: 'Organization settings' }} />
      <SearchBox value={q} onChange={setQ} placeholder="Find a setting" />
      {!s && loaded.loading ? <Hint>Getting the organization’s settings…</Hint> : null}
      {loaded.error ? <Hint>{loaded.error}</Hint> : null}
      {s
        ? shown.map((x) => (
            <Group key={x.title} label={x.title}>
              {x.rows.map(([, row]) => row)}
            </Group>
          ))
        : null}
      {s && !shown.length ? <Hint>No setting matches.</Hint> : null}
      {s && !isOwner ? <Hint>Only the Owner changes who can do what.</Hint> : null}
      {choice.sheet}
      {edit.sheet}
    </SettingsPage>
  )
}
