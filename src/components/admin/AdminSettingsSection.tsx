import { useCallback, useEffect, useRef, useState } from "react"
import { Check } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Section } from "@/components/ui/page"
import { Switch } from "@/components/ui/switch"
import { AdminSectionSkeleton } from "./shared"
import { SearchSelect } from "@/components/ui/search-select"
import { ModelListEditor, type ModelListValue } from "./ModelListEditor"
import { AbResultsPanel } from "./AbResultsPanel"
import { ProjectModelsEditor } from "./ProjectModelsEditor"
import {
  getPlatformSettings,
  updatePlatformSettings,
  type PlatformSettingsResponse,
} from "@/lib/frontier/admin"

/**
 * Platform-admin "Settings" — global, runtime-editable AI config: the allowed
 * model list (with the default chat + agent models and the autopilot's
 * fast/deep tiers marked on it), and the AI request budgets. Saved to platform_settings (auth-worker) and read on the
 * chat/agent hot path with env-var fallbacks. Behind the elevation gate; every
 * call is server-enforced.
 *
 * Models are one managed list (ModelListEditor) — no free-text box feeding a
 * hidden dropdown — so a default can never point at a model that isn't allowed.
 */
export function AdminSettingsSection({ jwt }: { jwt: string }) {
  const [data, setData] = useState<PlatformSettingsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const aliveRef = useRef(true)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Draft form state.
  const [modelList, setModelList] = useState<ModelListValue>({
    models: [], chatModel: "", agentModel: "", fastModel: "", deepModel: "",
  })
  const [userLimit, setUserLimit] = useState("")
  const [globalLimit, setGlobalLimit] = useState("")
  const [enforce, setEnforce] = useState(false)
  const [abEnabled, setAbEnabled] = useState(false)
  const [abChallenger, setAbChallenger] = useState("")
  const [abTrafficPct, setAbTrafficPct] = useState("20")

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      if (savedTimer.current) clearTimeout(savedTimer.current)
    }
  }, [])

  const hydrate = useCallback((d: PlatformSettingsResponse) => {
    setModelList({
      models: d.settings.allowedModels ?? d.effective.allowedModels,
      chatModel: d.settings.defaultLlmModel ?? d.effective.defaultLlmModel,
      agentModel: d.settings.agentModel ?? d.effective.agentModel,
      // Only the STORED value hydrates the optional tiers. `effective` names
      // what is in force including the fallback, so seeding from it would show
      // an unset tier as pinned and turn the next save into a real change.
      fastModel: d.settings.contextualFastModel ?? "",
      deepModel: d.settings.contextualDeepModel ?? "",
    })
    setUserLimit(d.settings.aiUserDailyLimit != null ? String(d.settings.aiUserDailyLimit) : "")
    setGlobalLimit(d.settings.aiGlobalDailyLimit != null ? String(d.settings.aiGlobalDailyLimit) : "")
    setEnforce(d.settings.aiBudgetEnforce ?? false)
    setAbEnabled(d.settings.abTest?.enabled ?? false)
    setAbChallenger(d.settings.abTest?.challengerModel ?? "")
    setAbTrafficPct(String(d.settings.abTest?.trafficPct ?? 20))
  }, [])

  const refresh = useCallback(async () => {
    if (aliveRef.current) {
      setLoading(true)
      setError(null)
    }
    try {
      const d = await getPlatformSettings(jwt)
      if (aliveRef.current) {
        setData(d)
        hydrate(d)
      }
    } catch (err) {
      if (aliveRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (aliveRef.current) setLoading(false)
    }
  }, [jwt, hydrate])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // A project pin saves on its own and bumps the row version this form sends
  // back on save. Adopt the new version without re-hydrating, so unsaved edits
  // in the form survive and its next save is not a 409.
  const adoptVersion = useCallback((version: number) => {
    setData((prev) => (prev ? { ...prev, version } : prev))
  }, [])

  const save = useCallback(async () => {
    if (!data) return
    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      await updatePlatformSettings(jwt, {
        defaultLlmModel: modelList.chatModel,
        agentModel: modelList.agentModel,
        // "" clears the tier server-side, restoring the env/default fallback.
        contextualFastModel: modelList.fastModel,
        contextualDeepModel: modelList.deepModel,
        allowedModels: modelList.models,
        aiUserDailyLimit: userLimit === "" ? undefined : Number(userLimit),
        aiGlobalDailyLimit: globalLimit === "" ? undefined : Number(globalLimit),
        aiBudgetEnforce: enforce,
        abTest: {
          enabled: abEnabled,
          challengerModel: abChallenger,
          trafficPct: Math.min(100, Math.max(0, Math.round(Number(abTrafficPct) || 0))),
        },
        ifMatchVersion: data.version,
      })
      // Refetch so the version + effective values update.
      await refresh()
      if (aliveRef.current) {
        setSaved(true)
        if (savedTimer.current) clearTimeout(savedTimer.current)
        savedTimer.current = setTimeout(() => aliveRef.current && setSaved(false), 2500)
      }
    } catch (err) {
      // 409 → someone else changed it; reload so the admin retries against fresh state.
      const msg = err instanceof Error ? err.message : String(err)
      if (aliveRef.current) setError(msg)
      if (/mismatch|409/.test(msg)) await refresh()
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }, [data, jwt, modelList, userLimit, globalLimit, enforce, abEnabled, abChallenger, abTrafficPct, refresh])

  // AQU-942: `save` re-fetches through `refresh` to pick up the new version, so
  // gating on `loading` alone replaced the whole settings form with skeletons
  // on every save. Only a load that has resolved nothing shows the placeholder.
  if (loading && !data) return <AdminSectionSkeleton label="Loading platform settings" blocks={2} />
  if (error && !data) return <p className="text-sm text-destructive">{error}</p>
  if (!data) return <p className="text-sm text-muted-foreground">No settings available.</p>

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Global AI configuration for the whole platform. Changes apply within ~30s; an unset value
        falls back to the deploy default.
      </p>

      <Section title="Models" description="The allowed model list and which model powers chat and the agent.">
        <ModelListEditor value={modelList} onChange={setModelList} />
      </Section>

      <Section
        title="Project models"
        description="Pin a single project to a different model. Clicking a model saves it at once; it applies within ~30s."
      >
        <ProjectModelsEditor
          jwt={jwt}
          allowedModels={data.effective.allowedModels}
          chatDefault={data.effective.defaultLlmModel}
          agentDefault={data.effective.agentModel}
          onVersionChange={adoptVersion}
        />
      </Section>

      <Section
        title="A/B experiment"
        description="Route a share of default-model chat traffic to a challenger and compare how often each model's drafts are accepted."
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-sm">
            <Switch
              checked={abEnabled}
              onCheckedChange={setAbEnabled}
              aria-label="enable A/B experiment"
            />
            <span>Run the experiment</span>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <FieldLabel htmlFor="admin-ab-challenger">Challenger model</FieldLabel>
              {/* AQU-2260: every model the endpoint offers, so a search box. */}
              <SearchSelect
                id="admin-ab-challenger"
                className="w-full"
                options={[
                  { value: "", label: "— choose a model —" },
                  ...modelList.models
                    .filter((m) => m !== modelList.chatModel)
                    .map((m) => ({ value: m, label: m })),
                ]}
                value={abChallenger}
                onValueChange={setAbChallenger}
                disabled={!abEnabled}
              />
              <p className="text-xs text-muted-foreground">
                Competes against the default chat model ({modelList.chatModel || "unset"}).
              </p>
            </div>
            <div className="space-y-1.5">
              <FieldLabel htmlFor="admin-ab-traffic">Challenger traffic %</FieldLabel>
              <NumberInput
                id="admin-ab-traffic"
                value={abTrafficPct}
                onChange={setAbTrafficPct}
                placeholder="20"
              />
              <p className="text-xs text-muted-foreground">
                Share of default-model requests served by the challenger (0–100).
              </p>
            </div>
          </div>

          <div className="border-t pt-4">
            <h3 className="mb-2 text-sm font-medium text-foreground">Results</h3>
            <AbResultsPanel jwt={jwt} />
          </div>
        </div>
      </Section>

      <Section title="AI budget" description="Daily request ceilings, and whether they block or just log.">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <FieldLabel htmlFor="admin-user-limit">User daily limit</FieldLabel>
              <NumberInput id="admin-user-limit" value={userLimit} onChange={setUserLimit} placeholder="default 500" />
            </div>
            <div className="space-y-1.5">
              <FieldLabel htmlFor="admin-global-limit">Global daily limit</FieldLabel>
              <NumberInput
                id="admin-global-limit"
                value={globalLimit}
                onChange={setGlobalLimit}
                placeholder="default 5000"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 text-sm">
            <Switch
              checked={enforce}
              onCheckedChange={setEnforce}
              aria-label="enforce AI budget"
            />
            <span>Enforce budget (block with 429 instead of log-only)</span>
          </div>
        </div>
      </Section>

      <div className="flex items-center gap-3">
        <Button type="button" onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save settings"}
        </Button>
        {saved && (
          <span className="flex items-center gap-1 text-xs text-green-600 dark:text-green-400">
            <Check className="size-3.5" /> Saved
          </span>
        )}
        {error && data && <span className="text-xs text-destructive">{error}</span>}
      </div>
    </div>
  )
}

function NumberInput({
  id,
  value,
  onChange,
  placeholder,
}: {
  id: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
}) {
  return (
    <Input
      id={id}
      type="number"
      min={0}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className="tabular-nums"
    />
  )
}
