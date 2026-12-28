/**
 * AgentRunView.tsx — ordered timeline for one translation-agent run.
 *
 * Renders the user's prompt, then the run's TimelineItems IN ARRIVAL ORDER:
 * streamed prose (markdown), collapsed tool chips exactly where the model
 * called them, and proposal cards where they were staged (rendered through
 * the renderProposal/renderAquiferProposal seams so Apply wiring stays in the
 * parent). Usage/cost, progress, and running/error/capped states follow.
 */

import { useState, type ReactNode } from "react"
import { useT } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"
import {
  AlertTriangle,
  Check,
  ChevronRight,
  X,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { ChatMarkdown } from "@/components/chat/ChatMarkdown"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker"
import { Message, MessageContent } from "@/components/ui/message"
import { Spinner } from "@/components/ui/spinner"
import type { AgentProposal, AquiferPublishProposal, FileCandidate } from "@/lib/agent/protocol"
import { latestFileCandidates } from "@/lib/agent/file-candidates"
import { formatProgress } from "@/lib/agent/run-state"
import type { AgentRunUi, ToolItem, ToolKind } from "@/lib/agent/run-state"
import { splitNextSteps } from "@/lib/agent/suggestions"
import { AGENT_PERSONAS, personaForToolKind } from "@/lib/agent/personas"
import { BudgetMeter } from "./BudgetMeter"
import { ChangesetCard } from "./ChangesetCard"
import { CodeActivityBlock } from "./CodeActivityBlock"
import { FileCandidateButtons } from "./FileCandidateButtons"
import { BriefProposalNotice, MemoryProposalNotice } from "./MemoryProposalNotice"
import { PersonaAvatar } from "./PersonaAvatar"
import { InlineAiError } from "@/components/InlineAiError"

/** Plain-language sentence per tool kind (social-workspace design): the
 *  collapsed line reads as a teammate's activity, never a command. */
const TOOL_FRIENDLY_KEY: Record<ToolKind, MessageKey> = {
  sql: "agent.run.friendly.sql",
  emit: "agent.run.friendly.emit",
  docs: "agent.run.friendly.docs",
  aquifer: "agent.run.friendly.aquifer",
  read: "agent.run.friendly.read",
  examples: "agent.run.friendly.examples",
  search: "agent.run.friendly.search",
  draft: "agent.run.friendly.draft",
}

function ToolChip({
  item,
  open,
  onToggle,
}: {
  item: ToolItem
  open: boolean
  onToggle: () => void
}) {
  const t = useT()
  const persona = AGENT_PERSONAS[personaForToolKind(item.tool)]
  // Raw SQL is meaningless to a translator — it stays behind the expand.
  // Other kinds carry human summaries (ref ranges, topics, "N events").
  const detail = item.tool === "sql" ? null : item.summary
  const expandable = item.resultSummary !== undefined || item.tool === "sql"
  // Flat by design (v2.1 typical-chat notes): no box around activity — just a
  // quiet row that tints on hover, with the raw detail one expand away.
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-start text-[11px] transition-colors hover:bg-accent/40"
      >
        <ChevronRight
          className={cn("h-3 w-3 shrink-0 text-muted-foreground", open ? "rotate-90" : "rtl:rotate-180")}
        />
        <PersonaAvatar personaId={persona.id} size="sm" />
        <span className="shrink-0 text-muted-foreground">{t(TOOL_FRIENDLY_KEY[item.tool])}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground/80">{detail}</span>
        {item.ok === undefined ? (
          <Spinner className="size-3 shrink-0 text-muted-foreground" aria-label={t("agent.run.stepRunning")} />
        ) : item.ok ? (
          <Check className="h-3 w-3 shrink-0 text-muted-foreground" aria-label={t("agent.run.stepSucceeded")} />
        ) : (
          <X className="h-3 w-3 shrink-0 text-destructive" aria-label={t("agent.run.stepFailed")} />
        )}
      </button>
      {open && expandable && (
        <pre className="ms-7 mt-0.5 overflow-x-auto rounded-md bg-muted/40 px-2 py-1.5 font-mono text-[10px] leading-relaxed text-muted-foreground">
          {item.tool === "sql" && item.summary ? `${item.summary}\n` : ""}
          {item.resultSummary ?? ""}
        </pre>
      )}
    </div>
  )
}

/**
 * One tool step in the timeline: the chip, plus the rich card the registry
 * renders for it (e.g. PassageCard's row table).
 *
 * AQU-842: the card is COLLAPSED with the chip. Tool result tables used to
 * render expanded on every step, which buried the agent's prose under
 * screenfuls of rows; one click on the chip now reveals an individual card.
 * The card stays MOUNTED while hidden so its own view state (side toggle,
 * chapter navigation, the file's fetched rows) survives a collapse — and so
 * the activity note it already reported still matches what re-expanding shows.
 */
function ToolTimelineItem({ item, card }: { item: ToolItem; card: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-1">
      <ToolChip item={item} open={open} onToggle={() => setOpen((v) => !v)} />
      {card ? <div hidden={!open}>{card}</div> : null}
    </div>
  )
}

export interface AgentRunViewProps {
  run: AgentRunUi
  /** Renders a staged event-proposal inline where it arrived. The parent owns
   *  Apply wiring; omitted → proposals are skipped (pure previews/tests). */
  renderProposal?: (proposal: AgentProposal) => ReactNode
  /** Same seam for Bible Aquifer publish proposals. */
  renderAquiferProposal?: (proposal: AquiferPublishProposal) => ReactNode
  /** Card-registry seam (agent-complete §4): a rich live card rendered UNDER
   *  a tool chip (e.g. PassageCard for read/draft rows). Null → chip only. */
  renderToolCard?: (item: ToolItem) => ReactNode
  /** Jump to the workbench's Memory tab from a memory/brief proposal notice.
   *  Omitted where there's no Memory tab to jump to (e.g. the dock panel). */
  onReviewMemory?: () => void
  /** Post-commit flush + revalidate for the live ChangesetCard (AQU-926) —
   *  same hook AgentDockView passes to ProposalCard. Omitted → the card
   *  relies on the project DO's event.applied broadcast alone. */
  onChangesetApplied?: (eventIds: string[], cellIds: string[]) => void | Promise<void>
  /** AQU-1468: when the agent asks "which file?", the candidates render as
   *  buttons and a click calls this. Omitted → no buttons (previews/tests). */
  onChooseFile?: (candidate: FileCandidate) => void
  /** False once the run is no longer the newest or a run is streaming: the
   *  buttons stay visible but disabled. */
  fileChoiceEnabled?: boolean
  /** Sends a suggested next step ("NEXT:" lines in the final reply) back as
   *  the next user message. Only the latest run of a conversation gets this —
   *  older runs strip the marker lines but render no buttons. */
  onSuggestionSend?: (text: string) => void
}

export function AgentRunView({
  run,
  renderProposal,
  renderAquiferProposal,
  renderToolCard,
  onReviewMemory,
  onChangesetApplied,
  onChooseFile,
  fileChoiceEnabled = false,
  onSuggestionSend,
}: AgentRunViewProps) {
  const t = useT()
  const fileCandidates = onChooseFile ? latestFileCandidates(run) : []
  // Trailing NEXT: lines live in the LAST prose item; strip them from display
  // there (including mid-stream partials) and surface them as buttons once the
  // run has settled ok.
  let lastTextIndex = -1
  for (let i = run.items.length - 1; i >= 0; i--) {
    if (run.items[i].kind === "text") {
      lastTextIndex = i
      break
    }
  }
  const lastText = lastTextIndex >= 0 ? run.items[lastTextIndex] : null
  const parsed = lastText?.kind === "text" ? splitNextSteps(lastText.text) : null
  const suggestions =
    run.status === "ok" && onSuggestionSend && parsed ? parsed.suggestions.slice(0, 2) : []
  return (
    <div className="flex flex-col gap-2">
      {/* User prompt — right-aligned primary bubble. Skipped when there is no
          prompt: a run rebuilt from a reopened chat (AQU-1653) can carry
          assistant prose whose user turn fell outside the stored transcript,
          and an empty bubble would read as a message the user never sent. */}
      {run.prompt.trim() !== "" && (
        <Message align="end">
          <MessageContent>
            <Bubble>
              {/* App chrome disables selection globally (index.css); the
                  conversation itself opts back in so it can be copied. */}
              <BubbleContent className="select-text">{run.prompt}</BubbleContent>
            </Bubble>
          </MessageContent>
        </Message>
      )}

      {run.items.map((item, index) => {
        switch (item.kind) {
          case "text": {
            const displayText = index === lastTextIndex && parsed ? parsed.body : item.text
            if (!displayText.trim()) return null
            // Discord-style attribution: the Coordinator's name heads each
            // block of prose, re-shown after any interleaved activity.
            const previous = index > 0 ? run.items[index - 1] : null
            const showHeader = previous?.kind !== "text"
            // Ghost bubble keeps long-form markdown aligned with the column
            // at full width instead of a cramped framed bubble.
            return (
              <Message key={item.id} align="start">
                <MessageContent>
                  {showHeader && (
                    <div className="mb-0.5 flex items-center gap-1.5">
                      <PersonaAvatar personaId="coordinator" size="sm" />
                      {/* Monochrome by design: identity lives in the avatar,
                          the name carries hierarchy through weight alone. */}
                      <span className="text-[11px] font-medium text-foreground">
                        {t(AGENT_PERSONAS.coordinator.nameKey)}
                      </span>
                    </div>
                  )}
                  <Bubble variant="ghost">
                    <BubbleContent className="select-text">
                      <ChatMarkdown content={displayText} />
                    </BubbleContent>
                  </Bubble>
                </MessageContent>
              </Message>
            )
          }
          case "tool":
            return <ToolTimelineItem key={item.id} item={item} card={renderToolCard?.(item)} />
          case "proposal":
            return renderProposal ? (
              <div key={item.id}>{renderProposal(item.proposal)}</div>
            ) : null
          case "aquifer":
            return renderAquiferProposal ? (
              <div key={item.id}>{renderAquiferProposal(item.proposal)}</div>
            ) : null
          case "code":
            return <CodeActivityBlock key={item.id} item={item} />
          case "changeset":
            return <ChangesetCard key={item.id} item={item} onApplied={onChangesetApplied} />
          case "memory-proposed":
            return <MemoryProposalNotice key={item.id} item={item} onReviewMemory={onReviewMemory} />
          case "brief-proposed":
            return <BriefProposalNotice key={item.id} item={item} onReviewMemory={onReviewMemory} />
        }
      })}

      {onChooseFile && fileCandidates.length > 0 && (
        <FileCandidateButtons
          candidates={fileCandidates}
          enabled={fileChoiceEnabled && run.status !== "running"}
          onChoose={onChooseFile}
        />
      )}
      {suggestions.length > 0 && (
        // Quiet outline chips, monochrome by design — the model's own "what
        // now?" answers, one tap from becoming the next message.
        <div
          role="group"
          aria-label={t("agent.run.suggestionsAriaLabel")}
          className="flex flex-wrap items-center gap-1.5 ps-1"
        >
          {suggestions.map((text) => (
            <button
              key={text}
              type="button"
              onClick={() => onSuggestionSend?.(text)}
              className="rounded-full border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
            >
              {text}
            </button>
          ))}
        </div>
      )}

      {run.status === "running" && (
        <Marker role="status">
          <MarkerIcon>
            <Spinner />
          </MarkerIcon>
          <MarkerContent>
            {run.progress ? formatProgress(run.progress) : t("agent.run.working")}
          </MarkerContent>
        </Marker>
      )}

      {run.status === "error" && (
        <Marker role="alert" className="text-destructive">
          <MarkerIcon>
            <AlertTriangle />
          </MarkerIcon>
          {/* AQU-891: a failed run reports the provider's message verbatim.
              Categorize it so the marker reads as a sentence, and keep the raw
              text one click away (copyable) instead of inline. */}
          <MarkerContent>
            <InlineAiError
              message={run.errorMessage || t("agent.run.failedFallback")}
              announce={false}
              className="text-inherit"
            />
          </MarkerContent>
        </Marker>
      )}

      {/* AQU-2313: a run stopped on a SPEND limit is explained by the budget
          alert below, which names that limit. Showing this marker as well told
          the customer the run "hit its step/token cap" in the same breath as a
          credit figure — two different limits, at most one of which applied. */}
      {run.status === "capped" && !run.budget?.exhausted && (
        <Marker role="status" className="text-amber-700 dark:text-amber-400">
          <MarkerIcon>
            <AlertTriangle />
          </MarkerIcon>
          <MarkerContent>{t("agent.run.capped")}</MarkerContent>
        </Marker>
      )}

      {/* Under-cap usage lives in the composer's AgentUsageRing; only the
          "run stopped" alert stays inline, since it explains this run. */}
      {run.budget?.exhausted && <BudgetMeter budget={run.budget} />}
    </div>
  )
}
