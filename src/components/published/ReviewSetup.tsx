import { useEffect, useRef, useState } from "react"
import { proxy, releaseProxy, wrap, type Remote } from "comlink"
import { useT } from "@/lib/i18n/I18nProvider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

const origin = "https://auth.ao.bot"
interface Status { page: string | false; errors?: unknown[] }
interface Auth {
  addLoginUICallback(callback: (status: Status) => void): Promise<void>
  setUseCustomUI(enabled: boolean): Promise<void>
  provideEmailAddress(email: string, consent: boolean): Promise<void>
  provideCode(code: string): Promise<void>
  createPublicRecordKey(name: string, policy: "subjectless"): Promise<{
    success: boolean; recordKey?: string
  }>
}

// CasualOS exposes its AuthHandler on a dedicated MessagePort. Keep the
// account session in its own origin and pass only the new record key on.
export function ReviewSetup({ save, cancel }: {
  save: (key: string) => Promise<void>; cancel: () => void
}) {
  const t = useT()
  const frame = useRef<HTMLIFrameElement>(null)
  const auth = useRef<Remote<Auth> | null>(null)
  const [page, setPage] = useState<"loading" | "email" | "code" | "failed">("loading")
  const [error, setError] = useState(false)
  const [pending, setPending] = useState(false)
  const [accepted, setAccepted] = useState(false)
  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => setPage("failed"), 30000)
    return () => clearTimeout(timer)
  }, [pending])
  const onSave = useRef(save)
  useEffect(() => { onSave.current = save }, [save])

  useEffect(() => {
    const iframe = frame.current!
    const channel = new MessageChannel()
    let live = true
    const timeout = setTimeout(() => { if (live) setPage("failed") }, 30000)
    function update(status: Status) {
      if (!live || !status.page) return
      if (status.page === "handle_login_metadata") return
      clearTimeout(timeout)
      setPending(false)
      setError(!!status.errors?.length)
      setPage(status.page === "enter_address" ? "email"
        : status.page === "check_address" ? "code" : "failed")
    }
    async function connect() {
      try {
        iframe.contentWindow!.postMessage({ type: "init_port", port: channel.port2 }, origin, [channel.port2])
        const Handler = wrap<new () => Auth>(channel.port1)
        const client = await new Handler()
        if (!live) return
        auth.current = client
        await client.setUseCustomUI(true)
        await client.addLoginUICallback(proxy(update))
        if (!live) return
        const result = await client.createPublicRecordKey(crypto.randomUUID(), "subjectless")
        if (!live) return
        if (!result.success || !result.recordKey) throw new Error()
        await onSave.current(result.recordKey)
      } catch {
        if (live) setPage("failed")
      } finally {
        clearTimeout(timeout)
      }
    }
    iframe.addEventListener("load", connect, { once: true })
    iframe.src = origin + "/iframe.html"
    return () => {
      live = false
      clearTimeout(timeout)
      iframe.removeEventListener("load", connect)
      auth.current?.[releaseProxy]()
      auth.current = null
      channel.port1.close()
    }
  }, [])

  const email = page === "email"
  return <div className="space-y-2 text-sm ph-no-capture">
    <iframe ref={frame} hidden title={t("projectSettings.published.connecting")} referrerPolicy="no-referrer" />
    {page === "loading" && <p role="status">{t("projectSettings.published.connecting")}</p>}
    {page === "failed" && <p role="alert">{t("projectSettings.published.connectFailed")}</p>}
    {(email || page === "code") && <form key={page} className="space-y-2"
      onSubmit={async event => {
        event.preventDefault()
        event.stopPropagation()
        if (pending || !auth.current || (email && !accepted)) return
        const input = event.currentTarget.elements.namedItem("credential") as HTMLInputElement
        const value = input.value.trim()
        if (!value) return
        setPending(true)
        setError(false)
        if (!email) input.value = ""
        try {
          if (email) await auth.current.provideEmailAddress(value, accepted)
          else await auth.current.provideCode(value)
        } catch {
          setPage("failed")
        }
      }}>
      <label className="grid gap-1">
        {email ? t("projectSettings.published.email") : t("projectSettings.published.code")}
        <Input name="credential" required type={email ? "email" : "password"}
          autoComplete={email ? "email" : "one-time-code"} disabled={pending} />
      </label>
      {email && <div className="flex gap-2">
        <input type="checkbox" required checked={accepted} disabled={pending}
          aria-label={t("projectSettings.published.terms")} onChange={e => setAccepted(e.target.checked)} />
        <a className="underline" href="https://auth.ao.bot/terms" target="_blank" rel="noreferrer">
          {t("projectSettings.published.terms")}
        </a>
      </div>}
      {error && <p role="alert">{t("projectSettings.published.retryLogin")}</p>}
      <Button type="submit" disabled={pending || (email && !accepted)}>
        {email ? t("projectSettings.published.sendCode") : t("projectSettings.published.verify")}
      </Button>
    </form>}
    <Button type="button" variant="ghost" onClick={cancel}>{t("projectSettings.published.cancel")}</Button>
  </div>
}
