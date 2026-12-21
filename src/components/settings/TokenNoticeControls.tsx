import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { listProjectMembers, type ProjectMember } from "@/lib/frontier/members"
import { ROLE } from "@/lib/frontier/roles"
import { useT } from "@/lib/i18n/I18nProvider"
import { updateTokenNotice, type ApiCredential } from "@/lib/sync/credentials"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"

type Action = Parameters<typeof updateTokenNotice>[2]

export function TokenNoticeControls({ jwt, credential, projects, refresh }: {
  jwt: string
  credential: ApiCredential
  projects: CloudProjectSummary[]
  refresh: () => void
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const linked = credential.noticeProjects ?? []
  const eligible = projects.filter(p => p.role.level >= ROLE.MAINTAINER && (
    credential.projectId ? credential.projectId === p.id :
      p.orgId != null && (credential.orgId === String(p.orgId) || credential.orgIds?.includes(String(p.orgId)))
  ))
  const due = credential.expiresAt && Date.parse(credential.expiresAt) - Date.now() <= 14 * 86400_000
  async function save(action: Action) {
    setBusy(true)
    setFailed(false)
    try {
      await updateTokenNotice(jwt, credential.id, action)
      refresh()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return <div className="mt-1 space-y-1 text-xs">
    {due && <>
      <Button size="sm" variant="outline" disabled={busy}
        onClick={() => void save({ acknowledged: !credential.acknowledged })}>
        {t(credential.acknowledged ? "onboarding.apiTokens.resume" : "onboarding.apiTokens.acknowledge")}
      </Button>
      <p className="text-muted-foreground">
        {t(credential.acknowledged ? "onboarding.apiTokens.handling" : "onboarding.apiTokens.ackHint")}
      </p>
    </>}
    {(eligible.length > 0 || linked.length > 0) && <details>
      <summary className="cursor-pointer font-medium">
        {t(linked.length ? "onboarding.apiTokens.shared" : "onboarding.apiTokens.private")}
      </summary>
      <p className="my-2 text-muted-foreground">{t("onboarding.apiTokens.sharingHint")}</p>
      {linked.filter(link => !eligible.some(p => p.id === link.projectId)).map(link =>
        <Button key={link.projectId} size="sm" variant="outline" disabled={busy}
          onClick={() => void save({ projectId: link.projectId, affected: null })}>
          {t("onboarding.apiTokens.unlink")} · {link.projectId}
        </Button>
      )}
      {eligible.map(project => <ProjectNotice key={project.id} project={project} jwt={jwt} save={save}
        busy={busy} affected={linked.find(link => link.projectId === project.id)?.affected} />)}
    </details>}
    {failed && <p role="alert">{t("onboarding.apiTokens.noticeFailed")}</p>}
  </div>
}

function ProjectNotice({ project, jwt, save, busy, affected }: {
  project: CloudProjectSummary
  jwt: string
  save: (action: Action) => Promise<void>
  busy: boolean
  affected?: string[]
}) {
  const t = useT()
  const inputId = useId()
  const [people, setPeople] = useState<ProjectMember[] | null>()
  const [selected, setSelected] = useState(() => (affected ?? []).map(Number))
  const projectId = project.id
  return <details className="my-2" onToggle={event => {
    if (event.currentTarget.open && people === undefined) {
      void listProjectMembers(jwt, projectId, { fresh: true }).then(setPeople).catch(() => setPeople(null))
    }
  }}>
    <summary className="cursor-pointer">{project.name}{affected && " ✓"}</summary>
    {people === undefined ? <p>{t("common.loading")}</p> : people === null ?
      <p>{t("onboarding.apiTokens.noRoster")}</p> : <>
        <div className="my-2 max-h-44 overflow-auto">
          {people.filter(person => person.role.level < ROLE.MAINTAINER).map(person =>
            <div className="flex items-center gap-2 py-1" key={person.userId}>
              <Checkbox id={`${inputId}-${person.userId}`} checked={selected.includes(person.userId)} disabled={busy}
                onCheckedChange={checked => setSelected(ids => checked
                  ? [...ids, person.userId] : ids.filter(id => id !== person.userId))} />
              <label htmlFor={`${inputId}-${person.userId}`}>{person.username}</label>
            </div>
          )}
        </div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void save({
          projectId, affected: selected.filter(id => people.some(person => person.userId === id && person.role.level < ROLE.MAINTAINER)),
        })}>{t(affected ? "common.save" : "onboarding.apiTokens.linkProject")}</Button>
      </>}
    {affected && <Button size="sm" variant="ghost" disabled={busy}
      onClick={() => void save({ projectId, affected: null })}>{t("onboarding.apiTokens.unlink")}</Button>}
  </details>
}
