'use no memo'
// Recently deleted: a project's deleted files (params: projectId), or every deleted file in an organization that you
// can see (params: orgId), newest first, each with Bring back. As the website: the list is GET …/files?trash=1 or
// GET /api/v2/orgs/:id/deleted-files, and bringing one back is the file.restore event (Project leads and up; the
// server checks). The server keeps deleted files; "the last 30 days" is how long they are meant to stay.

import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams } from 'expo-router'
import { Button, Card } from 'heroui-native'
import { FileText } from 'lucide-react-native'
import { useEffect } from 'react'
import { Text, View } from 'react-native'
import { Icon } from '../components/Icon'
import { Hint } from '../components/rows'
import { ago } from '../components/settings/parts'
import { notify } from '../components/toast'
import { atLeast, ROLE_NAME } from '../data/server'
import type { Role } from '../data/types'
import { useSession } from '../state/app'
import { useTextWork, type DeletedFile } from '../state/textWork'

export default function DeletedPage() {
  const { projectId, orgId } = useLocalSearchParams<{ projectId?: string; orgId?: string }>()
  const session = useSession()
  const tw = useTextWork()
  const key = projectId ? `deleted:${projectId}` : `orgDeleted:${orgId}`
  useEffect(() => {
    void (projectId ? tw.loadDeleted(projectId) : orgId ? tw.loadOrgDeleted(orgId) : Promise.resolve(undefined)).then((err) => err && notify(err))
  }, [tw, projectId, orgId])

  const list = projectId ? tw.deleted(projectId) : orgId ? tw.orgDeleted(orgId) : undefined
  const loading = tw.loading.has(key)
  const at = tw.readAt(key)
  const roleIn = (pid: string): Role => session.projectById(pid)?.role ?? (session.orgs.find((o) => o.id === orgId)?.role as Role | undefined) ?? 'viewer'
  const restore = (f: DeletedFile) => {
    const role = roleIn(f.projectId)
    if (!atLeast(role, 'project_lead')) return notify(`Project leads and up bring files back. You are ${ROLE_NAME[role].toLowerCase()} there.`)
    notify(tw.restore(f))
    // Once the server has it, the project's file list is read again so the file shows there
    void tw.flush().then((err) => (err ? notify(err) : session.canReach ? void session.refreshNow().catch(() => undefined) : undefined))
  }

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ headerShown: true, title: projectId ? 'Recently deleted' : 'Deleted files' }} />
      <View className="px-4 pb-2 pt-1">
        {!list && loading ? <Hint>Getting deleted files…</Hint> : null}
        {!list && !loading ? <Hint>{session.canReach ? 'Not read yet.' : 'Offline: the list comes when you’re back online.'}</Hint> : null}
        {list && list.length === 0 ? <Hint>No deleted files.</Hint> : null}
        {list && list.length > 0 ? <Hint>{`Deleted files stay for 30 days.${!session.canReach && at ? ` Offline: as of ${ago(at)}.` : ''}`}</Hint> : null}
      </View>
      <LegendList
        data={list ?? []}
        keyExtractor={(f) => `${f.projectId}/${f.fileId}`}
        estimatedItemSize={72}
        recycleItems
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
        renderItem={({ item }) => (
          <Card className="mb-2.5 flex-row items-center gap-3">
            <Icon icon={FileText} tone="accent" />
            <View className="min-w-0 flex-1">
              <Text className="font-sans text-base font-medium leading-6 text-foreground" numberOfLines={1}>
                {item.name}
              </Text>
              <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
                {`${item.projectName ? `${item.projectName} · ` : ''}deleted ${ago(item.deletedAt)}${item.joinedInto ? ` · joined into ${item.joinedInto}` : ''}`}
              </Text>
            </View>
            <Button size="sm" variant="secondary" isDisabled={!!item.joinedInto} onPress={() => restore(item)}>
              Bring back
            </Button>
          </Card>
        )}
      />
    </View>
  )
}
