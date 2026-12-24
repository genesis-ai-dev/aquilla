import { defineNamespace, plural } from "./types"

/**
 * Preferences, personal/org/team settings surfaces.
 *
 * Registered ahead of its strings so the six parallel keying agents never
 * contend on `messages/en.ts` / `namespaces/index.ts` — see
 * `docs/swarm/I18N-COVERAGE-ORCHESTRATION.md`. A registered-but-empty namespace
 * is invisible to `CATALOG_CONTEXT` (its name is derived from its first key's
 * prefix), so this compiles and lints clean while empty.
 *
 * Declares no screenshot surface of its own: these controls live inside the
 * `project-settings` surface that `common` declares.
 *
 * A LOT of the English this namespace would otherwise mint already exists
 * elsewhere in the catalog — `onboarding.preferences.*` mirrors the real
 * `Preferences.tsx` copy almost verbatim (its own comments say so), `org.ts`
 * already carries `org.teamDetail.*` for the team-delete flow and
 * `org.createDialog.nameLabel` for "Organization name", and `editor.navTitle.*`
 * already names "Organization settings" / "Members" / "Teams" / "Archived
 * projects" as nav destinations. Every one of those is reused below by exact
 * string match rather than re-minted — see each key's comment for the reused
 * key when this namespace has no key of its own for that string.
 */
export const settings = defineNamespace({
  keys: {
    // ── AQU-2262: settings save as you change them ──
    "settings.save.saved": "Saved",
    "settings.save.saving": "Saving…",
    "settings.save.theirsKept": "{name} changed this first, so their change is kept.",
    "settings.save.theirsKeptNoName": "Someone else changed this first, so their change is kept.",
    "settings.save.offline": "Not saved: you're offline.",
    "settings.save.failed": "Couldn't save. Try again.",
    // ── AQU-2259: the author name for edits made while signed out ──
    "settings.preferences.authorName.label": "Name when signed out",
    "settings.preferences.authorName.description": "Used as the author of your edits when you work without signing in.",
    // ── AQU-2836: Preferences → General → Save data (src/lib/net/save-data.ts) ──
    "settings.preferences.saveData.label": "Save data",
    "settings.preferences.saveData.description": "Load less ahead of time, for a slow or paid connection.",
    "settings.preferences.saveData.autoDescription": "On for now: an upload was slow. Turn it off if your connection is fine.",
    "settings.preferences.saveData.autoOn": "Your connection looks slow, so Save data is on for now. You can turn it off in Preferences.",
    // ── AQU-2264: Preferences → Recording (RecordingPreferencesSection) ──
    // Title "Recording" → editor.expansion.recording; "Timeline" →
    // editor.timeline.title; the recorder rows' names and the countdown speeds →
    // audio.recordingModal.*; "Follow playhead" → editor.timeline.followPlayhead;
    // "Snap to neighboring edges" → editor.timeline.snapToggleAria (identical text).
    "settings.preferences.recording.description": "How the recorder and the timeline work for you.",
    "settings.preferences.recording.followsYou":
      "They follow you: change one here, in the recorder or on the timeline, and it changes on " +
      "every device where you're signed in.",
    "settings.preferences.recording.thisDeviceOnly":
      "You're not signed in, so they're kept on this device only.",
    "settings.preferences.recording.hint.followsYou": "Follows you",
    "settings.preferences.recording.hint.thisDevice": "This device only",
    "settings.preferences.recording.recorderGroup": "Recorder",
    "settings.preferences.recording.countdownInfo":
      "Before each take the recorder counts 3, 2, 1, so you can get ready. Fast, Normal and Slow " +
      "give each number half a second, one second or a second and a half. Off starts recording " +
      "as soon as you press Record.",
    "settings.preferences.recording.beepInfo":
      "A short beep on each number of the countdown, so you can keep your eyes on the line. With " +
      "the countdown off there is nothing to beep, so it waits until the countdown is back.",
    "settings.preferences.recording.moveOnInfo":
      "When on, saving a recording takes you to the next line, and on the last line closes the " +
      "recorder. A file you upload stays on its line either way.",
    "settings.preferences.recording.takesDrawerInfo":
      "When on, the line's takes are listed under the recorder, as many as fit, and the arrow " +
      "beside Takes brings up the rest. When off, only the Takes bar shows.",
    "settings.preferences.recording.formatTitle": "Recording format",
    "settings.preferences.recording.formatWav": "WAV",
    "settings.preferences.recording.formatCompressed": "Compressed",
    "settings.preferences.recording.formatInfo":
      "WAV keeps full quality, at about three times the file size, and a take can run to 15 " +
      "minutes. Compressed files are much smaller and can run to 30 minutes. A take keeps the " +
      "format it was recorded in. It is also the WAV / COMPRESSED button in the recorder.",
    "settings.preferences.recording.showFilmTitle": "Show the film beside the recorder",
    "settings.preferences.recording.showFilmInfo":
      "When a line has a film, the recorder shows it on the left. Turn this off to open the narrow " +
      "recorder instead; its Film button brings the film back.",
    "settings.preferences.recording.filmSoundTitle": "Play the film's sound while recording",
    "settings.preferences.recording.filmSoundInfo":
      "Off unless you turn it on. Use it only with headphones: the microphone records without " +
      "echo cancellation, so on speakers the film's sound goes into your take.",
    "settings.preferences.recording.followInfo":
      "While playing, the timeline scrolls to keep the playhead in view. If you scroll away by " +
      "hand, it lets go until you press play again.",
    "settings.preferences.recording.snapInfo":
      "When you drag a take or a line, or one of its edges, it snaps to the edges next to it.",
    // ── CommentNotificationsSection (preferences → notifications) ── AQU-1193
    "settings.notifications.groupLabel": "Comment email",
    "settings.notifications.commentEmailLabel": "Email me about comments",
    "settings.notifications.commentEmailDescription":
      "How much comment email Aquilla sends you. Replies on one thread always " +
      "arrive as a single email conversation, however you set this.",
    "settings.notifications.option.all": "Every mention and reply",
    "settings.notifications.option.mentions": "Only when someone @-mentions me",
    "settings.notifications.option.off": "Never",
    "settings.notifications.loadFailed": "Could not load your notification setting",
    "settings.notifications.saveFailed": "Could not save that setting",
    "settings.notifications.section.title": "Notifications",
    "settings.notifications.section.description":
      "Choose when Aquilla emails you about comments.",
    "settings.transcription.title": "Transcription",
    "settings.transcription.scope":
      "This choice applies to your account in this browser.",
    "settings.transcription.hosted": "Aquilla hosted (recommended)",
    "settings.transcription.hostedDescription":
      "Ready immediately. Uses your workspace's AI capacity. No key or download needed.",
    "settings.transcription.local": "Local Whisper in this browser",
    "settings.transcription.localDescription":
      "Download Whisper below. Runs on your device without using hosted AI capacity. Speed depends on your device.",
    "settings.transcription.capacityExceeded":
      "Your workspace has reached its AI capacity. Try after the reset, update your plan, or choose " +
      "Whisper on this device in Preferences → On-device AI models.",
    // ── Omnilingual ASR: hosted model choice, zero-shot warm-up and batches ──
    "settings.transcription.model.legend": "Hosted model",
    "settings.transcription.model.auto": "Automatic",
    "settings.transcription.model.autoDescription":
      "Picks the model that knows the project's language: Qwen3-ASR for Chinese, Whisper, then Omnilingual.",
    "settings.transcription.model.whisper": "Whisper",
    "settings.transcription.model.whisperDescription": "OpenAI's model. Strong in widely spoken languages.",
    "settings.transcription.model.qwen": "Qwen3-ASR",
    "settings.transcription.model.qwenDescription":
      "Strong in Chinese and its dialects, and lower cost than Whisper.",
    "settings.transcription.model.omni": "Omnilingual",
    "settings.transcription.model.omniDescription":
      "Meta's model for more than 1,600 languages, including many that no other model knows.",
    "settings.transcription.model.omniFast": "Omnilingual fast",
    "settings.transcription.model.omniFastDescription":
      "Fastest. A rough phonetic first pass in 1,600+ languages; best followed by the AI cleanup.",
    "settings.transcription.model.zeroShot": "Omnilingual zero-shot",
    "settings.transcription.model.zeroShotDescription":
      "Any language — learns from your project's recorded takes. Slower, and uses more credits.",
    "settings.transcription.model.supports": "Supports {language}",
    "settings.transcription.model.doesNotSupport": "Does not support {language}",
    "settings.transcription.model.seeAll": "See all {count} languages",
    "settings.transcription.model.search": "Search languages",
    "settings.transcription.model.dialects": "Chinese dialects",
    "settings.transcription.model.examples": plural({
      one: "{count} usable example in this project",
      other: "{count} usable examples in this project",
    }, "count"),
    "settings.transcription.zeroShot.warmupTitle": "Starting the zero-shot model — about 1–3 minutes",
    "settings.transcription.zeroShot.warmupTimeout": "The zero-shot model did not start in time.",
    "settings.transcription.zeroShot.warmupFailed":
      "The zero-shot model did not start. Try again, or choose Automatic in Preferences.",
    "settings.transcription.zeroShot.useAutomatic": "Use automatic",
    "settings.transcription.zeroShot.noExamples":
      "Zero-shot needs at least one recorded and transcribed line in this language.",
    "settings.transcription.zeroShot.useOmniStandard": "Use Omnilingual standard instead",
    "settings.transcription.zeroShot.disabledByOrg":
      "Your organization has turned off zero-shot transcription. Aquilla used the automatic model instead.",
    "settings.transcription.zeroShot.examplesFailed":
      "Could not load this project's zero-shot examples ({status}). Try again.",
    "settings.transcription.zeroShot.batchTitle": plural({
      one: "Transcribe {count} recording with zero-shot?",
      other: "Transcribe {count} recordings with zero-shot?",
    }, "count"),
    "settings.transcription.zeroShot.batchShare": "≈ {percent}% of this week's remaining credits",
    "settings.transcription.zeroShot.batchCredits": "≈ {credits} for this batch",
    "settings.transcription.zeroShot.batchConfirm": "Transcribe",
    "settings.transcription.zeroShot.orgLabel": "Allow zero-shot transcription",
    "settings.transcription.zeroShot.orgDescription":
      "Members can choose the Omnilingual zero-shot model in their Preferences. It learns a language from the project's own recordings, and uses more credits than the automatic model.",
    "settings.transcription.zeroShot.orgSaveFailed": "Could not save that setting",
    "settings.transcription.zeroShot.orgBlocked": "Only organization admins can change this.",

    // ── StructuralCellsSection (org settings → security) ── AQU-1083
    "settings.structuralCells.label": "Count headings as translatable content",
    "settings.structuralCells.description":
      "When on, chapter headings, section titles and book names count toward " +
      "translation and validation percentages, the same as any other line. " +
      "When off, they are left out of both the completed count and the total, " +
      "so a book reads 100% once every verse is done. Individual projects can " +
      "override this.",
    "settings.structuralCells.saveFailed": "Save failed",
    "settings.structuralCells.blocked":
      "Only org maintainers and owners can change how progress is counted.",
    "settings.structuralCells.resetFailed": "Could not update those projects",
    "settings.structuralCells.resetTitle": plural({
      one: "{count} project has its own setting",
      other: "{count} projects have their own setting",
    }, "count"),
    "settings.structuralCells.resetDescription": plural({
      one: "It will keep counting headings its own way and ignore this default. Reset it to follow the organization instead?",
      other: "They will keep counting headings their own way and ignore this default. Reset them to follow the organization instead?",
    }, "count"),
    // Number-neutral: the title beside it is singular at a count of one, and
    // "Leave them as they are" under "1 project has its own setting" reads
    // like a bug.
    "settings.structuralCells.resetKeep": "Leave unchanged",
    "settings.structuralCells.resetConfirm": "Reset to the default",
    // ── ValidationDefaultsSection ── AQU-1771
    "settings.validationDefaults.textDescription":
      "How many people must validate a translation before it counts as validated. " +
      "Projects use this unless they set their own number.",
    "settings.validationDefaults.audioDescription":
      "How many people must validate a recording before it counts as validated. " +
      "Projects use this unless they set their own number.",
    "settings.validationDefaults.resetTitle": plural({
      one: "{count} project has its own number",
      other: "{count} projects have their own number",
    }, "count"),
    "settings.validationDefaults.resetDescription": plural({
      one: "It will keep its own number and ignore this default. Reset it to follow the organization instead?",
      other: "They will keep their own number and ignore this default. Reset them to follow the organization instead?",
    }, "count"),
    // ── OverrideStatus ── AQU-1771
    "settings.overrideStatus.allFollow": "All projects follow this default.",
    "settings.overrideStatus.someOwnNumber": plural({
      one: "{count} project sets its own number",
      other: "{count} projects set their own number",
    }, "count"),
    "settings.overrideStatus.someOwnSetting": plural({
      one: "{count} project sets its own setting",
      other: "{count} projects set their own setting",
    }, "count"),
    "settings.overrideStatus.reset": "Reset to default",
    // AQU-1771: under "Who can see the member list" / "Who can see member
    // progress" — projects may only make these stricter.
    "settings.overrideStatus.someStricter": plural({
      one: "{count} project is stricter than this",
      other: "{count} projects are stricter than this",
    }, "count"),
    // AQU-1938: the last line of the project list those counts open.
    "settings.overrideStatus.andMore": plural({
      one: "and {count} more",
      other: "and {count} more",
    }, "count"),

    // ── MediaDefaultsSection ── AQU-1768
    "settings.mediaDefaults.groupLabel": "Timeline and recordings",
    // AQU-2647: org default for who may edit source text. Projects may override.
    "settings.sourceText.groupLabel": "Source text",
    "settings.sourceText.label": "Who can edit source text",
    "settings.sourceText.description":
      "Who may change the source text in a project that does not set its own. The same people may hide a cell and split a line at quotation marks. Maintainers and owners always may.",
    "settings.sourceText.saveFailed": "Couldn’t save who may edit source text.",
    "settings.sourceText.blocked": "You need to be a maintainer to change this.",
    "settings.mediaDefaults.timingLockedDescription":
      "Whether imported timings are locked against dragging. Projects use this unless they set their own.",
    "settings.mediaDefaults.allowTrackEditingDescription":
      "Whether maintainers may add, group and recolor timeline tracks. On unless you turn it off. Projects use this unless they set their own.",
    // AQU-1967 / AQU-2632: this row names CELLS, and the rung picked here is
    // the whole rule: whoever it admits can remove any cell, imported ones
    // included (it used to stop at Maintainer for imported cells, which made
    // "Project lead" read as broken for every project imported from Scripture
    // files). cell-editing-gate.ts and sync-worker cell-removal-authority.ts
    // both read it.
    "settings.mediaDefaults.cellEditingFloorDescription":
      "Who may add and remove cells. Removing a cell also removes its translations, recordings and "
      + "comments. Whoever this allows can remove any cell, including cells that came in with an "
      + "imported file. Projects use this unless they set their own.",
    "settings.mediaDefaults.allowSelfValidationAudioDescription":
      "Whether people may validate their own recordings. Projects use this unless they set their own.",
    "settings.mediaDefaults.validationRoleFloorAudioDescription":
      "The lowest role that may validate recordings. Projects use this unless they set their own.",
    "settings.mediaDefaults.resetDescription": plural({
      one: "It will keep its own setting and ignore this default. Reset it to follow the organization instead?",
      other: "They will keep their own setting and ignore this default. Reset them to follow the organization instead?",
    }, "count"),

    // ── RepetitionPropagationSection (AQU-1391) ──
    "settings.autoPropagateRepetitions.label": "Auto-propagate repetitions",
    "settings.autoPropagateRepetitions.description":
      "When on, validating a cell copies its translation into every other cell " +
      "in the same file whose source text is identical. The filled-in cells are " +
      "left unvalidated so someone still checks them in context. Individual " +
      "projects can override this.",
    "settings.autoPropagateRepetitions.saveFailed": "Save failed",
    "settings.autoPropagateRepetitions.blocked":
      "Only org maintainers and owners can change this default.",

    // ── AssignmentAuthoritySection (org settings → security) ──
    "settings.assignmentAuthority.floorLabel": "Who can assign work",
    // Sam, Oct 29: one short line under each setting; the rest behind its (i).
    "settings.assignmentAuthority.floorSummary": "The lowest project role that can assign work to other people.",
    "settings.assignmentAuthority.floorInfo":
      "That covers assigning, reassigning and unassigning files, chapters, language lanes and " +
      "AI review. Project Lead by default.",
    "settings.assignmentAuthority.label": "Allow self-assignment",
    "settings.assignmentAuthority.summary": "Contributors can take work for themselves, but not give it to others.",
    "settings.assignmentAuthority.info":
      "A contributor or above can claim a book, chapter or take for themselves. Leads and " +
      "maintainers can always assign work to anyone, whatever this is set to.",
    "settings.assignmentAuthority.ownerOnlyError":
      "Only org owners can change the assignment authority policy.",
    "settings.laneAssignmentAuthority.label": "Allow language lane coordinators to assign work",
    "settings.laneAssignmentAuthority.summary": "Members limited to specific language lanes can assign work inside them.",
    "settings.laneAssignmentAuthority.info":
      "Give a mentor or coordinator the language lanes they look after under Members, and they can hand out chapters there without any other admin rights. Members who aren't limited to specific language lanes aren't affected.",

    // ── OrgProviderSection (org settings → AI provider keys) ──
    "settings.providerKeys.groupLabel": "Provider keys",
    "settings.providerKeys.geminiTtsLabel": "Gemini TTS API key",
    "settings.providerKeys.restrictedNotice":
      "Only org maintainers and owners can set org-level keys. You can still " +
      "save a personal key in your project or personal settings.",
    // AQU-2263: it said voices use this key; none do yet (see key-in-use.ts),
    // so it says what the key is for and the line under it says what is used.
    "settings.providerKeys.geminiTtsDescription":
      "A Gemini key for the whole organization, for voices when a project and the person have no key of their own.",
    "settings.providerKeys.forbiddenError":
      "Only org maintainers and owners can set org-level API keys.",
    "settings.providerKeys.geminiPlaceholder": "Paste Gemini API key…",
    "settings.providerKeys.setByAdminPlaceholder": "(set by org admin)",
    "settings.providerKeys.notSetPlaceholder": "(not set)",
    // ── AQU-2263: the one description of "Share usage data", in Preferences
    // and onboarding alike (ShareUsageDataSetting) ──
    "settings.shareUsageData.description":
      "Usage events, like creating a project or exporting, and session recordings that help us diagnose problems. " +
      "Never the contents of your translations or files.",
    // ── AQU-2263: which AI key is in use right now (KeyInUseLine) ──
    // {name} is the platform provider's name, "Aquilla".
    "settings.keyInUse.platform": "Using {name}. No key needed.",
    "settings.keyInUse.projectKey": "Using this project's key (this device only).",
    "settings.keyInUse.personalKey": "Using your own key (saved in this browser).",
    "settings.keyInUse.preferences": "Using your own key (Preferences).",
    "settings.keyInUse.preferencesNoKey": "Using your own provider (Preferences), which needs no key.",
    "settings.keyInUse.noKeyNeeded": "Using this project's provider, which needs no key.",
    "settings.keyInUse.missing": "No key is in use, and this provider needs one.",
    "settings.keyInUse.geminiMissing": "No Gemini key yet.",
    "settings.keyInUse.geminiOrgUnused":
      "No key is in use. Your organization has a Gemini key, but voices don't use it yet.",
    "settings.keyInUse.orgGeminiSaved":
      "Saved, but voices don't use the organization's key yet: each project or person still needs their own.",
    "settings.keyInUse.orgGeminiNone": "No organization key.",
    "settings.keyInUse.prefsActive": "In use in every project that doesn't have its own provider.",
    // {name} is the platform provider's name, "Aquilla".
    "settings.keyInUse.prefsNone": "Not set. Projects use {name} unless they have their own provider.",
    // "Clear" button → common.clear (identical text)

    // ── PersonalProviderSection (Preferences → AI provider keys) ──
    "settings.personalProvider.groupLabel": "Personal override",
    "settings.personalProvider.advancedToggleLabel": "AI provider (advanced)",
    "settings.personalProvider.description":
      "Use your own OpenAI-compatible endpoint instead of Aquilla for AI " +
      "translations. Stored only in this browser, never synced. Default for " +
      "projects that don't have their own API key; a project key beats this.",
    // Rendered via <RichMessage> so the two path fragments keep their
    // monospace <code> styling instead of being flattened into plain text.
    "settings.personalProvider.trailingPathHint": "Trailing {v1Path} or {chatCompletionsPath} is fine.",
    "settings.personalProvider.apiKeyPlaceholder": "sk-…",
    // Also <RichMessage> — {authHeader} keeps its <code> styling.
    "settings.personalProvider.authHeaderHint":
      "Sent as {authHeader}. Leave blank for unauthenticated local endpoints.",
    "settings.personalProvider.removeOverride": "Remove override",
    "settings.personalProvider.saveOverride": "Save override",
    "settings.personalProvider.updateOverride": "Update override",
    // "Endpoint URL" → projectSettings.advancedLlm.endpointLabel (identical text)
    // "Model" → projectSettings.advancedLlm.modelLabel (identical text)
    // "API key" → projectSettings.field.apiKey (identical text)

    // ── LocalLlmSection (Preferences → Offline AI provider, Tauri desktop app only) ──
    // Deliberately NOT named "Local LLM" in the UI — sits right next to "Local models"
    // (Whisper/MMS voice models, an unrelated on-device speech feature) in the same
    // nav group, and the two names read as siblings when they aren't. This is a text-
    // generation endpoint used only when offline; that's a voice/transcription cache used
    // always. The description below repeats the distinction since a user landing straight on
    // this page (deep link, search) won't have seen the nav row's "Offline only" hint.
    "settings.localLlm.groupLabel": "Offline AI provider",
    "settings.localLlm.description":
      "Used for AI translations only when this device has no connection — unrelated to the on-device " +
      "voice models under \"On-device AI models.\" Requests are proxied through a small local server " +
      "on this device, never sent over the network. Defaults match Ollama running locally.",
    "settings.localLlm.testConnection": "Test connection",
    // "Save" button → common.save (identical text)
    "settings.localLlm.detectModels": "Detect models",
    "settings.localLlm.detectedOne": "Detected and filled in: {model}",
    "settings.localLlm.detectedMany": "Found multiple models — pick one:",
    "settings.localLlm.detectedNone": "No models found at that endpoint.",

    // ── RosterProgressSection (org settings → security) ──
    "settings.rosterProgress.groupLabel": "Visibility",
    "settings.rosterProgress.groupDescription":
      "Who can see the member list and per-member progress. Both default to Maintainer.",
    "settings.rosterProgress.rosterLabel": "Who can see the member list",
    "settings.rosterProgress.rosterDescription":
      "Minimum role required to see the member list and member count, on both the org Members page " +
      "and each project's Members tab. Below this role, the member list and count are hidden " +
      "entirely — not shown empty, just absent.",
    "settings.rosterProgress.progressLabel": "Who can see member progress",
    "settings.rosterProgress.progressDescription":
      "Minimum role required to see per-member progress/productivity. Independent of who can see the " +
      "member list — a role can see who's on the team without seeing their progress, or vice versa.",
    // Open-dropdown option text for the roster/progress floor selects. floorLabel()
    // (src/pages/settings/constants.ts) supplies the short closed-trigger text; these
    // are the fuller sentences shown once the dropdown is open. The role name +
    // numeric level are fixed per option (not a runtime placeholder) — same
    // treatment as settings.termbase.option* below.
    "settings.rosterProgress.optionViewer": "Viewer — anyone with access",
    "settings.rosterProgress.optionContributor": "Contributor",
    "settings.rosterProgress.optionProjectLead": "Project Lead",
    "settings.rosterProgress.optionMaintainer": "Maintainer — default",
    "settings.rosterProgress.optionOwner": "Owner — most restrictive",
    "settings.rosterProgress.rosterOwnerOnlyError":
      "Only org owners can change the member list visibility policy.",
    "settings.rosterProgress.progressOwnerOnlyError":
      "Only org owners can change the member-progress visibility policy.",

    // ── TermbaseEditSection (org settings → security) ──
    "settings.termbase.label": "Who can manage terminology",
    "settings.termbase.summary": "The lowest role that can change a project's term base.",
    "settings.termbase.info":
      "That means adding, editing, deleting and archiving terms; below this role the term base " +
      "is read-only. It covers terminology only: every other project setting still needs Maintainer.",
    // Open-dropdown option text for the termbase-edit floor select; see the
    // roster/progress options above for why the level number is baked in.
    "settings.termbase.optionContributor": "Contributor — translators manage terms",
    "settings.termbase.optionProjectLead": "Project Lead — default",
    "settings.termbase.optionMaintainer": "Maintainer — most restrictive",
    "settings.termbase.ownerOnlyError":
      "Only org owners can change the terminology permission policy.",

    // ── LanguageEditSection (org settings → security) — AQU-1086 ──
    "settings.languageEdit.label": "Who can change project languages",
    "settings.languageEdit.summary": "The lowest role that can change a project's languages.",
    "settings.languageEdit.info":
      "That means its source and target languages, and adding or archiving language lanes. It " +
      "covers languages only: every other project setting still needs Maintainer.",
    // Open-dropdown option text for the language-edit floor select; see the
    // roster/progress options above for why the level number is baked in.
    "settings.languageEdit.optionProjectLead":
      "Project Lead — default. Project managers change their own languages",
    "settings.languageEdit.optionMaintainer": "Maintainer — only maintainers change languages",
    "settings.languageEdit.ownerOnlyError":
      "Only org owners can change the language permission policy.",

    // ── ImportPermissionsSection (org settings → security) — AQU-2304 ──
    "settings.importPermissions.label": "Who can import files",
    "settings.importPermissions.summary": "The lowest role that can bring a new source file into a project.",
    "settings.importPermissions.info":
      "That includes re-importing one. Importing a translation into a file already in the " +
      "project stays open to contributors.",
    // Open-dropdown option text for the import floor select; see the
    // roster/progress options above for why the level number is baked in.
    "settings.importPermissions.optionProjectLead":
      "Project Lead — default. Project managers import their own files",
    "settings.importPermissions.optionMaintainer": "Maintainer — only maintainers add or replace source files",
    "settings.importPermissions.ownerOnlyError":
      "Only org owners can change the import permission policy.",

    // ── CommentPermissionsSection (org settings → security) ──
    "settings.commentPermissions.groupLabel": "Comments",
    "settings.commentPermissions.groupDescription":
      "Who can take part in comment threads on this org's projects. Only org " +
      "owners can change these.",
    "settings.commentPermissions.createLabel": "Who can comment",
    "settings.commentPermissions.createDescription":
      "Minimum role required to open a comment thread or post a reply. Below " +
      "this role, threads are read-only.",
    "settings.commentPermissions.resolveLabel": "Who can resolve others' threads",
    "settings.commentPermissions.resolveDescription":
      "Minimum role required to resolve or reopen a thread someone else " +
      "opened. Whoever opened a thread can always resolve their own, whatever " +
      "this is set to.",
    // Open-dropdown option text for both comment floors; see the
    // roster/progress options above for why the level number is baked in.
    "settings.commentPermissions.createOptionCommenter": "Commenter — default",
    "settings.commentPermissions.createOptionReviewer": "Reviewer — reviewers and above",
    "settings.commentPermissions.createOptionContributor": "Contributor — translators and above",
    "settings.commentPermissions.createOptionProjectLead": "Project Lead — leads and above",
    "settings.commentPermissions.createOptionMaintainer": "Maintainer — most restrictive",
    "settings.commentPermissions.resolveOptionCommenter": "Commenter — anyone who can comment",
    "settings.commentPermissions.resolveOptionReviewer": "Reviewer — reviewers and above",
    "settings.commentPermissions.resolveOptionContributor": "Contributor — default",
    "settings.commentPermissions.resolveOptionProjectLead": "Project Lead — leads and above",
    "settings.commentPermissions.resolveOptionMaintainer": "Maintainer — most restrictive",
    "settings.commentPermissions.ownerOnlyError":
      "Only org owners can change the comment permission policy.",

    // ── UsageSection (Preferences → Usage) ──
    "settings.usage.historyLabel": "7-day audio history",
    "settings.usage.historyChartAriaLabel": "7-day audio history bar chart",
    "settings.usage.noData": "No usage recorded yet.",
    "settings.usage.audioGeneratedToday": "Audio generated today",
    "settings.usage.aiRequestsToday": "AI requests today",
    // "This week" group label → onboarding.timeWindow.thisWeek (identical text)
    // "Activity" row label → autopilot.inspector.activity.title (identical text)

    // ── Preferences.tsx — almost everything here already exists as
    // `onboarding.preferences.*` (that namespace's own comments say it mirrors
    // this exact page) or `common`/`language`/`nav`; only these two are new —
    "settings.preferences.workspace.sidebarLayoutLabel": "Editor sidebar tab layout",
    "settings.preferences.profile.otherInfoDescription":
      "Anything else that should shape the summaries you get. All fields are " +
      "optional and stored on this device.",

    // ── MondayOAuthCallback (/oauth/callback landing page) ──
    "settings.monday.callback.failedTitle": "Couldn't finish connecting to Monday.com",
    "settings.monday.callback.backToApp": "Back to Aquilla",
    "settings.monday.callback.connecting": "Connecting to Monday.com…",

    // ── OrgSettingsIdentity ──
    "settings.orgIdentity.nameDescription": "Shown across the organization.",
    "settings.orgIdentity.nameUpdated": "Organization name updated",
    "settings.orgIdentity.renameFailed": "Couldn't rename your organization.",
    // ── q307: the organization's own image ──
    "settings.orgIdentity.imageLabel": "Organization image",
    "settings.orgIdentity.imageDescription": "Shown beside the organization's name.",
    "settings.orgIdentity.imageInfoLabel": "About the organization image",
    "settings.orgIdentity.imageInfo":
      "A PNG, JPEG or WebP picture. It is cropped to its centre square. Without one, the organization shows the first letters of its name on a colour.",
    "settings.orgIdentity.imageUpload": "Upload",
    "settings.orgIdentity.imageChange": "Change",
    "settings.orgIdentity.imageRemove": "Remove",
    "settings.orgIdentity.imageUploading": "Uploading…",
    "settings.orgIdentity.imageUpdated": "Organization image updated",
    "settings.orgIdentity.imageRemoved": "Organization image removed",
    "settings.orgIdentity.imageWrongType": "Choose a PNG, JPEG or WebP picture.",
    "settings.orgIdentity.imageTooLarge": "That picture is too large. Choose one under 2 MB.",
    "settings.orgIdentity.imageFailed": "Couldn't change the organization image.",
    "settings.orgIdentity.imageNotAllowed":
      "Only the organization's Owners and Admins change its image. A platform admin needs an elevated session.",
    "settings.orgIdentity.deleteOrganization": "Delete organization",
    "settings.orgIdentity.deleteRowDescription":
      "Permanently delete this organization and everything that belongs only to it. Projects must be removed first.",
    "settings.orgIdentity.deleteConfirmBody":
      "This permanently deletes {name}, including its members, invites, and connections. This cannot be undone.",
    "settings.orgIdentity.deleteBlockedProjects":
      "This organization still has projects. Remove them before deleting the organization.",
    "settings.orgIdentity.deleteFailed": "Couldn't delete this organization.",
    // ── AQU-1993: leaving an organization (self-service, not moderation) ──
    "settings.orgIdentity.leaveOrganization": "Leave organization",
    "settings.orgIdentity.leaveRowDescription":
      "Give up your own access to this organization. Projects you were added to individually stay with you until you leave each of those too.",
    "settings.orgIdentity.leaveConfirmTitle": "Leave {name}?",
    "settings.orgIdentity.leaveConfirmBody":
      "You will lose your organization-wide access to {name} and your place on its teams. An owner has to invite you back.",
    "settings.orgIdentity.leavingButton": "Leaving…",
    "settings.orgIdentity.leftToast": "You left {name}.",
    "settings.orgIdentity.leaveFailed": "Couldn't leave this organization.",
    "settings.orgIdentity.leaveBlockedLastOwner":
      "You are the only owner of this organization. Make someone else an owner, or delete the organization, before you leave.",
    "settings.orgIdentity.leaveBlockedPersonal":
      "This is your personal workspace. Delete it instead of leaving it.",
    // "Organization name" (label, sr-only FieldLabel, placeholder) →
    // org.createDialog.nameLabel (identical text)
    // "Danger zone" → settings.teamSettings.dangerZoneLabel (identical text)
    // "Delete '{name}'?" → org.teamDetail.deleteConfirmTitle (identical text)
    // "Deleting…" → org.teamDetail.deletingButton (identical text)
    // "Confirm" → common.confirm, "Cancel" → common.cancel

    // ── OrgSettingsIndex ──
    // Rendered via <RichMessage> so the embedded <Link to="/preferences"> stays
    // a real, routable link rather than being flattened into plain text; {link}
    // renders `t("nav.account.preferences")` inside the anchor.
    "settings.orgSettingsIndex.description": "Manage this organization. Personal preferences moved to {link}.",
    "settings.orgSettingsIndex.navIdentity": "Identity",
    "settings.orgSettingsIndex.navSecurity": "Security",
    "settings.orgSettingsIndex.navGroupPeopleProjects": "People & projects",
    // ── AQU-2740: strings that were hard-coded in English at the call site ──
    "settings.orgSettingsIndex.hintSecurity": "Visibility & permissions",
    "settings.orgSettingsIndex.hintBilling": "Plan & AI usage",
    "settings.orgSettingsIndex.hintProviders": "Org keys",
    "settings.orgSettingsIndex.hintMonday": "Board sync",
    "settings.orgSettingsIndex.hintTeams": "Groups of members",
    "settings.orgSettingsIndex.hintAccess": "Folders, roles & invites",
    "settings.orgSettingsIndex.hintProjectDefaults": "Inherited by every project",

    // Headings and intro lines of the organization settings pages (src/pages/settings/constants.ts).
    "settings.orgSection.projectDefaultsTitle": "Project defaults",
    "settings.orgSection.identityDescription":
      "The organization's display name, shown across the workspace.",
    "settings.orgSection.securityDescription":
      "Who can see members and who can export, assign, manage terms, import files, and change project languages.",
    "settings.orgSection.projectDefaultsDescription":
      "Settings every project in this organization follows unless it chooses its own.",
    "settings.orgSection.billingDescription": "Your workspace’s plan, billing, and AI usage.",
    "settings.orgSection.providersDescription":
      "Org-level keys act as a baseline for everyone in this organization. Projects or individuals can override with their own.",
    "settings.orgSection.mondayDescription":
      "Connect this organization's Monday.com account. Projects can then link a board and push progress automatically.",
    "settings.orgSection.airtableDescription":
      "Connect this organization's Airtable with a personal access token. Projects can then link a table and push progress automatically.",
    // "Organization settings" page title → editor.navTitle.organizationSettings (identical text)
    // "Organization" nav-group label → onboarding.apiTokens.orgLabel (identical text;
    //   org.breadcrumb.organizationFallback already holds the documented exception
    //   against that key, so reusing it here — rather than minting a third key
    //   for the same word — keeps the collision group at its existing size)
    // "AI provider keys" nav row → onboarding.preferences.section.providerKeys.title (identical text)
    // "Members" nav row → editor.navTitle.members (identical text)
    // "Teams" nav row → editor.navTitle.teams (identical text)
    // "Archived projects" nav row → editor.navTitle.archivedProjects (identical text)

    // ── OrgSettingsMonday (org settings → Monday.com) ──
    "settings.monday.connectedNotice": "Monday.com connected.",
    "settings.monday.dismissNoticeAriaLabel": "Dismiss notice",
    "settings.monday.connectFailed": "Connecting to Monday.com failed. Try again.",
    // Plain-language reasons a Monday.com connection failed, shown on the
    // /oauth/callback page and in the org settings notice (lib/monday/oauth-return.ts).
    "settings.monday.failure.cancelled": "Connecting was canceled in Monday.com, so nothing was connected.",
    "settings.monday.failure.expired":
      "This connection request expired. It has to be approved in Monday.com within 10 minutes. Start again from Aquilla.",
    "settings.monday.failure.rejected": "Monday.com didn't accept the approval. Try connecting again.",
    "settings.monday.failure.timeout":
      "No word from the Monday.com tab. If you approved there, reload this page; otherwise connect again.",
    "settings.monday.connectionCardTitle": "Connection",
    "settings.monday.loadingStatus": "Loading connection status…",
    "settings.monday.reauthExpiredNotice":
      "The Monday.com authorization has expired (Monday limits it to 6 months). " +
      "Reconnect to resume syncing — board links and mappings are kept.",
    "settings.monday.reconnectButton": "Reconnect",
    "settings.monday.connectedAsRow": "Connected as {username}",
    "settings.monday.connectedOnRow": "Connected {date}",
    "settings.monday.connectedAsOnRow": "Connected as {username} on {date}",
    "settings.monday.disconnectButton": "Disconnect",
    "settings.monday.openMondayButton": "Open Monday.com",
    "settings.monday.connectPrompt":
      "Connect a Monday.com account to let projects in this organization link " +
      "boards and push translation progress automatically.",
    // "Connect Monday.com" button → projectSettings.monday.connectButton. Both
    // this page and the project setup wizard start the SAME org-level OAuth
    // connection (the wizard passes the same orgId), so this is one action with
    // one label, not two that happen to share wording.
    "settings.monday.connectRestrictedNotice": "Ask an org maintainer or owner to connect Monday.com.",
    "settings.monday.awaitingOAuthNotice":
      "Waiting for the Monday.com tab… this page updates automatically once the connection completes.",
    "settings.monday.adminStepDialogTitle": "Connect to Monday.com",
    "settings.monday.adminStepDialogDescription":
      "Installing the Aquilla app requires admin permissions in your Monday.com workspace. " +
      "Are you an admin there?",
    "settings.monday.isAdminOptionLabel": "Yes, I'm a Monday admin",
    "settings.monday.isAdminOptionDescription":
      "Continue to Monday.com in a new tab to install and authorize Aquilla.",
    "settings.monday.notAdminOptionLabel": "No — my admin needs to install it",
    "settings.monday.notAdminOptionDescription":
      "Copy the install link and send it to your Monday admin. Once they've " +
      "installed the Aquilla app, come back here and connect.",
    "settings.monday.addToMondayAlt": "Add to Monday.com",
    "settings.monday.copyInstallLink": "Copy install link",
    "settings.monday.disconnectConfirmTitle": "Disconnect Monday.com?",
    "settings.monday.disconnectConfirmBody":
      "This removes the connection for the whole organization. Every " +
      "project's board link and sync configuration will be deleted. This cannot be undone.",
    // ── Org settings → Airtable (AQU-804) ──
    "settings.airtable.navHint": "Table sync",
    "settings.airtable.connectedBadge": "Connected",
    "settings.airtable.notConnectedBadge": "Not connected",
    "settings.airtable.connectPrompt":
      "Paste a personal access token from Airtable to connect. Projects can then link a table and push their progress into it.",
    "settings.airtable.connectRestrictedNotice": "Ask an org maintainer or owner to connect Airtable.",
    "settings.airtable.tokenLabel": "Personal access token",
    "settings.airtable.tokenHelp":
      "Create one in Airtable with the scopes {scopes}, and give it access to the base you track progress in. Aquilla keeps it encrypted and never shows it again.",
    "settings.airtable.createTokenLink": "Create a token in Airtable",
    "settings.airtable.connectButton": "Connect Airtable",
    "settings.airtable.saveTokenButton": "Save new token",
    "settings.airtable.replaceTokenButton": "Replace token",
    "settings.airtable.openAirtableButton": "Open Airtable",
    "settings.airtable.connectedNotice": plural({
      one: "Airtable connected. The token can see {count} base.",
      other: "Airtable connected. The token can see {count} bases.",
    }, "count"),
    "settings.airtable.tokenRejectedNotice":
      "Airtable no longer accepts the saved token, so progress isn't being pushed. Paste a new token to keep syncing.",
    "settings.airtable.otherDeploymentNotice":
      "This connection was made on another Aquilla deployment and can't be used here. Paste a token to connect this one.",
    "settings.airtable.disconnectConfirmTitle": "Disconnect Airtable?",
    "settings.airtable.disconnectConfirmBody":
      "This removes the connection for the whole organization. Every project's table link and sync configuration will be deleted; the tables and their records stay in Airtable.",
    // "Account:" prefix → auth.resetPassword.accountPrefix (identical text, same
    //   "label: value" call-site pattern already used in ResetPassword.tsx)
    // "Cancel" → common.cancel (identical text)

    // ── OrgSettingsShell / TeamSettingsShell (no-org empty states) ──
    "settings.orgSettingsShell.description":
      "Organization settings are managed within a single organization. Choose one from the switcher to continue.",
    "settings.teamSettingsShell.description":
      "Team settings are managed within a single organization. Choose one from the switcher to continue.",
    // "Select an organization" title (both shells) → org.teamsList.selectOrgTitle (identical text)

    // ── TeamSettingsIndex ──
    "settings.teamSettings.title": "Team settings",
    "settings.teamSettings.description": "Manage this team's name, description, and membership grants.",
    "settings.teamSettings.nameRowDescription": "Shown on the team page and in organization lists.",
    "settings.teamSettings.nameUpdated": "Team name updated",
    "settings.teamSettings.descriptionSummary": "A short summary shown on the team page.",
    "settings.teamSettings.descriptionPlaceholder": "Add a description…",
    "settings.teamSettings.dangerZoneLabel": "Danger zone",
    "settings.teamSettings.deleteTeamRowDescription":
      "Permanently remove this team and all of its project grants. Members keep their org roles.",
    // "Team name" (label, sr-only FieldLabel, placeholder) → org.teamForm.nameLabel (identical text)
    // "Description" (heading, sr-only FieldLabel) → nav.report.descriptionFieldLabel (identical text)
    // "Team not found." → org.teamDetail.notFoundTitle (identical text)
    // its description → org.teamDetail.notFoundDescription (identical text)
    // "Delete team" (row label + button) → org.teamDetail.deleteTeamButton (identical text)
    // "Delete '{name}'?" confirm-dialog title → org.teamDetail.deleteConfirmTitle (identical text)
    // "This removes the team and all its grants." → org.teamDetail.deleteConfirmBody (identical text)
    // "Cancel" → common.cancel (identical text)

    // AQU-2260: why a setting is locked, said once where you will see it.
    "settings.locked.section": "Only {role} can change these settings.",
    "settings.locked.control": "Only {role} can change this.",
    "settings.locked.page": "Only {role} can change {section}.",
    "settings.locked.viewOnly": "View only",
    // AQU-3025: durations and model download buttons.
    "settings.usage.audioMinutes": "{minutes} min",
    "settings.models.redownload": "Re-download",
  },
  context: {
    _context: {
      description:
        "Account, organization and team settings surfaces: the Preferences screens, " +
        "organization settings (including the Monday.com integration), team settings, " +
        "and personal AI-provider configuration. Read by an administrator or an " +
        "individual user configuring how the product behaves for them — not while " +
        "translating. Prefer settled, formal register over conversational phrasing.",
      screenshot: "project-settings",
    },
    keys: {
      "settings.orgSettingsIndex.hintSecurity": {
        description:
          "Short grey hint at the right of the 'Security' row on the Organization settings index, saying what the page covers. Keep it a short noun phrase.",
        maxLength: 32,
      },
      "settings.orgSettingsIndex.hintBilling": {
        description:
          "Short grey hint at the right of the 'Billing' row on the Organization settings index: the page shows the org's plan and its AI usage. Keep it a short noun phrase.",
        maxLength: 32,
      },
      "settings.orgSettingsIndex.hintProviders": {
        description:
          "Short grey hint at the right of the AI provider keys row on the Organization settings index: the API keys the organization supplies for AI providers.",
        maxLength: 32,
      },
      "settings.orgSettingsIndex.hintMonday": {
        description:
          "Short grey hint at the right of the Monday.com row on the Organization settings index: the page sets up syncing project progress to a Monday.com board.",
        maxLength: 32,
      },
      "settings.orgSettingsIndex.hintTeams": {
        description:
          "Short grey hint at the right of the 'Teams' row on the Organization settings index: a team is a named group of org members that can be added to projects together.",
        maxLength: 32,
      },
      "settings.orgSettingsIndex.hintAccess": {
        description:
          "Short grey hint at the right of the 'People & access' row on the Organization settings index: the page shows the organization as folders and sets who can open each one, with what role, and sends invites.",
        maxLength: 32,
      },
      "settings.orgSettingsIndex.hintProjectDefaults": {
        description:
          "Short grey hint at the right of the 'Project defaults' row on the Organization settings index: settings made there apply to every project unless the project sets its own.",
        maxLength: 32,
      },
      "settings.orgSection.projectDefaultsTitle": {
        description:
          "Title of the organization settings page holding the defaults every project follows; also its row on the settings index and its breadcrumb.",
      },
      "settings.orgSection.identityDescription": {
        description: "Line under the Identity page title in organization settings.",
      },
      "settings.orgSection.securityDescription": {
        description: "Line under the Security page title in organization settings.",
      },
      "settings.orgSection.projectDefaultsDescription": {
        description: "Line under the Project defaults page title in organization settings.",
      },
      "settings.orgSection.billingDescription": {
        description: "Line under the Billing page title in organization settings.",
      },
      "settings.orgSection.providersDescription": {
        description:
          "Line under the AI provider keys page title in organization settings. 'Keys' are API keys.",
      },
      "settings.orgSection.mondayDescription": {
        description: "Line under the Monday.com page title in organization settings.",
      },
      "settings.orgSection.airtableDescription": {
        description: "Line under the Airtable page title in organization settings.",
      },
      "settings.locked.section": {
        description:
          "One line at the top of a settings card the reader cannot change, saying who can. " +
          "Shown once for the whole card, instead of a note on every greyed-out control in it. " +
          "A sentence, with its period.",
        placeholders: {
          role: "Plural role name, already translated, e.g. 'Maintainers' or 'Project Leads'.",
        },
      },
      "settings.locked.control": {
        description:
          "One short line beneath a single greyed-out setting the reader cannot change, saying " +
          "who can. 'this' is that one setting. A sentence, with its period.",
        placeholders: {
          role: "Plural role name, already translated, e.g. 'Maintainers' or 'Project Leads'.",
        },
      },
      "settings.locked.page": {
        description:
          "One line at the top of an organization settings page the reader can open but not " +
          "change, e.g. 'Only Owners can change Security.' The page stays readable, so people " +
          "can see how things are set and ask for a change. A sentence, with its period.",
        placeholders: {
          role: "Plural role name, already translated, e.g. 'Owners' or 'Maintainers'.",
          section: "The settings page's own title, already translated, e.g. 'Security'.",
        },
      },
      "settings.locked.viewOnly": {
        description:
          "Short note beside a page's name in the organization settings list, for a page the " +
          "reader can open and read but not change. Two words if possible.",
        maxLength: 16,
      },
      "settings.preferences.recording.followsYou": {
        description:
          "Second sentence of the Preferences → Recording page's description, shown when signed " +
          "in. 'They' are the recorder's and the timeline's settings on that page. 'Device' is a " +
          "computer, tablet or phone.",
      },
      "settings.preferences.recording.thisDeviceOnly": {
        description:
          "Second sentence of the Preferences → Recording page's description, shown when not " +
          "signed in. 'They' are the recorder's and the timeline's settings on that page.",
      },
      "settings.preferences.recording.hint.followsYou": {
        description:
          "Short grey hint at the right of the Recording row in Preferences, when signed in: " +
          "these settings go with the person to every device.",
        maxLength: 24,
      },
      "settings.preferences.recording.hint.thisDevice": {
        description:
          "Short grey hint at the right of the Recording row in Preferences, when not signed in: " +
          "these settings are kept on this computer only.",
        maxLength: 24,
      },
      "settings.preferences.recording.recorderGroup": {
        description:
          "Heading over the recorder's settings in Preferences → Recording. 'Recorder' is the " +
          "window that records a line with the microphone. A noun.",
      },
      "settings.preferences.recording.formatWav": {
        description: "A choice of recording format: WAV audio files. Usually kept as 'WAV'.",
        maxLength: 12,
      },
      "settings.preferences.recording.formatCompressed": {
        description: "A choice of recording format: smaller, compressed audio files. An adjective.",
        maxLength: 16,
      },
      "settings.preferences.recording.formatInfo": {
        description:
          "Opens under 'Recording format' when its (i) is clicked. 'WAV / COMPRESSED' names the " +
          "button in the recorder that shows the same setting; keep it as it is shown there.",
      },
      "settings.save.saved": {
        description:
          "A quiet word shown for a moment beside a setting just after it saved by itself. " +
          "Settings save the moment they are changed; there is no Save button. Past participle.",
        maxLength: 16,
      },
      "settings.save.saving": {
        description: "Shown beside a setting while a slow save is still going. Settings save the moment they are changed.",
        maxLength: 16,
      },
      "settings.save.theirsKept": {
        description:
          "Shown beside a setting whose change was NOT saved because another person changed the same " +
          "setting a moment earlier; the setting now shows that person's value. One plain sentence.",
        placeholders: { name: "The other person's name or username." },
      },
      "settings.save.theirsKeptNoName": {
        description: "Same as settings.save.theirsKept, when the other person's name is not known.",
      },
      "settings.save.offline": {
        description: "Shown beside a setting that could not be saved for the team because there is no internet connection.",
      },
      "settings.save.failed": {
        description: "Shown beside a setting whose save failed for a reason with no message of its own.",
      },
      "settings.transcription.model.omniFast": {
        description:
          "Radio label for a hosted transcription model: the small, quick version of Meta's " +
          "'Omnilingual' model. 'Omnilingual' is a product name and stays as it is; translate 'fast'.",
      },
      "settings.transcription.model.omniFastDescription": {
        description:
          "One line under the 'Omnilingual fast' model choice. It answers in seconds but writes what it " +
          "hears sound by sound, so the text is rough. 'AI cleanup' is the step that corrects a transcript afterwards.",
      },
      "settings.transcription.model.supports": {
        description: "Tick line on a transcription model's row: the model knows the project's language.",
        placeholders: { language: "The project's language name, e.g. 'Tok Pisin'." },
      },
      "settings.transcription.model.doesNotSupport": {
        description: "Cross line on a transcription model's row: the model does not know the project's language.",
        placeholders: { language: "The project's language name, e.g. 'Tok Pisin'." },
      },
      "settings.transcription.model.seeAll": {
        description: "Disclosure that opens a searchable list of every language a transcription model knows.",
        placeholders: { count: "How many languages, a plain number, e.g. '99'." },
      },
      "settings.transcription.model.examples": {
        description:
          "Under the zero-shot model: how many recorded and transcribed takes in this project it can learn from (at most 10).",
        placeholders: { count: "A plain number from 0 to 10." },
      },
      "settings.transcription.zeroShot.warmupTitle": {
        description:
          "Persistent toast title while the zero-shot speech-recognition model starts on the " +
          "server, shown above a progress bar. The time is an estimate.",
      },
      "settings.transcription.zeroShot.examplesFailed": {
        description: "Error when the project's example recordings for zero-shot transcription fail to load.",
        placeholders: { status: "The HTTP status code, a plain number (data), e.g. '503'." },
      },
      "settings.transcription.zeroShot.batchTitle": {
        description: "Confirmation toast title before transcribing several recordings with the zero-shot model.",
        placeholders: { count: "How many recordings the batch will transcribe, a plain number." },
      },
      "settings.transcription.zeroShot.batchShare": {
        description:
          "Estimated cost of a zero-shot transcription batch, as a share of the organization's " +
          "credits left this week. '≈' means approximately.",
        placeholders: { percent: "A whole-number percentage without the % sign, e.g. '12'." },
      },
      "settings.transcription.zeroShot.batchCredits": {
        description:
          "Estimated cost of a zero-shot transcription batch when the remaining balance is not visible. " +
          "'≈' means approximately.",
        placeholders: { credits: "An already-formatted credit amount, e.g. '40 cr'. Not translated." },
      },
      "settings.localLlm.detectedOne": {
        description:
          "Confirmation shown under the Model field after \"Detect models\" finds exactly " +
          "one model at the local endpoint and auto-fills it into the field.",
        placeholders: {
          model: "The detected model id, e.g. 'qwen/qwen2.5-coder-14b' or 'llama3'. Not translated.",
        },
      },
      "settings.structuralCells.resetTitle": {
        description:
          "Title of the dialog shown after an org maintainer changes the " +
          "heading-counting default, when some projects have set their own " +
          "value and will therefore ignore it. {count} is how many. Asked " +
          "only when that number is above zero.",
        placeholders: { count: "How many projects override the org default." },
      },
      "settings.structuralCells.resetDescription": {
        description:
          "Body of that same dialog, explaining that those projects keep " +
          "their own answer unless reset. The confirm button clears their " +
          "setting so they follow the organization again; the cancel button " +
          "leaves them alone. Pluralized on the same count as the title, " +
          "which it does not print — only 'it' versus 'them' changes.",
      },
      "settings.validationDefaults.textDescription": {
        description:
          "Help text under the 'Required validators (text)' row on the organization's " +
          "Project defaults page. A number picker (1 to 15) sits beside it.",
      },
      "settings.validationDefaults.audioDescription": {
        description:
          "Help text under the 'Required validators (audio)' row on the same page, " +
          "for recordings instead of translations.",
      },
      "settings.validationDefaults.resetTitle": {
        description:
          "Title of the dialog shown after an org maintainer changes one of these " +
          "numbers, when some projects set their own number and will ignore it. " +
          "Asked only when that number of projects is above zero.",
        placeholders: { count: "How many projects set their own number." },
      },
      "settings.validationDefaults.resetDescription": {
        description:
          "Body of that dialog. The confirm button clears those projects' own " +
          "number so they follow the organization; the cancel button leaves them alone.",
      },
      "settings.keyInUse.platform": {
        description:
          "Beside an AI key field or provider choice (Project settings → AI, Preferences, the Set up AI dialog): " +
          "drafts currently go to the platform's own AI, which needs no key of yours.",
        placeholders: { name: "The platform provider's product name, 'Aquilla'. Not translated." },
      },
      "settings.keyInUse.prefsNone": {
        description:
          "Under 'AI provider (advanced)' in Preferences → AI provider keys, when the person has saved no provider " +
          "of their own: projects then use the platform's AI unless the project set its own provider.",
        placeholders: { name: "The platform provider's product name, 'Aquilla'. Not translated." },
      },
      "settings.overrideStatus.allFollow": {
        description:
          "Small status line under an organization default on the Project defaults page " +
          "(validations needed, counting headings, timeline and recording settings). " +
          "Shown when no project has set its own value, so every project uses this default " +
          "and changing it asks no follow-up question.",
      },
      "settings.overrideStatus.someOwnNumber": {
        description:
          "Same status line when some projects set their own number for this default " +
          "(e.g. how many validators are required) and so ignore it. A 'Reset to default' " +
          "link follows it after a middle dot.",
        placeholders: { count: "How many projects set their own number." },
      },
      "settings.overrideStatus.someOwnSetting": {
        description:
          "Same status line for on/off or choice defaults (counting headings, timing lock, " +
          "who may add rows…) when some projects set their own value and ignore the default. " +
          "A 'Reset to default' link follows it after a middle dot.",
        placeholders: { count: "How many projects set their own setting." },
      },
      "settings.overrideStatus.someStricter": {
        description:
          "Status line under the organization's 'who can see the member list' and 'who can see " +
          "member progress' settings (Settings → Security). A project may only make these stricter " +
          "(hide more), never looser; this says how many projects in the organization chose to. " +
          "There is no reset: a stricter project is a deliberate choice.",
        placeholders: {
          count: "Whole number of projects, 1 or more.",
        },
      },
      "settings.overrideStatus.reset": {
        description:
          "Link after that status line. It opens a confirmation asking whether those " +
          "projects should go back to following the organization's default.",
      },
      "settings.overrideStatus.andMore": {
        description:
          "Last line of the list that opens when someone clicks one of the status lines above " +
          "(e.g. '2 projects set their own number'). The list names those projects, one per " +
          "line, each a link to that project; this line counts the ones not named — because " +
          "the list stops at 50, or because the person may not see some of those projects. " +
          "Lower-case 'and': it continues the list of names above it.",
        placeholders: {
          count: "Whole number of projects not named in the list, 1 or more.",
        },
      },
      "settings.mediaDefaults.groupLabel": {
        description:
          "Heading of a group on the organization's Project defaults page holding the timeline and recording defaults " +
          "(timing lock, track editing, who may add and remove cells, recording validation).",
      },
      "settings.sourceText.groupLabel": {
        description: "Heading of the group on the organization's Project defaults page for who may edit source text.",
      },
      "settings.sourceText.label": {
        description: "Row label for the dropdown in that group. The same words as the project setting.",
      },
      "settings.sourceText.description": {
        description:
          "Help text under that row. Says projects follow this unless they set their own, and that the same people may hide a cell and split a line at quotation marks.",
      },
      "settings.sourceText.saveFailed": {
        description: "Error shown when saving the organization's source-text floor fails.",
      },
      "settings.sourceText.blocked": {
        description: "Error shown when someone below maintainer tries to change the organization's source-text floor.",
      },
      "settings.mediaDefaults.timingLockedDescription": {
        description: "Help text under the timing-lock row in that group. An on/off switch sits beside it.",
      },
      "settings.mediaDefaults.allowTrackEditingDescription": {
        description: "Help text under the timeline-track-editing row in that group. An on/off switch sits beside it.",
      },
      "settings.mediaDefaults.cellEditingFloorDescription": {
        description: "Help text under the 'Who can add and remove cells' row in that group. A role picker sits beside it.",
      },
      "settings.mediaDefaults.allowSelfValidationAudioDescription": {
        description: "Help text under the 'Allow validating your own recordings' row in that group. An on/off switch sits beside it.",
      },
      "settings.mediaDefaults.validationRoleFloorAudioDescription": {
        description: "Help text under the 'Minimum role to validate recordings' row in that group. A role picker sits beside it.",
      },
      "settings.mediaDefaults.resetDescription": {
        description:
          "Body of the dialog shown after an org maintainer changes one of these defaults, when some projects set their " +
          "own value and will ignore it. The confirm button clears those projects' own value so they follow the " +
          "organization; the cancel button leaves them alone. Pluralized on how many projects.",
      },
      "settings.personalProvider.trailingPathHint": {
        description:
          "Hint under the personal AI-provider endpoint field, rendered with " +
          "<RichMessage> so the two path fragments keep monospace styling. " +
          "Explains that the endpoint URL may or may not include a trailing " +
          "API path segment.",
        placeholders: {
          v1Path: "Literal, not-translated API path fragment: '/v1'.",
          chatCompletionsPath: "Literal, not-translated API path fragment: '/chat/completions'.",
        },
      },
      "settings.personalProvider.authHeaderHint": {
        description:
          "Hint under the personal AI-provider API-key field, rendered with " +
          "<RichMessage> so the header name/format keeps monospace styling.",
        placeholders: {
          authHeader: "Literal, not-translated HTTP header example: 'Authorization: Bearer …'.",
        },
      },
      "settings.personalProvider.saveOverride": {
        description: "Button that saves the person's own AI provider, used instead of the project's.",
      },
      "settings.personalProvider.updateOverride": {
        description: "The same button when a personal AI provider is already saved.",
      },
      "settings.orgSettingsIndex.description": {
        description:
          "Subtitle under the 'Organization settings' page heading, rendered with " +
          "<RichMessage> so {link} stays a real, routable link to /preferences " +
          "rather than flattening into plain text.",
        placeholders: {
          link:
            "A <Link> element whose visible text is the 'Preferences' string " +
            "(reused from nav.account.preferences) — not a plain value.",
        },
      },
      "settings.orgIdentity.leaveConfirmTitle": {
        description:
          "Title of the confirm dialog that a person opens to leave an organization "
          + "themselves (AQU-1993), not to remove someone else.",
        placeholders: {
          name: "The organization's name — not translated.",
        },
      },
      "settings.orgIdentity.leaveConfirmBody": {
        description:
          "Body of the confirm dialog for leaving an organization. States what the "
          + "person gives up and that an owner must invite them back.",
        placeholders: {
          name: "The organization's name — not translated.",
        },
      },
      "settings.orgIdentity.leftToast": {
        description: "Success toast after the person left an organization.",
        placeholders: {
          name: "The organization's name — not translated.",
        },
      },
      "settings.orgIdentity.deleteConfirmBody": {
        description:
          "Body of the confirm dialog that deletes an organization. Names the " +
          "organization so the owner can see which workspace they are about to remove.",
        placeholders: {
          name: "The organization's name — not translated.",
        },
      },
      "settings.orgIdentity.nameUpdated": {
        description: "Toast after renaming the organization.",
      },
      "settings.orgIdentity.renameFailed": {
        description: "Error when renaming the organization failed.",
      },
      "settings.notifications.groupLabel": {
        description:
          "Card heading over the single comment-email control on the "
          + "Preferences → Notifications page.",
        maxLength: 28,
      },
      "settings.notifications.commentEmailLabel": {
        description:
          "Label of the dropdown that chooses how much comment email the "
          + "signed-in user receives.",
        maxLength: 40,
      },
      "settings.notifications.commentEmailDescription": {
        description:
          "Help text under the comment-email dropdown. Explains what the "
          + "setting covers and reassures the reader that thread grouping is "
          + "not something they have to turn on.",
      },
      "settings.notifications.option.all": {
        description:
          "Dropdown option: send email for every @-mention AND every reply on "
          + "a thread the user is part of. The noisiest of the three.",
        maxLength: 36,
      },
      "settings.notifications.option.mentions": {
        description:
          "Dropdown option, and the default: send email only when someone "
          + "@-mentions this user in a comment. '@-mentions' refers to typing "
          + "@username in a comment — keep the @ symbol.",
        maxLength: 36,
      },
      "settings.notifications.option.off": {
        description:
          "Dropdown option: send no comment email at all. One word if the "
          + "language allows it.",
        maxLength: 20,
      },
      "settings.notifications.loadFailed": {
        description:
          "Inline error shown in place of the dropdown when the current "
          + "setting could not be read from the server.",
      },
      "settings.notifications.saveFailed": {
        description:
          "Inline error shown under the dropdown when saving the chosen "
          + "setting failed; the dropdown reverts to its previous value.",
      },
      "settings.notifications.section.title": {
        description:
          "Nav row title and page heading for the Notifications section of "
          + "personal Preferences.",
        maxLength: 24,
      },
      "settings.notifications.section.description": {
        description:
          "One-line summary under the Notifications nav row on the "
          + "Preferences index, telling the reader what the section holds.",
      },
      "settings.monday.dismissNoticeAriaLabel": {
        description:
          "Accessible name for the small ✕ icon button that dismisses the " +
          "connected/error notice banner after a Monday.com OAuth round trip. " +
          "The button shows only the ✕ glyph, no visible text.",
      },
      "settings.usage.historyChartAriaLabel": {
        description:
          "Accessible description of the 7-day bar-chart container in the " +
          "Usage preferences section (each individual bar has its own tooltip " +
          "and aria-label with that day's value). Distinct from the visible " +
          "'7-day audio history' heading above it — this one names the chart " +
          "as a chart, for a screen-reader user who can't see the bars.",
      },
      "settings.monday.failure.cancelled": {
        description:
          "Why connecting Monday.com failed: the person cancelled or declined on Monday's " +
          "approval screen. Shown on the page Monday returns to and in a red notice on " +
          "the organization's Monday.com settings.",
      },
      "settings.monday.failure.expired": {
        description:
          "Why connecting Monday.com failed: the approval came back more than 10 minutes " +
          "after it was started (or the same approval link was used twice). Shown on the " +
          "page Monday returns to and in a red notice on the organization's Monday.com settings.",
      },
      "settings.monday.failure.rejected": {
        description:
          "Why connecting Monday.com failed: Monday refused to hand over access after the " +
          "person approved. Shown on the page Monday returns to and in a red notice on the " +
          "organization's Monday.com settings.",
      },
      "settings.monday.failure.timeout": {
        description:
          "Red notice in the tab that opened Monday.com for connecting, when 11 minutes " +
          "pass with no word from the Monday tab. \"Reload this page\" means the current " +
          "Aquilla settings page.",
      },
      "settings.monday.openMondayButton": {
        description:
          "Button on the organization's Monday.com settings, beside Disconnect, shown once " +
          "an account is connected. Opens the connected Monday.com account's home page in a " +
          "new tab. \"Monday.com\" is a product name and is not translated.",
      },
      "settings.monday.connectedAsRow": {
        description:
          "Row on the Monday.com (or Airtable — AQU-804) connection card naming the connected user.",
        placeholders: {
          username: "The connected account's display username, or for Airtable its email. Not translated.",
        },
      },
      "settings.airtable.tokenHelp": {
        description:
          "Help under the Airtable personal-access-token field, followed by a 'Create a token in Airtable' link.",
        placeholders: {
          scopes: "Airtable scope names, comma-separated, exactly as Airtable spells them (e.g. 'data.records:read'). Never translated.",
        },
      },
      "settings.airtable.connectedNotice": {
        description: "Confirmation after an Airtable token was accepted and saved for the organization.",
        placeholders: { count: "How many Airtable bases the token can see, a whole number." },
      },
      "settings.monday.connectedOnRow": {
        description:
          "Row on the Monday.com connection card giving the date the connection was made.",
        placeholders: {
          date: "A locale-formatted date string (already localized by the caller before interpolation).",
        },
      },
      "settings.monday.connectedAsOnRow": {
        description:
          "Row on the Monday.com (or Airtable — AQU-804) connection card: who connected it and when.",
        placeholders: {
          username: "The connected account's display username, or for Airtable its email. Not translated.",
          date: "A locale-formatted date string (already localized by the caller before interpolation).",
        },
      },
      "settings.monday.copyInstallLink": {
        description: "Button that copies the Monday.com install link, to send to that workspace's admin.",
      },
      "settings.rosterProgress.rosterOwnerOnlyError": {
        description:
          "Error under the setting when someone who is not an organization owner changes it: who can see the member list.",
      },
      "settings.rosterProgress.progressOwnerOnlyError": {
        description:
          "Error under the setting when someone who is not an organization owner changes it: who can see member progress.",
      },
      "settings.assignmentAuthority.ownerOnlyError": {
        description:
          "Error under the setting when someone who is not an organization owner changes it: who can assign work.",
      },
      "settings.commentPermissions.ownerOnlyError": {
        description:
          "Error under the setting when someone who is not an organization owner changes it: who can comment, or who can resolve others' threads.",
      },
      "settings.termbase.ownerOnlyError": {
        description:
          "Error under the setting when someone who is not an organization owner changes it: who can manage terminology.",
      },
      "settings.providerKeys.forbiddenError": {
        description:
          "Error after saving an organization API key without the needed role. Maintainer and Owner are role names.",
      },
      "settings.providerKeys.geminiPlaceholder": {
        description: "Placeholder in the empty Gemini API key field, for someone who may set it.",
      },
      "settings.providerKeys.setByAdminPlaceholder": {
        description:
          "Placeholder in the read-only key field when the organization has a key the person cannot see or change.",
      },
      "settings.providerKeys.notSetPlaceholder": {
        description: "Placeholder in the read-only key field when the organization has no key.",
      },
      "settings.teamSettings.nameUpdated": {
        description: "Toast after renaming the team.",
      },
      "settings.usage.audioMinutes": {
        description: "A length of audio in whole minutes, in the usage section.",
        placeholders: { minutes: "A whole number." },
      },
      "settings.models.redownload": {
        description: "Button beside an AI model that is already on this device: download it again.",
      },
    },
  },
  surfaces: [],
})
