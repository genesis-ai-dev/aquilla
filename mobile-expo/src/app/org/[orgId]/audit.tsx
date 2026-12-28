'use no memo'
// The access audit (Maintainers and Owners): everyone in the organization in one list, with their organization
// role, teams and projects, from the website's GET /orgs/:id/access-audit. A long table on a computer; here one row
// per person, the details behind a tap (in place), and Share sends the whole table as a spreadsheet (CSV).

import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams } from 'expo-router'
import { Button } from 'heroui-native'
import { Share as ShareIcon } from 'lucide-react-native'
import { useState } from 'react'
import { Pressable, Share, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { PersonAvatar } from '../../../components/Avatar'
import { Icon } from '../../../components/Icon'
import { Hint } from '../../../components/rows'
import { displayName, plural, SearchBox } from '../../../components/settings/parts'
import { useLoad } from '../../../components/settings/useLoad'
import { notify } from '../../../components/toast'
import { auditCsv } from '../../../data/manage'
import { ROLE_NAME } from '../../../data/server'
import { useSession } from '../../../state/app'

export default function AccessAudit() {
  const { orgId } = useLocalSearchParams<{ orgId: string }>()
  const session = useSession()
  const insets = useSafeAreaInsets()
  const org = session.orgs.find((o) => o.id === orgId)
  const [q, setQ] = useState('')
  const [openId, setOpenId] = useState<string>()
  const audit = useLoad(`audit:${orgId}`, () => session.server.manage.accessAudit(orgId))
  const words = q.trim().toLowerCase()
  const shown = (audit.data ?? []).filter((p) => !words || `${p.name} ${p.username} ${p.teams.join(' ')} ${p.projects.map((x) => x.name).join(' ')}`.toLowerCase().includes(words))
  const share = () => {
    if (!audit.data) return notify('The audit hasn’t loaded yet.')
    void Share.share({ message: auditCsv(audit.data), title: `${org?.name ?? 'Organization'}: access audit` }).catch(() => notify('This phone can’t share from here.'))
  }
  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ headerShown: true, title: 'Access audit' }} />
      <LegendList
        data={shown}
        keyExtractor={(p) => p.userId}
        estimatedItemSize={72}
        extraData={openId}
        ListHeaderComponent={
          <View className="gap-3 px-4 pb-3 pt-2">
            <SearchBox value={q} onChange={setQ} placeholder="Name, team or project" />
            {audit.error ? <Hint>{audit.error}</Hint> : null}
            {!audit.data && audit.loading ? <Hint>Getting everyone’s access…</Hint> : null}
            {audit.data ? <Hint>{`${plural(audit.data.length, 'person', 'people')} in ${org?.name ?? 'the organization'}. Tap someone for their projects.`}</Hint> : null}
          </View>
        }
        contentContainerStyle={{ paddingBottom: insets.bottom + 100 }}
        renderItem={({ item: p }) => {
          const open = openId === p.userId
          return (
            <Pressable accessibilityRole="button" onPress={() => setOpenId(open ? undefined : p.userId)} className="mx-4 mb-2 gap-2 rounded-3xl bg-surface px-4 py-3 shadow-surface active:opacity-80">
              <View className="flex-row items-center gap-3">
                <PersonAvatar name={p.username} />
                <View className="flex-1">
                  <Text className="font-sans text-base font-medium leading-6 text-foreground">{displayName(p.name)}</Text>
                  <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>{`${p.orgRole ? ROLE_NAME[p.orgRole] : 'Not in the organization'} · ${plural(p.projects.length, 'project', 'projects')}${p.teams.length ? ` · ${p.teams.join(', ')}` : ''}`}</Text>
                </View>
              </View>
              {open
                ? p.projects.map((x) => (
                    <View key={x.name} className="flex-row gap-3 pl-12">
                      <Text className="flex-1 font-sans text-sm leading-5 text-foreground" numberOfLines={1}>{x.name}</Text>
                      <Text className="font-sans text-sm leading-5 text-muted">{ROLE_NAME[x.role]}</Text>
                    </View>
                  ))
                : null}
            </Pressable>
          )
        }}
      />
      <View className="absolute bottom-0 left-0 right-0 bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
        <Button variant="secondary" onPress={share}>
          <Icon icon={ShareIcon} tone="accent" size={18} />
          <Button.Label>Share as a spreadsheet</Button.Label>
        </Button>
      </View>
    </View>
  )
}
