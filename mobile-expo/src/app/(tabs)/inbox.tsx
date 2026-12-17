'use no memo'
// Inbox: mentions, replies, work handed to you and validations, newest first; unread in bold with a dot. Logic as the
// NitroUI app's InboxPage, NoticeMenu, InboxMenu and InvitationsSheet (screens/frame/): Everything / Unread and kinds
// as filters, each notice's ⋯ (Mark read or unread, Delete with Undo), Mark all as read and the deletes (with Undo),
// the email switch, and Invitations to accept. Opening a notice marks it read and goes where it points.
// Phone layout (Dec 14): Filters and ⋯ at the bottom of the page (thumb zone), each opening a bottom sheet.

import { LegendList } from '@legendapp/list/react-native'
import { useRouter } from 'expo-router'
import { Button, type BottomSheetRef } from 'heroui-native'
import { AtSign, CheckCheck, ChevronRight, ClipboardList, Ellipsis, ListFilter, Mail, MessageSquare, Trash2, type LucideIcon } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChoiceGroup } from '../../components/comments/ChoiceGroup'
import { ago, plural } from '../../components/comments/format'
import { Icon, IconBadge } from '../../components/Icon'
import { usePullRefresh } from '../../components/refresh'
import { Empty, Group, Hint, Row, SwitchRow } from '../../components/rows'
import { TabPage } from '../../components/Screen'
import { Sheet } from '../../components/Sheet'
import { notify } from '../../components/toast'
import { ROLE_NAME, type Notice, type NoticeKind } from '../../data/server'
import { useApp, useSession } from '../../state/app'
import { openPlace } from '../../state/open'
import { useIslandSpace } from '../../components/IslandTabs'
import { holdMenu } from '../../components/hold'
import { ListStateLine, RowsSkeleton } from '../../components/Skeletons'

const KIND: Record<NoticeKind, { icon: LucideIcon; tone: 'accent' | 'success' | 'audio'; words: string }> = {
  mention: { icon: AtSign, tone: 'accent', words: 'Mentions' },
  reply: { icon: MessageSquare, tone: 'accent', words: 'Replies' },
  assign: { icon: ClipboardList, tone: 'audio', words: 'Assigned to you' },
  validate: { icon: CheckCheck, tone: 'success', words: 'Validations' },
}

type Show = 'all' | 'unread'
type Kind = 'any' | NoticeKind

export default function Inbox() {
  const islandSpace = useIslandSpace()
  const session = useSession()
  const real = usePullRefresh()
  const { ui } = useApp()
  const router = useRouter()
  const [show, setShow] = useState<Show>('all')
  const [kind, setKind] = useState<Kind>('any')
  const [noticeId, setNoticeId] = useState<string | undefined>(undefined)
  const filterSheet = useRef<BottomSheetRef>(null)
  const menuSheet = useRef<BottomSheetRef>(null)
  const noticeSheet = useRef<BottomSheetRef>(null)
  const inviteSheet = useRef<BottomSheetRef>(null)

  const all = [...session.notices].sort((a, b) => b.at - a.at)
  const notices = all.filter((n) => (show === 'all' || !n.read) && (kind === 'any' || n.kind === kind))
  const on = (show !== 'all' ? 1 : 0) + (kind !== 'any' ? 1 : 0)
  const orgName = (id: string) => session.orgs.find((o) => o.id === id)?.name ?? 'Aquilla'
  const notice = noticeId ? session.notices.find((n) => n.id === noticeId) : undefined
  const invitations = session.invitations

  const openNotice = (n: Notice) => {
    session.markNotice(n.id, true)
    void openPlace(session, ui, router, n.to)
  }
  const deleteMany = (ids: string[], words: string) => {
    void menuSheet.current?.dismiss()
    if (ids.length === 0) return notify('Nothing to delete.')
    const undo = session.deleteNotices(ids)
    notify(words, { label: 'Undo', run: undo })
  }

  return (
    <TabPage title="Inbox">
      <LegendList
        data={notices}
        keyExtractor={(n) => n.id}
        estimatedItemSize={84}
        recycleItems
        refreshing={real.refreshing}
        onRefresh={() => void real.refresh()}
        contentContainerStyle={{ paddingBottom: islandSpace + 56 }}
        ListHeaderComponent={
          <View className="gap-2 px-4 pb-2">
            {invitations.length > 0 ? (
              <Group>
                <Row icon={Mail} badge="accent" title="Invitations" sub={`${invitations.length} waiting for you`} next onPress={() => void inviteSheet.current?.present()} />
              </Group>
            ) : null}
            <Text className="px-1 font-sans text-sm leading-5 text-muted">
              {`${show === 'unread' ? 'Unread' : 'Everything'}${kind !== 'any' ? ` · ${KIND[kind].words}` : ''}${session.noticesState === 'known' ? ` · ${session.unreadCount} unread` : ''}`}
            </Text>
          </View>
        }
        renderItem={({ item: n }) => {
          const k = KIND[n.kind]
          return (
            <View className="mx-4 mb-3 flex-row items-start rounded-3xl bg-surface shadow-surface">
              <Pressable
                accessibilityRole="button"
                onPress={() => openNotice(n)}
                // Hold for the notification's actions (q302: no ⋯ on rows)
                onLongPress={() => {
                  setNoticeId(n.id)
                  void noticeSheet.current?.present()
                }}
                accessibilityHint="Hold for its actions"
                {...holdMenu(() => {
                  setNoticeId(n.id)
                  void noticeSheet.current?.present()
                })}
                className="min-w-0 flex-1 flex-row gap-3 rounded-3xl py-4 pl-4 pr-4 active:bg-default"
              >
                <IconBadge icon={k.icon} tone={k.tone} />
                <View className="min-w-0 flex-1">
                  <Text className={`font-sans text-base leading-6 text-foreground ${n.read ? '' : 'font-semibold'}`}>{n.text}</Text>
                  {n.sub ? (
                    <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={2}>
                      {n.sub}
                    </Text>
                  ) : null}
                  <View className="mt-0.5 flex-row items-center gap-2">
                    <Text className="font-sans text-xs leading-4 text-muted">{`${orgName(n.orgId)} · ${ago(n.at)}`}</Text>
                    {!n.read ? <View accessibilityLabel="Unread" className="h-2 w-2 rounded-full bg-accent" /> : null}
                  </View>
                </View>
              </Pressable>
            </View>
          )
        }}
        ListEmptyComponent={
          // Not "all caught up" before the server has answered
          session.noticesState !== 'known' ? (
            session.noticesState === 'loading' ? <View className="px-4"><RowsSkeleton rows={3} /></View> : <ListStateLine state={session.noticesState} what="Notifications" />
          ) : (
          <View className="items-center gap-3">
            <Empty>{all.length === 0 ? 'You’re all caught up. Mentions, replies and work handed to you show up here.' : 'Nothing here with these filters.'}</Empty>
            {on > 0 ? (
              <Button
                variant="secondary"
                onPress={() => {
                  setShow('all')
                  setKind('any')
                }}
              >
                Clear filters
              </Button>
            ) : null}
          </View>
          )
        }
      />

      {/* Thumb zone: Filters and the Inbox's ⋯, floating just above the tab island (q292) */}
      <View className="absolute inset-x-0 flex-row gap-3 px-4" style={{ bottom: islandSpace - 8 }}>
        <Button variant="secondary" className="flex-1" onPress={() => void filterSheet.current?.present()}>
          <Icon icon={ListFilter} tone="accent" size={18} />
          <Button.Label>{on > 0 ? `Filters (${on} on)` : 'Filters'}</Button.Label>
        </Button>
        <Button variant="secondary" isIconOnly accessibilityLabel="Inbox actions" onPress={() => void menuSheet.current?.present()}>
          <Icon icon={Ellipsis} tone="accent" />
        </Button>
      </View>

      <Sheet
        sheetRef={filterSheet}
        title="Filters"
        sub={plural(notices.length, 'notification', 'notifications')}
        footer={
          <>
            <Button
              variant="secondary"
              className="flex-1"
              isDisabled={on === 0}
              onPress={() => {
                setShow('all')
                setKind('any')
              }}
            >
              Clear filters
            </Button>
            <Button className="flex-1" onPress={() => void filterSheet.current?.dismiss()}>
              {`Show ${notices.length}`}
            </Button>
          </>
        }
      >
        <ChoiceGroup<Show> label="Show" value={show} options={[['all', 'Everything'], ['unread', `Unread (${session.unreadCount})`]]} onChange={setShow} />
        <ChoiceGroup<Kind> label="Kind" value={kind} options={[['any', 'Every kind'], ...(Object.keys(KIND) as NoticeKind[]).map((k) => [k, KIND[k].words] as [Kind, string])]} onChange={setKind} />
      </Sheet>

      <Sheet sheetRef={menuSheet} title="Notifications" sub={`${session.unreadCount} unread`}>
        <Group>
          <Row
            icon={CheckCheck}
            title="Mark all as read"
            onPress={() => {
              void menuSheet.current?.dismiss()
              const undo = session.markAllRead()
              notify('All marked as read.', { label: 'Undo', run: undo })
            }}
          />
          <Row icon={Trash2} tone="danger" title="Delete the read ones" onPress={() => deleteMany(session.notices.filter((n) => n.read).map((n) => n.id), 'Read notifications deleted.')} />
          <Row icon={Trash2} tone="danger" title="Delete all" onPress={() => deleteMany(session.notices.map((n) => n.id), 'All notifications deleted.')} />
        </Group>
        <Group label="Get told by email">
          <SwitchRow icon={Mail} title="Email me about comments" sub="Mentions and replies to my comments" value={session.prefs.notifyEmail} onChange={(v) => session.setPrefs({ notifyEmail: v })} />
        </Group>
      </Sheet>

      <Sheet sheetRef={noticeSheet} title="Notification" sub={notice?.text}>
        {notice ? (
          <Group>
            <Row
              icon={ChevronRight}
              title="Open"
              onPress={() => {
                void noticeSheet.current?.dismiss()
                openNotice(notice)
              }}
            />
            <Row
              icon={CheckCheck}
              title={notice.read ? 'Mark unread' : 'Mark read'}
              onPress={() => {
                session.markNotice(notice.id, !notice.read)
                void noticeSheet.current?.dismiss()
              }}
            />
            <Row
              icon={Trash2}
              tone="danger"
              title="Delete"
              onPress={() => {
                void noticeSheet.current?.dismiss()
                const undo = session.deleteNotices([notice.id])
                notify('Notification deleted.', { label: 'Undo', run: undo })
              }}
            />
          </Group>
        ) : (
          <Hint>Already deleted.</Hint>
        )}
      </Sheet>

      <Sheet sheetRef={inviteSheet} title="Invitations" sub="Tap one to join its project">
        {invitations.length > 0 ? (
          <Group>
            {invitations.map((i) => (
              <Row
                key={i.id}
                icon={Mail}
                title={i.orgName ? `${i.orgName} · ${i.projectName}` : i.projectName}
                sub={`${i.by} invited you as ${ROLE_NAME[i.role]} · ${ago(i.at)}`}
                next
                onPress={() =>
                  void session.acceptInvite(i.id).then(
                    () => {
                      void inviteSheet.current?.dismiss()
                      notify(`You joined ${i.projectName}.`)
                    },
                    (e: unknown) => notify(e instanceof Error ? e.message : 'The invitation didn’t open.'),
                  )
                }
              />
            ))}
          </Group>
        ) : (
          <Hint>No invitations waiting.</Hint>
        )}
      </Sheet>
    </TabPage>
  )
}
