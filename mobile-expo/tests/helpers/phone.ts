// One phone signed in to the fake sync worker (helpers/fakeSync.ts): its project store, sync transport and Live
// socket, wired the way the app's session wires them (state/session.ts startLive).

import { fileFromRows } from '../../src/data/cells'
import { HttpServer, HttpSyncTransport } from '../../src/data/httpServer'
import { LiveConnection } from '../../src/data/live'
import { MemoryStorage } from '../../src/data/storage'
import { ProjectStore } from '../../src/data/store'
import type { ProjectData } from '../../src/data/types'
import type { ProjectDb } from '../../src/sync/projectDb'
import { FakeSync, ID, SYNC } from './fakeSync'

export type Phone = { user: string; store: ProjectStore; transport: HttpSyncTransport; live: LiveConnection; notices: string[]; lineId(cellId: string): string; close(): void }

export function phone(fake: FakeSync, user: string, opts: { db?: ProjectDb; live?: boolean } = {}): Phone {
  const server = new HttpServer(ID, SYNC, 'Fake')
  server.resume({ account: { id: user, username: user, email: '', name: user }, token: `jwt-${user}`, server: ID, syncBase: SYNC })
  const meta = { fileId: fake.fileId, name: 'Obadiah', sourceLanguage: 'English', targetLanguage: 'Spanish' }
  const part = fileFromRows(meta, fake.allRows(), [])
  const data: ProjectData = {
    id: fake.projectId,
    name: 'Bible',
    people: [{ id: user, name: user, role: 'maintainer' }],
    files: { [fake.fileId]: part.file },
    chapters: part.chapters,
    lines: part.lines,
    otherBibles: [],
  }
  const storage = new MemoryStorage()
  storage.set('aquilla.serverstate.v1', JSON.stringify({ cells: part.server, cursors: { [fake.fileId]: { seq: fake.seq, epoch: 'e1' } }, files: [fake.fileId], commentsSeen: [] }))
  const transport = new HttpSyncTransport(server, fake.projectId, storage, opts.db)
  const store = new ProjectStore(data, user, transport, storage, undefined, opts.db)
  const notices: string[] = []
  store.onNotice((t) => notices.push(t))
  const TOKEN_FILE = '__offline_download__'
  const live: LiveConnection = new LiveConnection({
    syncBase: SYNC,
    projectId: fake.projectId,
    username: user,
    token: () => server.syncToken(fake.projectId, TOKEN_FILE),
    freshToken: () => {
      server.forgetSyncToken(fake.projectId, TOKEN_FILE)
      return server.syncToken(fake.projectId, TOKEN_FILE)
    },
    isMine: (id) => transport.sentByMe(id),
    pull: (files) => {
      if (files.length > 0) void store.pullFiles(files)
    },
    syncNow: () => void store.syncNow(),
    onChange: () => store.setOthersEditing(live.editing()),
    applyRows: (fileId, rows) => store.applyLive(fileId, rows),
    open: fake.open,
  })
  store.attachLive(live)
  if (opts.live !== false) live.start()
  return {
    user,
    store,
    transport,
    live,
    notices,
    lineId: (cellId) => `${fake.fileId}|${cellId}`,
    close: () => {
      live.stop()
      store.dispose()
    },
  }
}

export async function until(check: () => boolean, ms = 5000, what = 'condition') {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}
