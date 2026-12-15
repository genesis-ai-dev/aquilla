'use no memo'
// Teams: the folders that group an organization's projects. Making, renaming and moving are done on a computer.

import { Stack, useLocalSearchParams } from 'expo-router'
import { Folder } from 'lucide-react-native'
import { Group, Hint, Row } from '../../../components/rows'
import { plural, SettingsPage } from '../../../components/settings/parts'
import { useLoad } from '../../../components/settings/useLoad'
import type { OrgTeam } from '../../../data/org'
import { useSession } from '../../../state/app'

export default function OrgTeams() {
  const { orgId } = useLocalSearchParams<{ orgId: string }>()
  const session = useSession()
  const teams = useLoad(`teams:${orgId}`, () => session.server.org.teams(orgId))
  return (
    <SettingsPage>
      <Stack.Screen options={{ headerShown: true, title: 'Teams' }} />
      <Group>
        {(teams.data ?? []).map((t: OrgTeam) => (
          <Row key={t.id} icon={Folder} title={t.name} sub={`${plural(t.members, 'member', 'members')} · ${plural(t.projects, 'project', 'projects')}`} />
        ))}
      </Group>
      {teams.data && teams.data.length === 0 ? <Hint>No teams yet.</Hint> : null}
      {!teams.data && teams.loading ? <Hint>Getting the teams…</Hint> : null}
      {teams.error ? <Hint>{teams.error}</Hint> : null}
      <Hint>Making a team, renaming it and moving a project into one are done on a computer.</Hint>
    </SettingsPage>
  )
}
