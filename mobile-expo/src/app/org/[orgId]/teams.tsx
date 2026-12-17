'use no memo'
// Teams: the folders that group an organization's projects. Make a team (the button at the bottom), and in a team's
// sheet rename it, move a project into it, or take one out. A project moves the website's way (data/manage.ts): into
// the new team first, keeping the role and languages it had, then out of its old one. Maintainers and Owners of the
// organization change teams; everyone else sees them. Changes need a connection and say so.

import { Stack, useLocalSearchParams } from 'expo-router'
import { Button, type BottomSheetRef } from 'heroui-native'
import { Folder, FolderInput, FolderPlus, Pencil } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { Icon } from '../../../components/Icon'
import { Group, Hint, Row } from '../../../components/rows'
import { plural, SettingsPage, useChoice, useTextEdit } from '../../../components/settings/parts'
import { invalidate, useLoad } from '../../../components/settings/useLoad'
import { Sheet } from '../../../components/Sheet'
import { notify } from '../../../components/toast'
import type { TeamDetail } from '../../../data/manage'
import type { OrgTeam } from '../../../data/org'
import { atLeast, ROLE_NAME, ROLE_ORDER } from '../../../data/server'
import { useSession } from '../../../state/app'

const roleAt = (level: number) => ROLE_ORDER[Math.max(0, Math.min(6, Math.round(level / 100) - 1))]!

export default function OrgTeams() {
  const { orgId } = useLocalSearchParams<{ orgId: string }>()
  const session = useSession()
  const edit = useTextEdit()
  const sheet = useRef<BottomSheetRef>(null)
  const [open, setOpen] = useState<string>()
  const org = session.orgs.find((o) => o.id === orgId)
  const canEdit = !!org && atLeast(org.role, 'maintainer')
  const teams = useLoad(`teams:${orgId}`, () => session.server.org.teams(orgId))
  const ids = (teams.data ?? []).map((t) => t.id).join(',')
  const details = useLoad(`team-details:${orgId}:${ids}`, () => Promise.all((teams.data ?? []).map((t) => session.server.manage.team(orgId, t.id))))
  const reread = () => {
    invalidate(`teams:${orgId}`)
    details.reload()
  }
  const make = () =>
    edit.open({ title: 'New team', sub: 'A folder for some of the organization’s projects', value: '', label: 'Name', placeholder: 'Old Testament team' }, async (name) => {
      if (!name) return
      if (!session.canReach) return notify('Making a team needs a connection; nothing was made.')
      try {
        await session.server.manage.createTeam(orgId, name)
        reread()
        notify(`${name} is made. Move projects into it from its sheet.`)
      } catch (e) {
        notify(e instanceof Error ? e.message : 'The team wasn’t made.')
      }
    })
  return (
    <SettingsPage
      footer={
        canEdit ? (
          <Button className="flex-1" onPress={make}>
            <Icon icon={FolderPlus} tone="accent-foreground" size={18} />
            <Button.Label>New team</Button.Label>
          </Button>
        ) : undefined
      }
    >
      <Stack.Screen options={{ headerShown: true, title: 'Teams' }} />
      <Group>
        {(teams.data ?? []).map((t: OrgTeam) => (
          <Row
            key={t.id}
            icon={Folder}
            title={t.name}
            sub={`${plural(t.members, 'member', 'members')} · ${plural(t.projects, 'project', 'projects')}`}
            next
            onPress={() => {
              setOpen(t.id)
              void sheet.current?.present()
            }}
          />
        ))}
      </Group>
      {teams.data && teams.data.length === 0 ? <Hint>No teams yet.</Hint> : null}
      {!teams.data && teams.loading ? <Hint>Getting the teams…</Hint> : null}
      {teams.error ? <Hint>{teams.error}</Hint> : null}
      {!canEdit ? <Hint>The organization’s Maintainers and Owners make teams and move projects.</Hint> : null}
      <TeamSheet sheetRef={sheet} orgId={orgId} teamId={open} all={details.data ?? []} canEdit={canEdit} onChanged={reread} rename={edit.open} />
      {edit.sheet}
    </SettingsPage>
  )
}

function TeamSheet({
  sheetRef,
  orgId,
  teamId,
  all,
  canEdit,
  onChanged,
  rename,
}: {
  sheetRef: React.RefObject<BottomSheetRef | null>
  orgId: string
  teamId?: string
  all: TeamDetail[]
  canEdit: boolean
  onChanged: () => void
  rename: ReturnType<typeof useTextEdit>['open']
}) {
  const session = useSession()
  const choice = useChoice()
  const team = all.find((t) => t.id === teamId)
  const offline = () => notify('Changing teams needs a connection; nothing was changed.')
  const move = async (projectId: string, to: string | null, from: TeamDetail[], said: string) => {
    if (!session.canReach) return offline()
    try {
      await session.server.manage.moveProject(orgId, projectId, to, from)
      onChanged()
      notify(said)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'It didn’t move.')
    }
  }
  const projects = session.projects.filter((x) => x.orgId === orgId && !x.archived)
  const inHere = new Set(team?.projects.map((p) => p.id))
  const moveHere = () => {
    if (!team) return
    const options = projects
      .filter((x) => !inHere.has(x.id))
      .map((x) => {
        const was = all.filter((t) => t.projects.some((p) => p.id === x.id)).map((t) => t.name)
        return { key: x.id, label: x.name, sub: was.length ? `Now in ${was.join(', ')}` : 'In no team yet' }
      })
    if (!options.length) return notify('Every project of the organization is already in this team.')
    choice.open({ title: `Move a project into ${team.name}`, sub: 'It leaves its other team, keeping its role and languages', options }, (k) => {
      const x = projects.find((p) => p.id === k)
      void move(k, team.id, all, `${x?.name ?? 'The project'} is in ${team.name} now.`)
    })
  }
  return (
    <>
      <Sheet sheetRef={sheetRef} title={team?.name ?? 'Team'} sub={team ? plural(team.projects.length, 'project', 'projects') : undefined} detents={[0.6, 1]}>
        {team ? (
          <>
            {canEdit ? (
              <Group>
                <Row
                  icon={Pencil}
                  title="Rename"
                  right={team.name}
                  next
                  onPress={() =>
                    rename({ title: 'Rename the team', value: team.name, label: 'Name' }, async (n) => {
                      if (!n || n === team.name) return
                      if (!session.canReach) return offline()
                      try {
                        await session.server.manage.renameTeam(orgId, team.id, n)
                        onChanged()
                        notify(`The team is called ${n} now.`)
                      } catch (e) {
                        notify(e instanceof Error ? e.message : 'It wasn’t renamed.')
                      }
                    })
                  }
                />
                <Row icon={FolderInput} title="Move a project here" next onPress={moveHere} />
              </Group>
            ) : null}
            <Group label="Projects in it">
              {team.projects.map((p) => (
                <Row
                  key={p.id}
                  icon={Folder}
                  title={p.name}
                  sub={`Its people get ${ROLE_NAME[roleAt(p.roleLevel)]}${p.laneIds ? ` · ${plural(p.laneIds.length, 'language', 'languages')}` : ''}`}
                  trailing={canEdit ? <Button size="sm" variant="secondary" onPress={() => void move(p.id, null, [team], `${p.name} is out of ${team.name}.`)}>Take out</Button> : undefined}
                />
              ))}
            </Group>
            {team.projects.length === 0 ? <Hint>No projects in this team yet.</Hint> : null}
          </>
        ) : (
          <Hint>{session.canReach ? 'Getting the team…' : 'The team shows once this phone is online.'}</Hint>
        )}
      </Sheet>
      {choice.sheet}
    </>
  )
}
