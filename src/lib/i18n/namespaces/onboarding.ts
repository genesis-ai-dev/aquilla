import { defineNamespace, plural } from "./types"

/**
 * `onboarding` namespace — registered up front by the swarm orchestrator so parallel
 * agents fill only this file and never contend on the `messages/en.ts` barrel.
 *
 * Every key here MUST be prefixed `onboarding.` — the namespace's name is derived
 * from its first key, not from the filename.
 *
 * Scope (AQU-832 wave 4, WS-12): first-run onboarding (wizard steps, product tour,
 * project setup checklist), and the personal account surfaces reachable from
 * Preferences (workspace/appearance/language/privacy/profile settings, API tokens)
 * plus the credit-usage surfaces (org panel, agent dial) since they render inside
 * those same account/org screens. Shared one-word verbs (Save, Cancel, Close,
 * Back, Next, Dismiss, Add, Loading…, Name, Log in) come from `common.*` — not
 * re-keyed here.
 */
export const onboarding = defineNamespace({
  keys: {
    "onboarding.connect.title": "Connect your agent",
    "onboarding.connect.description": "Approve access to one Aquilla project. Your agent gets its credential from Aquilla.",
    "onboarding.connect.approved": "Access approved. Return to your agent to finish connecting. You can revoke access at any time.",
    "onboarding.connect.handoff": "Agent still waiting? Paste this message into its chat. It contains no secrets.",
    "onboarding.connect.handoffCopy": "Copy message",
    "onboarding.connect.handoffFailed": "Could not copy. Select and copy the message above.",
    "onboarding.connect.handoffCopied": "Copied",
    "onboarding.connect.denied": "Access denied. Your agent receives no credential.",
    "onboarding.connect.manage": "Manage agent access",
    "onboarding.connect.account": "Signed in as {username}",
    "onboarding.connect.code": "Connection code",
    "onboarding.connect.review": "Review request",
    "onboarding.connect.agent": "Agent name: {name}",
    "onboarding.connect.unverified": "This name is supplied by the agent and is not verified. Only approve a request you just started.",
    "onboarding.connect.ask": "Read project data and stage changes. Applying changes requires your separate approval.",
    "onboarding.connect.act": "Read project data and apply changes with no further approval.",
    "onboarding.connect.expiry": "Access doesn't expire. You can see when it was last used and revoke it from API tokens at any time.",
    "onboarding.connect.project": "Project",
    "onboarding.connect.choose": "Choose a project",
    "onboarding.connect.noProjects": "You do not have the required access to an available project.",
    "onboarding.connect.modeChanged":
      "The agent asked for {requested} mode. It will get the mode you pick here.",
    "onboarding.connect.pinned":
      "The agent asked for this specific project, so it can't be changed here. Deny the request if it isn't the one you want.",
    "onboarding.connect.scope": "Access to",
    "onboarding.connect.scopeProject": "One project",
    "onboarding.connect.scopeOrg": "A whole organization",
    "onboarding.connect.scopeHint":
      "Organization access covers every project in it, including ones added later. Only organizations and projects where you hold the required role are listed.",
    "onboarding.connect.chooseOrg": "Choose an organization",
    "onboarding.connect.noOrgs": "You do not have the required access to an available organization.",
    "onboarding.connect.confirm": "I started this request and the code {code} matches the code shown by my agent.",
    "onboarding.connect.approve": "Authorize agent",
    "onboarding.connect.deny": "Deny access",
    "onboarding.connect.error": "Unable to complete this request. It may have expired, already been used, or your access may have changed. Check your connection and try again.",
    "onboarding.connect.setup": "Connect an AI agent",
    "onboarding.connect.setupBody": "Copy these instructions to your agent. Approve its request in Aquilla without sharing a token or setting an environment variable.",
    "onboarding.connect.copy": "Copy connection instructions",
    "onboarding.connect.copyError": "Could not copy. Select and copy the instructions below.",
    // — OAuth consent for MCP hosts (ChatGPT, Claude, Codex): /oauth/consent ———
    "onboarding.oauth.title": "Connect {client} to Aquilla",
    "onboarding.oauth.titleGeneric": "Connect an app to Aquilla",
    "onboarding.oauth.description": "This app wants to use Aquilla's agent tools on your behalf. Choose what it can access.",
    "onboarding.oauth.verified": "Request from {host}. The app supplies its own name; Aquilla checked only the domain.",
    "onboarding.oauth.return": "After you choose, you return to {host}.",
    "onboarding.oauth.act": "This app can create and update content in the organizations you select, within your current permissions.",
    "onboarding.oauth.organizations": "Organizations",
    "onboarding.oauth.allOrganizations": "All current organizations",
    "onboarding.oauth.scopeHint": "Only organizations where you have maintainer access or higher appear here. Access includes their current and future projects. Organizations you join later require a new connection.",
    "onboarding.oauth.expiry": "Access expires in 90 days. Reconnect from the app to continue using it. You can revoke the token in Preferences → API tokens.",
    "onboarding.oauth.validation": "Saving a change does not mark it as human-validated. Reviewers validate each translation version on its own.",
    "onboarding.oauth.approve": "Allow access",
    "onboarding.oauth.redirecting": "Returning you to {host}…",
    "onboarding.oauth.invalid": "This connection request is not valid. Start the connection again from the app you came from.",
    "onboarding.oauth.verifiedRegistered": "{client} is registered with Aquilla. Only {client} can complete this connection.",
    "onboarding.oauth.accessRead": "{client} can watch for activity and read content, but cannot change anything.",
    "onboarding.oauth.accessWrite": "{client} can also add comments, translations, drafts and imports, subject to the mode below.",
    "onboarding.oauth.modeAsk": "each change {client} makes waits for a person to approve it.",
    "onboarding.oauth.modeAct": "changes apply immediately, within your current permissions.",
    // AQU-2504 — platform-admin support access, offered only to an admin who
    // has already stepped up in the admin console. The hint is the only place
    // an admin is told what they are granting, so it names all three bounds
    // (expiry, audit, attribution) and the fact that it includes WRITES.
    "onboarding.oauth.supportAccessLegend": "Support access",
    "onboarding.oauth.supportAccessLabel": "Connect for support work",
    "onboarding.oauth.supportAccessHint": "Read and change any organization and project, including ones you are not a member of, so you can look at what a customer is asking about and fix it. Support access has a separate, shorter time limit that starts when the app collects the token. When it ends, the token retains only your ordinary access. Every organization and project you open is recorded in the admin audit log, and anything you change is shown to that organization's own members as done by a platform admin.",
    "onboarding.oauth.supportAccessReplacesOrgs": "Support access covers every organization, so there is nothing to select here.",

    // — Shared small words reused across this namespace's own surfaces ———————
    "onboarding.common.continue": "Continue",
    "onboarding.common.skipForNow": "Skip for now",
    // "Done" reuses `common.done` (identical text)
    // "Copy" reuses `common.copy` (identical text)
    // "Copied" reuses `nav.version.copiedLabel` (identical text)
    // "Creating…" reuses `common.creating` (identical text)

    // — Shared privacy/analytics vocabulary (PrivacyStep + Preferences' Privacy row) —
    "onboarding.privacy.agreeContinue": "Agree and continue",
    "onboarding.privacy.continueWithoutSharing": "Continue without sharing",
    "onboarding.privacy.collectionStarts": "Sharing starts only after you agree and create your account. Your choice applies only to that account.",
    "onboarding.privacy.saveFailed": "Sharing is off because your preference could not be loaded or saved. Check your connection and try again in Preferences.",
    "onboarding.privacy.shareUsageData": "Share usage data",
    "onboarding.privacy.disabledWarning":
      "With analytics disabled, we may not be able to help diagnose problems you encounter.",

    // — Shared time-window labels (credit surfaces + Preferences usage hint) ——
    "onboarding.timeWindow.today": "Today",
    "onboarding.timeWindow.thisWeek": "This week",

    // ═══════════════════════════════════════════════════════════════════════
    // Onboarding wizard shell (OnboardingWizard.tsx)
    // ═══════════════════════════════════════════════════════════════════════
    "onboarding.wizard.setupAriaLabel": "Account setup",
    "onboarding.wizard.stepProgress": "Step {step} of {total}",
    "onboarding.wizard.billingAfterSetup": "Your selected plan and billing interval will be reviewed after setup. No purchase occurs during setup.",
    "onboarding.wizard.billingInvalid": "This plan selection is unavailable. You can finish setup and choose a plan later.",

    // ═══════════════════════════════════════════════════════════════════════
    // Product tour (ProductTour.tsx) — TOUR_STEPS content + chrome
    // ═══════════════════════════════════════════════════════════════════════
    "onboarding.tour.welcome.title": "Welcome to your workspace",
    "onboarding.tour.welcome.body":
      "This quick tour shows you where everything lives. You can skip at any time.",
    "onboarding.tour.orgSwitcher.title": "Switch organizations",
    "onboarding.tour.orgSwitcher.body":
      "Click here to switch between organizations or create a new one.",
    "onboarding.tour.projects.body":
      "Open the project hub for the current organization or All organizations, then filter, sort, open, or create projects from one place.",
    // title reuses `editor.navTitle.assignedToMe` (identical text)
    "onboarding.tour.assigned.body":
      "Jump straight to the segments assigned to you across all projects.",
    "onboarding.tour.settingsStep.title": "Settings & members",
    "onboarding.tour.settingsStep.body":
      "Manage your organization settings, invite members, and configure access here.",
    "onboarding.tour.account.title": "Your account",
    "onboarding.tour.account.body":
      "Access your preferences, add another account, or sign out from here.",
    "onboarding.tour.skipAriaLabel": "Skip tour",
    "onboarding.tour.stepDialogLabel": "Tour step {step} of {total}: {title}",

    // ═══════════════════════════════════════════════════════════════════════
    // Wizard steps
    // ═══════════════════════════════════════════════════════════════════════

    // — WelcomeStep —
    "onboarding.step.welcome.getStarted": "Get started",
    "onboarding.step.welcome.headline": "Welcome to {brand}",
    "onboarding.step.welcome.subheadAquilla":
      "Translators, lifted — the steering system your team can live in.",
    "onboarding.step.welcome.subheadCodex": "The translation steering system your team can live in.",
    "onboarding.step.welcome.subheadHoneycomb":
      "Translation is human work. This is where that work happens.",
    "onboarding.step.welcome.subheadContext":
      "Every translation decision is a context decision. We make that explicit.",

    // — PrivacyStep —
    "onboarding.step.privacy.heading": "Help us improve",
    "onboarding.step.privacy.description":
      "We use product analytics to understand which features people use and where things go wrong.",
    "onboarding.step.privacy.footer": "You can change this anytime in Preferences. Read our",
    "onboarding.step.privacy.policyLink": "Privacy policy",

    // — SignInStep —
    "onboarding.step.signIn.signedInAs": "Signed in as {username}",
    "onboarding.step.signIn.readyBlurb":
      "AI translations, sync, and cloud import are available.",
    "onboarding.step.signIn.orgCheckFailed":
      "You're signed in, but we couldn't check whether this account has finished setup. Check your connection and try again.",
    "onboarding.step.signIn.headingSignup": "Create an Aquilla account",
    "onboarding.step.signIn.headingLogin": "Log in to Aquilla",
    // "Reset your password" reuses `auth.resetPassword.title`
    "onboarding.step.signIn.unlockBlurb":
      "Unlock AI-powered translations, sync across devices, and import projects from the cloud.",
    // "Already have an account?" reuses `auth.join.alreadyHaveAccount`
    // "New to Aquilla?" reuses `nav.account.newToFrontier`
    "onboarding.step.signIn.createOne": "Create one",
    "onboarding.step.signIn.devLogin": "Dev login (skip auth)",

    // — NameStep —
    "onboarding.step.name.heading": "What should we call you?",
    "onboarding.step.name.description": "This name appears on your edits and comments.",
    "onboarding.step.name.displayNameLabel": "Display name",
    "onboarding.step.name.displayNamePlaceholder": "Anonymous translator",

    // — IntentStep —
    "onboarding.step.intent.heading": "How will you use Aquilla?",
    "onboarding.step.intent.description":
      "This just tailors your setup — you can change it later.",
    "onboarding.step.intent.personalTitle": "Just me",
    "onboarding.step.intent.personalDescription":
      "A personal workspace to translate on my own.",
    "onboarding.step.intent.teamTitle": "My team",
    "onboarding.step.intent.teamDescription":
      "Set up an organization and invite collaborators to translate together.",

    // — OrgStep —
    "onboarding.step.org.signInRequired": "Sign in to create an organization.",
    // create-failed error reuses `org.createDialog.genericError` (identical text)
    "onboarding.step.org.heading": "Set up your organization",
    "onboarding.step.org.description":
      "Give your team a home, and invite collaborators to get started together.",
    // "Organization name" label reuses `org.createDialog.nameLabel` (identical text)
    // "Acme Bible Translation" placeholder reuses `org.createDialog.namePlaceholder` (identical text)
    "onboarding.step.org.inviteLabel": "Invite teammates (optional)",
    "onboarding.step.org.inviteDescription":
      "Comma- or space-separated emails. They'll get a link to join.",
    // "Create organization" button reuses `org.createDialog.title` (identical text)

    // — ProjectStep —
    "onboarding.step.project.createFailed": "Failed to create project.",
    "onboarding.step.project.signInHeading": "Sign in to create a project",
    "onboarding.step.project.signInDescription":
      "Projects are stored on the server. You need to be signed in so the project is accessible on all your devices and opens without access errors.",
    "onboarding.step.project.backToSignIn": "Back to sign in",
    "onboarding.step.project.doThisLater": "Do this later",
    "onboarding.step.project.heading": "Create your first project",
    "onboarding.step.project.description":
      "You can import files and invite collaborators after setup.",
    // "Project name" label reuses `projectSettings.info.nameLabel` (identical text)
    // "My Translation Project" placeholder reuses `projectSettings.create.namePlaceholder` (identical text)
    // "Source language" label reuses `projectSettings.info.sourceLanguageLabel` (identical text)
    "onboarding.step.project.sourceLanguagePlaceholder": "English",
    "onboarding.step.project.targetLanguagePlaceholder": "French",
    // "Create Project" button reuses `projectSettings.create.submitCreate` (identical text)

    // — ReadyStep —
    "onboarding.step.ready.heading": "You're all set!",
    "onboarding.step.ready.description": "{projectName} is ready. We'll walk you through setting up AI and inviting collaborators next.",
    "onboarding.step.ready.startTranslating": "Start translating",

    // ═══════════════════════════════════════════════════════════════════════
    // Setup checklist drawer + steps (project workspace, post-onboarding)
    // ═══════════════════════════════════════════════════════════════════════

    // — SetupChecklistDrawer shell —
    "onboarding.checklist.drawer.title": "Project setup",
    "onboarding.checklist.drawer.description":
      "A few quick steps so AI suggestions, voice, and collaboration are ready before you dive in.",
    "onboarding.checklist.drawer.progress": "{completed} of {total} complete",
    "onboarding.checklist.drawer.allSetTitle": "You're all set",
    "onboarding.checklist.drawer.allSetDescription":
      "You can reopen this checklist any time from the project header.",
    "onboarding.checklist.drawer.hideButton": "Hide checklist and start translating",

    // — RoleGatedStep —
    "onboarding.checklist.roleGated.tooltip": "{action} is available to {role} and above.",

    // — ImportFilesStep + shared checklist-item copy —
    "onboarding.checklist.importFiles.title": "Import files",
    "onboarding.checklist.importFiles.stepDescription":
      "Bring in your source text first — USFM, plain text, or other supported formats. Everything else works on specific files.",
    "onboarding.checklist.importFiles.description":
      "Import your source text first — USFM, plain text, or other supported formats. Everything else (AI suggestions, voice, and collaboration) works on specific files, so importing first sets you up for success.",
    "onboarding.checklist.importFiles.countImported": plural({
      one: "{count} file imported",
      other: "{count} files imported",
    }),
    "onboarding.checklist.importFiles.importMore": "Import more files",

    // — AiInstructionsStep —
    "onboarding.checklist.aiInstructions.title": "Set translation instructions",
    "onboarding.checklist.aiInstructions.stepDescription":
      "Tell the AI how to translate this project — audience, tone, names, style. Every AI draft follows them.",
    "onboarding.checklist.aiInstructions.openButton": "Open instructions",
    "onboarding.checklist.aiInstructions.actionLabel": "Editing translation instructions",

    // — AiProviderStep —
    "onboarding.checklist.aiProvider.description":
      "AI fills in suggested translations as you go and keeps style consistent across the project. " +
      "You can change this later in Project settings.",
    "onboarding.checklist.aiProvider.frontierSignInRequired":
      "Sign in with an Aquilla account to use Aquilla AI.",
    // "Endpoint URL is required" reuses `projectSettings.advancedLlm.endpointRequiredError` (identical text)
    "onboarding.checklist.aiProvider.frontierLabel": "Aquilla AI",
    "onboarding.checklist.aiProvider.recommendedBadge": "Recommended",
    "onboarding.checklist.aiProvider.frontierSignedIn":
      "Signed in as {username} — no setup needed.",
    // "Custom endpoint" reuses `projectSettings.advancedLlm.providerCustomName` (identical text)
    "onboarding.checklist.aiProvider.customDescription":
      "Self-hosted, local, or any OpenAI-compatible server.",
    // "Endpoint URL" label reuses `projectSettings.advancedLlm.endpointLabel` (identical text)
    // "Model" label reuses `projectSettings.advancedLlm.modelLabel` (identical text)
    // "(optional)" reuses `common.optionalFieldNote` (identical text)
    "onboarding.checklist.aiProvider.saveButton": "Save provider",

    // — AiModelsStep — model metadata (was module-level ModelMeta consts)
    "onboarding.checklist.aiModels.whisper.label": "Whisper transcription",
    // Whisper blurb reuses `audio.consent.whisper.short` (identical text — AQU-1211)
    "onboarding.checklist.aiModels.mms.label": "MMS multilingual voices",
    "onboarding.checklist.aiModels.mms.blurb":
      "On-device voices for many languages — one language model per download.",
    "onboarding.checklist.aiModels.title": "Configure voice & transcription",
    "onboarding.checklist.aiModels.stepDescription":
      "Gemini TTS is recommended for voice; Whisper transcription runs locally.",
    "onboarding.checklist.aiModels.actionLabel": "Configuring voice and transcription",
    "onboarding.checklist.aiModels.intro":
      "AI features are optional. Pick what you want — nothing downloads until you tap the button.",
    "onboarding.checklist.aiModels.expandTitle": "Set up transcription & voice",
    "onboarding.checklist.aiModels.expandHint": "Click to choose specific features",
    "onboarding.checklist.aiModels.transcriptionLegend": "Transcription",
    "onboarding.checklist.aiModels.voiceLegend": "Voice generation",
    "onboarding.checklist.aiModels.noneLabel": "None — set up later",
    "onboarding.checklist.aiModels.noneHint":
      "Skip voice generation. You can come back from project settings.",
    "onboarding.checklist.aiModels.geminiLabel": "Gemini (cloud, your own key)",
    "onboarding.checklist.aiModels.geminiHint":
      "Highest quality, promptable voices. Needs a Google AI Studio API key. No local download.",
    "onboarding.checklist.aiModels.geminiKeySaved": "Gemini key saved",
    // replace button reuses `audio.clone.replaceButton` (identical text)
    // "Gemini API key" label reuses `projectSettings.voice.geminiKeyLabel` (identical text)
    "onboarding.checklist.aiModels.saveKey": "Save key",
    "onboarding.checklist.aiModels.geminiKeyHelp":
      "Get a key at aistudio.google.com/apikey. Stored locally and sent directly to Google.",
    "onboarding.checklist.aiModels.geminiKeyMissing":
      "Enter your Gemini API key, or choose “None — set up later” above.",
    "onboarding.checklist.aiModels.geminiKeyInvalid":
      "That doesn’t look like a Gemini key — they start with “AIza”. Double-check and paste again.",
    "onboarding.checklist.aiModels.downloadNotice": "~{size} MB to download",
    "onboarding.checklist.aiModels.downloadProgress": "{pct}% · {loaded} / {total}",
    "onboarding.checklist.aiModels.downloadPartial": "{loaded} of ~{size} MB",
    "onboarding.checklist.aiModels.downloadStarting": "Starting download… (~{size} MB)",
    "onboarding.checklist.aiModels.downloadWarning":
      "Large downloads can take several minutes on slow or metered connections. The download keeps going in the background — you can keep working.",
    "onboarding.checklist.aiModels.nothingSelected": "Nothing selected",
    // "Ready" reuses `autopilot.readiness.level.ready` (identical text)
    "onboarding.checklist.aiModels.downloadingButton": "Downloading…",
    "onboarding.checklist.aiModels.downloadButton": "Download",
    "onboarding.checklist.aiModels.downloadButtonWithSize": "Download ~{size} MB",
    "onboarding.checklist.aiModels.keepWorking": "You can keep working — this won't block you.",
    "onboarding.checklist.aiModels.readyToUse": "Ready to use.",
    "onboarding.checklist.aiModels.skippedNotice": "Voice & transcription skipped for this project.",
    "onboarding.checklist.aiModels.setUpAnyway": "Set up anyway",
    "onboarding.checklist.aiModels.skipLink": "We don’t use voice or transcription — skip this",
    "onboarding.checklist.aiModels.statusFailed": "Failed",
    "onboarding.checklist.aiModels.statusDownloading": "Downloading",
    "onboarding.checklist.aiModels.sizeMb": "{size} MB",

    // — InviteStep —
    "onboarding.checklist.invite.title": "Invite collaborators",
    "onboarding.checklist.invite.stepDescription":
      "Translators and reviewers join with the same permissions you choose.",
    "onboarding.checklist.invite.actionLabel": "Inviting collaborators",
    "onboarding.checklist.invite.descriptionPrefix": "Add teammates as",
    "onboarding.checklist.invite.descriptionSuffix":
      "— they can read, comment, and edit cells. You can change roles or upgrade them in Project " +
      "settings → Members.",
    "onboarding.checklist.invite.usernameLabel": "Invite by Aquilla username",
    "onboarding.checklist.invite.usernamePlaceholder": "e.g. mariad",
    "onboarding.checklist.invite.signInRequired": "Sign in to invite by username.",
    "onboarding.checklist.invite.addedPrefix": "Added",
    "onboarding.checklist.invite.addedSuffix": "as contributor.",
    "onboarding.checklist.invite.noSuchUser": "No Aquilla user named “{username}”.",
    "onboarding.checklist.invite.addFailed": "Couldn't add member.",
    // link sign-in-required error reuses `projectSettings.share.signInToInvite` (identical text)
    "onboarding.checklist.invite.linkCreateFailed":
      "Couldn't create invite. Try again, or check your permission on this project.",
    "onboarding.checklist.invite.shareLinkLabel": "Or share a link",
    "onboarding.checklist.invite.createLinkButton": "Create link",
    // "Copied!" reuses `nav.report.copied`; "Copied" (aria) reuses `nav.version.copiedLabel` — identical text
    "onboarding.checklist.invite.copyLinkAriaLabel": "Copy invite link",
    // "Create another link" reuses `projectSettings.share.createAnotherLinkButton` (identical text)
    "onboarding.checklist.invite.shareLinkHint":
      "Anyone with the link joins as a contributor after signing in. Use this when you don't have the recipient's username yet.",

    // — LinkStep: optional steps that open the surface where the work happens —
    "onboarding.checklist.standards.title": "Set project standards",
    "onboarding.checklist.standards.description":
      "Style guides and translation standards the AI will follow.",
    "onboarding.checklist.standards.actionLabel": "Open standards",
    "onboarding.checklist.glossary.title": "Import terminology",
    "onboarding.checklist.glossary.description":
      "Existing term lists (CSV, TBX, LIFT) to keep terminology consistent.",
    "onboarding.checklist.glossary.actionLabel": "Open terminology",

    // ═══════════════════════════════════════════════════════════════════════
    // System prompt nudge (editor banner)
    // ═══════════════════════════════════════════════════════════════════════
    "onboarding.systemPromptNudge.message":
      "This project has no translation instructions yet.",
    "onboarding.systemPromptNudge.detail":
      "Tell the AI your audience, tone and style — every AI draft on the project follows them.",
    // "Customize" button reuses `common.customize` (identical text)

    // ═══════════════════════════════════════════════════════════════════════
    // Preferences (src/pages/Preferences.tsx)
    // ═══════════════════════════════════════════════════════════════════════

    // — Rail / theme / group option labels —
    "onboarding.preferences.rail.left": "Left rail",
    "onboarding.preferences.rail.top": "Top bar",
    "onboarding.preferences.theme.system": "System",
    "onboarding.preferences.theme.light": "Light",
    "onboarding.preferences.theme.dark": "Dark",
    // "General" group label reuses `common.general` (identical text)
    "onboarding.preferences.group.aiPersonalization": "AI & personalization",
    "onboarding.preferences.group.account": "Account",

    // — Translator profile fields (was PROFILE_TEXT_FIELDS) —
    // AQU-2263: says what it does; "Assistant language" stays the project-wide one.
    "onboarding.preferences.profile.responseLanguage.label": "The assistant answers me in",
    "onboarding.preferences.profile.responseLanguage.placeholder":
      "e.g. Tagalog — the AI replies in this language",
    "onboarding.preferences.profile.age.label": "Age",
    "onboarding.preferences.profile.age.placeholder": "e.g. 32",
    "onboarding.preferences.profile.gender.label": "Gender",
    "onboarding.preferences.profile.gender.placeholder": "e.g. Female",
    "onboarding.preferences.profile.educationLevel.label": "Level of education",
    "onboarding.preferences.profile.educationLevel.placeholder": "e.g. High school",
    "onboarding.preferences.profile.religiousBackground.label": "Religious background",
    "onboarding.preferences.profile.religiousBackground.placeholder": "e.g. Christian",
    "onboarding.preferences.profile.translationExperience.label": "Translation experience",
    "onboarding.preferences.profile.translationExperience.placeholder": "e.g. 2 years",
    "onboarding.preferences.profile.geographicalSetting.label": "Geographical setting",
    "onboarding.preferences.profile.geographicalSetting.placeholder": "e.g. Rural, Asia",
    "onboarding.preferences.profile.otherInfoLabel": "Other relevant information",
    "onboarding.preferences.profile.otherInfoPlaceholder":
      "Anything else that should shape the summaries you get",

    // — WorkspaceSection —
    "onboarding.preferences.workspace.groupLabel": "Workspace",
    "onboarding.preferences.workspace.railLabel": "Sidebar tab layout",
    "onboarding.preferences.workspace.railDescription":
      "Show Files, Chat, and Search as a vertical rail on the left or a horizontal bar across the top of the sidebar.",
    "onboarding.preferences.workspace.confirmReplaceLabel":
      "Confirm before replacing a translation",
    "onboarding.preferences.workspace.confirmReplaceDescription":
      "Ask for confirmation when Translate with AI replaces a cell that already has a translation. Validated cells always require confirmation regardless of this setting.",

    // — AppearanceSection —
    "onboarding.preferences.appearance.groupLabel": "Theme",
    "onboarding.preferences.appearance.themeDescription":
      "Follow your system appearance or choose a theme for this device.",
    "onboarding.preferences.fontSize.groupLabel": "App font size",
    "onboarding.preferences.fontSize.rowDescription":
      "The overall size of menus, sidebars, settings, and editor cell text. A file's Editor settings " +
      "can override the cell size; reset there to follow this size again.",
    "onboarding.preferences.fontSize.small": "Small",
    "onboarding.preferences.fontSize.default": "Default",
    "onboarding.preferences.fontSize.large": "Large",
    "onboarding.preferences.fontSize.extraLarge": "Extra large",

    // — LanguageSection — group label reuses `language.label` (identical text)
    "onboarding.preferences.language.rowDescription":
      "The language the app's own interface (menus, buttons, messages) is shown in.",

    // — PrivacySection —
    "onboarding.preferences.privacy.groupLabel": "Analytics",

    // — TranslatorProfileSection —
    "onboarding.preferences.profileSection.groupLabel": "About you",
    "onboarding.preferences.profileSection.rowLabel": "Profile fields",
    "onboarding.preferences.profileSection.rowDescription":
      "All fields are optional. Stored on this device and sent to the AI to tailor your summaries.",

    // — PREFERENCE_SECTIONS index entries (title reuses the group labels above
    //   where the English is identical; description is the nav-row summary,
    //   distinct from each section's own in-page description) —
    "onboarding.preferences.section.workspace.description":
      "Layout and editing behavior for the project workspace.",
    "onboarding.preferences.section.appearance.title": "Appearance",
    "onboarding.preferences.section.appearance.description": "How the workspace looks on this device.",
    "onboarding.preferences.section.language.description":
      "The language the app's own interface is shown in.",
    "onboarding.preferences.section.privacy.title": "Privacy",
    "onboarding.preferences.section.privacy.description":
      "Control what's shared with us about how you use the app.",
    "onboarding.preferences.section.profile.title": "Translator profile",
    "onboarding.preferences.section.profile.description":
      "Tell the AI about yourself so its summaries and answers fit your context — and so it replies in your language.",
    "onboarding.preferences.section.providerKeys.title": "AI provider keys",
    "onboarding.preferences.section.providerKeys.description":
      "Optional personal AI provider override for this device only.",
    "onboarding.preferences.section.localModels.title": "On-device AI models",
    "onboarding.preferences.section.localModels.description":
      "Whisper transcription and MMS voices run in your browser — stored once and shared across all projects on this device.",
    // Tauri desktop app only — not shown in the browser SPA (no local proxy to configure
    // there). Named "Offline AI provider" rather than "Local LLM" so it doesn't read as a
    // sibling of "Local models" right above it — that section is on-device Whisper/MMS
    // voice models (speech, always active); this one is a text-generation endpoint (chat/
    // translation, offline-only), the same shape of setting as "AI provider keys" above but
    // for when there's no connection at all.
    "onboarding.preferences.section.localLlm.title": "Offline AI provider",
    "onboarding.preferences.section.localLlm.description":
      "The endpoint used for AI translations when this device has no connection — separate from the on-device voice models above.",
    "onboarding.preferences.section.usage.title": "Usage",
    "onboarding.preferences.section.usage.description": "Your audio and AI activity. No pricing is shown here.",
    "onboarding.preferences.section.apiTokens.title": "API tokens",
    "onboarding.preferences.section.apiTokens.description":
      "Personal access tokens for the Agent API. Anyone holding a token can act with your access, up to its scope — treat it like a password.",

    // — Index hints —
    "onboarding.preferences.hint.sharingOn": "Sharing on",
    "onboarding.preferences.hint.sharingOff": "Sharing off",
    "onboarding.preferences.hint.profileSet": "{filled}/{total} set",
    "onboarding.preferences.hint.notSet": "Not set",
    "onboarding.preferences.hint.personal": "Personal",
    "onboarding.preferences.hint.onDevice": "On-device",
    "onboarding.preferences.hint.offlineOnly": "Offline only",

    // — Page chrome — title reuses `nav.account.preferences` (identical text)
    "onboarding.preferences.pageDescription":
      "Personal preferences that apply to you across all projects.",
    "onboarding.preferences.dialogDescription": "Personal preferences that apply across projects.",

    // ═══════════════════════════════════════════════════════════════════════
    // API tokens (src/components/settings/ApiTokensSection.tsx)
    // ═══════════════════════════════════════════════════════════════════════
    // "30 days" expiry option reuses `common.thirtyDays` (identical text)
    "onboarding.apiTokens.expiry.90d": "90 days",
    // "No expiry" expiry option reuses `common.noExpiry` (identical text)
    "onboarding.apiTokens.scope.projectFallback": "Project {id}",
    "onboarding.apiTokens.scope.orgFallback": "Org {id}",
    "onboarding.apiTokens.scope.unscoped": "Unscoped (personal)",
    "onboarding.apiTokens.loadFailed": "Failed to load tokens.",
    "onboarding.apiTokens.heading": "Access",
    "onboarding.apiTokens.yourTokensLabel": "Your tokens",
    "onboarding.apiTokens.empty":
      "No tokens yet. Mint one to let an agent call the Agent API on your behalf.",
    "onboarding.apiTokens.revokedBadge": "Revoked",
    "onboarding.apiTokens.expiredBadge": "Expired",
    // "Expires {date}" row text reuses `common.expiresOn` (identical text)
    "onboarding.apiTokens.lastUsedOn": "Last used {date}",
    "onboarding.apiTokens.createdOn": "Created {date}",
    "onboarding.apiTokens.scope.orgBadge": "Whole org: {name}",
    "onboarding.apiTokens.scope.projectBadge": "Project: {name}",
    "onboarding.apiTokens.agentSetupButton": "Agent setup",
    // "Revoke" button reuses `common.revoke` (identical text)
    "onboarding.apiTokens.revokeDialogTitle": "Revoke token?",
    "onboarding.apiTokens.revokeWarning":
      "({prefix}…) will stop working immediately. This can't be undone.",
    "onboarding.apiTokens.revokeFailed": "Failed to revoke token.",
    // "Revoking…" busy label reuses `common.revoking` (identical text)
    "onboarding.apiTokens.revokeTokenButton": "Revoke token",
    "onboarding.apiTokens.uncollected.label": "Approved, not collected yet",
    "onboarding.apiTokens.uncollected.body":
      "You approved these connections, but the agent has not collected its token. Revoke any you no longer want.",
    "onboarding.apiTokens.uncollected.loadFailed": "Could not load approved connections. Reload the page to try again.",
    "onboarding.apiTokens.uncollected.dialogTitle": "Revoke connection?",
    "onboarding.apiTokens.uncollected.dialogBody":
      "{agent} will not be able to collect its token. To connect it later, the agent must send a new request.",
    "onboarding.apiTokens.uncollected.revokeButton": "Revoke connection",
    "onboarding.apiTokens.uncollected.revokeFailed": "Could not revoke the connection. Try again.",
    "onboarding.apiTokens.uncollected.alreadyCollected":
      "This connection is no longer waiting. If the agent collected its token, revoke it under Your tokens.",
    "onboarding.apiTokens.newTokenDialogTitle": "Your new API token",
    "onboarding.apiTokens.showOnceWarning":
      "Copy this now — you will not see it again. If you lose it, revoke this token and mint a new one.",
    // Pasting a token into a chat window is the most common way these leak:
    // the transcript, and often the vendor's logs, keep it for the token's
    // whole 30-day life. Say so at the one moment the plaintext is on screen.
    "onboarding.apiTokens.exposureWarning":
      "Anyone holding this token has your {mode}-mode access to this scope until it expires or you revoke it. Put it straight into a credential store or a private file. Don't paste it into a chat, a terminal command, or anything an agent prints — it stays in those transcripts and logs.",
    "onboarding.apiTokens.exposureConnectHint":
      "Connecting an agent? \"Connect an AI agent\" above is safer: the agent gets its own credential directly and the token never passes through you.",
    "onboarding.apiTokens.agentHandoffHint":
      "Handing this to an agent? Copy the token wrapped in a ready-to-paste prompt that sends the agent to the API's self-describing endpoint to learn what it can do, and spells out this token's {mode} mode.",
    "onboarding.apiTokens.copyFailed": "Could not copy. Select and copy the token above before closing this window.",
    "onboarding.apiTokens.copyAgentInstructions": "Copy agent instructions",
    "onboarding.apiTokens.agentInstructionsDialogTitle": "Instructions for your agent",
    "onboarding.apiTokens.agentInstructionsBody":
      "Paste this into Claude Code, Codex, or any agent chat. It gives the agent the token, points it at the API's own self-describing endpoint so it discovers what's available rather than trusting a snapshot, and tells it how this token's {mode} mode limits what it can do without you.",
    "onboarding.apiTokens.agentInstructionsPlaceholderNote":
      "Replace the placeholder with the token you copied when you minted it.",
    "onboarding.apiTokens.copyInstructionsButton": "Copy instructions",
    "onboarding.apiTokens.newTokenTrigger": "New token",
    "onboarding.apiTokens.newTokenDialogHeading": "New API token",
    "onboarding.apiTokens.namePlaceholder": "e.g. Import agent",
    // AQU-1242: access is the write ceiling, asked before mode because it
    // decides whether mode applies at all.
    "onboarding.apiTokens.accessLabel": "Access",
    "onboarding.apiTokens.accessReadLabel": "Read-only",
    "onboarding.apiTokens.accessReadDescription":
      "the agent can read, search and export, but cannot change anything.",
    "onboarding.apiTokens.accessWriteLabel": "Read and write",
    "onboarding.apiTokens.accessWriteDescription":
      "the agent can also propose and apply changes, subject to the mode below.",
    "onboarding.apiTokens.accessReadBadge": "Read-only",
    "onboarding.apiTokens.identityBadge": "Translator names visible",
    "onboarding.apiTokens.creationBadge": "Can create projects automatically",
    "onboarding.apiTokens.mintUnconfirmed": "Token creation could not be confirmed. Check your token list before trying again. Revoke any new token you couldn't copy.",
    "onboarding.apiTokens.connectedAppBadge": "Connected app",
    "onboarding.apiTokens.modeNotApplicable":
      "Mode only applies to a token that can write. A read-only token has nothing to approve.",
    // "Mode" field label reuses `common.modeLabel` (identical text)
    "onboarding.apiTokens.modeAskLabel": "Ask",
    "onboarding.apiTokens.modeAskDescription": "every write waits for your approval.",
    "onboarding.apiTokens.modeActLabel": "Act",
    "onboarding.apiTokens.modeActDescription":
      "writes apply immediately. Requires a project below where you're a maintainer.",
    "onboarding.apiTokens.orgLabel": "Organization",
    "onboarding.apiTokens.orgPlaceholder": "No organization (personal)",
    "onboarding.apiTokens.orgHint": "Only orgs where you're at least a contributor are listed.",
    "onboarding.apiTokens.projectPlaceholder": "No project (org-wide)",
    "onboarding.apiTokens.retryFailed": "An app tried to use expired API token {prefix}… and the request failed.",
    "onboarding.apiTokens.justExpired": "API token {prefix}… has expired.",
    "onboarding.apiTokens.multipleUpcoming": "{count} API tokens are expiring soon. The next expires on {date}.",
    "onboarding.apiTokens.multipleExpired": "You have expired API tokens.",
    "onboarding.apiTokens.replace": "Choose New token and replace any expired tokens still in use.",
    "onboarding.apiTokens.reconnect": "Reconnect affected agents from their apps.",
    "onboarding.apiTokens.acknowledge": "Hide reminder until expiry",
    "onboarding.apiTokens.resume": "Show reminder again",
    "onboarding.apiTokens.noticeFailed": "Could not save your reminder preference. Please try again.",
    "onboarding.apiTokens.personalReminder": "API token {prefix}… expires on {date}. Replace it in your integrations before then.",
    "onboarding.apiTokens.oauthReminder": "Agent token {prefix}… expires on {date}. Reconnect your agent to keep using it.",
    "onboarding.apiTokens.manage": "Manage API tokens",
    "onboarding.apiTokens.noExpiryWarning": "This token never expires. Anyone who gets it can use its permissions until you revoke it or reset your password. Choose an expiry date to limit this risk.",
    "onboarding.apiTokens.expiryLabel": "Expiry",
    // AQU-1180 — the mint screen has to say in plain words what turning this on
    // exposes, because the people exposed are not the person clicking.
    "onboarding.apiTokens.piiLabel": "Show translator names to the agent",
    "onboarding.apiTokens.piiDescription":
      "Off by default: the agent sees a stable anonymous ID per person instead of a name, so it can tell edits apart without knowing who made them. Turn this on and every name it reads is sent to whichever AI service you paste the token into, and kept in that service's logs. Only an owner of the selected organization or project can turn it on.",
    "onboarding.apiTokens.piiRequiresOwner":
      "Select an organization or project you own to enable this.",
    "onboarding.apiTokens.canCreateProjectsLabel": "Allow creating new projects automatically",
    "onboarding.apiTokens.canCreateProjectsDescription":
      "Off by default: creating a new project always asks for browser approval. Turn this on to let an org-wide act token create projects inside the selected organization unattended.",
    "onboarding.apiTokens.canCreateProjectsRequiresOrgOwnerAct":
      "Select an organization you own (no single project) with Write access and Act mode to enable this.",
    "onboarding.apiTokens.nameRequired": "Give this token a name.",
    "onboarding.apiTokens.mintFailed": "Failed to mint token.",
    "onboarding.apiTokens.mintingButton": "Minting…",
    "onboarding.apiTokens.mintTokenButton": "Mint token",

    // ═══════════════════════════════════════════════════════════════════════
    // Credit-usage surfaces (org CreditsPanel, agent CreditsDial, rail palette)
    // ═══════════════════════════════════════════════════════════════════════
    // agent rail label reuses `nav.dock.agentTab` (identical text)
    "onboarding.credits.rail.llm": "Chat",
    "onboarding.credits.rail.tts": "TTS",
    "onboarding.credits.panelTitle": "AI credits",
    "onboarding.credits.panelDescription": "Usage against daily and weekly caps, broken down by feature",
    "onboarding.credits.agentSpendNote": "Agent usage (separate cap, 5× credit rate)",
    "onboarding.credits.dialSummary": "Agent credits used today: {credits}",
    "onboarding.credits.popoverAgentTitle": "Agent credits",
    "onboarding.credits.popoverAllUsageTitle": "All AI usage (all features)",
    "onboarding.credits.dialFooter": "{remaining} agent credits left today · caps set by your org",
  },
  context: {
    _context: {
      description:
        "First-run onboarding and account preferences — the setup checklist that teaches the app, the product tour, and the personal settings screens (profile, appearance, API tokens). These are the first strings a new translator reads, often before they understand the product's vocabulary, so prefer plain wording over internal jargon.",
    },
    keys: {
      "onboarding.wizard.setupAriaLabel": {
        description:
          "Screen-reader name of the full-page onboarding wizard container. Not visible on screen.",
      },
      "onboarding.wizard.stepProgress": {
        description:
          "Screen-reader label on the step-dots progressbar in the onboarding wizard, stating position.",
        placeholders: {
          step: "Current step number (1-based).",
          total: "Total number of steps in the wizard (8).",
        },
      },
      "onboarding.wizard.billingAfterSetup": {
        description:
          "Note above the onboarding wizard when the user arrived from a pricing link with a plan already chosen. The plan is reviewed after setup; nothing is bought during setup.",
      },
      "onboarding.wizard.billingInvalid": {
        description:
          "Alert above the onboarding wizard when the pricing link the user arrived from names a plan or billing interval that does not exist. Setup can still be finished.",
      },
      "onboarding.tour.skipAriaLabel": {
        description: "Accessible name of the small X button that dismisses the whole product tour.",
      },
      "onboarding.tour.stepDialogLabel": {
        description:
          "Screen-reader label on the tour tooltip's dialog role, read before its visible content.",
        placeholders: {
          step: "Current tour step number (1-based, after role filtering).",
          total: "Total number of tour steps the viewer can see.",
          title: "That step's own title string (already translated).",
        },
      },
      "onboarding.step.signIn.signedInAs": {
        description:
          "Heading shown on the sign-in wizard step when the visitor already has an active session.",
        placeholders: { username: "The signed-in user's handle. Not translated." },
      },
      "onboarding.step.ready.description": {
        description: "Confirmation sentence on the final onboarding step, naming the project just created.",
        placeholders: { projectName: "The new project's name, as entered by the user. Not translated." },
      },
      "onboarding.step.welcome.headline": {
        description: "Heading of the first sign-up step.",
        placeholders: {
          brand: "The product's name, not translated.",
        },
      },
      "onboarding.step.welcome.subheadAquilla": {
        description:
          "Tagline under 'Welcome to Aquilla' on the first sign-up step. Aquilla means eagle, hence 'lifted'.",
      },
      "onboarding.step.welcome.subheadCodex": {
        description: "Tagline under 'Welcome to Codex' on the first sign-up step.",
      },
      "onboarding.step.welcome.subheadHoneycomb": {
        description: "Tagline under 'Welcome to Honeycomb Studio' on the first sign-up step.",
      },
      "onboarding.step.welcome.subheadContext": {
        description: "Tagline under 'Welcome to Context Studio' on the first sign-up step.",
      },
      "onboarding.checklist.drawer.progress": {
        description:
          "Small status line under the setup checklist's progress bar, stating how many of the steps are done.",
        placeholders: {
          completed: "Number of checklist items completed so far.",
          total: "Total number of checklist items.",
        },
      },
      "onboarding.checklist.roleGated.tooltip": {
        description:
          "Tooltip shown over a checklist step whose action is disabled because the viewer's project role is below the required floor.",
        placeholders: {
          action: "Short description of the gated action, e.g. 'Editing translation instructions'. Already translated at the call site.",
          role: "The minimum role name required, already pluralised (e.g. 'Maintainers'). Comes from common.role.*.",
        },
      },
      "onboarding.checklist.importFiles.countImported": {
        description:
          "Confirmation line under the Import files checklist step, once at least one file has been imported.",
        placeholders: { count: "Number of files imported into the project so far." },
      },
      "onboarding.checklist.aiProvider.frontierSignedIn": {
        description:
          "Description under the 'Aquilla AI' provider option once the viewer is signed in, naming their account.",
        placeholders: { username: "The signed-in user's handle. Not translated." },
      },
      "onboarding.checklist.aiModels.downloadNotice": {
        description:
          "Small notice above the download button in the voice/transcription checklist step, stating the total pending download size.",
        placeholders: { size: "Total megabytes to download for every currently-selected, not-yet-ready model. A plain number." },
      },
      "onboarding.checklist.aiModels.downloadProgress": {
        description:
          "Per-model progress read-out shown while a model download is in flight and the server sent a Content-Length, so percent complete is known.",
        placeholders: {
          pct: "Whole-number percent complete (0-100).",
          loaded: "Bytes downloaded so far, already formatted as a megabyte string (e.g. '70 MB').",
          total: "Total download size, already formatted as a megabyte string (e.g. '140 MB').",
        },
      },
      "onboarding.checklist.aiModels.downloadPartial": {
        description:
          "Per-model progress read-out shown while a download is in flight but the server omitted Content-Length, so only bytes-so-far (not percent) is known.",
        placeholders: {
          loaded: "Bytes downloaded so far, already formatted as a megabyte string (e.g. '20 MB').",
          size: "The model's advertised (fallback) download size in megabytes. A plain number.",
        },
      },
      "onboarding.checklist.aiModels.downloadStarting": {
        description:
          "Per-model progress read-out shown the instant a download starts, before any bytes have landed yet.",
        placeholders: { size: "The model's advertised download size in megabytes. A plain number." },
      },
      "onboarding.checklist.aiModels.downloadButtonWithSize": {
        description:
          "Primary download button label in the voice/transcription checklist step, once at least one model needs downloading.",
        placeholders: { size: "Total megabytes still to download. A plain number." },
      },
      "onboarding.checklist.aiModels.sizeMb": {
        description:
          "Size badge next to an individual model's name (Whisper, MMS) before it has been downloaded.",
        placeholders: { size: "That model's download size in megabytes. A plain number." },
      },
      "onboarding.checklist.invite.copyLinkAriaLabel": {
        description: "Accessible name of the copy-to-clipboard button next to the invite link, before it's clicked.",
      },
      "onboarding.checklist.invite.noSuchUser": {
        description:
          "Inline form error under the username field when the typed handle doesn't match any Aquilla account.",
        placeholders: { username: "The username the person typed, echoed back verbatim. Not translated." },
      },
      "onboarding.preferences.hint.profileSet": {
        description:
          "Nav-row hint next to 'Translator profile' in the Preferences index, showing how many of its optional fields are filled in.",
        placeholders: {
          filled: "Count of profile fields the user has filled in.",
          total: "Total number of profile fields.",
        },
      },
      "onboarding.apiTokens.scope.projectFallback": {
        description:
          "Fallback scope label for an API token bound to a project the caller can no longer resolve by name (e.g. access was revoked).",
        placeholders: { id: "The project's raw id. Not translated." },
      },
      "onboarding.apiTokens.scope.orgFallback": {
        description:
          "Fallback scope/name label for an org the caller can no longer resolve by name, or whose name is empty.",
        placeholders: { id: "The org's raw numeric id. Not translated." },
      },
      "onboarding.apiTokens.lastUsedOn": {
        description: "Last-used date shown on a token's row in the personal API tokens list.",
        placeholders: { date: "The date the token was last used, already locale-formatted." },
      },
      "onboarding.apiTokens.createdOn": {
        description: "Creation date shown on a token's row in the personal API tokens list.",
        placeholders: { date: "The date the token was created, already locale-formatted." },
      },
      "onboarding.apiTokens.scope.orgBadge": {
        description:
          "Scope chip on a token's row for a token scoped to an entire organization. Rendered next to a building icon.",
        placeholders: { name: "The organization's name, or its raw id when the name can't be resolved." },
      },
      "onboarding.apiTokens.scope.projectBadge": {
        description:
          "Scope chip on a token's row for a token scoped to a single project. Rendered next to a folder icon.",
        placeholders: { name: "The project's name, or its raw id when the name can't be resolved." },
      },
      "onboarding.apiTokens.exposureWarning": {
        description:
          "Security warning shown beside the plaintext token immediately after minting it, explaining that the token is a live credential and must not be pasted into chats or logs.",
        placeholders: { mode: "The token's access mode, 'ask' or 'act'. Not translated — a literal API value." },
      },
      "onboarding.connect.modeChanged": {
        description:
          "Note under the mode picker on the agent-consent page, shown only when the human picked a different mode than the agent requested.",
        placeholders: { requested: "The mode the agent asked for, 'ask' or 'act'. Not translated — a literal API value." },
      },
      "onboarding.connect.account": {
        description:
          "Line at the top of the agent-consent page naming the Aquilla account the approval would be granted under, so the human can spot that they are signed in as the wrong user before authorizing an agent.",
        placeholders: {
          username: "The signed-in user's own Aquilla username. Not translated — a user-chosen account name, shown verbatim.",
        },
      },
      "onboarding.connect.agent": {
        description:
          "Line on the agent-consent page naming the agent that is asking for access. The warning immediately below it (onboarding.connect.unverified) tells the human this name is self-reported, so keep this string a plain statement of the name rather than an endorsement of it.",
        placeholders: {
          name: "The display name the agent supplied when it started the connection request. Not translated, not verified by Aquilla, and chosen by whoever ran the agent.",
        },
      },
      "onboarding.connect.confirm": {
        description:
          "Label of the checkbox the human must tick before the 'Authorize agent' button becomes enabled on the agent-consent page. It is the anti-phishing step of the device flow: the human asserts that they started this request and that the code on screen is the same one their agent is displaying.",
        placeholders: {
          code: "The connection code the human typed into the 'Connection code' field, in XXXX-XXXX form (uppercase letters and digits, with the ambiguous 0/1/I/O omitted). Not translated — echoed back verbatim so it can be compared character by character with the code the agent shows.",
        },
      },
      "onboarding.apiTokens.uncollected.label": {
        description:
          "Heading on the API tokens page for agent connections the user approved whose access token the agent has not picked up yet.",
      },
      "onboarding.apiTokens.uncollected.dialogBody": {
        description: "Confirmation-dialog text when taking back an approved agent connection before the agent picks up its token.",
        placeholders: { agent: "The agent's self-reported name. Not translated." },
      },
      "onboarding.apiTokens.uncollected.alreadyCollected": {
        description:
          "Error when the user revokes a waiting agent connection that was already picked up or has expired. 'Your tokens' is the heading of the token list on the same page.",
      },
      "onboarding.apiTokens.retryFailed": {
        description: "Shown after a failed request reopens a dismissed expiry notice.",
        placeholders: { prefix: "First characters of the token. Do not translate." },
      },
      "onboarding.apiTokens.justExpired": {
        description: "Banner shown once a token has expired.",
        placeholders: { prefix: "First characters of the token. Do not translate." },
      },
      "onboarding.apiTokens.multipleUpcoming": {
        description: "One banner for two or more API tokens nearing expiry.",
        placeholders: { count: "Number of tokens.", date: "Localized date and time of the first expiry." },
      },
      "onboarding.apiTokens.multipleExpired": {
        description: "Single notice covering several expired tokens.",
      },
      "onboarding.apiTokens.replace": {
        description: "Instructions for replacing personal API tokens in settings.",
      },
      "onboarding.apiTokens.reconnect": {
        description: "OAuth recovery instructions for the token owner.",
      },
      "onboarding.apiTokens.acknowledge": {
        description: "Button to hide an advance warning across devices.",
      },
      "onboarding.apiTokens.resume": {
        description: "Button to restore an advance warning.",
      },
      "onboarding.apiTokens.copyFailed": { description: "Manual fallback if copying a new, one-time API token fails." },
      "onboarding.apiTokens.noticeFailed": {
        description: "Error saving a token reminder dismissal.",
      },
      "onboarding.apiTokens.personalReminder": {
        description: "Banner for the owner of an expiring personal API token.",
        placeholders: { prefix: "First characters of the token. Do not translate.", date: "Localized expiry date and time." },
      },
      "onboarding.apiTokens.oauthReminder": {
        description: "Banner telling the user to reconnect an agent with an expiring OAuth token.",
        placeholders: { prefix: "First characters of the token. Do not translate.", date: "Localized expiry date and time." },
      },
      "onboarding.apiTokens.manage": {
        description: "Link from an expiry reminder to API token preferences.",
      },
      "onboarding.apiTokens.noExpiryWarning": {
        description: "Security warning shown only when creating a personal API token without an expiry date.",
      },
      "onboarding.apiTokens.revokeWarning": {
        description:
          "Confirmation-dialog warning when revoking an API token. Rendered immediately after the bold token name, so it starts with the parenthesised prefix.",
        placeholders: { prefix: "The first few characters of the token, shown so the user can identify it. Not translated." },
      },
      "onboarding.apiTokens.agentHandoffHint":
        {
          description:
            "Helper text under a freshly-minted token, explaining the 'Copy agent instructions' option.",
          placeholders: { mode: "The token's access mode, 'ask' or 'act'. Not translated — a literal API value." },
        },
      "onboarding.apiTokens.agentInstructionsBody": {
        description:
          "Body paragraph of the 'Instructions for your agent' dialog, explaining what the pasted prompt does.",
        placeholders: { mode: "The token's access mode, 'ask' or 'act'. Not translated — a literal API value." },
      },
      "onboarding.apiTokens.canCreateProjectsLabel": {
        description:
          "Checkbox label in the New API Token dialog allowing an org-wide act token to create new projects in its scoped organization without per-project approval.",
      },
      "onboarding.apiTokens.canCreateProjectsDescription": {
        description:
          "Helper text under the autonomous project-creation checkbox when enabled, explaining the default ask-mode safeguard and what opting in permits.",
      },
      "onboarding.apiTokens.canCreateProjectsRequiresOrgOwnerAct": {
        description:
          "Helper text under the disabled autonomous project-creation checkbox telling the user which token settings (organization you own, no single project, Write access, Act mode) are needed to turn it on.",
      },
      "onboarding.credits.dialSummary": {
        description:
          "Tooltip and accessible name on the small agent-credits ring shown in the agent dock/workbench header.",
        placeholders: { credits: "Today's agent-rail credit spend, already locale-formatted." },
      },
      "onboarding.credits.dialFooter": {
        description:
          "Small footer line in the agent-credits popover, stating remaining daily allowance.",
        placeholders: { remaining: "Agent credits remaining today, already locale-formatted." },
      },
      "onboarding.oauth.title": {
        description:
          "Heading of the consent page an AI app (for example ChatGPT) opens when a person connects it to Aquilla. The person is deciding whether that app may act on their projects.",
        placeholders: {
          client: "The app's display name as the app itself declares it (for example 'ChatGPT'). Not translated and not verified — the line below the heading shows the verified domain.",
        },
      },
      "onboarding.oauth.verified": {
        description:
          "Security note under the heading of the app-consent page. It tells the person that the app name is self-declared and that only the web domain was checked, so they can spot an impostor.",
        placeholders: { host: "The web domain that identified the app, for example 'chatgpt.com'. Not translated." },
      },
      "onboarding.oauth.act": {
        description: "OAuth consent explains that the app can change content in selected organizations, subject to current permissions.",
      },
      "onboarding.oauth.organizations": {
        description: "Legend above the organization access checkboxes on OAuth consent.",
      },
      "onboarding.oauth.allOrganizations": {
        description: "Checkbox selecting every currently eligible organization. This selection excludes organizations joined later.",
      },
      "onboarding.oauth.scopeHint": {
        description: "Consent note explaining the maintainer permission floor, access to future projects in selected organizations, and a new grant for later organizations.",
      },
      "onboarding.oauth.expiry": {
        description: "Shown before approving a regular OAuth connection. Support access has a separate, shorter limit.",
      },
      "onboarding.oauth.validation": {
        description: "Consent note distinguishing saving a change from human linguistic validation of a specific translation version.",
      },
      "onboarding.oauth.return": {
        description: "Line on the app-consent page saying which website the browser goes back to after the person allows or denies access.",
        placeholders: { host: "The web domain the browser returns to, for example 'chatgpt.com'. Not translated." },
      },
      "onboarding.oauth.verifiedRegistered": {
        description: "Security note on the app-consent page for an app Aquilla registered in advance (for example Zapier), replacing the self-declared-name warning.",
        placeholders: { client: "The registered app's name, for example 'Zapier'. Not translated." },
      },
      "onboarding.oauth.accessRead": {
        description: "Explains the read-only choice on the app-consent page: the connected app can see activity but not change anything.",
        placeholders: { client: "The registered app's name, for example 'Zapier'. Not translated." },
      },
      "onboarding.oauth.accessWrite": {
        description: "Explains the read-and-write choice on the app-consent page. 'Mode' is the next choice on the page.",
        placeholders: { client: "The registered app's name, for example 'Zapier'. Not translated." },
      },
      "onboarding.oauth.modeAsk": {
        description: "Follows the label 'Ask' on the app-consent page: every change the app makes is held until a person approves it.",
        placeholders: { client: "The registered app's name, for example 'Zapier'. Not translated." },
      },
      "onboarding.oauth.modeAct": {
        description: "Follows the label 'Act' on the app-consent page: the app's changes apply straight away.",
      },
      "onboarding.oauth.redirecting": {
        description: "Status shown on the app-consent page while the browser leaves Aquilla and goes back to the app.",
        placeholders: { host: "The web domain the browser is going back to. Not translated." },
      },
    },
  },
  surfaces: [],
})
