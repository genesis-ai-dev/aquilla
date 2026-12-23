import { defineNamespace, plural } from "./types"

/**
 * Translation-agent surfaces: workbench, working set, memory/brief, proposals
 * and the changeset approval gate.
 *
 * Registered ahead of its strings so the six parallel keying agents never
 * contend on `messages/en.ts` / `namespaces/index.ts` — see
 * `docs/swarm/I18N-COVERAGE-ORCHESTRATION.md`. A registered-but-empty namespace
 * is invisible to `CATALOG_CONTEXT` (its name is derived from its first key's
 * prefix), so this compiles and lints clean while empty.
 *
 * Declares no screenshot surface of its own: the workbench and the approval
 * gate render over the `editor-table` surface that `editor` declares.
 *
 * Wording discipline: the agent never applies a write on its own — every
 * agent-authored change lands as a PROPOSAL (a staged changeset, a staged
 * cell draft, a staged memory/brief edit) that sits behind a human
 * approve/reject click. Every key here that names that state keeps the verb
 * unambiguous: "staged"/"proposed"/"prepared" for the pending state,
 * "approved"/"accepted"/"applied"/"committed" only once a human has acted.
 * Never soften that line in translation — a locale that blurs "proposed" and
 * "applied" hides the approval gate from the very person it protects.
 */
export const agent = defineNamespace({
  keys: {
    // ── Dock panel + dock chat view (AgentDockPanel, AgentDockView) ────────
    "agent.dock.title": "AI agent",
    "agent.dock.openInEditorTooltip": "Open in editor tab",
    "agent.dock.openInEditorAriaLabel": "Open agent in editor tab",
    "agent.dock.openInEditorNotice": "The agent is open in an editor tab.",
    "agent.dock.signInNotice": "Sign in to use the agent.",
    "agent.dock.composerPlaceholder": "Ask the agent… (/draft, /check, /find, /status)",
    "agent.dock.attachFileAriaLabel": "Attach file",
    "agent.dock.attachFileTitle": "Attach a file for the agent",
    "agent.dock.removeAttachmentAriaLabel": "Remove {fileName}",
    "agent.dock.copyChat": "Copy chat",
    "agent.dock.copiedChat": "Copied",

    // ── Rename-suggestions banner (SuggestionBanner) — unrelated feature
    //    (Bible-book / episode file naming), keyed here because this agent
    //    owns the file. ──────────────────────────────────────────────────
    "agent.rename.bannerSuffix": "— apply friendly names?",
    "agent.rename.review": "Review",
    "agent.rename.applyAll": "Apply all",

    // ── First-run empty state (AgentEmptyState) ─────────────────────────
    "agent.emptyState.dismissedNotice":
      "Ask the agent to draft, check, or explain — it proposes changes you review and apply.",
    "agent.emptyState.userGuideLink": "User guide",
    "agent.emptyState.intro":
      "The agent works inside this project — it can search, draft, and check. Every change arrives as a proposal {you} review and apply.",
    "agent.emptyState.introYou": "you",
    "agent.emptyState.tryAsking": "Try asking",
    "agent.emptyState.promptHint":
      "Tapping an example fills the message box — nothing is sent until you press Enter.",
    "agent.emptyState.meetTeam": "Meet the team",
    "agent.emptyState.shortcuts": "Shortcuts",
    "agent.emptyState.dismiss": "Don't show this again",

    // ── Run timeline (AgentRunView) ─────────────────────────────────────
    "agent.run.suggestionsAriaLabel": "Suggested next steps",
    "agent.run.stepRunning": "Step running",
    "agent.run.stepSucceeded": "Step succeeded",
    "agent.run.stepFailed": "Step failed",
    // ── AQU-2740: copy that was hard-coded in English at the call site ──
    "agent.run.failedFallback": "Agent run failed.",
    "agent.run.chooseFile": "Choose a file:",
    "agent.run.useFileMessage": "Use \"{name}\"",
    "agent.run.capped": "Run hit its step/token cap — results may be partial.",
    "agent.run.tokenUsage": "{promptTokens} prompt + {completionTokens} completion tokens",

    // ── Run timeline tool-chip labels (AgentRunView's TOOL_LABEL) ────────
    "agent.run.tool.sql": "SQL",
    "agent.run.tool.stage": "stage",
    "agent.run.tool.docs": "docs",
    "agent.run.tool.bibleReference": "Bible reference",
    "agent.run.tool.read": "read",
    "agent.run.tool.examples": "examples",
    "agent.run.tool.search": "search",
    "agent.run.tool.draft": "draft",

    // ── Run timeline plain-language activity lines (AgentRunView) ────────
    //    One sentence per tool kind, written for a translator, not an
    //    engineer. Raw command text (SQL in particular) must never appear in
    //    the collapsed line — it stays behind the expand.
    "agent.run.friendly.sql": "Checked the project records",
    "agent.run.friendly.emit": "Staged drafts for review",
    "agent.run.friendly.docs": "Consulted the project documents",
    "agent.run.friendly.aquifer": "Looked up Bible data",
    "agent.run.friendly.read": "Read the passage",
    "agent.run.friendly.examples": "Gathered translation examples",
    "agent.run.friendly.search": "Searched the project",
    "agent.run.friendly.draft": "Drafted a translation",

    // ── Agent team personas (personas.ts — social-workspace design) ──────
    "agent.persona.drafter.name": "Drafter",
    "agent.persona.drafter.tagline": "Reads each passage in context and writes the first draft.",
    "agent.persona.reviewer.name": "Reviewer",
    "agent.persona.reviewer.tagline": "Checks every draft for meaning, restraint, and naturalness.",
    "agent.persona.coordinator.name": "Coordinator",
    "agent.persona.coordinator.tagline": "Plans the work and brings finished drafts to you for review.",

    // ── Agent cards (AgentCard — what each teammate can do / reads / writes) ──
    // The transparency layer: clicking a persona avatar opens this card, so the
    // machinery behind a teammate is one click away instead of hidden. The
    // writes lines carry the approval gate — keep "staged"/"proposal" for the
    // pending state and never let a locale imply the change is already live.
    "agent.card.triggerAriaLabel": "About {name}",
    "agent.card.toolsTitle": "What it can do",
    "agent.card.readsTitle": "What it reads",
    "agent.card.writesTitle": "What it can change",

    "agent.card.tool.read.label": "Read the passage",
    "agent.card.tool.read.description":
      "Pulls the source and the current translation for a range, aligned line by line.",
    "agent.card.tool.examples.label": "Gather examples",
    "agent.card.tool.examples.description":
      "Collects already-validated translations from this project to work from.",
    "agent.card.tool.search.label": "Search the project",
    "agent.card.tool.search.description":
      "Looks across source text, translations, comments, and terms.",
    "agent.card.tool.draft.label": "Draft a translation",
    "agent.card.tool.draft.description":
      "Runs the drafting pipeline and stages what it writes for your review.",
    "agent.card.tool.docs.label": "Consult the project documents",
    "agent.card.tool.docs.description":
      "Reads the project's own reference documents and translation guidance.",
    "agent.card.tool.aquifer.label": "Look up Bible data",
    "agent.card.tool.aquifer.description":
      "Fetches outside reference material such as notes and dictionaries.",
    "agent.card.tool.sql.label": "Check the project records",
    "agent.card.tool.sql.description":
      "Reads project records in read-only mode — it cannot change anything.",
    "agent.card.tool.emit.label": "Stage changes for review",
    "agent.card.tool.emit.description":
      "Prepares edits as a proposal; staging is not the same as applying.",
    "agent.card.tool.verifyForce.label": "Force check",
    "agent.card.tool.verifyForce.description":
      "Asks whether the draft carries the same weight and intent as the source.",
    "agent.card.tool.verifyAmbiguity.label": "Ambiguity check",
    "agent.card.tool.verifyAmbiguity.description":
      "Asks whether the draft settles a question the source leaves open.",
    "agent.card.tool.verifyNaturalness.label": "Naturalness check",
    "agent.card.tool.verifyNaturalness.description":
      "Asks whether the draft reads like the target language rather than a translation.",
    "agent.card.tool.lintRules.label": "Project rules check",
    "agent.card.tool.lintRules.description":
      "Runs this project's own rules over every draft before it is staged.",

    "agent.card.read.instructions.label": "Project instructions",
    "agent.card.read.instructions.description":
      "How the team wants this project translated — the text every AI draft follows.",
    "agent.card.read.termbase.label": "Terminology",
    "agent.card.read.termbase.description": "The agreed renderings for this project's key terms.",
    "agent.card.read.livingMemory.label": "Living memory",
    "agent.card.read.livingMemory.description":
      "Notes and decisions the team has built up on this project.",
    "agent.card.read.rules.label": "Project rules",
    "agent.card.read.rules.description": "The quality rules every draft is checked against.",

    "agent.card.writes.drafter":
      "Its drafts are staged as proposals — nothing reaches the translation until you approve it.",
    "agent.card.writes.reviewer":
      "It records check results on staged drafts and approves nothing itself — the decision stays yours.",
    "agent.card.writes.coordinator":
      "Everything it stages waits as a proposal for you to approve or reject; it applies nothing on its own.",

    // ── Team threads view (TeamThreadsView) ──────────────────────────────
    "agent.team.tab": "Team",
    "agent.team.rosterTitle": "Your translation team",
    "agent.team.needsYou": "Needs your expertise",
    "agent.team.loading": "Loading the team's activity…",
    "agent.team.loadFailed": "Couldn't load the team's activity.",
    "agent.team.retry": "Retry",
    "agent.team.emptyTitle": "The team posts its work here",
    "agent.team.emptyBody":
      "When Autopilot runs, each file becomes a thread where the team narrates its work — what it read, what it drafted, and what is waiting for you.",
    "agent.team.emptyHint": "Start Autopilot from the Autopilot button in the editor to see the team at work.",
    "agent.team.threadEmpty": "No detailed activity was recorded for this run.",
    "agent.team.showActivityUpdates": plural({
      one: "Show {count} activity update",
      other: "Show {count} activity updates",
    }),
    "agent.team.hideActivityUpdates": plural({
      one: "Hide {count} activity update",
      other: "Hide {count} activity updates",
    }),
    "agent.team.reviewDrafts": "Review drafts",
    "agent.team.unnamedThread": "Autopilot run",
    // v2.1 typical-chat layout: conversations list + active conversation.
    "agent.team.teamChat": "Team chat",
    "agent.team.teamChatPreviewEmpty": "Message the team to get started.",
    "agent.team.viewUpdates": "View updates",
    "agent.team.answerQuestion": "Answer",
    "agent.team.draftsReady": plural({
      one: "{count} draft ready for your review",
      other: "{count} drafts ready for your review",
    }),
    "agent.team.questionsWaiting": plural({
      one: "{count} question needs your expertise",
      other: "{count} questions need your expertise",
    }),
    "agent.team.viewQuestions": "View questions",
    // v2.2 three-column layout: dock threads list + step inspector + re-open.
    // (The v2.1 focus toggle went away — collapsing the dock plays that role.)
    "agent.team.newConversation": "New conversation",
    "agent.team.composer.reopenPlaceholder":
      "Message to start new work on this file — your note guides the fresh run.",
    "agent.team.inspector.title": "Step detail",
    "agent.team.inspector.close": "Close step detail",
    "agent.team.inspector.note": "Situation note",
    "agent.team.inspector.reasons": "Why",
    "agent.team.inspector.details": "Details",
    "agent.team.inspector.noDetails": "This step recorded no further detail.",
    "agent.team.inspector.outputs": "What this step produced",
    "agent.team.inspector.construal": "Scene reading",
    "agent.team.inspector.modelCalls": "Model calls",
    "agent.team.inspector.tracesLoading": "Loading model calls…",
    "agent.team.inspector.tracesError": "Couldn't load model calls.",
    "agent.team.inspector.tracesEmpty":
      "No model calls recorded for this step. Calls are kept for 30 days, and runs from before tracing started have none.",
    "agent.team.inspector.tracesTruncated": "Showing the first 50 calls.",
    "agent.team.inspector.traceClipped": "Long text was clipped to 32k characters.",
    "agent.team.step.viewDetails": "View details",
    "agent.team.step.hideDetails": "Hide details",
    "agent.team.step.viewDetailsAriaLabel": "View details: {step}",
    "agent.team.step.hideDetailsAriaLabel": "Hide details: {step}",
    "agent.team.spanFallback": "this passage",
    "agent.team.msg.started": "Starting on {span}.",
    "agent.team.msg.reading": "Reading the situation around {span}.",
    "agent.team.msg.drafting": "Drafting {span}.",
    "agent.team.msg.checking": "Checking the drafts for {span}.",
    "agent.team.msg.sceneReady": plural({
      one: "Wrote a situation note for {span} and kept {count} question open.",
      other: "Wrote a situation note for {span} and kept {count} questions open.",
    }),
    "agent.team.msg.sceneReadyUncounted": "Wrote a situation note for {span}.",
    "agent.team.msg.draftsStaged": plural({
      one: "Put {count} draft out for your review.",
      other: "Put {count} drafts out for your review.",
    }),
    "agent.team.msg.draftsStagedUncounted": "Put drafts out for your review.",
    "agent.team.msg.outcomeDone": "Finished {span}.",
    "agent.team.msg.outcomePartial": "Finished {span} — some cells still have no draft.",
    "agent.team.msg.outcomeFailed": "Hit a problem in {span} — this needs attention.",

    // ── One project channel (TeamChannel / spine / thread composer) ───────
    "agent.team.msg.dispatch": "Started work on {file}.",
    "agent.team.openThreadAriaLabel": "Open the thread for {title}",
    "agent.team.openQuestionAriaLabel": "Open this question",
    "agent.team.composer.channelPlaceholder": "Message the team…",
    "agent.team.composer.threadPlaceholder": "Message {persona}…",
    "agent.team.composer.finishedPlaceholder":
      "This work has finished — there is no one left in this thread to direct.",
    "agent.team.composer.scope": "{persona} · {scope}",
    "agent.team.composer.sendFailed": "Couldn't send that message. Try again.",
    "agent.team.inspector.resize": "Resize step detail",

    // ── Shared chat management (AgentChatOptions) ───────────────────────
    "agent.chatOptions.label": "Chat options",
    "agent.chatOptions.newChat": "New chat",
    "agent.chatOptions.newChatDescription":
      "Starts a fresh conversation. This one is saved — reopen it under Previous chats. A reopened chat shows the messages, not the proposal cards from the run that produced them.",
    "agent.chatOptions.previousHeading": "Previous chats",
    "agent.chatOptions.previousLoading": "Loading your chats…",
    "agent.chatOptions.previousFailed": "Couldn't load your chats.",
    "agent.chatOptions.previousEmpty": "No previous chats",
    "agent.chatOptions.untitledChat": "Untitled chat",
    "agent.chatOptions.openChat": "{title} — open now",

    // ── Floating AI mini-chat (AgentMiniChat, AQU-1651) ─────────────────
    // The frame around the SAME conversation the dock and the workbench show.
    // "Close" dismisses the window only — never say or imply it ends, clears
    // or deletes the thread, which stays on the server under Previous chats.
    "agent.miniChat.title": "Ask AI",
    "agent.miniChat.windowLabel": "AI mini-chat",
    "agent.miniChat.expand": "Open in full AI chat",
    "agent.miniChat.minimize": "Minimize chat",
    "agent.miniChat.restore": "Reopen AI chat",
    "agent.miniChat.close": "Close chat window",

    // ── NEW: v3 agent modes (autonomy dial + react loop + next passage) ───
    // The agent's autonomy is a dial, not an on/off: two independent loops
    // (initiative, react) plus a scope bound. Wording discipline for this
    // block — never imply the team applies anything by itself. Autonomy here
    // decides what the team STARTS working on; everything it produces is
    // still a staged proposal behind the same human approve/reject gate.
    "agent.mode.title": "Agent mode",
    "agent.mode.openLabel": "Agent mode: {mode}",
    "agent.mode.loading": "Loading agent mode…",
    "agent.mode.unavailable": "Agent mode is unavailable right now.",
    "agent.mode.saveFailed": "Couldn't save that. Your change was undone.",
    "agent.mode.forbidden": "Only a project lead can change the agent mode.",
    "agent.mode.presetsTitle": "Presets",
    "agent.mode.preset.fullAutopilot": "Autopilot",
    "agent.mode.preset.fullAutopilotDescription":
      "Takes on new passages by itself and responds when you edit.",
    "agent.mode.preset.reactOnly": "Reacting",
    "agent.mode.preset.reactOnlyDescription":
      "Waits for your edits, then follows up on what they imply elsewhere.",
    "agent.mode.preset.qaOnly": "QA only",
    "agent.mode.preset.qaOnlyDescription":
      "Responds to your edits by checking the work — it won't redraft.",
    "agent.mode.preset.draftOnly": "Draft only",
    "agent.mode.preset.draftOnlyDescription":
      "Keeps drafting ahead on its own and stays out of your edits.",
    "agent.mode.preset.off": "Manual",
    "agent.mode.preset.offDescription":
      "Nothing starts unless you start it. This is the default.",
    "agent.mode.preset.custom": "Custom",
    "agent.mode.preset.customDescription":
      "A combination of your own — see the switches below for what is on.",
    "agent.mode.initiative": "Initiative loop",
    "agent.mode.initiativeDescription": "The team may pick up new passages on its own.",
    "agent.mode.react": "React loop",
    "agent.mode.reactDescription":
      "The team watches the edits you save and follows up on them.",
    "agent.mode.scopeTitle": "What it may work on",
    "agent.mode.scope.full": "Everything",
    "agent.mode.scope.qa": "Checks only",
    "agent.mode.scope.draft": "Drafts only",
    "agent.mode.graphTitle": "What runs",
    "agent.mode.checkNow": "Check for updates now",
    "agent.mode.checking": "Checking…",
    "agent.mode.checkUnavailable":
      "This project's server can't check for updates yet.",
    "agent.mode.checkFailed": "Couldn't check for updates. Try again.",
    "agent.mode.checkStarted": plural({
      one: "Started {count} follow-up.",
      other: "Started {count} follow-ups.",
    }),
    "agent.mode.checkNothing": "Nothing new to follow up on.",
    "agent.mode.flagLabel": "Agent modes",
    "agent.mode.flagDescription":
      "Show the agent-mode dial in the team view, along with the next-passage button and manual update checks. The mode itself stays off until someone turns it on. Only on this device.",
    // Reaction conversations: a run the team started off the back of human
    // edits, rather than one a person asked for.
    "agent.team.reactionPreview": "Reacted to your changes — {preview}",
    "agent.team.reactionLabel": "Started in response to your changes",
    // "Next passage": one span, then a park, so the human reviews before more
    // work is spent.
    "agent.team.nextPassage": "Next passage",
    "agent.team.nextPassageStarting": "Starting…",
    "agent.team.nextPassageFailed": "Couldn't start the next passage.",
    // The editor pill's way into this run's conversation.
    "agent.team.openThread": "Open thread",

    // ── Full-screen workbench (AgentWorkbench) ──────────────────────────
    "agent.workbench.newSessionAriaLabel": "New session",
    "agent.workbench.minimizeTooltip": "Minimize to sidebar",
    "agent.workbench.closeAriaLabel": "Close workbench",
    "agent.workbench.tabsAriaLabel": "Agent workbench sections",
    "agent.workbench.sessionsTab": "Sessions",
    "agent.workbench.loadingMemory": "Loading memory…",
    "agent.workbench.queuedCount": plural({ one: "{count} queued", other: "{count} queued" }),

    // ── Bible Aquifer publish proposal (AquiferProposalCard) ────────────
    "agent.aquifer.discarded": "Discarded: {question}",
    "agent.aquifer.publishFailed": "Publish failed",
    "agent.aquifer.published": "Published",
    "agent.aquifer.publishing": "Publishing…",

    // ── Run cost-cap meter (BudgetMeter) ────────────────────────────────
    "agent.budget.exhausted":
      "Run stopped at this run's own spending limit of {capCredits} ({spentCredits} spent). " +
      "It limits one run, not your workspace's credit allowance — send a new message to continue.",
    "agent.budget.weeklyExhausted":
      "Run stopped: this workspace has used its weekly AI allowance. Work already staged is kept. " +
      "Usage resets weekly; see Billing.",
    "agent.budget.pctUsed": "{pct}% of the run budget used",

    // ── Staged changeset review (ChangesetCard, ChangeList, and the
    //    full-page /approve/:changesetId gate in ApproveChangeset) ──────
    "agent.approve": "Approve",
    "agent.reject": "Reject",
    "agent.accept": "Accept",
    "agent.changeset.approvedNotice": "Approved — the agent can now commit these changes.",
    "agent.changeset.viewFullDetails": "View full details",
    "agent.changeset.moreChanges": plural({
      one: "…and {count} more change.",
      other: "…and {count} more changes.",
    }),
    "agent.changeset.moreCellsPreview": "…and {count} more cells.",
    // AQU-1673: marks a proposal that came from an imported translation set
    // rather than from the model, so a reviewer knows a human wrote it.
    "agent.changeset.importedFrom": "Imported from {fileName}",
    "agent.changeset.approveAgentChanges": "Approve agent changes",
    "agent.changeset.signInNotice": "Sign in to review and approve this changeset.",
    "agent.changeset.approvedFull": "Approved — return to your agent; it can now commit.",
    // AQU-1673: shown instead of approvedFull when the approval also applied
    // the changes, because no agent was waiting to commit them.
    "agent.changeset.appliedFull": "Approved and applied — the changes are now in the file.",
    "agent.changeset.rejectedFull": "Rejected — the changeset was discarded.",
    "agent.changeset.loading": "Loading changeset…",
    "agent.changeset.backTo": "Back to {projectName}",
    "agent.changeset.notStagedNotice":
      "This changeset is {status} and can no longer be approved.",
    "agent.changeset.whatWillBeApplied": "What will be applied",
    "agent.changeset.noChangesSummarized": "No changes summarized.",
    "agent.changeset.settingsChanges": "Settings changes",
    "agent.changeset.membershipChanges": "Membership changes",
    "agent.changeset.memoryWrites": "Living Memory changes",
    "agent.changeset.changesHeading": "Changes ({count})",
    "agent.changeset.testimonyHeading": "Validations to endorse ({count})",
    "agent.changeset.warnings": "Warnings",
    "agent.changeset.digestLabel": "Digest:",
    // ── AQU-926 live review card (LiveChangesetCard): the card itself
    //    approves AND commits, then reports the execution receipt. The
    //    testimony gate reuses agent.validation.testimonyNotice; the per-item
    //    checkbox is named by its technical label (label wrap), untranslated. ──
    "agent.changeset.approveAndApply": "Approve & apply",
    "agent.changeset.receiptApplied": plural({
      one: "Applied {count} change.",
      other: "Applied {count} changes.",
    }),
    "agent.changeset.receiptStale": plural({
      one: "{count} was outdated and skipped.",
      other: "{count} were outdated and skipped.",
    }),

    // ── AQU-CMDREG-P1 review surface (docs/COMMAND-REGISTRY-P1.md §5).
    //    `superseded` is the one HEALTHY terminal status — the plan's outcome
    //    already exists because a person did the work by hand. It must never
    //    read like `stale` ("the plan no longer describes reality", a
    //    problem); a locale that blurs the two turns a good outcome into a
    //    warning. Routing likewise resolves nothing: an assigned changeset is
    //    still waiting on a human. ────────────────────────────────────────
    "agent.changeset.statusSuperseded": "Already done",
    "agent.changeset.supersededNotice":
      "Someone already made this change by hand, so there is nothing left to apply.",
    "agent.changeset.routedTo": "Routed to {user}",
    "agent.changeset.routedToNotice":
      "Routing only names who should look at it — it approves nothing. This changeset is still waiting on a person.",
    "agent.changeset.heldCount": plural({
      one: "{count} more held",
      other: "{count} more held",
    }),
    "agent.changeset.heldNotice":
      "Held changesets are still staged — they surface here once the ones above are dealt with.",

    // ── AQU-841 in-app approvals queue (ProjectApprovals). The point of the
    //    surface is that an external agent no longer has to hand back one
    //    approval URL per changeset: every plan it staged for this project is
    //    reviewable from one page. Wording keeps the approval gate visible —
    //    "pending"/"waiting" for the staged state, never "applied". ────────
    "agent.approvals.title": "Pending agent approvals",
    "agent.approvals.subtitle":
      "Plans agents staged in this project. Review them here instead of opening one approval link at a time.",
    "agent.approvals.signInNotice": "Sign in to review this project's pending approvals.",
    "agent.approvals.loading": "Loading pending approvals…",
    "agent.approvals.empty": "Nothing is waiting for approval.",
    "agent.approvals.refresh": "Refresh",
    "agent.approvals.approveAll": plural({
      one: "Approve {count} plan",
      other: "Approve {count} plans",
    }),
    "agent.approvals.approveAllResult": "Approved {approved} of {total}.",
    "agent.approvals.perItemBadge": "Needs per-item review",
    "agent.approvals.perItemNotice":
      "Plans that assert quality — validation and endorsement — are never approved in bulk. Open one to confirm it line by line.",
    "agent.approvals.openFullReview": "Open full review",
    "agent.approvals.queueLink": "Review all pending approvals",

    // ── Staged proposal rows (ProposalCard's KIND_META + destination badge) ──
    "agent.proposal.kind.edit": "Edit",
    "agent.proposal.kind.newSourceRow": "New source row",
    "agent.proposal.kind.newTargetRow": "New target row",
    "agent.proposal.kind.comment": "Comment",
    "agent.proposal.kind.validate": "Validate",
    "agent.proposal.landsInFile": "This change lands in {fileName}",

    // ── Sandboxed code activity (CodeActivityBlock) ─────────────────────
    "agent.code.runningAriaLabel": "Code running",
    "agent.code.noOutput": "(no output)",
    "agent.code.outputTruncated": "Output truncated — the sandbox caps stdout/stderr at 64KB each.",
    "agent.code.runningEllipsis": "Running…",

    // ── Memory: chat notices (MemoryProposalNotice), the Memory tab shell
    //    (AgentMemoryTab), the approved list (ApprovedMemoryList), and the
    //    proposed queue (ProposedMemoryList). ────────────────────────────
    "agent.memory.reviewInMemoryTab": "Review in Memory tab",
    "agent.memory.reviewed": "Reviewed",
    "agent.memory.proposedNotice": "Proposed memory {path} — {preview}",
    "agent.memory.briefProposedNotice": "Proposed brief update — {preview}",
    "agent.memory.signInNotice": "Sign in to view agent memory.",
    "agent.memory.scopeNote":
      "The agent's working notes, read in agent chat only. Approving a decision (decisions/…) also " +
      "adds it to the project instructions, which every AI draft reads.",
    "agent.memory.loading": "Loading agent memory…",
    "agent.memory.tabProposed": "Proposed",
    "agent.memory.tabApproved": "Approved",
    "agent.memory.supersedeTitle": "Replace the human-edited memory?",
    "agent.memory.supersedeBody":
      "Approving will replace the human-edited memory at {path}. The existing human-authored content will be archived.",
    "agent.memory.supersedeConfirm": "Replace it",
    "agent.memory.noneApproved": "No approved memories yet.",
    "agent.memory.protectedTooltip": "Protected: the agent cannot modify this; it can only ask.",
    "agent.memory.humanEditedBadge": "Human-edited",
    "agent.memory.contentAriaLabel": "Memory content",
    "agent.memory.rationaleLabel": "Rationale:",
    "agent.memory.requiresLeadNotice": "Requires project lead or higher to review",
    "agent.memory.editMemoryTitle": "Edit {path}",
    "agent.memory.noneProposed": "No proposed memories awaiting review.",
    "agent.memory.provenanceRun": "run {runId}",
    "agent.memory.provenanceSession": "session {sessionId}",
    "agent.memory.rejectConfirmTitle": "Reject this memory?",
    "agent.memory.rejectConfirmBody": "{path} will be marked rejected and dropped from the queue.",

    // ── Workbench receipt (ProposalReceipt) ─────────────────────────────
    "agent.receipt.draftsStaged": plural({
      one: "{count} draft staged",
      other: "{count} drafts staged",
    }),
    "agent.receipt.accepted": plural({ one: "{count} accepted", other: "{count} accepted" }),
    "agent.receipt.editedAccepted": plural({
      one: "{count} edited & accepted",
      other: "{count} edited & accepted",
    }),
    "agent.receipt.rejected": plural({ one: "{count} rejected", other: "{count} rejected" }),
    "agent.receipt.undone": plural({ one: "{count} undone", other: "{count} undone" }),
    "agent.receipt.toReview": plural({ one: "{count} to review", other: "{count} to review" }),
    "agent.receipt.checks": plural({ one: "{count} check", other: "{count} checks" }),
    "agent.receipt.reviewInWorkingSet": "Review in working set",
    "agent.receipt.undoTooltip":
      "Restore each applied cell to its pre-draft text (a new, audited edit — nothing is deleted)",
    "agent.receipt.undoApplied": "Undo applied",

    // ── Review editor (WorkingSetPanel) ──────────────────────────────────
    "agent.workingSet.emptyState":
      "The cells the agent reads and drafts appear here — source on the left, translation on the right, with staged drafts to accept or reject.",
    "agent.workingSet.emptyStateTargetOnly":
      "The agent’s staged drafts appear here for you to edit, accept, or reject.",
    "agent.workingSet.title": "Working set",
    "agent.workingSet.acceptRemaining": "Accept remaining ({count})",
    "agent.workingSet.keyboardHelp":
      "j/k move · Enter accept & next · type to edit · x reject · Shift+A accept remaining",
    "agent.workingSet.openLink": "open",
    "agent.workingSet.editingHelp": "Enter accept & next · Esc revert to draft · Shift+Enter new line",
    "agent.workingSet.draftDiscarded": "draft discarded — cell left untranslated",
    "agent.workingSet.inFileTooltip": "In {fileName}",
    "agent.workingSet.editDraftAriaLabel": "Edit draft for {ref}",
    "agent.workingSet.acceptDraftAriaLabel": "Accept draft for {ref}",
    "agent.workingSet.rejectDraftAriaLabel": "Reject draft for {ref}",
    "agent.workingSet.applyFailed": "Nothing was applied — these drafts are still waiting.",
    "agent.workingSet.applyFailedNoLane":
      "The drafts do not say which language they belong to. Open the language you are translating into and accept them again.",
    "agent.workingSet.applyFailedLanesLoading":
      "This project’s languages are still loading. Try again in a moment.",
    "agent.workingSet.applyFailedUnknown": "The change could not be saved.",
    "agent.workingSet.outcome.accepted": "✓ accepted",
    "agent.workingSet.outcome.edited": "✓ edited & accepted",
    "agent.workingSet.outcome.rejected": "rejected",
    "agent.workingSet.outcome.undone": "↩ undone",

    // ── Inline passage view (PassageCard) ────────────────────────────────
    "agent.passage.loadingChapterAriaLabel": "Loading chapter",
    "agent.passage.moreShowAll": "{count} more — show all",

    // ── Alternative wordings of one cell (AlternativesCard, AQU-2398). The
    //    translator compares several AI wordings of ONE line and picks one;
    //    the rest are thrown away unwritten. Wording must keep that
    //    throw-away plain, and must never suggest the line was validated —
    //    the chosen wording lands as an unreviewed AI draft. ──────────────
    "agent.alternatives.title": plural({
      one: "{count} wording to choose from",
      other: "{count} wordings to choose from",
    }),
    "agent.alternatives.pickOneNotice":
      "Pick one wording. It is written to the cell as an AI draft, and the rest are thrown away.",
    "agent.alternatives.currentText": "In the cell now",
    "agent.alternatives.option": "Option {number}",
    "agent.alternatives.use": "Use this",
    "agent.alternatives.useAriaLabel": "Use option {number}",
    "agent.alternatives.chosen": "Used",
    "agent.alternatives.notUsed": "Not used",
    "agent.alternatives.othersDiscarded": "The wordings you did not pick were thrown away.",
    "agent.alternatives.discardAll": "Keep none",
    "agent.alternatives.discarded": "No wording was used — all of them were thrown away.",

    // ── Validation queue (ValidationQueueCard) ───────────────────────────
    "agent.validation.preparedCount": plural({
      one: "{count} validation prepared",
      other: "{count} validations prepared",
    }),
    "agent.validation.confirmedCount": "{done}/{total} validated",
    "agent.validation.testimonyNotice":
      "Validation is your testimony — validate each line yourself. There is no validate-all.",
    "agent.validation.confirmAriaLabel": "Validate {ref}",
    "agent.validation.roleCannotValidate": "Your role can't validate in this project",
    "agent.validation.selfValidationBlocked":
      "Not applicable — this project doesn't allow validating your own edit",

    // ── Composer slash commands (slash-commands.ts, shown in AgentEmptyState's
    //    shortcuts list). The /draft, /check, /find, /status TOKENS themselves
    //    are typed literals the parser matches — never translated; only their
    //    descriptions below are. ────────────────────────────────────────────
    "agent.slashCommands.draftDescription": "Draft untranslated cells in a file or passage",
    "agent.slashCommands.checkDescription": "Review translated cells against their source",
    "agent.slashCommands.findDescription": "Search the project and summarize usage",
    "agent.slashCommands.statusDescription": "Progress summary for the open file",

    // ── Translation-brief interview (BriefBuilder, opened by "Help me write
    //    this" on Living Memory → Instructions) ──────────────────────────
    "agent.brief.helpMeWrite": "Help me write this",
    "agent.brief.notesPrompt": "Anything else the AI should know?",
    "agent.brief.notesStepLabel": "Other notes",
    "agent.brief.sectionsNavAriaLabel": "Brief sections",
    "agent.brief.saveDraft": "Save draft",
    "agent.brief.pasteToPrefill": "Optional: paste an existing brief to pre-fill",
    "agent.brief.pastePlaceholder": "Paste notes or an existing brief…",
    "agent.brief.prefillFromText": "Pre-fill from text",

    // ── Interview field schema (src/lib/brief/schema.ts's BRIEF_FIELDS) —
    //    field labels + helper text rendered by BriefBuilder, one interview
    //    step per field, and also read (via t() at call time, never at module
    //    scope) into the L2 markdown assembly and the brief-generator LLM
    //    prompts that name each field. ────────────────────────────────────
    "agent.brief.field.purpose.label": "Purpose / skopos",
    "agent.brief.field.purpose.helperText":
      "Why this translation exists and its intended function(s): e.g. evangelistic, liturgical, study, devotional, first Scripture in this language, or a revision.",
    "agent.brief.field.audience.label": "Audience / addressees",
    "agent.brief.field.audience.helperText":
      "Who will use it — age range, literacy level, churched vs. unchurched, and whether they are bilingual with a language of wider communication.",
    "agent.brief.field.useAndMedium.label": "Intended use & medium",
    "agent.brief.field.useAndMedium.helperText":
      "How it will be encountered: read aloud, personal study, liturgy, audio/oral, print, or app. The medium shapes sentence length and naturalness.",
    "agent.brief.field.motiveSponsor.label": "Motive & sponsor",
    "agent.brief.field.motiveSponsor.helperText":
      "Who commissioned the work and the denominational or institutional context behind it. Records the brief's 'motive' in skopos terms.",
    "agent.brief.field.sourceTexts.label": "Source & base texts",
    "agent.brief.field.sourceTexts.helperText":
      "The original-language editions and any front/model translations the team works from.",
    "agent.brief.field.targetVariety.label": "Target language & variety",
    "agent.brief.field.targetVariety.helperText":
      "The specific dialect/variety and any orthography decisions (spelling system, script, punctuation conventions).",
    "agent.brief.field.registerNaturalness.label": "Register & naturalness",
    "agent.brief.field.registerNaturalness.helperText":
      "Formal vs. informal register, and how strongly the team prefers natural target-language phrasing over concordance with the source.",
    "agent.brief.field.literalness.label": "Level of literalness",
    "agent.brief.field.literalness.helperText":
      "Where the translation sits on the formal ↔ functional equivalence spectrum, and when adaptation is acceptable.",
    "agent.brief.field.keyTerms.label": "Key terms & theological tradition",
    "agent.brief.field.keyTerms.helperText":
      "Key-term strategy, denominational constraints, and whether to transliterate or use indigenous terms for difficult concepts.",
    "agent.brief.field.constraints.label": "Constraints & sensitivities",
    "agent.brief.field.constraints.helperText":
      "Cultural, political, or religious taboos and any renderings that must be avoided.",
    "agent.brief.field.qualityBar.label": "Quality bar",
    "agent.brief.field.qualityBar.helperText":
      "What 'good' and 'done' mean for this project — the standard a draft must meet before it is acceptable.",
    "agent.pr.tabs.filesChanged": "Files changed",
    "agent.pr.tabs.checks": "Checks",
    "agent.pr.stats.drafts": plural({
      one: "{count} draft",
      other: "{count} drafts",
    }),
    "agent.pr.stats.flagged": plural({
      one: "{count} with findings",
      other: "{count} with findings",
    }),
    "agent.pr.stats.needsYou": plural({
      one: "{count} needs you",
      other: "{count} need you",
    }),
    "agent.pr.passageSummary": plural({
      one: "{span} · {count} draft · no issues",
      other: "{span} · {count} drafts · no issues",
    }),
    "agent.pr.review": plural({
      one: "Reviewed {span}: {count} finding",
      other: "Reviewed {span}: {count} findings",
    }),
    "agent.pr.reviewNeedsYou": plural({
      one: "{count} needs you",
      other: "{count} need you",
    }),
    "agent.pr.viewChecks": "View checks",
    "agent.pr.checks.needsYou": "Needs you",
    "agent.pr.checks.advisory": "Advisory",
    "agent.pr.checks.empty": "No findings. Every pending draft passed its checks cleanly.",
    "agent.pr.checks.loading": "Loading checks…",
    "agent.pr.checks.open": "Open {ref} in Files changed",
    "agent.finding.dissent.force": "Meaning check disagreed",
    "agent.finding.dissent.naturalness": "Naturalness check disagreed",
    "agent.finding.dissent.other": "A check disagreed",
    "agent.finding.lint": "Project rule: {rule}",
    "agent.finding.unsupported": "Wording not found in the sources",
    "agent.finding.redrafted": "Redrafted after review",
    // AQU-1690: Bible data findings on autopilot drafts.
    "agent.finding.bible": "Bible data: {check}",
    "agent.finding.bibleUnknown": "Bible data check {code}",
    "agent.finding.bibleCheck.speaker": "Speaker named",
    "agent.finding.bibleCheck.negation": "Negation kept",
    "agent.finding.bibleCheck.youNumber": "Singular or plural “you”",
    // AQU-1701: the participant questions and the Translation Questions (C1).
    "agent.finding.bibleCheck.referent": "Clear who is meant",
    "agent.finding.bibleCheck.introduced": "Participant introduced",
    "agent.finding.bibleCheck.comprehension": "Comprehension",
    "agent.finding.bibleCheck.comprehensionEvidence": "Comprehension: the translation may not say that “{answer}”",
    "agent.finding.bibleCheck.comprehensionQuestion": "Translation Question ({refs}): {question}",
    "agent.finding.bibleCheck.comprehensionMore": plural({
      one: "{count} more Translation Question here may not be answered either",
      other: "{count} more Translation Questions here may not be answered either",
    }),
    "agent.finding.needsYou": "Needs you",
    "agent.finding.advisory": "Advisory",
    // AQU-3025: SuggestionBanner.tsx, one sentence instead of counts plus a tail.
    "agent.rename.bibleBooks": plural({ one: "{count} Bible book", other: "{count} Bible books" }),
    "agent.rename.episodes": plural({ one: "{count} episode", other: "{count} episodes" }),
    "agent.rename.numberedFiles": plural({ one: "{count} numbered file", other: "{count} numbered files" }),
    "agent.rename.banner": "{items} — apply friendly names?",
    // AQU-3025
    "agent.headline.targetEdit": plural({ one: "Change {count} translation", other: "Change {count} translations" }, "count"),
    "agent.headline.translationsAdded": plural({ one: "Add {count} translation", other: "Add {count} translations" }, "count"),
    "agent.headline.sourceCreate": plural({ one: "Add {count} source row", other: "Add {count} source rows" }, "count"),
    "agent.headline.targetCreate": plural({ one: "Add {count} target row", other: "Add {count} target rows" }, "count"),
    "agent.headline.variantsAdded": plural({ one: "Add {count} target variant", other: "Add {count} target variants" }, "count"),
    "agent.headline.mediaLinked": plural({ one: "Link audio to {count} line", other: "Link audio to {count} lines" }, "count"),
    "agent.headline.filesCreated": plural({ one: "Create {count} file", other: "Create {count} files" }, "count"),
    "agent.headline.settingsChanged": plural({ one: "Change {count} project setting", other: "Change {count} project settings" }, "count"),
    "agent.headline.commentCreate": plural({ one: "Add {count} comment", other: "Add {count} comments" }, "count"),
    "agent.headline.validate": plural({ one: "Mark {count} translation as validated — recorded under your name", other: "Mark {count} translations as validated — recorded under your name" }, "count"),
    "agent.headline.commentEdit": plural({ one: "Edit {count} comment", other: "Edit {count} comments" }, "count"),
    "agent.headline.commentDelete": plural({ one: "Delete {count} comment", other: "Delete {count} comments" }, "count"),
    "agent.headline.commentResolve": plural({ one: "Resolve or reopen {count} comment thread", other: "Resolve or reopen {count} comment threads" }, "count"),
    "agent.headline.cellWaive": plural({ one: "Waive a quality rule on {count} line", other: "Waive a quality rule on {count} lines" }, "count"),
    "agent.headline.cellUnwaive": plural({ one: "Restore a waived quality rule on {count} line", other: "Restore a waived quality rule on {count} lines" }, "count"),
    "agent.headline.cellUnvalidate": plural({ one: "Remove validation from {count} translation", other: "Remove validation from {count} translations" }, "count"),
    "agent.headline.backtranslationSet": plural({ one: "Save a back-translation for {count} line", other: "Save a back-translation for {count} lines" }, "count"),
    "agent.headline.targetRepin": plural({ one: "Clear the \"source changed\" flag on {count} line", other: "Clear the \"source changed\" flag on {count} lines" }, "count"),
    "agent.headline.fileRename": plural({ one: "Rename {count} file", other: "Rename {count} files" }, "count"),
    "agent.headline.fileDelete": plural({ one: "Move {count} file to the trash", other: "Move {count} files to the trash" }, "count"),
    "agent.headline.fileRestore": plural({ one: "Restore {count} file from the trash", other: "Restore {count} files from the trash" }, "count"),
    "agent.headline.assignmentCreate": plural({ one: "Assign work to {count} team member", other: "Assign work to {count} team members" }, "count"),
    "agent.headline.assignmentReassign": plural({ one: "Reassign {count} assignment to someone else", other: "Reassign {count} assignments to someone else" }, "count"),
    "agent.headline.assignmentUnassign": plural({ one: "Remove {count} assignment", other: "Remove {count} assignments" }, "count"),
    "agent.headline.termCreate": plural({ one: "Add {count} glossary term", other: "Add {count} glossary terms" }, "count"),
    "agent.headline.termUpdate": plural({ one: "Edit {count} glossary term", other: "Edit {count} glossary terms" }, "count"),
    "agent.headline.termDelete": plural({ one: "Delete {count} glossary term", other: "Delete {count} glossary terms" }, "count"),
    "agent.headline.termApprove": plural({ one: "Approve {count} glossary term — enforced for everyone on the project", other: "Approve {count} glossary terms — enforced for everyone on the project" }, "count"),
    "agent.headline.termReject": plural({ one: "Reject {count} suggested glossary term", other: "Reject {count} suggested glossary terms" }, "count"),
    "agent.headline.other": plural({ one: "{count} other change", other: "{count} other changes" }, "count"),
    "agent.headline.refRange": "{first} – {last}",
    "agent.proposal.changeCount": plural({ one: "{count} change", other: "{count} changes" }, "count"),
    "agent.proposal.unsupportedKinds": "Contains event kinds this app can't apply yet",
    "agent.dock.attachFailed": "Could not attach that file. Try again.",
    "agent.dock.queuedMessages": plural({ one: "{count} message queued — sends when the current run finishes.", other: "{count} messages queued — send in order when the current run finishes." }, "count"),
    "agent.dock.sendFailed": "Could not send your message. Your draft has been kept; try again.",
    "agent.dock.composerLabel": "Ask the agent",
    "agent.dock.composerFallbackPlaceholder": "Ask the agent…",
    "agent.dock.draftRestoreFailed": "Could not restore this draft. New changes will be kept in this tab; keep it open until saving works.",
    "agent.dock.draftSaveFailed": "Could not save this draft on this device. It is kept in this tab; keep the tab open to avoid losing it.",
    "agent.dock.summarizeBook": "Summarize book",
    "agent.dock.summarizeChapter": "Summarize chapter",
    "agent.dock.summarizeChapterNoVerse": "Focus a verse to summarize its chapter",
    "agent.run.working": "Agent working…",
    "agent.emptyState.draftPrompt": "Draft the untranslated cells in this chapter",
    "agent.emptyState.consistencyPrompt": "Find places where a key term is translated inconsistently",
    "agent.aquifer.signInToPublish": "Sign in to publish",
    "agent.memory.saveFailed": "Failed to save.",
    "agent.memory.loadFailed": "Failed to load agent memory.",
    "agent.memory.reviewFailed": "Failed to review memory.",
    "agent.changeset.laneLabel": "language lane {lane}",
    "agent.changeset.importPreview": plural({ one: "Import {fileName} — {count} cell", other: "Import {fileName} — {count} cells" }, "count"),
    "agent.changeset.importPreviewTyped": plural({ one: "Import {fileName} ({fileType}) — {count} cell", other: "Import {fileName} ({fileType}) — {count} cells" }, "count"),
    "agent.changeset.statusApplying": "Applying",
    "agent.changeset.statusCommitted": "Committed",
    "agent.changeset.statusDiscarded": "Discarded",
    "agent.changeset.statusStale": "Stale",
    "agent.changeset.statusExpired": "Expired",
    "agent.changeset.statusApproved": "Approved",
    "agent.changeset.statusPending": "Pending review",
  },
  context: {
    _context: {
      description:
        "The in-app translation agent: its workbench panel, the working set of files " +
        "it may touch, its memory/brief editor, the proposal receipts it returns, and " +
        "the changeset approval screen where a human accepts or rejects the agent's " +
        "staged writes. Nothing here is applied without that human approval, so the " +
        "wording must keep the distinction between a PROPOSED change and an APPLIED " +
        "one unmistakable in translation.",
      screenshot: "editor-table",
    },
    keys: {
      "agent.run.failedFallback": {
        description:
          "Shown in a red alert under an AI agent run that failed when the provider gave no error message of its own. When it does give one, that message is shown instead.",
      },
      "agent.dock.openInEditorAriaLabel": {
        description:
          "Accessible name (and tooltip) for the icon button that opens the agent's " +
          "current session as a full editor tab (the workbench), from the compact dock " +
          "panel header.",
      },
      "agent.dock.composerPlaceholder": {
        description:
          "Placeholder text in the agent chat composer. The four bracketed tokens " +
          "(/draft, /check, /find, /status) are literal slash-command names the user " +
          "can type — keep them in Latin script, untranslated, exactly as shown; only " +
          "translate the surrounding words.",
      },
      "agent.dock.attachFileAriaLabel": {
        description:
          "Accessible name for the paperclip icon button that opens a file picker to " +
          "attach a file to the next agent prompt.",
      },
      "agent.dock.attachFileTitle": {
        description:
          "Native `title` attribute (browser tooltip) on the same attach-file button as " +
          "agent.dock.attachFileAriaLabel — a fuller sentence than the aria-label, shown " +
          "on hover only.",
      },
      "agent.dock.removeAttachmentAriaLabel": {
        description:
          "Accessible name for the small 'x' icon button that removes one pending " +
          "file attachment chip from the composer before sending, naming the file " +
          "being removed.",
        placeholders: { fileName: "Display name of the attached file being removed." },
      },
      "agent.dock.copyChat": {
        description:
          "Tooltip and accessible name for the small icon button at the top-right of the " +
          "agent conversation that copies the whole conversation (the user's messages and " +
          "the agent's replies) to the clipboard as plain text.",
      },
      "agent.dock.copiedChat": {
        description:
          "Brief confirmation shown in the same tooltip/accessible name for about a second " +
          "after agent.dock.copyChat succeeds: the conversation is now on the clipboard.",
      },
      "agent.rename.bannerSuffix": {
        description:
          "Trailing clause appended after a locally-built, already-pluralized count " +
          "phrase ('3 Bible books, 2 episodes') in the file-rename-suggestion banner, " +
          "forming one sentence: '<counts> — apply friendly names?'. Translate this " +
          "fragment as a question continuing that sentence; the counts phrase itself is " +
          "assembled in code and is not part of this key.",
      },
      "agent.emptyState.userGuideLink": {
        description:
          "Link text to the agent's help-center article, shown both in the collapsed " +
          "(dismissed) empty state and the full first-run guide.",
      },
      "agent.emptyState.intro": {
        description:
          "Opening sentence of the agent's first-run guide, explaining that every " +
          "change is a proposal the human reviews. The {you} placeholder is the word " +
          "'you', rendered in bold for emphasis — see agent.emptyState.introYou, which " +
          "supplies its translated text; position {you} wherever the sentence's second " +
          "person reference naturally falls in the target language.",
        placeholders: {
          you: "Renders agent.emptyState.introYou (the translated word for 'you') in bold. Not user data — a translatable pronoun kept as its own key so it can be styled separately.",
        },
      },
      "agent.emptyState.introYou": {
        description:
          "The emphasized second-person pronoun inside agent.emptyState.intro ('a " +
          "proposal YOU review and apply') — rendered in a bold span. Translate as the " +
          "pronoun that sentence needs in context, matching whatever form/register the " +
          "rest of the sentence uses.",
      },
      "agent.emptyState.dismiss": {
        description:
          "Button that permanently hides the first-run guide for this browser " +
          "(localStorage). Also the accessible name of that button.",
      },
      "agent.run.suggestionsAriaLabel": {
        description:
          "Accessible name for the row of one-tap suggestion buttons under the " +
          "agent's final reply — each button sends that suggested next step as " +
          "the user's next message.",
      },
      "agent.run.stepRunning": {
        description:
          "Accessible name for the spinner shown beside an in-progress tool-call chip " +
          "in the run timeline (e.g. a SQL query or draft step still executing).",
      },
      "agent.run.stepSucceeded": {
        description:
          "Accessible name for the checkmark icon beside a tool-call chip that " +
          "completed without error.",
      },
      "agent.run.stepFailed": {
        description:
          "Accessible name for the X icon beside a tool-call chip that errored.",
      },
      "agent.run.chooseFile": {
        description:
          "Short label above a row of buttons, one per project file, shown when the " +
          "agent asks which file to work in. Ends with a colon because the buttons " +
          "follow it.",
      },
      "agent.run.useFileMessage": {
        description:
          "The message sent to the agent when the user clicks one of the file buttons. " +
          "It appears as the user's chat bubble and is what the agent reads. Keep the " +
          "straight double quotes around the file name.",
        placeholders: {
          name: "The exact file name the user clicked; never translate or alter it.",
        },
      },
      "agent.run.tokenUsage": {
        description:
          "Per-run usage line under the timeline, reporting prompt and completion token " +
          "counts. Both values are already locale-formatted numbers (thousands " +
          "separators applied) by the time they reach this string — keep both as plain " +
          "numeric text, and keep 'prompt' / 'completion tokens' as the two token " +
          "categories LLM billing conventionally distinguishes.",
        placeholders: {
          promptTokens: "Already locale-formatted count of prompt (input) tokens.",
          completionTokens: "Already locale-formatted count of completion (output) tokens.",
        },
      },
      "agent.workbench.newSessionAriaLabel": {
        description:
          "Tooltip and accessible name for the icon button that resets the workbench to " +
          "a fresh agent session, discarding the current conversation view (past runs " +
          "stay in history).",
      },
      "agent.workbench.closeAriaLabel": {
        description:
          "Accessible name for the icon button that minimizes the full-screen workbench " +
          "back to the sidebar dock panel. Its tooltip (agent.workbench.minimizeTooltip) " +
          "uses different wording ('Minimize to sidebar') for the same action — keep " +
          "both, translated independently; they do not need to match verbatim.",
      },
      "agent.workbench.tabsAriaLabel": {
        description:
          "Accessible landmark name (aria-label) for the tab list switching between the " +
          "workbench's Sessions and Memory tabs. Not visible text.",
      },
      "agent.workbench.queuedCount": {
        description:
          "Small counter beside the run header showing how many prompts are queued " +
          "behind the currently streaming run, waiting to send in order.",
        placeholders: { count: "Number of queued prompts." },
      },
      "agent.aquifer.discarded": {
        description:
          "Replaces a Bible Aquifer publish-proposal card once the reviewer discards " +
          "it, naming the question that was proposed for publication.",
        placeholders: { question: "The Aquifer question text the proposal would have answered." },
      },
      "agent.budget.exhausted": {
        description:
          "Alert shown once an agent run is stopped because it reached the spending " +
          "limit on ONE run (AQU-2313 — never the workspace's credit allowance, which " +
          "has its own message; an Enterprise workspace has no allowance at all yet " +
          "still has this per-run limit, so the sentence must not call it a credit cap). " +
          "Both values are already-formatted credit amounts including their unit " +
          "('500 cr') — do not add a second currency/unit word around them.",
        placeholders: {
          capCredits: "The spending limit for one run, already formatted with its unit (e.g. '500 cr').",
          spentCredits: "Credits spent when the run stopped, already formatted with its unit.",
        },
      },
      "agent.budget.pctUsed": {
        description:
          "Compact meter line under an agent run stating how much of the run's " +
          "credit budget has been spent, as a percentage only (no raw credit " +
          "amounts — review decision 2026-08-31).",
        placeholders: {
          pct: "Whole-number percent spent, pre-formatted; may be the literal '<1' when spend is under one percent.",
        },
      },
      "agent.changeset.moreChanges": {
        description:
          "Truncation notice under a sampled list of per-cell changes in a staged " +
          "changeset, stating how many further changes exist beyond the ones shown.",
        placeholders: { count: "How many additional changes are not shown; also selects the plural form." },
      },
      "agent.changeset.appliedFull": {
        description:
          "AQU-1673: confirmation on the /approve/:changesetId page when the " +
          "approval ALSO committed the plan, which happens for a plan staged " +
          "from the app itself (e.g. \"Import as proposals\") where no agent is " +
          "waiting to commit it. Sibling of agent.changeset.approvedFull, which " +
          "tells the user to return to their agent — this one must not, because " +
          "there is no agent and the work is already done.",
      },
      "agent.changeset.importedFrom": {
        description:
          "Provenance line on a per-cell change in a staged changeset, naming the " +
          "file the proposed translation was imported from. Shown only for " +
          "proposals staged by \"Import as proposals\" — its presence is how a " +
          "reviewer tells an imported human translation from an AI draft.",
        placeholders: { fileName: "Name of the uploaded file the translation came from, shown verbatim." },
      },
      "agent.changeset.moreCellsPreview": {
        description:
          "Truncation notice under a sampled list of cells in a changeset's import " +
          "preview, stating how many further cells the import will create beyond the " +
          "sample shown. Always uses the plural noun in English regardless of the " +
          "count — match that convention rather than adding singular/plural agreement, " +
          "so the rendered English text does not change.",
        placeholders: { count: "How many additional cells are not shown in the sample." },
      },
      "agent.changeset.backTo": {
        description:
          "Link back to the project a changeset belongs to, shown after an approve or " +
          "reject action on the /approve/:changesetId page.",
        placeholders: { projectName: "The project's display name, or the literal word 'project' when no name is known." },
      },
      "agent.changeset.notStagedNotice": {
        description:
          "Notice on the approval page when a changeset is no longer in a state that " +
          "can be approved (it was already committed, discarded, or expired).",
        placeholders: {
          status: "Raw server status word (e.g. 'committed', 'discarded', 'stale', 'expired') — not translated, shown verbatim.",
        },
      },
      "agent.changeset.changesHeading": {
        description:
          "Heading over the sampled per-cell change list on the approval page, with " +
          "the total change count in parentheses.",
        placeholders: { count: "Total number of changes in the changeset (may exceed how many are listed below it)." },
      },
      "agent.changeset.testimonyHeading": {
        description:
          "Heading over the itemized list of staged cell validations on the approval " +
          "page (AQU-1184). Each row names the cell and shows its current text, so the " +
          "approver endorses specific translations rather than a bare count.",
        placeholders: { count: "Number of validation/unvalidation entries listed below it." },
      },
      "agent.changeset.receiptApplied": {
        description:
          "Execution receipt shown in the changeset review card after Approve & " +
          "apply commits server-side: how many staged changes were actually written.",
        placeholders: { count: "Number of changes the commit applied; also selects the plural form." },
      },
      "agent.changeset.receiptStale": {
        description:
          "Appended to the execution receipt when some staged changes were NOT " +
          "applied because the underlying cells changed after staging (stale pins). " +
          "Follows the 'Applied N changes.' sentence, so it refers back to changes.",
        placeholders: { count: "Number of staged changes skipped as stale; also selects the plural form." },
      },
      "agent.changeset.statusSuperseded": {
        description:
          "Status chip on a changeset the server closed as 'superseded': the plan's " +
          "intended result already existed, because a person made the change by hand " +
          "first. This is a GOOD outcome, not a failure — keep it clearly distinct " +
          "from the neighbouring 'Stale' chip, which means the plan no longer matches " +
          "reality and something is wrong. Short enough to sit in a row of badges.",
        maxLength: 20,
      },
      "agent.changeset.routedTo": {
        description:
          "Line on a staged changeset naming the person it has been routed to for " +
          "review. Routing is an expectation, not a decision: the changeset is still " +
          "waiting for a human to approve or reject it.",
        placeholders: {
          user: "The person chip for the assigned reviewer: their username, or the anonymous label when they have none. Not a raw user id.",
        },
      },
      "agent.changeset.heldCount": {
        description:
          "Count of further staged changesets the pending list is holding back rather " +
          "than listing: the list shows the highest-impact few and reports the rest as " +
          "a single line. Held changesets are still pending, not closed. English uses " +
          "the same wording for both plural forms; translate for whatever forms the " +
          "target language needs.",
        placeholders: { count: "How many additional staged changesets are held; also selects the plural form." },
      },
      "agent.approvals.approveAll": {
        description:
          "Primary button on the in-app approvals queue (AQU-841) that approves " +
          "every listed plan that may be bulk-approved, with how many that is. The " +
          "count excludes plans needing per-item review, so it can be smaller than " +
          "the number of rows on screen — never word it as 'all'.",
        placeholders: {
          count: "How many staged plans the button will approve; also selects the plural form.",
        },
      },
      "agent.approvals.approveAllResult": {
        description:
          "Result line after the approvals queue's bulk approve finishes, stating how " +
          "many of the attempted plans were approved. A shortfall means some failed — " +
          "the failing rows carry their own error, so keep this a plain tally.",
        placeholders: {
          approved: "How many plans the server accepted.",
          total: "How many plans were attempted.",
        },
      },
      "agent.proposal.landsInFile": {
        description:
          "Tooltip on the destination-file badge of one staged event row in a " +
          "proposal card (AQU-846), naming the file the change will land in when " +
          "applied.",
        placeholders: { fileName: "Display name of the destination file, e.g. 'Genesis.usfm'." },
      },
      "agent.code.runningAriaLabel": {
        description:
          "Accessible name for the spinner shown while a sandboxed code-execution step " +
          "is still running, before it has settled with a duration.",
      },
      "agent.memory.scopeNote": {
        description:
          "One line above the agent memory lists: memory entries are the agent's own notes and reach only " +
          "the agent chat, except that an approved decision entry (its path starts with 'decisions/', not " +
          "translated) is appended to the project instructions that every AI draft uses.",
      },
      "agent.memory.proposedNotice": {
        description:
          "Inline read-only chat notice for an agent-proposed memory entry, naming the " +
          "memory's file path and a short preview of its content. The {path} placeholder " +
          "renders in a monospaced span.",
        placeholders: {
          path: "The proposed memory's file path (e.g. 'observations/mrk.md'), rendered monospaced.",
          preview: "A short preview of the proposed memory's content.",
        },
      },
      "agent.memory.briefProposedNotice": {
        description:
          "Inline read-only chat notice for an agent-proposed project-brief update, " +
          "with a short preview of the proposed change.",
        placeholders: { preview: "A short preview of the proposed brief update's content." },
      },
      "agent.memory.supersedeBody": {
        description:
          "Body of the confirmation dialog shown when approving a memory would replace " +
          "one a human already edited by hand. The {path} placeholder renders in a " +
          "monospaced span.",
        placeholders: { path: "File path of the human-edited memory that would be replaced, rendered monospaced." },
      },
      "agent.memory.contentAriaLabel": {
        description: "Accessible name for the textarea editing an approved memory's raw content.",
      },
      "agent.memory.editMemoryTitle": {
        description:
          "Title of the dialog for editing one approved agent memory, naming the memory " +
          "by its file path. The English was previously glued together in JSX as the word " +
          "'Edit' followed by the path expression, which puts the verb before the object " +
          "in every locale; it is one string with a placeholder so the path can move.",
        placeholders: {
          path: "File path of the memory being edited, e.g. 'glossary/terms.md'. A literal path — never translate the substituted value.",
        },
      },
      "agent.memory.provenanceRun": {
        description:
          "Small badge on a proposed-memory card naming the agent run that produced " +
          "it — a short technical label, not a full sentence.",
        placeholders: { runId: "The run's id, shown verbatim (not translated)." },
      },
      "agent.memory.provenanceSession": {
        description:
          "Small badge on a proposed-memory card naming the agent session that " +
          "produced it — a short technical label, not a full sentence.",
        placeholders: { sessionId: "The session's id, shown verbatim (not translated)." },
      },
      "agent.memory.rejectConfirmBody": {
        description:
          "Body of the confirmation dialog before rejecting a proposed memory, naming " +
          "the memory's file path (rendered in a monospaced element) and stating the " +
          "consequence.",
        placeholders: { path: "The proposed memory's file path, rendered monospaced." },
      },
      "agent.receipt.draftsStaged": {
        description:
          "Headline of the workbench's compact receipt for a staged proposal, stating " +
          "how many drafts it staged.",
        placeholders: { count: "Number of drafted cell events in the proposal." },
      },
      "agent.receipt.accepted": {
        description:
          "Live counter badge on a proposal receipt: how many of its drafts have been " +
          "accepted as-is (no edits) so far.",
        placeholders: { count: "Number of drafts accepted unedited." },
      },
      "agent.receipt.editedAccepted": {
        description:
          "Live counter badge on a proposal receipt: how many of its drafts were " +
          "edited by the reviewer before being accepted.",
        placeholders: { count: "Number of drafts edited and then accepted." },
      },
      "agent.receipt.rejected": {
        description: "Live counter badge on a proposal receipt: how many drafts were rejected.",
        placeholders: { count: "Number of drafts rejected." },
      },
      "agent.receipt.undone": {
        description:
          "Live counter badge on a proposal receipt: how many previously-applied " +
          "drafts have since been undone (compensated back to their pre-run value).",
        placeholders: { count: "Number of drafts undone." },
      },
      "agent.receipt.toReview": {
        description:
          "Live counter badge on a proposal receipt: how many of its drafts are still " +
          "undecided, waiting for the reviewer.",
        placeholders: { count: "Number of drafts still awaiting a decision." },
      },
      "agent.receipt.checks": {
        description:
          "Live counter badge on a proposal receipt: how many rule-lint findings exist " +
          "across its still-undecided drafts.",
        placeholders: { count: "Number of rule-lint findings on undecided drafts." },
      },
      "agent.brief.sectionsNavAriaLabel": {
        description:
          "Accessible landmark name (aria-label) for the list of the translation " +
          "brief's sections down the left of the brief dialog. Each item jumps to " +
          "one section of the brief; the list itself has no visible heading, so a " +
          "screen-reader user only hears this string.",
      },
      "agent.workingSet.title": {
        description:
          "Heading of the workbench's review grid (the 'working set' of cells the " +
          "agent is touching), and also the accessible landmark name (aria-label) of " +
          "its container — the same word serves both roles.",
      },
      "agent.workingSet.emptyStateTargetOnly": {
        description:
          "Empty-state copy in the target-only working-set pane (when source text " +
          "already has its own workbench column).",
      },
      "agent.workingSet.acceptRemaining": {
        description:
          "Button that accepts every still-pending draft in the working set at once, " +
          "with the count of drafts it will accept.",
        placeholders: { count: "Number of pending drafts the button will accept." },
      },
      "agent.workingSet.keyboardHelp": {
        description:
          "Footer hint listing the working-set grid's keyboard shortcuts. 'j/k', " +
          "'Enter', 'x', and 'Shift+A' are literal key names — keep them untranslated, " +
          "in Latin script; translate only the words describing what each key does.",
      },
      "agent.workingSet.editingHelp": {
        description:
          "Footer hint shown while editing a single draft cell in place. 'Enter', " +
          "'Esc', and 'Shift+Enter' are literal key names — keep them untranslated, in " +
          "Latin script; translate only the words describing what each key does.",
      },
      "agent.workingSet.inFileTooltip": {
        description:
          "Tooltip on a working-set row's destination-file name (AQU-846), naming " +
          "the file the accepted draft will land in.",
        placeholders: { fileName: "Display name of the destination file." },
      },
      "agent.workingSet.applyFailed": {
        description:
          "Lead sentence of the error shown on the agent's draft-review screen when " +
          "accepting (or undoing) drafts failed: it states that NOTHING was written " +
          "and the drafts are still pending, so the person knows they can retry. One " +
          "of the reason strings below, or a raw error message, follows it in the " +
          "same sentence.",
      },
      "agent.workingSet.applyFailedNoLane": {
        description:
          "Reason appended to the apply-failure message when the drafts name no " +
          "target language and the project has several, so the app cannot tell which " +
          "language they belong to (AQU-2865). 'Language' here means one of the " +
          "project's translation languages, not the app's interface language.",
      },
      "agent.workingSet.applyFailedLanesLoading": {
        description:
          "Reason appended to the apply-failure message when the project's list of " +
          "translation languages has not finished loading, so the drafts cannot be " +
          "written yet. Retrying shortly works.",
      },
      "agent.workingSet.applyFailedUnknown": {
        description:
          "Reason appended to the apply-failure message when the failure carried no " +
          "message of its own — a last-resort fallback, kept deliberately plain.",
      },
      "agent.workingSet.editDraftAriaLabel": {
        description:
          "Accessible name for the inline textarea editing one working-set row's " +
          "draft text in place.",
        placeholders: { ref: "The row's canonical reference, or its cell id when no reference is known." },
      },
      "agent.workingSet.acceptDraftAriaLabel": {
        description:
          "Accessible name for the per-row Accept button in the working-set grid, " +
          "naming which row it accepts.",
        placeholders: { ref: "The row's canonical reference, or its cell id when no reference is known." },
      },
      "agent.workingSet.rejectDraftAriaLabel": {
        description:
          "Accessible name for the per-row Reject button in the working-set grid, " +
          "naming which row it rejects.",
        placeholders: { ref: "The row's canonical reference, or its cell id when no reference is known." },
      },
      "agent.passage.loadingChapterAriaLabel": {
        description:
          "Accessible name for the spinner shown while an inline passage card is " +
          "fetching the next/previous chapter — distinct from a generic 'Loading' so a " +
          "screen-reader user knows specifically what is loading.",
      },
      "agent.passage.moreShowAll": {
        description:
          "Link at the bottom of a long inline passage card that reveals the rest of " +
          "its rows, stating how many more rows are hidden. Preceded in the UI by a " +
          "literal ellipsis character that is not part of this key.",
        placeholders: { count: "Number of additional rows hidden below the cap." },
      },
      "agent.alternatives.title": {
        description:
          "Headline of the card that offers several AI wordings of ONE cell for the "
          + "translator to compare and choose between. It is a choice, not a list of "
          + "changes: exactly one wording is written.",
        placeholders: { count: "How many alternative wordings are offered." },
      },
      "agent.alternatives.pickOneNotice": {
        description:
          "The rule of the card, stated where the decision is made: choosing a wording "
          + "writes that one to the cell as an unreviewed AI draft, and the wordings not "
          + "chosen are never written anywhere. Nothing here validates the cell.",
      },
      "agent.alternatives.currentText": {
        description:
          "Small label above the cell's existing translation, shown for comparison "
          + "above the alternative wordings. Not a heading for the options themselves.",
      },
      "agent.alternatives.option": {
        description:
          "Label of one alternative wording in the list, numbered from 1 in the order "
          + "the AI offered them (best first, as far as it could judge).",
        placeholders: { number: "This wording's position in the list, counting from 1." },
      },
      "agent.alternatives.use": {
        description:
          "Button on one alternative wording that writes THAT wording to the cell and "
          + "throws the others away. One click commits the choice.",
      },
      "agent.alternatives.useAriaLabel": {
        description:
          "Accessible name for the button that chooses one alternative wording, naming "
          + "which numbered option it would use.",
        placeholders: { number: "This wording's position in the list, counting from 1." },
      },
      "agent.alternatives.chosen": {
        description:
          "Marker on the one alternative wording the translator chose, after it has "
          + "been written to the cell. It says the wording was used, NOT that the "
          + "translation was approved or validated.",
      },
      "agent.alternatives.notUsed": {
        description:
          "Marker on each alternative wording the translator did not choose, after the "
          + "choice was made. These were never written anywhere.",
      },
      "agent.alternatives.othersDiscarded": {
        description:
          "Note below the list after a wording was chosen, confirming that the wordings "
          + "not chosen were thrown away rather than saved somewhere.",
      },
      "agent.alternatives.discardAll": {
        description:
          "Button that rejects every offered wording at once, writing nothing. It "
          + "dismisses the card; it does not change the cell.",
      },
      "agent.alternatives.discarded": {
        description:
          "What the card is replaced by once the translator rejected every offered "
          + "wording: nothing was written to the cell.",
      },
      "agent.validation.preparedCount": {
        description:
          "Headline of a validation-queue card, stating how many cell.validate events " +
          "the agent staged for the human's individual confirmation.",
        placeholders: { count: "Number of validate events staged." },
      },
      "agent.validation.confirmedCount": {
        description:
          "Progress counter on a validation-queue card: how many of the staged " +
          "validations the human has confirmed so far, out of the total.",
        placeholders: {
          done: "How many validations have been confirmed so far.",
          total: "Total number of validations staged in this queue.",
        },
      },
      "agent.validation.confirmAriaLabel": {
        description:
          "Accessible name for the per-row Confirm/Validate button in the " +
          "validation queue, naming which cell it validates — one human click per " +
          "row, deliberately no confirm-all.",
        placeholders: {
          ref: "The row's canonical reference, a truncated cell id, or the literal fallback word 'cell' when neither is known — not translated.",
        },
      },
      "agent.team.draftsReady": {
        description:
          "Pending-review count in a task conversation header and its sidebar " +
          "preview. Counts only proposals still awaiting review, not historical staging events.",
        placeholders: { count: "How many staged drafts await review." },
      },
      "agent.team.questionsWaiting": {
        description: "Project-wide attention prompt in Team chat and the questions conversation.",
        placeholders: { count: "Full number of open questions, including any beyond the visible page cap." },
      },
      "agent.team.viewQuestions": {
        description: "Open the existing questions conversation; answers remain in the individual question cards.",
      },
      "agent.team.showActivityUpdates": {
        description: "Expand adjacent routine reading, drafting, or checking updates in a task conversation.",
        placeholders: { count: "Number of activity messages in this group, not passages or pending drafts." },
      },
      "agent.team.hideActivityUpdates": {
        description: "Collapse routine activity updates again; notes, review links, and outcomes remain visible.",
        placeholders: { count: "Number of activity messages in this group." },
      },
      "agent.team.msg.started": {
        description:
          "Team-thread message from the Coordinator persona when Autopilot picks " +
          "up a new piece of text.",
        placeholders: {
          span: "Human passage label (e.g. 'MRK 4:1–4:8'), or the translated 'this passage' fallback.",
        },
      },
      "agent.team.msg.reading": {
        description: "Team-thread message from the Drafter persona during the reading phase.",
        placeholders: {
          span: "Human passage label, or the translated 'this passage' fallback.",
        },
      },
      "agent.team.msg.drafting": {
        description: "Team-thread message from the Drafter persona during the drafting phase.",
        placeholders: {
          span: "Human passage label, or the translated 'this passage' fallback.",
        },
      },
      "agent.team.msg.checking": {
        description: "Team-thread message from the Reviewer persona during the checking phase.",
        placeholders: {
          span: "Human passage label, or the translated 'this passage' fallback.",
        },
      },
      "agent.team.msg.sceneReady": {
        description:
          "Team-thread message when a situation note (scene brief) is saved, with " +
          "how many open questions it deliberately kept open.",
        placeholders: {
          span: "Human passage label, or the translated 'this passage' fallback.",
          count: "Number of open questions recorded in the note's ambiguity register.",
        },
      },
      "agent.team.msg.sceneReadyUncounted": {
        description:
          "sceneReady variant when the event carried no open-question count.",
        placeholders: {
          span: "Human passage label, or the translated 'this passage' fallback.",
        },
      },
      "agent.team.msg.draftsStaged": {
        description:
          "Team-thread message from the Coordinator when drafts land for human review.",
        placeholders: { count: "How many drafts were staged." },
      },
      "agent.team.msg.outcomeDone": {
        description: "Team-thread message when a passage finishes cleanly.",
        placeholders: {
          span: "Human passage label, or the translated 'this passage' fallback.",
        },
      },
      "agent.team.msg.outcomePartial": {
        description:
          "Team-thread message when a passage finishes but some cells were skipped.",
        placeholders: {
          span: "Human passage label, or the translated 'this passage' fallback.",
        },
      },
      "agent.team.msg.outcomeFailed": {
        description: "Team-thread message when a passage fails and needs a human.",
        placeholders: {
          span: "Human passage label, or the translated 'this passage' fallback.",
        },
      },
      "agent.card.triggerAriaLabel": {
        description:
          "Accessible name for the button wrapping a teammate's avatar in the " +
          "agent team roster. Clicking it opens that teammate's card — the tools " +
          "it may use, the project state it reads, and the note that its writes " +
          "are staged for human approval. Phrase it as 'about this person', the " +
          "way a profile link reads.",
        placeholders: {
          name: "The persona's display name — the already-translated Drafter / Reviewer / Coordinator string.",
        },
      },
      "agent.team.msg.dispatch": {
        description:
          "Top-level channel message from the Coordinator announcing that a file " +
          "has been handed to the team; clicking it opens that run's thread.",
        placeholders: {
          file: "The file's display name, its passage label, or the translated 'Autopilot run' fallback — a document name, not translated.",
        },
      },
      "agent.team.openThreadAriaLabel": {
        description:
          "Accessible name for a channel message that opens an autopilot run's " +
          "thread, naming which piece of work it opens.",
        placeholders: {
          title: "The file's display name, its passage label, or the translated 'Autopilot run' fallback — not translated.",
        },
      },
      "agent.team.step.viewDetails": {
        description: "Tooltip for the explicit per-message control that opens the step inspector.",
      },
      "agent.team.step.hideDetails": {
        description: "Tooltip for the selected message's control that closes its step inspector.",
      },
      "agent.team.step.viewDetailsAriaLabel": {
        description: "Accessible name identifying which message the details control opens.",
        placeholders: { step: "The already-localized plain-language step sentence, not raw event data." },
      },
      "agent.team.step.hideDetailsAriaLabel": {
        description: "Accessible name for closing details from the selected message's control.",
        placeholders: { step: "The already-localized plain-language step sentence." },
      },
      "agent.chatOptions.label": {
        description: "Accessible name for the icon-only chat menu on compact surfaces (the floating mini-chat's title bar), which holds New chat plus the list of past chats.",
      },
      "agent.chatOptions.newChat": {
        description: "Action that starts a fresh conversation — a labelled button on the workbench toolbar, a menu item on compact surfaces. Not destructive: the chat being left is saved on the server and listed under Previous chats.",
      },
      "agent.chatOptions.newChatDescription": {
        description: "Explains that starting a new chat keeps the current one (reopenable under Previous chats), and that a reopened chat restores the messages but not the proposal cards from the original run. Shown as the New chat button's tooltip on the workbench and as the menu item's description on compact surfaces. Do not soften the second half — it is the one thing that does not come back.",
      },
      "agent.chatOptions.previousHeading": {
        description: "Names the list of the signed-in user's own past chats on this project: an inert heading above the list in the compact icon menu, and the visible label plus accessible name of the chats menu on the workbench toolbar.",
      },
      "agent.chatOptions.previousLoading": {
        description: "Placeholder row while the user's chat list is being fetched.",
      },
      "agent.chatOptions.previousFailed": {
        description: "Placeholder row when the chat list could not be fetched. States the failure rather than implying the user has no chats.",
      },
      "agent.chatOptions.previousEmpty": {
        description: "Placeholder row when this user has no earlier chats on the project.",
      },
      "agent.chatOptions.untitledChat": {
        description: "Name for a saved chat with no first user message to take a title from.",
      },
      "agent.chatOptions.openChat": {
        description: "Label for the chat already on screen, listed so the user can see where they are but not re-openable onto itself.",
        placeholders: { title: "The chat's own title, or the localized Untitled chat placeholder." },
      },
      "agent.miniChat.title": {
        description:
          "Fallback heading in the floating mini-chat's title bar, used until " +
          "the thread has a title of its own. Matches the editor's 'Ask AI' " +
          "selection action, which is what opens the window.",
        maxLength: 20,
      },
      "agent.miniChat.windowLabel": {
        description:
          "Accessible name of the floating chat window itself (a non-modal " +
          "dialog over the translation view).",
      },
      "agent.miniChat.expand": {
        description:
          "Tooltip/accessible name for the button that moves the CURRENT " +
          "thread into the full AI chat surface for longer work. Nothing is " +
          "lost or started over.",
      },
      "agent.miniChat.minimize": {
        description:
          "Tooltip/accessible name for the button that collapses the floating " +
          "chat window to a small bar.",
      },
      "agent.miniChat.restore": {
        description:
          "Accessible name for the collapsed bar, which reopens the chat " +
          "window when clicked.",
      },
      "agent.miniChat.close": {
        description:
          "Tooltip/accessible name for the button that dismisses the floating " +
          "chat window. It closes the WINDOW only — the conversation is kept " +
          "and can be reopened under Previous chats. Do not translate it as " +
          "ending, clearing or deleting the chat.",
      },
      "agent.team.openQuestionAriaLabel": {
        description:
          "Accessible name for a channel message that opens the thread where the " +
          "team's open question is answered.",
      },
      "agent.team.composer.threadPlaceholder": {
        description:
          "Message-box placeholder while a run thread is open — the message goes " +
          "to that teammate as a direction, not to the general chat.",
        placeholders: {
          persona: "The translated teammate name (Drafter / Reviewer / Coordinator).",
        },
      },
      "agent.team.composer.scope": {
        description:
          "Chip above the message box naming exactly who and what the message will " +
          "reach, so a thread message is never mistaken for a channel message.",
        placeholders: {
          persona: "The translated teammate name (Drafter / Reviewer / Coordinator).",
          scope: "The passage label or file name the run is working — not translated.",
        },
      },
      "agent.validation.roleCannotValidate": {
        description:
          "Tooltip on a disabled per-row Validate button in the validation queue " +
          "when the signed-in user's project role is below the validation floor.",
      },
      "agent.validation.selfValidationBlocked": {
        description:
          "Shown in place of the per-row Validate button when the project has " +
          "\"Allow self-validation\" off and the signed-in user is the line's last " +
          "editor, so the server would refuse the validation. States that the " +
          "prepared validation does not apply to this reader and why, rather than " +
          "offering a button that fails.",
      },
      "agent.team.inspector.resize": {
        description:
          "Accessible name of the drag handle on the inner edge of the step-detail " +
          "column, which widens or narrows that column. Focusable: the arrow keys " +
          "move it too. A verb phrase naming what is resized.",
      },
      // ── NEW: v3 agent modes ────────────────────────────────────────────
      "agent.mode.openLabel": {
        description:
          "Accessible name for the compact button in the agent team's header " +
          "that opens the autonomy dial. It repeats the mode name shown on the " +
          "button so the spoken name contains the visible one — keep the mode " +
          "placeholder in the string for that reason.",
        placeholders: {
          mode: "The current mode's already-translated preset name (Autopilot / Reacting / QA only / Draft only / Manual / Custom).",
        },
      },
      "agent.mode.checkStarted": {
        description:
          "Result line under the 'Check for updates now' button in the agent-mode " +
          "popover, reporting how many follow-up runs the manual check just " +
          "started off the back of recent human edits. Zero is never phrased with " +
          "this key — 'agent.mode.checkNothing' covers that case.",
        placeholders: { count: "How many follow-up runs the check started." },
      },
      "agent.team.reactionPreview": {
        description:
          "One-line preview of a conversation the team STARTED ITSELF after seeing " +
          "human edits land, rather than one a person asked for. The marker before " +
          "the dash is the part that must stay recognisable at a glance — it is how " +
          "a translator tells an uninvited follow-up from work they requested.",
        placeholders: {
          preview:
            "The conversation's ordinary preview line (a status and passage, or a drafts-ready count) — already translated, inserted verbatim.",
        },
      },
      "agent.pr.tabs.filesChanged": {
        description: "Tab on an agent run (shown like a pull request) listing the run's pending drafts as changes to review.",
      },
      "agent.pr.tabs.checks": {
        description: "Tab on an agent run (shown like a pull request) listing the verifier findings on its pending drafts.",
      },
      "agent.pr.stats.drafts": {
        description: "Header stat on an agent run: pending drafts awaiting review.",
        placeholders: {count: "Pending drafts in this run." },
      },
      "agent.pr.stats.flagged": {
        description: "Header stat on an agent run: pending drafts that carry at least one verifier finding.",
        placeholders: {count: "Drafts with findings." },
      },
      "agent.pr.stats.needsYou": {
        description: "Header stat on an agent run: drafts whose findings were triaged as needing a human reviewer.",
        placeholders: {count: "Drafts that need a person to look before approving." },
      },
      "agent.pr.passageSummary": {
        description: "One-line summary of a finished passage with nothing to review, shown collapsed in an agent run's timeline. Expands to the passage's activity.",
        placeholders: {span: "Passage label such as 'MRK 1:1–1:8' — not translated.", count: "Drafts staged in the passage." },
      },
      "agent.pr.review": {
        description: "Reviewer persona's per-passage review entry in an agent run's timeline, like a pull-request review.",
        placeholders: {span: "Passage label — not translated.", count: "Pending drafts in the passage with verifier findings." },
      },
      "agent.pr.reviewNeedsYou": {
        description: "Suffix on the Reviewer's per-passage review entry: how many of those drafts need a person.",
        placeholders: {count: "Drafts triaged as needing a human." },
      },
      "agent.pr.viewChecks": {
        description: "Link from a Reviewer review entry to the run's Checks tab.",
      },
      "agent.pr.checks.needsYou": {
        description: "Section heading in the Checks tab: findings a person should look at before approving.",
      },
      "agent.pr.checks.advisory": {
        description: "Section heading in the Checks tab: minor findings that do not require a close look.",
      },
      "agent.pr.checks.empty": {
        description: "Empty state of the Checks tab.",
      },
      "agent.pr.checks.loading": {
        description: "Loading state of the Checks tab.",
      },
      "agent.pr.checks.open": {
        description: "Accessible name of a Checks row link that opens that cell's draft in the Files changed tab.",
        placeholders: {ref: "Cell reference such as 'MRK 1:3' — not translated." },
      },
      "agent.finding.dissent.force": {
        description: "Verifier finding on a draft: the meaning/force verifier voted against this cell, but the other checks accepted it.",
      },
      "agent.finding.dissent.naturalness": {
        description: "Verifier finding on a draft: the naturalness verifier voted against this cell, but the other checks accepted it.",
      },
      "agent.finding.dissent.other": {
        description: "Verifier finding on a draft from a verifier with no dedicated label.",
      },
      "agent.finding.lint": {
        description: "Verifier finding on a draft: it may break a project rule.",
        placeholders: {rule: "The rule's id — not translated." },
      },
      "agent.finding.unsupported": {
        description: "Verifier finding on a draft: some wording is not supported by the source or the validated examples.",
      },
      "agent.finding.redrafted": {
        description: "Verifier finding on a draft: the first attempt was rejected and this is the redraft.",
      },
      "agent.finding.bible": {
        description: "Finding on an autopilot draft: a Bible data check (from the Bible Knowledge Pack) does not hold for the draft text.",
        placeholders: { check: "The check's name, already translated, such as 'Quotation closes'." },
      },
      "agent.finding.bibleUnknown": {
        description: "Finding on an autopilot draft from a Bible data check this version of the app has no name for.",
        placeholders: { code: "The check's code, such as 'V4' — not translated." },
      },
      "agent.finding.bibleCheck.speaker": {
        description: "Name of an autopilot Bible data check: the draft makes clear who speaks the quoted words. Shown as {check} in 'Bible data: {check}'.",
      },
      "agent.finding.bibleCheck.negation": {
        description: "Name of a Bible data check: the translation keeps the source's negation ('not', 'never'). Shown in Rules → Built-in checks, and as {check} in 'Bible data: {check}' on autopilot drafts.",
      },
      "agent.finding.bibleCheck.youNumber": {
        description: "Name of a Bible data check: the translation's 'you' is singular or plural as in the source. Shown in Rules → Built-in checks, and as {check} in 'Bible data: {check}' on autopilot drafts.",
      },
      "agent.finding.bibleCheck.referent": {
        description: "Name of an autopilot Bible data check: when two people in a verse could be meant by a word such as 'he', the translation makes clear which one it is. Shown as {check} in 'Bible data: {check}'.",
      },
      "agent.finding.bibleCheck.introduced": {
        description: "Name of an autopilot Bible data check: a person who appears for the first time in a passage is named or described, not only called 'he' or 'she'. Shown as {check} in 'Bible data: {check}'.",
      },
      "agent.finding.bibleCheck.comprehension": {
        description: "Name of a Bible data check: the translation answers a standard comprehension question about these verses (an unfoldingWord Translation Question). Shown as {check} in 'Bible data: {check}'.",
      },
      "agent.finding.bibleCheck.comprehensionEvidence": {
        description: "Evidence line under a comprehension finding: an automatic check thinks the translation may not say what the expected answer says.",
        placeholders: { answer: "The expected answer, in the gateway language (usually English). Data, not translated." },
      },
      "agent.finding.bibleCheck.comprehensionQuestion": {
        description: "Evidence line under a comprehension finding: the comprehension question that was asked, and the verses it is about.",
        placeholders: {
          refs: "Verse references as a list, such as 'JHN 4:9, JHN 4:10' — not translated.",
          question: "The question, in the gateway language (usually English). Data, not translated.",
        },
      },
      "agent.finding.bibleCheck.comprehensionMore": {
        description: "Evidence line under a comprehension finding: how many other comprehension questions on the same verses also got a 'no'.",
        placeholders: { count: "Number of other questions." },
      },
      "agent.finding.needsYou": {
        description: "Badge on a draft whose findings were triaged as needing a person before approval.",
      },
      "agent.finding.advisory": {
        description: "Badge on a draft whose findings are minor.",
      },
      "agent.rename.bibleBooks": {
        description: "One item of the list inside '{items} — apply friendly names?'.",
        placeholders: { count: "How many files are books of the Bible." },
      },
      "agent.rename.episodes": {
        description: "One item of the list inside '{items} — apply friendly names?'.",
        placeholders: { count: "How many files are episodes of a series." },
      },
      "agent.rename.numberedFiles": {
        description: "One item of the list inside '{items} — apply friendly names?'.",
        placeholders: { count: "How many files have a number in their name." },
      },
      "agent.rename.banner": {
        description: "Question in the file list: the app offers to give files readable names.",
        placeholders: { items: "A list of counts, already translated, e.g. '3 Bible books, 2 episodes'." },
      },
      // AQU-3025
      "agent.headline.targetEdit": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.translationsAdded": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. These lines have no translation yet. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.sourceCreate": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. A source row is a new line of source text. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.targetCreate": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. A target row is a new line of translated text. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.variantsAdded": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. A variant is one translation of a line in one of the project's languages. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.mediaLinked": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.filesCreated": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.settingsChanged": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.commentCreate": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.validate": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Validating is a person vouching for a translation, so it names whoever approves the card. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.commentEdit": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.commentDelete": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.commentResolve": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.cellWaive": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative. The rule no longer counts against those lines.", placeholders: { count: "How many." } },
      "agent.headline.cellUnwaive": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.cellUnvalidate": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.backtranslationSet": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.targetRepin": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.fileRename": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.fileDelete": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.fileRestore": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.assignmentCreate": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.assignmentReassign": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.assignmentUnassign": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.termCreate": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.termUpdate": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.termDelete": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.termApprove": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.termReject": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Imperative.", placeholders: { count: "How many." } },
      "agent.headline.other": { description: "Part of the headline on a card that asks a person to approve the AI agent's changes. Counts changes of a kind this version of the app has no name for.", placeholders: { count: "How many." } },
      "agent.headline.refRange": { description: "The first and last verse references a proposal touches, e.g. 'GEN 1:1 – GEN 1:12'.", placeholders: { first: "First reference.", last: "Last reference." } },
      "agent.proposal.changeCount": { description: "Badge beside the headline of an agent proposal: how many changes it holds.", placeholders: { count: "How many." } },
      "agent.proposal.unsupportedKinds": { description: "Why Apply is greyed out on an agent proposal: it holds a kind of change this version of the app cannot make." },
      "agent.dock.attachFailed": { description: "Error above the agent's message box after a file could not be uploaded." },
      "agent.dock.queuedMessages": { description: "Note under the agent conversation when messages wait for the agent to finish its current work.", placeholders: { count: "How many messages wait." } },
      "agent.dock.sendFailed": { description: "Error under the agent's message box after sending failed. The text is still in the box." },
      "agent.dock.composerLabel": { description: "Screen-reader name of the box where a person writes to the AI agent.", maxLength: 32 },
      "agent.dock.composerFallbackPlaceholder": { description: "Greyed hint in the empty message box to the AI agent." },
      "agent.dock.draftRestoreFailed": { description: "Warning in the agent's message box when an unsent message could not be read back from this device. 'Tab' is the browser tab." },
      "agent.dock.draftSaveFailed": { description: "Warning in the agent's message box when an unsent message could not be saved on this device. 'Tab' is the browser tab." },
      "agent.dock.summarizeBook": { description: "Small button above the agent's conversations when a Bible book is open: asks the agent for a summary of the book. Imperative.", maxLength: 24 },
      "agent.dock.summarizeChapter": { description: "Small button beside 'Summarize book': asks the agent for a summary of the chapter being worked on. Imperative.", maxLength: 24 },
      "agent.dock.summarizeChapterNoVerse": { description: "Why 'Summarize chapter' is greyed out: no verse is selected in the editor." },
      "agent.run.working": { description: "Status line in the conversation while the AI agent works and has reported no step yet." },
      "agent.emptyState.draftPrompt": { description: "Example message put in the agent's message box by the button agentWorkspace.draftSuggestion. Written as the person speaking to the agent. Imperative." },
      "agent.emptyState.consistencyPrompt": { description: "Example message put in the agent's message box by the button agentWorkspace.checkSuggestion. Written as the person speaking to the agent. Imperative." },
      "agent.aquifer.signInToPublish": { description: "Why the Apply button is greyed out on an answer waiting to be published to the Bible Aquifer wiki." },
      "agent.memory.saveFailed": { description: "Error in the window for editing one of the agent's saved memories." },
      "agent.memory.loadFailed": { description: "Error on the agent's memory page." },
      "agent.memory.reviewFailed": { description: "Error after approving or rejecting a memory the agent proposed." },
      "agent.changeset.laneLabel": { description: "Names the language lane of one proposed change, after its verse reference.", placeholders: { lane: "The lane's tag, e.g. fr." } },
      "agent.changeset.importPreview": { description: "Heading over the sample lines of a file the agent wants to import. Imperative.", placeholders: { fileName: "Name of the file.", count: "How many cells the file will add." } },
      "agent.changeset.importPreviewTyped": { description: "The same heading when the file's format is known. Imperative.", placeholders: { fileName: "Name of the file.", fileType: "The file format's code, e.g. usfm.", count: "How many cells the file will add." } },
      "agent.changeset.statusApplying": { description: "Status chip on a set of changes the agent proposed: being applied now.", maxLength: 20 },
      "agent.changeset.statusCommitted": { description: "Status chip on a set of changes the agent proposed: applied to the project.", maxLength: 20 },
      "agent.changeset.statusDiscarded": { description: "Status chip on a set of changes the agent proposed: rejected, so nothing was applied.", maxLength: 20 },
      "agent.changeset.statusStale": { description: "Status chip on a set of changes the agent proposed: the project changed since it was proposed, so it can no longer be applied as it is.", maxLength: 20 },
      "agent.changeset.statusExpired": { description: "Status chip on a set of changes the agent proposed: nobody decided in time.", maxLength: 20 },
      "agent.changeset.statusApproved": { description: "Status chip on a set of changes the agent proposed: a person approved it and it has not been applied yet.", maxLength: 20 },
      "agent.changeset.statusPending": { description: "Status chip on a set of changes the agent proposed: waiting for a person to approve or reject it.", maxLength: 20 },
    },
  },
  surfaces: [],
})
