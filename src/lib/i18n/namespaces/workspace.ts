import { defineNamespace, plural } from "./types"

/**
 * Project workspace chrome that belongs to no single feature namespace: the
 * project shell and cards, creation dialog, member typeahead, timeline lanes,
 * post-edit metrics, status/offline/update banners and small shared dialogs.
 *
 * Registered ahead of its strings so the six parallel keying agents never
 * contend on `messages/en.ts` / `namespaces/index.ts` — see
 * `docs/swarm/I18N-COVERAGE-ORCHESTRATION.md`. A registered-but-empty namespace
 * is invisible to `CATALOG_CONTEXT` (its name is derived from its first key's
 * prefix), so this compiles and lints clean while empty.
 *
 * Declares no screenshot surface of its own: these strings render around the
 * `workspace-nav` and `editor-table` surfaces that `nav` and `editor` declare.
 */
export const workspace = defineNamespace({
  keys: {
    // -- ProjectWorkspace: session/access/loading states before the editor mounts --
    "workspace.status.notOnDevice": "This project isn't on this device. {signIn} to open it from the cloud.",
    // AQU-646, keyed 2026-08-20. Trails the "Deleted" badge on a project card,
    // so it starts with a space and reads as a continuation, not a sentence.
    "workspace.projectCard.deletedBy": " by {name}",
    "workspace.diarize.discardWarning": plural({
      one: "Diarizing re-segments this file and will DISCARD the transcription/translation on {count} section. Diarize first, then transcribe and translate. Continue anyway?",
      other: "Diarizing re-segments this file and will DISCARD the transcription/translation on {count} sections. Diarize first, then transcribe and translate. Continue anyway?",
    }),
    "workspace.idml.historyRestoreBlocked": "This IDML history entry cannot be restored safely.",
    "workspace.idml.replacementBlocked": "Protected IDML replacement was blocked.",
    "workspace.outbox.staleRejected": plural({
      one: "{count} change was rejected because it conflicted with a newer edit from another session.",
      other: "{count} changes were rejected because they conflicted with newer edits from another session.",
    }),

    // Refused changes (AQU-633): what was not saved, then the reason as its own sentence.
    "workspace.refused.banner": plural({
      one: "{count} change wasn't saved. {reason}",
      other: "{count} changes weren't saved. {reason}",
    }),
    "workspace.refused.fileDelete": "That file wasn't deleted. {reason}",
    "workspace.refused.fileDeleteNoReason":
      "That file wasn't deleted, so it's back in the file list.",
    "workspace.refused.reason.fileScope": "The file was outside your assigned scope.",
    "workspace.refused.reason.mainLane":
      "You weren't allowed to work in the main language at the time.",
    "workspace.refused.reason.lane": "You weren't allowed to work in {lane} at the time.",
    "workspace.refused.reason.scope": "It was outside your assigned files or language lanes.",
    "workspace.refused.reason.selfValidation":
      "Validating your own translation wasn't allowed (self-validation was off for this project at the time).",
    "workspace.refused.reason.editNotSaved":
      "The translation hadn't been saved yet, so who wrote it couldn't be checked.",
    "workspace.refused.reason.selfValidationAudio":
      "Validating your own recording wasn't allowed (self-validation of recordings was off for this project at the time).",
    "workspace.refused.reason.recordingNotSaved":
      "The recording hadn't been saved yet, so who made it couldn't be checked.",
    "workspace.refused.reason.removeOthersValidation":
      "Only a maintainer could remove someone else's validation.",
    "workspace.refused.reason.roleValidate": "Your role wasn't allowed to validate on this project.",
    "workspace.refused.reason.roleEdit":
      "Your role wasn't allowed to edit translations on this project.",
    "workspace.refused.reason.roleComment": "Your role wasn't allowed to comment on this project.",
    "workspace.refused.reason.roleChangeComments":
      "Your role wasn't allowed to change comments on this project.",
    "workspace.refused.reason.roleOther":
      "Your role wasn't allowed to make this change on this project.",
    "workspace.refused.reason.allowlist": "You weren't on this project's validator allowlist.",
    "workspace.refused.reason.accessChanged":
      "Your access level changed while you were working, so this change wasn't saved.",
    "workspace.refused.reason.laneMissing": "That language lane does not exist.",
    "workspace.refused.reason.laneArchived": "The {lane} language lane was archived.",
    "workspace.refused.reason.laneArchivedNoName": "The language lane was archived.",
    "workspace.refused.reason.notGiven": "The server didn't give a reason.",
    "workspace.refused.reason.other": "The server gave this reason: {reason}",
    // Tauri offline mode (Phase 3): a locally queued write lost the AD-2 head
    // CAS on reconnect (someone else committed to the same cell while this
    // device was offline). See src/lib/offline/conflicts.ts.
    "workspace.offline.conflictToast": plural({
      one: "{count} translation couldn't sync — it was changed elsewhere while you were offline.",
      other: "{count} translations couldn't sync — they were changed elsewhere while you were offline.",
    }),
    "workspace.offline.conflictToastCells": "Look for the warning sign on {cells}.",
    "workspace.offline.conflictToastCellsMore": plural({
      one: "Look for the warning sign on {cells} and {count} other.",
      other: "Look for the warning sign on {cells} and {count} others.",
    }),
    "workspace.offline.conflictToastCellsUnnamed": "Look for the warning sign beside each affected line.",
    "workspace.offline.conflictDismiss": "Dismiss",
    "workspace.offline.conflictIndicatorTooltip": "This translation couldn't sync — it was changed elsewhere while you were offline. Your version is kept in this line's history, where you can restore it.",
    "workspace.offline.conflictYourVersion": "Your version",
    "workspace.offline.conflictOpenHistory": "Open history",
    // Tauri offline mode: the local store's leader worker stopped persisting
    // writes (src/lib/offline/leader-watchdog.ts). Restarting the app fixes it.
    "workspace.offline.leaderStalledToast": "Your recent changes aren't being saved on this device. Restart the app to fix this — changes made since it started may be lost.",
    // Same, once the edits it hadn't saved were moved to the upload queue
    // (rescueUnpersistedOfflineWrites in src/lib/sync/outbox.ts).
    "workspace.offline.leaderStalledBackedUpToast": "This device stopped saving changes to your offline copy, so your edits are being kept in the upload queue instead. They're safe and will upload when you're online. Restart the app to fix offline saving.",
    "workspace.offline.leaderStalledRestart": "Restart app",
    "workspace.offline.slowBootToast": "Your offline projects are taking a while to open. This can take a few minutes after an update. If it doesn't finish, restart the app.",
    // Tauri: the offline store's leader stopped before it opened (src/lib/offline/store.ts).
    "workspace.offline.bootFailedToast": "Your offline projects couldn't be opened. Restart the app to try again.",
    // Tauri: the offline store is rebuilding after an update (src/lib/offline/boot-progress.ts).
    "workspace.offline.preparingToast": "Preparing your offline projects… {percent}%",
    "workspace.offline.preparingToastDescription": "This usually happens after an update and only takes a moment. Your offline projects will open when it's done.",
    "workspace.offline.preparingToastSlowDescription": "This is taking longer than usual, but it's still working. Restarting the app would start it over.",
    "workspace.offline.preparingToastStuckDescription": "This hasn't moved for several minutes and may be stuck. Restart the app to try again — it will start over from the beginning.",
    // Tauri: a newer build owns the offline data (src/lib/offline/generation-guard.ts).
    "workspace.offline.newerDataToast": "Your offline projects were saved by a newer version of Aquilla. Update the app to use them — until then, changes save only while you're online.",
    // Desktop update prompt (DesktopUpdatePrompt.tsx).
    "workspace.update.readyToast": "Aquilla {version} is ready to install.",
    "workspace.update.restartToUpdate": "Restart to update",
    // Calm headline (readyToast) on top; the caveat is a secondary line so it reads
    // as an explanation, not an alarm (2026-11-05 desktop hot-bundle review).
    "workspace.update.stuckDetail": plural({
      one: "{count} change hasn't reached the server yet. It stays saved on this device.",
      other: "{count} changes haven't reached the server yet. They stay saved on this device.",
    }),
    "workspace.update.verificationDetail": "Admin verification is required to finish syncing. Restarting won't clear that requirement.",
    // Refused rows never resend, so don't promise they will.
    "workspace.update.refusedDetail": plural({
      one: "{count} change hasn't reached the server — it was refused, so it won't send on its own. It stays saved on this device.",
      other: "{count} changes haven't reached the server, and some were refused and won't send on their own. They all stay saved on this device.",
    }),
    // Says only what is known to be true: unsent work survives the update. Not a warning.
    "workspace.update.unknownDetail": "Any changes that haven't reached the server yet stay saved on this device.",
    // Key name predates the wording; "anyway" read as a compromise, so the label is neutral.
    "workspace.update.updateAnyway": "Update now",
    // Hot web bundle (src/lib/offline/bundle-update.ts): the shell rolled back a bundle that never booted.
    "workspace.update.rolledBackToast": "Aquilla reverted to the previous version after an update failed to start.",
    // Tauri offline mode: the server refuses to sync a downloaded project —
    // deleted, access removed, archived or frozen (src/lib/offline/project-access.ts).
    "workspace.offline.projectUnavailableToast": "“{name}” is no longer available to you on the server, so this device has stopped syncing it.",
    "workspace.offline.projectUnavailableHint": "It may have been deleted or archived, or your access was removed. You can still read the copy on this device.",
    "workspace.offline.projectUnavailableQueued": plural({
      one: "{count} change on this device hasn't been sent and can't be until your access is restored. Ask a project lead before removing the offline copy.",
      other: "{count} changes on this device haven't been sent and can't be until your access is restored. Ask a project lead before removing the offline copy.",
    }),
    "workspace.offline.projectUnavailableRemove": "Remove offline copy",
    // Tauri offline mode: queued edits the server refused for good
    // (src/lib/offline/refused-writes.ts).
    "workspace.offline.refusedToast": plural({
      one: "{count} change you made offline couldn't be saved — the server refused it.",
      other: "{count} changes you made offline couldn't be saved — the server refused them.",
    }),
    "workspace.offline.refusedRetry": "Retry",
    "workspace.offline.refusedDiscard": "Discard",
    "workspace.offline.refusedDiscardConfirm": plural({
      one: "Discard {count} change? It can't be recovered.",
      other: "Discard {count} changes? They can't be recovered.",
    }),
    "workspace.offline.refusedKeep": "Keep",
    // Tauri offline mode (Phase 5): connectivity status chip in AppShell,
    // reading the Rust-side connectivity loop (src-tauri/src/connectivity.rs).
    "workspace.offline.connectivityOnline": "Online",
    "workspace.offline.connectivityOffline": "Offline",
    "workspace.offline.connectivityTooltipOnline": "Connected to the server.",
    "workspace.offline.connectivityTooltipOffline": "No connection — working offline. Changes sync once you're back online.",
    "workspace.status.unreachable": "Can't reach the server — your project may still be available.",
    // AQU-2452: ONE message for every project access rejection — a project that
    // does not exist, an org member with no grant, a non-member, a removed
    // member. Telling those apart told the caller whether a project exists,
    // and "You no longer have access" was simply wrong for someone who never
    // had any.
    "workspace.status.noAccess":
      "Either this project does not exist, or you do not have access. Ask a project manager to invite or re-invite you if this is unexpected. {backLink}.",
    "workspace.fileNotFound": "The file in that link isn't in this project. It may have been deleted.",
    "workspace.backToDashboard": "Back to dashboard",

    // -- hooks/useProjectSettings: patch() error fallback when called with no
    // signed-in session or no resolved project id (guards a race at mount,
    // not a normal user-reachable path) --
    "workspace.projectSettingsHook.noSessionError": "No session or project — sign in and try again.",

    // -- lib/forms/schemas (requiredString): shared cross-app form-field
    // validation, used from org, auth, onboarding, rules and settings forms
    // alike — there's no single feature namespace this belongs to more than
    // another, so it lives here as generic shared chrome. --
    "workspace.forms.requiredField": "{label} is required",

    // -- ProjectWorkspace: AppShell chrome --
    "workspace.sidebar.collapse": "Collapse sidebar",
    "workspace.readOnlyGitBanner": "Read-only — imported from Git. Pushing changes isn't available yet.",
    // AQU-1902: edits wait for the project's languages so none lands on the wrong lane.
    "workspace.loadingLanguagesBanner": "Loading language lanes… editing starts in a moment.",
    "workspace.staleSibling.viewInHistory": "View in history",
    // AQU-1340: a failed concepts read compiles to an EMPTY terminology rule
    // set, which silently switches off every term check in the editor. Say so
    // rather than letting the editor look like a project with no terminology.
    "workspace.terminologyUnavailableBanner":
      "Terminology checks are unavailable — the term base could not be loaded, so term rules are not being applied.",
    "workspace.staleSource.message":
      "Source text changed since your last edit — your translation was saved, but please re-check that it reflects the latest source.",
    "workspace.focusLock.editingNotice":
      "{user} is now editing this cell — your editor is read-only. Copy any unsaved text before moving away.",
    "workspace.loadingComments": "Loading comments",
    "workspace.loadingMemory": "Loading Living Memory",
    // "Loading terminology" → terminology.loadingLabel (same panel, same surface)

    // -- ProjectWorkspace: "Recently deleted" trash dialog --
    "workspace.trash.empty": "No recently deleted files.",
    "workspace.trash.deleteForever": "Delete forever",
    "workspace.trash.retentionNote": "Files are kept for 30 days. \"Delete forever\" permanently wipes media.",
    // AQU-2549: a copy joined into the project's own file cannot be restored.
    "workspace.trash.joinedInto": "Joined into {name}, so it can't be restored.",

    // -- ProjectWorkspace: MoveToCorpusDialog --
    "workspace.moveToCorpus.dialogTitle": "Move to corpus",
    "workspace.moveToCorpus.createOption": "Create a corpus",
    "workspace.moveToCorpus.corpusNameField": "Corpus name",

    // -- ProjectWorkspace: ArchivedProjectScreen --
    // AQU-2453: archiving is the only way into this state, so the screen says
    // "archived" rather than "Trash", and the action sentence is split out so
    // a reader who cannot restore is pointed at someone who can.
    "workspace.archivedProject.title": "This project is archived",
    "workspace.archivedProject.archivedMessage": "\"{name}\" was archived. Nothing has been deleted.",
    "workspace.archivedProject.archivedByMessage":
      "\"{name}\" was archived by {deletedBy}. Nothing has been deleted.",
    "workspace.archivedProject.restoreHint": "Restore it to continue editing.",
    "workspace.archivedProject.askHint": "Ask a maintainer to restore it.",

    // -- ProjectCreateDialog: the only two strings here without an exact-text
    // twin already sitting unused in projectSettings.create.* (everything else
    // in this dialog reuses that namespace directly at the call site — see
    // ProjectCreateDialog.tsx) --
    // "Project title" → projectSettings.info.titleLabel. Post-merge these are the
    // same sentence-case label for the same underlying value; the create dialog
    // already reuses projectSettings.create.* for the rest of its fields.
    "workspace.createDialog.targetChipsHint":
      "The first language is the project's primary target; each one you add below becomes its own " +
      "language lane.",

    // -- UsernameTypeahead --
    "workspace.typeahead.usernameModeTooltip": "Invite an existing Aquilla user",
    "workspace.typeahead.usernameModeLabel": "@user",
    "workspace.typeahead.emailModeTooltip": "Invite by email; they'll be prompted to sign up if needed",
    "workspace.typeahead.usernamePlaceholder": "Aquilla username",
    "workspace.typeahead.verifiedTooltip": "Verified Aquilla user",
    "workspace.typeahead.verifiedBadge": "verified",
    "workspace.typeahead.needsMorePrefix": "Type at least 2 characters to search.",
    "workspace.typeahead.allMatchesAlreadyMembers": "Matching users are already members.",
    "workspace.typeahead.checkingExactMatch": "Checking for an exact match…",
    "workspace.typeahead.exactMatchFound":
      "Not among people who share an org or project with you, but {username} is an Aquilla user.",
    "workspace.typeahead.addUser": "Add {username}",
    "workspace.typeahead.alreadyMember": "{username} is already a member.",
    "workspace.typeahead.noUserNamed": "No Aquilla user named \"{query}\".",
    "workspace.typeahead.noAccountWithEmail":
      "No Aquilla account has verified the email {query}. Add the person by their " +
      "Aquilla username, send them an invite link, or ask them to verify this " +
      "address in their account settings.",
    "workspace.typeahead.emailAlsoWorksHint":
      "Don't know their username? Enter their email address instead.",
    "workspace.typeahead.inviteByEmailInstead": "Invite by email instead",
    "workspace.typeahead.noScopedMatch": "No match among people who share an org or project with you.",
    "workspace.typeahead.addByExactUsername": "Add \"{query}\" by exact username",
    "workspace.typeahead.searchUnavailable":
      "Couldn't search right now — we'll verify the username when you submit.",

    // -- PostEditMetricsSection --
    "workspace.metrics.nedLabel.minimal": "minimal",
    "workspace.metrics.nedLabel.light": "slight",
    "workspace.metrics.nedLabel.moderate": "moderate",
    "workspace.metrics.nedLabel.heavy": "heavy",
    "workspace.metrics.nedLabel.completeRewrite": "complete rewrite",
    "workspace.metrics.weekBarLabel": "{pct} avg NED",
    "workspace.metrics.approvalsColumn": "Approvals",
    "workspace.metrics.avgEditDistanceColumn": "Avg edit distance",
    "workspace.metrics.emptyNoData.title": "No post-edit pairs yet",
    "workspace.metrics.emptyNoData.description":
      "Pairs are recorded only after someone approves an AI draft or an edited version of it. Create an AI draft, review it, then approve it to add effort data here.",
    "workspace.metrics.emptyError.title": "Failed to load metrics",
    "workspace.metrics.emptyError.description": "Check your connection and try refreshing.",
    "workspace.metrics.emptyNoCloud.title": "Cloud sync required",
    "workspace.metrics.emptyNoCloud.description":
      "Metrics require a cloud-synced project. Sync this project to see AI post-edit statistics.",
    "workspace.metrics.cardTitle": "Approved AI review effort",
    "workspace.metrics.cardSubtitle":
      "Edit distance and elapsed time between machine drafts and final approved text.",
    "workspace.metrics.nedScale": "0% = accepted as-is · 100% = completely replaced.",
    "workspace.metrics.overallAvgNedLabel": "overall avg NED",
    "workspace.metrics.approvedPairsLabel": "approved draft pairs",
    "workspace.metrics.acceptedAsIsLabel": "accepted as-is",
    "workspace.metrics.avgReviewTimeLabel": "avg draft→approval",
    "workspace.metrics.effortLevelLabel": "effort level",
    "workspace.metrics.weeklyTrendHeading": "Weekly trend",
    "workspace.metrics.filteredTo": "— filtered to {user}",
    "workspace.metrics.noUserData": "No data for this user yet.",
    "workspace.metrics.byFileHeading": "By file",
    "workspace.metrics.byFileHint": "(one row per imported file — a book each, for Scripture)",
    "workspace.metrics.fileColumn": "File",
    "workspace.metrics.acceptedAsIsColumn": "Kept as-is",
    "workspace.metrics.byReviewerHeading": "By reviewer",
    "workspace.metrics.byReviewerHint": "(click a row to filter the trend above)",
    "workspace.metrics.disclosure":
      "Metric: character-level normalized edit distance (NED). Only AI drafts approved by a human are included; older edits made before AI draft tracking was added are excluded. Character changes, acceptance, model, prompt version, and reference examples come from this project's private history. Elapsed time runs from when the draft was created to its first approval and may include time away from the editor.",

    // -- App.tsx: SyncFreezeOverlay --
    "workspace.syncFreezeOverlay": "Merging incoming changes…",

    // -- AgentDockPanel: "Summarize book/chapter" quick-action buttons above
    // the dock's agent chat, shown only for scripture files --

    // -- AiModelConsentDialog --
    "workspace.aiConsent.downloadTitle": "Download {model}?",
    "workspace.aiConsent.downloadProgressNote":
      "While the model downloads, you'll see a progress percentage on the cell. The page won't reload.",
    "workspace.aiConsent.oncePerBrowser": "You'll only see this prompt once per browser.",
    "workspace.aiConsent.enableAllButton": "Enable all on-device AI models",
    "workspace.aiConsent.justThisButton": "Just {model}",
    "workspace.aiConsent.sizeNote":
      "One-time download of about {size} MB — it stays on this device.",
    "workspace.aiConsent.learnMore": "Learn more",
    "workspace.aiConsent.genericModelName": "AI model",

    // -- AiModelDownloadChip (toasts) --
    "workspace.aiDownloadChip.readyToUse": "ready to use",
    "workspace.aiDownloadChip.runsInBackground": "Runs in the background — keep working as normal.",
    "workspace.aiModelToast.downloading": "Downloading AI models",
    "workspace.aiModelToast.loading": "Loading AI model",
    "workspace.aiModelToast.loadingNamed": "Loading {model} model",
    "workspace.aiModelToast.loadingMany": "Loading AI models",
    "workspace.aiModelToast.starting": "starting…",
    "workspace.aiModelToast.downloadFailed": "AI model download failed",
    "workspace.aiModelToast.downloadFailedNamed": "{model} download failed",
    "workspace.aiModelToast.modelProgress": "{model} {progress}",
    "workspace.aiModelToast.downloadDetail": "{progress}. Runs in the background — keep working as normal.",

    // -- AiSetupDialog --
    "workspace.aiSetup.teamProviderLocked":
      "The AI provider and model are set for the whole project. Only {role} can change them. You can still pick your own provider in Preferences.",
    "workspace.aiSetup.title": "Set up AI",
    "workspace.aiSetup.description":
      "Choose once how this project drafts. You can change it later in settings.",
    "workspace.aiSetup.fullSettingsLink": "Full settings →",
    "workspace.aiSetup.frontierDescriptionSignedIn":
      "Aquilla's hosted model with your {username} login. Billed as Aquilla usage.",
    "workspace.aiSetup.projectKeyLabel": "This project's API key",
    "workspace.aiSetup.projectKeyDescription":
      "Your OpenRouter or compatible key for this project on this device. Not shared with teammates, and not used on other projects.",
    "workspace.aiSetup.overrideDescription":
      "Use the endpoint already saved in Preferences ({endpoint}). Default for this browser; this project's API key beats it.",
    "workspace.aiSetup.overrideMissingError": "No personal override is saved in Preferences.",
    "workspace.aiSetup.overrideNeedsKey":
      "That override still needs an API key. Add it in Preferences, or choose this project's API key.",

    // -- ApiKeyField --
    "workspace.apiKeyField.saveAcrossProjects": "Save across my projects (this browser)",
    "workspace.apiKeyField.forgetSavedKey": "Forget saved key",

    // -- AssignModal --
    "workspace.assignModal.canModalVerb": "can",

    // -- AudioRecorder/DurationBar --
    "workspace.durationBar.targetLabel": "target {time}",
    // AQU-646: how far past the window a take has run.
    "workspace.durationBar.overBy": "+{seconds}s",

    // -- CellAiStatusPopover --
    "workspace.aiStatusPopover.technicalDetail": "Technical details",

    // -- InlineAiError --
    "workspace.inlineAiError.showDetailsAriaLabel": "Show error details: {line}",

    // -- CellTranscribeBadge --
    "workspace.transcribeBadge.loadShort": "load",
    // ── AQU-2740: copy that was hard-coded in English at the call site ──
    "workspace.transcribeBadge.loadingModelNote": "Loading transcription model…",
    "workspace.transcribeBadge.downloadingModelNote": "Downloading transcription model ({percent}%)…",
    "workspace.transcribeBadge.transcribingPill": "transcribing",
    "workspace.transcribeBadge.changeModel": "Change model",
    "workspace.transcribeBadge.waitingForModelPill": "waiting for model",
    "workspace.transcribeBadge.waitingForModelTooltip":
      "Waiting for the zero-shot model to start. This take is transcribed as soon as it is ready.",
    "workspace.transcribeBadge.failed": "Transcription failed",
    // {words} is a pre-pluralized fragment (reuses the identical
    // terminology.candidates.ngramLength "{count} word(s)" plural form) —
    // not re-pluralized here.
    "workspace.transcribeBadge.doneTooltip": "Transcribed {words} in {secs}s",
    "workspace.transcribeBadge.wordCountShort": "{count}w",

    // -- CellTranscriptPreview --
    "workspace.transcriptPreview.transcribeAgain": "Transcribe again",
    "workspace.transcriptPreview.useAsText": "Use as the text",
    // AQU-2733: the card's headline, saying plainly the words are the app's
    // own automatic transcript, not a person's.
    "workspace.transcriptPreview.headingStale": "You changed the text after recording",
    "workspace.transcriptPreview.headingMatch": "Your recording matches your text",
    "workspace.transcriptPreview.headingDiffers": "The automatic transcript doesn't match the text",
    "workspace.transcriptPreview.headingNoText": "Automatic transcript",
    // AQU-2733 (Sam, Nov 27): a person corrected it; it is theirs now.
    "workspace.transcriptPreview.headingCorrected": "Corrected transcript",
    "workspace.transcriptPreview.confirmReplaceEdited": "This transcript was edited by hand. Replace it with a new automatic transcript?",
    "workspace.transcriptPreview.confirmReplaceEditedMany": plural({
      one: "{count} of these transcripts was edited by hand. Replace it with a new automatic transcript? Cancel keeps it and transcribes the rest.",
      other: "{count} of these transcripts were edited by hand. Replace them with new automatic transcripts? Cancel keeps them and transcribes the rest.",
    }),

    // -- ErrorBoundary --
    "workspace.errorBoundary.reload": "Reload",
    "workspace.errorBoundary.offlineTitle": "Connect to load this screen",
    "workspace.errorBoundary.offlineDescription": "This screen needs files that are not available offline yet. Reconnect, then reload to try again.",
    "workspace.errorBoundary.reconnectedDescription": "Your browser is back online. Reload to try loading this screen again.",
    // AQU-1405. Painted over the page for the moment between a stale-chunk
    // failure and the automatic reload that recovers from it.
    "workspace.updateNotice.reloading": "Updating {app}…",

    // -- GenerateOverwriteDialog --
    "workspace.generateOverwrite.dontAskAgain": "Don't ask again when replacing a translation",

    // -- HelpMenu --
    "workspace.helpMenu.homepage": "Homepage",

    // -- InactiveProjectBanner --
    "workspace.inactiveBanner.ariaLabel": "This project is inactive",
    "workspace.inactiveBanner.message": "{name} is inactive — it cannot be edited until reactivated.",
    "workspace.inactiveBanner.reactivate": "Reactivate",
    "workspace.inactiveBanner.reactivating": "Reactivating…",

    // -- InterlinearAlignmentPanel (heading reuses editor.bt.alignment) --
    "workspace.alignment.confirmedBadge": "✓ confirmed",
    "workspace.alignment.rejectedBadge": "✗ rejected",
    "workspace.alignment.helpTooltipShort":
      "Word-level alignment links source and target tokens using a statistical model built from " +
      "your translated cells. Confirm correct alignments to improve future back-translations; " +
      "reject incorrect ones to penalize bad suggestions.",
    "workspace.alignment.insufficientData":
      "Keep translating — word-level alignments become meaningful once more sentences are validated.",
    "workspace.alignment.helpTooltipFull":
      "Word-level alignment: the statistical model links source and target tokens based on your " +
      "translated cells. Confirm correct pairs to teach the glosser; reject wrong ones to penalize " +
      "them. Both actions improve future back-translations. Only high-confidence suggestions are shown.",
    "workspace.alignment.needsConfirmation": "Needs confirmation ({count})",
    "workspace.alignment.confirmAriaLabel":
      "Confirm alignment: {srcToken} translates as {tgtToken}. This teaches the glosser.",
    "workspace.alignment.rejectAriaLabel":
      "Reject alignment: {srcToken} does not translate as {tgtToken}. This penalizes the glosser " +
      "suggestion.",
    // AQU-2261: the ✓ and ✕ hovers' own words, not common.confirm / agent.reject.
    "workspace.alignment.confirmTooltip": "Confirm this alignment",
    "workspace.alignment.rejectTooltip": "Reject this alignment",
    "workspace.alignment.contributorRequired":
      "Contributor or above required to confirm or reject alignments",

    // -- Original-language (Macula Greek/Hebrew) interlinear, AQU-462 --
    "workspace.alignment.originalHeading": "Original language",
    "workspace.alignment.originalSub": "— the Greek/Hebrew words behind this verse",
    "workspace.alignment.originalHelpTooltip":
      "Every word of the original-language source, with its dictionary form, Strong's number and " +
      "morphology. Where the model can place a word, its rendering in your translation is shown " +
      "beside it. Words matched through the dictionary form are marked — treat those as a hint.",
    "workspace.alignment.originalNoMatch": "no confident match",
    "workspace.alignment.originalViaLemma": "via lemma",
    "workspace.alignment.originalViaLemmaTooltip":
      "Matched through the dictionary form {lemma} rather than the form used in this verse, so it " +
      "is a weaker guess than a direct match.",

    // -- OfflineBanner --
    "workspace.offlineBanner.message": "You're offline — changes are queued and will sync when you reconnect.",

    // -- PeerPresence: live-collaborator avatar stack --
    "workspace.peerPresence.onlineCount": plural({ one: "{count} online", other: "{count} online" }),
    "workspace.peerPresence.collaboratorsOnlineTooltip": plural({
      one: "{count} collaborator online",
      other: "{count} collaborators online",
    }),

    // -- ProjectAssignedToMe --
    "workspace.assignedToMe.heading": "My assignments",
    "workspace.handedOut.heading": "Handed out by you",
    "workspace.handedOut.assignee": "To {username}",
    "workspace.assignedToMe.cellsProgress": plural(
      { one: "{done}/{total} cell", other: "{done}/{total} cells" },
      "total",
    ),

    // -- ProjectCard (badge/aria-label reuses org.projectOverview.inactiveBadge,
    // org.orgProjectsDataTable.actionsColumnSrOnly, comments.file.deletedBadge,
    // common.restore, search.expanded.fileCount) --
    "workspace.projectCard.inactiveTooltip": "This project is inactive and cannot be edited until reactivated",
    "workspace.projectCard.yourRoleTooltip": "Your role on this project",
    "workspace.projectCard.moveToTrash": "Move to trash",
    "workspace.projectCard.awaitingSetup": "Awaiting setup",
    "workspace.projectCard.awaitingSetupBy": "Awaiting setup by {maintainer}",
    "workspace.projectCard.languagesNotSet": "Languages not set",

    // -- SourceSelectionToolbar --
    "workspace.sourceSelection.viewTerm": "View term",
    "workspace.sourceSelection.askAi": "Ask AI",
    "workspace.sourceSelection.addToTermbase": "Add to terminology",

    // -- StatusBar --
    "workspace.statusBar.summary": "{total} cells · {translated} translated {pct}",
    "workspace.statusBar.healthAria": "Project health: {percent}%",
    "workspace.statusBar.healthTitle": "Project health",
    "workspace.statusBar.unvalidatedBadge": "{count} unvalidated",
    "workspace.statusBar.audioSummary": "{total} lines · {translated} recorded {pct}",
    "workspace.statusBar.unvalidatedAudioBadge": "{count} recorded, not validated",
    "workspace.statusBar.audioValidatedBadge": "{count} audio validated",
    // AQU-2862: the text twins of the two audio badges, used instead of
    // unvalidatedBadge and terminology.livingMemory.validatedCount when the
    // footer shows audio badges too, so "validated" never means either kind.
    "workspace.statusBar.textUnvalidatedBadge": "{count} translated, not validated",
    "workspace.statusBar.textValidatedBadge": "{count} text validated",
    // Media redesign: the footer of a language that delivers Text and audio
    // counts the lines done on both halves, and says what is left of each.
    "workspace.statusBar.bothSummary": "{total} lines · {done} done {pct}",
    "workspace.statusBar.textLeftBadge": "Text left: {count}",
    "workspace.statusBar.audioLeftBadge": "Audio left: {count}",
    // AQU-2655: the file's checks are still running in the background; {count}
    // is how many cells they have not reached yet.
    "workspace.statusBar.checking": "Checking… {count} left",

    // -- UpdateBanner --
    "workspace.updateBanner.updateAvailable": "Update available",
    "workspace.updateIndicator.short": "Update",
    "workspace.updateIndicator.tooltip": "A newer version is available. Click to reload now, or it loads the next time you leave the editor.",

    // -- ProjectWorkspace: legacy-measure batch toast (pre-merge takes with
    // no captured duration; "Measure all" runs a fix-it batch) --
    "workspace.legacyMeasure.partialSuccessToast": plural(
      {
        one: "Measured {measured} recording; {failed} could not be measured — re-record to fix those.",
        other: "Measured {measured} recordings; {failed} could not be measured — re-record to fix those.",
      },
      "measured",
    ),
    "workspace.legacyMeasure.successToast": plural(
      { one: "Measured {measured} recording.", other: "Measured {measured} recordings." },
      "measured",
    ),

    // -- WorkspaceSkeleton --
    "workspace.skeleton.loadingProject": "Loading project",

    // -- audio/DenoiseButton --
    "workspace.denoise.removedBadge": "Noise removed",
    "workspace.denoise.revertButton": "Revert",

    // -- chat/ChatComposer (Send reuses autopilot.steering.send, Stop reuses common.stop) --
    "workspace.chatComposer.queueMessage": "Queue message",
    "workspace.chatComposer.queueInfo": "Sends when the current run finishes.",

    // -- chat/ChatMarkdown --
    "workspace.chatMarkdown.copyCode": "Copy code",
    "workspace.chatMarkdown.image": "[image]",
    "workspace.chatMarkdown.imageAlt": "[image: {alt}]",

    // -- onboarding/steps/OrgStep --
    "workspace.orgStep.emailsPlaceholder": "alex@example.com, sam@example.com",

    // -- timeline/LinkVideoTimingDialog --
    "workspace.linkVideoTiming.title": "Linking a film makes this file follow its source",
    "workspace.linkVideoTiming.description":
      "This file follows its recordings. A file with a film starts on following its source, so " +
      "once the film is linked its lines keep the film's times and the film plays. No recordings " +
      "or times change. A project lead can switch it back under Timing, and clearing the film does too.",
    "workspace.linkVideoTiming.linkAnyway": "Link the film",

    // -- timeline/TimingModeChangedDialog --
    "workspace.timingModeChanged.title": "Timing changed",
    "workspace.timingModeChanged.description":
      "A project lead switched this file's timing from {from} to {to}. The Media timeline now " +
      "follows the new choice — recordings and times are untouched.",


    // -- timeline/TimelineCard --
    "workspace.timelineCard.camLabel": "cam {state}",

    // -- timeline/TimelineChipStrip --
    "workspace.chipStrip.selectClipPrompt": "Select a clip to see its timing.",
    "workspace.chipStrip.sourceLabel": "Source:",
    "workspace.chipStrip.targetLabel": "Target:",
    "workspace.chipStrip.diffLabel": "Diff:",
    // COMEANDSEE batch 1 (board 9): a line's readout, and its paired reference lines'.
    "workspace.chipStrip.heardRange": "Line {number}: {range}",
    "workspace.chipStrip.subtitleRange": "Paired {first}: {range}",
    "workspace.chipStrip.subtitlesRange": "Paired {first}–{last}: {range}",
    "workspace.chipStrip.startOverlapTooltip": "This target audio starts during the previous verse's target audio",
    "workspace.chipStrip.startOverlapValue": "Start overlap: −{sec}s",
    "workspace.chipStrip.endOverlapTooltip": "This target audio runs into the next verse's target audio",
    "workspace.chipStrip.endOverlapValue": "End overlap: −{sec}s",
    "workspace.chipStrip.eitherOverlapTooltip": "This target audio overlaps a neighboring verse's target audio",
    "workspace.chipStrip.overlapValue": "Overlap: −{sec}s",
    "workspace.chipStrip.speakerLabel": "Speaker",
    "workspace.chipStrip.durationDiffTooltip": "Source duration − target duration",
    "workspace.chipStrip.durationDiffTooltipWithDetail": "Source duration − target duration · {detail}",
    "workspace.chipStrip.diffStartDetail": "Start: {value}",
    "workspace.chipStrip.diffEndDetail": "End: {value}",
    "workspace.chipStrip.pieceCount": plural({
      one: "{count} piece",
      other: "{count} pieces",
    }),

    // -- timeline/TargetAudioLane --
    "workspace.targetAudioLane.previewTooLong":
      "This take is too long to preview here — play the timeline instead.",
    "workspace.targetAudioLane.previewTooLarge": "This take is too big to preview yet.",
    "workspace.targetAudioLane.previewTooLargeDetail":
      "Its length has never been measured, so it cannot be prepared for preview. Run Measure all from the file menu and try again.",
    "workspace.targetAudioLane.previewUnavailable": "This take cannot be previewed.",
    "workspace.targetAudioLane.overlapsNext": "Overlaps the next dub",
    "workspace.targetAudioLane.overlapsPrevious": "Overlaps the previous dub",
    "workspace.targetAudioLane.recordAudio": "Record audio for this line",
    "workspace.targetAudioLane.slotMenu": "Record or make speech for this line",
    "workspace.targetAudioLane.slotMenuPicked": "Record or make speech for this line (picked)",
    "workspace.targetAudioLane.slotMenuRecord": "Record",
    "workspace.targetAudioLane.slotMenuMakeSpeech": "Make speech",
    // AQU-646 stage 5: the other corner of the same chip.
    "workspace.targetAudioLane.playClip": "Play this clip",
    "workspace.targetAudioLane.takeValidated": "This take is validated",
    "workspace.targetAudioLane.takeValidatedByYou": "You have validated this take",
    "workspace.targetAudioLane.runsPastSectionTooltip": "Runs {sec}s past the section",
    "workspace.targetAudioLane.drawnShortNeighboringDubsStay":
      "Drawn short at rest so the neighboring dubs stay reachable",
    "workspace.targetAudioLane.drawnShortPreviousDubStays":
      "Drawn short at rest so the previous dub stays reachable",
    "workspace.targetAudioLane.drawnShortNextDubStays":
      "Drawn short at rest so the next dub stays reachable",

    // -- ui/data-table --
    "workspace.dataTable.noResults": "No results.",

    // -- voice/CastGutterVoice --
    "workspace.castGutterVoice.scopeLegend": "Use this voice for",
    "workspace.castGutterVoice.scopeLine": "This line",
    "workspace.castGutterVoice.scopeFile": "Every «{name}» line in this file",
    "workspace.castGutterVoice.scopeFileCount": plural({
      one: "Every «{name}» line in this file ({count})",
      other: "Every «{name}» line in this file ({count})",
    }),
    "workspace.castGutterVoice.scopeEverywhere": "Every «{name}» line, in every episode",
    "workspace.castGutterVoice.clearOneFileAtATime": "Choose this line or this file to remove a character.",

    // -- hooks/useOpenWorkspace --
    "workspace.openWorkspace.openingProject": "Opening project",

    // -- lib/progress/file-sort (per-file breakdown sort-mode picker on
    // ProjectOverview) --
    "workspace.fileSort.lastUpdated": "Last updated",
    "workspace.fileSort.canonical": "Canonical order",
    "workspace.fileSort.alphabetical": "Alphabetical",

    // -- AQU-1392: volume-analysis report (AnalysisReportDialog) --
    "workspace.analysis.action": "Analyze word counts",
    "workspace.analysis.title": "Analysis — {label}",
    "workspace.analysis.starting": "Reading source text…",
    "workspace.analysis.progress": "Analyzing file {done} of {total}…",
    "workspace.analysis.col.band": "Match band",
    "workspace.analysis.col.segments": "Segments",
    "workspace.analysis.col.words": "Words",
    "workspace.analysis.col.pct": "% of words",
    "workspace.analysis.col.rate": "Rate",
    "workspace.analysis.col.weighted": "Weighted words",
    "workspace.analysis.totalSegments": "Segments",
    "workspace.analysis.totalWords": "Total words",
    "workspace.analysis.weightedWords": "Weighted words",
    "workspace.analysis.saving": "Saving",
    "workspace.analysis.exportCsv": "Export CSV",
    "workspace.analysis.unpopulatedNote":
      "Translation-memory, in-context-exact and machine-translation bands read zero because nothing fills them yet — they are listed so the rate card stays complete.",
    "workspace.analysis.ratesNote": "Rates are the defaults and are not editable yet.",
    "workspace.analysis.skipped": "Source text could not be read for: {names}. Those files are not in the totals.",
    // AQU-2426: a mic take waiting out the hourly limit.
    "workspace.transcribeBadge.waitingForLimitPill": "Waiting at the limit",
    "workspace.transcribeBadge.waitingForLimitTooltip": "Transcription takes up to 60 requests every 15 minutes for each person. This take waits and transcribes by itself once the limit allows.",
    // AQU-3025: GenerateOverwriteDialog.tsx and AnalysisReportDialog.tsx.
    "workspace.generateOverwrite.validatedTitle": "Replace validated translation?",
    "workspace.generateOverwrite.title": "Replace existing translation?",
    "workspace.generateOverwrite.validatedBody": "This cell is validated — replacing it clears the validation. The current text is preserved in cell history and can be recovered.",
    "workspace.generateOverwrite.body": "Replace the existing translation? The current text is preserved in cell history and can be recovered.",
    "workspace.analysis.band.repetition": "Repetitions",
    "workspace.analysis.band.internalFuzzy": "Internal fuzzy {range}",
    "workspace.analysis.band.tmFuzzy": "TM fuzzy {range}",
    "workspace.analysis.band.tmExact": "TM {percent}",
    "workspace.analysis.band.inContext": "In-context exact ({percent})",
    "workspace.analysis.band.mt": "Machine translation",
    // AQU-3025: the word-count report's first band.
    "workspace.analysis.band.new": "New",
    // AQU-3025
    "workspace.errorBoundary.updatedTitle": "App updated — reload needed",
    "workspace.errorBoundary.updatedDescription": "A new version of the app was deployed. Your work is saved locally — reload to pick it up.",
    "workspace.errorBoundary.crashedDescription": "An unexpected error occurred. Your work is saved locally — reload to continue.",
    "workspace.denoise.unsupported": "Noise removal isn't supported in this browser",
    "workspace.denoise.remove": "Remove noise",
    "workspace.denoise.removing": "Removing noise…",
    "workspace.denoise.retry": "Retry noise removal",
    "workspace.timelineAddMedia.unsupportedFormat": "\"{name}\" isn't a supported audio/video format.",
    "workspace.targetAudioLane.recordedTake": "Recorded take",
    "workspace.targetAudioLane.length": "{sec}s",
    "workspace.targetAudioLane.lengthVersusOriginal": "{sec}s — {ratio}× the original",
  },
  context: {
    _context: {
      description:
        "Project workspace chrome outside any one feature: the project shell, project " +
        "cards and creation dialog, member typeahead, audio/video timeline lanes, " +
        "post-edit metrics, and the connectivity/update banners. Seen constantly by " +
        "every translator using the product, usually out of the corner of the eye — " +
        "favour short, concrete wording over explanatory sentences.",
      screenshot: "workspace-nav",
    },
    keys: {
      "workspace.transcribeBadge.loadingModelNote": {
        description:
          "Note shown when the user clicks the amber pill on a recording while the speech-to-text model is still loading in the browser, before it can transcribe.",
      },
      "workspace.transcribeBadge.downloadingModelNote": {
        description:
          "Note shown when the user clicks the amber pill on a recording while the speech-to-text model is downloading into the browser, before it can transcribe.",
        placeholders: {
          percent: "Whole number from 0 to 100: how much of the model has downloaded. Keep the % sign after it as your language writes percentages.",
        },
      },
      "workspace.diarize.discardWarning": {
        description:
          "Body of the browser confirm() shown before diarizing a file that already " +
          "has work on it. Ends in a question because the dialog's buttons answer " +
          "it. DISCARD is capitalised deliberately — it is the word that stops " +
          "someone clicking through — and the recommended order is stated before " +
          "the question.",
        placeholders: {
          count: "How many sections would lose their transcription or translation.",
        },
      },
      "workspace.outbox.staleRejected": {
        description:
          "Amber banner above the editor after the server refused queued edits " +
          "that a newer edit from another session had overtaken. Full sentence " +
          "with a period. States the cause, not blame.",
        placeholders: {
          count: "How many queued changes were rejected.",
        },
      },
      "workspace.refused.banner": {
        description: "Red banner in the workspace after the server refused one or more changes.",
        placeholders: {
          count: "How many changes were refused.",
          reason: "A complete translated sentence, one of workspace.refused.reason.*, with its own full stop.",
        },
      },
      "workspace.refused.fileDelete": {
        description: "Toast when the server refused to delete a file.",
        placeholders: {
          reason: "A complete translated sentence, one of workspace.refused.reason.*, with its own full stop.",
        },
      },
      "workspace.refused.fileDeleteNoReason": {
        description: "Toast when the server refused to delete a file and gave no reason.",
      },
      "workspace.refused.reason.fileScope": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person was not assigned to this file.",
      },
      "workspace.refused.reason.mainLane": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person was not assigned to the project's main target language.",
      },
      "workspace.refused.reason.lane": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person was not assigned to this target language.",
        placeholders: {
          lane: "The language's name as the project typed it, not translated.",
        },
      },
      "workspace.refused.reason.scope": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). 'It' is the change; 'lanes' are the project's target languages.",
      },
      "workspace.refused.reason.selfValidation": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person tried to validate a translation they wrote.",
      },
      "workspace.refused.reason.editNotSaved": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person validated a translation before it reached the server.",
      },
      "workspace.refused.reason.selfValidationAudio": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person tried to validate a recording they made.",
      },
      "workspace.refused.reason.recordingNotSaved": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person validated a recording before it reached the server.",
      },
      "workspace.refused.reason.removeOthersValidation": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). Maintainer is the project role.",
      },
      "workspace.refused.reason.roleValidate": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person's role is too low to validate.",
      },
      "workspace.refused.reason.roleEdit": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person's role is too low to edit translations.",
      },
      "workspace.refused.reason.roleComment": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person's role is too low to comment.",
      },
      "workspace.refused.reason.roleChangeComments": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person's role is too low to edit, delete or resolve comments.",
      },
      "workspace.refused.reason.roleOther": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person's role is too low for some other change.",
      },
      "workspace.refused.reason.allowlist": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The project names the people who may validate, and this person is not one of them.",
      },
      "workspace.refused.reason.accessChanged": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). The person's role was lowered during the session.",
      },
      "workspace.refused.reason.laneMissing": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). A lane is one of the project's target languages. Its name is not given on purpose.",
      },
      "workspace.refused.reason.laneArchived": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). A lane is one of the project's target languages.",
        placeholders: {
          lane: "The language's name as the project typed it, not translated.",
        },
      },
      "workspace.refused.reason.laneArchivedNoName": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). A lane is one of the project's target languages; this one has no name.",
      },
      "workspace.refused.reason.notGiven": {
        description:
          "Whole sentence, past tense, in the place of the reason when the server refused the change without saying why. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused).",
      },
      "workspace.refused.reason.other": {
        description:
          "Whole sentence, past tense: why the server refused the change. Shown after a sentence saying what was not saved (workspace.refused.banner, workspace.refused.fileDelete, comments.drawer.submitRefused). Fallback for a refusal the app has no sentence for.",
        placeholders: {
          reason: "The server's own text, in English, not translated.",
        },
      },
      "workspace.offline.conflictToast": {
        description:
          "Title of the toast shown in the Tauri desktop app when one or more " +
          "translations queued while offline lost to a newer edit from someone " +
          "else on reconnect (AD-2 head CAS). Paired with a 'Dismiss' action " +
          "(workspace.offline.conflictDismiss) that hides the toast; each line keeps " +
          "its warning sign. Full sentence with a period. States the cause, not blame.",
        placeholders: {
          count: "How many translations couldn't sync.",
        },
      },
      "workspace.offline.conflictToastCells": {
        description:
          "Second line of the offline-conflict toast (workspace.offline.conflictToast), " +
          "naming the lines whose offline edit lost, so the user can find them. " +
          "Full sentence with a period.",
        placeholders: {
          cells: "Comma-separated line references, e.g. 'GEN 1:1, GEN 1:3'.",
        },
      },
      "workspace.offline.conflictToastCellsMore": {
        description:
          "Same as workspace.offline.conflictToastCells when more lines lost than " +
          "the toast lists by name. Full sentence with a period.",
        placeholders: {
          cells: "Comma-separated line references, e.g. 'GEN 1:1, GEN 1:3, GEN 2:4'.",
          count: "How many further lines are not named.",
        },
      },
      "workspace.offline.conflictToastCellsUnnamed": {
        description:
          "Replaces workspace.offline.conflictToastCells when none of the affected " +
          "lines has a reference (such as a verse number) to name. Full sentence with a period.",
      },
      "workspace.offline.conflictYourVersion": {
        description:
          "Label above the user's own offline text in the note that opens from the " +
          "warning sign on a line whose offline edit lost to someone else's. Short noun phrase.",
      },
      "workspace.offline.conflictOpenHistory": {
        description:
          "Button in that note; opens the line's edit history, where the user can " +
          "restore their offline version. Short imperative.",
      },
      "workspace.offline.leaderStalledToast": {
        description:
          "Title of a persistent warning toast in the Tauri desktop app when the " +
          "on-device storage stops saving edits (its background worker died). " +
          "Paired with a 'Restart app' action (workspace.offline.leaderStalledRestart). " +
          "Two full sentences with periods. Plain language — no 'worker', 'store' " +
          "or 'sync' jargon.",
      },
      "workspace.offline.leaderStalledBackedUpToast": {
        description:
          "Replaces workspace.offline.leaderStalledToast in the Tauri desktop app " +
          "once the edits the on-device storage hadn't saved were moved to the " +
          "queue that uploads them to the server. Reassures that nothing is lost " +
          "and that restarting fixes offline saving. Paired with a 'Restart app' " +
          "action (workspace.offline.leaderStalledRestart). Three full sentences " +
          "with periods. Plain language — no 'worker', 'store' or 'sync' jargon.",
      },
      "workspace.offline.leaderStalledRestart": {
        description:
          "Action button on the 'changes aren't being saved' toast; quits and " +
          "relaunches the desktop app. Short imperative.",
      },
      "workspace.offline.slowBootToast": {
        description:
          "Title of a persistent warning toast in the Tauri desktop app when the " +
          "on-device storage for offline projects still hasn't opened after 30 " +
          "seconds — usually it's rebuilding after an app update, but it may be " +
          "stuck. Paired with a 'Restart app' action " +
          "(workspace.offline.leaderStalledRestart). Three short sentences with " +
          "periods. Plain language — no 'worker', 'store' or 'sync' jargon.",
      },
      "workspace.offline.bootFailedToast": {
        description:
          "Title of a persistent error toast in the Tauri desktop app when the " +
          "on-device storage for offline projects failed to open (for example, " +
          "the files were still in use). Paired with a 'Restart app' action " +
          "(workspace.offline.leaderStalledRestart); a restart usually fixes it. " +
          "Two short sentences with periods. Plain language — no 'worker', " +
          "'store' or 'sync' jargon.",
      },
      "workspace.offline.preparingToast": {
        description:
          "Title of a progress toast in the Tauri desktop app while the on-device " +
          "copy of the user's offline projects is being rebuilt, usually after " +
          "an app update (seconds, longer on a very large project). {percent} is a whole " +
          "number 0–100 that ticks up; keep the % sign after it. Plain language " +
          "— no 'worker', 'store', 'database' or 'sync' jargon.",
        placeholders: {
          percent: "How far along the rebuild is, a whole number from 0 to 100.",
        },
      },
      "workspace.offline.preparingToastDescription": {
        description:
          "Body of the 'Preparing your offline projects… N%' toast " +
          "(workspace.offline.preparingToast). Reassures the user it's a " +
          "short step that usually follows an update and that their downloaded " +
          "projects open once it finishes. Two short sentences with periods.",
      },
      "workspace.offline.preparingToastSlowDescription": {
        description:
          "Replaces the body of the 'Preparing your offline projects… N%' toast " +
          "(workspace.offline.preparingToast) when the percentage hasn't moved " +
          "for a minute. Reassures the user it isn't stuck and warns that " +
          "restarting would only make it start again from the beginning. Two " +
          "short sentences with periods.",
      },
      "workspace.offline.preparingToastStuckDescription": {
        description:
          "Replaces the body of the 'Preparing your offline projects… N%' toast " +
          "(workspace.offline.preparingToast) when the percentage hasn't moved " +
          "for five minutes. Says it may be stuck and pairs with a 'Restart app' " +
          "button (workspace.offline.leaderStalledRestart); warns the restart " +
          "begins again from the start. Two short sentences with periods.",
      },
      "workspace.offline.newerDataToast": {
        description:
          "Title of a persistent warning toast in the Tauri desktop app when an " +
          "older app version starts on a device whose offline data a newer version " +
          "wrote, so offline projects are switched off until the user updates. " +
          "Edits still reach the server while online. Two full sentences with " +
          "periods. Plain language — no 'store', 'generation' or 'sync' jargon.",
      },
      "workspace.update.readyToast": {
        description:
          "Title of a persistent toast in the Tauri desktop app when a new app " +
          "version has been downloaded and every offline change has reached the " +
          "server. Paired with a 'Restart to update' action " +
          "(workspace.update.restartToUpdate). Full sentence with a period.",
        placeholders: {
          version: "The new app version number, e.g. 1.4.0.",
        },
      },
      "workspace.update.restartToUpdate": {
        description:
          "Action button on the 'update ready' toast; quits the desktop app, " +
          "installs the update and relaunches. Short imperative.",
      },
      "workspace.update.verificationDetail": {
        description: "Additional update notice when queued edits need admin verification.",
      },
      "workspace.update.stuckDetail": {
        description:
          "Secondary line under the 'update ready' toast title in the Tauri " +
          "desktop app when some changes made on this device still haven't " +
          "been sent to the server. Reassures that updating keeps them. Paired " +
          "with an 'Update now' action (workspace.update.updateAnyway). " +
          "Plain language — no 'queue' or 'sync' jargon.",
        placeholders: {
          count: "How many changes haven't been sent yet.",
        },
      },
      "workspace.update.refusedDetail": {
        description:
          "Secondary line under the 'update ready' toast title in the Tauri " +
          "desktop app when some unsent changes were refused by the server and " +
          "won't send on their own. Must not promise they'll send after the " +
          "update. Paired with an 'Update now' action " +
          "(workspace.update.updateAnyway). Plain language — no 'queue' or " +
          "'sync' jargon.",
        placeholders: {
          count: "How many changes haven't been sent yet.",
        },
      },
      "workspace.update.unknownDetail": {
        description:
          "Secondary line under the 'update ready' toast title in the Tauri " +
          "desktop app when the app couldn't open its local storage to check " +
          "for unsent changes. Reassures that anything not yet sent is kept " +
          "on the device; calm, not a warning, and it must not claim that " +
          "everything was sent. Paired with an 'Update now' action " +
          "(workspace.update.updateAnyway). Plain language — no 'queue', " +
          "'store' or 'sync' jargon.",
      },
      "workspace.update.updateAnyway": {
        description:
          "Action button on the 'changes not sent yet' update toast; installs " +
          "the update and relaunches without waiting. Short imperative. " +
          "Neutral — avoid wording like 'anyway' that suggests a risk.",
      },
      "workspace.update.rolledBackToast": {
        description:
          "Title of a one-time warning toast in the Tauri desktop app after the " +
          "shell discarded a downloaded web update that never finished starting " +
          "and went back to the version that worked. Full sentence with a " +
          "period. Plain language — no 'bundle' or 'rollback' jargon.",
      },
      "workspace.offline.projectUnavailableToast": {
        description:
          "Title of a persistent toast in the Tauri desktop app when the server " +
          "stops letting this device sync a project it downloaded for offline " +
          "use. Full sentence with a period. Plain language — no 'token' or " +
          "'403' jargon.",
        placeholders: {
          name: "The project's name, shown in quotation marks.",
        },
      },
      "workspace.offline.projectUnavailableHint": {
        description:
          "Body of the 'no longer available' toast when nothing is waiting to be " +
          "sent. Lists the likely causes without blame and reassures that the " +
          "local copy is still readable. Two full sentences with periods.",
      },
      "workspace.offline.projectUnavailableQueued": {
        description:
          "Body of the 'no longer available' toast when edits made on this " +
          "device are still waiting to be sent. Warns they can't be delivered and " +
          "that removing the offline copy would lose them. Two full sentences.",
        placeholders: {
          count: "How many unsent changes are on this device.",
        },
      },
      "workspace.offline.projectUnavailableRemove": {
        description:
          "Action button on the 'no longer available' toast; deletes this " +
          "project's copy from the device. Short imperative.",
      },
      "workspace.offline.refusedToast": {
        description:
          "Title of a persistent error toast in the Tauri desktop app when edits " +
          "made offline were refused by the server (e.g. the user's role or the " +
          "language lane changed meanwhile). Paired with 'Retry' and 'Discard' " +
          "buttons. One full sentence with a period. Plain language.",
        placeholders: {
          count: "How many refused changes are on this device.",
        },
      },
      "workspace.offline.refusedRetry": {
        description: "Button on the refused-changes toast; tries sending the changes again. Short imperative.",
      },
      "workspace.offline.refusedDiscard": {
        description:
          "Button on the refused-changes toast that deletes the changes from the " +
          "device (asks to confirm first), and the confirm button itself. Short imperative.",
      },
      "workspace.offline.refusedDiscardConfirm": {
        description:
          "Toast title asking the user to confirm deleting refused offline changes. " +
          "A question, then a short warning sentence.",
        placeholders: {
          count: "How many changes would be deleted.",
        },
      },
      "workspace.offline.refusedKeep": {
        description: "Button that cancels discarding refused changes and keeps them. Short imperative.",
      },
      "workspace.projectCard.deletedBy": {
        description:
          "Trailing fragment appended to the 'Deleted' badge on a project card, " +
          "naming who deleted it. NOT a sentence — it continues the badge and is " +
          "followed by a middle dot and a date, so it keeps its leading space and " +
          "takes no capital and no period.",
        placeholders: {
          name: "Username of the person who deleted the project.",
        },
      },
      "workspace.status.notOnDevice": {
        description:
          "Shown instead of the editor when the project exists only server-side and " +
          "the current browser has no local session for it. {signIn} is a translated " +
          "'Sign in' link (reusing auth.login.submitDefault) rendered inline mid-" +
          "sentence — keep the whole thing as one flowing sentence, not two fragments.",
        placeholders: { signIn: "The 'Sign in' link/button, already translated and rendered as a link." },
      },
      "workspace.status.unreachable": {
        description:
          "Shown instead of the editor when a request for the project failed with a " +
          "server/network error (as opposed to a genuine 404) — the project may still " +
          "exist. Paired with a 'Retry' button (common.retry).",
      },
      "workspace.fileNotFound": {
        description:
          "Toast shown when the address names a file the project does not have, just before the app opens another of its files or its file list.",
      },
      "workspace.status.noAccess": {
        description:
          "The one message shown instead of the project (editor or overview) for " +
          "every refusal: no project with this id, an org member with no grant, a " +
          "non-member, a member whose access was removed. Deliberately does not " +
          "say which, so it never reveals whether a project exists — keep both " +
          "halves of the 'either … or …' and do not split it into two messages. " +
          "{backLink} is a translated 'Back to dashboard' link " +
          "(workspace.backToDashboard) rendered inline right before the final " +
          "period — keep it part of the same sentence.",
        placeholders: { backLink: "The 'Back to dashboard' link, already translated and rendered as a link." },
      },
      "workspace.backToDashboard": {
        description:
          "Link/button text that navigates away from a project error/access screen " +
          "back to the caller's current org dashboard. Reused by the not-on-device, " +
          "no-access and trashed-project screens so every 'return to safety' exit " +
          "reads identically.",
      },
      "workspace.projectSettingsHook.noSessionError": {
        description:
          "Error result surfaced in place of a save-confirmation when useProjectSettings' " +
          "patch() is called with no signed-in session or no resolved project id — a " +
          "mount-order race, not a normal user action. Rare in practice; callers that " +
          "show it should also offer a retry.",
      },
      "workspace.forms.requiredField": {
        description:
          "Generic required-field validation error shown under a text input across many " +
          "different forms (team name, source term, username/email, rule name, …). " +
          "{label} names the specific field, as a short noun phrase — do not translate it " +
          "here; it is passed in as data by each call site.",
        placeholders: {
          label: "The field's short name (e.g. 'Team name') — not translated as part of this key.",
        },
      },
      "workspace.sidebar.collapse": {
        description:
          "Tooltip and accessible name for the icon button in the top-left app " +
          "chrome that collapses the expanded left dock back to its narrow icon " +
          "rail. Mirrors nav.dock.expandSidebar for the opposite direction.",
        screenshot: "workspace-nav",
      },
      "workspace.loadingLanguagesBanner": {
        description:
          "Banner across the top of the editor while the project's target " +
          "languages are still loading. The editor is briefly read-only so an " +
          "edit cannot be saved into the wrong language; it usually lasts a " +
          "second or less.",
        maxLength: 90,
      },
      "workspace.readOnlyGitBanner": {
        description:
          "Banner shown across the top of the editor when the open project was " +
          "imported from a Git repository and cannot be edited from Aquilla yet. " +
          "'git' and 'Phase 2' are technical/roadmap terms — keep 'git' " +
          "untranslated as the tool's name.",
        maxLength: 90,
      },
      "workspace.staleSibling.viewInHistory": {
        description:
          "Button on the stale-edit-conflict banner that opens the affected cell's " +
          "history drawer, where the rejected edit is preserved and can be reviewed.",
        maxLength: 24,
      },
      "workspace.staleSource.message": {
        description:
          "Banner shown when the source text of a cell the user just translated " +
          "changed after they saved their translation — asks them to re-check it " +
          "still matches. Paired with a Dismiss button (common.dismiss).",
      },
      "workspace.focusLock.editingNotice": {
        description:
          "Banner shown when another user claims editing focus on the cell the " +
          "current user is looking at, making the editor read-only for them. " +
          "{user} is that other person's raw user id/handle — not translated, " +
          "just interpolated at the front of the sentence.",
        placeholders: { user: "The other user's id/handle who now holds the edit lock." },
      },
      "workspace.loadingComments": {
        description:
          "Loading-panel label shown while the full-page Comments surface inside " +
          "the workspace shell is being fetched.",
      },
      "workspace.loadingMemory": {
        description:
          "Loading-panel label shown while the full-page Living Memory surface " +
          "inside the workspace shell is being fetched. 'Living Memory' is the " +
          "product name of that surface — keep it aligned with " +
          "terminology.livingMemory.title.",
      },
      "workspace.trash.empty": {
        description:
          "Empty-state text inside the 'Recently deleted' dialog (nav." +
          "sidebarSection.trash) when the project has no soft-deleted files.",
      },
      "workspace.trash.deleteForever": {
        description:
          "Destructive per-row button in the 'Recently deleted' dialog that " +
          "permanently purges a soft-deleted file's data (as opposed to " +
          "common.delete, the everyday delete action elsewhere).",
        maxLength: 24,
      },
      "workspace.trash.joinedInto": {
        description:
          "Shown under a row of the 'Recently deleted' dialog in place of its Restore " +
          "button: the file was a copy from the source project that was joined into " +
          "one of the project's own files (projectSettings.sourceLink.joinButton), so " +
          "restoring it would bring back a second file that no longer follows the source.",
        placeholders: { name: "The project's own file it was joined into \u2014 never translated." },
      },
      "workspace.trash.retentionNote": {
        description:
          "Footer note in the 'Recently deleted' dialog explaining the 30-day " +
          "retention window. Quotes 'Delete forever' (workspace.trash." +
          "deleteForever) verbatim — keep the two consistent if either changes.",
      },
      "workspace.moveToCorpus.dialogTitle": {
        description:
          "Heading of the dialog that assigns a file to a corpus (a named " +
          "grouping of files). Distinct from nav.workspaceActions (WS elsewhere) " +
          "— this is the modal's own title, not a menu item with an ellipsis.",
        screenshot: "confirm-dialog",
      },
      "workspace.moveToCorpus.createOption": {
        description:
          "Select option (and its footer menu item) that switches the move-to-" +
          "corpus dialog into 'type a new corpus name' mode.",
      },
      "workspace.moveToCorpus.corpusNameField": {
        description:
          "Placeholder and accessible name for the free-text input that appears " +
          "when creating a brand-new corpus from the move-to-corpus dialog.",
      },
      "workspace.archivedProject.title": {
        description:
          "Full-screen heading shown instead of the editor when the whole open " +
          "project itself has been archived, not just a file inside it.",
        screenshot: "confirm-dialog",
      },
      "workspace.archivedProject.archivedMessage": {
        description:
          "Body text on the archived-project screen when no record exists of who " +
          "archived the project. Says nothing is lost; the sentence telling the " +
          "reader what to do next follows it (restoreHint or askHint). {name} is " +
          "the project's own name, already quoted by the template.",
        placeholders: { name: "The archived project's display name, already quoted by the template." },
      },
      "workspace.archivedProject.archivedByMessage": {
        description:
          "Body text on the archived-project screen when the archiving user is " +
          "known — same sentence as workspace.archivedProject.archivedMessage " +
          "plus who did it. {name} is already quoted by the template.",
        placeholders: {
          name: "The archived project's display name, already quoted by the template.",
          deletedBy: "The username of whoever archived the project.",
        },
      },
      "workspace.archivedProject.restoreHint": {
        description:
          "Second sentence of the archived-project screen for a reader who may " +
          "restore it (Maintainer or above), beside whom the Restore button is " +
          "drawn.",
      },
      "workspace.archivedProject.askHint": {
        description:
          "Second sentence of the archived-project screen for a reader who may " +
          "NOT restore it, who gets no Restore button — so it names who can " +
          "instead of asking them to do it themselves.",
      },
      "workspace.createDialog.targetChipsHint": {
        description:
          "Field description under the multi-language target-language chip " +
          "input (self-contained shape only), explaining how to add languages " +
          "and that the first one is primary.",
        screenshot: "confirm-dialog",
      },

      "workspace.typeahead.usernameModeTooltip": {
        description:
          "Tooltip on the '@user' mode tab in UsernameTypeahead " +
          "(member-invite inputs across the app), explaining what username mode does.",
        screenshot: "assign-modal",
      },
      "workspace.typeahead.usernameModeLabel": {
        description:
          "Visible label of the username-mode tab, an '@' sigil plus 'user' — " +
          "kept short so the two-tab mode switch stays compact beside the input.",
        maxLength: 10,
        screenshot: "assign-modal",
      },
      "workspace.typeahead.emailModeTooltip": {
        description:
          "Tooltip on the email-mode tab, explaining that picking it " +
          "invites someone by email who may not have an account yet.",
        screenshot: "assign-modal",
      },
      "workspace.typeahead.usernamePlaceholder": {
        description:
          "Placeholder text inside the empty username-search input, when no " +
          "caller-supplied placeholder override is given.",
        screenshot: "assign-modal",
      },
      "workspace.typeahead.verifiedTooltip": {
        description:
          "Tooltip on the small 'verified' badge shown once a typed username " +
          "has been resolved to a real, confirmed account.",
      },
      "workspace.typeahead.verifiedBadge": {
        description:
          "Compact badge text (10px, beside a checkmark icon) confirming the " +
          "typed username resolved to a real account. Lower-case to match its " +
          "small pill styling; distinct from a sentence-case status word.",
        maxLength: 12,
      },
      "workspace.typeahead.needsMorePrefix": {
        description:
          "Hint shown in the empty results dropdown while fewer than 2 " +
          "characters have been typed — search hasn't fired yet.",
        screenshot: "assign-modal",
      },
      "workspace.typeahead.allMatchesAlreadyMembers": {
        description:
          "Empty-state text shown when every server search result for the " +
          "typed text is already excluded (already a member/assignee).",
        screenshot: "assign-modal",
      },
      "workspace.typeahead.checkingExactMatch": {
        description:
          "Transient status shown while re-checking an unscoped exact-username " +
          "lookup after the scoped search came back with no matches.",
      },
      "workspace.typeahead.exactMatchFound": {
        description:
          "Shown when the scoped search found nothing but an unscoped exact-" +
          "username lookup found a real account outside the caller's org/" +
          "project. {username} is that account's username, rendered in bold.",
        placeholders: { username: "The matched username, rendered as bold markup." },
        screenshot: "assign-modal",
      },
      "workspace.typeahead.addUser": {
        description:
          "Button that adds the exact-match user found by workspace.typeahead." +
          "exactMatchFound. {username} is that user's username.",
        placeholders: { username: "The username to add." },
      },
      "workspace.typeahead.alreadyMember": {
        description:
          "Shown instead of an Add button when the exact-match user found is " +
          "already excluded (already a member/assignee). {username} is that " +
          "user's username.",
        placeholders: { username: "The username that is already a member." },
      },
      "workspace.typeahead.noUserNamed": {
        description:
          "Shown when the unscoped exact lookup confirms no account exists " +
          "with the typed name at all. {query} is the user's own typed text, " +
          "already quoted by the template.",
        placeholders: { query: "The typed username, already quoted by the template." },
        screenshot: "assign-modal",
      },
      "workspace.typeahead.noAccountWithEmail": {
        description:
          "Shown when the typed text is an email address and the scoped " +
          "lookup returns no match — the email counterpart of " +
          "workspace.typeahead.noUserNamed. AQU-2638: the lookup only matches " +
          "VERIFIED addresses, and it answers the same whether an account uses " +
          "the address without having verified it or no account uses it at all, " +
          "so this one sentence has to be true in both cases — say that no " +
          "account has VERIFIED the address, never that none uses it. It names " +
          "the three ways forward: add by username, send an invite link, or ask " +
          "the person to verify the address in their account settings. {query} " +
          "is the typed address, not quoted by the template.",
        placeholders: { query: "The typed email address." },
        screenshot: "assign-modal",
      },
      "workspace.typeahead.emailAlsoWorksHint": {
        description:
          "Hint under the add-member username field, shown only where the " +
          "server will resolve an email to an account, telling the person " +
          "they can type an email address when they don't know the username.",
        screenshot: "assign-modal",
      },
      "workspace.typeahead.inviteByEmailInstead": {
        description:
          "Fallback link offered after a username search dead-ends, switching " +
          "the input to email-invite mode. Shown in two different dead-end " +
          "states (confirmed no such user; lookup inconclusive) with identical " +
          "wording both times.",
        screenshot: "assign-modal",
      },
      "workspace.typeahead.noScopedMatch": {
        description:
          "Shown when the exact-username lookup itself failed (network/" +
          "endpoint error) so existence could not be confirmed either way — " +
          "distinct from workspace.typeahead.noUserNamed, which is a definite miss.",
        screenshot: "assign-modal",
      },
      "workspace.typeahead.addByExactUsername": {
        description:
          "Button offered when the exact-lookup result is inconclusive " +
          "(unscoped search failed or errored), letting the caller stage the " +
          "typed text as-is and verify it server-side on submit. {query} is " +
          "the typed username, already quoted by the template.",
        placeholders: { query: "The typed username, already quoted by the template." },
        screenshot: "assign-modal",
      },
      "workspace.typeahead.searchUnavailable": {
        description:
          "Shown when the whole search request failed (not just the exact-" +
          "match fallback) — reassures that the username will still be " +
          "checked when the form is submitted.",
        screenshot: "assign-modal",
      },

      "workspace.metrics.nedLabel.minimal": {
        description:
          "Lowest effort-level bucket for post-edit magnitude (NED < 10%): the " +
          "AI draft was accepted nearly unchanged. Shown as a badge and as a " +
          "parenthetical beside a reviewer's average percentage.",
      },
      "workspace.metrics.nedLabel.light": {
        description: "Effort-level bucket for NED 10-30%: light editing of the AI draft.",
      },
      "workspace.metrics.nedLabel.moderate": {
        description: "Effort-level bucket for NED 30-60%: moderate editing of the AI draft.",
      },
      "workspace.metrics.nedLabel.heavy": {
        description: "Effort-level bucket for NED 60-85%: heavy editing of the AI draft.",
      },
      "workspace.metrics.nedLabel.completeRewrite": {
        description:
          "Highest effort-level bucket for post-edit magnitude (NED ≥ 85%): the " +
          "AI draft was effectively discarded and rewritten by hand.",
      },
      "workspace.metrics.weekBarLabel": {
        description:
          "Label inside one week's bar in the post-edit-metrics weekly trend " +
          "chart, stating that week's average edit magnitude. {pct} is an " +
          "already-formatted percentage (e.g. '42%'). 'NED' (normalized edit " +
          "distance) is this feature's fixed technical term — keep it " +
          "untranslated, as in workspace.metrics.disclosure.",
        placeholders: { pct: "Already-formatted percentage, e.g. '42%'." },
      },
      "workspace.metrics.approvalsColumn": {
        description:
          "Column heading in the by-reviewer table: how many drafts this " +
          "person approved. Plural noun, sibling of the Reviewer and Avg-edit-" +
          "distance columns.",
      },
      "workspace.metrics.avgEditDistanceColumn": {
        description:
          "Column heading in the by-reviewer table for a reviewer's average " +
          "post-edit magnitude (NED), shown as a percentage plus effort-level word.",
      },
      "workspace.metrics.emptyNoData.title": {
        description:
          "Empty-state heading when the project has zero recorded post-edit " +
          "pairs yet (as opposed to a load error or a non-cloud project).",
      },
      "workspace.metrics.emptyNoData.description": {
        description: "Empty-state body explaining how post-edit pairs get recorded, under workspace.metrics.emptyNoData.title.",
      },
      "workspace.metrics.emptyError.title": {
        description: "Empty-state heading when fetching the post-edit metrics failed.",
      },
      "workspace.metrics.emptyError.description": {
        description: "Empty-state body under workspace.metrics.emptyError.title, suggesting a retry.",
      },
      "workspace.metrics.emptyNoCloud.title": {
        description:
          "Empty-state heading shown when the open project isn't cloud-synced, " +
          "so no post-edit history exists to measure.",
      },
      "workspace.metrics.emptyNoCloud.description": {
        description: "Empty-state body under workspace.metrics.emptyNoCloud.title.",
      },
      "workspace.metrics.cardTitle": {
        description:
          "Heading of the post-edit AI metrics card in Project Settings, " +
          "reachable via the 'AI Metrics' nav entry.",
        screenshot: "project-settings",
      },
      "workspace.metrics.cardSubtitle": {
        description:
          "One-line explanation under the card title, of what the metric " +
          "measures. Followed immediately by workspace.metrics.nedScale in the " +
          "same paragraph (italicized).",
        screenshot: "project-settings",
      },
      "workspace.metrics.nedScale": {
        description:
          "Italicized clause completing workspace.metrics.cardSubtitle's " +
          "sentence, anchoring the 0-100% edit-magnitude scale with its two " +
          "endpoints.",
        screenshot: "project-settings",
      },
      "workspace.metrics.overallAvgNedLabel": {
        description:
          "Caption under the first summary stat tile (a percentage): the " +
          "project-wide average post-edit magnitude. Lower-case, small caption " +
          "under a large number — sibling of the other stat-tile captions.",
      },
      "workspace.metrics.approvedPairsLabel": {
        description:
          "Caption under the second summary stat tile (a count): how many " +
          "approved draft→final pairs the metrics are computed from.",
      },
      "workspace.metrics.acceptedAsIsLabel": {
        description:
          "Caption under the third summary stat tile (a percentage): the share " +
          "of drafts accepted with no edits at all.",
      },
      "workspace.metrics.avgReviewTimeLabel": {
        description:
          "Caption under the fourth summary stat tile (a formatted duration): " +
          "the average elapsed time from AI draft to human approval.",
      },
      "workspace.metrics.effortLevelLabel": {
        description:
          "Caption under the fifth summary stat tile (a colored badge showing " +
          "one of the workspace.metrics.nedLabel.* words): the project's " +
          "overall effort-level bucket.",
      },
      "workspace.metrics.weeklyTrendHeading": {
        description:
          "Heading over the weekly bar chart of post-edit magnitude. When a " +
          "reviewer is selected in the table below, workspace.metrics." +
          "filteredTo is appended after it on the same line.",
      },
      "workspace.metrics.filteredTo": {
        description:
          "Appended after workspace.metrics.weeklyTrendHeading when the chart " +
          "is filtered to one reviewer's pairs. {user} is that reviewer's " +
          "username, rendered in monospace. Followed by a 'Clear' button " +
          "(common.clear) that removes the filter.",
        placeholders: { user: "The selected reviewer's username, rendered as monospace markup." },
      },
      "workspace.metrics.noUserData": {
        description:
          "Shown instead of the weekly chart when the selected reviewer has no " +
          "weeks with data (edge case after filtering).",
      },
      "workspace.metrics.byFileHeading": {
        description: "Heading over the per-file breakdown table of AI post-edit effort.",
      },
      "workspace.metrics.byFileHint": {
        description:
          "Small parenthetical note after workspace.metrics.byFileHeading, saying " +
          "the rows are the project's imported files, and that for a scripture " +
          "project one file is one book — so a reader looking for a per-book " +
          "breakdown knows this is it.",
      },
      "workspace.metrics.fileColumn": {
        description:
          "Column header naming the file each row of the per-file table covers. " +
          "One word; it sits over file names in a narrow column.",
        maxLength: 14,
      },
      "workspace.metrics.acceptedAsIsColumn": {
        description:
          "Column header for the count of AI drafts in that file which a reviewer " +
          "approved without editing. Short — it sits over numbers in a narrow " +
          "column. 'As-is' means unchanged.",
        maxLength: 16,
      },
      "workspace.metrics.byReviewerHeading": {
        description: "Heading over the by-reviewer breakdown table.",
      },
      "workspace.metrics.byReviewerHint": {
        description:
          "Small parenthetical note appended after workspace.metrics." +
          "byReviewerHeading, explaining that clicking a row filters the chart above.",
      },
      "workspace.metrics.disclosure": {
        description:
          "Small-print methodology footnote at the bottom of the AI metrics " +
          "card, explaining what NED measures, its data source, and its " +
          "limitations. 'NED', 'AQU-292' and 'ai_suggestion' are fixed " +
          "technical/internal terms — keep them untranslated.",
      },

      "workspace.syncFreezeOverlay": {
        description:
          "Thin banner pinned to the top of the whole app while an incoming " +
          "sync frame is being merged into local state — a brief, blocking " +
          "moment. Present participle, no punctuation.",
      },

      "workspace.aiConsent.downloadTitle": {
        description:
          "Heading of the one-time consent dialog shown before Aquilla " +
          "downloads a local AI model (speech-to-text or text-to-speech) to " +
          "the browser. {model} is the model's own display name, or a generic " +
          "fallback ('AI model') when unknown.",
        placeholders: { model: "The AI model's display name, or a generic fallback." },
        screenshot: "confirm-dialog",
      },
      "workspace.aiConsent.downloadProgressNote": {
        description:
          "Body copy under a small spinner icon, explaining what the user " +
          "will see while the model downloads (a progress percentage on the " +
          "cell) and reassuring the page won't reload.",
        screenshot: "confirm-dialog",
      },
      "workspace.aiConsent.oncePerBrowser": {
        description: "Second line of body copy noting this consent prompt only appears once per browser.",
        screenshot: "confirm-dialog",
      },
      "workspace.aiConsent.enableAllButton": {
        description:
          "Button that consents to and starts downloading every local AI " +
          "model at once, instead of just the one the current feature needs.",
        screenshot: "confirm-dialog",
      },
      "workspace.aiConsent.justThisButton": {
        description:
          "Secondary action on the first-run local-model download prompt: " +
          "consent to and download only the model named in {model}, not every " +
          "local model. {model} is the short product name (Whisper, MMS) and " +
          "stays untranslated.",
        placeholders: {
          model: "Short product name of the model being asked about (Whisper or MMS).",
        },
        screenshot: "confirm-dialog",
      },
      "workspace.aiConsent.sizeNote": {
        description:
          "Sentence in the compact consent-prompt body stating the one-time " +
          "download size and that the model stays on this device. Follows the " +
          "model-specific short explanation. {size} is a whole number of megabytes.",
        placeholders: {
          size: "Approximate one-time download size in megabytes, e.g. 140.",
        },
        screenshot: "confirm-dialog",
      },
      "workspace.aiConsent.learnMore": {
        description:
          "Inline disclosure control on the local-model download prompt. " +
          "Expands (and collapses) a fuller explanation in place — not a " +
          "link out and not a second dialog. The expanded state is exposed " +
          "via aria-expanded; the label does not change.",
        screenshot: "confirm-dialog",
      },
      "workspace.aiConsent.genericModelName": {
        description:
          "Fallback display name interpolated into workspace.aiConsent." +
          "downloadTitle when the pending model is unknown (dialog closing). " +
          "Generic noun phrase, not a product name.",
        screenshot: "confirm-dialog",
      },

      "workspace.aiDownloadChip.readyToUse": {
        description:
          "Small trailing note beside a just-finished model's name in the " +
          "floating download-status chip's success list, confirming it's " +
          "ready. Lower-case, sits after the model name like a status word.",
      },
      "workspace.aiDownloadChip.runsInBackground": {
        description:
          "Reassurance that an AI-model download keeps running while the " +
          "person continues working. Same sentence as workspace.aiModelToast." +
          "downloadDetail; kept for translators who already have this key.",
      },
      "workspace.aiModelToast.loadingNamed": {
        description:
          "Title of the toast while one local AI model is loading into memory " +
          "after its download finished. No progress bar — spinner and close only.",
        placeholders: {
          model: "Model name, Whisper or MMS. Not translated.",
        },
      },
      "workspace.aiModelToast.downloadFailedNamed": {
        description:
          "Title of the error toast when one local AI model (Whisper or MMS) " +
          "fails to download. The description under it is the raw error.",
        placeholders: {
          model: "Model name, Whisper or MMS. Not translated.",
        },
      },
      "workspace.aiModelToast.modelProgress": {
        description:
          "One model's line inside the download toast: the model name and " +
          "either a percent (58%) or the word from workspace.aiModelToast.starting.",
        placeholders: {
          model: "Model name, Whisper or MMS. Not translated.",
          progress: "Either a percent such as 58%, or the translated 'starting…' word.",
        },
      },
      "workspace.aiModelToast.downloadDetail": {
        description:
          "Body of the toast shown while local AI model weights are still " +
          "downloading. Closes once the download finishes. Tells the person " +
          "they can keep working.",
        placeholders: {
          progress:
            "One or more model lines (name plus percent or 'starting…'), " +
            "joined with a middot when two models download together.",
        },
      },

      "workspace.aiSetup.title": {
        description:
          "Heading of the compact dialog that offers to configure an AI " +
          "provider (for translation suggestions), opened from an inline " +
          "nudge. Short, alongside a sparkle icon.",
        screenshot: "confirm-dialog",
      },
      "workspace.aiSetup.description": {
        description:
          "Subtitle of the one-time Set up AI chooser. They pick Aquilla, a " +
          "project API key, or a personal override; the dialog does not return " +
          "after that choice.",
        screenshot: "confirm-dialog",
      },
      "workspace.aiSetup.fullSettingsLink": {
        description:
          "Link at the bottom of the compact AI-setup dialog that closes it " +
          "and navigates to the full Project Settings AI section instead. " +
          "Keep the trailing arrow glyph (→) or your language's equivalent " +
          "'go to' convention.",
        screenshot: "confirm-dialog",
      },
      "workspace.aiSetup.frontierDescriptionSignedIn": {
        description:
          "Body of the Aquilla option when the user is signed in. Names the " +
          "account and that hosted drafts bill as Aquilla usage, not a BYOK key.",
        placeholders: {
          username: "Signed-in account username.",
        },
        screenshot: "confirm-dialog",
      },
      "workspace.aiSetup.projectKeyLabel": {
        description:
          "Title of the per-project bring-your-own-key option. Contrast with " +
          "the personal override (Preferences, all projects) and Aquilla " +
          "(hosted). Short, no period.",
        screenshot: "confirm-dialog",
      },
      "workspace.aiSetup.projectKeyDescription": {
        description:
          "Body of the project API-key option. The key is the user's, but it " +
          "is stored on this project on this device — not a teammate-synced " +
          "setting and not the device-wide personal override.",
        screenshot: "confirm-dialog",
      },
      "workspace.aiSetup.teamProviderLocked": {
        description:
          "Error in the Set up AI dialog when someone below the settings floor picks a provider " +
          "that would change the project's shared AI provider or model.",
        placeholders: {
          role: "A plural role name, already translated, e.g. 'Maintainers'.",
        },
      },
      "workspace.aiSetup.overrideDescription": {
        description:
          "Body of the personal-override option, naming the saved endpoint " +
          "and that it is the browser default until this project has its own key.",
        placeholders: {
          endpoint: "The OpenAI-compatible base URL already saved in Preferences.",
        },
        screenshot: "confirm-dialog",
      },
      "workspace.aiSetup.overrideMissingError": {
        description: "Error if Continue is pressed on override but none is stored.",
      },
      "workspace.aiSetup.overrideNeedsKey": {
        description:
          "Error when the saved personal override is a hosted endpoint with no key.",
      },

      "workspace.apiKeyField.saveAcrossProjects": {
        description:
          "Checkbox label on the reusable API-key input, offering to also " +
          "save the key to this browser's local storage so it's reused by " +
          "other projects, not just the current one.",
      },
      "workspace.apiKeyField.forgetSavedKey": {
        description:
          "Link that deletes the browser-saved API key and turns off the " +
          "save-across-projects checkbox, shown only when a saved key exists.",
      },

      "workspace.assignModal.canModalVerb": {
        description:
          "The modal verb 'can' as an isolated, italicized emphasis word " +
          "inside dialog.assign.laneDescription's {can} placeholder — the " +
          "emphasis is the whole point of that sentence (assigning work vs " +
          "gating who is allowed to edit), so this exact word must be " +
          "translatable and not hardcoded.",
      },

      "workspace.durationBar.overBy": {
        description:
          "Shown beside the running time in the recorder when a take has passed " +
          "the length of the line it is for, so the performer does not have to " +
          "subtract two timecodes while recording. The plus sign is meaningful " +
          "— it always reads as an overrun and never as a countdown — and the " +
          "unit is seconds to one decimal place. Keep it very short; it sits " +
          "between two other numbers on one narrow row.",
        placeholders: {
          seconds: "How far past the target the take has run, in seconds to one decimal place, without a sign.",
        },
      },
      "workspace.durationBar.targetLabel": {
        description:
          "Small caption beside the elapsed-time readout on a recording's " +
          "duration bar, naming the target duration. {time} is an already-" +
          "formatted mm:ss.t duration.",
        placeholders: { time: "Already-formatted target duration (mm:ss.t)." },
      },

      "workspace.aiStatusPopover.technicalDetail": {
        description:
          "Collapsed <details> summary inside the per-cell AI error popover, " +
          "revealing the raw provider error message below it.",
      },

      "workspace.inlineAiError.showDetailsAriaLabel": {
        description:
          "Accessible name for the info-icon button beside an inline AI-failure line " +
          "(draft, batch completion, back-translation, agent apply, …), which opens the " +
          "full error in a popover. {line} is the same short line already shown inline — " +
          "already localized/composed upstream (an optional operation label plus a " +
          "categorized, human-readable summary) — do not translate it again.",
        placeholders: { line: "The inline error summary already visible next to this button — not translated here." },
      },

      "workspace.transcribeBadge.loadShort": {
        description:
          "Ultra-compact gutter-pill text shown while the Whisper model is " +
          "still starting up, before a download percentage is known. " +
          "Deliberately terse — the pill is a few characters wide.",
        maxLength: 8,
      },
      "workspace.transcribeBadge.changeModel": {
        description:
          "Button in the failed-transcription popover. Opens Preferences → Local " +
          "models so the user can pick a different transcription model.",
        maxLength: 24,
      },
      "workspace.transcribeBadge.transcribingPill": {
        description:
          "Compact lower-case gutter-pill text for the same actively-" +
          "transcribing state as workspace.transcribeBadge.transcribingTooltip.",
        maxLength: 14,
      },
      "workspace.transcribeBadge.failed": {
        description: "Gutter-pill button text when transcription errored; clicking it opens the error popover.",
        maxLength: 24,
      },
      "workspace.transcribeBadge.wordCountShort": {
        description:
          "Very small green badge beside a cell's audio, shown for a few seconds after a " +
          "transcription finishes, next to a check mark. 'w' is short for 'words'. Use the " +
          "shortest usual abbreviation for words, or only the number if there is none.",
        placeholders: { count: "How many words were transcribed, as digits." },
        maxLength: 8,
      },
      "workspace.transcribeBadge.doneTooltip": {
        description:
          "Tooltip on the gutter pill's brief post-transcription success flash, when the " +
          "pill isn't clickable (no jump-to-transcript handler wired). {words} is already " +
          "a fully-formed, pre-pluralized phrase — do not translate it again or wrap it.",
        placeholders: {
          words: "Pre-pluralized '{count} word'/'{count} words' phrase — already localized upstream.",
          secs: "Transcription duration in seconds, one decimal place, as a plain number.",
        },
      },

      "workspace.transcriptPreview.transcribeAgain": {
        description:
          "Button that re-runs transcription on the cell's existing " +
          "recording. Appears in two visual variants (outline for stale, " +
          "ghost for differs) but identical text both times.",
      },
      "workspace.transcriptPreview.useAsText": {
        description:
          "Button label that adopts the recording's transcript as the cell's " +
          "text, shown when the cell has no text yet.",
      },
      "workspace.transcriptPreview.headingStale": {
        description: "Headline of the transcript card under a take when the line's text was shortened after the recording was transcribed.",
      },
      "workspace.transcriptPreview.headingMatch": {
        description: "Headline of the transcript card when the recording's automatic transcript says the line's text.",
      },
      "workspace.transcriptPreview.headingDiffers": {
        description:
          "Headline of the transcript card when the app's automatic (speech-to-text) transcript of a recording " +
          "differs from the line's text. Must make clear the transcript is the app's machine transcription, not a person's.",
      },
      "workspace.transcriptPreview.headingNoText": {
        description:
          "Headline of the transcript card on a line with no text yet, or on a take a person has approved: the " +
          "words below are the app's automatic (speech-to-text) transcript of the recording, shown without judging it.",
      },
      "workspace.transcriptPreview.headingCorrected": {
        description:
          "Headline of the transcript card once a person has corrected the app's automatic transcript by hand: the " +
          "words below are that person's correction, no longer the app's. Replaces the 'doesn't match' and " +
          "'Automatic transcript' headlines, as the gloss box says 'Corrected by a translator'.",
      },
      "workspace.transcriptPreview.confirmReplaceEditedMany": {
        description:
          "AQU-2733. Browser confirm when a person presses Transcribe on several selected timeline sections and some " +
          "of their transcripts were corrected by hand. OK replaces those too; Cancel keeps them and transcribes only " +
          "the others.",
        placeholders: { count: "How many of the selected transcripts were edited by hand." },
      },
      "workspace.transcriptPreview.confirmReplaceEdited": {
        description:
          "Browser confirm shown when a person presses Transcribe again on a take whose transcript someone corrected " +
          "by hand. OK replaces the hand-edited transcript with a new automatic one; Cancel keeps it.",
      },

      "workspace.errorBoundary.reload": {
        description:
          "Button on the React error-boundary fallback screen (both the " +
          "generic-crash and the app-updated/chunk-load-failure variants) " +
          "that reloads the page.",
      },

      "workspace.updateNotice.reloading": {
        description:
          "Full-screen status message shown for the moment between a stale " +
          "code-chunk load failure (a new version was deployed while this tab " +
          "was open) and the automatic reload that recovers from it.",
        placeholders: {
          app: "The product name for the current brand (e.g. 'Aquilla'), never translated.",
        },
      },

      "workspace.generateOverwrite.dontAskAgain": {
        description:
          "Checkbox label in the confirm dialog shown before an AI draft " +
          "overwrites existing human-authored cell text, offered only for " +
          "non-validated cells (replacing a validated cell always confirms).",
      },

      "workspace.helpMenu.homepage": {
        description:
          "Menu item in the Help dropdown linking out to the public marketing " +
          "homepage in a new tab.",
      },

      "workspace.inactiveBanner.ariaLabel": {
        description:
          "Accessible label (role=status) for the full-width banner shown " +
          "atop a frozen/inactive project, announced once by a screen reader " +
          "when it appears.",
      },
      "workspace.inactiveBanner.message": {
        description:
          "Body sentence of the inactive-project banner. {name} is the " +
          "project's own name, rendered in bold ahead of this text.",
        placeholders: { name: "The inactive project's display name, rendered as bold markup." },
      },
      "workspace.inactiveBanner.reactivate": {
        description: "Button on the inactive-project banner that makes the project editable again.",
      },
      "workspace.inactiveBanner.reactivating": {
        description: "The same button while the request runs.",
      },

      "workspace.alignment.confirmedBadge": {
        description:
          "Small badge replacing the confirm/reject buttons on one word-" +
          "alignment row once it has been confirmed correct. Keep the " +
          "leading checkmark glyph (✓).",
        maxLength: 16,
      },
      "workspace.alignment.rejectedBadge": {
        description:
          "Small badge replacing the confirm/reject buttons on one word-" +
          "alignment row once it has been rejected as incorrect. Keep the " +
          "leading cross glyph (✗).",
        maxLength: 16,
      },
      "workspace.alignment.helpTooltipShort": {
        description:
          "Tooltip on the help icon beside the Alignment section heading " +
          "(editor.bt.alignment) in its 'insufficient data' empty state, " +
          "explaining what the feature does once enough data exists.",
      },
      "workspace.alignment.insufficientData": {
        description:
          "Empty-state body text shown instead of word-alignment links when " +
          "the project hasn't translated enough sentences yet for meaningful " +
          "alignment.",
      },
      "workspace.alignment.helpTooltipFull": {
        description:
          "Tooltip on the help icon beside the Alignment section heading " +
          "(editor.bt.alignment) once real links are showing, explaining the " +
          "confirm/reject controls and the confidence threshold.",
      },
      "workspace.alignment.needsConfirmation": {
        description:
          "Collapsed-disclosure summary revealing lower-confidence ('amber "  +
          "band') alignment links that need manual confirmation before they " +
          "count toward training. {count} is how many such links exist; the " +
          "count sits in parentheses and does not change the surrounding words.",
        placeholders: { count: "How many amber-band links are waiting for confirmation." },
      },
      "workspace.alignment.confirmAriaLabel": {
        description:
          "Accessible name for the same checkmark confirm button as " +
          "workspace.alignment.confirmTooltip — read by a screen reader in place of the " +
          "icon-only button.",
        placeholders: {
          srcToken: "The source-language word/token — not translated.",
          tgtToken: "The target-language word/token (the translator's own text) — not translated.",
        },
      },
      "workspace.alignment.confirmTooltip": {
        description:
          "Hover name of the ✓ button on a word-alignment pair in the alignment panel. " +
          "Confirming tells the glosser the pairing is right.",
        maxLength: 32,
      },
      "workspace.alignment.rejectTooltip": {
        description:
          "Hover name of the ✕ button on a word-alignment pair in the alignment panel. " +
          "Rejecting tells the glosser the pairing is wrong.",
        maxLength: 32,
      },
      "workspace.alignment.rejectAriaLabel": {
        description:
          "Accessible name for the same X reject button as workspace.alignment." +
          "rejectTooltip — read by a screen reader in place of the icon-only button.",
        placeholders: {
          srcToken: "The source-language word/token — not translated.",
          tgtToken: "The target-language word/token (the translator's own text) — not translated.",
        },
      },
      "workspace.alignment.contributorRequired": {
        description:
          "AQU-1408. Tooltip and accessible name on the disabled confirm/reject " +
          "buttons for a member below the contributor rung, who may read the " +
          "alignment but not teach it. Mirror editor.bt.contributorRequired; keep " +
          "the 'or above' sense of the trailing plus.",
      },
      "workspace.alignment.originalHeading": {
        description:
          "Heading of the section listing the original-language (biblical Hebrew or " +
          "Greek) words of the verse being translated, above the statistical " +
          "alignment links. 'Original language' means the language the scripture " +
          "was written in, not the project's source text.",
        maxLength: 24,
      },
      "workspace.alignment.originalSub": {
        description:
          "Muted continuation of workspace.alignment.originalHeading, on the same " +
          "line. The leading dash joins it to the heading; do not start with a " +
          "capital. 'Greek/Hebrew' names the two biblical languages.",
      },
      "workspace.alignment.originalHelpTooltip": {
        description:
          "Tooltip on the help icon beside that heading. 'Dictionary form' is the " +
          "lemma — the headword an inflected form is listed under; \"Strong's " +
          "number\" is a standard scripture-word index and stays as-is.",
      },
      "workspace.alignment.originalNoMatch": {
        description:
          "Shown in place of a target word when the model cannot say which part of " +
          "the translation renders this original-language word. Lowercase, muted; " +
          "it is a status, not a heading.",
        maxLength: 24,
      },
      "workspace.alignment.originalViaLemma": {
        description:
          "Small badge on a row whose target word was found through the word's " +
          "dictionary form (lemma) rather than the exact form in this verse — a " +
          "weaker match. Lowercase, very short.",
        maxLength: 14,
      },
      "workspace.alignment.originalViaLemmaTooltip": {
        description:
          "Tooltip on that badge, explaining why the match is weaker.",
        placeholders: {
          lemma: "The dictionary form of the original-language word — not translated.",
        },
      },

      "workspace.offlineBanner.message": {
        description:
          "Full-width banner shown whenever the browser reports no network " +
          "connectivity, reassuring the user their edits are queued and will " +
          "sync automatically once they reconnect. Clears itself; no dismiss control.",
      },

      "workspace.handedOut.heading": {
        description:
          "Collapsible section heading in the workspace sidebar, shown to a language " +
          "coordinator, listing the open work assignments they gave to other people in " +
          "this project. Each row has a button to remove the assignment.",
        screenshot: "workspace-nav",
      },
      "workspace.handedOut.assignee": {
        description:
          "Second line of a row in the 'Handed out by you' list: who the assignment was given to.",
        placeholders: { username: "The assignee's username — not translated." },
      },
      "workspace.assignedToMe.heading": {
        description:
          "Collapsible section heading in the workspace sidebar listing the " +
          "signed-in user's own open work assignments within this project.",
        screenshot: "workspace-nav",
      },
      "workspace.peerPresence.onlineCount": {
        description:
          "Accessible name for the live-collaborators popover, stating how many peers are " +
          "currently viewing/editing this project. English text is invariant across " +
          "count, but the plural form still lets other locales inflect it correctly.",
        placeholders: { count: "How many peers are currently online on this project." },
      },
      "workspace.peerPresence.collaboratorsOnlineTooltip": {
        description:
          "Tooltip on the collapsed avatar-stack trigger button, before the popover " +
          "opens, stating how many collaborators are currently online.",
        placeholders: { count: "How many peers are currently online on this project." },
      },
      "workspace.assignedToMe.cellsProgress": {
        description:
          "Progress fraction under one assignment row, stating how many of " +
          "its cells are done. {done} and {total} are the raw numerator/" +
          "denominator, already placed either side of the slash by the " +
          "template — do not add your own slash.",
        placeholders: {
          done: "Number of cells completed in this assignment.",
          total: "Total number of cells in this assignment; governs the plural form.",
        },
        screenshot: "workspace-nav",
      },

      "workspace.projectCard.inactiveTooltip": {
        description:
          "Tooltip on a project card's 'Inactive' badge (org.projectOverview." +
          "inactiveBadge), explaining that a frozen project can't be edited " +
          "until it's reactivated.",
      },
      "workspace.projectCard.yourRoleTooltip": {
        description:
          "Tooltip on a project card's role badge, naming what the badge " +
          "shows: the signed-in user's own role on that project.",
      },
      "workspace.projectCard.moveToTrash": {
        description:
          "Destructive overflow-menu item on a project card that soft-" +
          "deletes the whole project (distinct from moving a single FILE to " +
          "trash inside a project).",
      },
      "workspace.projectCard.awaitingSetup": {
        description:
          "Italic status line on a project card whose source/target " +
          "languages aren't set yet, but the project exists server-side with " +
          "no known maintainer to attribute it to.",
      },
      "workspace.projectCard.awaitingSetupBy": {
        description:
          "Same status line as workspace.projectCard.awaitingSetup, when a " +
          "maintainer IS known. {maintainer} is that person's display name.",
        placeholders: { maintainer: "Display name of the project's maintainer." },
      },
      "workspace.projectCard.languagesNotSet": {
        description:
          "Italic status line on a project card whose source/target " +
          "languages aren't set and which has no server-side existence at " +
          "all yet (purely local).",
      },

      "workspace.sourceSelection.viewTerm": {
        description:
          "Button in the floating toolbar above a selected span of SOURCE " +
          "text, shown only when the selection matches a known glossary " +
          "concept — opens a lookup popover.",
        maxLength: 16,
      },
      "workspace.sourceSelection.askAi": {
        description:
          "Button in the same floating source-selection toolbar that pushes " +
          "the selection into the AI agent chat as a reference chip.",
        maxLength: 16,
      },
      "workspace.sourceSelection.addToTermbase": {
        description:
          "Button in the same floating source-selection toolbar that starts " +
          "adding the selected text as a new terminology entry.",
        maxLength: 24,
      },

      "workspace.statusBar.healthAria": {
        description:
          "Screen-reader name of the small health ring at the start of the editor's status bar. " +
          "A click on it opens the cells that need attention most.",
        placeholders: { percent: "The project's health score, 0 to 100." },
      },
      "workspace.statusBar.healthTitle": {
        description:
          "Title of the card the editor status bar's health ring opens on a click, beside the " +
          "project's health percentage. The card lists the cells that need attention most.",
        maxLength: 28,
      },
      "workspace.statusBar.summary": {
        description:
          "Main status line in the bottom footer bar, reporting overall " +
          "translation progress for the open file. All three values arrive " +
          "already formatted and bidi-isolated by the caller — place them " +
          "wherever your language's word order needs them, but do not " +
          "reformat the numbers or percent sign yourself.",
        placeholders: {
          total: "Already-formatted total cell count.",
          translated: "Already-formatted translated cell count.",
          pct: "Already-formatted percentage in parentheses, e.g. '(42%)'.",
        },
        screenshot: "workspace-nav",
      },
      "workspace.statusBar.bothSummary": {
        description:
          "Main status line in the bottom footer for a language that delivers text and " +
          "audio: how many lines the file has and how many are done (text validated AND " +
          "recording validated). Values arrive formatted and bidi-isolated.",
        placeholders: {
          total: "Already-formatted line count.",
          done: "Already-formatted count of lines done on both halves.",
          pct: "Already-formatted percentage in parentheses, e.g. '(42%)'.",
        },
      },
      "workspace.statusBar.textLeftBadge": {
        description:
          "Badge in the status footer, for a language that delivers text and audio, " +
          "counting lines whose text is not yet validated.",
        placeholders: { count: "How many lines still need their text validated." },
      },
      "workspace.statusBar.audioLeftBadge": {
        description:
          "Badge in the status footer, for a language that delivers text and audio, " +
          "counting lines whose recording is not yet approved.",
        placeholders: { count: "How many lines still need an approved recording." },
      },
      "workspace.statusBar.checking": {
        description:
          "Status in the editor's footer while the file's checks (glossary terms, rules) are " +
          "still running in the background. Shown beside a small spinner; disappears when done.",
        placeholders: { count: "How many cells the checks have not reached yet." },
      },
      "workspace.statusBar.unvalidatedBadge": {
        description:
          "Small badge in the status footer counting cells not yet " +
          "validated. {count} is a plain number, not itself bidi-isolated.",
        placeholders: { count: "How many cells are unvalidated." },
        screenshot: "workspace-nav",
      },
      "workspace.statusBar.audioSummary": {
        description:
          "AQU-2111: the same footer status line on an audio-only file — one whose " +
          "target language has no written form, so every line carries a recording " +
          "and no text. It replaces the translated figure with the recorded one; " +
          "all three values arrive already formatted and bidi-isolated, so place " +
          "them where your word order needs them but do not reformat them.",
        placeholders: {
          total: "Already-formatted total line count.",
          translated: "Already-formatted count of lines with a recording.",
          pct: "Already-formatted percentage in parentheses, e.g. '(42%)'.",
        },
      },
      "workspace.statusBar.unvalidatedAudioBadge": {
        description:
          "AQU-2111: small badge in the status footer counting lines that have a " +
          "recording nobody has validated yet — the audio twin of the unvalidated " +
          "badge. {count} is a plain number, not itself bidi-isolated.",
        placeholders: { count: "How many recorded lines are not validated." },
      },
      "workspace.statusBar.audioValidatedBadge": {
        description:
          "AQU-2111: small badge in the status footer counting lines whose " +
          "recording has been validated.",
        placeholders: { count: "How many lines have validated audio." },
      },
      "workspace.statusBar.textUnvalidatedBadge": {
        description:
          "AQU-2862: small badge in the status footer counting lines whose text is " +
          "translated but not validated yet. Shown instead of " +
          "workspace.statusBar.unvalidatedBadge when the footer also shows the audio " +
          "badges, so it mirrors workspace.statusBar.unvalidatedAudioBadge " +
          "('recorded, not validated') and the two kinds never read alike. {count} " +
          "arrives already bidi-isolated.",
        placeholders: { count: "How many translated lines are not validated." },
      },
      "workspace.statusBar.textValidatedBadge": {
        description:
          "AQU-2862: small badge in the status footer counting lines whose text has " +
          "been validated. Shown only when the footer also shows the audio badges; " +
          "it is the text twin of workspace.statusBar.audioValidatedBadge, so the " +
          "word for text must be as plain as the word for audio there.",
        placeholders: { count: "How many lines have validated text." },
      },

      "workspace.updateBanner.updateAvailable": {
        description:
          "Accessible name of the small mark next to the version string " +
          "shown when a newer build of the app has been deployed; clicking " +
          "it reloads the page to pick it up.",
        maxLength: 24,
      },
      "workspace.updateIndicator.short": {
        description:
          "One-word visible label of that mark, next to a pulsing dot in " +
          "the version footer. Very little room: keep it short.",
        maxLength: 12,
      },
      "workspace.updateIndicator.tooltip": {
        description:
          "Tooltip of the update mark. Says a newer build exists, that a " +
          "click reloads now, and that otherwise it loads when the user " +
          "leaves the editor.",
        maxLength: 140,
      },
      "workspace.legacyMeasure.partialSuccessToast": {
        description:
          "Warning toast after the 'Measure all' legacy-takes fix-it batch finishes with " +
          "at least one failure. Plural agrees with {measured}, the count that " +
          "successfully got a captured duration; {failed} is reported as a plain number " +
          "regardless of its own count.",
        placeholders: {
          measured: "How many recordings were successfully measured; also selects the plural form.",
          failed: "How many recordings could not be measured.",
        },
      },
      "workspace.legacyMeasure.successToast": {
        description:
          "Success toast after the 'Measure all' legacy-takes fix-it batch finishes with " +
          "zero failures.",
        placeholders: { measured: "How many recordings were successfully measured; also selects the plural form." },
      },
      "workspace.skeleton.loadingProject": {
        description:
          "Accessible label for the full-page loading skeleton shown while a " +
          "project's workspace is being fetched, before any real content " +
          "exists. Also rendered as visible text with an appended ellipsis " +
          "by the LoadingOverlay component — supply just the words here.",
      },

      "workspace.denoise.removedBadge": {
        description: "Badge confirming a cleaned take is currently selected, next to a checkmark icon.",
      },
      "workspace.denoise.revertButton": {
        description: "Button that re-selects the original recording take instead of the denoised one.",
      },

      "workspace.chatComposer.queueInfo": {
        description:
          "Opens from a small (i) beside the chat's Queue button while the agent is still " +
          "answering: a message queued now is sent as soon as the current run finishes.",
      },
      "workspace.chatComposer.queueMessage": {
        description:
          "Accessible name for the queue button in the chat composer, shown " +
          "instead of Send while a run is streaming.",
      },

      "workspace.chatMarkdown.copyCode": {
        description:
          "Tooltip and accessible name for the small copy button that " +
          "appears on hover over a fenced code block in an assistant chat message.",
      },

      "workspace.chatMarkdown.image": {
        description:
          "Muted stand-in text shown where an assistant chat message contains an image " +
          "without a description. Remote images are never loaded, so this replaces the " +
          "picture. Keep the square brackets.",
      },

      "workspace.chatMarkdown.imageAlt": {
        description:
          "Muted stand-in text shown where an assistant chat message contains an image, " +
          "followed by the image's description. Remote images are never loaded, so this " +
          "replaces the picture. Keep the square brackets.",
        placeholders: {
          alt: "The image's description (alt text) written by the AI assistant, in whatever language it used. Not translated.",
        },
      },

      "workspace.orgStep.emailsPlaceholder": {
        description:
          "Placeholder inside the empty multi-email invite field on the " +
          "organization-creation onboarding step, illustrating comma-" +
          "separated input with two example addresses. Adapt the example " +
          "names if useful, but keep it two comma-separated email-shaped examples.",
      },

      "workspace.linkVideoTiming.title": {
        description:
          "Heading of the dialog shown when linking a film to a file whose timing " +
          "is 'Follows recordings' and that has no timing choice of its own: a file with " +
          "a film starts on following its source, so linking switches it. Use the same " +
          "names as the timeline's Timing dropdown.",
        screenshot: "confirm-dialog",
      },
      "workspace.linkVideoTiming.description": {
        description: "Body copy of the same dialog: what linking does to the file's timing, and that nothing is lost.",
        screenshot: "confirm-dialog",
      },
      "workspace.linkVideoTiming.linkAnyway": {
        description: "Confirm button that links the film (and so switches the file to following its source).",
      },

      "workspace.timingModeChanged.title": {
        description:
          "Heading of the purely-informational heads-up dialog shown when " +
          "another user's settings change already re-flowed this file's " +
          "timeline — the change is already applied, this just explains it.",
        screenshot: "confirm-dialog",
      },
      "workspace.timingModeChanged.description": {
        description:
          "Body of the timing-changed heads-up dialog. {from} and {to} are the old " +
          "and new timing choices ('Follows source' / 'Follows recordings'), both in bold.",
        placeholders: {
          from: "The file's previous timing mode name, rendered as bold markup.",
          to: "The file's new timing mode name, rendered as bold markup.",
        },
        screenshot: "confirm-dialog",
      },


      "workspace.timelineCard.camLabel": {
        description:
          "Tiny inline badge on a dialogue timeline card showing whether the " +
          "camera is on this character (on/off). {state} is the raw enum " +
          "value ('on'/'off'), not itself translated — 'cam' is the fixed " +
          "abbreviation label.",
        placeholders: { state: "The raw camera-state value ('on' or 'off')." },
        maxLength: 12,
      },

      "workspace.chipStrip.selectClipPrompt": {
        description:
          "Empty-state prompt in the per-chip stats strip under the " +
          "timeline lanes, shown when no clip is selected/playing/touched.",
      },
      "workspace.chipStrip.heardRange": {
        description:
          "Timing readout under the timeline on a file lined up with a reference: the selected line's number " +
          "and its time range, e.g. 'Line 19: 5:23.0–5:27.3'.",
        placeholders: { number: "The line's number.", range: "Its time range, already formatted." },
      },
      "workspace.chipStrip.subtitleRange": {
        description:
          "Second pill of that readout: the one line of the reference file (another file shown beside this " +
          "one) the selected line is paired with, its number and time range.",
        placeholders: { first: "That line's number in the reference file.", range: "Its time range, already formatted." },
      },
      "workspace.chipStrip.subtitlesRange": {
        description:
          "Second pill of that readout when the selected line is paired with several reference lines: the " +
          "first and last of their numbers, and the range from the first's start to the last's end.",
        placeholders: {
          first: "The first paired line's number.",
          last: "The last paired line's number.",
          range: "The time range, already formatted.",
        },
      },
      "workspace.chipStrip.sourceLabel": {
        description:
          "Short label prefix before a source-side duration or time-range " +
          "reading in the chip stats strip. Trailing colon is part of the label.",
        maxLength: 10,
      },
      "workspace.chipStrip.targetLabel": {
        description:
          "Short label prefix before a target-side duration or time-range " +
          "reading in the chip stats strip, sibling of workspace.chipStrip.sourceLabel.",
        maxLength: 10,
      },
      "workspace.chipStrip.diffLabel": {
        description:
          "Short label prefix before the source-minus-target duration " +
          "difference pill in the chip stats strip.",
        maxLength: 10,
      },
      "workspace.chipStrip.startOverlapTooltip": {
        description:
          "Native title tooltip on the 'Start overlap' pill, explaining this " +
          "clip's target audio overlaps the PREVIOUS verse's target audio.",
      },
      "workspace.chipStrip.startOverlapValue": {
        description:
          "Value text of the 'Start overlap' pill — always a negative " +
          "duration, so the minus sign is fixed in the template, not part of " +
          "{sec}. {sec} is an already-formatted one-decimal number.",
        placeholders: { sec: "Already-formatted one-decimal overlap magnitude, e.g. '0.7'." },
      },
      "workspace.chipStrip.endOverlapTooltip": {
        description:
          "Native title tooltip on the 'End overlap' pill, explaining this " +
          "clip's target audio overlaps the NEXT verse's target audio.",
      },
      "workspace.chipStrip.endOverlapValue": {
        description:
          "Value text of the 'End overlap' pill, sibling of workspace." +
          "chipStrip.startOverlapValue for the trailing (next-verse) side.",
        placeholders: { sec: "Already-formatted one-decimal overlap magnitude, e.g. '1.1'." },
      },
      "workspace.chipStrip.eitherOverlapTooltip": {
        description:
          "Native title tooltip on the single combined 'Overlap' pill, shown " +
          "when only one side (start OR end, not both) overlaps a neighbour.",
      },
      "workspace.chipStrip.overlapValue": {
        description:
          "Value text of the single combined 'Overlap' pill. {sec} is an " +
          "already-formatted one-decimal magnitude; the minus sign is fixed " +
          "in the template.",
        placeholders: { sec: "Already-formatted one-decimal overlap magnitude, e.g. '1.8'." },
      },
      "workspace.chipStrip.speakerLabel": {
        description:
          "Short label prefix before the speaking cast member's name in the " +
          "chip stats strip (sibling pill to importExport.labels." +
          "previewCameraHeader's 'Camera' pill, which reuses that key).",
        maxLength: 10,
      },
      "workspace.chipStrip.durationDiffTooltip": {
        description:
          "Tooltip on the 'Diff:' pill (workspace.chipStrip.diffLabel) in the chip stats " +
          "strip, naming what the diff figure measures, for a dub with no per-edge detail " +
          "to add. 'Source duration' and 'target duration' here are generic nouns, not the " +
          "same as workspace.chipStrip.sourceLabel/targetLabel's colon-suffixed pill labels.",
      },
      "workspace.chipStrip.durationDiffTooltipWithDetail": {
        description:
          "Same as workspace.chipStrip.durationDiffTooltip, with a start/end breakdown " +
          "appended after the header. {detail} is one or both of workspace.chipStrip." +
          "diffStartDetail/diffEndDetail, already translated and joined with ' · ' — do " +
          "not translate it again.",
        placeholders: {
          detail: "One or both already-translated 'Start: …'/'End: …' fragments, joined with ' · '.",
        },
      },
      "workspace.chipStrip.diffStartDetail": {
        description:
          "One fragment inside workspace.chipStrip.durationDiffTooltipWithDetail's " +
          "{detail}, naming the duration difference at the clip's start edge specifically.",
        placeholders: { value: "Already-formatted signed seconds (e.g. '+0.3s') — not translated." },
      },
      "workspace.chipStrip.diffEndDetail": {
        description:
          "Same as workspace.chipStrip.diffStartDetail, for the clip's end edge.",
        placeholders: { value: "Already-formatted signed seconds (e.g. '+0.3s') — not translated." },
      },
      "workspace.chipStrip.pieceCount": {
        description:
          "In the 'Target:' pill of the chip stats strip, for a take that has been cut " +
          "into pieces: how many pieces it is, before the length of sound they keep " +
          "(e.g. 'Target: 0:01.6–0:05.6 | 3 pieces · 3.5s'). Only shown for 2 or more.",
        placeholders: { count: "How many pieces the take is cut into (2 or more)." },
      },

      "workspace.targetAudioLane.previewTooLong": {
        description:
          "Toast when the chip's play button is pressed on a take too long to " +
          "decode for preview. It points at the timeline, which streams and can " +
          "play it.",
      },
      "workspace.targetAudioLane.previewTooLarge": {
        description:
          "Toast when the play button is pressed on a take whose LENGTH was " +
          "never recorded and whose file is over the preview size ceiling. " +
          "Distinct from 'too long' because it has a cure: measuring the take. " +
          "Before this the button simply made no sound and said nothing.",
      },
      "workspace.targetAudioLane.previewTooLargeDetail": {
        description:
          "Body for the above, naming the fix. 'Measure all' is the file-menu " +
          "action that backfills missing durations.",
      },
      "workspace.targetAudioLane.previewUnavailable": {
        description:
          "Toast when the play button cannot reach a take's audio at all — a " +
          "legacy attachment whose bytes are gone, or no audio device.",
      },
      "workspace.targetAudioLane.overlapsNext": {
        description:
          "Tooltip line on a target-audio (dub) chip whose tail overlaps the " +
          "NEXT verse's dub — both will sound at once. Preceded on the same " +
          "line by an already-formatted negative-seconds value.",
      },
      "workspace.targetAudioLane.overlapsPrevious": {
        description:
          "Tooltip line on a target-audio (dub) chip whose head overlaps the " +
          "PREVIOUS verse's dub, mirroring workspace.targetAudioLane.overlapsNext.",
      },
      "workspace.targetAudioLane.playClip": {
        description:
          "Hover and screen-reader name of the small play button in the top-" +
          "left corner of an audio clip in the timeline, opposite the record " +
          "button. It plays only that one clip, trimmed exactly as the " +
          "timeline draws it, without moving the playhead or starting the " +
          "rest of the timeline.",
      },
      "workspace.targetAudioLane.takeValidated": {
        description:
          "Tooltip on the small tick in the corner of a timeline clip whose "
          + "recording has reached the number of validators the project asks "
          + "for. Read-only — the vote itself is cast in the editor, the "
          + "recorder or the Recording tab, which have room for it.",
        maxLength: 30,
      },
      "workspace.targetAudioLane.takeValidatedByYou": {
        description:
          "Tooltip on the small tick in the corner of a timeline clip that YOU "
          + "have validated, on a project that asks for more validators than "
          + "just you. A single tick rather than a double one, matching the "
          + "editor's margin: your part is done, the line is not.",
        maxLength: 30,
      },
      "workspace.targetAudioLane.recordAudio": {
        description:
          "Tooltip/accessible name for the small record-button affordance on " +
          "the target-audio timeline lane — both the corner mic button on an " +
          "existing chip and the button that fills an empty (undubbed) slot.",
      },
      "workspace.targetAudioLane.slotMenu": {
        description:
          "Tooltip and accessible name of the one small button shown on an empty " +
          "line of the target-audio timeline track when the line is too narrow for " +
          "the record button and the make-speech button side by side. Clicking it " +
          "opens a two-item menu: record this line, or make its speech with a voice.",
      },
      "workspace.targetAudioLane.slotMenuPicked": {
        description:
          "The same button's tooltip and accessible name while its line is picked " +
          "for the Make speech panel (it then shows a coloured sparkle). The words in " +
          "brackets tell a screen-reader user the line is picked; keep the first part " +
          "the same as the button's usual name.",
      },
      "workspace.targetAudioLane.slotMenuRecord": {
        description:
          "Menu item in that small menu on a narrow empty timeline line: opens the " +
          "recorder for this line. A verb (record audio), not a noun.",
        maxLength: 20,
      },
      "workspace.targetAudioLane.slotMenuMakeSpeech": {
        description:
          "Menu item in that small menu on a narrow empty timeline line: picks this " +
          "line for the Make speech panel, which generates the line's spoken audio " +
          "from its text with a synthetic voice. Same wording as the panel's title.",
        maxLength: 24,
      },
      "workspace.targetAudioLane.runsPastSectionTooltip": {
        description:
          "Tooltip line on a dub chip that runs slightly past its section's boundary — " +
          "a soft overflow, not a hard overlap with a neighbor.",
        placeholders: { sec: "Overflow duration in seconds, one decimal place, as a plain number." },
      },
      "workspace.targetAudioLane.drawnShortNeighboringDubsStay": {
        description:
          "Tooltip line on a dub chip drawn shorter than its actual recording so both " +
          "the previous AND next neighboring dubs stay reachable at rest (both edges cut). " +
          "One of three near-identical variants (see the sibling " +
          "drawnShortPreviousDubStays/drawnShortNextDubStays keys) picked by which edge(s) " +
          "were cut — keep the three grammatically parallel if you change the wording.",
      },
      "workspace.targetAudioLane.drawnShortPreviousDubStays": {
        description:
          "Same shape as workspace.targetAudioLane.drawnShortNeighboringDubsStay, for the " +
          "case where only the chip's head (start) was cut, so the previous dub stays " +
          "reachable.",
      },
      "workspace.targetAudioLane.drawnShortNextDubStays": {
        description:
          "Same shape as workspace.targetAudioLane.drawnShortNeighboringDubsStay, for the " +
          "case where only the chip's tail (end) was cut, so the next dub stays reachable.",
      },

      "workspace.dataTable.noResults": {
        description:
          "Generic empty-state row shown by the shared DataTable primitive " +
          "when its current filter/search matches no rows. Used across many " +
          "admin and settings tables app-wide.",
      },

      "workspace.castGutterVoice.scopeLegend": {
        description:
          "Heading over three choices in the footer of the per-line voice " +
          "picker: how far the voice picked above reaches (Sam, Oct 23). Read " +
          "together with each choice: \"Use this voice for — This line\".",
      },
      "workspace.castGutterVoice.scopeLine": {
        description:
          "First choice under \"Use this voice for\", selected every time the " +
          "picker opens: the voice is for the one line the picker was opened on.",
      },
      "workspace.castGutterVoice.scopeFile": {
        description:
          "Second choice under \"Use this voice for\": every line in the open " +
          "file spoken by the same character. {name} is the character name, " +
          "wrapped in guillemets by the template — keep some form of visual " +
          "quoting around it.",
        placeholders: { name: "The character (speaker) name on this line." },
      },
      "workspace.castGutterVoice.scopeFileCount": {
        description:
          "The same choice, with how many lines in the open file share the " +
          "character (all of them would change).",
        placeholders: {
          name: "The character (speaker) name on this line.",
          count: "How many lines in this file share that name; it also selects the plural form.",
        },
      },
      "workspace.castGutterVoice.scopeEverywhere": {
        description:
          "Third choice under \"Use this voice for\": the character itself, so " +
          "its lines in every episode (every file of the project) speak with " +
          "this voice, except lines given a voice of their own.",
        placeholders: { name: "The character (speaker) name on this line." },
      },
      "workspace.castGutterVoice.clearOneFileAtATime": {
        description:
          "Small reason under the disabled \"No character\" row while \"every " +
          "episode\" is chosen: removing a character works on this line or on " +
          "this file, not across every episode.",
      },

      "workspace.openWorkspace.openingProject": {
        description:
          "Accessible label on the full-viewport blocking overlay shown " +
          "while navigating into a project workspace (a lazy-loaded route), " +
          "so the click doesn't read as unresponsive.",
      },

      "workspace.fileSort.lastUpdated": {
        description:
          "One option in the per-file breakdown's sort-mode dropdown (ProjectOverview) " +
          "— sorts most-recently-progressed files first. Default mode.",
      },
      "workspace.fileSort.canonical": {
        description:
          "Sort-mode dropdown option: orders files by Bible reading order " +
          "(Genesis → Revelation) rather than recency or name.",
      },
      "workspace.fileSort.alphabetical": {
        description: "Sort-mode dropdown option: plain A-Z name order.",
      },

      "workspace.analysis.action": {
        description:
          "Menu item / button that opens the volume-analysis report for a file " +
          "or a project. 'Analyze' here is the translation-industry sense — " +
          "count how much new vs. repeated work a document holds — not a " +
          "quality check.",
      },
      "workspace.analysis.title": {
        description:
          "Heading of the analysis dialog. {label} is the file or project the " +
          "report covers.",
        placeholders: { label: "Name of the file or project being analyzed." },
      },
      "workspace.analysis.progress": {
        description:
          "Status line while the report walks a project's files. Both numbers " +
          "are file counts, not percentages.",
        placeholders: {
          done: "How many files have been analyzed so far.",
          total: "How many files the report covers in total.",
        },
      },
      "workspace.analysis.col.band": {
        description:
          "Column header: the match band a segment fell into (New, Repetitions, " +
          "Internal fuzzy 75–99%, and the not-yet-filled TM/ICE/MT bands). " +
          "'Band' is the TMS term for a tier of match quality.",
        maxLength: 20,
      },
      "workspace.analysis.col.pct": {
        description:
          "Column header: this band's share of the report's total word count, " +
          "shown as a percentage.",
        maxLength: 14,
      },
      "workspace.analysis.col.rate": {
        description:
          "Column header: the percentage of a word that this band is charged " +
          "at — a New word counts 100%, a repeated word 30%.",
        maxLength: 12,
      },
      "workspace.analysis.col.weighted": {
        description:
          "Column header: words after the band rate is applied — the 'payable' " +
          "count a project manager quotes from.",
        maxLength: 18,
      },
      "workspace.analysis.saving": {
        description:
          "Label for the percentage by which weighting reduced the raw word " +
          "count (a TMS 'saving on word count'). Shown next to a percentage.",
        maxLength: 14,
      },
      "workspace.analysis.skipped": {
        description:
          "Warning under the report when one or more files could not be read, " +
          "so their words are missing from the totals. {names} is a " +
          "comma-separated list of file names.",
        placeholders: { names: "Comma-separated names of the files that could not be read." },
      },
      // AQU-2426: a mic take waiting out the hourly limit.
      "workspace.transcribeBadge.waitingForLimitPill": { description: "Short status on a take recorded with the mic whose transcription is waiting out the hourly transcription limit; it carries on by itself.", maxLength: 24 },
      "workspace.transcribeBadge.waitingForLimitTooltip": { description: "Text a click on the 'Waiting at the limit' status opens." },
      "workspace.generateOverwrite.validatedTitle": {
        description: "Title of the dialog before AI replaces a translation that someone marked as correct.",
      },
      "workspace.generateOverwrite.title": {
        description: "Title of the dialog before AI replaces a translation.",
      },
      "workspace.generateOverwrite.validatedBody": {
        description: "Text of the dialog before AI replaces a translation that someone marked as correct.",
      },
      "workspace.generateOverwrite.body": {
        description: "Text of the dialog before AI replaces a translation.",
      },
      "workspace.analysis.band.repetition": {
        description: "Text that occurs more than once in the project. Shown as a cell in the first column of the word-count report.",
      },
      "workspace.analysis.band.internalFuzzy": {
        description: "Text nearly the same as other text in the project. Shown as a cell in the first column of the word-count report.",
        placeholders: { range: "How alike, e.g. '75–99%'." },
      },
      "workspace.analysis.band.tmFuzzy": {
        description: "Text nearly the same as text in the translation memory (TM). Shown as a cell in the first column of the word-count report.",
        placeholders: { range: "How alike, e.g. '75–99%'." },
      },
      "workspace.analysis.band.tmExact": {
        description: "Text exactly the same as text in the translation memory (TM). Shown as a cell in the first column of the word-count report.",
        placeholders: { percent: "Always '100%'." },
      },
      "workspace.analysis.band.inContext": {
        description: "Text exactly the same as text in the translation memory, with the same text around it. Shown as a cell in the first column of the word-count report.",
        placeholders: { percent: "Always '101%'." },
      },
      "workspace.analysis.band.mt": {
        description: "Text that a machine translated. Shown as a cell in the first column of the word-count report.",
      },
      "workspace.analysis.band.new": {
        description: "Words with no earlier match in the project or the translation memory. Shown as a cell in the first column of the word-count report.",
      },
      // AQU-3025
      "workspace.errorBoundary.updatedTitle": { description: "Heading of the full-screen message shown when a new release replaced the app while it was open. The button below it reloads the page." },
      "workspace.errorBoundary.updatedDescription": { description: "Text under that heading. 'Saved locally' means saved on this device." },
      "workspace.errorBoundary.crashedDescription": { description: "Text on the crash screen, under the heading 'Something went wrong'. 'Saved locally' means saved on this device; the button below reloads the page." },
      "workspace.denoise.unsupported": { description: "Note opened by a click on the greyed-out 'Remove noise' button, saying why it is off." },
      "workspace.denoise.remove": { description: "Button beside a recorded take. It adds a copy of the take with background noise taken out. Imperative.", maxLength: 24 },
      "workspace.denoise.removing": { description: "The same button's label while the cleaning runs.", maxLength: 24 },
      "workspace.denoise.retry": { description: "The same button's label after the cleaning failed; a click tries again. Imperative.", maxLength: 28 },
      "workspace.timelineAddMedia.unsupportedFormat": { description: "Error in the media view when the picked or dropped file is not audio or video the app can read.", placeholders: { name: "Name of the file." } },
      "workspace.targetAudioLane.recordedTake": { description: "Names a take on the timeline that a person recorded, in the take's right-click menu. Its counterpart is 'Generated voice'." },
      "workspace.targetAudioLane.length": { description: "Length of a take in seconds, in the take's right-click menu. 's' is the abbreviation for seconds.", placeholders: { sec: "Seconds with one decimal, e.g. 3.4." } },
      "workspace.targetAudioLane.lengthVersusOriginal": { description: "Length of a take and how it compares with the original line, in the take's right-click menu.", placeholders: { sec: "Seconds with one decimal, e.g. 3.4.", ratio: "How many times as long as the original, e.g. 1.2." } },
    },
  },
  surfaces: [],
})
