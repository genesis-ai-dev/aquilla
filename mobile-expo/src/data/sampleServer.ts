// A made-up world on the phone, for working with no server (the dev fallback and the demo): two organizations,
// four projects, an Inbox. Only the sample Bible (Psalms in Orrin, sample.ts) downloads and opens; the others are
// in the lists so Home, filters and roles have something to show, and say so when opened.
// Everything is made up: no partner material, no real people.

import { makeSampleProject, orrinOldVersion, SAMPLE_ME } from './sample'
import { ServerError, type AppServer, type Assignment, type FileSummary, type Invitation, type NewSourceFile, type Notice, type OrgSummary, type ProjectSummary, type Session } from './server'
import type { KeyValueStorage } from './storage'
import { SampleTransport } from './transport'
import { SampleAdmin } from './admin'
import { SampleOrg } from './org'
import { SampleManage } from './manage'
import { SampleMediaSetup } from './mediaSetup'
import type { ProjectData } from './types'

/** The demo film's address in the sample (sampleAudio.ts films.ps2.url). */
export const SAMPLE_FILM_URL = 'sample://films/demo-film'

const HOUR = 3600_000
export const SAMPLE_PROJECT_ID = 'sample'
/** The sample PIN link (q203): /link/sample-pin with PIN 2468. */
export const SAMPLE_PIN_LINK = 'sample-pin'
const SAMPLE_PIN = '2468'

export class SampleServer implements AppServer {
  readonly kind = 'sample' as const
  readonly label = 'Sample, on this phone (no server)'
  readonly admin = new SampleAdmin()
  readonly manage = new SampleManage()
  readonly org = new SampleOrg(this.manage)
  /** The sample Psalms has the demo film (sampleAudio.ts); its tracks start as the website derives them. */
  readonly media = new SampleMediaSetup((fileId) => ({ film: fileId === 'psalms' ? SAMPLE_FILM_URL : null, tracks: {} }))
  private signedIn = false

  constructor(private readonly now: () => number = () => Date.now()) {}

  private session(onlyProjectId?: string): Session {
    this.signedIn = true
    return { account: { id: SAMPLE_ME, username: SAMPLE_ME, email: 'alice@example.org', name: 'Alice' }, token: 'sample', server: 'sample', onlyProjectId }
  }

  async signIn(username: string, password: string): Promise<Session> {
    if (!username.trim() || !password) throw new ServerError('Type your email and password.', 'refused', 400)
    return this.session()
  }

  async redeemPin(linkToken: string, pin: string): Promise<Session> {
    if (linkToken !== SAMPLE_PIN_LINK || pin !== SAMPLE_PIN) throw new ServerError("That PIN didn't open this link. Check it, or ask the person who sent it.", 'refused', 401)
    return this.session(SAMPLE_PROJECT_ID)
  }

  resume() {
    this.signedIn = true
  }
  async refresh() {}
  async signOut() {
    this.signedIn = false
  }

  async listOrgs(): Promise<OrgSummary[]> {
    return this.manage.applyOrgs([
      { id: 'hope', name: 'Hope Translation Team', role: 'maintainer', color: '#0E6EAC' },
      { id: 'valley', name: 'Valley Readers', role: 'viewer', color: '#11804A' },
    ])
  }

  async listProjects(): Promise<ProjectSummary[]> {
    const t = this.now()
    const sample = makeSampleProject(t)
    return this.manage.applyProjects([
      {
        id: SAMPLE_PROJECT_ID,
        orgId: 'hope',
        orgName: 'Hope Translation Team',
        name: sample.name,
        sourceLanguage: 'English',
        targetLanguage: 'Orrin',
        delivers: 'text',
        role: 'maintainer',
        archived: false,
        paused: false,
        managerName: 'carol',
        updatedAt: t - 2 * HOUR,
        files: await this.projectFiles(SAMPLE_PROJECT_ID),
      },
      {
        id: 'ruth-audio',
        orgId: 'hope',
        orgName: 'Hope Translation Team',
        name: 'Ruth · Orrin audio (sample)',
        sourceLanguage: 'English',
        targetLanguage: 'Orrin',
        delivers: 'audio',
        role: 'contributor',
        archived: false,
        paused: false,
        updatedAt: t - 26 * HOUR,
        files: [{ id: 'ruth', name: 'Ruth', lines: 22, validated: 0, translated: 0, recorded: 9, approved: 6, group: 'Old Testament', kind: 'scripture' }],
      },
      {
        id: 'genesis-pilot',
        orgId: 'hope',
        orgName: 'Hope Translation Team',
        name: 'Genesis pilot',
        sourceLanguage: 'English',
        targetLanguage: 'Orrin',
        delivers: 'text',
        role: 'maintainer',
        archived: true,
        paused: false,
        files: [{ id: 'gen', name: 'Genesis', lines: 31, validated: 4, translated: 10, group: 'Old Testament', kind: 'scripture' }],
      },
      {
        id: 'psalm121',
        orgId: 'valley',
        orgName: 'Valley Readers',
        name: 'Psalm 121 reading',
        sourceLanguage: 'English',
        targetLanguage: 'Orrin',
        delivers: 'text',
        role: 'viewer',
        archived: false,
        paused: false,
        isNewlyShared: true,
        updatedAt: t - 50 * HOUR,
        files: [{ id: 'ps121', name: 'Psalms 121', lines: 8, validated: 2, translated: 3, group: 'Old Testament', kind: 'scripture' }],
      },
    ])
  }

  async projectFiles(projectId: string): Promise<FileSummary[]> {
    if (projectId !== SAMPLE_PROJECT_ID) return (await this.listProjects()).find((p) => p.id === projectId)?.files ?? []
    const data = makeSampleProject(this.now())
    return Object.values(data.files).map((f) => {
      let lines = 0
      let validated = 0
      let translated = 0
      for (const c of f.chapterIds) {
        for (const id of data.chapters[c]!.lineIds) {
          const l = data.lines[id]!
          if (l.kind !== 'verse') continue
          lines += 1
          if (l.validations.length) validated += 1
          if (l.target.trim()) translated += 1
        }
      }
      return { id: f.id, name: f.book, lines, validated, translated, group: 'Old Testament', kind: 'scripture' as const }
    })
  }

  async notices(): Promise<Notice[]> {
    const t = this.now()
    return [
      { id: 'n1', orgId: 'hope', at: t - 3 * HOUR, kind: 'mention', read: false, text: 'carol mentioned you on Psalms 1:2', sub: 'Bible · Orrin (sample) · “Should this be “hon dela” or “dela hon”?”', to: { projectId: SAMPLE_PROJECT_ID, fileId: 'psalms', chapterId: 'ps1', lineId: 'ps1.2' } },
      { id: 'n2', orgId: 'hope', at: t - 9 * HOUR, kind: 'assign', read: false, text: 'carol asked you to validate Psalms 1', sub: 'Bible · Orrin (sample) · 2 lines to check', to: { projectId: SAMPLE_PROJECT_ID, fileId: 'psalms', chapterId: 'ps1' } },
      { id: 'n3', orgId: 'valley', at: t - 30 * HOUR, kind: 'validate', read: true, text: 'Valley Readers added you to Psalm 121 reading as a Viewer', sub: 'Psalm 121 reading', to: { projectId: 'psalm121' } },
    ]
  }

  async assignments(): Promise<Assignment[]> {
    return [
      { id: 'a1', orgId: 'hope', what: 'validate', title: 'Validate Psalms 1', sub: 'Bible · Orrin (sample) · due Friday · 4 of 6', to: { projectId: SAMPLE_PROJECT_ID, fileId: 'psalms', chapterId: 'ps1' } },
      { id: 'a2', orgId: 'hope', what: 'translate', title: 'Translate Psalms 23', sub: 'Bible · Orrin (sample) · due Dec 18 · 0 of 6', to: { projectId: SAMPLE_PROJECT_ID, fileId: 'psalms', chapterId: 'ps23' } },
      { id: 'a3', orgId: 'hope', what: 'record', title: 'Record Ruth 1:1–5', sub: 'Ruth · Orrin audio (sample) · due Dec 20', to: { projectId: 'ruth-audio' } },
    ]
  }

  async invitations(): Promise<Invitation[]> {
    return [{ id: 'inv1', orgName: 'Valley Readers', projectName: 'Psalm 23 reading', role: 'reviewer', by: 'rosa', at: this.now() - 20 * HOUR }]
  }

  async importSource(_projectId: string, _file: NewSourceFile, _storage?: unknown): Promise<{ fileId: string; count: number }> {
    throw new ServerError('The sample can’t make new files. Sign in to a server to import source text.', 'refused', 403)
  }

  async importFile(): Promise<{ fileId: string; count: number; translations?: number }> {
    throw new ServerError('The sample can’t make new files. Sign in to a server to import source text.', 'refused', 403)
  }

  async acceptInvite(_token: string): Promise<void> {
    throw new ServerError('Invitations open on a real server, not in the sample.', 'refused', 400)
  }

  async downloadProject(projectId: string) {
    if (projectId !== SAMPLE_PROJECT_ID) throw new ServerError('Only the sample Bible opens in the sample. Sign in to a server to open real projects.', 'refused', 404)
    if (!this.signedIn) throw new ServerError('Sign in first.', 'auth', 401)
    return { data: makeSampleProject(this.now()), meId: SAMPLE_ME }
  }

  transportFor(_projectId: string, data: ProjectData, _storage: KeyValueStorage) {
    return new SampleTransport(data, { remoteEditLineId: 'ps1.3', bibles: { 'orrin-old': orrinOldVersion(data) } })
  }
}
