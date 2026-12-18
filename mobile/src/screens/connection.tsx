'use no memo'
// The Live and Synced chips and their small popups (Dec 12, as on the laptop: SyncStatusIndicator.tsx and
// OutboxInspectorPopover.tsx). Live opens "Connection" (upload, download, ping, and a Data saver shortcut);
// Synced opens "Pending changes" (all synced, or what is waiting) with Sync now, a real refresh. The chips sit on the
// project screen and in the chapter list. Data saver is also a switch on the You tab and in Preferences → Data.

import { useEffect, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../design/aquilla'
import { useDataSaver, useSession } from '../app/state'
import { useNav } from '../app/routes'
import { measurePing } from '../data/net'
import type { SessionStore } from '../app/session'
import { DATA_SAVER_BY_PHONE, dataSaverRow, setDataSaver, type DataSaver } from '../data/dataSaver'
import { SettingRow } from '../ui/settingRows'
import { openPhoneDataSettings } from '../native/phone'
import { Icon, type IconName } from '../ui/Icon'
import { Dot, Pressable } from '../ui/parts'
import { SheetSwitch } from '../ui/sheet'
import { T } from '../ui/T'
import { plural } from '../ui/format'

export type ChipKind = 'live' | 'synced'

/**
 * The Data saver switch as a settings row (Preferences, the You tab): the app's existing SettingRow, bound to the
 * app's preference and combined with the phone's Data Saver (on and greyed, with the reason, when the phone turns it
 * on). withPhoneLink adds "Open phone settings" under the reason.
 */
export function DataSaverRow({ session, withPhoneLink, onPhoneLinkFailed }: { session: SessionStore; withPhoneLink?: boolean; onPhoneLinkFailed?: () => void }) {
  const p = usePalette()
  const saver: DataSaver = useDataSaver(session.prefs.saveMobileData)
  const row = dataSaverRow(saver)
  return (
    <SettingRow icon="wifi" {...row} onChange={saver.byPhone ? () => {} : (v) => setDataSaver(session, v)}>
      {saver.byPhone && withPhoneLink ? (
        <Pressable onPress={() => openPhoneDataSettings() || onPhoneLinkFailed?.()} layout={{ paddingVertical: 6 }}>
          <T t="rowSub" color={p.blue}>Open phone settings</T>
        </Pressable>
      ) : null}
    </SettingRow>
  )
}

function syncState(session: SessionStore) {
  const store = session.project
  const audio = session.audio
  const text = store?.status
  const waitingText = store?.waitingCount ?? 0
  const waitingAudio = audio?.status.waiting ?? 0
  const failure = text?.kind === 'failed' ? text.message : audio?.status.failure
  const sending = text?.kind === 'saving' || !!audio?.status.sending
  return { waitingText, waitingAudio, waiting: waitingText + waitingAudio, failure, sending }
}

/** The two chips. Offline, Live says "Offline" in the amber the rest of the app uses for it. */
export function ConnectionChips({ onOpen, open }: { onOpen: (k: ChipKind | undefined) => void; open?: ChipKind }) {
  const p = usePalette()
  const session = useSession()
  // "Live" only while the project's socket is open (others' changes arrive as they happen); "Connecting…" while the
  // server answers but the socket isn't open yet (changes still arrive, every 30 s)
  const live = session.liveState
  const s = syncState(session)
  const syncedWord = s.failure ? 'Not sent' : s.waiting > 0 ? `${s.waiting} waiting` : s.sending ? 'Saving…' : 'Synced'
  const chip = (k: ChipKind, dot: string | undefined, word: string, ink: string) => (
    <Pressable
      onPress={() => onOpen(open === k ? undefined : k)}
      pressedScale={0.96}
      style={{ background: open === k ? p.tint : p.paper, borderColor: p.line, cornerRadius: 10 }}
      layout={{ height: 34, borderWidth: 1, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', gap: 7 }}
    >
      {dot ? <Dot color={dot} /> : null}
      <T t="chip" color={ink} numberOfLines={1}>{word}</T>
    </Pressable>
  )
  return (
    <View layout={{ flexDirection: 'row', gap: 8 }}>
      {chip('live', live === 'live' ? p.leaf : live === 'connecting' ? p.line : p.amber, live === 'live' ? 'Live' : live === 'connecting' ? 'Connecting…' : 'Offline', live === 'offline' ? p.amber : p.ink)}
      {chip('synced', s.failure ? p.red : undefined, syncedWord, s.failure ? p.red : p.ink)}
    </View>
  )
}

/** The chips with their popup opening in place under them (the chapter list, a scrolling sheet). */
export function ConnectionChipsInline() {
  const p = usePalette()
  const shadows = useShadows()
  const [open, setOpen] = useState<ChipKind | undefined>(undefined)
  return (
    <View layout={{ gap: 8 }}>
      <ConnectionChips open={open} onOpen={setOpen} />
      {open ? (
        <View style={{ background: p.paper, cornerRadius: 16, boxShadow: shadows.card, borderColor: p.line }} layout={{ borderWidth: 1, paddingVertical: 14, paddingHorizontal: 16, gap: 10 }}>
          {open === 'live' ? <LiveBody /> : <SyncedBody />}
        </View>
      ) : null}
    </View>
  )
}

/** The open chip's popup, floating over the page under the chips (tap outside to close). */
export function ConnectionPopup({ kind, top, onClose }: { kind: ChipKind; top: number; onClose: () => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const outside = (
    <Pressable onPress={onClose} layout={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}>
      <View />
    </Pressable>
  )
  return (
    <View layout={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}>
      {outside}
      <View style={{ background: p.paper, cornerRadius: 16, boxShadow: shadows.float, borderColor: p.line }} layout={{ position: 'absolute', left: 12, right: 12, top, borderWidth: 1, paddingVertical: 14, paddingHorizontal: 16, gap: 10 }}>
        {kind === 'live' ? <LiveBody /> : <SyncedBody />}
      </View>
    </View>
  )
}

function KV({ icon, label, value, color }: { icon: IconName; label: string; value: string; color?: string }) {
  const p = usePalette()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 26 }}>
      <Icon name={icon} size={17} color={p.quiet} />
      <T t="body" color={p.ink} layout={{ flex: 1 }}>{label}</T>
      <T t="bodyStrong" color={color ?? p.ink} numberOfLines={1}>{value}</T>
    </View>
  )
}

function LiveBody() {
  const p = usePalette()
  const session = useSession()
  const nav = useNav()
  const [ping, setPing] = useState<number | undefined | 'asking'>('asking')
  const online = session.canReach
  const s = syncState(session)
  useEffect(() => {
    let live = true
    if (session.pretendOffline) setPing(undefined)
    else void measurePing().then((ms) => live && setPing(ms))
    return () => {
      live = false
    }
  }, [session, online])
  const sample = session.server.kind === 'sample'
  const saver = useDataSaver(session.prefs.saveMobileData)
  return (
    <>
      <View>
        <T t="popTitle" color={p.ink}>Connection</T>
        <T t="rowSub" color={online ? p.quiet : p.amber} layout={{ marginTop: 2 }}>
          {session.pretendOffline
            ? 'Pretending there is no signal'
            : !online
              ? 'Offline: work is saved on this phone'
              : session.liveState === 'live'
                ? 'Live: others’ changes show as they happen'
                : 'Online: others’ changes come every 30 seconds'}
        </T>
      </View>
      <KV icon="arrow-up" label="Upload" value={s.sending ? 'Sending…' : s.waiting ? plural(s.waiting, 'change', 'changes') : 'Idle'} />
      <KV icon="arrow-down" label="Download" value={session.isRefreshing || s.sending ? 'Checking…' : 'Idle'} />
      <KV icon="signal" label="Ping" value={sample ? 'No server' : ping === 'asking' ? '…' : ping === undefined ? 'No answer' : `${ping} ms`} color={ping === undefined && !sample ? p.amber : undefined} />
      <View style={{ background: p.line }} layout={{ height: 1 }} />
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View layout={{ flex: 1 }}>
          <T t="body" color={p.ink}>Data saver</T>
          {saver.byPhone ? <T t="rowSub" color={p.quiet} layout={{ marginTop: 2 }}>{DATA_SAVER_BY_PHONE}</T> : null}
        </View>
        <SheetSwitch value={saver.on} onChange={(v) => setDataSaver(session, v)} isDisabled={saver.byPhone} />
      </View>
      <Pressable onPress={() => nav.navigate('Prefs')} layout={{ paddingVertical: 2 }}>
        <T t="rowSub" color={p.blue}>More in Preferences → Data</T>
      </Pressable>
    </>
  )
}

function SyncedBody() {
  const p = usePalette()
  const session = useSession()
  const s = syncState(session)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | undefined>(undefined)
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
    <>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <T t="popTitle" color={p.ink} layout={{ flex: 1 }}>Pending changes</T>
        <Pressable onPress={() => void syncNow()} isDisabled={busy} style={{ background: p.tint, cornerRadius: 10, opacity: busy ? 0.6 : 1 }} layout={{ height: 34, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name="refresh-cw" size={15} color={p.blue} />
          <T t="chip" color={p.blue}>{busy ? 'Syncing…' : 'Sync now'}</T>
        </Pressable>
      </View>
      {s.failure ? <T t="rowSub" color={p.red}>{`Couldn’t send: ${s.failure}`}</T> : null}
      {s.waiting === 0 && !s.failure ? (
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Icon name="circle-check" size={18} color={p.leaf} />
          <T t="body" color={p.ink}>All synced</T>
        </View>
      ) : null}
      {s.waitingText > 0 ? <KV icon="pencil" label="Text changes" value={String(s.waitingText)} /> : null}
      {s.waitingAudio > 0 ? <KV icon="audio-lines" label="Recordings" value={String(s.waitingAudio)} /> : null}
      <T t="rowSub" color={said && said !== 'Up to date.' ? p.red : p.quiet}>{said ?? (session.canReach ? 'Changes send by themselves.' : 'They send by themselves when you’re back online.')}</T>
    </>
  )
}
