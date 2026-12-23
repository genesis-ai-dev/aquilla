import { ReviewSetup } from "./ReviewSetup"
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useT } from "@/lib/i18n/I18nProvider"
import { fetchLoads, fetchNotes, reviewUrl, upgradeBible, listPublished, publishFile, seedBibleUrl, stopPublishing, type PublishedBible } from "@/lib/published/api"
import { LICENCE_IDS, type LicenceId } from "@/lib/published/licences"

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

function ReviewSync({ projectId, token, jwt, username }: {
  projectId: string; token: string; jwt: string; username: string
}) {
  const t = useT()
  const [active, setActive] = useState(false)
  const [queued, setQueued] = useState<number>()
  const [failure, setFailure] = useState("")
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const { signal } = controller
    const seen = new Set<string>()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const { queueNotes } = await import("@/lib/published/feedback")
        if (signal.aborted) return
        const notes = await fetchNotes(jwt, projectId, token)
        const count = await queueNotes(projectId, token, username, notes, jwt, seen, signal)
        if (signal.aborted) return
        setQueued(total => (total ?? 0) + count)
        timer = setTimeout(poll, 30000)
      } catch (cause) {
        if (signal.aborted) return
        setFailure(cause instanceof Error ? cause.message : t("projectSettings.published.failed"))
        setActive(false)
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [active, jwt, projectId, token, username, t])
  return <>
    <label className="flex gap-2">
      <input type="checkbox" checked={active} onChange={e => {
        setFailure("")
        setActive(e.target.checked)
      }} />
      {t("projectSettings.published.fetchNotes")}
    </label>
    {failure && <p role="alert">{failure}</p>}
    {queued !== undefined && <p role="status">{t("projectSettings.published.queued")} · {queued}</p>}
  </>
}

export function PublishedBiblesPanel({ projectId }: { projectId: string }) {
  const t = useT()
  const { session } = useFrontierSession()
  const jwt = session?.jwt
  const [files, setFiles] = useState<Array<{ fileId: string; name: string }> | null>(null)
  const [published, setPublished] = useState<PublishedBible[]>([])
  const [languages, setLanguages] = useState<Array<{ laneId: string; name: string }>>([])
  const [laneId, setLaneId] = useState("")
  const [selection, setSelection] = useState<string[] | null>(null)
  const [connecting, setConnecting] = useState<string>()
  const [review, setReview] = useState<{ token: string; link: string }>()
  const [stats, setStats] = useState<{ token: string; data: Awaited<ReturnType<typeof fetchLoads>> }>()
  const [limit, setLimit] = useState(20)
  const [name, setName] = useState("")
  const [approvedOnly, setApprovedOnly] = useState(true)
  const [license, setLicense] = useState<LicenceId | "none">("none")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState("")

  useEffect(() => {
    if (!jwt) return
    let current = true
    void (async () => {
      const listed = await listPublished(jwt, projectId)
      if (!current) return
      setPublished(listed.published)
      setLanguages(listed.languages)
      // One language needs no choice; with several, nothing is picked for them.
      if (listed.languages.length === 1) setLaneId(listed.languages[0].laneId)
      setFiles(listed.files)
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
    const bible = await publishFile(token, projectId, { selection, laneId, name: name.trim(), approvedOnly, license: license === "none" ? null : license })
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

  const licenceNames = {
    none: t("projectSettings.published.licenseNone"),
    cc0: t("projectSettings.published.licenseCc0"),
    "cc-by": t("projectSettings.published.licenseCcBy"),
    "cc-by-sa": t("projectSettings.published.licenseCcBySa"),
    "cc-by-nc-nd": t("projectSettings.published.licenseCcByNcNd"),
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
            <fieldset className="space-y-2 text-sm">
              <label className="flex gap-2">
                <input type="radio" checked={selection === null} onChange={() => setSelection(null)} />
                {t("projectSettings.published.entire")}
              </label>
              <FieldDescription>{t("projectSettings.published.scope")}</FieldDescription>
              <label className="flex gap-2">
                <input type="radio" checked={selection !== null} onChange={() => setSelection([])} />
                {t("projectSettings.published.choose")}
              </label>
              {selection && <div className="max-h-52 overflow-y-auto">
                {files.map(({ fileId, name }) => (
                  <label key={fileId} className="flex gap-2 py-1">
                    <input type="checkbox" checked={selection.includes(fileId)}
                      onChange={e => setSelection(e.target.checked
                        ? [...selection, fileId] : selection.filter(id => id !== fileId))} />
                    {name}
                  </label>
                ))}
              </div>}
            </fieldset>
            <div className="space-y-2 text-sm">
              <label className="flex gap-2">
                <input type="checkbox" checked={approvedOnly} onChange={(event) => setApprovedOnly(event.target.checked)} />
                {t("projectSettings.published.approvedOnly")}
              </label>
              <FieldDescription>{t("projectSettings.published.approvedOnlyHelp")}</FieldDescription>
            </div>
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
            <PickOne
              id="published-license" label={t("projectSettings.published.license")}
              placeholder={licenceNames.none} value={license} onChange={(value) => setLicense(value as LicenceId | "none")}
              options={(["none", ...LICENCE_IDS] as const).map((value) => ({ value, label: licenceNames[value] }))}
            />
          </FieldGroup>
          <Button disabled={busy || selection?.length === 0 || !laneId || !name.trim()} onClick={() => void publish()}>
            {t("projectSettings.published.publish")}
          </Button>
        </>
      )}
      {published.map((bible) => (
        <div key={bible.token} className="flex flex-col gap-2 rounded-md border p-3">
          <p className="text-sm font-medium">{bible.name} · {bible.selection
            ? bible.selection.map(id => files?.find(f => f.fileId === id)?.name ?? id).join(", ")
            : t("projectSettings.published.entire")}</p>
          <p className="text-sm text-muted-foreground">
            {bible.approvedOnly ? t("projectSettings.published.approvedOnly") : t("projectSettings.published.allVerses")}
            {" · "}{t("projectSettings.published.license")}{" · "}{licenceNames[bible.license ?? "none"]}
          </p>
          <Input aria-label={t("projectSettings.published.urlLabel", { name: bible.name })} readOnly value={seedBibleUrl(bible)} />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => copy(bible)}>
              {copied === bible.token ? t("projectSettings.published.copied") : t("projectSettings.published.copy")}
            </Button>
            <Button variant="outline" nativeButton={false} render={<a href={seedBibleUrl(bible)} target="_blank" rel="noreferrer" />}>
              {t("projectSettings.published.open")}
            </Button>
            {bible.selection && <Button variant="outline" disabled={busy} onClick={() => {
              if (!window.confirm(t("projectSettings.published.confirmUpgrade"))) return
              void run(async auth => {
                await upgradeBible(auth, projectId, bible.token)
                setPublished(rows => rows.map(row => row.token === bible.token ? { ...row, selection: null } : row))
              })
            }}>{t("projectSettings.published.upgrade")}</Button>}
            <Button variant="outline" disabled={busy} onClick={() => void run(async auth => {
              const data = await fetchLoads(auth, projectId, bible.token)
              setLimit(20)
              setStats({ token: bible.token, data })
            })}>{t("projectSettings.published.loads")}</Button>
            <Button variant="outline" disabled={busy || !!connecting} onClick={() => {
              if (!bible.reviewEnabled) setConnecting(bible.token)
              else void run(async auth => {
                setReview({ token: bible.token, link: await reviewUrl(auth, projectId, bible) })
              })
            }}>{t("projectSettings.published.review")}</Button>
            <Button variant="ghost" disabled={busy} onClick={() => void stop(bible)}>
              {t("projectSettings.published.stop")}
            </Button>
          </div>
          {connecting === bible.token && jwt && <ReviewSetup cancel={() => setConnecting(undefined)}
            save={async key => {
              const link = await reviewUrl(jwt, projectId, bible, key)
              setPublished(rows => rows.map(row => row.token === bible.token ? { ...row, reviewEnabled: true } : row))
              setConnecting(undefined)
              setReview({ token: bible.token, link })
            }} />}
          {review?.token === bible.token && <div className="space-y-2 text-sm">
            <p>{t("projectSettings.published.shared")}</p>
            <Input readOnly aria-label={t("projectSettings.published.reviewLink")} value={review.link}
              onFocus={event => event.target.select()} />
            {session && <ReviewSync projectId={projectId} token={bible.token}
              jwt={session.jwt} username={session.username} />}
          </div>}
          {stats?.token === bible.token && <section className="space-y-2 text-sm">
            <p>{t("projectSettings.published.chaptersServed")} · {stats.data.chapters}</p>
            <p>{t("projectSettings.published.versesServed")} · {stats.data.delivered}</p>
            <p className="text-muted-foreground">{t("projectSettings.published.proxy")}</p>
            <dl>{stats.data.verses.slice(0, limit).map(([ref, count]) =>
              <div className="flex justify-between border-b py-1" key={ref}><dt>{ref}</dt><dd>{count}</dd></div>)}</dl>
            {stats.data.verses.length > limit && <Button variant="outline" onClick={() => setLimit(limit + 50)}>
              {t("projectSettings.published.more")}
            </Button>}
          </section>}
        </div>
      ))}
    </div>
  )
}
