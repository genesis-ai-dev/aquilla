'use no memo'
// The React Compiler would cache what this reads from the session and project stores, whose objects never change
// identity; it re-renders on every store change instead (useSession subscribes).

// The connection line (desktop's SyncStatusIndicator and OutboxInspectorPopover): "Live · Synced" in one quiet row on
// the project page and in the chapter sheet; tapping it opens the Connection sheet with upload, download, ping,
// what is waiting, Sync now (a real refresh) and the Data saver switch. Plain coloured words, no pills.

import { Button, type BottomSheetRef } from 'heroui-native'
import { ArrowDown, ArrowUp, ChevronRight, Signal, Wifi } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { measurePing } from '../data/net'
import { DATA_SAVER_BY_PHONE, DATA_SAVER_SUB, setDataSaver } from '../data/dataSaver'
import type { SessionStore } from '../state/session'
import { useDataSaver, useSession } from '../state/app'
import { Icon } from './Icon'
import { Group, Row, SwitchRow } from './rows'
import { Sheet, SheetText } from './Sheet'

function syncState(session: SessionStore) {
  const store = session.project
  const audio = session.audio
  const text = store?.status
  const waiting = (store?.waitingCount ?? 0) + (audio?.status.waiting ?? 0)
  const failure = text?.kind === 'failed' ? text.message : audio?.status.failure
  const sending = text?.kind === 'saving' || !!audio?.status.sending
  return { waiting, failure, sending }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function SyncStatus() {
  const session = useSession()
  const sheet = useRef<BottomSheetRef>(null)
  const live = session.liveState
  const s = syncState(session)
  const liveWord = live === 'live' ? 'Live' : live === 'connecting' ? 'Connecting…' : live === 'online' ? 'Online' : 'Offline'
  // One state at a time: while connecting, or before a project is open, "Synced" would claim something not known yet
  const syncedWord = s.failure ? 'Not sent' : s.waiting > 0 ? `${s.waiting} waiting` : s.sending ? 'Saving…' : live === 'connecting' || !session.project ? undefined : 'Synced'
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={`${liveWord}${syncedWord ? `, ${syncedWord}` : ''}. Connection details`} onPress={() => sheet.current?.present()} className="min-h-11 flex-row items-center gap-2 self-start active:opacity-70">
        <View className={`h-2 w-2 rounded-full ${live === 'live' ? 'bg-success' : live === 'offline' ? 'bg-warning' : 'bg-muted'}`} />
        <Text className={`font-sans text-sm leading-5 ${live === 'offline' ? 'text-warning' : 'text-foreground'}`}>{liveWord}</Text>
        {syncedWord ? (
          <>
            <Text className="font-sans text-sm leading-5 text-muted">·</Text>
            <Text className={`font-sans text-sm leading-5 ${s.failure ? 'text-danger' : 'text-foreground'}`}>{syncedWord}</Text>
          </>
        ) : null}
        <Icon icon={ChevronRight} size={16} />
      </Pressable>
      <ConnectionSheet sheet={sheet} />
    </>
  )
}

function ConnectionSheet({ sheet }: { sheet: React.RefObject<BottomSheetRef | null> }) {
  const session = useSession()
  const saver = useDataSaver(session.prefs.saveMobileData)
  const [ping, setPing] = useState<number | undefined | 'asking'>('asking')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | undefined>(undefined)
  const online = session.canReach
  const s = syncState(session)
  const sample = session.server.kind === 'sample'
  useEffect(() => {
    let on = true
    if (session.pretendOffline) setPing(undefined)
    else void measurePing().then((ms) => on && setPing(ms))
    return () => {
      on = false
    }
  }, [session, online])
  const syncNow = async () => {
    if (busy) return
    setBusy(true)
    setSaid(undefined)
    try {
      const r = await session.refreshNow()
      setSaid(r.ok ? 'Up to date.' : r.reason)
    } catch (e) {
      setSaid(e instanceof Error ? e.message : 'Couldn’t refresh.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet
      sheetRef={sheet}
      title="Connection"
      sub={
        session.pretendOffline
          ? 'Pretending there is no signal'
          : !online
            ? 'Offline: work is saved on this phone'
            : session.liveState === 'live'
              ? 'Live: others’ changes show as they happen'
              : 'Online: others’ changes come every 30 seconds'
      }
      footer={
        <Button className="flex-1" isDisabled={busy} onPress={() => void syncNow()}>
          {busy ? 'Syncing…' : 'Sync now'}
        </Button>
      }
    >
      {said ? <SheetText>{said}</SheetText> : null}
      {s.failure ? <SheetText>{`Couldn’t send: ${s.failure}`}</SheetText> : null}
      <Group>
        <Row icon={ArrowUp} title="Upload" right={s.sending ? 'Sending…' : s.waiting ? plural(s.waiting, 'change waiting', 'changes waiting') : 'All sent'} />
        <Row icon={ArrowDown} title="Download" right={session.isRefreshing || s.sending ? 'Checking…' : 'Idle'} />
        <Row icon={Signal} title="Ping" right={sample ? 'No server' : ping === 'asking' ? '…' : ping === undefined ? 'No answer' : `${ping} ms`} />
      </Group>
      <Group>
        <SwitchRow icon={Wifi} title="Data saver" sub={saver.byPhone ? DATA_SAVER_BY_PHONE : DATA_SAVER_SUB} value={saver.on} disabledWhy={saver.byPhone ? DATA_SAVER_BY_PHONE : undefined} onChange={(v) => setDataSaver(session, v)} />
      </Group>
    </Sheet>
  )
}
