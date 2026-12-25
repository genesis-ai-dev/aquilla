import { defineNamespace, plural } from "./types"

/**
 * `projectSettings` namespace — registered up front by the swarm orchestrator so parallel
 * agents fill only this file and never contend on the `messages/en.ts` barrel.
 *
 * Every key here MUST be prefixed `projectSettings.` — the namespace's name is derived
 * from its first key, not from the filename.
 *
 * Covers: ProjectCreateDialog.tsx, SharePanel.tsx, ProjectSettings.tsx and its
 * ProjectSettings/* sub-panels (SettingsNav, ValidationSettingsSection,
 * DecaySettingsSection, AudioMediaStrategySection, SourceLinkSection,
 * LanguagesSection), and the shared PermissionDeniedAlert component's
 * project-settings-originated action/role-floor keys.
 */
export const projectSettings = defineNamespace({
  keys: {
    "projectSettings.published.flagLabel": "Public Bible links (experimental)",
    "projectSettings.published.flagDescription": "Publish translated Scripture so that anyone with the link can read it in Seed Bible. This applies to the whole project. Turning it off stops every link until you turn it on again.",
    "projectSettings.published.title": "Public Bible links",
    "projectSettings.published.warning": "Anyone with the link can read the translation. Unless you publish approved verses only, that includes drafts and verses nobody has approved. Changes appear there straight away. Seed Bible also receives the link. The source text is not published.",
    "projectSettings.published.loading": "Loading files…",
    "projectSettings.published.file": "File",
    "projectSettings.published.filePlaceholder": "Choose a file",
    "projectSettings.published.languagePlaceholder": "Choose a language",
    "projectSettings.published.name": "Bible name",
    "projectSettings.published.nameHelp": "Readers see this name in Seed Bible.",
    "projectSettings.published.approvedOnly": "Approved verses only",
    "projectSettings.published.approvedOnlyHelp": "Verses without the approvals this project asks for are left out. If an approved verse is edited, it leaves the link until it is approved again.",
    "projectSettings.published.allVerses": "All verses, approved or not",
    "projectSettings.published.license": "License",
    "projectSettings.published.licenseNone": "Not stated",
    "projectSettings.published.licenseCc0": "CC0 1.0: anyone can use it for anything",
    "projectSettings.published.licenseCcBy": "CC BY 4.0: anyone can share and change it if they give credit",
    "projectSettings.published.licenseCcBySa": "CC BY-SA 4.0: anyone can share and change it if they give credit and keep this license",
    "projectSettings.published.licenseCcByNcNd": "CC BY-NC-ND 4.0: anyone can share it unchanged if they give credit and do not sell it",
    "projectSettings.published.publish": "Publish",
    "projectSettings.published.urlLabel": "Seed Bible link for {name}",
    "projectSettings.published.copy": "Copy link",
    "projectSettings.published.copied": "Copied",
    "projectSettings.published.copyFailed": "The link could not be copied. Select it and copy it yourself.",
    "projectSettings.published.open": "Open in Seed Bible",
    "projectSettings.published.entire": "Entire Bible",
    "projectSettings.published.choose": "Select books",
    "projectSettings.published.scope": "Include all current and future translated Scripture files in this language.",
    "projectSettings.published.upgrade": "Upgrade to entire Bible",
    "projectSettings.published.confirmUpgrade": "Make all current and future translated books public through this existing link?",
    "projectSettings.published.loads": "Show chapter and verse loads",
    "projectSettings.published.proxy": "Counts include prefetches and repeat requests. Cached readings may never reach Aquilla. These totals cannot tell us how many people read a verse.",
    "projectSettings.published.chaptersServed": "Chapters served",
    "projectSettings.published.versesServed": "Verses served",
    "projectSettings.published.connecting": "Connecting to Seed Bible…",
    "projectSettings.published.connectFailed": "Could not connect to Seed Bible. Cancel and try again.",
    "projectSettings.published.email": "Email for your Seed Bible account",
    "projectSettings.published.code": "Verification code from your email",
    "projectSettings.published.terms": "I accept the CasualOS terms of service",
    "projectSettings.published.retryLogin": "Check your details and try again.",
    "projectSettings.published.sendCode": "Send verification code",
    "projectSettings.published.verify": "Verify and create review link",
    "projectSettings.published.cancel": "Cancel",
    "projectSettings.published.review": "Create or show review link",
    "projectSettings.published.shared": "Only share this review link with trusted reviewers. Anyone with it can read and change shared notes. Stopping publication does not erase the shared record.",
    "projectSettings.published.fetchNotes": "Import new verse notes as comments every 30 seconds while this panel is open",
    "projectSettings.published.queued": "Notes queued for sync",
    "projectSettings.published.reviewLink": "Shared review link",
    "projectSettings.published.more": "Show more verses",
    "projectSettings.published.stop": "Stop publishing",
    "projectSettings.published.signIn": "Sign in to publish.",
    "projectSettings.published.failed": "Something went wrong. Try again.",
    "projectSettings.checking.position": "{current} of {total}",
    "projectSettings.checking.creatorTitle": "Community checking links",
    "projectSettings.checking.wipNotice": "Experimental feature. Guests hear selected recordings and leave feedback in project comments. Reviewer links currently collect feedback; formal validation is not included.",
    "projectSettings.checking.loadingProject": "Loading project passages…",
    "projectSettings.checking.linkTitle": "Link title",
    "projectSettings.checking.guestAccess": "Guest access",
    "projectSettings.checking.viewerOption": "Viewer — listen",
    "projectSettings.checking.commenterOption": "Commenter — listen and comment",
    "projectSettings.checking.reviewerOption": "Reviewer — listen and give review feedback",
    "projectSettings.checking.pinOptional": "PIN (optional)",
    "projectSettings.checking.pinHelp": "Use 4–12 digits. Share the PIN separately.",
    "projectSettings.checking.createLink": "Create checking link",
    "projectSettings.checking.revoked": "Revoked",
    "projectSettings.checking.copied": "Copied",
    "projectSettings.checking.copyLink": "Copy link",
    "projectSettings.checking.openGuest": "Open guest view",
    "projectSettings.checking.revoke": "Revoke",
    "projectSettings.checking.brand": "Aquilla · Community checking",
    "projectSettings.checking.welcome": "Listen together",
    "projectSettings.checking.joinHelp": "Listen to the passages shared with you. Enter your name so the team knows who is giving feedback.",
    "projectSettings.checking.name": "Your name",
    "projectSettings.checking.guestPin": "PIN, if you received one",
    "projectSettings.checking.opening": "Opening…",
    "projectSettings.checking.start": "Start listening",
    "projectSettings.checking.listenOnly": "Listen only",
    "projectSettings.checking.reviewFeedback": "Review feedback",
    "projectSettings.checking.listenComment": "Listen and comment",
    "projectSettings.checking.loadingPassages": "Loading passages…",
    "projectSettings.checking.unavailablePassages": "These passages are no longer available.",
    "projectSettings.checking.player": "Passage player",
    "projectSettings.checking.recording": "Passage recording",
    "projectSettings.checking.pause": "Pause",
    "projectSettings.checking.play": "Play continuously",
    "projectSettings.checking.noRecording": "No selected recording for this passage.",
    "projectSettings.checking.playbackHelp": "Playback continues through available recordings in passage order.",
    "projectSettings.checking.previous": "Previous passage",
    "projectSettings.checking.next": "Next passage",
    "projectSettings.checking.playPassage": "Play {label}",
    "projectSettings.checking.yourFeedback": "Your feedback on this passage",
    "projectSettings.checking.feedbackPlaceholder": "What is clear? What could be improved?",
    "projectSettings.checking.sendFeedback": "Send feedback",
    "projectSettings.checking.retry": "Retry pending feedback",
    "projectSettings.checking.passages": "Shared passages",
    "projectSettings.checking.scopeTitle": "Passages to share",
    "projectSettings.checking.emptyProject": "This project has no passages to share.",
    "projectSettings.checking.wholeProject": "Whole project",
    "projectSettings.checking.defaultTitle": "Community listening",
    "projectSettings.checking.signIn": "Sign in to create checking links.",
    "projectSettings.checking.createFailed": "Could not create link.",
    "projectSettings.checking.revokeFailed": "Could not revoke link.",
    "projectSettings.checking.copyFailed": "Copy failed. Select and copy the URL above.",
    "projectSettings.checking.saved": "Feedback saved to the project. Thank you.",
    "projectSettings.checking.recordingUnavailable": "This recording is unavailable. Try another passage or retry the link.",
    "projectSettings.checking.pressPlay": "Press Play to continue listening.",
    "projectSettings.checking.end": "You have reached the end of the recordings.",
    "projectSettings.checking.openFailed": "Could not open this link.",
    "projectSettings.checking.unavailable": "Checking is temporarily unavailable. Please try again.",
    "projectSettings.checking.linkUnavailable": "This checking link is unavailable.",
    "projectSettings.checking.tooManyAttempts": "Too many attempts. Try again in 15 minutes.",
    "projectSettings.checking.tooMuchFeedback": "Too much feedback at once. Try again in 15 minutes.",
    "projectSettings.checking.nameOrPinInvalid": "Enter your name and the PIN, if supplied.",
    "projectSettings.checking.listenOnlyLink": "This link allows listening only.",
    "projectSettings.checking.passageUnavailable": "This passage is no longer available.",
    "projectSettings.checking.selectionUnavailable": "Some selected passages are no longer available.",
    "projectSettings.checking.selectionInvalid": "Select 1–2000 units, a title, a role, and an optional 4–12 digit PIN.",
    "projectSettings.checking.leadRequired": "Project Lead access is required to share checking links.",
    "projectSettings.checking.syncing": "Feedback saved on this device. Syncing…",
    "projectSettings.checking.saveFailed": "Could not save feedback.",
    "projectSettings.checking.pendingFeedback": "Feedback stays on this device until it can sync. {reason}",
    "projectSettings.checking.playFailed": "This recording could not play. Please try another passage.",
    "projectSettings.checking.playRetry": "The recording could not play. Please try again.",
    "projectSettings.checking.selectionSummary": "{count} units selected. New units are not added to existing links. This sample supports up to 2,000 units per link.",
    "projectSettings.checking.urlLabel": "Checking URL for {title}",
    "projectSettings.checking.feedbackOn": "Feedback on {label}",
    "projectSettings.checking.allSection": "All {section}",

    "projectSettings.checking.flagLabel": "Community checking (experimental)",
    "projectSettings.checking.flagDescription": "Try scoped listening links with guest feedback. Experimental; links expire after 30 days. Only on this device.",
    // ── Permission-denied (shared component, project-settings call sites) ──
    "projectSettings.permission.changeSharedSettingsAction": "change shared settings",
    "projectSettings.permission.roleOrHigher": "{role} or higher",
    "projectSettings.permission.editSharedSettingsRequiresRole": "{roleFloor} can edit shared settings.",
    "projectSettings.permission.renameRequiresRole": "{roleFloor} can rename this project.",
    "projectSettings.permission.reconnectToEdit": "Reconnect to edit shared settings.",
    "projectSettings.permission.onlyRoleCanModify": "Only {role} can modify",
    "projectSettings.permission.viewPrivilegedMembers": "View {role}",
    "projectSettings.permission.privilegedDialogEmpty": "No {role} on this project.",
    "projectSettings.permission.privilegedDialogError": "Couldn't load {role}.",

    // ── Project creation dialog ──
    "projectSettings.create.trigger": "New project",
    "projectSettings.create.dialogTitle": "Create new project",
    // AQU-1352: destination picker at the top of the create dialog.
    "projectSettings.create.destinationLabel": "Where should this project be saved?",
    "projectSettings.create.destinationPersonal": "Personal",
    "projectSettings.create.destinationThisOrg": "this organization",
    "projectSettings.create.destinationRoleHint":
      "You're a {role} in {org}, so you can't create projects there. You can create one in Personal.",
    "projectSettings.create.destinationNotAllowedHint":
      "You can't create projects in {org}. You can create one in Personal.",
    "projectSettings.create.destinationLoadError":
      "Couldn't load where you can create projects. Close this dialog and try again.",
    "projectSettings.create.createdToast": "Created {name} in {destination}",
    // AQU-1352 P2: teams multi-select under the destination picker.
    "projectSettings.create.teamsLabel": "Teams",
    "projectSettings.create.teamsPlaceholder": "Choose teams",
    "projectSettings.create.teamsSearch": "Search teams",
    "projectSettings.create.teamsEmpty": "No teams found.",
    "projectSettings.create.teamsRequiredHint": "Pick a team you lead. The project will belong to that team.",
    "projectSettings.create.teamsRequiredError": "Choose at least one team to create this project in.",
    // AQU-832: create.nameLabel/sourceLanguageLabel still reuse
    // projectSettings.info.{nameLabel,sourceLanguageLabel}. Target label is
    // create-dialog-only and stays "Target Language(s)" for any lane count.
    "projectSettings.create.namePlaceholder": "My translation project",
    "projectSettings.create.sourceLanguagePlaceholder": "English, Grade 7 English…",
    "projectSettings.create.targetLanguagesLabel": "Language lanes",
    "projectSettings.create.targetLanguagePlaceholder": "French, conversational Swahili, Traditional Han…",
    "projectSettings.create.additionalTargetPlaceholder": "Add another…",
    "projectSettings.create.bulkTargetLanguagesHint":
      "That's all {max} boxes. Add any remaining languages here, separated by commas.",
    "projectSettings.create.bulkTargetLanguagesPlaceholder":
      "Swahili, Yoruba, Hausa, Traditional Han…",
    "projectSettings.create.bulkTargetLanguagesCount": plural({
      one: "Adds {count} more language lane.",
      other: "Adds {count} more language lanes.",
    }),
    "projectSettings.create.languageHintAriaLabel": "What can I enter here?",
    "projectSettings.create.languageHintTooltip":
      "Type a language name or a description (e.g. \"Grade 7 English\", " +
      "\"conversational Swahili\"). The language code is filled in from the name, " +
      "and you can edit that code if it is wrong.",
    "projectSettings.create.advancedShapeSummary": "Advanced: project shape",
    "projectSettings.create.shapeSelfContainedName": "Self-contained (default)",
    "projectSettings.create.shapeSelfContained": plural({
      one: "{name} — this project owns both its source and its target.",
      other: "{name} — this project owns both its source and its targets.",
    }),
    "projectSettings.create.shapeLinkedTargetName": plural({
      one: "Linked target",
      other: "Linked targets",
    }),
    "projectSettings.create.shapeLinkedTarget": plural({
      one:
        "{name} — this project reads its source from another project and owns only its target.",
      other:
        "{name} — this project reads its source from another project and owns only its targets.",
    }),
    // Mode is implied by shape (self-contained → optional clone; linked-target → live).
    // These intros replace the old clone/live radio pair under Advanced.
    "projectSettings.create.cloneModeName": "cloned",
    "projectSettings.create.cloneIntro":
      "Do you want to import a {mode} copy of another project? This will create a " +
      "one-time snapshot and then remain independent.",
    "projectSettings.create.liveModeName": "live",
    "projectSettings.create.liveIntro":
      "You are creating a {mode} copy. Your new project will be connected to the " +
      "upstream project, and fixes in the upstream project will automatically " +
      "propagate here.",
    "projectSettings.create.upstreamProjectLabel": "Upstream project",
    "projectSettings.create.upstreamProjectPlaceholder": "Choose a project to link from…",
    // AQU-1518: the upstream picker is a searchable combobox, not a
    // scroll-only dropdown.
    "projectSettings.create.upstreamProjectSearchPlaceholder": "Search projects…",
    "projectSettings.create.upstreamProjectSearchAriaLabel": "Search projects",
    "projectSettings.create.upstreamProjectNoMatches": "No projects match.",
    "projectSettings.create.upstreamProjectNone": "No upstream project",
    "projectSettings.create.linkConsumesLabel":
      "What should become this project's source?",
    "projectSettings.create.linkConsumesSourceName": "Its source",
    "projectSettings.create.linkConsumesSource": plural({
      one:
        "{name} — sibling-translation case (this project translates the same original text). For " +
        "same-org sibling languages, a language lane on the upstream project is the recommended " +
        "shape instead.",
      other:
        "{name} — sibling-translation case (this project translates the same original text). For " +
        "same-org sibling languages, language lanes on the upstream project are the recommended " +
        "shape instead.",
    }),
    "projectSettings.create.linkConsumesTargetName": "One of its targets",
    "projectSettings.create.linkConsumesTarget":
      "{name} — chain case (this project translates one of the upstream project's " +
      "targets, e.g. French → Chaluba).",
    "projectSettings.create.validationLinkConsumesRequired":
      "Choose what should become this project's source",
    // ── AQU-1605: which of the upstream's lanes a chain link consumes. Only
    // asked for "One of its Targets" — the sibling case consumes the upstream's
    // one source lane, so there is nothing to choose. Offered only for the lanes
    // the user may see, and pre-filled when that is a single lane.
    "projectSettings.create.upstreamLaneLabel": "Which of its translations?",
    "projectSettings.create.upstreamLanePlaceholder": "Choose a translation…",
    "projectSettings.create.upstreamLaneUnnamed": "Untitled language lane",
    "projectSettings.create.upstreamLaneLoading": "Loading translations…",
    "projectSettings.create.upstreamLaneNone":
      "This project has no translation you can use as a source. Choose its source " +
      "instead, or ask for access to one of its translations.",
    "projectSettings.create.upstreamLaneLoadError":
      "Couldn't load this project's translations.",
    "projectSettings.create.upstreamLaneRetry": "Try again",
    "projectSettings.create.validationUpstreamLaneRequired":
      "Choose which of the upstream project's translations to use",
    // ── AQU-1561: which of the upstream's files the new project brings in.
    // Same question the Source & sync link flow asks, so the list itself reuses
    // `projectSettings.linkSource.selectAllFiles` / `fileClashBadge` — only the
    // sentences around it differ, because a clone's one-time copy and a live
    // link's ongoing follow are different promises.
    "projectSettings.create.upstreamFilesLabel": "Files to bring in",
    "projectSettings.create.upstreamFilesLoading": "Loading that project's files…",
    "projectSettings.create.upstreamFilesLoadError":
      "Couldn't load that project's file list, so we can't say which files would " +
      "be brought in. Nothing has been created.",
    "projectSettings.create.upstreamFilesRetryButton": "Try again",
    "projectSettings.create.upstreamFilesNoneSelected":
      "Pick at least one file to bring in.",
    "projectSettings.create.upstreamFilesEmptyUpstream":
      "That project has no files yet, so none will be brought in now.",
    "projectSettings.create.upstreamFilesCount": plural({
      one: "{count} file will be brought into the new project.",
      other: "{count} files will be brought into the new project.",
    }),
    // The live case follows the upstream from here on, so whether the link is
    // whole-project or a fixed list decides what arrives LATER too.
    "projectSettings.create.upstreamFilesLiveAllNote":
      "The new project will follow the whole source project, so files it adds " +
      "later will arrive too.",
    "projectSettings.create.upstreamFilesLiveSubsetNote":
      "The new project will follow only the files you picked. Files the source " +
      "project adds later will not arrive on their own.",
    // A clone never syncs again, so there is no "later" to describe — only what
    // the one snapshot copies.
    "projectSettings.create.upstreamFilesCloneNote":
      "A copy is taken once, of the files you picked. The new project does not " +
      "follow the source project afterwards.",
    // "Creating…" busy label → common.creating (identical text)
    "projectSettings.create.submitCreatingAndLinking": "Creating & linking…",
    "projectSettings.create.submitCreate": "Create project",
    "projectSettings.create.longRunningNote":
      "This is taking longer than expected. You can close this dialog — the project " +
      "may still finish and show up in your projects list.",
    "projectSettings.create.submitCreateAndLink": "Create & link",
    "projectSettings.create.errorSignInRequired": "You need to be signed in to create a project.",
    "projectSettings.create.errorGeneric": "Failed to create project. Please try again.",
    "projectSettings.create.extraLanguagesWarning":
      "Project created; adding extra languages failed — add them in Project settings → Languages.",
    "projectSettings.create.extraLanguagesDescription":
      "Optional — add more target languages for this project (e.g. dialect variants " +
      "or parallel drafts of the same source).",
    "projectSettings.create.extraLanguagesPlaceholder": "e.g. Traditional Han",
    "projectSettings.create.extraLanguagesRemoveAriaLabel": "Remove {lang}",
    "projectSettings.create.extraLanguagesEmptyError": "Enter a language name.",
    "projectSettings.create.extraLanguagesTooLongError": "Must be {max} characters or fewer.",
    "projectSettings.create.extraLanguagesDuplicatePrimaryError":
      "This is already the primary target language.",
    // AQU-2445: adding a language the dialog already has is allowed — the
    // project gets both language lanes — so this reads as a warning, not an
    // error. The key keeps its old name so the translations already attached
    // to it stay attached: the changed English makes `source-hashes.json`
    // report each one stale, which is how they get re-translated. Renaming it
    // would have thrown 18 usable translations away instead.
    "projectSettings.create.extraLanguagesAlreadyAddedError": "Duplicate language lane",
    "projectSettings.create.validationTargetLanguageRequired": "Target language is required",
    "projectSettings.create.validationUpstreamProjectRequired": "Choose an upstream project",
    "projectSettings.create.laneRecommendationHeading": "Same source, new language?",
    // Sam, Oct 29: a lane is always a "Language lane" in the interface.
    "projectSettings.create.laneRecommendation":
      "{heading} Add it as a language lane on {projectName} instead — no separate project to keep in " +
      "sync.",
    // AQU-2259: the dialog showed these as hard-coded English. A lane is a
    // "Language lane" in the interface (Sam, Oct 29).
    "projectSettings.create.laneRecommendationAdding": "Adding language lane…",
    "projectSettings.create.laneRecommendationAddButton": "Add as a language lane on {projectName}",
    "projectSettings.create.laneRecommendationSignInError":
      "You need to be signed in to add a language lane.",
    "projectSettings.create.laneRecommendationEmptyTargetError":
      "Enter a target language above first.",
    "projectSettings.create.laneRecommendationAlreadyDefaultError":
      "\"{lane}\" is already {projectName}'s default target language.",
    "projectSettings.create.laneRecommendationAlreadyLaneError":
      "\"{lane}\" is already a language lane on {projectName}.",
    "projectSettings.create.laneRecommendationSuccess":
      "Added \"{lane}\" as a language lane on {projectName}. Open that project to start translating.",
    "projectSettings.create.laneRecommendationConflictError":
      "Someone else updated that project's settings just now. Try again.",
    "projectSettings.create.laneRecommendationForbiddenError":
      "You need maintainer access on {projectName} to add a language lane there.",
    "projectSettings.create.laneRecommendationGenericError":
      "Couldn't add the language lane. Please try again.",

    // ── Share panel ──
    "projectSettings.share.tabInviteLink": "Invite link",
    "projectSettings.share.lockedHintCreator": "Project creator",
    "projectSettings.share.inviteEmailInvalid":
      "Enter a valid email address, or leave blank for an open link.",
    "projectSettings.share.signInToInvite": "Sign in to create an invite link.",
    "projectSettings.share.createInviteFailed":
      "Couldn't create invite. You may not have permission, or the server is unreachable.",
    "projectSettings.share.laneChoiceLegend": "Language lanes",
    "projectSettings.share.laneChoiceAll": "Every current language lane",
    "projectSettings.share.laneChoiceSome": "Only selected language lanes",
    "projectSettings.share.laneChoiceAllCurrent": "All current language lanes",
    "projectSettings.share.laneChoiceRequired": "Choose the language lanes before adding this person.",
    "projectSettings.share.laneChoiceLeadNote": "A maintainer sees every language lane.",
    "projectSettings.share.laneChoiceNoneNote":
      "No language lanes selected — this person will see the project and its source text, and no translation.",
    "projectSettings.share.noLanesConfirmTitle": "No language lanes selected",
    "projectSettings.share.noLanesConfirmInvite":
      "This invitation does not include permission for any language lanes, so the recipient will not be able to see any translation. Are you sure you want to proceed? You can tick the boxes above to grant permission for language lanes.",
    "projectSettings.share.noLanesConfirmAdd":
      "This does not include permission for any language lanes, so this person will not be able to see any translation. Are you sure you want to proceed? You can tick the boxes above to grant permission for language lanes.",
    "projectSettings.share.noLanesConfirmBack": "Go back and choose language lanes",
    "projectSettings.share.noLanesConfirmProceed": "Add without language lanes",
    "projectSettings.share.laneChoiceAdminHint":
      "To limit someone to some language lanes, use Project settings → Members on that project.",
    "projectSettings.share.copyUrlLabel": "Copy URL",
    "projectSettings.share.recipientJoinsAsFallbackRole": "a member",
    "projectSettings.share.createAnotherLinkButton": "Create another link",
    // "Role" field label → common.roleLabel (identical text)
    "projectSettings.share.signInToCreateLink": "Sign in to create an invite link",
    // "(optional)" → common.optionalFieldNote (identical text)
    "projectSettings.share.emailPlaceholder": "name@example.com",
    "projectSettings.share.openLinkNote":
      "Leave blank for an open link anyone signed in can redeem.",
    "projectSettings.share.linkExpiresLabel": "Link expires",
    "projectSettings.share.expiryOneDay": "1 day",
    // "No expiry" → common.noExpiry (identical text)
    // "Creating…" button-busy label → common.creating (identical text)
    "projectSettings.share.createInviteLinkButton": "Create invite link",
    "projectSettings.share.openLinkConnector": "open link",
    // "Expires {date}" → common.expiresOn (identical text)
    // "Revoke" button → common.revoke (identical text)

    // ── Page chrome (nav, groups, save bar, discard dialog) ──
    "projectSettings.pageTitle": "Project settings",
    "projectSettings.pageDescription": "Configure this project. Changes apply to everyone with access.",
    "projectSettings.searchPlaceholder": "Search settings…",
    "projectSettings.searchAriaLabel": "Search settings",
    "projectSettings.backLinkLabel": "Settings",
    "projectSettings.breadcrumbEditor": "Editor",
    // "Save changes" → common.saveChanges (identical text)
    "projectSettings.noMatchingSettings": "No matching settings.",


    // ── Changed-field nouns (AQU-408 "Saved: X, Y, Z." delta message) ──
    // AQU-832: several concepts here reuse an existing FieldLabel/section key
    // instead of a duplicate lowercase noun (no-duplicates.test.ts hard-fails
    // on an unexcused 2+-key collision, and a case-only difference is never a
    // valid exception reason) — see the reused key named in each comment.
    "projectSettings.field.apiKey": "API key",
    // AQU-646, keyed 2026-08-20.
    "projectSettings.field.apiKeyRequired": "API key *",
    "projectSettings.field.apiKeyPlaceholder": "Paste your API key",
    "projectSettings.field.apiKeyNoAuth": "Leave blank for no auth",
    "projectSettings.advancedLlm.modelPlaceholder": "Type a model ID",
    "projectSettings.shared.lastEdited": "Last edited by {name} · {date}",
    "projectSettings.shared.lastEditedOn": "Last edited {date}",
    "projectSettings.shared.nameHint": "Shown across the workspace and project list.",
    "projectSettings.timeline.lockLabel": "Lock the timings against dragging",
    "projectSettings.timeline.lockInfoAria": "About locking the timings",
    "projectSettings.timeline.lockHint":
      "On by default, and on for everyone \u2014 project leads included. The timings came from the client's own file, and a dragged chip moves a line for the whole team with nothing to compare it against afterwards. While this is on, the handles are gone from every imported line and cue; a line somebody added here still moves, and recordings can still be placed against their lines as usual. Only a maintainer can turn it off, and the timeline says so for as long as it is off.",
    "projectSettings.timeline.trackEditingLabel": "Let maintainers add and edit timeline tracks",
    "projectSettings.timeline.trackEditingInfoAria": "About adding and editing timeline tracks",
    "projectSettings.timeline.trackEditingHint":
      "On by default. With this on, a maintainer can add extra tracks to a file's timeline, group them into folders, give them colors and delete them. Deleting a track deletes every recording on it, and asks first. Renaming a track and dragging one up or down the list are not affected by this — a maintainer can always do both. An organization can change that default for all of its projects, and a maintainer can turn it off for this one. Turning it off leaves every track exactly as it is and everything still plays; it only stops the tracks being changed.",
    // AQU-1758 (Sam's decision 7): the dubbing tools, behind one switch.
    "projectSettings.timeline.filmAndSourcesLabel": "Show the film and sources tools in the media view",
    "projectSettings.timeline.filmAndSourcesInfoAria": "About the film and sources tools",
    "projectSettings.timeline.filmAndSourcesInfo":
      "Shows the Sources menu in the media view's top bar. Its first item is the film, for linking a video, and the rest import audio cues, character sheets and subtitles. These are dubbing tools, so a project made of books and documents starts with them hidden and any other project with them shown. Hiding them removes nothing that is already attached.",
    "projectSettings.cellEditing.sectionTitle": "Content structure",
    "projectSettings.cellEditing.label": "Who can add and remove cells",
    "projectSettings.cellEditing.description":
      "Puts buttons on each row to insert or remove cells. Removing one also removes its " +
      "translations, recordings and comments. Whoever this allows can remove any cell, " +
      "including cells that came in with an imported file.",
    // Open-dropdown option text for the cell-editing floor select. floorLabel()
    // (src/pages/settings/constants.ts) supplies the shorter closed-trigger
    // word for each rung; "No one" is not a role, so it has no short
    // entry and shows this string in both places. AQU-1068 (Matthew's review):
    // these were bespoke phrases ("Maintainers and project leads", "Anyone who
    // can edit") and are now the product's standard ladder, so a project admin
    // reads the same names here as on the Members panel.
    "projectSettings.cellEditing.optionNone": "No one — default",
    "projectSettings.cellEditing.optionCommenter": "Commenter",
    "projectSettings.cellEditing.optionReviewer": "Reviewer",
    "projectSettings.cellEditing.optionContributor": "Contributor",
    "projectSettings.cellEditing.optionProjectLead": "Project Lead",
    "projectSettings.cellEditing.optionMaintainer": "Maintainer",
    // AQU-2408: who may type a label on a cell. Sits under the same "Content
    // structure" heading as the cell-editing tier, and reuses its role options.
    "projectSettings.cellLabel.label": "Who can label cells",
    "projectSettings.cellLabel.description":
      "A label is a short note typed on a line — a section name, a reviewer's mark. It is never a voice or a character. Maintainers can label cells unless you open this to project leads.",
    // AQU-2647: who may edit source text. The same people may hide a cell and
    // split a line at quotes. "language lane" is the phrase the word list allows.
    "projectSettings.sourceText.label": "Who can edit source text",
    "projectSettings.sourceText.description":
      "Who may change the source text. The same people may hide a cell and split a line at quotation marks. Maintainers and owners always may. This project uses the organization default unless you set one here.",
    "projectSettings.sourceText.optionMaintainer": "Maintainer",
    "projectSettings.sourceText.optionProjectLead": "Project Lead on any language lane",
    "projectSettings.sourceText.optionContributor": "Contributor on any language lane",
    // AQU-2309: who may set, rename, resize and remove a hand-set milestone.
    // Sits under the same "Content structure" heading, and reuses the
    // cell-editing ladder's role names.
    "projectSettings.milestones.label": "Who can set milestones",
    "projectSettings.milestones.description":
      "A milestone names a stretch of lines the whole team navigates by. Maintainers can set, rename, resize and remove them unless you open this to project leads. Switching this leaves every milestone as it is.",
    // model → projectSettings.advancedLlm.modelLabel
    // context window → projectSettings.ai.contextWindowLabel
    // reference example format → projectSettings.ai.referenceExampleFormatLabel
    // AI completions batch size → projectSettings.ai.completionBatchSizeLabel
    // batch validation size → projectSettings.ai.validationBatchSizeLabel
    // project name → projectSettings.info.nameLabel
    // source language → projectSettings.info.sourceLanguageLabel
    // target language → projectSettings.info.targetLanguageLabel
    // draft context → projectSettings.section.draftContext
    // AQU-2261: the rest of the "Saved: …" nouns, so the whole message is translated.

    // ── Save-flow errors ──
    "projectSettings.save.signedOutRenameError": "You're signed out. Sign in again to rename this project.",
    "projectSettings.save.renameFailedGeneric": "Renaming the project failed.",
    "projectSettings.save.projectNotFoundError": "Project not found",

    // ── Settings-group index (SETTINGS_GROUPS) ──
    // "General" group label → common.general (identical text)
    "projectSettings.group.generalDescription": "Name, languages, content structure, Bible data",
    "projectSettings.group.membersLabel": "Members",
    "projectSettings.group.membersDescription": "Who can access this project, invites, and roles",
    "projectSettings.group.sourceSyncLabel": "Source & sync",
    "projectSettings.group.sourceSyncDescription": "Source link, upstream changes, Git sync",
    "projectSettings.group.aiLabel": "AI",
    "projectSettings.group.aiDescription": "Instructions, drafting, model, voice, terminology",
    "projectSettings.group.validationLabel": "Validation & health",
    "projectSettings.group.validationDescription": "Validation rules, harmonization, health",
    "projectSettings.group.audioMediaLabel": "Media",
    "projectSettings.group.audioMediaDescription": "How audio loads, and the timeline",
    "projectSettings.group.metricsLabel": "AI metrics",
    "projectSettings.group.metricsDescription": "Post-edit distance and AI usage",
    "projectSettings.group.integrationsLabel": "Integrations",
    "projectSettings.group.integrationsDescription": "ElevenLabs voices, Monday.com and Airtable sync",
    // experimental group label → projectSettings.section.experimental (identical text)
    "projectSettings.group.experimentalDescription": "Autopilot, extensions, and other early features",
    // The headings the index groups its rows under. "Integrations" →
    // projectSettings.group.integrationsLabel (identical text).
    "projectSettings.hub.project": "Project",
    "projectSettings.hub.aiMedia": "AI & media",
    "projectSettings.hub.quality": "Quality",
    // The short current value at the end of an index row, or a nav row.
    "projectSettings.hint.untitled": "Untitled",
    "projectSettings.hint.rolesInvites": "Roles & invites",
    "projectSettings.hint.linked": "Linked",
    "projectSettings.hint.git": "Git",
    "projectSettings.hint.custom": "Custom",
    "projectSettings.hint.postEdit": "Post-edit",
    "projectSettings.hint.integrations": "ElevenLabs, Monday.com, Airtable",

    // ── Section labels (ALL_SECTIONS + reused as the matching card titles) ──
    "projectSettings.section.sourceLink": "Source link",
    "projectSettings.section.upstreamChanges": "Upstream changes",
    "projectSettings.section.dcsUpstream": "Door43 upstream",
    "projectSettings.section.projectInfo": "Project info",
    "projectSettings.section.languages": "Languages",
    "projectSettings.section.import": "Import",
    // ── AQU-1993: leaving a project (the one self-service control here) ──
    "projectSettings.section.leaveProject": "Leave project",
    "projectSettings.leave.rowLabel": "Leave project",
    "projectSettings.leave.rowDescription":
      "Give up your own access to this project. An owner or maintainer has to add you back.",
    "projectSettings.leave.confirmTitle": "Leave {name}?",
    "projectSettings.leave.confirmBody":
      "You will lose your access to this project and anything in it. This does not delete the project for anyone else.",
    "projectSettings.leave.leavingButton": "Leaving…",
    "projectSettings.leave.leftToast": "You left {name}.",
    "projectSettings.leave.stillHasAccess":
      "Your individual access is gone, but your organization or a team still gives you access to this project.",
    "projectSettings.leave.inheritedOnly":
      "Your access to this project comes from your organization or a team, so there is nothing here for you to give up. Leave the organization instead, or ask an owner to remove you.",
    "projectSettings.leave.failed": "Couldn't leave this project.",
    "projectSettings.section.members": "Team members",
    "projectSettings.section.aiInstructions": "AI drafting",
    "projectSettings.section.draftContext": "Draft context",
    "projectSettings.section.advancedLlm": "AI model (advanced)",
    "projectSettings.section.voice": "Voice",
    "projectSettings.section.localModels": "On-device AI models",
    "projectSettings.section.decay": "Health",
    "projectSettings.section.validation": "Validation",
    "projectSettings.section.audioMedia": "Audio loading",
    "projectSettings.section.gitSync": "Git sync",
    "projectSettings.section.terminology": "Terminology",
    "projectSettings.section.termbaseSharing": "Term base sharing",
    "projectSettings.section.aiMetrics": "AI metrics",
    "projectSettings.section.elevenLabs": "ElevenLabs",
    "projectSettings.elevenLabs.keyLabel": "Your ElevenLabs key",
    "projectSettings.section.monday": "Monday.com",
    "projectSettings.section.airtable": "Airtable",
    "projectSettings.section.localFolderSync": "Local folder sync",
    "projectSettings.section.experimental": "Experimental",

    // ── Project Info card ──
    "projectSettings.info.nameLabel": "Project name",
    "projectSettings.info.lastEditedBy": "Last edited by {username} · {date}",
    "projectSettings.info.sourceLanguageLabel": "Source language",
    "projectSettings.info.targetLanguageLabel": "Target language",
    "projectSettings.info.smartQuotesLabel": "Smart quotes",
    "projectSettings.info.smartQuotesDescription": "Turn straight quotes into curly quotes as you type, in the target language's style. Press Backspace right after to keep a straight quote.",

    // ── Bible resources card ──
    "projectSettings.bible.description": "Scholarly reference data from bibletranslation.org in Search and the agent.",
    "projectSettings.bible.scriptureDefaultHint": "Available by default for Scripture projects — turn off to disable.",
    "projectSettings.bible.nonScriptureDefaultHint": "Off by default for non-Scripture projects — turn on to enable.",
    "projectSettings.bible.disabledHint": "Turned off for this project. This is always respected, even for Scripture projects.",

    // ── Import card ──
    "projectSettings.import.excludeFrontMatterLabel": "Exclude USFM front matter",
    "projectSettings.import.excludeFrontMatterDescription":
      "When on, USFM imports drop the book name, running header, TOC, main title, and " +
      "introduction paragraphs. Section headings and Psalm titles still import. Off " +
      "(the default) imports front matter as translatable cells.",
    "projectSettings.import.cellUnitLabel": "Import cell unit",
    "projectSettings.import.cellUnitDescription":
      "What one cell is when a Word, text, or Markdown file is imported. " +
      "\u201cSentence\u201d splits long paragraphs into shorter cells \u2014 right for subtitles and " +
      "documents. \u201cParagraph\u201d keeps each paragraph whole, with no sentence splitting and " +
      "no length limit \u2014 right for dubbing, where one cell becomes one voice clip. " +
      "Formats that define their own cells (USFM verses, subtitle cues) are unaffected.",
    "projectSettings.import.cellUnitOptionSentence": "Sentence (split long paragraphs)",
    "projectSettings.import.cellUnitOptionParagraph": "Paragraph (one cell per paragraph)",

    // ── User card ──
    "projectSettings.user.usernamePlaceholder": "local",

    // ── AI Instructions card ──
    "projectSettings.ai.instructionsHelp":
      "Describe what this project is producing and how translations should read — the AI uses this for every translation. Use {sourceVar} and {targetVar} as placeholders.",
    "projectSettings.ai.topKLabel": "Reference examples",
    "projectSettings.ai.topKDescription":
      "How many reference examples the AI retrieves per translation (1–20). Default: {defaultCount}.",
    "projectSettings.ai.completionBatchSizeLabel": "AI translation batch size",
    "projectSettings.ai.completionBatchSizeDescription":
      "How many untranslated cells one \"Translate all\" run drafts (1–50). Run again to advance further. Default: {defaultSize}.",
    "projectSettings.ai.validationBatchSizeLabel": "Batch validation size",
    "projectSettings.ai.validationBatchSizeHelp":
      "How many eligible cells one \"Batch validate\" run validates (0–500). {zeroNote} set a cap to validate in bounded batches.",
    "projectSettings.ai.validationBatchSizeZeroNote": "0 validates all eligible cells (default);",
    "projectSettings.ai.liveBacktranslationLabel": "Live back-translation",
    "projectSettings.ai.liveBacktranslationDescription":
      "Back-translate each translation as soon as it is drafted or edited. It shows in the editor's Back-translation column. " +
      "Uses AI credits for every save. Hand-corrected back-translations are never replaced.",
    "projectSettings.ai.backtranslationModelLabel": "Back-translation model",
    "projectSettings.ai.backtranslationModelDescription":
      "The model back-translations are made with, through the same provider. Leave blank to use the drafting model.",
    "projectSettings.ai.backtranslationModelPlaceholder": "Same as drafting",
    "projectSettings.ai.contextWindowLabel": "Context window",
    "projectSettings.ai.contextWindowSmall": "Small — tight window",
    "projectSettings.ai.contextWindowMedium": "Medium — paragraph (default)",
    "projectSettings.ai.contextWindowLarge": "Large — chapter",
    "projectSettings.ai.contextWindowDescription": "Controls how much surrounding passage context is included.",
    // AQU-2263: the team's fallback for the assistant's answers (it was saved
    // but never read). Each person's own choice in Preferences wins over it.
    "projectSettings.ai.assistantLanguageLabel": "The assistant answers the team in",
    "projectSettings.ai.assistantLanguageName": "Assistant language",
    "projectSettings.ai.assistantLanguagePlaceholder": "e.g. English, Français, Español…",
    "projectSettings.ai.assistantLanguageDescription":
      "For everyone on this project who hasn't chosen their own in Preferences. Left empty, the assistant answers in the language each person writes in.",
    "projectSettings.ai.exampleValidationLabel": "Cells used as examples",
    "projectSettings.ai.exampleValidationDescription":
      "Which of this project's translations AI drafting may retrieve as examples.",
    "projectSettings.ai.exampleValidationAll": "All translated cells",
    "projectSettings.ai.exampleValidationValidated": "Validated cells only",
    "projectSettings.ai.exampleValidationFullyValidated": "Fully validated cells only (default)",
    "projectSettings.ai.exampleValidationInfoAria": "About the cells used as examples",
    "projectSettings.ai.exampleValidationInfo":
      "\"Fully validated cells only\" is for projects that require more than one validation " +
      "for a cell: a cell is used only after it has every validation the project requires. " +
      "\"Validated cells only\" uses a cell after its first validation. When the project " +
      "requires one validation, the two are the same. \"All translated cells\" also uses " +
      "translations nobody has reviewed, AI drafts included.",
    "projectSettings.ai.referenceExampleFormatLabel": "Reference example format",
    "projectSettings.ai.referenceExampleFormatSourceAndTarget": "Source + target (default)",
    "projectSettings.ai.referenceExampleFormatTargetOnly": "Target only",
    "projectSettings.ai.referenceExampleFormatDescription":
      "\"Target only\" shows only the target text of each example, useful when source " +
      "alignment is unavailable or undesirable. The model is told these are reference " +
      "translations to imitate.",

    // ── Draft Context card ──
    "projectSettings.draftContext.precedingCellsLabel": "Preceding translated cells",
    "projectSettings.draftContext.precedingCellsDescription":
      "How many immediately preceding saved translations to include as prior context when drafting. Set to 0 to disable. Default: {defaultCount}.",

    // ── Advanced LLM details ──
    "projectSettings.advancedLlm.summary": "AI model (advanced)",
    "projectSettings.advancedLlm.frontierDefaultStatus": "Aquilla (default)",
    "projectSettings.advancedLlm.customEndpointStatus": "Custom: {endpoint}",
    "projectSettings.advancedLlm.notSet": "not set",
    "projectSettings.advancedLlm.providerLabel": "Provider",
    "projectSettings.advancedLlm.providerFrontierName": "Aquilla",
    "projectSettings.advancedLlm.providerFrontier":
      "{name} (recommended) — uses your Aquilla login. Works out of the box.",
    "projectSettings.advancedLlm.providerCustomName": "Custom endpoint",
    "projectSettings.advancedLlm.providerCustom":
      "{name} — localhost, self-hosted, or a third-party OpenAI-compatible API (OpenRouter, OpenAI, Groq, Together, …). Bring your own key.",
    "projectSettings.advancedLlm.presetLabel": "Provider preset",
    "projectSettings.advancedLlm.presetLocalLabel": "Local / self-hosted (no key)",
    "projectSettings.advancedLlm.presetCustomLabel": "Other (enter URL manually)",
    "projectSettings.advancedLlm.endpointLabel": "Endpoint URL",
    "projectSettings.advancedLlm.endpointPlaceholder": "http://localhost:8000",
    "projectSettings.advancedLlm.connectButton": "Connect",
    "projectSettings.advancedLlm.endpointHelp":
      "Base URL. Trailing {v1Path} or {chatCompletionsPath} is accepted.",
    "projectSettings.advancedLlm.connectedStatus": plural({
      one: "Connected — {count} model",
      other: "Connected — {count} models",
    }),
    "projectSettings.advancedLlm.endpointRequiredError": "Endpoint URL is required",
    "projectSettings.advancedLlm.apiKeyRequiredError": "API key is required for this endpoint",
    "projectSettings.advancedLlm.connectionFailedError": "Connection failed",
    "projectSettings.loadingLabel": "Loading project settings",
    "projectSettings.advancedLlm.apiKeyLabelRequired": "API key *",
    "projectSettings.advancedLlm.apiKeyLabelOptional": "API key (optional)",
    "projectSettings.advancedLlm.apiKeyPlaceholderRequired": "Paste your API key",
    "projectSettings.advancedLlm.apiKeyPlaceholderNoAuth": "Leave blank for no auth",
    "projectSettings.advancedLlm.apiKeyHelp": "Sent as Authorization: Bearer <key>. Stored in your browser; never uploaded to Aquilla.",
    // AQU-2259: the one label for a setting that stays in this browser — the
    // project AI keys, Audio loading, Git auto-sync. The same words AQU-2053
    // gave the experimental switches.
    "projectSettings.deviceOnly": "Only on this device.",
    "projectSettings.advancedLlm.modelLabel": "Model",
    "projectSettings.advancedLlm.modelManualLabel": "Model (if not listed)",
    "projectSettings.advancedLlm.modelManualPlaceholderOpenRouter": "anthropic/claude-3.5-sonnet",
    "projectSettings.advancedLlm.modelManualPlaceholderGeneric": "Type a model ID",
    "projectSettings.advancedLlm.modelManualHelp":
      "Click Connect to discover models, or type one manually (required for providers " +
      "that don't expose {modelsPath}).",
    "projectSettings.advancedLlm.modelOverrideLabel": "Model override (optional)",
    "projectSettings.advancedLlm.modelOverridePlaceholder": "Leave blank for Aquilla's default",
    "projectSettings.advancedLlm.modelOverrideHelp": "Enter an OpenRouter model (optional), for example {example}.",
    "projectSettings.advancedLlm.maxTokensLabel": "Max tokens",
    "projectSettings.advancedLlm.temperatureLabel": "Temperature ({value})",
    "projectSettings.advancedLlm.temperatureName": "Temperature",

    // ── Voice card ──
    // Oct 29 second pass: the voice card's provider row, hard-coded English before.
    "projectSettings.voice.geminiTtsLabel": "Gemini TTS",
    "projectSettings.voice.geminiKeyLabel": "Gemini API key",
    "projectSettings.voice.geminiKeyPlaceholder": "AIza...",
    "projectSettings.voice.geminiKeyHelp":
      "Used for Gemini-powered text-to-speech. Get a key at aistudio.google.com/apikey. " +
      "Sent directly to Google; never uploaded to Aquilla.",
    "projectSettings.voice.elevenLabsHelp":
      "Your own ElevenLabs key, for ElevenLabs voices. It stays on this device for you only and is never shared with the project.",
    // AQU-1758: the Voice Studio (the Audio view) is gone; the library and the
    // cast are in Media's Voices tab.
    "projectSettings.voice.voicesNote": "The voice library and cast assignments are in the Voices tab of the Media view.",
    "projectSettings.voice.openVoicesButton": "Open Voices",
    "projectSettings.voice.leadsManageLabel": "Project Leads can manage voices",
    "projectSettings.voice.leadsManageDescription":
      "When this is on, a project lead can create, edit, and assign voices on the language lanes they can edit. When it is off, only a maintainer can. Voices already created stay either way.",

    // ── Local AI models card (device-shared; downloads managed in Preferences) ──
    "projectSettings.localModels.description":
      "Whisper transcription and the on-device voices run in your browser and are shared across " +
      "every project on this device. Manage downloads in your personal preferences.",
    "projectSettings.localModels.manageButton": "Manage models",

    // ── Harmonization card ──
    "projectSettings.harmonization.title": "Harmonization",
    "projectSettings.harmonization.minRoleLabel": "Minimum role to run a harmonization sweep",
    // AQU-832: no separate "Project Lead"/"Maintainer" role labels — resolved
    // via resolveRoleName()/common.role.* (roles.ts) at the call site instead
    // of minting duplicates. "(default)" is the only project-settings-owned text.
    "projectSettings.harmonization.defaultRoleSuffix": "{role} (default)",
    "projectSettings.harmonization.description":
      "Only users with at least this role can open a harmonization sweep on this project. This cannot be lowered below Project Lead.",

    // ── Git Sync card ──
    "projectSettings.gitSync.originLabel": "Origin: {url} (branch: {branch})",
    "projectSettings.gitSync.minutesSuffix": "minutes (only when there are changes)",
    // Oct 29 second pass: the switch's label, hard-coded English before.
    "projectSettings.gitSync.autoSyncSwitch": "Auto-sync",
    "projectSettings.gitSync.intervalNote": "Minimum interval is 1 minute. Sync will only push when there are local changes.",

    // ── Terminology card ──
    "projectSettings.terminology.title": "Terminology library",
    "projectSettings.terminology.description": "Manage approved terms, renderings, and the project terminology (term base).",
    "projectSettings.terminology.openButton": "Open terminology library",

    // ── ValidationSettingsSection.tsx ──
    // Card headings: the text and audio rules each get their own card.
    "projectSettings.validation.textGroup": "Text validation",
    "projectSettings.validation.audioGroup": "Audio validation",
    "projectSettings.validation.requiredTextLabel": "Required validators (text)",
    "projectSettings.validation.requiredTextDescription": "Cells need this many distinct validators to count as validated.",
    "projectSettings.validation.requiredAudioLabel": "Required validators (audio)",
    "projectSettings.validation.requiredAudioAppliesNote": "Applies to audio translations, once recordings exist.",
    // AQU-1771: the count can follow the organization's default or be set here.
    "projectSettings.validation.orgDefaultOption": "Organization default ({number})",
    "projectSettings.validation.customOption": "Set for this project",
    "projectSettings.validation.requiredTextSourceAria": "Text validators: use the organization default or set a number for this project",
    "projectSettings.validation.requiredAudioSourceAria": "Audio validators: use the organization default or set a number for this project",
    // AQU-1768: the media settings can follow the organization's default too.
    "projectSettings.mediaDefaults.orgOn": "Organization default (on)",
    "projectSettings.mediaDefaults.orgOff": "Organization default (off)",
    "projectSettings.mediaDefaults.orgValue": "Organization default ({value})",
    "projectSettings.mediaDefaults.cellEditingNobody": "No one",
    "projectSettings.mediaDefaults.sourceAria": "{setting}: use the organization default or set it for this project",
    "projectSettings.validation.minRoleLabel": "Minimum validator role",
    "projectSettings.validation.minRoleDescription": "Only users with at least this role can cast a validation vote. Defaults to reviewer.",
    // ── StructuralCellsProjectSection ── AQU-1083
    "projectSettings.structuralCells.label": "Count headings as translatable content",
    "projectSettings.structuralCells.description":
      "Whether chapter headings, section titles and book names count toward " +
      "this project's translation and validation percentages. Leaving them " +
      "out means a book reads 100% once every verse is done.",
    "projectSettings.structuralCells.saveFailed": "Could not save that change",

    // ── ProjectVisibilitySection ── AQU-2263: who sees this project's member
    // list and each member's progress; a second home for the dashboard badges.
    "projectSettings.visibility.groupLabel": "Member list and progress",
    "projectSettings.visibility.groupDescription":
      "Your organization decides who can see these. A project can make them stricter, never looser.",
    "projectSettings.visibility.rosterLabel": "Who can see the member list",
    "projectSettings.visibility.rosterDescription":
      "The member list and member count, here and on the project's dashboard.",
    "projectSettings.visibility.progressLabel": "Who can see each member's progress",
    "projectSettings.visibility.progressDescription":
      "Each member's progress on the project's dashboard. They also need to see the member list.",
    // {role} is a plural role name: "Owners".
    "projectSettings.visibility.onlyRoleLoosens": "Only {role} can make this less strict.",

    // ── ProjectImportFloorSection ── AQU-2305: who may bring a NEW source file
    // into THIS project. The organization's floor (AQU-2304), which a project
    // may only make stricter.
    "projectSettings.importFloor.label": "Who can import files",
    "projectSettings.importFloor.description":
      "Minimum role required to bring a new source file into this project, " +
      "including re-importing one. Your organization sets this; a project can " +
      "make it stricter, never looser. Importing a translation into a file " +
      "that is already here is not affected.",
    // Shown on a role the organization's own floor rules out, so the option
    // says why it cannot be chosen.
    "projectSettings.importFloor.stricterOnly":
      "your organization requires more; a project can only be stricter",

    // AQU-1391 — repetition auto-propagation, same shape as above.
    "projectSettings.autoPropagateRepetitions.label": "Auto-propagate repetitions",
    "projectSettings.autoPropagateRepetitions.description":
      "Whether validating a cell copies its translation into the other cells in " +
      "the same file whose source text is identical. Filled-in cells are left " +
      "unvalidated, and cells someone has already validated are never changed.",
    "projectSettings.autoPropagateRepetitions.saveFailed": "Could not save that change",

    // AQU-1768: "(text)", like "Required validators (text)" above it — the
    // recordings' own switch sits further down under Audio validation.
    "projectSettings.validation.allowSelfLabel": "Allow self-validation (text)",
    // AQU-1571: the server refuses the vote up front, for every role, and the
    // editor greys the check out; "ignored" and "a contributor's" were both wrong.
    "projectSettings.validation.allowSelfDescription":
      "When off, nobody can validate a line whose latest change is their own, whatever " +
      "their role. Someone else has to.",
    "projectSettings.validation.namedValidatorsLabel": "Named validators",
    "projectSettings.validation.namedValidatorsPlaceholder": "alice, bob, carol",
    // AQU-1571: people off the list cannot vote at all (the server refuses it),
    // and the field is a member picker, not a comma-separated box.
    "projectSettings.validation.namedValidatorsDescription":
      "When anyone is listed, only these people can validate text, and they still " +
      "need the minimum role above. Leave empty to allow anyone who meets the " +
      "minimum role.",

    // ── AQU-490: the audio policy, beside the text policy rather than folded
    // into it. Sam's ruling is that these are SEPARATE settings, so every
    // label has to say which of the two it governs — "Minimum role to
    // validate" alone, twice, would read as one rule stated twice.
    "projectSettings.validation.minRoleAudioLabel": "Minimum role to validate recordings",
    "projectSettings.validation.minRoleAudioDescription":
      "Who can validate a recording. Set separately from the text rule above — a project may want a higher bar for audio than for text, or the other way around.",
    "projectSettings.validation.allowSelfAudioLabel": "Allow validating your own recordings",
    "projectSettings.validation.allowSelfAudioDescription":
      "When off, whoever recorded a take cannot validate it — someone else has to " +
      "listen. Takes whose recorder is not known are unaffected, so older " +
      "recordings never become impossible to sign off.",
    "projectSettings.validation.namedValidatorsAudioLabel": "Named recording validators",
    "projectSettings.validation.namedValidatorsAudioDescription":
      "When anyone is listed, only these people may validate recordings. Leave " +
      "empty to allow anyone who meets the minimum role above.",

    // ── DecaySettingsSection.tsx ──
    "projectSettings.decay.summary": "Health",
    "projectSettings.decay.description":
      "This health signal measures how close a cell is to validated nearby cells. It can help prioritize review, but it is not a translation-quality score and never removes the need for human review.",
    "projectSettings.decay.maxHopsLabel": "Max hops",
    "projectSettings.decay.maxHopsDescription":
      "How far health spreads from validated cells. Larger values let health reach more nearby cells. Default {defaultValue}.",
    "projectSettings.decay.attentionThresholdLabel": "Attention threshold",
    "projectSettings.decay.attentionThresholdDescription":
      "Low health beyond this threshold shows the cell's review-priority marker " +
      "(0–1). Default {defaultValue}.",

    // ── AudioMediaStrategySection.tsx ──
    "projectSettings.audioMedia.title": "Audio loading",
    // Sam, Oct 29: each choice says one short phrase; its (i) says the rest.
    // What the code does (peaks-loader autoLoadsPeaks, eager-peaks): the choice
    // only decides when the waveforms on a cell's takes load. Playback and the
    // timeline's own waveforms are the same in all four.
    "projectSettings.audioMedia.info":
      "When the waveforms on a cell's takes load. Whatever you pick, playing a take downloads " +
      "its audio and keeps a copy on this device, and the timeline draws its own waveforms.",
    "projectSettings.audioMedia.infoAria": "What the audio loading choices do",
    "projectSettings.audioMedia.strategyStreamName": "Stream",
    // Stream and Manual do the same today (both wait for a click), so they
    // share these two strings.
    "projectSettings.audioMedia.strategyOnClickSummary": "Waveforms wait for a click",
    "projectSettings.audioMedia.strategyOnClickInfo": "Each take shows Load waveform in its place until you click it.",
    "projectSettings.audioMedia.strategyLazyName": "Lazy (default)",
    "projectSettings.audioMedia.strategyLazySummary": "Waveforms load as they come into view",
    "projectSettings.audioMedia.strategyLazyInfo":
      "Each take's waveform loads when the take is shown, from a small saved outline when there is one.",
    "projectSettings.audioMedia.strategyEagerName": "Eager",
    "projectSettings.audioMedia.strategyEagerSummary": "Every waveform loads when a file opens",
    "projectSettings.audioMedia.strategyEagerInfo":
      "Like Lazy, and every take's waveform in the file also loads in the background, ready before " +
      "you scroll to it.",
    "projectSettings.audioMedia.strategyManualName": "Manual",

    // ── SourceLinkSection.tsx ──
    "projectSettings.sourceLink.description":
      "This project is linked to an upstream source project. Source cells are read " +
      "from the upstream; translators work on the target side here.",
    "projectSettings.sourceLink.upstreamIdLabel": "Upstream project ID:",
    "projectSettings.sourceLink.modeClone": "Clone",
    "projectSettings.sourceLink.modeLive": "Live",
    "projectSettings.sourceLink.consumesTranslations": "consumes translations",
    "projectSettings.sourceLink.consumesSource": "consumes source",
    "projectSettings.sourceLink.gateLabel": "gate: {value}",
    // AQU-1605: which of the upstream's translations the link consumes.
    "projectSettings.sourceLink.laneLabel": "translation: {value}",
    "projectSettings.sourceLink.gateValidatedOnly": "validated only",
    "projectSettings.sourceLink.gateEveryCommit": "every save",
    "projectSettings.sourceLink.cursorLabel": "cursor: {value}",
    // AQU-1559: how much of the upstream this link follows. A subset link is
    // pinned to the files it was made with; a whole-project one keeps picking up
    // the files the upstream gains.
    "projectSettings.sourceLink.scopeAllFiles": "All files",
    "projectSettings.sourceLink.scopeSomeFiles": plural(
      {
        one: "{count} of {total} file",
        other: "{count} of {total} files",
      },
      "total",
    ),
    // AQU-1560: "Choose files" — add more of the upstream's files to a live
    // link that follows a fixed list, without detaching and re-linking.
    // Already-linked files are shown checked and locked (unlinking one is a
    // later slice). The dialog reuses the link flow's count sentence, scope
    // notes and same-name warning, so the two read the same.
    "projectSettings.sourceLink.chooseFilesButton": "Choose files",
    // ── AQU-2549: join a copy the link brought in into the project's own file.
    "projectSettings.sourceLink.joinButton": "Join a copy into my file",
    "projectSettings.sourceLink.joinTitle": "Join a copy into my existing file",
    "projectSettings.sourceLink.joinDescription":
      "Your file takes the source project's text and keeps its translations and validations. " +
      "The copy goes to Recently deleted.",
    "projectSettings.sourceLink.joinLoading": "Looking for copies…",
    "projectSettings.sourceLink.joinLoadFailed": "Couldn't load the copies. Close this and try again.",
    "projectSettings.sourceLink.joinNoCopies": "This project has no copies from the source project to join.",
    "projectSettings.sourceLink.joinCopyLabel": "Copy from the source project",
    "projectSettings.sourceLink.joinTargetLabel": "Your file to join it into",
    "projectSettings.sourceLink.joinCopyTranslated":
      "{name} can't be joined because it has translations of its own, which would end up on a deleted file.",
    "projectSettings.sourceLink.joinNoMatch": plural({
      one: "These two files are not the same material: {same} of {count} line matches, so they can't be joined.",
      other:
        "These two files are not the same material: only {same} of {count} lines match, so they can't be joined.",
    }),
    "projectSettings.sourceLink.joinConfirm": "Join",
    "projectSettings.sourceLink.joinJoining": "Joining…",
    "projectSettings.sourceLink.joinIncomplete":
      "The copy is still being joined. This can take a moment for a big file.",
    "projectSettings.sourceLink.joinNoConnection":
      "The copy wasn't joined because there's no connection. Try again when you're connected.",
    "projectSettings.sourceLink.chooseFilesTitle": "Choose which files this link follows",
    "projectSettings.sourceLink.chooseFilesDescription":
      "Files this link follows are checked. Check more of the source project's " +
      "files to add them here: each arrives with its complete source, and " +
      "receives the source project's changes from then on. Uncheck one to stop " +
      "following it and keep it as this project's own copy.",
    "projectSettings.sourceLink.chooseFilesLoading": "Loading the source project's files…",
    "projectSettings.sourceLink.chooseFilesLoadError":
      "Couldn't load the source project's file list. Nothing has been changed.",
    "projectSettings.sourceLink.chooseFilesLinkedBadge": "already linked",
    "projectSettings.sourceLink.chooseFilesAllLinked":
      "This link follows every file in the source project, and files it adds " +
      "later arrive here on their own. There is nothing to add — uncheck a file " +
      "to stop following it.",
    "projectSettings.sourceLink.chooseFilesNoneChecked":
      "Check a file above to add it to this link, or uncheck one to stop " +
      "following it.",
    "projectSettings.sourceLink.chooseFilesAddButton": "Add files",
    "projectSettings.sourceLink.chooseFilesAddingButton": "Adding files…",
    // A change that is saved but whose files are not all in yet. Not a failure:
    // the addition is recorded and any sync of the link finishes it, so the
    // dialog runs one itself ("Bringing files in…") and only shows this step
    // when the files are still not in afterwards. Nothing here asks the lead to
    // confirm or try again — "Check again" only looks.
    "projectSettings.sourceLink.chooseFilesBringingInButton": "Bringing files in…",
    "projectSettings.sourceLink.chooseFilesArrivingTitle": plural({
      one: "This file is still arriving",
      other: "These files are still arriving",
    }),
    "projectSettings.sourceLink.chooseFilesArrivingBody": plural({
      one:
        "Your change is saved and this file is on its way. A large file can take " +
        "a few minutes. It joins the link once all of it has arrived, so it never " +
        "shows up half-filled.",
      other:
        "Your change is saved and these files are on their way. Large files can " +
        "take a few minutes. They join the link once they have fully arrived, so " +
        "none shows up half-filled.",
    }),
    "projectSettings.sourceLink.chooseFilesArrivingCloseNote":
      "There is nothing to confirm again. You can close this and keep working: " +
      "it carries on as you work in this project.",
    "projectSettings.sourceLink.chooseFilesArrivingCheckButton": "Check again",
    "projectSettings.sourceLink.chooseFilesArrivingCheckingButton": "Checking…",
    "projectSettings.sourceLink.chooseFilesArrivingStillNote": plural({
      one: "Checked just now: it is still arriving.",
      other: "Checked just now: they are still arriving.",
    }),
    // AQU-1562: unchecking a file the link follows stops this project following
    // that one file — a per-file detach. The file stays, with everything on it;
    // only the flow of upstream changes ends. Checking a stopped file again
    // resumes it in the same file, which is a different promise from adding a
    // file this project never had, so the two are worded apart. Every one of
    // these sentences is in the confirm step, before anything changes.
    "projectSettings.sourceLink.chooseFilesStoppedBadge": "stopped following",
    "projectSettings.sourceLink.chooseFilesReviewButton": "Review changes",
    "projectSettings.sourceLink.chooseFilesConfirmTitle": "Confirm these changes to the link",
    "projectSettings.sourceLink.chooseFilesApplyingButton": "Saving the link…",
    "projectSettings.sourceLink.chooseFilesStopHeading": plural({
      one: "Stop following this file:",
      other: "Stop following these files:",
    }),
    "projectSettings.sourceLink.chooseFilesStopBody": plural({
      one:
        "It stays in this project with the source text it has now, and its " +
        "translations, validations and comments are untouched. It will no longer " +
        "receive the source project's changes.",
      other:
        "They stay in this project with the source text they have now, and their " +
        "translations, validations and comments are untouched. They will no longer " +
        "receive the source project's changes.",
    }),
    "projectSettings.sourceLink.chooseFilesStopOthersNote":
      "Every other file this link follows keeps syncing as before.",
    "projectSettings.sourceLink.chooseFilesStopWholeProjectWarning":
      "This link follows the whole source project. Stopping a file pins it to the " +
      "remaining files, so files the source project adds later will no longer " +
      "arrive here on their own.",
    "projectSettings.sourceLink.chooseFilesKeepOneError":
      "At least one file must stay linked. To stop following the source project " +
      "altogether, use \u201cDetach from source\u201d.",
    "projectSettings.sourceLink.chooseFilesResumeHeading": plural({
      one: "Follow this file again:",
      other: "Follow these files again:",
    }),
    "projectSettings.sourceLink.chooseFilesResumeBody": plural({
      one:
        "Its source text will be replaced with the source project's current text. " +
        "Its translations, validations and comments stay.",
      other:
        "Their source text will be replaced with the source project's current " +
        "text. Their translations, validations and comments stay.",
    }),
    // AQU-1679: an added upstream file can instead follow INTO a file this
    // project already has — the link flow's replace option, here too.
    "projectSettings.sourceLink.chooseFilesReplaceHeading": plural({
      one: "Replace the source in this file you already have:",
      other: "Replace the source in these files you already have:",
    }),
    "projectSettings.sourceLink.chooseFilesReplaceBody": plural({
      one:
        "It stays the same file, with its translations, validations and comments " +
        "on the same lines. Its source text becomes the source project's, and it " +
        "receives the source project's changes from then on. No second copy is added.",
      other:
        "They stay the same files, with their translations, validations and comments " +
        "on the same lines. Their source text becomes the source project's, and they " +
        "receive the source project's changes from then on. No second copies are added.",
    }),
    "projectSettings.sourceLink.chooseFilesAddHeading": plural({
      one: "Add this file:",
      other: "Add these files:",
    }),
    "projectSettings.sourceLink.chooseFilesAddBody": plural({
      one:
        "It arrives with its complete source text, and receives the source " +
        "project's changes from then on.",
      other:
        "They arrive with their complete source text, and receive the source " +
        "project's changes from then on.",
    }),
    // AQU-1544: a live link that has never brought anything through.
    "projectSettings.sourceLink.notSyncedBadge": "Not synced yet",
    "projectSettings.sourceLink.notSyncedNote":
      "Nothing has come through this link yet, so the source project's files are " +
      "not in this project. Sync now to bring them in.",
    "projectSettings.sourceLink.syncNowButton": "Sync now",
    "projectSettings.sourceLink.syncingButton": "Syncing…",
    "projectSettings.sourceLink.syncFailedNote":
      "Couldn't bring in the source project's files. The link is still saved, so " +
      "you can try again in a moment.",
    "projectSettings.sourceLink.syncNothingYetNote":
      "The source project has nothing to bring in yet. Its files will arrive here " +
      "as it gains them.",
    "projectSettings.sourceLink.cloneNote": "This is a one-time snapshot — upstream changes do not propagate here.",
    "projectSettings.sourceLink.irreversibleTitle": "Detaching is irreversible",
    "projectSettings.sourceLink.irreversibleDescription":
      "Detaching snapshots the current upstream source cells into this project and " +
      "severs the live link. Stale-source markers will clear. This action cannot be undone.",
    "projectSettings.sourceLink.roleGateNote":
      "Project Lead or above required to choose, join or replace files, or detach from source.",
    "projectSettings.sourceLink.detachButton": "Detach from source",
    "projectSettings.sourceLink.detachDialogTitle": "Detach from source project?",
    "projectSettings.sourceLink.detachDialogDescription":
      "This will snapshot the upstream source cells into this project and " +
      "permanently sever the link. Stale-source markers will clear. You cannot " +
      "re-attach automatically — a project lead would need to re-link manually.",
    "projectSettings.sourceLink.typeToConfirm": "Type {word} to confirm.",
    "projectSettings.sourceLink.detachingButton": "Detaching…",
    "projectSettings.sourceLink.detachConfirmButton": "Detach",

    // ── LinkSourceSection.tsx (AQU-1525) ──
    "projectSettings.linkSource.title": "Link to a source project",
    "projectSettings.linkSource.description":
      "This project owns its own source. Link it to another project to read that " +
      "project's source files here, without recreating this project.",
    "projectSettings.linkSource.pickerLabel": "Source project",
    "projectSettings.linkSource.pickerPlaceholder": "Choose a project to link from…",
    "projectSettings.linkSource.pickerSearchPlaceholder": "Search projects…",
    "projectSettings.linkSource.pickerSearchAriaLabel": "Search projects",
    "projectSettings.linkSource.pickerNoMatches": "No projects match.",
    "projectSettings.linkSource.noProjectsNote": "No other project is available to link to.",
    "projectSettings.linkSource.additiveNote":
      "The link is live: the upstream's source files are mirrored in alongside " +
      "everything this project already holds, and later upstream edits keep " +
      "flowing through. Existing files, translations and validations are left as " +
      "they are. Detach later to stop following the upstream.",
    // AQU-1679: the same promise when the lead has chosen to replace the source
    // of a file they already have — "existing files are left as they are" is
    // no longer true of those.
    "projectSettings.linkSource.additiveNoteReplacing":
      "The link is live: later upstream edits keep flowing through, including " +
      "into the files whose source you are replacing. Your other files, and every " +
      "translation and validation, are left as they are. Detach later to stop " +
      "following the upstream.",
    // The IDML placement the workspace runs after a link replaced a file's source
    // (useAdoptedIdmlAlignment): the same pass a re-import runs, so its progress
    // line is importExport.upload.aligningIdmlStyles.
    "projectSettings.linkSource.alignIdmlStarting":
      "Checking the translations in {fileName} against the linked source…",
    "projectSettings.linkSource.alignIdmlDone": plural({
      one: "{count} translation in {fileName} was placed into the linked source.",
      other: "{count} translations in {fileName} were placed into the linked source.",
    }),
    "projectSettings.linkSource.alignIdmlManual": plural({
      one:
        "{count} translation in {fileName} could not be placed into the linked source " +
        "automatically. It is marked for Align styles.",
      other:
        "{count} translations in {fileName} could not be placed into the linked source " +
        "automatically. They are marked for Align styles.",
    }),
    "projectSettings.linkSource.alignIdmlFailed":
      "Couldn't place the translations in {fileName} into the linked source: {message}",
    "projectSettings.linkSource.linkButton": "Link source project",
    "projectSettings.linkSource.linkingButton": "Linking…",
    "projectSettings.linkSource.roleGateNote":
      "Project Lead or above required to link a source project.",
    "projectSettings.linkSource.cycleError":
      "That project already reads its source from this one, so linking would " +
      "create a loop. This project is still unlinked — choose a different project.",

    // ── AQU-1526: the confirm step shown after an upstream is picked and
    // before anything is linked. It warns about same-named files; it never
    // blocks the link.
    "projectSettings.linkSource.reviewButton": "Review what will be added",
    "projectSettings.linkSource.cancelButton": "Cancel",
    "projectSettings.linkSource.previewTitle": "Link to {upstream}?",
    "projectSettings.linkSource.previewLoading": "Checking what this link will add…",
    "projectSettings.linkSource.previewCount": plural({
      one: "{count} source file will be added to this project.",
      other: "{count} source files will be added to this project.",
    }),
    // ── AQU-1559: the confirm step's file list. Every file arrives checked,
    // so the stock outcome is the whole-project link; unchecking any of them
    // pins the link to the rest.
    "projectSettings.linkSource.selectAllFiles": "All files",
    "projectSettings.linkSource.fileClashBadge": "same name here",
    "projectSettings.linkSource.previewNoneSelected":
      "Pick at least one file to link.",
    // ── AQU-1679: a file this project already has can follow the link itself,
    // instead of gaining a second copy, shown with what it will do before
    // anything is linked. AQU-2549: ticked by default when exactly one file
    // shares the name; the lead can pick any other of his files.
    "projectSettings.linkSource.replaceOption":
      "Replace the source in my existing {name} and keep its translations",
    // AQU-2549: the lead picks which of his files a row replaces; a row whose
    // name matches exactly one file starts ticked with that file.
    "projectSettings.linkSource.replaceOptionChoose":
      "Replace the source in one of my files and keep its translations",
    "projectSettings.linkSource.replaceTargetLabel": "Your file to replace with {name}",
    "projectSettings.linkSource.replaceTargetPlaceholder": "Choose a file",
    "projectSettings.linkSource.replaceTargetTaken":
      "Another file in this list is already set to replace {name}. Pick a different file for one of them.",
    // AQU-2549: a file picked under another name takes the source file's name.
    "projectSettings.linkSource.replaceRenames": "{from} will be renamed {to}, the source file's name.",
    "projectSettings.linkSource.replaceComparing": "Comparing the two files…",
    // AQU-2549: the source project's import of the file has not finished.
    "projectSettings.linkSource.replaceStillImporting":
      "This file is still importing in the source project. Try again when the import finishes.",
    "projectSettings.linkSource.replaceCompareFailed":
      "Couldn't compare the two files. Turn this off and on to try again, or " +
      "leave it off to add the file as a separate copy.",
    "projectSettings.linkSource.replaceMatchSame": plural({
      one: "{same} of {count} line is the same in both files.",
      other: "{same} of {count} lines are the same in both files.",
    }),
    "projectSettings.linkSource.replaceMatchChanged": plural({
      one:
        "{count} line differs and will take the source project's text. Its " +
        "translation will be flagged as source changed.",
      other:
        "{count} lines differ and will take the source project's text. Their " +
        "translations will be flagged as source changed.",
    }),
    "projectSettings.linkSource.replaceMatchAdded": plural({
      one: "{count} line only the source project has will be added to your file.",
      other: "{count} lines only the source project has will be added to your file.",
    }),
    "projectSettings.linkSource.replaceMatchKept": plural({
      one: "{count} line only your file has will stay as it is.",
      other: "{count} lines only your file has will stay as they are.",
    }),
    "projectSettings.linkSource.replaceNoMatch": plural({
      one:
        "These two files are not the same material: {same} of {count} line matches. " +
        "Turn this off to add the file as a separate copy.",
      other:
        "These two files are not the same material: only {same} of {count} lines " +
        "match. Turn this off to add the file as a separate copy.",
    }),
    "projectSettings.linkSource.replaceCount": plural({
      one:
        "{count} file you already have will take its source from this link and " +
        "keep its translations.",
      other:
        "{count} files you already have will take their source from this link and " +
        "keep their translations.",
    }),
    "projectSettings.linkSource.scopeAllNote":
      "This link follows the whole project, so files the source project adds " +
      "later will arrive here too.",
    "projectSettings.linkSource.scopeSubsetNote":
      "This link follows only the files you picked. Files the source project " +
      "adds later will not arrive here on their own.",
    "projectSettings.linkSource.previewEmptyUpstream":
      "That project has no source files yet, so nothing will be added now. Files " +
      "will arrive here as the upstream gains them.",
    "projectSettings.linkSource.previewLoadError":
      "Couldn't load that project's file list, so we can't say what the link will " +
      "add. Nothing has been linked.",
    "projectSettings.linkSource.previewRetryButton": "Try again",
    // ── AQU-1544: the link was saved but its first sync failed. One sentence
    // and one action, shown wherever the user started the link.
    "projectSettings.linkSource.seedFailedMessage":
      "The link to the source project was saved, but its files have not arrived " +
      "here yet. Try again to bring them in.",
    "projectSettings.linkSource.seedRetryFailedNote":
      "That attempt did not bring them in either. The link is still saved, so you " +
      "can try again in a moment.",
    "projectSettings.linkSource.seedRetryingButton": "Trying again…",
    "projectSettings.linkSource.clashWarningHeading": plural({
      one: "This project already has a file with the same name:",
      other: "This project already has files with these names:",
    }),
    "projectSettings.linkSource.clashWarningBody": plural({
      one:
        "Your existing file is kept exactly as it is, with its translations. The " +
        "mirrored copy arrives alongside it with empty translations, so this name " +
        "will appear twice in the file list.",
      other:
        "Your existing files are kept exactly as they are, with their translations. " +
        "The mirrored copies arrive alongside them with empty translations, so each " +
        "of these names will appear twice in the file list.",
    }),

    // ── LanguagesSection.tsx ──
    "projectSettings.languages.defaultTargetLabel": "Default target language",
    "projectSettings.languages.laneNamePlaceholder": "Name this language lane",
    // AQU-1592: a lane stores the language the user typed, an OPTIONAL display
    // name, and an OPTIONAL code override. The name's placeholder is the
    // language itself, because that is what the lane shows when no name is set.
    "projectSettings.languages.laneLanguagePlaceholder": "The language it translates into",
    "projectSettings.languages.laneLanguageRequiredError":
      "A language lane needs a language. Type the language it translates into.",
    "projectSettings.languages.laneCodeNote":
      "Leave blank to derive the code from the language. Set it only when the " +
      "derived code is wrong.",
    "projectSettings.languages.laneCodeDerivedPlaceholder": "Derived from the language",
    "projectSettings.languages.laneCodeMalformedError":
      "That is not a valid language code. Use a BCP 47 tag such as \"es\" or \"es-MX\".",
    "projectSettings.languages.duplicateNameError":
      "Another language lane already has this name. Change one of them.",
    // AQU-1784: the label a lane that shares its name is shown under elsewhere.
    "projectSettings.languages.laneShownAs": "Shown as \"{label}\"",
    "projectSettings.languages.nameTooLongError": "That name is too long.",
    "projectSettings.languages.noAdditionalLanes": "No language lanes yet.",
    // AQU-1464: "is anyone still working in here?" — shown inside the archive
    // confirmation, above the Confirm button.
    "projectSettings.languages.lastChangeLoading": "Checking recent activity…",
    "projectSettings.languages.lastChange": "Last change in this language lane: {date} by {editor}",
    "projectSettings.languages.lastChangeUnknownEditor": "Last change in this language lane: {date}",
    "projectSettings.languages.lastChangeNone": "No changes in this language lane yet.",
    "projectSettings.languages.lastChangeUnavailable": "Last change unavailable.",
    // AQU-1600: every target lane is archivable, including the former default
    // one — but a project must keep one active, so the last one's archive
    // control is disabled with this reason.
    "projectSettings.languages.lastActiveLaneTooltip":
      "This is the project's only active language lane. Add another language lane before archiving " +
      "this one.",
    "projectSettings.languages.archivingButton": "Archiving…",
    "projectSettings.languages.confirmArchiveButton": "Confirm archive",
    "projectSettings.languages.archiveLaneAriaLabel": "Archive language lane {lane}",
    // Media redesign slice 1 — each language row's "Delivers" choice, which
    // replaced AQU-1954's "Records audio" switch. Also used by the create dialog.
    "projectSettings.languages.deliversLabel": "Delivers",
    "projectSettings.languages.deliversAriaLabel": "What {lane} delivers",
    "projectSettings.languages.deliversText": "Text",
    "projectSettings.languages.deliversAudio": "Audio",
    "projectSettings.languages.deliversTextAndAudio": "Text and audio",
    "projectSettings.languages.deliversChoose": "Choose",
    "projectSettings.languages.deliversHint":
      "Delivers decides how a language lane's progress is counted. Text: a line is done when its text is validated. Audio: a line is done when its recording is validated, and no text is needed. Text and audio: a line is done only when both its text and its recording are validated.",
    "projectSettings.languages.deliversNeedsChoice":
      "This language lane had \"Records audio\" turned on. Choose whether it delivers Text, or Text " +
      "and audio. Until you choose, its progress is counted as before.",
    "projectSettings.languages.restoringButton": "Restoring…",
    // "Restore" button → common.restore (identical text)
    "projectSettings.languages.restoreLaneAriaLabel": "Restore language lane {lane}",
    "projectSettings.languages.suggestionsAriaLabel": "Language suggestions",
    // "e.g. Traditional Han" placeholder → projectSettings.create.extraLanguagesPlaceholder (identical text)
    // "Adding…" busy label → common.adding (identical text)
    "projectSettings.languages.alreadyExistsError": "This language lane already exists.",
    "projectSettings.languages.conflictError": "Someone else updated shared settings. Refresh to reapply your change.",
    "projectSettings.languages.offlineError": "You're offline. Reconnect to save language lanes.",
    "projectSettings.languages.permissionError": "You don't have permission to change shared settings.",
    "projectSettings.languages.savingFailedGeneric": "Saving failed.",
    // Media redesign (Sam, Oct 25): design B, the compact table — Name |
    // Language | Code | Delivers | ⋯. Explanations and long sub-text sit behind
    // small (i) icons, so each "…AriaLabel" here names one of those icons.
    "projectSettings.languages.targetLanguagesHeading": "Language lanes",
    "projectSettings.languages.targetLanguagesHint":
      "The language lanes this project translates into. Add one per dialect, or one per team when " +
      "two teams draft the same language.",
    "projectSettings.languages.targetLanguagesHintAriaLabel": "About language lanes",
    "projectSettings.languages.noTargetLanguages": "No language lanes yet.",
    "projectSettings.languages.codeColumn": "Code",
    "projectSettings.languages.noLanguageSet": "No language set",
    "projectSettings.languages.codeOptionalLabel": "Code (optional)",
    "projectSettings.languages.codeHintAriaLabel": "About the code",
    "projectSettings.languages.deliversHintAriaLabel": "About Delivers",
    "projectSettings.languages.deliversNeedsChoiceAriaLabel": "Why {lane} needs a choice",
    "projectSettings.languages.renameLaneAriaLabel": "Rename {lane}",
    "projectSettings.languages.rowMenuAriaLabel": "More for {lane}",
    "projectSettings.languages.sameNameMarker": "Same name as another language lane",
    "projectSettings.languages.duplicateBannerTwo":
      "Two language lanes are both named \"{lane}\", so they are hard to tell apart in the language " +
      "switcher and on the Overview.",
    "projectSettings.languages.duplicateBannerMany":
      "Several language lanes are named \"{lane}\", so they are hard to tell apart in the language " +
      "switcher and on the Overview.",
    "projectSettings.languages.duplicateRenameAction": "Rename the second one",
    "projectSettings.languages.duplicateArchiveAction": "Archive it",
    "projectSettings.languages.addLanguageHeading": "Add a language lane",
    "projectSettings.languages.addNameHint":
      "Starts as the language's name. Give it a name of its own to tell two language lanes in one " +
      "language apart.",
    "projectSettings.languages.addNameHintAriaLabel": "About the name",
    "projectSettings.languages.newLanguageLabel": "the new language lane",
    "projectSettings.languages.addDuplicateNotice":
      "Another language lane is already named \"{lane}\". You can still add this one; the language " +
      "switcher numbers them.",
    // AQU-2355: a new language lane reaches nobody below Maintainer unless
    // picked here.
    "projectSettings.languages.grantLegend": "Who else gets this language lane",
    "projectSettings.languages.grantHint":
      "People and teams on this project's other language lanes. Each gets the role they have there. " +
      "Maintainers and Owners see every language lane already. Anyone you leave unticked can be added later.",
    "projectSettings.languages.grantSelectAll": "Select all",
    "projectSettings.languages.grantPersonLine": "{role} · {lanes}",
    "projectSettings.languages.grantTeamLine": plural({
      one: "Team · {role} · {count} person · {lanes}",
      other: "Team · {role} · {count} people · {lanes}",
    }),
    "projectSettings.languages.grantLoading": "Loading people on the other language lanes…",
    "projectSettings.languages.grantNoLanes": "no language lane yet",
    "projectSettings.languages.archiveConfirmShort": "Archive \"{lane}\"?",
    "projectSettings.languages.archiveHint":
      "It leaves the language switcher, but nothing is deleted: its work is kept and " +
      "you can restore it at any time.",
    "projectSettings.languages.archiveHintAriaLabel": "About archiving",
    "projectSettings.languages.archivedHint":
      "Hidden from the language switcher. Their work is kept; restore one to make it " +
      "active again.",
    "projectSettings.languages.archivedHintAriaLabel": "About archived language lanes",
    "projectSettings.languages.changeSourceAriaLabel": "Change the source language",

    // ── ProjectSettings.tsx — misc call sites without a pre-existing key ──
    "projectSettings.info.titleLabel": "Project name",
    "projectSettings.advancedLlm.modelOverrideName": "Model override",
    "projectSettings.localModels.onDeviceLabel": "Transcription and voices",
    "projectSettings.gitSync.autoSyncIntervalAriaLabel": "Auto-sync interval minutes",
    "projectSettings.gitSync.minutesAbbrev": "min",

    // ── RulesSection.tsx ──

    // ── LocalModelsSection.tsx (device-model download rows) ──
    "projectSettings.localModels.downloadedBadge": "Downloaded",
    "projectSettings.localModels.notDownloadedBadge": "{size} MB · not downloaded",

    // ── MembersSection.tsx ──
    "projectSettings.members.filterAriaLabel": "Filter members",
    "projectSettings.members.filterProjectGrants": "Project grants",
    "projectSettings.members.filterViaOrg": "Via organization",
    "projectSettings.members.removeDirectAccess": "Remove direct access",
    "projectSettings.members.removeDirectAccessDescription":
      "This removes {username}'s direct {role} membership on this project. Access through the organization, a team, or as the project creator stays.",
    "projectSettings.members.revokeAllAccess": "Revoke all access…",
    "projectSettings.members.noActionsAvailable": "No actions available",
    "projectSettings.members.emptyTable": "No members yet. Add someone to grant project access.",
    "projectSettings.members.emptyFilter": "No members match this filter.",
    "projectSettings.members.roleChangeNeedsRole":
      "{role} or higher can change member roles",
    "projectSettings.members.roleChangeOutranked":
      "You can't change a member whose role is at or above your own",
    "projectSettings.members.addDialogDescription":
      "Grant access from your organization, or create a shareable invite link.",
    "projectSettings.members.actionsForRow": "Actions for {username}",

    // ── Monday.com integration (MondayIntegrationSection / MondayLinkedView /
    //    MondayMappingEditor / MondaySetupWizard) — SWARM-TODO(AQU-832, i18n)
    //    in MondayIntegrationSection.tsx scoped this trio to a dedicated later
    //    wave; this is that wave. "Monday"/"Monday.com" is the product's own
    //    name and stays as-is in every locale.
    "projectSettings.monday.overviewConnectDescription": "Your organization is connected. Link a board to share this project's progress.",
    "projectSettings.monday.overviewOpenBoard": "Open board in Monday",
    "projectSettings.monday.overviewConfigureLink": "Configure link",
    "projectSettings.monday.overviewLinkBoard": "Link a board",
    "projectSettings.monday.overviewUrlUnavailable": "The board link is unavailable. Find the board by name in Monday.",
    "projectSettings.monday.wizardDoneNeedsAttentionTitle": "Board linked — sync needs attention",
    "projectSettings.monday.wizardLinkWarningsTitle": "The board is linked, but Monday reported a problem:",
    "projectSettings.monday.wizardRecommendation": plural({
      one: "Recommended: one item per {granularity}, with {mappedCount} progress column.",
      other: "Recommended: one item per {granularity}, with {mappedCount} progress columns.",
    }, "mappedCount"),
    "projectSettings.monday.wizardPreviewBoardLink": "Preview board in Monday",
    "projectSettings.monday.wizardHideCustomization": "Hide customization",
    "projectSettings.monday.wizardShowCustomization": "Customize data and columns",
    "projectSettings.monday.wizardFindBoardManually": "Find {name} in Monday. The direct board link is unavailable.",
    "projectSettings.monday.connectionCheckFailed": "Could not check the Monday connection. Try again.",
    "projectSettings.monday.retryAction": "Retry",
    "projectSettings.monday.orgNextLinkProjectsTitle": "Next: link your projects",
    "projectSettings.monday.orgNextLinkProjectsDescription": "Your organization is connected. Choose a project to review its recommended board and progress columns. You only authorize Monday once for this organization.",
    "projectSettings.monday.orgProjectsLoading": "Loading projects…",
    "projectSettings.monday.orgProjectsRetry": "Retry projects",
    "projectSettings.monday.orgNoAccessibleProjects": "No accessible projects in this organization.",
    "projectSettings.monday.orgProjectLinkedTo": "Linked to {board}",
    "projectSettings.monday.orgProjectNotLinked": "Not linked yet",
    "projectSettings.monday.orgProjectLinksLoading": "Checking which projects are linked…",
    "projectSettings.monday.orgProjectLinksFailed": "Couldn't check which projects are linked to Monday.",
    "projectSettings.monday.orgProjectSetUp": "Set up",
    "projectSettings.monday.orgProjectManageInSettings": "Manage in project settings",
    "projectSettings.monday.orgProjectViewInSettings": "View in project settings",
    "projectSettings.monday.orgProjectSyncPaused": "Sync paused",
    "projectSettings.monday.orgProjectBoardChanged": "Board changed",
    "projectSettings.monday.orgProjectPushFailed": "Last push failed",
    "projectSettings.monday.boardSyncLabel": "Board sync",
    "projectSettings.monday.loadingIntegration": "Loading Monday integration…",
    "projectSettings.monday.orgNotConnected": "Your organization hasn't connected Monday.com yet.",
    "projectSettings.monday.orgSettingsLinkText": "organization settings",
    "projectSettings.monday.orgNotConnectedInstructions":
      "An org maintainer can connect it in {settingsLink}.",
    "projectSettings.monday.noBoardLinkedReadOnly":
      "No Monday board is linked to this project. Maintainers can set one up here.",
    "projectSettings.monday.linkBoardPrompt":
      "Link a Monday board to push this project's translation progress automatically.",
    "projectSettings.monday.setupWithAiButton": "Set up with AI",
    "projectSettings.monday.setupWithAiBlurb":
      "Picks the board, maps your progress metrics to its columns, and shows you the plan " +
      "before anything is written.",
    "projectSettings.monday.setupManuallyButton": "Set it up manually instead",
    "projectSettings.monday.boardSelectAriaLabel": "Monday board",
    "projectSettings.monday.useAiToConfigure": "Use AI to configure",
    "projectSettings.monday.analyzingBoardAndProject": "Analyzing the board and this project…",
    "projectSettings.monday.aiProposalLabel": "AI proposal",
    "projectSettings.monday.applyButton": "Apply",
    "projectSettings.monday.removeBoardLinkTitle": "Remove board link?",
    "projectSettings.monday.removeBoardLinkDescription":
      "Progress will stop pushing to {boardName}. The board and its items are left " +
      "untouched on Monday.",
    "projectSettings.monday.removeLinkButton": "Remove link",
    "projectSettings.monday.structureStaleWarning": "Board structure changed — review the mapping below.",
    "projectSettings.monday.boardChangesIntro":
      "New on your Monday board since it was linked. Map a column to fill it from Aquilla (then pick what it shows and save the mapping), or mark it not needed.",
    "projectSettings.monday.boardChangesMap": "Map it",
    "projectSettings.monday.loadingBoardColumns": "Loading the board's columns…",
    "projectSettings.monday.boardChangesDismiss": "Not needed",
    "projectSettings.monday.boardChangesReadOnly": "Aquilla can't fill this kind of column.",
    "projectSettings.monday.linkedBoardPrefix": "Linked board:",
    "projectSettings.monday.oneItemPerLabel": "One item per {granularity}.",
    "projectSettings.monday.oneItemWithSubitemsLabel": "One item for the project, with a subitem per file.",
    "projectSettings.monday.fileSubitemsLabel": "Files as subitems",
    "projectSettings.monday.fileSubitemsDescription":
      "Each file gets a subitem under the project's row on Monday, with its own progress.",
    "projectSettings.monday.lastPushOk": "Last push {date} — OK.",
    "projectSettings.monday.lastPushFailed": "Last push {date} — failed.",
    "projectSettings.monday.notPushedYet": "Not pushed yet.",
    "projectSettings.monday.syncToggleLabel": "Sync",
    "projectSettings.monday.syncNowButton": "Sync now",
    "projectSettings.monday.syncNowPausedTooltip": "Sync is off. Turn it on to push progress to Monday.",
    "projectSettings.monday.removeBoardLinkAriaLabel": "Remove board link",
    "projectSettings.monday.columnMappingLabel": "Column mapping",
    "projectSettings.monday.reconfigureWithAiLabel": "Reconfigure with AI",
    "projectSettings.monday.reconfigurePlaceholder":
      "Describe what to change — e.g. “track validated % instead of completion, one item per file”",
    "projectSettings.monday.reconfigureTooltip": "Ask AI to update the mapping",
    "projectSettings.monday.noColumnsMapped": "No columns mapped.",
    "projectSettings.monday.columnHeader": "Monday column",
    "projectSettings.monday.metricHeader": "Metric",
    "projectSettings.monday.pickColumnPlaceholder": "Pick a column",
    "projectSettings.monday.removeMappingRowAriaLabel": "Remove mapping row",
    "projectSettings.monday.addRowButton": "Add row",
    "projectSettings.monday.introDescription":
      "Aquilla reads your Monday board names and columns plus this project's progress " +
      "figures, then proposes which board to use and what to push to each column. Nothing " +
      "is written to Monday until you approve it.",
    "projectSettings.monday.introBullet1": "Picks the board that best matches this project",
    "projectSettings.monday.introBullet2":
      "Maps completion, validation and activity metrics to suitable columns",
    "projectSettings.monday.introBullet3": "Skips columns Monday won't let anything write to",
    "projectSettings.monday.connectGateDescription":
      "Your organization isn't connected to Monday.com yet. Connecting opens Monday in a " +
      "new tab; come back here when it's done and setup continues automatically.",
    "projectSettings.monday.waitingForMonday": "Waiting for Monday…",
    "projectSettings.monday.scanStep1Label": "Reading this project and your Monday boards",
    "projectSettings.monday.scanStep2Label": "Matching progress metrics to board columns",
    "projectSettings.monday.boardCaption": "Board",
    "projectSettings.monday.loadingBoards": "Loading boards…",
    "projectSettings.monday.boardListFailed":
      "Couldn't list boards — an org maintainer can change the board later.",
    "projectSettings.monday.pickBoardPlaceholder": "Pick a board",
    "projectSettings.monday.boardItemsLabel": "Board items",
    "projectSettings.monday.granularityProjectLabel": "One item for the project, with a subitem per file",
    "projectSettings.monday.granularityFileLabel": "One item per file",
    "projectSettings.monday.someColumnsSkipped": "Some columns were skipped",
    "projectSettings.monday.columnPickerOnBoard": "On your board",
    "projectSettings.monday.columnInfo.completion_pct": "How much of the project or file is translated, as a percentage.",
    "projectSettings.monday.columnInfo.validated_pct": "How much is translated and validated by enough reviewers, as a percentage.",
    "projectSettings.monday.columnInfo.has_audio_pct": "How many lines have a recording, as a percentage.",
    "projectSettings.monday.columnInfo.audio_validated_pct": "How many lines have a validated recording, as a percentage.",
    "projectSettings.monday.columnInfo.status_auto": "Not started, In progress or Complete, worked out from the translation progress.",
    "projectSettings.monday.columnInfo.deadline":
      "The project deadline. Empty when the project has none.",
    "projectSettings.monday.columnInfo.last_activity": "The date someone last worked on the project.",
    "projectSettings.monday.columnInfo.translators": "The names of the people who can translate in the project.",
    "projectSettings.monday.columnInfo.filled_count": "How many lines are translated.",
    "projectSettings.monday.columnInfo.validated_count": "How many lines are translated and validated.",
    "projectSettings.monday.columnInfo.total_count": "How many lines there are to translate.",
    "projectSettings.monday.columnInfo.project_link": "A link that opens the project in Aquilla. On a row per file, it opens that file.",
    "projectSettings.monday.columnInfo.schedule_status":
      "On track, Due soon, Overdue or Behind plan, from the project deadline and the plan's target " +
      "dates.",
    "projectSettings.monday.columnInfo.books_done": "How many books (or files) are marked Done on the plan, like \"12 of 27\".",
    "projectSettings.monday.columnInfo.next_target_date": "The nearest target date on the plan that isn't done or past yet.",
    "projectSettings.monday.columnInfo.days_since_activity": "How many days since anyone last worked on the project.",
    "projectSettings.monday.columnInfo.project_manager": "The project manager's name.",
    "projectSettings.monday.columnInfo.languages": "The languages the project translates into.",
    "projectSettings.monday.columnInfo.active_contributors_30d": "How many different people worked on the project in the last 30 days.",
    "projectSettings.monday.columnInfo.books_in_progress": "The books (or files) that have been started and aren't marked Done.",
    "projectSettings.monday.columnInfo.recorded_minutes": "Minutes of recorded audio in the project.",
    "projectSettings.monday.columnInfo.external_id": "Aquilla's own ID for each item. Needed so a later setup finds and reuses the items Aquilla made.",
    "projectSettings.monday.reviewRowsCaption": "What gets pushed — change any row before applying",
    "projectSettings.monday.applyingStatus": "Linking the board and pushing your progress…",
    "projectSettings.monday.progressPushesAutomatically": "Progress pushes automatically as translators work.",
    "projectSettings.monday.viewBoardLink": "View board on Monday",
    "projectSettings.monday.connectButton": "Connect Monday.com",
    "projectSettings.monday.applyAndPushButton": "Apply and push",
    "projectSettings.monday.wizardIntroLine":
      "Aquilla picks a board and suggests what to show. Nothing changes in Monday until you confirm.",
    "projectSettings.monday.wizardStepOf": "Step {step} of {total}",
    "projectSettings.monday.wizardBoardTitle": "Which board?",
    "projectSettings.monday.wizardColumnsTitle": "What should your board show?",
    "projectSettings.monday.wizardConfirmTitle": "Ready to connect",
    "projectSettings.monday.wizardAdvancedShow": "Advanced: match columns myself",
    "projectSettings.monday.wizardAdvancedHide": "Hide advanced",
    "projectSettings.monday.wizardConfirmAdds": plural({
      one: "Aquilla will add {count} column to your Monday board and keep one row for this project, with a subitem for each file, up to date in an “Aquilla projects” group.",
      other: "Aquilla will add {count} columns to your Monday board and keep one row for this project, with a subitem for each file, up to date in an “Aquilla projects” group.",
    }, "count"),
    "projectSettings.monday.wizardConfirmAddsPerFile": plural({
      one: "Aquilla will add {count} column to your Monday board and keep one row per file up to date in an “Aquilla projects” group.",
      other: "Aquilla will add {count} columns to your Monday board and keep one row per file up to date in an “Aquilla projects” group.",
    }, "count"),
    "projectSettings.monday.wizardConfirmNoAdds": "Aquilla will keep one row for this project, with a subitem for each file, up to date on {board}, in an “Aquilla projects” group.",
    "projectSettings.monday.wizardConfirmNoAddsPerFile": "Aquilla will keep one row per file up to date on {board}, in an “Aquilla projects” group.",
    "projectSettings.monday.wizardAddAndConnectButton": "Add columns and connect",
    // AQU-2087: step 1's other choice, a clean board made by Aquilla.
    "projectSettings.monday.newBoardOption": "Make a new board for me",
    "projectSettings.monday.newBoardHelp":
      "A clean board with only the columns you pick next, in one “Aquilla projects” group, and no sample rows.",
    "projectSettings.monday.newBoardNameLabel": "Board name",
    "projectSettings.monday.newBoardDefaultName": "Aquilla progress",
    "projectSettings.monday.existingBoardOption": "A board you already have",
    "projectSettings.monday.noBoardsYet": "This Monday account has no boards yet, so Aquilla will make one.",
    "projectSettings.monday.wizardConfirmNewBoard": plural({
      one: "Aquilla will make a board called “{board}” with {count} column, and keep one row for this project up to date in an “Aquilla projects” group.",
      other: "Aquilla will make a board called “{board}” with {count} columns, and keep one row for this project up to date in an “Aquilla projects” group.",
    }, "count"),
    "projectSettings.monday.wizardConfirmNewBoardPerFile": plural({
      one: "Aquilla will make a board called “{board}” with {count} column, and keep one row per file up to date in an “Aquilla projects” group.",
      other: "Aquilla will make a board called “{board}” with {count} columns, and keep one row per file up to date in an “Aquilla projects” group.",
    }, "count"),
    "projectSettings.monday.wizardMakeBoardButton": "Make board and connect",
    "projectSettings.monday.wizardMakingBoard": "Making your board in Monday…",
    "projectSettings.monday.wizardNewBoardFailed": "Couldn't make the board: {reason}. Nothing was connected yet.",
    "projectSettings.monday.wizardAddingColumns": "Adding columns to your board…",
    "projectSettings.monday.wizardAddColumnsFailed": "Couldn't add the columns: {reason}. Nothing was connected yet.",
    "projectSettings.monday.wizardSomeColumnsNotAdded":
      "Monday didn't add: {columns} ({reason}). Everything else is connected; you can add them later from this page.",
    "projectSettings.monday.chooser.intro":
      "Tick what you want on your Monday board. We'll use columns you already have and add any that are missing.",
    "projectSettings.monday.chooser.groupSchedule": "Schedule",
    "projectSettings.monday.chooser.groupTeam": "Team and activity",
    "projectSettings.monday.chooser.newColumn": "New column",
    "projectSettings.monday.chooser.alwaysIncluded": "Always included, so Aquilla can find this project's row again.",
    "projectSettings.monday.chooser.namesVisible": "Everyone who can see {board} on Monday will see these names.",
    "projectSettings.monday.chooser.summaryAdds": plural({
      one: "Adds {count} new column to {board} and uses {uses} already there.",
      other: "Adds {count} new columns to {board} and uses {uses} already there.",
    }, "count"),
    "projectSettings.monday.chooser.summaryNoAdds": plural({
      one: "Uses {count} column already on {board}; nothing new is added.",
      other: "Uses {count} columns already on {board}; nothing new is added.",
    }, "count"),
    "projectSettings.monday.addColumnsButton": "Add columns",
    "projectSettings.monday.addColumnsDialogTitle": "Add columns to your board",
    "projectSettings.monday.addColumnsConfirm": plural({
      one: "Add {count} column",
      other: "Add {count} columns",
    }, "count"),

    // ── Airtable integration (AQU-804) — Monday's screens for a table ──
    "projectSettings.airtable.tableSyncLabel": "Table sync",
    "projectSettings.airtable.loadingIntegration": "Loading Airtable integration…",
    "projectSettings.airtable.connectionCheckFailed": "Could not check the Airtable connection. Try again.",
    "projectSettings.airtable.orgNotConnected": "Your organization hasn't connected Airtable yet.",
    "projectSettings.airtable.noTableLinkedReadOnly":
      "No Airtable table is linked to this project. Maintainers can set one up here.",
    "projectSettings.airtable.linkTablePrompt":
      "Link an Airtable table to push this project's translation progress automatically, for the whole project and for each file.",
    "projectSettings.airtable.setupWithAiBlurb":
      "Picks the table, maps your progress figures to its fields, and shows you the plan before anything is written.",
    "projectSettings.airtable.syncOnBadge": "Sync on",
    "projectSettings.airtable.pushedNotice": plural({
      one: "Pushed to Airtable ({count} record).",
      other: "Pushed to Airtable ({count} records).",
    }, "count"),
    "projectSettings.airtable.syncFailedNotice": "Sync failed: {reason}",
    "projectSettings.airtable.addFieldsButton": "Add fields",
    "projectSettings.airtable.addFieldsDialogTitle": "Add fields to your table",
    "projectSettings.airtable.addFieldsConfirm": plural({
      one: "Add {count} field",
      other: "Add {count} fields",
    }, "count"),
    "projectSettings.airtable.removeTableLinkTitle": "Remove table link?",
    "projectSettings.airtable.removeTableLinkDescription":
      "Progress will stop pushing to {table}. The table and its records are left untouched in Airtable.",
    "projectSettings.airtable.removeTableLinkAriaLabel": "Remove table link",
    "projectSettings.airtable.tableChangesIntro":
      "New in your Airtable table since it was linked. Map a field to fill it from Aquilla (then pick what it shows and save the mapping), or mark it not needed.",
    "projectSettings.airtable.tableChangesReadOnly": "Aquilla can't fill this kind of field.",
    "projectSettings.airtable.structureStaleWarning": "The table's fields changed — review the mapping below.",
    "projectSettings.airtable.linkedTablePrefix": "Linked table:",
    "projectSettings.airtable.openTable": "Open table in Airtable",
    "projectSettings.airtable.syncNowPausedTooltip": "Sync is off. Turn it on to push progress to Airtable.",
    "projectSettings.airtable.fieldMappingLabel": "Field mapping",
    "projectSettings.airtable.loadingTableFields": "Loading the table's fields…",
    "projectSettings.airtable.reconfigurePlaceholder":
      "Describe what to change — e.g. “track validated % instead of completion, one record per episode”",
    "projectSettings.airtable.fieldHeader": "Airtable field",
    "projectSettings.airtable.pickFieldPlaceholder": "Pick a field",
    "projectSettings.airtable.noFieldsMapped": "No fields mapped.",
    "projectSettings.airtable.recordsLine.project": "One record for the whole project.",
    "projectSettings.airtable.recordsLine.file": "One record per file.",
    "projectSettings.airtable.recordsLine.projectAndFiles": "One record for the project and one per file.",
    "projectSettings.airtable.granularity.project": "One record for the whole project",
    "projectSettings.airtable.granularity.file": "One record per file (episode)",
    "projectSettings.airtable.granularity.projectAndFiles": "One record for the project and one per file",
    "projectSettings.airtable.recordsLabel": "Table records",
    "projectSettings.airtable.wizardTitle": "Set up Airtable with AI",
    "projectSettings.airtable.wizardIntroLine":
      "Aquilla picks a table and suggests what to show. Nothing changes in Airtable until you confirm.",
    "projectSettings.airtable.connectGateDescription":
      "Your organization isn't connected to Airtable yet. Paste a personal access token to connect it; setup continues right after.",
    "projectSettings.airtable.scanButton": "Scan and propose",
    "projectSettings.airtable.connectAndScanButton": "Connect and scan",
    "projectSettings.airtable.scanStep1Label": "Reading this project and your Airtable tables",
    "projectSettings.airtable.scanStep2Label": "Matching progress figures to the table's fields",
    "projectSettings.airtable.wizardTableTitle": "Which table?",
    "projectSettings.airtable.wizardColumnsTitle": "What should your table show?",
    "projectSettings.airtable.tableInBase": "In the {base} base",
    "projectSettings.airtable.loadingBases": "Loading bases…",
    "projectSettings.airtable.loadingTables": "Loading tables…",
    "projectSettings.airtable.tableListFailed":
      "Couldn't list the tables — an org maintainer can change the table later.",
    "projectSettings.airtable.baseSelectAriaLabel": "Airtable base",
    "projectSettings.airtable.tableSelectAriaLabel": "Airtable table",
    "projectSettings.airtable.pickBasePlaceholder": "Pick a base",
    "projectSettings.airtable.pickTablePlaceholder": "Pick a table",
    "projectSettings.airtable.someFieldsSkipped": "Some fields were skipped",
    "projectSettings.airtable.wizardAdvancedShow": "Advanced: match fields myself",
    "projectSettings.airtable.wizardConfirmAdds": plural({
      one: "Aquilla will add {count} field to {table}.",
      other: "Aquilla will add {count} fields to {table}.",
    }, "count"),
    "projectSettings.airtable.wizardConfirmNoAdds": "Aquilla will use the fields already in {table}.",
    "projectSettings.airtable.wizardConfirmRecords.project": "It keeps one record for this project up to date there.",
    "projectSettings.airtable.wizardConfirmRecords.file": "It keeps one record per file up to date there.",
    "projectSettings.airtable.wizardConfirmRecords.projectAndFiles":
      "It keeps one record for this project and one per file up to date there.",
    "projectSettings.airtable.wizardAddAndConnectButton": "Add fields and connect",
    "projectSettings.airtable.wizardAddingFields": "Adding fields to your table…",
    "projectSettings.airtable.wizardAddFieldsFailed": "Couldn't add the fields: {reason}. Nothing was connected yet.",
    "projectSettings.airtable.wizardSomeFieldsNotAdded":
      "Airtable didn't add: {columns} ({reason}). Everything else is connected; you can add them later from this page.",
    "projectSettings.airtable.applyingStatus": "Linking the table and pushing your progress…",
    "projectSettings.airtable.wizardDoneTitle": "Airtable is set up",
    "projectSettings.airtable.wizardDoneNeedsAttentionTitle": "Table linked — sync needs attention",
    "projectSettings.airtable.wizardDoneLine": "This project now syncs to {table}.",
    "projectSettings.airtable.pushedRecords": plural({
      one: "Pushed {count} record.",
      other: "Pushed {count} records.",
    }, "count"),
    "projectSettings.airtable.firstPushFailed": "Linked, but the first push failed: {reason} You can retry with Sync now.",
    "projectSettings.airtable.wizardLinkWarningsTitle": "The table is linked, but some fields were left out:",
    "projectSettings.airtable.chooser.intro":
      "Tick what you want in your Airtable table. We'll use fields you already have and add any that are missing.",
    "projectSettings.airtable.chooser.inTable": "In your table",
    "projectSettings.airtable.chooser.newField": "New field",
    "projectSettings.airtable.chooser.alwaysIncluded": "Always included, so Aquilla can find its records again.",
    "projectSettings.airtable.chooser.summaryAdds": plural({
      one: "Adds {count} new field to {board} and uses {uses} already there.",
      other: "Adds {count} new fields to {board} and uses {uses} already there.",
    }, "count"),
    "projectSettings.airtable.chooser.summaryNoAdds": plural({
      one: "Uses {count} field already in {board}; nothing new is added.",
      other: "Uses {count} fields already in {board}; nothing new is added.",
    }, "count"),
    "projectSettings.airtable.chooser.namesVisible": "Everyone who can see {board} in Airtable will see these names.",
    "projectSettings.airtable.orgNextLinkProjectsDescription":
      "Your organization is connected. Choose a project to review its recommended table and progress fields.",
    "projectSettings.airtable.orgProjectLinkedTo": "Linked to {table}",
    "projectSettings.airtable.orgProjectLinksFailed": "Couldn't check which projects are linked to Airtable.",
    "projectSettings.airtable.orgProjectTableChanged": "Table changed",

    // ── Terminology source-term matching (AQU-1271) ──
    "projectSettings.termMatching.title": "Prefixes and suffixes",
    "projectSettings.termMatching.description":
      "Letters or syllables that attach to source words. Terminology matching will allow them around a term when the term's \"Allow prefixes and suffixes\" option is on.",
    "projectSettings.termMatching.prefixes": "Prefixes",
    "projectSettings.termMatching.suffixes": "Suffixes",
    "projectSettings.termMatching.maxAffixes": "Max chained per side",
    "projectSettings.termMatching.foldMarksDefault": "Ignore vowel marks and accents by default",
    "projectSettings.termMatching.loadPreset": "Load preset",
    "projectSettings.termMatching.addAffixPlaceholder": "Type and press Enter",
    "projectSettings.termMatching.remove": "Remove {affix}",
    "projectSettings.termMatching.preset.hebrew": "Hebrew",
    "projectSettings.termMatching.preset.arabic": "Arabic",
    "projectSettings.termMatching.preset.swahili": "Swahili",
    "projectSettings.termMatching.preset.turkish": "Turkish",

    // ── AQU-1075: settings copied from the upstream project ──
    "projectSettings.inherit.title": "Settings from {upstream}",
    "projectSettings.inherit.description":
      "This project keeps a copy of what you turn on. When {upstream} saves one of them, the copy updates, and so does the next project in the chain. Detach a field to keep your own.",
    "projectSettings.inherit.linkDescription":
      "Turn on what this project should receive. You can detach any of them later in its settings.",
    "projectSettings.inherit.field.translationBrief": "Translation brief",
    "projectSettings.inherit.field.knowledgeDocs": "Knowledge-base documents",
    "projectSettings.inherit.field.workflowPolicy": "Workflow policy",
    "projectSettings.inherit.field.workflowPolicyDetail":
      "Who may validate, self-validation, autopilot and agent mode, and check penalties.",
    "projectSettings.inherit.field.livingMemory": "Living-memory notes",
    "projectSettings.inherit.field.smartQuotes": "Smart quotes",
    "projectSettings.inherit.field.systemPrompt": "Instructions",
    "projectSettings.inherit.fromUpstream": "from {upstream}",
    "projectSettings.inherit.detach": "Detach",
    // AQU-3025
    "projectSettings.monday.wizardPushedItems": plural({ one: "Pushed {count} item.", other: "Pushed {count} items." }, "count"),
    "projectSettings.monday.wizardPushed": "Pushed this project's progress.",
    "projectSettings.monday.wizardPushFailed": "The first push didn't go through.",
    "projectSettings.monday.wizardLinkedPushFailed": "Linked, but the first push failed: {reason} You can retry with Sync now.",
    "projectSettings.monday.wizardDoneTitle": "Monday.com is set up",
    "projectSettings.monday.wizardIntroTitle": "Set up Monday.com with AI",
    "projectSettings.monday.wizardSyncsToBoard": "This project now syncs to {board}.",
    "projectSettings.monday.wizardSyncs": "This project now syncs to Monday.",
    "projectSettings.monday.wizardScan": "Scan and propose",
    "projectSettings.monday.wizardConnectAndScan": "Connect and scan",
    "projectSettings.monday.syncPushedItems": plural({ one: "Pushed to Monday ({count} item).", other: "Pushed to Monday ({count} items)." }, "count"),
    "projectSettings.monday.syncPushed": "Pushed to Monday.",
    "projectSettings.monday.syncFailed": "Sync failed.",
    "projectSettings.monday.syncFailedReason": "Sync failed: {reason}",
    "projectSettings.monday.saveMapping": "Save mapping",
  },
  context: {
    _context: {
      description:
        "Creating a project and changing its settings — general details, source and " +
        "target language, AI and validation configuration, and sharing. Mostly form " +
        "labels above or beside their control, which have more room than nav or " +
        "button text.",
    },
    keys: {
      "projectSettings.section.elevenLabs": {
        description: "Heading of the ElevenLabs card in project settings' Integrations, where the user connects or disconnects their own ElevenLabs API key. ElevenLabs is a brand name: do not translate it.",
      },
      "projectSettings.elevenLabs.keyLabel": {
        description: "Label beside the ElevenLabs key input (or the connected line with Disconnect) in Integrations. The key is the user's own, kept on this device. ElevenLabs is a brand name.",
      },
      "projectSettings.leave.confirmTitle": {
        description:
          "Title of the confirm dialog a person opens to leave a project themselves "
          + "(AQU-1993), not to remove someone else.",
        placeholders: {
          name: "The project's name — not translated.",
        },
      },
      "projectSettings.leave.leftToast": {
        description: "Success toast after the person left a project.",
        placeholders: {
          name: "The project's name — not translated.",
        },
      },
      "projectSettings.ai.exampleValidationInfoAria": {
        description:
          "Accessible name of the (i) beside 'Cells used as examples' in Project settings; " +
          "the (i) explains the three choices, above all 'Fully validated cells only'.",
      },
      "projectSettings.ai.exampleValidationInfo": {
        description:
          "The explanation the (i) beside 'Cells used as examples' opens. The three quoted names are the " +
          "options of that menu and must match their translations. 'Validation' is a reviewer approving a " +
          "cell's translation; a project can require several before a cell counts as validated.",
      },
      "projectSettings.timeline.lockInfoAria": {
        description:
          "Accessible name of the (i) beside 'Lock the timings against dragging' in Project settings; " +
          "the (i) holds that setting's longer explanation.",
      },
      "projectSettings.timeline.trackEditingInfoAria": {
        description:
          "Accessible name of the (i) beside 'Let maintainers add and edit timeline tracks' in Project " +
          "settings; the (i) holds that setting's longer explanation.",
      },
      "projectSettings.audioMedia.infoAria": {
        description:
          "Accessible name of the (i) beside the 'Audio loading' card's title in Project settings; the (i) " +
          "explains what the card is for and what each of its four choices does.",
      },
      "projectSettings.timeline.filmAndSourcesLabel": {
        description:
          "Label of a checkbox in the project's Timeline settings: whether the media view shows its " +
          "dubbing tools — the Sources menu in its top bar, whose first item is the film (link a video).",
      },
      "projectSettings.timeline.filmAndSourcesInfoAria": {
        description:
          "Screen-reader name of the small (i) button beside that checkbox, which opens the longer " +
          "explanation (projectSettings.timeline.filmAndSourcesInfo).",
      },
      "projectSettings.timeline.filmAndSourcesInfo": {
        description:
          "The explanation behind the (i) beside the film and sources checkbox. 'Sources' is the name " +
          "of a menu in the media view's top bar, and the film is the first item in that menu.",
      },
      "projectSettings.shared.lastEdited": {
        description:
          "Sub-line under the project-name field recording who last changed the " +
          "shared settings and when. Not a sentence — a provenance line, no " +
          "period. Separated by a middle dot.",
        placeholders: {
          name: "Username of the person who last saved the shared settings.",
          date: "Date of that save, already formatted for the viewer's locale.",
        },
      },
      "projectSettings.shared.lastEditedOn": {
        description:
          "The same provenance line as lastEdited, when the app does not know " +
          "who saved the shared settings, only when. Not a sentence, no period.",
        placeholders: {
          date: "Date of that save, already formatted for the viewer's locale.",
        },
      },
      "projectSettings.permission.roleOrHigher": {
        description:
          "Composes a role-floor note, e.g. 'Maintainer or higher' — used inside " +
          "PermissionDeniedAlert's requiredRoleNote and the two shared-settings " +
          "disabled-field tooltips on this page. The role name comes pre-translated " +
          "and pre-resolved via resolveRoleName()/common.role.* — never hardcode a " +
          "role name string here.",
        placeholders: {
          role: "The already-localized role display name (e.g. via resolveRoleName), such as 'Maintainer'.",
        },
      },
      "projectSettings.permission.editSharedSettingsRequiresRole": {
        description:
          "Disabled-field tooltip shown on shared-settings inputs (source/target " +
          "language, etc.) when the active account's role is below the write floor.",
        placeholders: {
          roleFloor: "The rendered projectSettings.permission.roleOrHigher string, e.g. 'Maintainer or higher'.",
        },
      },
      "projectSettings.permission.renameRequiresRole": {
        description:
          "Disabled-field tooltip shown on the project-name input when the active " +
          "account's role is below the rename floor.",
        placeholders: {
          roleFloor: "The rendered projectSettings.permission.roleOrHigher string, e.g. 'Maintainer or higher'.",
        },
      },
      "projectSettings.permission.onlyRoleCanModify": {
        description:
          "Title of the compact per-control permission hint on a locked settings " +
          "field (GitHub-style: 'Only admins can modify'). Names the role class " +
          "that is allowed to edit, not the caller's current role. Short, no period.",
        placeholders: {
          role: "Plural localized role noun, e.g. 'Maintainers', already resolved via resolveRoleName().",
        },
      },
      "projectSettings.permission.viewPrivilegedMembers": {
        description:
          "Next-action control under the per-control lock hint. Opens a modal of " +
          "people who can change the setting (GitHub: 'View admins'). Short, no period.",
        placeholders: {
          role: "Plural localized role noun, e.g. 'Maintainers', already resolved via resolveRoleName().",
        },
      },
      "projectSettings.permission.privilegedDialogEmpty": {
        description:
          "Empty state inside the privileged-members modal when nobody on the " +
          "project holds the write floor.",
        placeholders: {
          role: "Plural localized role noun, e.g. 'Maintainers', already resolved via resolveRoleName().",
        },
      },
      "projectSettings.permission.privilegedDialogError": {
        description:
          "Error state inside the privileged-members modal when the list could " +
          "not be loaded. Short, with a period.",
        placeholders: {
          role: "Plural localized role noun, e.g. 'Maintainers', already resolved via resolveRoleName().",
        },
      },
      "projectSettings.create.destinationRoleHint": {
        description:
          "Help text under the create-dialog destination picker when the caller " +
          "may not create projects in the org the page is showing.",
        placeholders: {
          role: "Singular localized role name, e.g. 'Contributor' or 'Guest'.",
          org: "Organization name, e.g. 'Biblica ETT'.",
        },
      },
      "projectSettings.create.destinationNotAllowedHint": {
        description:
          "Help text under the create-dialog destination picker when the caller may " +
          "not create projects in the page's org and their role there is unknown.",
        placeholders: { org: "Organization name, e.g. 'Biblica ETT'." },
      },
      "projectSettings.create.destinationLoadError": {
        description:
          "Error in the create-project dialog when the list of places the user may " +
          "create a project could not be loaded. Creating is blocked until it loads.",
      },
      "projectSettings.create.createdToast": {
        description: "Success toast after creating a project, naming where it was created.",
        placeholders: {
          name: "The new project's name.",
          destination: "Where it was created: an organization name or the user's personal workspace name.",
        },
      },
      "projectSettings.create.teamsLabel": {
        description: "Field label above the teams multi-select in the create-project dialog.",
      },
      "projectSettings.create.teamsPlaceholder": {
        description: "Placeholder in the teams multi-select trigger when no team is chosen.",
      },
      "projectSettings.create.teamsSearch": {
        description: "Placeholder and accessible name for the search box inside the teams multi-select.",
      },
      "projectSettings.create.teamsEmpty": {
        description: "Shown in the teams multi-select when the search matches no team.",
      },
      "projectSettings.create.teamsRequiredHint": {
        description:
          "Help text under the teams multi-select when the caller may only create projects " +
          "in this organization inside a team they lead.",
      },
      "projectSettings.create.teamsRequiredError": {
        description: "Form error when the caller submits without choosing a required team.",
      },
      "projectSettings.create.trigger": {
        description: "Button that opens the create-project dialog. Short, with a leading + icon.",
      },
      "projectSettings.create.targetLanguagesLabel": {
        description:
          "Field label above the target-language boxes in the create dialog. " +
          "Always 'Language lanes' (AQU-2261), however many boxes are filled — " +
          "each box becomes one language lane.",
      },
      "projectSettings.create.shapeLinkedTargetName": {
        description:
          "Bold name of the linked-target project-shape radio. Inflects with how " +
          "many target-language lanes the user has filled in on this create pass " +
          "('Linked target' vs 'Linked targets'). Count is not shown as a numeral.",
      },
      "projectSettings.create.additionalTargetPlaceholder": {
        description:
          "Placeholder in the second and subsequent target-language boxes of the " +
          "create dialog, where the first box carries the full example placeholder.",
      },
      "projectSettings.create.bulkTargetLanguagesHint": {
        description:
          "Field description above the comma-separated overflow field in the create " +
          "dialog, shown once the per-lane boxes have hit their limit and the plus " +
          "button has been replaced.",
        placeholders: {
          max: "The number of individual target-language boxes the dialog allows before switching to the overflow field.",
        },
      },
      "projectSettings.create.bulkTargetLanguagesPlaceholder": {
        description:
          "Placeholder in the comma-separated target-language overflow field, showing " +
          "the expected comma-delimited shape.",
      },
      "projectSettings.create.bulkTargetLanguagesCount": {
        description:
          "Count of extra target lanes recognised in the comma-separated overflow " +
          "field, shown beneath it as live feedback. Reflects lanes that would " +
          "actually be created, after duplicates and the overall cap are applied.",
        placeholders: {
          count: "How many extra target lanes the overflow field currently contributes; governs the plural form.",
        },
      },
      "projectSettings.create.languageHintAriaLabel": {
        description: "Accessible name of the small (i) button beside a source/target language field. A click opens an explanation in place under the label.",
      },
      "projectSettings.create.shapeSelfContained": {
        description:
          "One of two radio-option descriptions under 'Advanced: project shape'. " +
          "The bold name is a separate translated+styled placeholder so word order " +
          "can move per locale. Inflects 'target'/'targets' from the filled " +
          "target-language count (not shown as a numeral).",
        placeholders: {
          name: "The bold shape name, already translated via projectSettings.create.shapeSelfContainedName and wrapped in <strong> by the caller.",
        },
      },
      "projectSettings.create.shapeLinkedTarget": {
        description:
          "Second project-shape radio-option description; see shapeSelfContained. " +
          "Inflects 'target'/'targets' from the filled target-language count.",
        placeholders: {
          name: "The bold shape name, already translated via projectSettings.create.shapeLinkedTargetName and wrapped in <strong> by the caller.",
        },
      },
      "projectSettings.create.cloneModeName": {
        description:
          "The emphasized mode word in projectSettings.create.cloneIntro — a one-time " +
          "snapshot copy, not a live link.",
      },
      "projectSettings.create.upstreamFilesCount": {
        description:
          "Sentence under the file list in the Create New Project dialog, saying how many of the upstream project's files the new project will bring in.",
        placeholders: {
          count: "How many files are checked (data, a plain integer), e.g. '3'.",
        },
      },
      "projectSettings.create.cloneIntro": {
        description:
          "Explanatory line under the Self Contained shape radio: offers an optional " +
          "one-time clone from an upstream project. The bold mode name is a separate " +
          "translated+styled placeholder so word order can move per locale.",
        placeholders: {
          mode:
            "The bold mode name, already translated via projectSettings.create.cloneModeName " +
            "and wrapped in <strong> by the caller.",
        },
      },
      "projectSettings.create.liveModeName": {
        description:
          "The emphasized mode word in projectSettings.create.liveIntro — a live-linked " +
          "copy that stays connected to the upstream project.",
      },
      "projectSettings.create.liveIntro": {
        description:
          "Explanatory line under the Linked Target shape radio: states that this " +
          "create is a live-linked copy. The bold mode name is a separate translated+styled " +
          "placeholder so word order can move per locale.",
        placeholders: {
          mode:
            "The bold mode name, already translated via projectSettings.create.liveModeName " +
            "and wrapped in <strong> by the caller.",
        },
      },
      "projectSettings.create.linkConsumesSource": {
        description:
          "Radio-option description for 'consumes source' (sibling-translation case) " +
          "in the advanced create flow. Inflects 'a target lane' vs 'target " +
          "lanes' from how many target languages the user has entered.",
        placeholders: {
          name: "The bold option name, already translated via projectSettings.create.linkConsumesSourceName and wrapped in <strong> by the caller.",
        },
      },
      "projectSettings.create.linkConsumesTarget": {
        description: "Radio-option description for 'consumes target' (chain case); see linkConsumesSource.",
        placeholders: {
          name: "The bold option name, already translated via projectSettings.create.linkConsumesTargetName and wrapped in <strong> by the caller.",
        },
      },
      "projectSettings.create.validationLinkConsumesRequired": {
        description:
          "Inline validation error when Advanced linking is active (linked-target, or " +
          "self-contained with an upstream picked) but the user has not chosen " +
          "whether to consume the upstream source or one of its targets.",
      },
      "projectSettings.create.extraLanguagesRemoveAriaLabel": {
        description: "Accessible name of the small x button on a chip removing one extra target language from the create-dialog's list.",
        placeholders: {
          lang: "The language tag being removed, exactly as the user entered it (data, not translated).",
        },
      },
      "projectSettings.create.extraLanguagesTooLongError": {
        description: "Inline validation error when a typed extra-language tag exceeds the character cap.",
        placeholders: {
          max: "The maximum allowed character count, e.g. '64'.",
        },
      },
      "projectSettings.create.laneRecommendation": {
        description:
          "Recommendation panel shown instead of creating a second project, when the " +
          "user picked the sibling-translation ('its source') link-consumes case: " +
          "offers to add the target language as a lane on the upstream project instead.",
        placeholders: {
          heading: "The bold rhetorical heading, already translated via projectSettings.create.laneRecommendationHeading and wrapped in <strong> by the caller.",
          projectName: "The upstream project's name (data), wrapped in <strong> by the caller — not translated.",
        },
      },
      "projectSettings.create.laneRecommendationAddButton": {
        description: "Button that adds the typed target language as a lane on the named upstream project.",
        placeholders: {
          projectName: "The upstream project's name (data, not translated).",
        },
      },
      "projectSettings.create.laneRecommendationAlreadyDefaultError": {
        description: "Inline error when the typed language matches the upstream project's existing default target language.",
        placeholders: {
          lane: "The language tag the user typed (data, not translated).",
          projectName: "The upstream project's name (data, not translated).",
        },
      },
      "projectSettings.create.laneRecommendationAlreadyLaneError": {
        description: "Inline error when the typed language already exists as a lane on the upstream project.",
        placeholders: {
          lane: "The language tag the user typed (data, not translated).",
          projectName: "The upstream project's name (data, not translated).",
        },
      },
      "projectSettings.create.laneRecommendationSuccess": {
        description: "Success message after a lane was added to the upstream project from this recommendation panel.",
        placeholders: {
          lane: "The language tag that was added (data, not translated).",
          projectName: "The upstream project's name (data, not translated).",
        },
      },
      "projectSettings.create.laneRecommendationForbiddenError": {
        description: "Inline error when the caller lacks maintainer access on the upstream project to add a lane.",
        placeholders: {
          projectName: "The upstream project's name (data, not translated).",
        },
      },
      "projectSettings.share.lockedHintCreator": {
        description: "Tooltip on a locked role row for the project's creator, whose role can't be changed here.",
      },
      "projectSettings.share.openLinkConnector": {
        description: "Short connector text on an active-invite-link row shown instead of the recipient's email, when the link has no email restriction (anyone can redeem it).",
      },
      "projectSettings.searchAriaLabel": {
        description: "Accessible name of the settings search input, which filters section cards by label/keyword as the user types.",
      },
      "projectSettings.info.lastEditedBy": {
        description: "Small note under the Project Name field showing who last saved shared settings and when.",
        placeholders: {
          username: "The editor's username (data, not translated).",
          date: "The already-formatted edit date (via formatDate), e.g. 'Aug 12, 2026'.",
        },
      },
      "projectSettings.ai.instructionsHelp": {
        description:
          "Help text under the AI Instructions textarea, naming the two literal " +
          "placeholder tokens the textarea's own content can use.",
        placeholders: {
          sourceVar: "The literal, untranslated code snippet '{sourceLanguage}', styled as inline code by the caller — insert exactly as given.",
          targetVar: "The literal, untranslated code snippet '{targetLanguage}', styled as inline code by the caller — insert exactly as given.",
        },
      },
      "projectSettings.ai.topKDescription": {
        description: "Help text under the 'Examples retrieved (top_k)' input.",
        placeholders: {
          defaultCount: "The default example count as a plain number (data), e.g. '5'.",
        },
      },
      "projectSettings.ai.completionBatchSizeDescription": {
        description: "Help text under the 'AI completions batch size' input.",
        placeholders: {
          defaultSize: "The default batch size as a plain number (data), e.g. '20'.",
        },
      },
      "projectSettings.ai.validationBatchSizeHelp": {
        description: "Help text under the 'Batch validation size' input.",
        placeholders: {
          zeroNote: "The rendered projectSettings.ai.validationBatchSizeZeroNote string, styled bold by the caller — insert exactly as given.",
        },
      },
      "projectSettings.draftContext.precedingCellsDescription": {
        description: "Help text under the 'Preceding committed-target cells' input.",
        placeholders: {
          defaultCount: "The default cell count as a plain number (data), e.g. '2'.",
        },
      },
      "projectSettings.advancedLlm.customEndpointStatus": {
        description: "Collapsed-state status text on the Advanced LLM settings summary row, shown when a custom endpoint is configured.",
        placeholders: {
          endpoint: "The configured endpoint URL (data), or the projectSettings.advancedLlm.notSet fallback text if empty.",
        },
      },
      "projectSettings.advancedLlm.providerFrontier": {
        description: "Radio-option description for the Aquilla (recommended, default) completion provider.",
        placeholders: {
          name: "The bold provider name, already translated via projectSettings.advancedLlm.providerFrontierName and wrapped in <strong> by the caller.",
        },
      },
      "projectSettings.advancedLlm.providerCustom": {
        description:
          "Radio-option description for the custom-endpoint completion provider. The " +
          "parenthetical service names (OpenRouter, OpenAI, Groq, Together) are brand " +
          "names and stay as written in every locale.",
        placeholders: {
          name: "The bold provider name, already translated via projectSettings.advancedLlm.providerCustomName and wrapped in <strong> by the caller.",
        },
      },
      "projectSettings.advancedLlm.endpointHelp": {
        description: "Help text under the custom-endpoint URL input, naming the two accepted trailing path forms.",
        placeholders: {
          v1Path: "The literal, untranslated path '/v1', styled as inline code by the caller — insert exactly as given.",
          chatCompletionsPath: "The literal, untranslated path '/chat/completions', styled as inline code by the caller — insert exactly as given.",
        },
      },
      "projectSettings.advancedLlm.connectedStatus": {
        description: "Status line shown after successfully connecting to a custom endpoint, naming how many models it exposed.",
        placeholders: {
          count: "How many models the endpoint returned.",
        },
      },
      "projectSettings.advancedLlm.modelManualHelp": {
        description: "Help text under the manual model-id input, shown when the endpoint returned no model list.",
        placeholders: {
          modelsPath: "The literal, untranslated path '/models', styled as inline code by the caller — insert exactly as given.",
        },
      },
      "projectSettings.advancedLlm.modelOverrideHelp": {
        description: "Help text under the optional model-override input for the Aquilla provider.",
        placeholders: {
          example: "An example OpenRouter model id, e.g. 'anthropic/claude-3.5-sonnet', styled as inline code by the caller — data, not translated.",
        },
      },
      "projectSettings.advancedLlm.temperatureName": {
        description: "The name of the AI temperature setting, without its value: names the slider for screen readers and names an Undo step ('Change: Temperature').",
        maxLength: 30,
      },
      "projectSettings.ai.assistantLanguageName": {
        description: "Short name of the setting for the language the AI assistant answers the team in, as an Undo step names it ('Change: Assistant language').",
        maxLength: 40,
      },
      "projectSettings.advancedLlm.temperatureLabel": {
        description: "Field label for the temperature slider, showing its current value live.",
        placeholders: {
          value: "The current temperature value, e.g. '0.3'.",
        },
      },
      "projectSettings.cellLabel.label": {
        description:
          "Row label for the dropdown in Project settings → Content structure that " +
          "says which role may type a label on a cell (Maintainer or Project Lead). " +
          "A question-like noun phrase, matching 'Who can add and remove cells'.",
      },
      "projectSettings.cellLabel.description": {
        description:
          "Help text under the 'Who can label cells' row. Explains what a cell label " +
          "is (a short note typed on a line), that it is never a voice or a character, " +
          "and that maintainers may label cells unless the setting opens it to project " +
          "leads. Role names as in common.role.*.",
      },
      "projectSettings.sourceText.label": {
        description:
          "Row label for the dropdown in Project settings → Content structure that " +
          "says who may edit source text. A question-like noun phrase, matching " +
          "'Who can add and remove cells'.",
      },
      "projectSettings.sourceText.description": {
        description:
          "Help text under that row. Says the same people may hide a cell and split " +
          "a line at quotation marks, that maintainers and owners always may, and that " +
          "the project follows the organization until it sets its own.",
      },
      "projectSettings.sourceText.optionMaintainer": {
        description: "Dropdown option: only maintainers and owners may edit source text. Also the closed-trigger label.",
      },
      "projectSettings.sourceText.optionProjectLead": {
        description:
          "Dropdown option: a Project Lead on any language lane may edit source text, " +
          "and so may someone who still holds the project role Project Lead. Also the closed-trigger label.",
      },
      "projectSettings.sourceText.optionContributor": {
        description:
          "Dropdown option: a Contributor on any language lane may edit source text, " +
          "and so may someone who still holds the project role Contributor. Also the closed-trigger label.",
      },
      "projectSettings.milestones.label": {
        description:
          "Row label for the dropdown in Project settings → Content structure that " +
          "says which role may set, rename, resize and remove a milestone (Maintainer " +
          "or Project Lead). A question-like noun phrase, matching 'Who can add and " +
          "remove cells'.",
      },
      "projectSettings.milestones.description": {
        description:
          "Help text under the 'Who can set milestones' row. Explains that a milestone " +
          "names a stretch of lines, that maintainers may set and edit them unless the " +
          "setting opens it to project leads, and that changing the setting leaves " +
          "existing milestones untouched. Role names as in common.role.*.",
      },
      "projectSettings.cellEditing.optionNone": {
        description:
          "First option in the 'Who can add and remove cells' dropdown, and the " +
          "value every project starts on. It is not a role — it means nobody at " +
          "all, including the project's owner. Keep the 'default' note: it is " +
          "what tells an admin this list has never been touched. Translate the " +
          "word 'default'; the dash is an em dash separating the two halves.",
      },
      "projectSettings.cellEditing.optionCommenter": {
        description:
          "Role option in the 'Who can add and remove cells' dropdown, naming the " +
          "lowest rank that may be granted the affordance. Translate the role " +
          "name exactly as common.role.commenter is translated — this list must " +
          "read identically to the Members panel. The number in brackets is the " +
          "role's level on the permission ladder: data, never translated.",
      },
      "projectSettings.cellEditing.optionReviewer": {
        description:
          "Role option in the 'Who can add and remove cells' dropdown. Translate " +
          "the role name exactly as common.role.reviewer is translated; the " +
          "bracketed number is the role's ladder level, data, never translated.",
      },
      "projectSettings.cellEditing.optionContributor": {
        description:
          "Role option in the 'Who can add and remove cells' dropdown. Translate " +
          "the role name exactly as common.role.contributor is translated; the " +
          "bracketed number is the role's ladder level, data, never translated.",
      },
      "projectSettings.cellEditing.optionProjectLead": {
        description:
          "Role option in the 'Who can add and remove cells' dropdown. Translate " +
          "the role name exactly as common.role.projectLead is translated; the " +
          "bracketed number is the role's ladder level, data, never translated.",
      },
      "projectSettings.cellEditing.optionMaintainer": {
        description:
          "Role option in the 'Who can add and remove cells' dropdown, and the " +
          "strictest rank the setting can name. Translate the role name exactly " +
          "as common.role.maintainer is translated; the bracketed number is the " +
          "role's ladder level, data, never translated.",
      },
      "projectSettings.harmonization.defaultRoleSuffix": {
        description:
          "Marks a role option in the harmonization minimum-role select as the " +
          "current default.",
        placeholders: {
          role: "The already-localized role display name (via resolveRoleName/common.role.*), e.g. 'Project Lead'.",
        },
      },
      "projectSettings.gitSync.originLabel": {
        description: "Small note on the Git Sync card naming the configured git origin and branch.",
        placeholders: {
          url: "The git clone URL (data, not translated), styled as monospace by the caller.",
          branch: "The git branch name (data, not translated), styled as monospace by the caller.",
        },
      },
      "projectSettings.decay.maxHopsDescription": {
        description: "Help text under the 'Max hops' input on the Health (decay) panel.",
        placeholders: {
          defaultValue: "The default max-hops value as a plain number (data), e.g. '4'.",
        },
      },
      "projectSettings.decay.attentionThresholdDescription": {
        description: "Help text under the 'Attention threshold' input on the Health (decay) panel.",
        placeholders: {
          defaultValue: "The default threshold value as a plain number (data), e.g. '0.4'.",
        },
      },
      "projectSettings.sourceLink.gateLabel": {
        description: "Small badge on the Source link card naming the sync gate for a chain (consumes-target) link.",
        placeholders: {
          value: "The rendered projectSettings.sourceLink.gateValidatedOnly or gateEveryCommit string — insert exactly as given.",
        },
      },
      "projectSettings.sourceLink.laneLabel": {
        description:
          "Small badge naming WHICH of the upstream project's translations a chain " +
          "(consumes-target) link reads — shown beside the corpus and gate badges on " +
          "the confirm step of the linking flow. 'translation' here means one of the " +
          "upstream's target languages, not the act of translating.",
        placeholders: {
          value: "The lane's own name as the upstream project set it (a language name such as 'Quebec French'), inserted as given and never translated.",
        },
      },
      "projectSettings.sourceLink.scopeSomeFiles": {
        description:
          "Small badge on the Source link card saying how many of the upstream project's files this link follows, for a link made with only some of them picked.",
        placeholders: {
          count: "How many of the upstream's files this link follows (data, a plain integer), e.g. '2'.",
          total:
            "How many files the upstream project has in total (data, a plain integer), e.g. '3'. The plural form is chosen from THIS number.",
        },
      },
      "projectSettings.sourceLink.cursorLabel": {
        description: "Small badge on the Source link card naming the link's current sync cursor position, for a live (non-clone) link.",
        placeholders: {
          value: "The cursor position (data, a plain integer), e.g. '42'.",
        },
      },
      "projectSettings.sourceLink.typeToConfirm": {
        description: "Instruction above the detach-confirmation input, naming the exact word the user must type.",
        placeholders: {
          word: "The literal, untranslated confirmation word 'DETACH' the user must type verbatim — styled bold-monospace by the caller. Never translate this word: the input is validated against the exact English literal.",
        },
      },
      "projectSettings.languages.targetLanguagesHintAriaLabel": {
        description:
          "Accessible name of a small (i) icon on Project settings → Languages beside the Target languages heading. " +
          "A click opens the explanation in place under it; a second click closes it.",
      },
      "projectSettings.languages.codeHintAriaLabel": {
        description:
          "Accessible name of a small (i) icon on Project settings → Languages beside a language's Code field, explaining that the code comes from the language. " +
          "A click opens the explanation in place under it; a second click closes it.",
      },
      "projectSettings.languages.deliversHintAriaLabel": {
        description:
          "Accessible name of a small (i) icon on Project settings → Languages beside the Delivers column heading and the add form's Delivers field. " +
          "A click opens the explanation in place under it; a second click closes it.",
      },
      "projectSettings.languages.addNameHintAriaLabel": {
        description:
          "Accessible name of a small (i) icon on Project settings → Languages beside the Name field of the Add a language form. " +
          "A click opens the explanation in place under it; a second click closes it.",
      },
      "projectSettings.languages.archiveHintAriaLabel": {
        description:
          "Accessible name of a small (i) icon on Project settings → Languages inside the confirmation shown before archiving a language. " +
          "A click opens the explanation in place under it; a second click closes it.",
      },
      "projectSettings.languages.archivedHintAriaLabel": {
        description:
          "Accessible name of a small (i) icon on Project settings → Languages beside the collapsed Archived (n) group of archived languages. " +
          "A click opens the explanation in place under it; a second click closes it.",
      },
      "projectSettings.languages.changeSourceAriaLabel": {
        description:
          "Accessible name of the Change button on the source-language line of Project " +
          "settings → Languages. It opens the source's Name, Language and Code fields.",
      },
      "projectSettings.languages.deliversNeedsChoiceAriaLabel": {
        description:
          "Accessible name of the small (i) icon beside a target language's Delivers " +
          "dropdown when nothing is chosen yet. Its tooltip explains why a choice is needed.",
        placeholders: { lane: "The language's display name (data, not translated)." },
      },
      "projectSettings.languages.renameLaneAriaLabel": {
        description:
          "Accessible name of a target language's name in the languages table, which " +
          "opens its Name, Language and Code fields when clicked.",
        placeholders: { lane: "The language's display name (data, not translated)." },
      },
      "projectSettings.languages.rowMenuAriaLabel": {
        description:
          "Accessible name of the ⋯ button at the end of one target language row, which " +
          "opens Rename, Language and code…, and Archive.",
        placeholders: { lane: "The language's display name (data, not translated)." },
      },
      "projectSettings.languages.duplicateBannerTwo": {
        description:
          "Warning above the languages table when two active target languages have the " +
          "same name. Followed by two actions: rename the second one, or archive it.",
        placeholders: { lane: "The shared name (data, not translated)." },
      },
      "projectSettings.languages.duplicateBannerMany": {
        description:
          "Same as projectSettings.languages.duplicateBannerTwo, for three or more active " +
          "target languages with the same name.",
        placeholders: { lane: "The shared name (data, not translated)." },
      },
      "projectSettings.languages.addDuplicateNotice": {
        description:
          "Notice in the Add a language form while the language being added would have " +
          "the same name as an active one. Not an error: adding it is allowed.",
        placeholders: {
          lane: "The existing language's display name, as the switcher shows it (data, not translated).",
        },
      },
      "projectSettings.languages.grantLegend": {
        description:
          "Heading of the checklist inside the Add a language form. Lists the people and teams already on the " +
          "project's other language lanes; none is ticked. Ticking one gives them the new language lane too.",
      },
      "projectSettings.languages.grantHint": {
        description:
          "Explanation under that heading. A new language lane is given to nobody automatically except " +
          "Maintainers and Owners, who see every language lane.",
      },
      "projectSettings.languages.grantSelectAll": {
        description: "Checkbox at the top of that checklist that ticks (or unticks) every person and team in it.",
      },
      "projectSettings.languages.grantPersonLine": {
        description: "Detail line under a person's name in that checklist.",
        placeholders: {
          role: "The role they hold on the other language lanes, already translated (e.g. Contributor).",
          lanes: "Comma-separated names of those language lanes (data, not translated).",
        },
      },
      "projectSettings.languages.grantTeamLine": {
        description: "Detail line under a team's name in that checklist.",
        placeholders: {
          role: "The team's role on this project, already translated (e.g. Contributor).",
          count: "How many people are on the team.",
          lanes: "Comma-separated names of the language lanes the team is on (data, not translated).",
        },
      },
      "projectSettings.languages.grantLoading": {
        description: "Shown in place of that checklist while it loads.",
      },
      "projectSettings.languages.grantNoLanes": {
        description:
          "Fills the language-lane part of a team's detail line in that checklist when the team is attached " +
          "to the project but on no language lane yet (for example a project just created inside the team).",
      },
      "projectSettings.languages.archiveConfirmShort": {
        description:
          "Question under one target language row before it is archived, followed by " +
          "Confirm archive and Cancel. The longer explanation is in a tooltip beside it.",
        placeholders: { lane: "The language's display name (data, not translated)." },
      },
      "projectSettings.languages.laneShownAs": {
        description:
          "Tooltip, and accessible name, of the small (i) icon beside the name of a " +
          "language whose name another language also uses, giving the label it is shown " +
          "under elsewhere in the app — the name plus the suffix that tells the two " +
          "apart. Not a sentence; no period.",
        placeholders: {
          label: "The lane's disambiguated display label, e.g. 'Tshangla · 2' (data, not translated).",
        },
      },
      "projectSettings.languages.lastChange": {
        description:
          "Inside the archive-lane confirmation: when this lane was last translated in, and " +
          "by whom. Tells the project manager whether the lane is dormant or someone is " +
          "working in it right now, because archiving locks the lane's translators out of " +
          "editing. Shown only to people who may archive the lane.",
        placeholders: {
          date: "The already-formatted, locale-aware date of the edit (data) — insert exactly as given, do not reformat or reorder its parts.",
          editor: "The editing member's username (data, never translated).",
        },
      },
      "projectSettings.languages.lastChangeUnknownEditor": {
        description:
          "Same as projectSettings.languages.lastChange, for a lane whose newest edit " +
          "records no editor name (an imported or pre-attribution row). Keep the two " +
          "wordings consistent — only the trailing \"by <name>\" is dropped.",
        placeholders: {
          date: "The already-formatted, locale-aware date of the edit (data) — insert exactly as given, do not reformat or reorder its parts.",
        },
      },
      "projectSettings.languages.deliversAriaLabel": {
        description:
          "Accessible name of the dropdown on one target language row that says what the " +
          "language delivers: Text, Audio, or Text and audio.",
        placeholders: {
          lane: "The language's display name (data, not translated).",
        },
      },
      "projectSettings.languages.archiveLaneAriaLabel": {
        description: "Accessible name of the archive-icon button for one target lane row.",
        placeholders: {
          lane: "The lane's language tag (data, not translated).",
        },
      },
      "projectSettings.languages.restoreLaneAriaLabel": {
        description: "Accessible name of the restore button for one archived target lane row.",
        placeholders: {
          lane: "The lane's language tag (data, not translated).",
        },
      },
      "projectSettings.languages.suggestionsAriaLabel": {
        description:
          "Accessible name of the dropdown list of languages that appears under a " +
          "source/target language field as the user types (AQU-988). Screen-reader " +
          "only — the list itself shows language names, so this just says what the " +
          "list is. The field still accepts any typed text, so avoid wording that " +
          "implies these are the only allowed values.",
        maxLength: 30,
      },
      "projectSettings.localModels.notDownloadedBadge": {
        description: "Badge on a not-yet-downloaded local AI model row, stating its download size.",
        placeholders: {
          size: "The model's download size in megabytes, as a plain number (data), e.g. '140'.",
        },
      },
      "projectSettings.members.filterAriaLabel": {
        description:
          "Accessible name of the access-source filter select on the Members table " +
          "toolbar (All / Project grants / Via organization). The select shows only the " +
          "current choice, not a separate visible label.",
      },
      "projectSettings.monday.orgSettingsLinkText": {
        description:
          "The words 'organization settings', used both as the visible text of a link to " +
          "the org's Monday connection settings and, when the caller lacks a linkable " +
          "org id, as the same words rendered plain (no link) inside " +
          "projectSettings.monday.orgNotConnectedInstructions.",
      },
      "projectSettings.monday.orgNotConnectedInstructions": {
        description:
          "Second line of the read-only 'org not connected' notice shown to a project " +
          "member who cannot manage the Monday integration themselves.",
        placeholders: {
          settingsLink: "The rendered projectSettings.monday.orgSettingsLinkText string — insert exactly as given; the caller wraps it in a link when one is available.",
        },
      },
      "projectSettings.monday.removeBoardLinkDescription": {
        description: "Body text of the confirmation dialog before unlinking the project's Monday board.",
        placeholders: {
          boardName: "The linked board's name (data, not translated), or a generic fallback noun if unknown.",
        },
      },
      "projectSettings.monday.columnPickerOnBoard": {
        description:
          "Small badge beside a column in the picker when that column already exists on the " +
          "user's Monday board (so it can't be ticked to add again).",
      },
      "projectSettings.monday.columnInfo.completion_pct": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.validated_pct": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.has_audio_pct": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.audio_validated_pct": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.status_auto": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.deadline": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.last_activity": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.translators": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.filled_count": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.validated_count": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.total_count": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.project_link": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.schedule_status": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.books_done": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.next_target_date": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.days_since_activity": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.project_manager": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.languages": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.active_contributors_30d": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.books_in_progress": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.recorded_minutes": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.columnInfo.external_id": {
        description: "One-line description, in the Monday.com column picker, of what the column will show on the user's Monday board.",
      },
      "projectSettings.monday.wizardIntroLine": {
        description: "One-sentence description at the start of the Monday.com setup dialog in project settings.",
      },
      "projectSettings.monday.wizardStepOf": {
        description: "Small step counter above the title of each step of the three-step Monday.com setup dialog.",
        placeholders: { step: "The current step number, e.g. 2.", total: "How many steps there are (3)." },
      },
      "projectSettings.monday.wizardBoardTitle": {
        description: "Title of step 1 of the Monday.com setup: choosing which Monday board the project's progress goes to.",
      },
      "projectSettings.monday.wizardColumnsTitle": {
        description:
          "Title of step 2 of the Monday.com setup: a checklist of the columns (progress figures, dates, names) " +
          "Aquilla can show on the user's Monday board.",
      },
      "projectSettings.monday.wizardConfirmTitle": {
        description: "Title of step 3 of the Monday.com setup, a summary before anything is written to Monday.",
      },
      "projectSettings.monday.wizardAdvancedShow": {
        description:
          "Link under the column checklist that reveals per-row controls for sending each figure to a column " +
          "of the user's choosing. For admins who want to pick columns themselves.",
      },
      "projectSettings.monday.wizardAdvancedHide": {
        description: "The same link once the advanced controls are open; hides them again.",
      },
      "projectSettings.monday.wizardConfirmAdds": {
        description: "Summary on the last setup step when new columns will be created on the Monday board.",
        placeholders: { count: "How many columns Aquilla will create." },
      },
      "projectSettings.monday.wizardConfirmAddsPerFile": {
        description: "Same summary when the board gets one row per file of the project instead of one for the whole project.",
        placeholders: { count: "How many columns Aquilla will create." },
      },
      "projectSettings.monday.wizardConfirmNoAdds": {
        description: "Summary on the last setup step when the board already has every chosen column.",
        placeholders: { board: "The Monday board's name (Monday data, not translated)." },
      },
      "projectSettings.monday.wizardConfirmNoAddsPerFile": {
        description: "Same summary when the board gets one row per file of the project.",
        placeholders: { board: "The Monday board's name (Monday data, not translated)." },
      },
      "projectSettings.monday.wizardAddAndConnectButton": {
        description: "Final button of the Monday.com setup when new columns must be created first; then the board is connected.",
      },
      "projectSettings.monday.newBoardOption": {
        description:
          "Choice in step 1 of the Monday.com setup (\"Which board?\"): instead of linking one of the user's Monday " +
          "boards, Aquilla creates a new board for this project's progress.",
      },
      "projectSettings.monday.newBoardHelp": {
        description:
          "Explanation under \"Make a new board for me\": the new board holds only the columns the user ticks in the " +
          "next step, inside one group named \"Aquilla projects\" (keep that name as written), with none of " +
          "Monday's example rows.",
      },
      "projectSettings.monday.newBoardNameLabel": {
        description: "Label of the text field for the new Monday board's name.",
      },
      "projectSettings.monday.newBoardDefaultName": {
        description:
          "The name the new Monday board gets unless the user types another. It becomes the board's real name in " +
          "Monday, so keep it short.",
      },
      "projectSettings.monday.existingBoardOption": {
        description: "Choice in step 1 of the Monday.com setup: link one of the user's existing Monday boards (picked below).",
      },
      "projectSettings.monday.noBoardsYet": {
        description:
          "Note in step 1 of the Monday.com setup when the user's Monday account has no boards at all; the only " +
          "choice left is a new board made by Aquilla.",
      },
      "projectSettings.monday.wizardConfirmNewBoard": {
        description: "Summary on the last setup step when Aquilla will create a new Monday board with the chosen columns.",
        placeholders: {
          board: "The new board's name, as the user typed it (not translated).",
          count: "How many columns the new board gets.",
        },
      },
      "projectSettings.monday.wizardConfirmNewBoardPerFile": {
        description: "Same summary when the new board gets one row per file of the project instead of one for the whole project.",
        placeholders: {
          board: "The new board's name, as the user typed it (not translated).",
          count: "How many columns the new board gets.",
        },
      },
      "projectSettings.monday.wizardMakeBoardButton": {
        description: "Final button of the Monday.com setup when Aquilla first creates a new board; then the board is connected.",
      },
      "projectSettings.monday.wizardMakingBoard": {
        description: "Progress line while Aquilla creates the new board and its columns in the user's Monday account.",
      },
      "projectSettings.monday.wizardNewBoardFailed": {
        description: "Error when Monday did not create the new board; nothing was connected.",
        placeholders: { reason: "The error message, usually Monday's own, shown as received." },
      },
      "projectSettings.monday.wizardAddingColumns": {
        description: "Progress line while Aquilla creates the chosen columns on the user's Monday board.",
      },
      "projectSettings.monday.wizardAddColumnsFailed": {
        description: "Error when creating the columns on Monday failed entirely; the board was not connected.",
        placeholders: { reason: "The error message, usually Monday's own, shown as received." },
      },
      "projectSettings.monday.wizardSomeColumnsNotAdded": {
        description:
          "Warning after setup when Monday refused to create some of the chosen columns; the board is " +
          "connected with the rest, and the missing ones can be added later.",
        placeholders: {
          columns: "Comma-separated titles of the refused columns (Monday data, untranslated).",
          reason: "Monday's own error message, in English, shown as received.",
        },
      },
      "projectSettings.monday.chooser.intro": {
        description:
          "Instruction at the top of the Monday.com column checklist. 'We' is Aquilla. Columns the board lacks " +
          "are created on the user's Monday board.",
      },
      "projectSettings.monday.chooser.groupSchedule": {
        description: "Group heading in the Monday.com column checklist for deadline, status and plan dates.",
      },
      "projectSettings.monday.chooser.groupTeam": {
        description: "Group heading in the Monday.com column checklist for people and recent activity.",
      },
      "projectSettings.monday.orgProjectLinkedTo": {
        description: "Under a project's name in Org settings → Monday.com: the Monday board the project pushes to.",
        placeholders: { board: "The Monday board's name (Monday data, not translated)." },
      },
      "projectSettings.monday.orgProjectLinksLoading": {
        description: "Shown above the project list in Org settings → Monday.com while Aquilla reads which projects have a board.",
      },
      "projectSettings.monday.orgProjectLinksFailed": {
        description: "Shown above the project list in Org settings → Monday.com when reading which projects have a board failed; a Retry button sits beside it.",
      },
      "projectSettings.monday.orgProjectNotLinked": {
        description: "Under a project's name in Org settings → Monday.com when the project has no board yet.",
      },
      "projectSettings.monday.orgProjectSetUp": {
        description: "Button beside an unlinked project in Org settings → Monday.com. Opens the board setup right there, without leaving org settings.",
      },
      "projectSettings.monday.orgProjectManageInSettings": {
        description: "Link beside a linked project in Org settings → Monday.com. Leaves org settings for that project's own settings page, where the mapping and Sync live.",
      },
      "projectSettings.monday.orgProjectViewInSettings": {
        description: "Link beside a project the viewer can't manage, in Org settings → Monday.com. Leaves org settings for that project's settings page.",
      },
      "projectSettings.monday.orgProjectSyncPaused": {
        description: "Small tag beside a linked project in Org settings → Monday.com when its Sync switch is off.",
      },
      "projectSettings.monday.orgProjectBoardChanged": {
        description: "Small tag beside a linked project in Org settings → Monday.com when its board has new columns to review.",
      },
      "projectSettings.monday.orgProjectPushFailed": {
        description: "Small tag beside a linked project in Org settings → Monday.com when its last push to Monday failed.",
      },
      "projectSettings.monday.boardChangesIntro": {
        description: "Amber banner on a linked Monday board listing columns someone added on Monday since the link was saved; each listed column has 'Map it' and 'Not needed' buttons.",
      },
      "projectSettings.monday.loadingBoardColumns": {
        description: "Shown in place of the column mapping on a linked Monday board while Aquilla reads the board's column names.",
      },
      "projectSettings.monday.boardChangesMap": {
        description: "Button beside a new Monday column: adds a row for it to the mapping table below, to fill it from Aquilla.",
      },
      "projectSettings.monday.boardChangesDismiss": {
        description: "Button beside a new Monday column: the column stays on the board, Aquilla stops asking about it.",
      },
      "projectSettings.monday.boardChangesReadOnly": {
        description: "Shown instead of 'Map it' for a new Monday column Aquilla can't write to (a formula, mirror or similar column).",
      },
      "projectSettings.monday.chooser.newColumn": {
        description: "Small tag beside a column in the checklist that isn't on the Monday board yet and would be created.",
      },
      "projectSettings.monday.chooser.alwaysIncluded": {
        description: "Note under the locked 'Aquilla ID' column in the checklist, saying why it can't be unticked.",
      },
      "projectSettings.monday.chooser.namesVisible": {
        description:
          "Security note under the 'Project manager' and 'Translators' columns in the checklist, shown in amber while " +
          "either is ticked: those columns put people's names on the Monday board, and anyone with access to the " +
          "board can read them. Plain and factual, so it reads as a clear caution without alarm.",
        placeholders: { board: "The Monday board's name (Monday data, not translated)." },
      },
      "projectSettings.monday.chooser.summaryAdds": {
        description: "Live summary under the column checklist when some ticked columns will be created.",
        placeholders: {
          count: "How many new columns will be created.",
          board: "The Monday board's name (Monday data, not translated).",
          uses: "How many ticked columns are already on the board (a number).",
        },
      },
      "projectSettings.monday.chooser.summaryNoAdds": {
        description: "Live summary under the column checklist when every ticked column is already on the board.",
        placeholders: {
          count: "How many ticked columns are already on the board.",
          board: "The Monday board's name (Monday data, not translated).",
        },
      },
      "projectSettings.monday.addColumnsButton": {
        description: "Button on a project's linked Monday board settings that opens the column checklist to add more columns.",
      },
      "projectSettings.monday.addColumnsDialogTitle": {
        description: "Title of the dialog for adding more columns to an already linked Monday board.",
      },
      "projectSettings.monday.addColumnsConfirm": {
        description: "Confirm button of that dialog: create the ticked new columns on the Monday board.",
        placeholders: { count: "How many columns will be created." },
      },
      "projectSettings.monday.wizardRecommendation": {
        description: "Summary line in the Monday setup wizard review step: the recommended item granularity and how many progress columns are mapped.",
        placeholders: {
          granularity: "The literal, untranslated word 'file' or 'project' (data) — matches the value stored on the link's itemGranularity setting, not a separately translated enum.",
          mappedCount: "How many progress columns are mapped to project metrics.",
        },
      },
      "projectSettings.monday.wizardLinkWarningsTitle": {
        description:
          "Heading of a warning box on the last step of the Monday setup wizard, above " +
          "a list of server messages (shown in English) about the link that was just " +
          "saved, for example that Monday's change notifications could not be set up.",
      },
      "projectSettings.monday.wizardFindBoardManually": {
        description: "Fallback note in the Monday setup wizard when Monday returned no direct board URL, telling the user to find the board by name.",
        placeholders: {
          name: "The linked board's name (data, not translated), or the board id if no name is known.",
        },
      },
      "projectSettings.monday.oneItemPerLabel": {
        description:
          "Small note under the linked-board status row, naming what one Monday board " +
          "item corresponds to.",
        placeholders: {
          granularity: "The literal, untranslated word 'file' or 'project' (data) — matches the value stored on the link's itemGranularity setting, not a separately translated enum.",
        },
      },
      "projectSettings.monday.oneItemWithSubitemsLabel": {
        description:
          "Small note under the linked-board status row when the project is one Monday " +
          "item and each of its files is a subitem under that item.",
      },
      "projectSettings.monday.fileSubitemsLabel": {
        description:
          "Label of a switch in the Monday.com project settings: when on, each file of the " +
          "project is pushed as a Monday subitem under the project's row.",
      },
      "projectSettings.monday.fileSubitemsDescription": {
        description: "Help text under the “Files as subitems” switch in the Monday.com project settings.",
      },
      "projectSettings.monday.lastPushOk": {
        description:
          "Status sentence under the linked-board row after a successful Monday.com " +
          "progress push; {date} is a hover-dated relative timestamp.",
        placeholders: {
          date: "A DateTooltip element rendering the last push time (data, not translated).",
        },
      },
      "projectSettings.monday.lastPushFailed": {
        description:
          "Status sentence under the linked-board row after the last Monday.com " +
          "progress push failed; a red error line follows it.",
        placeholders: {
          date: "A DateTooltip element rendering the last push time (data, not translated).",
        },
      },
      "projectSettings.monday.notPushedYet": {
        description:
          "Status sentence under the linked-board row when no Monday.com progress " +
          "push has happened yet for this project.",
      },
      "projectSettings.monday.boardSelectAriaLabel": {
        description:
          "Accessible name of the Monday-board picker select, in both the manual link " +
          "flow and the AI setup wizard's board-change control. No separate visible " +
          "label — only a placeholder inside the closed select.",
      },
      "projectSettings.monday.syncNowPausedTooltip": {
        description:
          "Tooltip on the disabled \"Sync now\" button in a project's Monday.com settings " +
          "while the Sync switch beside it is off. \"Sync\" is that switch's label " +
          "(projectSettings.monday.syncToggleLabel).",
      },
      "projectSettings.monday.removeBoardLinkAriaLabel": {
        description: "Accessible name of the icon-only trash button that opens the remove-board-link confirmation.",
      },
      "projectSettings.airtable.pushedNotice": {
        description: "Line under the Sync now button after a push to the project's Airtable table succeeded (AQU-804).",
        placeholders: { count: "How many Airtable records were written, a whole number." },
      },
      "projectSettings.airtable.syncFailedNotice": {
        description: "Line under the Sync now button when a push to Airtable failed.",
        placeholders: { reason: "Airtable's or the server's own reason, in English, shown as given." },
      },
      "projectSettings.airtable.addFieldsConfirm": {
        description: "Confirm button of the 'Add fields to your table' dialog; creates that many new fields in the Airtable table.",
        placeholders: { count: "How many fields will be created, a whole number." },
      },
      "projectSettings.airtable.removeTableLinkDescription": {
        description: "Body of the confirmation before unlinking the project's Airtable table.",
        placeholders: { table: "The linked Airtable table's name (data, not translated)." },
      },
      "projectSettings.airtable.removeTableLinkAriaLabel": {
        description: "Accessible name of the icon-only trash button that opens the remove-table-link confirmation.",
      },
      "projectSettings.airtable.baseSelectAriaLabel": {
        description: "Accessible name of the dropdown that picks an Airtable base (a base holds tables).",
      },
      "projectSettings.airtable.tableSelectAriaLabel": {
        description: "Accessible name of the dropdown that picks a table inside the chosen Airtable base.",
      },
      "projectSettings.airtable.tableInBase": {
        description: "Small line under the chosen Airtable table's name in setup, naming the base it is in.",
        placeholders: { base: "The Airtable base's name (data, not translated)." },
      },
      "projectSettings.airtable.wizardConfirmAdds": {
        description:
          "First sentence of the last setup step: how many new fields Aquilla will create in the Airtable table. " +
          "Followed by one of the projectSettings.airtable.wizardConfirmRecords.* sentences.",
        placeholders: {
          count: "How many fields will be created, a whole number.",
          table: "The Airtable table's name (data, not translated).",
        },
      },
      "projectSettings.airtable.wizardConfirmNoAdds": {
        description:
          "First sentence of the last setup step when no new field is needed. Followed by one of the " +
          "projectSettings.airtable.wizardConfirmRecords.* sentences, which say 'there' meaning this table.",
        placeholders: { table: "The Airtable table's name (data, not translated)." },
      },
      "projectSettings.airtable.wizardAddFieldsFailed": {
        description: "Error in setup when creating the new Airtable fields failed; nothing was linked.",
        placeholders: { reason: "Airtable's or the server's own reason, in English, shown as given." },
      },
      "projectSettings.airtable.wizardSomeFieldsNotAdded": {
        description: "Warning after setup when Airtable refused to create some of the fields; the link itself works.",
        placeholders: {
          columns: "The names of the fields that were not created, comma-separated (data, not translated).",
          reason: "Airtable's reason for the first refusal, in English, shown as given.",
        },
      },
      "projectSettings.airtable.wizardDoneLine": {
        description: "First sentence of the last setup screen once the table is linked.",
        placeholders: { table: "The Airtable table's name (data, not translated)." },
      },
      "projectSettings.airtable.pushedRecords": {
        description: "Line on the last setup screen after the first push into Airtable landed.",
        placeholders: { count: "How many Airtable records were written, a whole number." },
      },
      "projectSettings.airtable.firstPushFailed": {
        description:
          "Warning on the last setup screen when the table was linked but the first push failed. " +
          "'Sync now' is the name of the button that retries (projectSettings.monday.syncNowButton).",
        placeholders: { reason: "Airtable's or the server's own reason, in English, shown as given; it ends with its own full stop." },
      },
      "projectSettings.airtable.chooser.summaryAdds": {
        description:
          "Live line under the field list in Airtable setup: how many new fields will be created in the table " +
          "and how many existing ones are used.",
        placeholders: {
          count: "How many new fields will be created, a whole number.",
          board: "The Airtable TABLE's name (data, not translated). Named 'board' because the list is shared with Monday.com setup.",
          uses: "How many fields already in the table are used, a whole number.",
        },
      },
      "projectSettings.airtable.chooser.summaryNoAdds": {
        description: "Live line under the field list in Airtable setup when nothing new will be created.",
        placeholders: {
          count: "How many fields already in the table are used, a whole number.",
          board: "The Airtable TABLE's name (data, not translated). Named 'board' because the list is shared with Monday.com setup.",
        },
      },
      "projectSettings.airtable.chooser.namesVisible": {
        description:
          "Security note under the 'Project manager' and 'Translators' fields in the Airtable setup's field list, shown " +
          "in amber while either is ticked: those fields put people's names in the Airtable table, and anyone with " +
          "access to the table can read them. Plain and factual, so it reads as a clear caution without alarm. " +
          "Sibling of projectSettings.monday.chooser.namesVisible.",
        placeholders: {
          board: "The Airtable TABLE's name (data, not translated). Named 'board' because the list is shared with Monday.com setup.",
        },
      },
      "projectSettings.airtable.chooser.inTable": {
        description:
          "Small badge beside a field in the Airtable setup list when that field already exists in the " +
          "user's table (it is used as it is, not created again).",
      },
      "projectSettings.airtable.orgProjectLinkedTo": {
        description: "Status line under a project's name in Org settings → Airtable.",
        placeholders: { table: "The linked Airtable table's name (data, not translated)." },
      },
      "projectSettings.monday.removeMappingRowAriaLabel": {
        description: "Accessible name of the icon-only trash button that deletes one column-mapping row.",
      },
      "projectSettings.gitSync.autoSyncIntervalAriaLabel": {
        description:
          "Accessible name of the numeric minutes input beside the auto-sync toggle — " +
          "no separate visible label, just the enable switch, this input, and a trailing 'min' unit.",
      },
      "projectSettings.members.removeDirectAccessDescription": {
        description:
          "Body of the confirm dialog opened by Remove direct access on a project " +
          "Members row. Confirming deletes only that person's direct project " +
          "membership. Access they still have through the organization, a team, or " +
          "as the project creator stays. This dialog does not revoke those paths.",
        placeholders: {
          username: "The member's username — not translated.",
          role: "The direct membership's role name, already localized (for example 'Project Lead').",
        },
      },
      "projectSettings.members.actionsForRow": {
        description:
          "Accessible name of the icon-only row-actions button in the last column " +
          "of the project Members table, naming which member's row it opens.",
        placeholders: {
          username: "The row's member username (data, not translated).",
        },
      },
      "projectSettings.members.roleChangeNeedsRole": {
        description:
          "Shown on the project Members table when the VIEWER's own role is below the " +
          "floor for managing membership: as a disabled row-menu note in place of " +
          "'Change role', and as the tooltip on the disabled 'Add a member' button. " +
          "States the required role rather than leaving the control silently missing.",
        placeholders: {
          role: "The localized name of the required role (today 'Project Lead'), resolved from the role ladder — insert exactly as given.",
        },
      },
      "projectSettings.members.roleChangeOutranked": {
        description:
          "Disabled note in a project Members row menu, shown in place of 'Change role' " +
          "when the viewer may manage membership in general but not THIS member, whose " +
          "current role is at or above the viewer's own.",
      },
      "projectSettings.members.emptyTable": {
        description: "Shown in the empty project members table.",
      },
      "projectSettings.members.emptyFilter": {
        description: "Shown in the project members table when the chosen filter leaves nobody.",
      },
      "projectSettings.create.upstreamProjectSearchAriaLabel": {
        description:
          "Accessible name of the search box inside the Create New Project dialog's " +
          "\"Upstream project\" picker (AQU-1518). Screen-reader-only — never rendered " +
          "as visible text; the visible hint is upstreamProjectSearchPlaceholder. " +
          "\"Projects\" here means Aquilla translation projects, the same sense as " +
          "projectSettings.create.upstreamProjectLabel.",
      },
      "projectSettings.linkSource.pickerSearchAriaLabel": {
        description:
          "Accessible name of the search box inside the \"Link to a source project\" " +
          "picker in Project Settings → Source & sync (AQU-1525). Screen-reader-only — " +
          "never rendered as visible text; the visible hint is " +
          "projectSettings.linkSource.pickerSearchPlaceholder. \"Projects\" here means " +
          "Aquilla translation projects, the same sense as " +
          "projectSettings.linkSource.pickerLabel.",
      },
      // AQU-1526 — the confirm step between picking an upstream and linking it.
      "projectSettings.linkSource.previewTitle": {
        description:
          "Heading of the confirm step in Project Settings \u2192 Source & sync, shown after " +
          "an upstream project has been picked and before anything is linked. A " +
          "question, because the step can still be cancelled.",
        placeholders: {
          upstream: "The display name of the upstream project about to be linked, as the user named it \u2014 never translated.",
        },
      },
      "projectSettings.linkSource.previewCount": {
        description:
          "The confirm step's headline fact: how many source files the link will " +
          "mirror into this project. Shown only when the upstream has at least one " +
          "file (an upstream with none gets previewEmptyUpstream instead, never " +
          "\"0 source files\"). \"Source files\" are the upstream's own source-side " +
          "files, not file uploads.",
        placeholders: {
          count: "How many upstream source files will be added; governs the plural form.",
        },
      },
      "projectSettings.linkSource.previewEmptyUpstream": {
        description:
          "Replaces the file count in the confirm step when the chosen upstream has " +
          "no source files yet. Reassuring, not a refusal: the link is still " +
          "allowed, and files appear here as the upstream gains them.",
      },
      "projectSettings.linkSource.previewLoading": {
        description:
          "Transient line in the confirm step while the upstream's file list is being " +
          "read, before the count and any same-name warning can be shown.",
      },
      "projectSettings.linkSource.previewLoadError": {
        description:
          "Shown in the confirm step when the upstream's file list could not be read, " +
          "so the step cannot say what the link would add. Deliberately distinct from " +
          "previewEmptyUpstream \u2014 \"we don't know\" is not \"nothing is coming\" \u2014 and it " +
          "states that nothing has been linked, because the user is mid-action.",
      },
      "projectSettings.linkSource.previewRetryButton": {
        description:
          "Retry button with two homes in the link flow. Beside previewLoadError it " +
          "re-reads the upstream's file list; beside seedFailedMessage it re-runs the " +
          "sync that brings the linked project's files in. In both it repeats the " +
          "step that just failed — never a page reload, and never the link itself.",
      },
      "projectSettings.linkSource.seedFailedMessage": {
        description:
          "Shown after a link was saved but the first sync that copies the source " +
          "project's files in failed. Appears in the Import dialog, on the settings " +
          "card and as a banner on the project page, next to a \"Try again\" button. " +
          "Three facts in order: the link exists, the files are missing, retrying is " +
          "the fix. Plain language — no error code and no technical cause.",
      },
      "projectSettings.linkSource.seedRetryFailedNote": {
        description:
          "Added under seedFailedMessage when the user pressed \"Try again\" and that " +
          "failed as well. \"Them\" is the source project's files from the sentence " +
          "above. Reassures that the link itself was not lost and the retry is still " +
          "there.",
      },
      "projectSettings.linkSource.seedRetryingButton": {
        description:
          "Label of the \"Try again\" button beside seedFailedMessage while its retry " +
          "is running; the button is disabled meanwhile.",
      },
      "projectSettings.sourceLink.joinButton": {
        description:
          "Button on the Source link card (live link to the source project's source, " +
          "Project Lead or higher). Opens a dialog to join a second copy of a file, " +
          "which the link brought in, into the project's own file.",
      },
      "projectSettings.sourceLink.joinTitle": { description: "Title of the join dialog." },
      "projectSettings.sourceLink.joinDescription": {
        description:
          "What joining does: the project's own file takes the source project's text and " +
          "keeps its translations and validations; the copy is moved to Recently deleted " +
          "(the app's name for the bin of deleted files).",
      },
      "projectSettings.sourceLink.joinLoading": { description: "While the dialog reads the list of copies." },
      "projectSettings.sourceLink.joinLoadFailed": { description: "The list of copies could not be read." },
      "projectSettings.sourceLink.joinNoCopies": {
        description: "The project holds no copy of a source project file that could be joined.",
      },
      "projectSettings.sourceLink.joinCopyLabel": {
        description: "Accessible name of the picker of copies the link brought in.",
      },
      "projectSettings.sourceLink.joinTargetLabel": {
        description: "Accessible name of the picker of the project's own files the copy joins into.",
      },
      "projectSettings.sourceLink.joinCopyTranslated": {
        description:
          "Refusal: the copy has translations made on it, so it cannot be joined (joining " +
          "removes the copy).",
        placeholders: { name: "The copy's file name \u2014 never translated." },
      },
      "projectSettings.sourceLink.joinNoMatch": {
        description:
          "Refusal in the join dialog when fewer than half of the lines are identical: the " +
          "two files are not the same text, so the copy cannot be joined into this file.",
        placeholders: {
          same: "How many lines are identical in both files.",
          count: "How many lines the longer of the two files has; governs the plural form.",
        },
      },
      "projectSettings.sourceLink.joinConfirm": { description: "Confirm button of the join dialog." },
      "projectSettings.sourceLink.joinJoining": { description: "Confirm button while the join runs." },
      "projectSettings.sourceLink.joinIncomplete": {
        description: "The join was recorded but the sync has not finished it yet (a big file).",
      },
      "projectSettings.sourceLink.joinNoConnection": {
        description:
          "Join pressed while the request could not reach the server (no connection). " +
          "Nothing was joined and nothing is retried later: the person presses Join again.",
      },
      "projectSettings.sourceLink.chooseFilesButton": {
        description:
          "Button on the Source link card (Project Settings) that opens a list of the " +
          "upstream project's files, to add more of them to this project's link. A " +
          "verb phrase: 'choose' as in pick.",
      },
      "projectSettings.sourceLink.chooseFilesTitle": {
        description:
          "Title of the dialog listing the upstream project's files with checkboxes. " +
          "Files already linked are checked and cannot be unchecked; the rest can be " +
          "checked to add them.",
      },
      "projectSettings.sourceLink.chooseFilesLinkedBadge": {
        description:
          "Small label beside a file in that list that this project already receives " +
          "from the upstream, explaining why its checkbox is checked and locked.",
      },
      "projectSettings.sourceLink.chooseFilesAddButton": {
        description:
          "The dialog's confirm button: brings the checked files into this project. " +
          "The sentence above it states how many.",
      },
      // AQU-1562: the confirm step shown before a link's file choice changes.
      // Each heading introduces a bulleted list of file names; the body beneath
      // it is the promise made about exactly those files. Headings and bodies
      // are paired, so a translator should read each pair together.
      "projectSettings.sourceLink.chooseFilesStopHeading": {
        description:
          "Heading over the list of files that will STOP being followed, in the confirm " +
          "step of \"Choose files\" (Project Settings → Source link). Ends in a colon: the " +
          "file names follow immediately beneath it. The number is never printed — it only " +
          "chooses the form, so a language with more plural categories needs each of them.",
      },
      "projectSettings.sourceLink.chooseFilesStopBody": {
        description:
          "Under the stop list: what stopping does to those files. The reassurance is the " +
          "point — before this existed, the only ways to stop following a file were to " +
          "delete it (losing its translations) or to detach the whole project. Say plainly " +
          "that the file stays with everything on it and only stops receiving changes.",
      },
      "projectSettings.sourceLink.chooseFilesStopOthersNote": {
        description:
          "One more sentence under the stop list: the link's OTHER files are unaffected. " +
          "Stopping is per file, and a lead stopping one book needs to know the rest keeps " +
          "arriving.",
      },
      "projectSettings.sourceLink.chooseFilesStopWholeProjectWarning": {
        description:
          "Warning in the same confirm, shown only when the link currently follows the whole " +
          "source project. Stopping one file turns it into a fixed list of the rest, so files " +
          "the source project adds later stop arriving on their own — a consequence nobody " +
          "asked for, hence stating it before it happens. \"Pins\" as in fixes/locks to.",
      },
      "projectSettings.sourceLink.chooseFilesKeepOneError": {
        description:
          "Shown in place of the confirm when every followed file has been unchecked. A link " +
          "following no files could never bring anything in; stopping everything is the " +
          "separate \"Detach from source\" action on the same card, which the sentence names " +
          "in quotes — translate that name the same way it is translated on the button.",
      },
      "projectSettings.sourceLink.chooseFilesResumeHeading": {
        description:
          "Heading over the list of previously-stopped files that will be followed AGAIN. " +
          "Distinct from the add heading below because the file is already in the project: " +
          "this resumes it rather than bringing a new one in. Ends in a colon; names follow.",
      },
      "projectSettings.sourceLink.chooseFilesResumeBody": {
        description:
          "Under the resume list: the one thing resuming costs. The file's source text is " +
          "replaced with the source project's current text — the lead may have been editing " +
          "it in the meantime — while the translations on it are kept. Both halves matter.",
      },
      "projectSettings.sourceLink.chooseFilesReplaceHeading": {
        description:
          "Heading in the Choose files confirm step over the list of files the project " +
          "already has whose source the added upstream files will replace (AQU-1679). Ends " +
          "in a colon; names follow. Kept apart from the add heading: these files are not " +
          "arriving, they are being joined to the link.",
      },
      "projectSettings.sourceLink.chooseFilesReplaceBody": {
        description:
          "Under the replace list: the file keeps its identity and everything on it " +
          "(translations, validations, comments) line by line; only its source text " +
          "becomes the source project's, and it follows the source project afterwards. " +
          "Says explicitly that no second copy is added \u2014 the thing a lead fears here.",
      },
      "projectSettings.sourceLink.chooseFilesAddHeading": {
        description:
          "Heading over the list of files being added that this project never held. Ends in " +
          "a colon; names follow. Kept apart from the resume heading above, which promises " +
          "something different.",
      },
      "projectSettings.sourceLink.chooseFilesAddBody": {
        description:
          "Under the add list: an added file arrives with its WHOLE current source, not only " +
          "the changes made from now on, and follows the source project afterwards like any " +
          "other linked file.",
      },
      "projectSettings.sourceLink.chooseFilesStoppedBadge": {
        description:
          "Small label beside a file in the \"Choose files\" list that this project stopped " +
          "following: it is here with its translations but no longer receives the source " +
          "project's changes. Explains why its checkbox is clear when the file is plainly in " +
          "the project, and warns that checking it replaces its source text.",
      },
      "projectSettings.sourceLink.chooseFilesReviewButton": {
        description:
          "The \"Choose files\" dialog's primary button when the lead has stopped or resumed a " +
          "file: it opens the confirm step rather than acting, since those carry promises the " +
          "checkboxes do not. A verb phrase.",
      },
      "projectSettings.sourceLink.chooseFilesConfirmTitle": {
        description: "Title of that confirm step, replacing the file-list dialog's own title.",
      },
      "projectSettings.sourceLink.chooseFilesApplyingButton": {
        description:
          "Label of the confirm step's button while the changes are being saved; the button is " +
          "disabled meanwhile.",
      },
      "projectSettings.sourceLink.chooseFilesBringingInButton": {
        description:
          "Label of the \"Choose files\" dialog's primary button once the changes are saved and " +
          "the dialog is waiting for the added files to arrive; the button is disabled " +
          "meanwhile. Progress, not an error.",
      },
      "projectSettings.sourceLink.chooseFilesArrivingTitle": {
        description:
          "Title of the \"Choose files\" dialog's last step, shown when the changes are saved but " +
          "the added files have not all arrived yet. A state, not an error or a question — " +
          "nothing is being confirmed. {count} is the number of files listed below it.",
      },
      "projectSettings.sourceLink.chooseFilesArrivingBody": {
        description:
          "Under the list of files that are still arriving. Reassures: the change is saved, " +
          "this takes time for a large file, and a file is never shown half-filled. " +
          "{count} is the number of files.",
      },
      "projectSettings.sourceLink.chooseFilesArrivingCloseNote": {
        description:
          "Second sentence of that step: the lead does not have to confirm or repeat anything " +
          "and may close the dialog; the files keep arriving while they work in the project.",
      },
      "projectSettings.sourceLink.chooseFilesArrivingCheckButton": {
        description:
          "Primary button of that step. It only looks whether the files have arrived (and " +
          "closes the dialog if they have); it does not submit the change again.",
      },
      "projectSettings.sourceLink.chooseFilesArrivingCheckingButton": {
        description: "Label of that button while it is looking; the button is disabled meanwhile.",
      },
      "projectSettings.sourceLink.chooseFilesArrivingStillNote": {
        description:
          "Shown in that step after \"Check again\" found the files are still not all in, so " +
          "the press visibly did something. {count} is the number of files.",
      },
      "projectSettings.sourceLink.notSyncedBadge": {
        description:
          "Badge on the Source link settings card, in the row with \"Live\", for a " +
          "link that has never brought any content through. Replaces the cursor " +
          "badge. A state, not an error — keep it as short as the other badges.",
      },
      "projectSettings.sourceLink.notSyncedNote": {
        description:
          "Explains the \"Not synced yet\" badge on the Source link settings card and " +
          "points at the \"Sync now\" button beside it. The link exists; what is " +
          "missing is the source project's files.",
      },
      "projectSettings.sourceLink.syncNowButton": {
        description:
          "Button on the Source link settings card that runs the sync bringing the " +
          "linked source project's files into this project. Shown only while the link " +
          "has never synced.",
      },
      "projectSettings.sourceLink.syncingButton": {
        description: "Label of the \"Sync now\" button while that sync is running; the button is disabled meanwhile.",
      },
      "projectSettings.sourceLink.syncFailedNote": {
        description:
          "Replaces notSyncedNote after \"Sync now\" failed. Says the files did not " +
          "come in, that the link was not lost, and that the button can be pressed " +
          "again. No error code and no technical cause.",
      },
      "projectSettings.sourceLink.syncNothingYetNote": {
        description:
          "Replaces notSyncedNote after \"Sync now\" worked but the source project is " +
          "empty, so there was nothing to copy. Reassuring, not an error: files will " +
          "appear once the source project has some.",
      },
      "projectSettings.linkSource.additiveNoteReplacing": {
        description:
          "Replaces additiveNote under the link confirm step once at least one " +
          "existing file is set to have its source replaced. Same reassurance, minus " +
          "the claim that existing files are untouched: the replaced files' source " +
          "text changes and keeps following the upstream; translations and " +
          "validations are still never touched.",
      },
      "projectSettings.linkSource.replaceOption": {
        description:
          "Checkbox under an upstream file in the link confirm step, shown when this " +
          "project already has exactly one file of the same name. On: the link " +
          "follows into that existing file \u2014 its source text is replaced by the " +
          "source project's and its translations stay \u2014 instead of adding a second " +
          "file of that name. Ticked by default when exactly one file of this project " +
          "shares the name; a picker under it lets the lead choose another file.",
        placeholders: {
          name: "The file's name as the user named it \u2014 never translated.",
        },
      },
      "projectSettings.linkSource.replaceStillImporting": {
        description:
          "Shown under replaceOption instead of the comparison when the source " +
          "project is still importing the file, so there is nothing to compare yet. " +
          "It is a wait, not a mismatch.",
      },
      "projectSettings.linkSource.replaceOptionChoose": {
        description:
          "Checkbox under an upstream file in the link confirm step and in Choose files, " +
          "when no file of this project has been picked yet for it to replace. On: a " +
          "file picker appears to choose which of the project's files follows the link.",
      },
      "projectSettings.linkSource.replaceTargetLabel": {
        description:
          "Accessible name of the file picker under replaceOption: which of this " +
          "project's files the upstream file replaces the source of.",
        placeholders: {
          name: "The source project's file name — never translated.",
        },
      },
      "projectSettings.linkSource.replaceTargetPlaceholder": {
        description: "Empty state of the file picker under replaceOption.",
      },
      "projectSettings.linkSource.replaceTargetTaken": {
        description:
          "Shown under replaceOption when two upstream files are set to replace the " +
          "same file of this project. One file can follow only one upstream file, so " +
          "the link waits until the lead picks another.",
        placeholders: {
          name: "The project's file both rows picked — never translated.",
        },
      },
      "projectSettings.linkSource.replaceRenames": {
        description:
          "Under replaceOption (link confirm step, Choose files) and in the join dialog, when " +
          "the project's file picked has another name than the source project's file: the " +
          "project's file takes the source file's name once it follows it.",
        placeholders: {
          from: "The project's own file name as it is now \u2014 never translated.",
          to: "The source project's file name it takes \u2014 never translated.",
        },
      },
      "projectSettings.linkSource.replaceComparing": {
        description:
          "Shown under replaceOption right after it is turned on, while the server " +
          "compares the project's file with the source project's file.",
      },
      "projectSettings.linkSource.replaceCompareFailed": {
        description:
          "Shown under replaceOption when the comparison could not be made. The link " +
          "cannot be confirmed with the option on until a comparison succeeds; the " +
          "sentence gives both ways out. No error code.",
      },
      "projectSettings.linkSource.replaceMatchSame": {
        description:
          "First line of the comparison under replaceOption: how many lines of text " +
          "are word-for-word identical in the project's file and the source project's " +
          "file. \"Lines\" are the file's translation units (verses, paragraphs).",
        placeholders: {
          same: "How many lines are identical in both files.",
          count: "How many lines the longer of the two files has; governs the plural form.",
        },
      },
      "projectSettings.linkSource.replaceMatchChanged": {
        description:
          "Comparison line, shown only when above zero: lines that correspond but " +
          "whose source text differs. They take the source project's text, and their " +
          "existing translations get the app's \"source changed\" flag for review.",
        placeholders: {
          count: "How many lines will take the source project's text; governs the plural form.",
        },
      },
      "projectSettings.linkSource.replaceMatchAdded": {
        description:
          "Comparison line, shown only when above zero: lines the source project's " +
          "file has and the project's file does not. They are added to the project's file.",
        placeholders: {
          count: "How many lines will be added; governs the plural form.",
        },
      },
      "projectSettings.linkSource.replaceMatchKept": {
        description:
          "Comparison line, shown only when above zero: lines the project's file has " +
          "and the source project's file does not. Nothing happens to them.",
        placeholders: {
          count: "How many lines only this project's file has; governs the plural form.",
        },
      },
      "projectSettings.linkSource.replaceNoMatch": {
        description:
          "Replaces the comparison when fewer than half of the lines are identical: " +
          "the two files share a name but are not the same text, so the source cannot " +
          "be replaced. The link stays unconfirmable until the option is turned off.",
        placeholders: {
          same: "How many lines are identical in both files.",
          count: "How many lines the longer of the two files has; governs the plural form.",
        },
      },
      "projectSettings.linkSource.replaceCount": {
        description:
          "Summary sentence in the link confirm step, beside the count of files that " +
          "will be added: how many existing files will follow the link in place " +
          "(source replaced, translations kept) rather than gaining a second copy.",
        placeholders: {
          count: "How many existing files will follow the link; governs the plural form.",
        },
      },
      "projectSettings.linkSource.alignIdmlStarting": {
        description:
          "Loading toast in the editor after a link replaced the source of an InDesign " +
          "(IDML) file the project already had: the existing translations are being " +
          "checked against the new source before any is placed into its style runs. " +
          "Progress then continues in importExport.upload.aligningIdmlStyles.",
        placeholders: { fileName: "Name of the IDML file — not translated." },
      },
      "projectSettings.linkSource.alignIdmlDone": {
        description:
          "Success toast ending that pass: how many of the file's translations were " +
          "placed into the linked source's style runs.",
        placeholders: {
          count: "How many translations were placed; governs the plural form.",
          fileName: "Name of the IDML file — not translated.",
        },
      },
      "projectSettings.linkSource.alignIdmlManual": {
        description:
          "Warning toast ending that pass when some translations could not be placed " +
          "without a person: those cells carry an Align styles mark in the editor. " +
          "'Align styles' is the editor action's name and stays as the interface says it.",
        placeholders: {
          count: "How many translations need a manual pass; governs the plural form.",
          fileName: "Name of the IDML file — not translated.",
        },
      },
      "projectSettings.linkSource.alignIdmlFailed": {
        description:
          "Error toast when that pass could not run at all for a file (network or " +
          "server failure); the translations are unchanged and the pass is retried on " +
          "the next load.",
        placeholders: {
          fileName: "Name of the IDML file — not translated.",
          message: "The failure's own message, as the system reported it — not translated.",
        },
      },
      "projectSettings.linkSource.clashWarningHeading": {
        description:
          "Opens the confirm step's warning that some upstream files share a name with " +
          "files this project already has; the names follow as a list. Ends in a colon " +
          "for that reason. A caution, not an error \u2014 the link is still allowed.",
      },
      "projectSettings.linkSource.clashWarningBody": {
        description:
          "Follows the clashing file names and says what will happen: the project's " +
          "own files are kept untouched with their translations, and the mirrored " +
          "copies arrive beside them with empty translations, so each name appears " +
          "twice in the file list. Nothing is overwritten or merged.",
      },
      "projectSettings.linkSource.reviewButton": {
        description:
          "Button that leaves the picker and opens the confirm step. It links nothing " +
          "by itself \u2014 the wording has to make that clear, because the press that " +
          "actually links is linkButton on the next step.",
      },
      "projectSettings.linkSource.cancelButton": {
        description:
          "Backs out of the confirm step to the picker without linking. The picked " +
          "project is kept, so this is \"not yet\", not \"discard\".",
      },
      "projectSettings.termMatching.title": {
        description: "Heading of the project-settings card for the project's shared prefix/suffix affix inventory.",
      },
      "projectSettings.termMatching.description": {
        description:
          "Explains what the affix inventory is for — it only takes effect on terms with " +
          "\"Allow prefixes and suffixes\" enabled.",
      },
      "projectSettings.termMatching.prefixes": {
        description: "Label and accessible name of the prefix tag-input row in the affix inventory editor.",
      },
      "projectSettings.termMatching.suffixes": {
        description: "Label and accessible name of the suffix tag-input row in the affix inventory editor.",
      },
      "projectSettings.termMatching.maxAffixes": {
        description: "Label of the numeric input capping how many chained affixes are allowed per side (1-4).",
      },
      "projectSettings.termMatching.foldMarksDefault": {
        description:
          "Label of the switch that sets the project-wide default for ignoring vowel marks/accents " +
          "when matching terms, absent a per-concept override.",
      },
      "projectSettings.published.approvedOnly": { description: "Checkbox when making a public link, ticked by default. Also shown under a link that has it. The link leaves out every verse the team has not approved." },
      "projectSettings.published.approvedOnlyHelp": { description: "Help text under the Approved verses only checkbox." },
      "projectSettings.published.allVerses": { description: "Shown under a public link that is not limited to approved verses." },
      "projectSettings.published.license": { description: "Label of the list where the publisher picks the license readers see for a public link. Also shown before the chosen license under each link." },
      "projectSettings.published.licenseNone": { description: "Choice in the license list, picked by default. The link then says nothing about a license." },
      "projectSettings.published.licenseCc0": { description: "Choice in the license list. Keep the license name CC0 1.0 as it is." },
      "projectSettings.published.licenseCcBy": { description: "Choice in the license list. Keep the license name CC BY 4.0 as it is." },
      "projectSettings.published.licenseCcBySa": { description: "Choice in the license list. Keep the license name CC BY-SA 4.0 as it is." },
      "projectSettings.published.licenseCcByNcNd": { description: "Choice in the license list. Keep the license name CC BY-NC-ND 4.0 as it is." },
      "projectSettings.published.entire": { description: "Seed Bible publication settings. Entire Bible" },
      "projectSettings.published.choose": { description: "Seed Bible publication settings. Select books" },
      "projectSettings.published.scope": { description: "Seed Bible publication settings. Include all current and future translated Scripture files in this language." },
      "projectSettings.published.upgrade": { description: "Seed Bible publication settings. Upgrade to entire Bible" },
      "projectSettings.published.confirmUpgrade": { description: "Seed Bible publication settings. Make all current and future translated books public through this existing link?" },
      "projectSettings.published.loads": { description: "Seed Bible publication settings. Show chapter and verse loads" },
      "projectSettings.published.proxy": { description: "Seed Bible publication settings. Counts include prefetches and repeat requests. Cached readings may never reach Aquilla. These totals cannot tell us how many people read a verse." },
      "projectSettings.published.chaptersServed": { description: "Seed Bible publication settings. Chapters served" },
      "projectSettings.published.versesServed": { description: "Seed Bible publication settings. Verses served" },
      "projectSettings.published.connecting": { description: "Publisher sign-in to create a shared review record on Seed Bible. Connecting to Seed Bible…" },
      "projectSettings.published.connectFailed": { description: "Publisher sign-in to create a shared review record on Seed Bible. Could not connect to Seed Bible. Cancel and try again." },
      "projectSettings.published.email": { description: "Publisher sign-in to create a shared review record on Seed Bible. Email for your Seed Bible account" },
      "projectSettings.published.code": { description: "Publisher sign-in to create a shared review record on Seed Bible. Verification code from your email" },
      "projectSettings.published.terms": { description: "Publisher sign-in to create a shared review record on Seed Bible. I accept the CasualOS terms of service" },
      "projectSettings.published.retryLogin": { description: "Publisher sign-in to create a shared review record on Seed Bible. Check your details and try again." },
      "projectSettings.published.sendCode": { description: "Publisher sign-in to create a shared review record on Seed Bible. Send verification code" },
      "projectSettings.published.verify": { description: "Publisher sign-in to create a shared review record on Seed Bible. Verify and create review link" },
      "projectSettings.published.cancel": { description: "Publisher sign-in to create a shared review record on Seed Bible. Cancel" },
      "projectSettings.published.review": { description: "Seed Bible publication settings. Create or show review link" },
      "projectSettings.published.shared": { description: "Seed Bible publication settings. Only share this review link with trusted reviewers. Anyone with it can read and change shared notes. Stopping publication does not erase the shared record." },
      "projectSettings.published.fetchNotes": { description: "Seed Bible publication settings. Import new verse notes as comments every 30 seconds while this panel is open" },
      "projectSettings.published.queued": { description: "Seed Bible publication settings. Notes queued for sync" },
      "projectSettings.published.reviewLink": { description: "Seed Bible publication settings. Shared review link" },
      "projectSettings.published.more": { description: "Seed Bible publication settings. Show more verses" },
      "projectSettings.published.urlLabel": {
        description: "Accessible label of the read-only box holding a public link to a translation.",
        placeholders: { name: "The name the user gave the published Bible." },
      },
      "projectSettings.checking.unavailable": {
        description: "Error a guest sees on the community checking page, opened from a shared link without an account, when the server fails for a reason of its own.",
      },
      "projectSettings.checking.linkUnavailable": {
        description: "Error a guest sees on the community checking page, opened from a shared link without an account, when the link has expired or was turned off, or the PIN is wrong. It must not say which.",
      },
      "projectSettings.checking.tooManyAttempts": {
        description: "Error a guest sees on the community checking page, opened from a shared link without an account, when the link was opened too many times in a short while.",
      },
      "projectSettings.checking.tooMuchFeedback": {
        description: "Error a guest sees on the community checking page, opened from a shared link without an account, when too many comments were sent through the link in a short while.",
      },
      "projectSettings.checking.nameOrPinInvalid": {
        description: "Error a guest sees on the community checking page, opened from a shared link without an account, when the name is missing or the PIN is not 4 to 12 digits.",
      },
      "projectSettings.checking.listenOnlyLink": {
        description: "Error a guest sees on the community checking page, opened from a shared link without an account, when they send a comment through a link that does not allow comments.",
      },
      "projectSettings.checking.passageUnavailable": {
        description: "Error a guest sees on the community checking page, opened from a shared link without an account, when the passage they comment on was deleted.",
      },
      "projectSettings.checking.selectionUnavailable": {
        description: "Error when a project lead creates a checking link and a chosen passage was deleted meanwhile.",
      },
      "projectSettings.checking.selectionInvalid": {
        description: "Error when a project lead creates a checking link with something missing. A unit is one passage.",
      },
      "projectSettings.checking.leadRequired": {
        description: "Error on the checking links panel for someone whose role is below Project Lead, a role name.",
      },
      "projectSettings.checking.position": {
        description: "Progress line on the community checking guest page, showing which passage is open out of all passages in the link.",
        placeholders: { current: "1-based number of the open passage.", total: "Number of passages in the link." },
      },
      "projectSettings.checking.pendingFeedback": {
        description: "Notice on the guest page when feedback could not reach the project yet; it is kept on the guest's device and retried.",
        placeholders: { reason: "The server's own error sentence, already localized or in English; may be empty." },
      },
      "projectSettings.checking.selectionSummary": {
        description: "Summary under the passage picker when a project lead builds a community checking link.",
        placeholders: { count: "Number of selected units (verses or lines)." },
      },
      "projectSettings.checking.urlLabel": {
        description: "Accessible name of the read-only field holding a checking link's URL.",
        placeholders: { title: "The link title the project lead typed (data, not translated)." },
      },
      "projectSettings.checking.playPassage": {
        description: "Accessible name of the small play button beside one passage in the guest page's running text.",
        placeholders: { label: "The passage reference, e.g. 'MRK 1:2', or 'Unit 3' when it has none." },
      },
      "projectSettings.checking.feedbackOn": {
        description: "Label of the feedback box on the guest page, naming the passage the feedback is about.",
        placeholders: { label: "The passage reference, e.g. 'MRK 1:2', or 'Unit 3' when it has none." },
      },
      "projectSettings.checking.allSection": {
        description: "Checkbox in the passage picker that selects every unit in one chapter or section.",
        placeholders: { section: "The chapter or section name, e.g. 'MRK 1' (data, not translated)." },
      },
      "projectSettings.termMatching.loadPreset": {
        description: "Button that opens a menu of built-in affix presets (Hebrew, Arabic, Swahili, Turkish, …) to load.",
      },
      "projectSettings.termMatching.addAffixPlaceholder": {
        description: "Placeholder text in the prefix/suffix tag-input fields.",
      },
      "projectSettings.termMatching.remove": {
        description: "Accessible name of the small remove button on one affix chip.",
        placeholders: {
          affix: "The affix text on the chip being removed (data, not translated).",
        },
      },
      "projectSettings.termMatching.preset.hebrew": {
        description: "Name of a language whose affix preset can be loaded into the terminology matching settings.",
      },
      "projectSettings.termMatching.preset.arabic": {
        description: "Name of a language whose affix preset can be loaded into the terminology matching settings.",
      },
      "projectSettings.termMatching.preset.swahili": {
        description: "Name of a language whose affix preset can be loaded into the terminology matching settings.",
      },
      "projectSettings.termMatching.preset.turkish": {
        description: "Name of a language whose affix preset can be loaded into the terminology matching settings.",
      },
      "projectSettings.inherit.title": {
        description:
          "Heading of the inherited-settings card in Project Settings, shown only when this project is linked to an upstream. Names the upstream.",
        placeholders: {
          upstream: "The upstream project's name, as its maintainers named it — never translated.",
        },
      },
      "projectSettings.inherit.description": {
        description:
          "Explanation under that heading: turned-on fields are copies that update when the upstream saves, including further down a chain, and Detach keeps a local copy.",
        placeholders: {
          upstream: "The upstream project's name, as its maintainers named it — never translated.",
        },
      },
      "projectSettings.inherit.linkDescription": {
        description:
          "One sentence under that heading: the choice can be changed later, per field, from the downstream project's settings.",
      },
      "projectSettings.inherit.field.translationBrief": {
        description: "Checkbox label. The translation brief is copied from the upstream when this is on.",
      },
      "projectSettings.inherit.field.knowledgeDocs": {
        description: "Checkbox label. The upstream project's knowledge-base documents are copied when this is on.",
      },
      "projectSettings.inherit.field.workflowPolicy": {
        description:
          "Checkbox label. Validation role floors, self-validation, autopilot, agent mode, and check penalties are copied when this is on.",
      },
      "projectSettings.inherit.field.workflowPolicyDetail": {
        description: "Secondary line under the workflow-policy checkbox, listing what that one choice covers.",
      },
      "projectSettings.inherit.field.livingMemory": {
        description: "Checkbox label. Living-memory notes are copied when this is on. Off by default.",
      },
      "projectSettings.inherit.field.smartQuotes": {
        description: "Checkbox label. The smart-quotes switch is copied when this is on. Off by default.",
      },
      "projectSettings.inherit.field.systemPrompt": {
        description:
          "Checkbox label. AI instructions (the system prompt) are copied when this is on. Off by default, because those instructions usually name the language pair.",
      },
      "projectSettings.inherit.fromUpstream": {
        description:
          "Shown beside a field that is still being copied, both in the inherited-settings card and next to the field itself.",
        placeholders: {
          upstream: "The upstream project's name, as its maintainers named it — never translated.",
        },
      },
      "projectSettings.validation.orgDefaultOption": {
        description:
          "Option in a dropdown beside 'Required validators'. Choosing it means this project uses the number its organization set, shown in brackets.",
        placeholders: {
          number: "How many validators the organization's default requires, a number from 1 to 15.",
        },
      },
      "projectSettings.validation.customOption": {
        description:
          "Option in the same dropdown. Choosing it lets this project set its own value instead of the organization's. " +
          "Also used beside the timeline, line-editing and recording-validation settings (AQU-1768).",
      },
      "projectSettings.mediaDefaults.orgOn": {
        description:
          "Option in a dropdown beside an on/off project setting (timing lock, timeline track editing, validating your own " +
          "recordings). Choosing it means this project follows its organization's default, which is currently ON.",
      },
      "projectSettings.mediaDefaults.orgOff": {
        description:
          "Same dropdown, when the organization's default is currently OFF.",
      },
      "projectSettings.mediaDefaults.orgValue": {
        description:
          "Same dropdown beside a role setting ('Who can add and remove cells', 'Minimum role to validate recordings'). " +
          "Choosing it means this project follows its organization's choice, shown in brackets.",
        placeholders: {
          value: "The organization's current choice, e.g. 'Project Lead' or 'No one', already translated.",
        },
      },
      "projectSettings.importFloor.label": {
        description:
          "Row label in Project settings \u2192 Import: the minimum role needed to bring a NEW source file into this "
          + "project. Same wording as the organization-wide row on Settings \u2192 Security.",
      },
      "projectSettings.importFloor.description": {
        description:
          "Help text under that row. Says the organization sets the floor and a project can only be stricter, and that "
          + "importing a translation into a file already in the project is not affected.",
      },
      "projectSettings.importFloor.stricterOnly": {
        description:
          "Appended to a role option this project cannot choose because the organization already requires a higher "
          + "role. Shown after the role name and a dash, on a disabled option, e.g. \"Project lead \u2014 \u2026\".",
      },
      "projectSettings.visibility.onlyRoleLoosens": {
        description:
          "Under 'Who can see the member list' or 'Who can see each member's progress' in Project settings → Members, " +
          "when this project set a stricter value than the reader's own role: only people with that role or higher may " +
          "make it less strict again.",
        placeholders: {
          role: "A plural role name, already translated, e.g. 'Owners'.",
        },
      },
      "projectSettings.mediaDefaults.cellEditingNobody": {
        description:
          "Short name for the 'nobody may add or remove cells' choice, shown inside 'Organization default (…)' and in the " +
          "closed role picker on the organization's Project defaults page. Not a role.",
      },
      "projectSettings.mediaDefaults.sourceAria": {
        description:
          "Screen-reader label for that dropdown. Not shown on screen.",
        placeholders: {
          setting: "The setting's own label, e.g. 'Lock the timings against dragging', already translated.",
        },
      },
      "projectSettings.validation.requiredTextSourceAria": {
        description:
          "Screen-reader label for that dropdown on the text-validation row. Not shown on screen.",
      },
      "projectSettings.validation.requiredAudioSourceAria": {
        description:
          "Screen-reader label for that dropdown on the audio-validation row. Not shown on screen.",
      },
      "projectSettings.inherit.detach": {
        description:
          "Button beside a field that is still being copied. Stops future updates of that field and keeps the current copy.",
      },
      "projectSettings.voice.leadsManageLabel": {
        description:
          "Label for a switch on the project Voice card. It lets a project lead manage voices on lanes they can write. Off unless a maintainer turns it on.",
      },
      "projectSettings.voice.leadsManageDescription": {
        description:
          "Help text under that switch. Explains that project leads gain voice controls only while it is on, and that turning it off does not delete voices.",
      },
      "projectSettings.section.localFolderSync": {
        description: "Section heading in Project Settings → Integrations for linking a local folder on this computer to watch source files and write back translations.",
        maxLength: 32,
      },
      // AQU-3025
      "projectSettings.monday.wizardPushedItems": { description: "Result of the first sync at the end of the Monday.com setup. An item is a row on a Monday.com board.", placeholders: { count: "How many Monday.com items were updated." } },
      "projectSettings.monday.wizardPushed": { description: "The same result when the number of items is not known." },
      "projectSettings.monday.wizardPushFailed": { description: "Reason used in projectSettings.monday.wizardLinkedPushFailed when Monday.com gave none." },
      "projectSettings.monday.wizardLinkedPushFailed": { description: "Warning at the end of the Monday.com setup. 'Sync now' is a button on the settings page.", placeholders: { reason: "What went wrong, a full sentence." } },
      "projectSettings.monday.wizardDoneTitle": { description: "Heading of the last step of the Monday.com setup when all went well." },
      "projectSettings.monday.wizardIntroTitle": { description: "Heading of the first step of the Monday.com setup. Imperative." },
      "projectSettings.monday.wizardSyncsToBoard": { description: "First sentence of the last step of the Monday.com setup.", placeholders: { board: "The Monday.com board's name." } },
      "projectSettings.monday.wizardSyncs": { description: "The same sentence when the board's name is not known. Monday is the product Monday.com, not the weekday." },
      "projectSettings.monday.wizardScan": { description: "Button that starts the Monday.com setup: the AI reads the boards and proposes a setup. Imperative.", maxLength: 32 },
      "projectSettings.monday.wizardConnectAndScan": { description: "The same button when Monday.com is not connected yet. Imperative.", maxLength: 32 },
      "projectSettings.monday.syncPushedItems": { description: "Result after syncing to Monday.com. Monday is the product, not the weekday.", placeholders: { count: "How many Monday.com items were updated." } },
      "projectSettings.monday.syncPushed": { description: "The same result when the number of items is not known." },
      "projectSettings.monday.syncFailed": { description: "Result after syncing to Monday.com failed and gave no reason." },
      "projectSettings.monday.syncFailedReason": { description: "Result after syncing to Monday.com failed.", placeholders: { reason: "What went wrong." } },
      "projectSettings.monday.saveMapping": { description: "Button that saves which board column holds which project figure. Imperative.", maxLength: 24 },
    },
  },
  surfaces: [],
})
