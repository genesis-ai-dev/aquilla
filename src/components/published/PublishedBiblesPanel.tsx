import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useT } from "@/lib/i18n/I18nProvider"
import { fetchProjectFiles } from "@/lib/sync/cells-read"
import { fetchSyncToken } from "@/lib/sync/sync-token"
import { listPublished, publishFile, seedBibleUrl, stopPublishing, type PublishedBible } from "@/lib/published/api"

function PickOne({ id, label, placeholder, value, onChange, options }: {
  id: string; label: string; placeholder: string; value: string
  onChange: (value: string) => void; options: Array<{ value: string; label: string }>
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select value={value} items={options} onValueChange={(next) => { if (next) onChange(next) }}>
        <SelectTrigger id={id}><SelectValue placeholder={placeholder} /></SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )
}

export function PublishedBiblesPanel({ projectId }: { projectId: string }) {
  const t = useT()
  const { session } = useFrontierSession()
  const jwt = session?.jwt
  const [files, setFiles] = useState<Array<{ fileId: string; name: string }> | null>(null)
  const [published, setPublished] = useState<PublishedBible[]>([])
  const [languages, setLanguages] = useState<Array<{ laneId: string; name: string }>>([])
  const [laneId, setLaneId] = useState("")
  const [fileId, setFileId] = useState("")
  const [name, setName] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState("")

  useEffect(() => {
    if (!jwt) return
    let current = true
    void (async () => {
      const listed = await listPublished(jwt, projectId)
      const { token } = await fetchSyncToken(jwt, projectId, "any")
      const all = await fetchProjectFiles(projectId, token)
      if (!current) return
      setPublished(listed.published)
      setLanguages(listed.languages)
      // One language needs no choice; with several, nothing is picked for them.
      if (listed.languages.length === 1) setLaneId(listed.languages[0].laneId)
      setFiles(all.filter((file) => file.role !== "audio-cues"))
    })().catch((cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : t("projectSettings.published.failed"))
    })
    return () => { current = false }
  }, [jwt, projectId, t])

  async function run(action: (jwt: string) => Promise<void>) {
    if (!jwt) return
    setBusy(true)
    setError("")
    try { await action(jwt) }
    catch (cause) { setError(cause instanceof Error ? cause.message : t("projectSettings.published.failed")) }
    finally { setBusy(false) }
  }
  const publish = () => run(async (token) => {
    const bible = await publishFile(token, projectId, { fileId, laneId, name: name.trim() })
    setPublished((previous) => [bible, ...previous])
  })
  const stop = (bible: PublishedBible) => run(async (token) => {
    await stopPublishing(token, projectId, bible.token)
    setPublished((previous) => previous.filter((other) => other.token !== bible.token))
  })
  const copy = (bible: PublishedBible) => {
    navigator.clipboard.writeText(seedBibleUrl(bible))
      .then(() => setCopied(bible.token))
      .catch(() => setError(t("projectSettings.published.copyFailed")))
  }

  const message = jwt ? error : t("projectSettings.published.signIn")
  return (
    <div className="mt-4 flex flex-col gap-4 rounded-lg border p-4">
      <h3 className="font-medium">{t("projectSettings.published.title")}</h3>
      <p className="text-sm text-muted-foreground">{t("projectSettings.published.warning")}</p>
      {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
      {!files && !message && <p role="status" aria-busy="true">{t("projectSettings.published.loading")}</p>}
      {files && (
        <>
          <FieldGroup>
            <PickOne
              id="published-file" label={t("projectSettings.published.file")}
              placeholder={t("projectSettings.published.filePlaceholder")} value={fileId} onChange={setFileId}
              options={files.map((file) => ({ value: file.fileId, label: file.name }))}
            />
            <PickOne
              id="published-language" label={t("language.label")}
              placeholder={t("projectSettings.published.languagePlaceholder")} value={laneId} onChange={setLaneId}
              options={languages.map((language) => ({ value: language.laneId, label: language.name }))}
            />
            <Field>
              <FieldLabel htmlFor="published-name">{t("projectSettings.published.name")}</FieldLabel>
              <Input id="published-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
              <FieldDescription>{t("projectSettings.published.nameHelp")}</FieldDescription>
            </Field>
          </FieldGroup>
          <Button disabled={busy || !fileId || !laneId || !name.trim()} onClick={() => void publish()}>
            {t("projectSettings.published.publish")}
          </Button>
        </>
      )}
      {published.map((bible) => (
        <div key={bible.token} className="flex flex-col gap-2 rounded-md border p-3">
          <p className="text-sm font-medium">{bible.name} · {bible.fileName}</p>
          <Input aria-label={t("projectSettings.published.urlLabel", { name: bible.name })} readOnly value={seedBibleUrl(bible)} />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => copy(bible)}>
              {copied === bible.token ? t("projectSettings.published.copied") : t("projectSettings.published.copy")}
            </Button>
            <Button variant="outline" nativeButton={false} render={<a href={seedBibleUrl(bible)} target="_blank" rel="noreferrer" />}>
              {t("projectSettings.published.open")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void stop(bible)}>
              {t("projectSettings.published.stop")}
            </Button>
          </div>
        </div>
      ))}
    </div>
  )
}
