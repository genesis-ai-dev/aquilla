/**
 * Shared Local Folder Sync card used in:
 * - Project Settings → Integrations → Local folder sync
 * - Import dialog → Local folder sync screen
 *
 * Works on both Tauri Desktop (native OS folder watcher) and Web browsers
 * supporting the File System Access API (Chrome/Edge), with a clear fallback
 * message on unsupported browsers.
 */

import { useEffect, useMemo, useState } from "react"
import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  FolderSync,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Unlink,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { useFormat } from "@/lib/i18n/format"
import { useT } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { isLocalFolderSyncSupported } from "@/lib/local-folder-sync/adapter"
import {
  DEFAULT_OUTPUT_TEMPLATE,
  OUTPUT_TEMPLATE_PRESETS,
  outputTemplateErrorText,
  resolveOutputPath,
  validateOutputTemplate,
} from "@/lib/local-folder-sync/path-template"
import {
  useLocalFolderSync,
  type UseLocalFolderSyncOptions,
} from "@/lib/local-folder-sync/useLocalFolderSync"
import { errorText as caughtErrorText } from "@/lib/errors/user-error"

export interface LocalFolderSyncCardProps
  extends Omit<UseLocalFolderSyncOptions, "runWatcher"> {
  /** Compact variant omits outer card border (e.g. inside SettingsGroup). */
  embedded?: boolean
}

const TEMPLATE_TOKENS = ["{stem}", "{lang}", "{ext}", "{file}", "{dir}", "{name}"] as const

function statusBadgeMeta(status: string): {
  labelKey: MessageKey
  variant: "default" | "secondary" | "outline" | "destructive"
} {
  switch (status) {
    case "watching":
      return { labelKey: "importExport.localFolder.statusWatching", variant: "default" }
    case "syncing":
      return { labelKey: "importExport.localFolder.statusSyncing", variant: "secondary" }
    case "permission-needed":
      return { labelKey: "importExport.localFolder.statusPermission", variant: "outline" }
    case "paused":
      return { labelKey: "importExport.localFolder.statusPaused", variant: "outline" }
    case "error":
      return { labelKey: "importExport.localFolder.statusError", variant: "destructive" }
    default:
      return { labelKey: "importExport.localFolder.statusLinked", variant: "secondary" }
  }
}

const PREVIEW_SOURCE_PATH = "books/genesis.usfm"

export function LocalFolderSyncCard({
  embedded = false,
  ...hookOpts
}: LocalFolderSyncCardProps) {
  const t = useT()
  const format = useFormat()
  const supported = isLocalFolderSyncSupported()
  const {
    link,
    loading,
    state,
    linkFolder,
    unlinkFolder,
    updateLink,
    syncNow,
    resumePermission,
  } = useLocalFolderSync({ ...hookOpts, runWatcher: false })

  const [templateDraft, setTemplateDraft] = useState(
    link?.outputTemplate ?? DEFAULT_OUTPUT_TEMPLATE,
  )
  const [picking, setPicking] = useState(false)

  useEffect(() => {
    if (link?.outputTemplate) {
      setTemplateDraft(link.outputTemplate)
    }
  }, [link?.outputTemplate])

  // The example path is checked too, so the preview never shows an output that
  // is its own source (QA walk on PR #2283: `books/{stem}{ext}`).
  const sourceRelPaths = useMemo(
    () => [PREVIEW_SOURCE_PATH, ...Object.keys(link?.fileMappings ?? {})],
    [link?.fileMappings],
  )
  const templateValidation = useMemo(
    () => validateOutputTemplate(templateDraft, { sourceRelPaths }),
    [templateDraft, sourceRelPaths],
  )

  const previewLang = hookOpts.targetLanguage || "fr"
  const previewPath = useMemo(() => {
    if (!templateValidation.ok) return null
    try {
      return resolveOutputPath(templateDraft, {
        relPath: PREVIEW_SOURCE_PATH,
        fileName: "Genesis",
        lang: previewLang,
        exportExt: ".usfm",
      })
    } catch {
      return null
    }
  }, [templateDraft, templateValidation.ok, previewLang])

  const selectedPresetId = useMemo(() => {
    const match = OUTPUT_TEMPLATE_PRESETS.find((p) => p.template === templateDraft.trim())
    return match ? match.id : "custom"
  }, [templateDraft])

  const presetItems = useMemo(
    () => [
      ...OUTPUT_TEMPLATE_PRESETS.map((p) => ({ value: p.id, label: p.label })),
      { value: "custom", label: t("importExport.localFolder.presetCustom") },
    ],
    [t],
  )

  const handleLinkFolder = async () => {
    setPicking(true)
    try {
      const created = await linkFolder()
      if (created) {
        toast.add({
          type: "success",
          title: t("importExport.localFolder.linkedToast", { name: created.folderName }),
        })
      }
    } catch (err) {
      toast.add({
        type: "error",
        title: caughtErrorText(err),
      })
    } finally {
      setPicking(false)
    }
  }

  const handleSyncNow = async () => {
    const stats = await syncNow()
    if (!stats) return
    if (stats.errors.length > 0) {
      toast.add({ type: "error", title: t("importExport.localFolder.syncErrors", { reason: stats.errors[0] }) })
    } else {
      const parts: string[] = []
      if (stats.sourcesImported > 0) parts.push(t("importExport.localFolder.syncedImported", { count: stats.sourcesImported }))
      if (stats.sourcesRevised > 0) parts.push(t("importExport.localFolder.syncedRevised", { count: stats.sourcesRevised }))
      if (stats.translationsWritten > 0) parts.push(t("importExport.localFolder.syncedExported", { count: stats.translationsWritten }))
      toast.add({
        type: "success",
        title: parts.length > 0
          ? t("importExport.localFolder.synced", { changes: format.list(parts) })
          : t("importExport.localFolder.syncUpToDate"),
      })
    }
  }

  const commitTemplate = async (next: string) => {
    setTemplateDraft(next)
    const check = validateOutputTemplate(next, { sourceRelPaths })
    if (check.ok && link && next.trim() !== link.outputTemplate) {
      await updateLink({ outputTemplate: next.trim() })
    }
  }

  const wrapperClass = embedded
    ? "space-y-4 p-4"
    : "space-y-4 rounded-xl border border-border bg-card p-4"

  if (loading) {
    return (
      <div className={wrapperClass}>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          <span>{t("importExport.localFolder.checking")}</span>
        </div>
      </div>
    )
  }

  if (!supported) {
    return (
      <div className={wrapperClass} data-testid="local-folder-sync-unsupported">
        <div className="flex items-start gap-3">
          <FolderSync className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
          <div className="space-y-1 text-sm">
            <p className="font-medium">{t("importExport.localFolder.unsupportedTitle")}</p>
            <p className="text-muted-foreground">{t("importExport.localFolder.unsupportedBody")}</p>
          </div>
        </div>
      </div>
    )
  }

  if (!link) {
    return (
      <div className={wrapperClass} data-testid="local-folder-sync-unlinked">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <FolderSync className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="space-y-1 text-sm">
              <p className="font-medium">{t("importExport.localFolder.unlinkedTitle")}</p>
              <p className="text-muted-foreground">{t("importExport.localFolder.unlinkedBody")}</p>
            </div>
          </div>
          <Button
            size="sm"
            onClick={() => void handleLinkFolder()}
            disabled={picking || !hookOpts.projectId}
            data-testid="local-folder-link-btn"
          >
            {picking ? <Spinner /> : <FolderOpen className="size-4" />}
            {t("importExport.localFolder.linkButton")}
          </Button>
        </div>
      </div>
    )
  }

  const badge = statusBadgeMeta(
    !link.enabled ? "paused" : state.status === "idle" ? "watching" : state.status,
  )
  const mappedCount = Object.keys(link.fileMappings).length
  const errorText = state.lastError ?? link.lastError

  return (
    <div className={wrapperClass} data-testid="local-folder-sync-linked">
      {/* Header row: folder identity + status badge + actions */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="font-medium text-sm" data-testid="local-folder-name">
              {link.folderName}
            </span>
            <Badge variant={badge.variant} data-testid="local-folder-status">
              {t(badge.labelKey)}
            </Badge>
            <Badge variant="outline" className="text-[11px]">
              {link.backend === "tauri"
                ? t("importExport.localFolder.backendDesktop")
                : t("importExport.localFolder.backendBrowser")}
            </Badge>
          </div>
          {link.folderPath && (
            <p className="truncate font-mono text-xs text-muted-foreground" title={link.folderPath}>
              {link.folderPath}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {t("importExport.localFolder.filesTracked", { count: mappedCount })}
            {link.lastSyncAt
              ? ` · ${t("importExport.localFolder.lastSynced", { time: format.time(link.lastSyncAt, { timeStyle: "medium" }) })}`
              : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {state.status === "permission-needed" && (
            <Button
              size="sm"
              variant="default"
              onClick={() => void resumePermission()}
              data-testid="local-folder-resume-permission"
            >
              <ShieldAlert className="size-4" />
              {t("importExport.localFolder.resumeAccess")}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleSyncNow()}
            disabled={state.status === "syncing"}
            data-testid="local-folder-sync-now"
          >
            {state.status === "syncing" ? <Spinner /> : <RefreshCw className="size-4" />}
            {t("importExport.localFolder.syncNow")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void updateLink({ enabled: !link.enabled })}
            data-testid="local-folder-toggle-watch"
          >
            {link.enabled ? (
              <>
                <Pause className="size-4" />
                {t("importExport.localFolder.pause")}
              </>
            ) : (
              <>
                <Play className="size-4" />
                {t("importExport.localFolder.resume")}
              </>
            )}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void unlinkFolder()}
            aria-label={t("importExport.localFolder.unlinkAria")}
            data-testid="local-folder-unlink"
          >
            <Unlink className="size-4" />
            {t("importExport.localFolder.unlink")}
          </Button>
        </div>
      </div>

      {errorText && (
        <div
          className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{errorText}</span>
        </div>
      )}

      {/* Sync options */}
      <div className="space-y-3 border-t border-border pt-3">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-0.5">
            <label htmlFor={`lfs-subfolders-${link.id}`} className="text-sm font-medium">
              {t("importExport.localFolder.includeSubfolders")}
            </label>
            <p className="text-xs text-muted-foreground">
              {t("importExport.localFolder.includeSubfoldersHint")}
            </p>
          </div>
          <Switch
            id={`lfs-subfolders-${link.id}`}
            checked={link.includeSubfolders}
            onCheckedChange={(checked) => void updateLink({ includeSubfolders: checked })}
          />
        </div>

        <div className="flex items-center justify-between gap-4">
          <div className="space-y-0.5">
            <label htmlFor={`lfs-writeback-${link.id}`} className="text-sm font-medium">
              {t("importExport.localFolder.writeBack")}
            </label>
            <p className="text-xs text-muted-foreground">
              {t("importExport.localFolder.writeBackHint")}
            </p>
          </div>
          <Switch
            id={`lfs-writeback-${link.id}`}
            checked={link.writeBackEnabled}
            onCheckedChange={(checked) => void updateLink({ writeBackEnabled: checked })}
            data-testid="local-folder-writeback-switch"
          />
        </div>

        {link.writeBackEnabled && (
          <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
            <div className="space-y-1.5">
              <label htmlFor={`lfs-preset-${link.id}`} className="text-xs font-medium">
                {t("importExport.localFolder.presetLabel")}
              </label>
              <Select
                items={presetItems}
                value={selectedPresetId}
                onValueChange={(value) => {
                  const preset = OUTPUT_TEMPLATE_PRESETS.find((p) => p.id === value)
                  if (preset) void commitTemplate(preset.template)
                }}
              >
                <SelectTrigger id={`lfs-preset-${link.id}`} data-testid="local-folder-preset-trigger" className="w-full bg-background">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {OUTPUT_TEMPLATE_PRESETS.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.label}
                      </SelectItem>
                    ))}
                    <SelectItem value="custom">
                      {t("importExport.localFolder.presetCustom")}
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`lfs-template-${link.id}`} className="text-xs font-medium">
                {t("importExport.localFolder.templateLabel", { folder: link.folderName })}
              </label>
              <Input
                id={`lfs-template-${link.id}`}
                value={templateDraft}
                onChange={(e) => setTemplateDraft(e.target.value)}
                onBlur={() => void commitTemplate(templateDraft)}
                placeholder={DEFAULT_OUTPUT_TEMPLATE}
                className="font-mono text-xs bg-background"
                data-testid="local-folder-template-input"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">
                  {t("importExport.localFolder.tokensLabel")}
                </span>
                {TEMPLATE_TOKENS.map((tok) => (
                  <button
                    key={tok}
                    type="button"
                    onClick={() => void commitTemplate(`${templateDraft}${tok}`)}
                    className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    {tok}
                  </button>
                ))}
              </div>
              {!templateValidation.ok ? (
                <p className="text-xs text-destructive" role="alert" data-testid="local-folder-template-error">
                  {outputTemplateErrorText(templateValidation.error, t)}
                </p>
              ) : previewPath ? (
                <p
                  className="flex items-center gap-1.5 text-xs text-muted-foreground"
                  data-testid="local-folder-template-preview"
                >
                  <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
                  <span className="font-mono">
                    {t("importExport.localFolder.examplePrefix", { path: previewPath })}
                  </span>
                </p>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-border/60 pt-2.5">
              <div className="space-y-0.5">
                <label htmlFor={`lfs-validated-${link.id}`} className="text-xs font-medium">
                  {t("importExport.localFolder.validatedOnly")}
                </label>
                <p className="text-xs text-muted-foreground">
                  {t("importExport.localFolder.validatedOnlyHint")}
                </p>
              </div>
              <Switch
                id={`lfs-validated-${link.id}`}
                checked={link.validatedOnly}
                onCheckedChange={(checked) => void updateLink({ validatedOnly: checked })}
                data-testid="local-folder-validated-switch"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
