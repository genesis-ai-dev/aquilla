/**
 * RuleImportDialog — AQU-196
 *
 * "Import from document" entry on the Rules surface.
 * Accepts paste or dropped .txt/.md files, enforces 200 KB size cap,
 * then runs two LLM passes (extract candidates → structure rules).
 */

import { useState, useRef, useCallback } from "react"
import { AlertTriangle, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { AppTooltip } from "@/components/ui/tooltip"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { RuleImportReview } from "./RuleImportReview"
import {
  checkInputSize,
  extractRulesFromDocument,
  MAX_INPUT_BYTES,
  type ExtractionProgress,
} from "@/lib/rules/rule-extractor"
import { addLlmCall } from "@/lib/usage/record-usage"
import { getProject, updateProject } from "@/lib/store/project-index"
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/completion/completion-service"
import { useFrontierHealth } from "@/lib/completion/frontier-health"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import type { CompletionSettings, TranslationRule } from "@/lib/parsers/types"
import type { RuleSuggestion } from "@/lib/rules/rule-suggester"
import { isPdfFile, parseDocumentFile } from "@/lib/frontier/parse-document"
import { MAX_DOCX_BYTES } from "../../shared/docx-limit"
import { useI18n, useT } from "@/lib/i18n/I18nProvider"
import { formatFileSize, useFormat } from "@/lib/i18n/format"
import { RichMessage } from "@/lib/i18n/RichMessage"
import { errorText } from "@/lib/errors/user-error"

const ACCEPTED_TEXT_TYPES = [".txt", ".md"]
const ACCEPTED_MIME = ["text/plain", "text/markdown"]
const ACCEPTED_BINARY_TYPES = [".pdf", ".docx"]
const ACCEPTED_BINARY_MIME = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]

// The drop-zone cap and the extractor's own cap are the same limit seen from
// two sides (file bytes vs. UTF-8 text bytes). Derive it from the extractor so
// the two can't drift and let an over-cap document through to an LLM call.
const MAX_TEXT_BYTES = MAX_INPUT_BYTES

const FALLBACK_SETTINGS: CompletionSettings = {
  provider: "frontier",
  endpoint: "",
  model: "",
  maxTokens: 2048,
  temperature: 0.1,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
}

interface Props {
  completionSettings: CompletionSettings | undefined
  onAdd: (rule: Omit<TranslationRule, "id" | "createdAt">) => void | Promise<void>
  projectId?: string
  /** AQU-2342: controlled from the Checks list's one "Add check" flow — no
   *  trigger button of its own is rendered then. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

type Stage = "idle" | "extracting" | "review"

export function RuleImportDialog({ completionSettings, onAdd, projectId, open: controlledOpen, onOpenChange }: Props) {
  const t = useT()
  const { locale } = useI18n()
  const format = useFormat()
  const { session } = useFrontierSession()
  const { available: frontierAvailable } = useFrontierHealth()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const controlled = controlledOpen !== undefined
  const open = controlled ? controlledOpen : uncontrolledOpen
  const setOpen = (next: boolean) => {
    if (!controlled) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
  const [stage, setStage] = useState<Stage>("idle")
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<ExtractionProgress | null>(null)
  // AQU-2838: a PDF being read, page by page (a long one on a slow device)
  const [pdfPage, setPdfPage] = useState<{ page: number; pages: number } | null>(null)
  const [drafts, setDrafts] = useState<RuleSuggestion[]>([])
  // AQU-1254: pass-1 chunks whose answer was cut off by the output cap. Non-zero
  // means rules the document does contain never made it out of extraction.
  const [truncatedChunks, setTruncatedChunks] = useState(0)
  const [committing, setCommitting] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // SWARM-TODO: if RulesSurface doesn't receive completionSettings as a prop,
  // this dialog falls back to FALLBACK_SETTINGS (frontier provider).
  // AQU-195 owns ProjectWorkspace — once it threads completionSettings through,
  // remove the fallback.
  const effectiveSettings = completionSettings ?? FALLBACK_SETTINGS

  const provider = effectiveSettings.provider || "frontier"
  const isConfigured =
    provider === "frontier"
      ? Boolean(session?.jwt) && frontierAvailable
      : Boolean(effectiveSettings.endpoint && effectiveSettings.model)

  async function runExtraction(text: string) {
    const sizeCheck = checkInputSize(text)
    if (!sizeCheck.ok) {
      setError(sizeCheck.message)
      return
    }
    setStage("extracting")
    setError(null)
    setProgress({ phase: "extracting", candidateCount: 0, structuredCount: 0 })

    try {
      const { rules, truncatedChunks: truncated } = await extractRulesFromDocument(
        text,
        effectiveSettings,
        session,
        (p) => setProgress(p),
        async (meta) => {
          if (!projectId) return
          const current = await getProject(projectId)
          if (!current) return
          await updateProject(addLlmCall(current, meta))
        },
      )

      setTruncatedChunks(truncated)

      if (rules.length === 0) {
        // AQU-1254: "no rules found" is a claim about the document. Only make it
        // when extraction actually ran to completion — otherwise the user is told
        // their style guide is empty when in fact the answer was cut off.
        setError(
          truncated > 0
            ? t("rules.importDialog.extractionIncomplete")
            : t("rules.importDialog.noRulesFound"),
        )
        setStage("idle")
        return
      }

      setDrafts(rules)
      setStage("review")
    } catch (err) {
      setError(errorText(err, t("rules.importDialog.extractionFailed")))
      setStage("idle")
    }
  }

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const text = e.clipboardData.getData("text/plain")
      if (!text.trim()) return
      e.preventDefault()
      runExtraction(text)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [effectiveSettings, session, projectId],
  )

  function handleFileAccepted(file: File) {
    const ext = file.name.toLowerCase()
    const isText =
      ACCEPTED_MIME.includes(file.type) ||
      ACCEPTED_TEXT_TYPES.some((e) => ext.endsWith(e))
    const isBinary =
      ACCEPTED_BINARY_MIME.includes(file.type) ||
      ACCEPTED_BINARY_TYPES.some((e) => ext.endsWith(e))

    if (!isText && !isBinary) {
      setError(t("rules.importDialog.unsupportedFileType"))
      return
    }

    if (isBinary) {
      // AQU-2551: a PDF is read here in the browser, so the upload cap and the
      // sign-in the server's reader needs apply only to a .docx. The text is
      // size-checked by runExtraction either way.
      const pdf = isPdfFile(file)
      // Client-side size cap before upload
      if (!pdf && file.size > MAX_DOCX_BYTES) {
        setError(
          t("rules.importDialog.binaryFileTooLarge", { size: format.number(file.size / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }),
        )
        return
      }
      const jwt = session?.jwt ?? ""
      if (!pdf && !jwt) {
        setError(t("rules.importDialog.signInRequiredForBinary"))
        return
      }
      setStage("extracting")
      setError(null)
      setProgress({ phase: "extracting", candidateCount: 0, structuredCount: 0 })
      parseDocumentFile(file, jwt, { onPdfProgress: (page, pages) => setPdfPage({ page, pages }) })
        .then((text) => {
          setPdfPage(null)
          // Reset stage so runExtraction can set it again
          setStage("idle")
          return runExtraction(text)
        })
        .catch((err) => {
          setPdfPage(null)
          setError(errorText(err, t("rules.importDialog.couldNotParseFile")))
          setStage("idle")
        })
      return
    }

    // Plain text / markdown: existing path
    if (file.size > MAX_TEXT_BYTES) {
      setError(
        t("rules.importDialog.textFileTooLarge", { size: format.number(file.size / 1024, { maximumFractionDigits: 0 }) }),
      )
      return
    }
    const reader = new FileReader()
    reader.onload = (ev) => {
      const text = ev.target?.result as string
      if (!text?.trim()) {
        setError(t("rules.importDialog.fileEmpty"))
        return
      }
      runExtraction(text)
    }
    reader.readAsText(file)
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (file) handleFileAccepted(file)
  }

  // AQU-198: the review screen hands back the accepted drafts *as edited*, so a
  // name the user retyped there is the one that gets saved.
  async function handleCommit(acceptedDrafts: RuleSuggestion[]) {
    setCommitting(true)
    try {
      for (const draft of acceptedDrafts) {
        await onAdd({
          name: draft.name,
          description: draft.description,
          severity: draft.severity,
          source: "llm",
          scope: "project",
          check: draft.check,
          enabled: true,
        })
      }
    } finally {
      setCommitting(false)
      setOpen(false)
      resetState()
    }
  }

  function resetState() {
    setStage("idle")
    setError(null)
    setProgress(null)
    setDrafts([])
    setTruncatedChunks(0)
  }

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (!next) resetState()
  }

  function progressLabel(): string {
    if (!progress) return t("autopilot.pill.starting")
    if (progress.phase === "extracting") return t("rules.importDialog.extractingRules")
    const { candidateCount, structuredCount } = progress
    return t("rules.importDialog.structuring", { structured: structuredCount, candidates: candidateCount })
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {/* AQU-2260 (Sam, Oct 29): the labelled trigger says nothing on hover.
          Greyed out, it says why on click: AppTooltip wraps the disabled
          button itself (a hand-made span between them would bring the hover
          back), and with nothing to open it is not a dialog trigger. */}
      {controlled ? null : isConfigured ? (
        <DialogTrigger render={<Button variant="outline" />}>
          <Upload className="me-1 h-3.5 w-3.5" />
          {t("rules.importDialog.triggerButton")}
        </DialogTrigger>
      ) : (
        <AppTooltip content={t("rules.importDialog.tooltipUnconfigured")}>
          <Button variant="outline" disabled>
            <Upload className="me-1 h-3.5 w-3.5" />
            {t("rules.importDialog.triggerButton")}
          </Button>
        </AppTooltip>
      )}

      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {stage === "review"
              ? t("rules.importDialog.reviewTitle", { count: drafts.length })
              : t("rules.importDialog.title")}
          </DialogTitle>
        </DialogHeader>

        {stage === "idle" && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t("rules.importDialog.description", {
                textLimit: formatFileSize(MAX_TEXT_BYTES, locale),
                docxLimit: formatFileSize(MAX_DOCX_BYTES, locale),
              })}
            </p>

            {/* Drop zone */}
            <div
              className={`flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-8 transition-colors ${
                dragOver
                  ? "border-primary bg-primary/5"
                  : "border-muted-foreground/30 bg-muted/20"
              }`}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
            >
              <Upload className="h-8 w-8 text-muted-foreground" />
              <p className="text-sm text-muted-foreground text-center">
                <RichMessage
                  k="rules.importDialog.dropZoneText"
                  values={{
                    txt: <strong>.txt</strong>,
                    md: <strong>.md</strong>,
                    pdf: <strong>.pdf</strong>,
                    docx: <strong>.docx</strong>,
                  }}
                />
              </p>
              <Button
                variant="outline"
                onClick={() => fileInputRef.current?.click()}
              >
                {t("rules.importDialog.browseButton")}
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.md,.pdf,.docx,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) handleFileAccepted(file)
                  // reset so re-selecting same file fires again
                  e.target.value = ""
                }}
              />
            </div>

            {/* Paste zone */}
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">{t("rules.importDialog.pasteZoneLabel")}</p>
              <Textarea
                className="min-h-[80px] font-mono resize-y"
                placeholder={t("rules.importDialog.pastePlaceholder")}
                onPaste={handlePaste}
                readOnly={false}
                rows={4}
              />
            </div>

            {error && <p className="text-sm text-destructive">{error}</p>}
            {!isConfigured && (
              <p className="text-xs text-muted-foreground">
                {t("rules.importDialog.configureLlmFirst")}
              </p>
            )}
          </div>
        )}

        {stage === "extracting" && (
          <div className="flex flex-col items-center gap-3 py-8">
            <Spinner className="size-6 text-primary" />
            <p className="text-sm text-muted-foreground">{progressLabel()}</p>
            {pdfPage && (
              <p className="text-xs text-muted-foreground">
                {t("importExport.pdfReadingPage", { page: pdfPage.page, pages: pdfPage.pages })}
              </p>
            )}
            {progress && progress.phase === "structuring" && progress.candidateCount > 0 && (
              <p className="text-xs text-muted-foreground">
                {t("rules.importDialog.candidatesProcessed", {
                  structured: progress.structuredCount,
                  candidates: progress.candidateCount,
                })}
              </p>
            )}
          </div>
        )}

        {stage === "review" && (
          <>
            {/* AQU-1254: these drafts are what survived a cut-off answer, not the
                whole document. Say so here — the review screen otherwise reads as
                the complete set. */}
            {truncatedChunks > 0 && (
              <p className="flex items-start gap-2 text-sm text-amber-600 dark:text-amber-400">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                {t("rules.importDialog.extractionPartial")}
              </p>
            )}
            <RuleImportReview
              drafts={drafts}
              onCommit={handleCommit}
              onBack={() => setStage("idle")}
              committing={committing}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
