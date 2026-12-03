// Connect ElevenLabs (AQU-2299, bring-your-own-key).
//
// No key on this device → one row: the key input and Connect, with a single
// muted line under it ("Stays on this device · Get a key"). Connect validates
// the key against the account route before saving it, so a typo never gets
// stored. With a key → one muted line: "ElevenLabs · N characters left" and a
// quiet Disconnect. A restricted key that may not read the account still
// connects (the worker checks it against the voice list): its line says
// "Connected" in place of a quota.
//
// The key lives on this device for this user only (src/lib/audio/elevenlabs/key.ts);
// it never enters project settings.
import { useState, type FormEvent, type ReactNode } from "react"
import { ExternalLink } from "lucide-react"
import { useI18n, useT } from "@/lib/i18n/I18nProvider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { cn } from "@/lib/utils"
import { categorizeAiError } from "@/lib/audio/ai-error"
import { setElevenLabsKey } from "@/lib/audio/elevenlabs/key"
import { audioSyncTokenFetcherForSession } from "@/lib/audio/sync-token-fetcher"
import { fetchElevenLabsAccount } from "@/lib/sync/elevenlabs"
import {
  useElevenLabsAccount,
  type ElevenLabsAccountScope,
  type ElevenLabsAccountState,
} from "./useElevenLabsAccount"

export const ELEVENLABS_KEYS_URL = "https://elevenlabs.io/app/settings/api-keys"

/**
 * WHAT TO TICK WHEN THE KEY IS CREATED. (AQU-2811)
 *
 * ElevenLabs keys are scoped: the create dialog asks which permissions to
 * grant, and a key missing one fails only the call that needs it — at the
 * moment someone presses Make speech, with a vendor 401 for an explanation.
 * Living on the Edge needed help getting past exactly this (2026-12-01), so
 * the list is beside the field they paste into rather than in a doc.
 *
 * One entry per upstream the worker actually calls
 * (`sync-worker/src/elevenlabs-api.ts`, whose header lists the routes).
 * `name` is ElevenLabs' own label in their dialog and is deliberately NOT
 * translated — it has to be matched against what is on their screen.
 */
export const ELEVENLABS_KEY_PERMISSIONS: readonly { name: string; reasonKey: MessageKey }[] = [
  // i18n-exempt: these are ElevenLabs' own permission labels, matched on screen
  { name: "Text to Speech", reasonKey: "audio.elevenLabs.permissionTts" },
  { name: "Speech to Speech", reasonKey: "audio.elevenLabs.permissionSts" },
  { name: "Voices", reasonKey: "audio.elevenLabs.permissionVoices" },
  { name: "Models", reasonKey: "audio.elevenLabs.permissionModels" },
  // Last, and marked optional in its own line: a key that cannot read the
  // account still connects — `ConnectedLine` then says "Connected" in place of
  // a quota — so listing it as a requirement would be wrong.
  { name: "User", reasonKey: "audio.elevenLabs.permissionUser" },
]

/** Reads the account itself. For surfaces that need nothing else (Project settings). */
export function ElevenLabsConnectCard(props: ElevenLabsAccountScope & { className?: string }) {
  const connection = useElevenLabsAccount(props)
  return <ElevenLabsConnect {...props} connection={connection} />
}

/** For a caller that already holds `useElevenLabsAccount`'s result. */
export function ElevenLabsConnect({
  connection,
  className,
  ...scope
}: ElevenLabsAccountScope & {
  connection: ReturnType<typeof useElevenLabsAccount>
  className?: string
}) {
  return connection.key
    ? <ConnectedLine state={connection.state} onRetry={connection.refresh} className={className} />
    : <ConnectRow {...scope} className={className} />
}

function ConnectRow({ projectId, fileId, session, className }: ElevenLabsAccountScope & { className?: string }) {
  const t = useT()
  const [draft, setDraft] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const canValidate = Boolean(projectId && session)

  const connect = async (e: FormEvent) => {
    e.preventDefault()
    const key = draft.trim()
    if (!key || !projectId || !session || busy) return
    setBusy(true)
    setError(null)
    try {
      await fetchElevenLabsAccount({ projectId, fileId, apiKey: key }, audioSyncTokenFetcherForSession(session))
      setElevenLabsKey(key)
    } catch (err) {
      setError(categorizeAiError(err instanceof Error ? err.message : String(err)).body)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(e) => void connect(e)}
      className={cn("space-y-1.5", className)}
      aria-label={t("audio.elevenLabs.connectTitle")}
    >
      <div className="flex gap-2">
        <Input
          type="password"
          value={draft}
          onChange={(e) => { setDraft(e.target.value); setError(null) }}
          placeholder={t("audio.elevenLabs.keyPlaceholder")}
          aria-label={t("audio.elevenLabs.keyAriaLabel")}
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          spellCheck={false}
          className="h-9 min-w-0 flex-1 font-mono"
        />
        <Button type="submit" className="h-9" disabled={!draft.trim() || busy || !canValidate}>
          {busy ? <Spinner className="size-3" /> : null}
          {t("audio.elevenLabs.connectButton")}
        </Button>
      </div>
      {error && <p className="select-text break-words text-xs text-destructive" role="alert">{error}</p>}
      {/* Folded shut: someone who already has a working key never needs it,
          and it would otherwise be the tallest thing in a rail panel. */}
      <details className="text-[11px] text-muted-foreground" data-testid="elevenlabs-key-permissions">
        <summary className="cursor-pointer select-none underline-offset-2 hover:text-foreground hover:underline">
          {t("audio.elevenLabs.permissionsSummary")}
        </summary>
        <p className="mt-1 leading-relaxed">{t("audio.elevenLabs.permissionsIntro")}</p>
        <ul className="mt-1 space-y-0.5">
          {ELEVENLABS_KEY_PERMISSIONS.map((perm) => (
            <li key={perm.name}>
              <span className="font-medium text-foreground">{perm.name}</span>
              {" — "}
              {t(perm.reasonKey)}
            </li>
          ))}
        </ul>
      </details>
      <p className="text-[11px] text-muted-foreground">
        {t("audio.elevenLabs.keyStaysOnDevice")}
        {" · "}
        <a
          href={ELEVENLABS_KEYS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 underline-offset-2 hover:text-foreground hover:underline"
        >
          {t("audio.elevenLabs.getKey")}
          <ExternalLink className="size-3" aria-hidden />
        </a>
      </p>
    </form>
  )
}

function ConnectedLine({
  state,
  onRetry,
  className,
}: {
  state: ElevenLabsAccountState
  onRetry: () => void
  className?: string
}) {
  const t = useT()
  const { locale } = useI18n()

  let body: ReactNode
  let title: string | undefined
  if (state.status === "ready" && state.account.quotaKnown === false) {
    body = <span>{t("audio.elevenLabs.connectedNoQuota")}</span>
    title = t("audio.elevenLabs.connectedNoQuotaHint")
  } else if (state.status === "ready") {
    const { account } = state
    const left = Math.max(0, account.characterLimit - account.characterCount)
    const low = account.characterLimit > 0 && left / account.characterLimit < 0.1
    title = account.tier ? account.tier.charAt(0).toUpperCase() + account.tier.slice(1) : undefined
    body = (
      <span className={cn("tabular-nums", low && "text-destructive")}>
        {t("audio.elevenLabs.charactersLeft", { left: new Intl.NumberFormat(locale).format(left) })}
      </span>
    )
  } else if (state.status === "error") {
    body = (
      <span className="text-destructive" role="alert">
        {state.message ? categorizeAiError(state.message).body : t("audio.elevenLabs.accountUnavailable")}
      </span>
    )
  } else {
    body = <span role="status">{t("audio.elevenLabs.checkingAccount")}</span>
  }

  return (
    <div className={cn("flex items-center gap-1 text-xs text-muted-foreground", className)} data-testid="elevenlabs-connected">
      <p className="min-w-0 flex-1 truncate" title={title}>
        {/* i18n-exempt: brand name */}
        <span className="font-medium text-foreground">ElevenLabs</span>
        {" · "}
        {body}
      </p>
      {state.status === "error" && (
        <Button type="button" variant="ghost" size="xs" onClick={onRetry}>{t("common.retry")}</Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="shrink-0 text-muted-foreground"
        onClick={() => setElevenLabsKey(undefined)}
      >
        {t("audio.elevenLabs.disconnect")}
      </Button>
    </div>
  )
}
