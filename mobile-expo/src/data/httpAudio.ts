// One project's takes on the real server, the website's way (src/lib/audio/attach-file.ts, upload.ts,
// src/lib/sync/outbox-types.ts):
//   - A take's file goes to the sync worker's audio store first: PUT /audio/<project>/<file>/<audioId>.<ext> with the
//     file's own sync token, streamed from disk by the phone (native uploadFile). The take's url is then
//     frontier-audio://<audioId>.<ext>, as the website stores it.
//   - Then the take itself, as events on the line (cell): cell.audio.attach (which also makes it the one that plays),
//     then rename / trim / gain / place / validate / unvalidate / select / remove for later changes. What the server
//     has for each take is kept on the phone, so only real changes are sent, and event ids are client-made UUIDv7s,
//     so a send retried after a dropped answer never applies twice.
//   - Others' takes come back through GET /api/v1/projects/<project>/files/<file>/audio-attachments.
//   - The phone's player streams a sent take from GET /audio/… with the file's token as ?t= (a media player can't
//     send headers; the website's <audio> does the same).
// Not sent (the server has nothing for them yet): free clips, the Station's "delete a part" (a skip inside a take),
// and "even out" (stored in dB here; the server keeps a target loudness).

import { splitLineId, type ServerCell } from './cells'
import { canUploadParts, fileSizeOf, hash53, request, stableId, uploadFilePartTo, uploadFileTo, uuidv7 } from './net'
import { joinWindows, languageTag, windowRenders, retimeWords, timingsFor, transcribeGlue, transcriptionFailure, transcriptWords, windowsOf, type TakeTranscript, type Window, type WindowAnswer, type WordTiming } from './transcribe'
import { ServerError } from './server'
import type { KeyValueStorage } from './storage'
import type { AudioOutboxEntry, Take } from './audio'
import { FADE_SEC } from './audio'
import type { AudioPushResult, AudioTransport, RemoteTakes } from './transport'

const STATE_KEY = 'aquilla.audioserver.v1'

/** Requests whose body or answer is bytes (the stored waveforms); the app's request() speaks JSON. Tests swap it. */
type BinaryFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: ArrayBuffer }) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>
let binaryFetch: BinaryFetch = (url, init) => (globalThis as unknown as { fetch: BinaryFetch }).fetch(url, init)
export function setBinaryFetch(f: BinaryFetch) {
  binaryFetch = f
}
const RECORDING_SLOT = 'recording'

/** What the server has for one take, as last sent or read. */
type Sent = {
  audioId: string
  fileId: string
  cellId: string
  url: string
  name: string
  trim: [number | null, number | null]
  gain: [number | null, number | null, number | null]
  offset: number | null
  approvers: string[]
}

/** A take's file going up in parts (resumable: parts the server acknowledged are never sent again). */
type Multipart = { audioId: string; uploadId: string; partSize: number; size: number; parts: { partNumber: number; etag: string }[] }

/** Above this a file goes up in parts (the website's multipart route; the single PUT stops at 95 MB). */
export const SINGLE_PUT_MAX_BYTES = 16 * 1024 * 1024
const PART_BYTES = 16 * 1024 * 1024

type State = {
  /** Uploads in parts still on the way, by take id. */
  multipart?: Record<string, Multipart>
  sent: Record<string, Sent>
  /** Files uploaded but not attached yet, by take id: the stored audio id ("audio-….m4a"). */
  uploaded: Record<string, string>
  /** Which audio id plays on each line, as the server has it. */
  selected: Record<string, string>
}

/** The server the transport talks to (HttpServer). */
export interface AudioHost {
  readonly syncBase: string
  /** The identity worker and the session's JWT (speech recognition lives there, as for the website). */
  readonly identityBase?: string
  sessionToken?(): string
  readonly me: string
  syncToken(projectId: string, fileId: string): Promise<string>
  cachedSyncToken(projectId: string, fileId: string): string | undefined
  forgetSyncToken(projectId: string, fileId: string): void
}

/** The project's text sync (HttpSyncTransport): the connection, each line's lane, and the events route. */
export interface AudioSync {
  readonly isOnline: boolean
  onConnectivityChange(listener: (isOnline: boolean) => void): () => void
  recheck?(): Promise<boolean>
  cellOf(lineId: string): ServerCell | undefined
  fileIds(): string[]
  /** Every line of a downloaded file. */
  lineIdsOf(fileId: string): string[]
  sendEvents(fileId: string, events: Record<string, unknown>[]): Promise<{ rejected: { id: string; status: number; reason: string }[]; stale: { id: string }[] }>
}

type WireAttachment = {
  audioId: string
  url: string
  slot: string
  mimeType: string | null
  durationMs: number | null
  label?: string | null
  trimStartMs: number | null
  trimEndMs: number | null
  targetOffsetMs?: number | null
  gainDb?: number | null
  fadeInMs?: number | null
  fadeOutMs?: number | null
  validators?: string[]
  validatorDecidedTs?: Record<string, number>
  role?: 'dub' | 'source'
  recordedBy?: string | null
  pieceOf?: string | null
  /** What the speech recognition heard, and the model; an AI cleanup's mark; whether a person saved the words. */
  asrText?: string | null
  asrModel?: string | null
  transcriptAi?: { model: string; at: number; changes: number } | null
  transcriptByPerson?: boolean
}
type WireCell = { attachments: Record<string, WireAttachment>; selectedBySlot?: Record<string, string>; selectedAudioId: string | null; audioTimings?: Record<string, WordTiming[]> }

/** A take's transcript from the server's attachment and its timed words, or undefined when it has none. */
export function transcriptOf(a: Pick<WireAttachment, 'asrText' | 'asrModel' | 'transcriptAi' | 'transcriptByPerson'>, timings: WordTiming[] | undefined): TakeTranscript | undefined {
  const words = transcriptWords(timings, a.asrText)
  if (!words) return undefined
  return {
    words,
    timings: timings ?? [],
    ...(a.asrText ? { heard: a.asrText } : {}),
    ...(a.asrModel ? { model: a.asrModel } : {}),
    ...(a.transcriptByPerson ? { byPerson: true } : {}),
    ...(a.transcriptAi ? { cleanedUp: true } : {}),
  }
}

/** The website's audio id: audio-<cell>-<time>-<random> (db/shared/audio-id.ts). */
export function buildAudioId(seed: string, now = Date.now()): string {
  const clean = seed.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64)
  return `audio-${clean}-${now}-${Math.random().toString(36).slice(2, 11)}`
}

/**
 * The same shape, but always the same for one take: a retried upload goes to the same name (the server then says
 * "already stored", which counts as done), so a dropped answer never leaves a second copy of the bytes.
 */
export function stableAudioId(cell: string, at: number, takeId: string): string {
  const clean = cell.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64)
  const tail = (hash53(takeId, 7).toString(36) + hash53(takeId, 8).toString(36)).slice(0, 9).padStart(9, '0')
  return `audio-${clean}-${Math.max(0, Math.floor(at))}-${tail}`
}

/** "audio already stored under this id": our own stable id is there already, from a try whose answer was lost. */
const alreadyStored = (e: unknown) => e instanceof ServerError && e.status === 409 && /already stored/i.test(e.message)

const ms = (sec: number) => Math.round(sec * 1000)
const extOf = (take: Take, file?: string) => {
  const m = /\.([a-z0-9]{2,5})$/i.exec(file ?? '')
  return (m?.[1] ?? take.format).toLowerCase()
}
const mimeOf = (ext: string) => (ext === 'wav' ? 'audio/wav' : ext === 'aac' ? 'audio/aac' : ext === 'mp3' ? 'audio/mpeg' : ext === 'ogg' ? 'audio/ogg' : ext === 'webm' ? 'audio/webm' : 'audio/mp4')

function trimOf(t: Take): Sent['trim'] {
  const start = t.trim[0] > 0.005 ? ms(t.trim[0]) : null
  const end = t.trim[1] < t.durationSec - 0.005 ? ms(t.trim[1]) : null
  return [start, end]
}
function gainOf(t: Take): Sent['gain'] {
  return [t.gainDb ? t.gainDb : null, t.fadeIn ? ms(FADE_SEC) : null, t.fadeOut ? ms(FADE_SEC) : null]
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export class HttpAudioTransport implements AudioTransport {
  private state: State

  constructor(
    private readonly host: AudioHost,
    private readonly sync: AudioSync,
    private readonly projectId: string,
    private readonly storage: KeyValueStorage,
  ) {
    let parsed: State | undefined
    try {
      const raw = storage.get(STATE_KEY)
      parsed = raw ? (JSON.parse(raw) as State) : undefined
    } catch {
      parsed = undefined
    }
    this.state = { sent: {}, uploaded: {}, selected: {}, ...parsed }
  }

  get isOnline() {
    return this.sync.isOnline
  }

  onConnectivityChange(listener: (isOnline: boolean) => void) {
    return this.sync.onConnectivityChange(listener)
  }

  recheck(): Promise<boolean> {
    return this.sync.recheck?.() ?? Promise.resolve(this.isOnline)
  }

  private disposed = false

  /** The project was closed: a round still on the way writes nothing (a project opened since owns this storage). */
  dispose() {
    this.disposed = true
  }

  private save() {
    if (this.disposed) return
    this.storage.set(STATE_KEY, JSON.stringify(this.state))
  }

  /** The server's audio id for a take (sent, uploaded, or read from the server). */
  audioIdOf(takeId: string): string | undefined {
    return this.state.sent[takeId]?.audioId ?? this.state.uploaded[takeId] ?? (takeId.startsWith('srv:') ? takeId.slice(4) : undefined)
  }

  // ---------------------------------------------------------------- the file

  async uploadTake(take: Take, file: string): Promise<{ url: string }> {
    if (!this.isOnline) throw new ServerError('No connection to the server.', 'offline')
    const { fileId, cellId } = splitLineId(take.lineId)
    const ext = extOf(take, file)
    const audioId = this.state.uploaded[take.id] ?? `${stableAudioId(cellId, take.at, take.id)}.${ext}`
    const url = `${this.host.syncBase}/audio/${encodeURIComponent(this.projectId)}/${encodeURIComponent(fileId)}/${encodeURIComponent(audioId)}`
    const withToken = async <T>(send: (token: string) => Promise<T>, retried = false): Promise<T> => {
      const token = await this.host.syncToken(this.projectId, fileId)
      try {
        return await send(token)
      } catch (e) {
        if (e instanceof ServerError && e.kind === 'auth' && !retried) {
          this.host.forgetSyncToken(this.projectId, fileId)
          return withToken(send, true)
        }
        throw e
      }
    }
    const size = fileSizeOf(file) ?? take.sizeBytes
    try {
      if (size > SINGLE_PUT_MAX_BYTES && canUploadParts()) await this.uploadInParts(take.id, audioId, url, file, size, mimeOf(ext), withToken)
      else await withToken((token) => uploadFileTo(url, file, mimeOf(ext), token))
    } catch (e) {
      if (!alreadyStored(e)) throw e
    }
    this.state.uploaded[take.id] = audioId
    if (this.state.multipart) delete this.state.multipart[take.id]
    this.save()
    return { url: `frontier-audio://${audioId}` }
  }

  /**
   * A long take in parts (the website's multipart route, AQU-1853): create, one PUT per part, complete. Each part the
   * server acknowledges is kept on the phone at once, so a dropped connection (or the app closed) carries on from
   * the part that failed instead of the first byte.
   */
  private async uploadInParts(takeId: string, audioId: string, url: string, file: string, size: number, mime: string, withToken: <T>(send: (token: string) => Promise<T>) => Promise<T>) {
    this.state.multipart ??= {}
    let mp = this.state.multipart[takeId]
    if (!mp || mp.audioId !== audioId || mp.size !== size) {
      const created = await withToken((token) =>
        request<{ uploadId: string; partSizeBytes?: number }>(`${url}?multipart=create`, { method: 'POST', token, headers: { 'X-Upload-Total-Bytes': String(size), 'X-Upload-Content-Type': mime }, retries: 1 }),
      )
      mp = { audioId, uploadId: created.data.uploadId, partSize: created.data.partSizeBytes ?? PART_BYTES, size, parts: [] }
      this.state.multipart[takeId] = mp
      this.save()
    }
    const upload = mp
    const q = `uploadId=${encodeURIComponent(upload.uploadId)}`
    const count = Math.ceil(size / upload.partSize)
    for (let n = 1; n <= count; n++) {
      if (upload.parts.some((p) => p.partNumber === n)) continue
      const offset = (n - 1) * upload.partSize
      let answer: unknown
      try {
        answer = await withToken((token) => uploadFilePartTo(`${url}?multipart=part&${q}&partNumber=${n}`, file, offset, Math.min(upload.partSize, size - offset), mime, token))
      } catch (e) {
        // The server no longer knows this upload (too old, or finished elsewhere): start it again next round
        if (e instanceof ServerError && e.status === 409) {
          delete this.state.multipart[takeId]
          this.save()
          throw new ServerError('The upload has to start again.', 'failed', 409)
        }
        throw e
      }
      const etag = (answer as { etag?: string } | undefined)?.etag
      if (!etag) throw new ServerError('The server didn’t acknowledge a part.', 'failed', 500)
      upload.parts.push({ partNumber: n, etag })
      this.save()
    }
    await withToken((token) => request(`${url}?multipart=complete&${q}`, { method: 'POST', token, body: { parts: [...upload.parts].sort((a, b) => a.partNumber - b.partNumber), sizeBytes: size }, retries: 1 }))
  }

  // ---------------------------------------------------------------- the take

  async pushTakes(entries: AudioOutboxEntry[]): Promise<AudioPushResult> {
    if (!this.isOnline) throw new ServerError('No connection to the server.', 'offline')
    const me = this.host.me
    const now = Date.now()
    const accepted: string[] = []
    const refused: NonNullable<AudioPushResult['refused']> = []
    type Item = { entry: AudioOutboxEntry; events: Record<string, unknown>[]; after?: () => void }
    const byFile = new Map<string, Item[]>()
    const usedAudioIds = new Set(Object.values(this.state.sent).map((s) => s.audioId))

    for (const entry of entries) {
      const { fileId, cellId } = splitLineId(entry.lineId)
      const cell = this.sync.cellOf(entry.lineId)
      if (!cell) {
        refused.push({ takeId: entry.takeId, reason: 'This line isn’t on the server yet.' })
        continue
      }
      const lane = { targetLang: cell.targetLang, ...(cell.laneId ? { laneId: cell.laneId } : {}) }
      // Ids named by the waiting change and the event's content: the same on every retry of this change
      const envelope = (kind: string, payload: Record<string, unknown>) => ({
        id: stableId(entry.queuedAt, `${me}|${this.projectId}|${entry.takeId}|${entry.queuedAt}|${kind}|${JSON.stringify({ ...payload, ...lane })}`),
        schemaVersion: 1,
        kind,
        projectId: this.projectId,
        fileId,
        cellId,
        parentId: null,
        author: me,
        payload: { ...payload, ...lane },
        clientTs: now,
      })
      const events: Record<string, unknown>[] = []
      const before = this.state.sent[entry.takeId]
      const take = entry.take
      let after: (() => void) | undefined

      if (!take) {
        // Deleted: only a take the server has needs telling
        if (before) {
          events.push(envelope('cell.audio.remove', { audioId: before.audioId }))
          after = () => {
            delete this.state.sent[entry.takeId]
            if (this.state.selected[entry.lineId] === before.audioId) delete this.state.selected[entry.lineId]
          }
        }
      } else if (take.free) {
        // A free clip has no place on the server yet: it stays on this phone
      } else if (!before) {
        if (!take.url) {
          refused.push({ takeId: entry.takeId, reason: 'its file never reached the server.' })
          continue
        }
        // New on the server. A piece of a shared file (a chapter reading) gets its own id over the same bytes.
        const object = take.url.replace(/^frontier-audio:\/\//, '')
        let audioId = this.state.uploaded[entry.takeId] ?? object
        if (usedAudioIds.has(audioId)) audioId = `${stableAudioId(cellId, take.at, entry.takeId)}.${object.split('.').pop()}`
        usedAudioIds.add(audioId)
        const trim = trimOf(take)
        const gain = gainOf(take)
        const offset = take.offset ? ms(take.offset) : null
        const slot = take.track === 'main' ? RECORDING_SLOT : take.track
        events.push(
          envelope('cell.audio.attach', {
            audioId,
            url: take.url,
            slot,
            mimeType: mimeOf(object.split('.').pop() ?? take.format),
            durationMs: ms(take.durationSec),
            label: take.name,
            ...(trim[0] !== null ? { trimStartMs: trim[0] } : {}),
            ...(trim[1] !== null ? { trimEndMs: trim[1] } : {}),
            // A version recorded over on the phone: the website's Station save ("over")
            ...(take.replaces && this.state.sent[take.replaces] ? { referenceAudioId: this.state.sent[take.replaces]!.audioId, versionChanges: { kinds: ['deleted', 'inserted'], usedOn: [cellId], over: true } } : {}),
          }),
        )
        if (gain.some((g) => g !== null)) events.push(envelope('cell.audio.gain', { audioId, gainDb: gain[0], fadeInMs: gain[1], fadeOutMs: gain[2] }))
        if (offset !== null) events.push(envelope('cell.audio.place', { audioId, targetOffsetMs: offset, recordingsOffsetMs: offset }))
        const mine = take.approvals.some((a) => a.by === me)
        if (mine) events.push(envelope('cell.audio.validate', { audioId }))
        // Attaching makes it the one that plays; when the phone plays another take there, say so
        const plays = entry.plays ?? this.state.selected[entry.lineId]
        const playsAudio = plays ? this.audioIdOf(plays) : undefined
        if (slot === RECORDING_SLOT && plays !== entry.takeId && playsAudio && playsAudio !== audioId) {
          events.push(envelope('cell.audio.select', { audioId: playsAudio, slot }))
        }
        after = () => {
          this.state.sent[entry.takeId] = { audioId, fileId, cellId, url: take.url!, name: take.name, trim, gain, offset, approvers: mine ? [me] : [] }
          delete this.state.uploaded[entry.takeId]
          if (slot === RECORDING_SLOT) this.state.selected[entry.lineId] = playsAudio && plays !== entry.takeId ? playsAudio : audioId
        }
      } else {
        // Known to the server: only what changed
        const audioId = before.audioId
        const next: Sent = { ...before, name: take.name, trim: trimOf(take), gain: gainOf(take), offset: take.offset ? ms(take.offset) : null }
        if (next.name !== before.name) events.push(envelope('cell.audio.rename', { audioId, label: take.name }))
        if (!same(next.trim, before.trim)) events.push(envelope('cell.audio.trim', { audioId, trimStartMs: next.trim[0], trimEndMs: next.trim[1] }))
        if (!same(next.gain, before.gain)) events.push(envelope('cell.audio.gain', { audioId, gainDb: next.gain[0], fadeInMs: next.gain[1], fadeOutMs: next.gain[2] }))
        if (next.offset !== before.offset) events.push(envelope('cell.audio.place', { audioId, targetOffsetMs: next.offset, recordingsOffsetMs: next.offset }))
        const mineNow = take.approvals.some((a) => a.by === me)
        const mineBefore = before.approvers.includes(me)
        if (mineNow !== mineBefore) events.push(envelope(mineNow ? 'cell.audio.validate' : 'cell.audio.unvalidate', { audioId }))
        next.approvers = mineNow ? [...new Set([...before.approvers, me])] : before.approvers.filter((a) => a !== me)
        if (entry.plays !== undefined) {
          const playsAudio = entry.plays ? this.audioIdOf(entry.plays) : undefined
          if (playsAudio && playsAudio !== this.state.selected[entry.lineId]) events.push(envelope('cell.audio.select', { audioId: playsAudio, slot: RECORDING_SLOT }))
          if (!entry.plays && this.state.selected[entry.lineId]) events.push(envelope('cell.audio.select', { audioId: null, slot: RECORDING_SLOT }))
        }
        after = () => {
          this.state.sent[entry.takeId] = next
          if (entry.plays !== undefined) {
            const playsAudio = entry.plays ? this.audioIdOf(entry.plays) : undefined
            if (playsAudio) this.state.selected[entry.lineId] = playsAudio
            else if (!entry.plays) delete this.state.selected[entry.lineId]
          }
        }
      }
      if (events.length === 0) {
        accepted.push(entry.takeId)
        continue
      }
      const list = byFile.get(fileId) ?? []
      list.push({ entry, events, after })
      byFile.set(fileId, list)
    }

    for (const [fileId, items] of byFile) {
      const all = items.flatMap((i) => i.events)
      const rejected = new Map<string, { status: number; reason: string }>()
      const stale = new Set<string>()
      // In order, 100 at a time; a take's attach always goes before its later changes
      for (let start = 0; start < all.length; start += 100) {
        const result = await this.sync.sendEvents(fileId, all.slice(start, start + 100))
        for (const r of result.rejected) rejected.set(r.id, r)
        for (const x of result.stale) stale.add(x.id)
      }
      for (const item of items) {
        const bad = item.events.map((e) => rejected.get(e.id as string)).find(Boolean)
        if (bad) {
          refused.push({ takeId: item.entry.takeId, reason: bad.status === 403 ? 'your role here does not allow it.' : bad.reason || 'it could not be applied.' })
          continue
        }
        if (item.events.some((e) => stale.has(e.id as string))) {
          refused.push({ takeId: item.entry.takeId, reason: 'someone else changed this take at the same moment, and theirs was kept.' })
          continue
        }
        item.after?.()
        accepted.push(item.entry.takeId)
      }
    }
    this.save()
    return { accepted, refused }
  }

  // ---------------------------------------------------------------- others' takes

  async pullTakes(): Promise<RemoteTakes> {
    const reverse = new Map<string, string>()
    for (const [takeId, s] of Object.entries(this.state.sent)) reverse.set(s.audioId, takeId)
    const out: RemoteTakes = { lineIds: [], takes: [], plays: {} }
    for (const fileId of this.sync.fileIds()) {
      // The read is project-wide; playing a take needs the file's own token, fetched here so it's ready to play
      const token = await this.host.syncToken(this.projectId, '__offline_download__')
      await this.host.syncToken(this.projectId, fileId).catch(() => undefined)
      // Only this language's takes (and the shared programme audio), as the website reads them: the lane's tag
      const first = this.sync.lineIdsOf(fileId).map((id) => this.sync.cellOf(id)).find(Boolean)
      const lane = first ? `?lane=${encodeURIComponent(first.targetLang)}` : ''
      const r = await request<{ cells: Record<string, WireCell> }>(
        `${this.host.syncBase}/api/v1/projects/${encodeURIComponent(this.projectId)}/files/${encodeURIComponent(fileId)}/audio-attachments${lane}`,
        { token, timeoutMs: 30_000 },
      )
      for (const [cellId, cell] of Object.entries(r.data?.cells ?? {})) {
        const lineId = `${fileId}|${cellId}`
        const selected = cell.selectedBySlot?.[RECORDING_SLOT] ?? cell.selectedAudioId ?? undefined
        for (const a of Object.values(cell.attachments ?? {})) {
          // The phone's takes are dubs on the recording slot; the programme's own audio and AI voices stay off it
          if (a.role === 'source' || a.slot !== RECORDING_SLOT) continue
          const takeId = reverse.get(a.audioId) ?? `srv:${a.audioId}`
          const dur = (a.durationMs ?? 0) / 1000
          const at = Number(/-(\d{12,14})-[a-z0-9]+(\.[a-z0-9]+)?$/i.exec(a.audioId)?.[1] ?? 0)
          const validators = a.validators ?? []
          out.takes.push({
            id: takeId,
            lineId,
            name: a.label || 'Take',
            by: a.recordedBy ?? 'someone',
            at,
            url: a.url,
            format: /\.wav$/i.test(a.audioId) ? 'wav' : 'm4a',
            durationSec: dur,
            sizeBytes: 0,
            trim: [(a.trimStartMs ?? 0) / 1000, a.trimEndMs != null ? a.trimEndMs / 1000 : dur],
            peaks: [],
            approvals: validators.map((by) => ({ by, at: a.validatorDecidedTs?.[by] ?? at })),
            track: 'main',
            history: [],
            ...(a.gainDb ? { gainDb: a.gainDb } : {}),
            ...(a.fadeInMs ? { fadeIn: true } : {}),
            ...(a.fadeOutMs ? { fadeOut: true } : {}),
            ...(a.targetOffsetMs ? { offset: a.targetOffsetMs / 1000 } : {}),
            ...(transcriptOf(a, cell.audioTimings?.[a.audioId]) ? { transcript: transcriptOf(a, cell.audioTimings?.[a.audioId]) } : {}),
          })
          if (a.audioId === selected) out.plays[lineId] = takeId
          // What the server has is what later changes are measured against
          this.state.sent[takeId] = {
            audioId: a.audioId,
            fileId,
            cellId,
            url: a.url,
            name: a.label || 'Take',
            trim: [a.trimStartMs ?? null, a.trimEndMs ?? null],
            gain: [a.gainDb ?? null, a.fadeInMs ?? null, a.fadeOutMs ?? null],
            offset: a.targetOffsetMs ?? null,
            approvers: validators,
          }
        }
        if (selected) this.state.selected[lineId] = selected
        else delete this.state.selected[lineId]
      }
      // Every line of the file is covered, with or without takes
      for (const id of this.sync.lineIdsOf(fileId)) out.lineIds.push(id)
    }
    this.save()
    return out
  }

  /**
   * A stream URL with a new token, for a playback that stopped because its token ran out (tokens last 15 minutes; a
   * long take or chapter outlasts one). Undefined when the URL isn't one of this project's audio routes.
   */
  async refreshPlayable(url: string): Promise<string | undefined> {
    const prefix = `${this.host.syncBase}/audio/${encodeURIComponent(this.projectId)}/`
    if (!url.startsWith(prefix)) return undefined
    const [fileEnc, rest] = url.slice(prefix.length).split('/', 2)
    if (!fileEnc || !rest) return undefined
    const fileId = decodeURIComponent(fileEnc)
    this.host.forgetSyncToken(this.projectId, fileId)
    const token = await this.host.syncToken(this.projectId, fileId)
    return `${prefix}${fileEnc}/${rest.split('?')[0]}?t=${encodeURIComponent(token)}`
  }

  /** The stored waveform's address beside a sent take (src/lib/audio/peaks-sidecar.ts: `<object>.peaks`), with its file. */
  private peaksAddress(clip: { url?: string; lineId?: string }): { url: string; fileId: string } | undefined {
    if (!clip.url?.startsWith('frontier-audio://') || !clip.lineId) return undefined
    const object = clip.url.slice('frontier-audio://'.length)
    const { fileId } = splitLineId(clip.lineId)
    if (!object || !fileId) return undefined
    return { fileId, url: `${this.host.syncBase}/audio/${encodeURIComponent(this.projectId)}/${encodeURIComponent(fileId)}/${encodeURIComponent(`${object}.peaks`)}` }
  }

  /** The waveform the website (or another phone) stored beside a take: a few hundred bytes instead of the recording. */
  async fetchPeaks(clip: { url?: string; lineId?: string }): Promise<Uint8Array | null> {
    const at = this.peaksAddress(clip)
    if (!at || !this.isOnline) return null
    try {
      const token = await this.host.syncToken(this.projectId, at.fileId)
      const res = await binaryFetch(at.url, { method: 'GET', headers: { Authorization: `Bearer ${token}` } })
      if (!res.ok) return null
      return new Uint8Array(await res.arrayBuffer())
    } catch {
      return null
    }
  }

  /** Stores a take's waveform beside it, as the website does after decoding one; a viewer is refused, which is fine. */
  async putPeaks(clip: { url?: string; lineId?: string }, body: Uint8Array): Promise<'stored' | 'refused' | 'skipped'> {
    const at = this.peaksAddress(clip)
    if (!at) return 'refused'
    if (!this.isOnline) return 'skipped'
    try {
      const token = await this.host.syncToken(this.projectId, at.fileId)
      const buf = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer
      const res = await binaryFetch(at.url, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body: buf })
      return res.ok ? 'stored' : 'refused'
    } catch {
      return 'skipped'
    }
  }

  // ---------------------------------------------------------------- transcription (the website's two calls)

  /**
   * What the take says: its kept part in 30 s windows of 16 kHz WAV, each sent to the speech recognition, then the
   * words written onto the take (`cell.audio.attach`, wordsOnly: adds words, chooses nothing). Needs a connection.
   */
  async transcribe(take: Take, lineText: string, onWindow?: (done: number, total: number) => void): Promise<TakeTranscript> {
    const glue = transcribeGlue()
    if (!glue) throw new ServerError('This phone’s app can’t transcribe yet. Update the app.', 'refused', 0)
    if (!this.isOnline) throw new ServerError('Transcribing needs a connection.', 'offline')
    const sent = this.state.sent[take.id]
    if (!sent) throw new ServerError('This take hasn’t reached the server yet. It can be transcribed once it’s sent.', 'refused', 0)
    const cell = this.sync.cellOf(take.lineId)
    if (!cell) throw new ServerError('This line isn’t on the server yet.', 'refused', 0)
    const { fileId } = splitLineId(take.lineId)
    if (!take.file) await this.host.syncToken(this.projectId, fileId)
    const source = take.file ?? this.playable(take)
    if (!source) throw new ServerError('The take’s sound couldn’t be reached.', 'offline')
    const windows = windowsOf(take)
    const parts: { window: Window; answer: WindowAnswer }[] = []
    const stem = `${glue.tempDir()}/transcribe-${take.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
    // A sent take is downloaded once, into one copy the windows are cut from (windowRenders)
    const plan = windowRenders(source, windows, `${stem}-whole.wav`)
    try {
      if (plan.whole) await glue.render([plan.whole], 16000, `${stem}-whole.wav`)
      for (const [i, w] of windows.entries()) {
        onWindow?.(i, windows.length)
        const path = `${stem}-${i}.wav`
        let data: string
        try {
          await glue.render([plan.parts[i]!], 16000, path)
          data = await glue.base64(path)
        } finally {
          glue.remove(path)
        }
        parts.push({ window: w, answer: await this.postWindow(data, cell.targetLang) })
      }
    } finally {
      if (plan.whole) glue.remove(`${stem}-whole.wav`)
    }
    onWindow?.(windows.length, windows.length)
    const joined = joinWindows(parts)
    const timings = timingsFor(joined.chunks, lineText)
    const model = joined.model ?? 'auto'
    await this.sendWords(take, sent, cell, { timings, asr: { text: joined.text, model } })
    return { words: transcriptWords(timings, joined.text), heard: joined.text, model, timings }
  }

  /** A person's own wording of the transcript (the website's save: byPerson, the timings laid over the new words). */
  async saveTranscript(take: Take, words: string): Promise<TakeTranscript> {
    if (!this.isOnline) throw new ServerError('Saving a transcript needs a connection.', 'offline')
    const sent = this.state.sent[take.id]
    const cell = this.sync.cellOf(take.lineId)
    if (!sent || !cell) throw new ServerError('This take hasn’t reached the server yet.', 'refused', 0)
    const timings = retimeWords(take.transcript?.timings ?? [], words)
    await this.sendWords(take, sent, cell, { timings, byPerson: true })
    return { ...(take.transcript ?? {}), words: transcriptWords(timings, words), timings, byPerson: true, cleanedUp: false }
  }

  private async postWindow(data: string, lang: string): Promise<WindowAnswer> {
    const base = this.host.identityBase
    const jwt = this.host.sessionToken?.()
    if (!base || !jwt) throw new ServerError('Sign in again to transcribe.', 'auth', 401)
    const language = languageTag(lang)
    const body = { projectId: this.projectId, input_audio: { data, format: 'wav' }, ...(language ? { language } : {}) }
    for (let tries = 0; ; tries++) {
      try {
        const r = await request<WindowAnswer>(`${base}/api/v1/audio/transcriptions`, {
          method: 'POST',
          token: jwt,
          body,
          headers: { 'Idempotency-Key': uuidv7() },
          timeoutMs: 150_000,
          retries: 1,
        })
        return r.data ?? {}
      } catch (e) {
        if (!(e instanceof ServerError) || e.kind === 'offline') throw e
        const code = /asr_warming|rate_limited/.exec(e.message)?.[0]
        // A cold model or the per-person limit: wait and send the same window again, twice at most
        if ((e.status === 503 || e.status === 429) && tries < 2) {
          await new Promise((r) => setTimeout(r, e.status === 429 ? 20_000 : 8_000))
          continue
        }
        throw new ServerError(transcriptionFailure(e.status ?? 0, code), e.kind, e.status)
      }
    }
  }

  private async sendWords(take: Take, sent: Sent, cell: ServerCell, words: { timings: WordTiming[]; asr?: { text: string; model: string }; byPerson?: boolean }) {
    const { fileId, cellId } = splitLineId(take.lineId)
    const lane = { targetLang: cell.targetLang, ...(cell.laneId ? { laneId: cell.laneId } : {}) }
    const now = Date.now()
    const payload = {
      audioId: sent.audioId,
      url: sent.url,
      slot: take.track === 'main' ? RECORDING_SLOT : take.track,
      ...(take.durationSec ? { durationMs: ms(take.durationSec) } : {}),
      timings: words.timings,
      wordsOnly: true,
      ...(words.asr ? { asr: words.asr } : {}),
      ...(words.byPerson ? { byPerson: true } : {}),
      ...lane,
    }
    const event = { id: uuidv7(), schemaVersion: 1, kind: 'cell.audio.attach', projectId: this.projectId, fileId, cellId, parentId: null, author: this.host.me, payload, clientTs: now }
    const r = await this.sync.sendEvents(fileId, [event])
    const bad = r.rejected[0]
    if (bad) throw new ServerError(bad.status === 403 ? 'Your role on this project can’t change this take’s words.' : `The server didn’t take the words (${bad.reason}).`, 'refused', bad.status)
  }

  /** Where the player streams a sent take from: the file's audio route with its token (?t=, as <audio> does). */
  playable(take: Take): string | undefined {
    if (!take.url?.startsWith('frontier-audio://')) return take.url
    const { fileId } = splitLineId(take.lineId)
    const token = this.host.cachedSyncToken(this.projectId, fileId)
    if (!token) {
      void this.host.syncToken(this.projectId, fileId).catch(() => undefined)
      return undefined
    }
    const object = take.url.slice('frontier-audio://'.length)
    return `${this.host.syncBase}/audio/${encodeURIComponent(this.projectId)}/${encodeURIComponent(fileId)}/${encodeURIComponent(object)}?t=${encodeURIComponent(token)}`
  }
}
