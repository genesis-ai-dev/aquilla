import { defineNamespace, plural } from "./types"

export const audio = defineNamespace({
  keys: {
    // Shared across more than one audio surface.
    "audio.narrator": "Narrator",

    // NewVoiceModal — create/edit a voice (TTS engine config, a ready-made
    // character, or a voice trained from a real person's recordings).
    "audio.newVoice.createLabel": "New voice",
    "audio.voices.importCharacterSheet": "Import character sheet",
    "audio.newVoice.titleEdit": "Edit voice",
    "audio.newVoice.tabTts": "TTS voice",
    "audio.newVoice.tabClone": "Clone voice",
    "audio.newVoice.cloneIntro": "Quick clone from a short clip (Inworld). For a closer match, train a voice.",
    "audio.newVoice.tabCharacter": "Characters",
    "audio.newVoice.tabTrain": "Train voice",

    // TrainVoicePanel — train a custom voice from an organization's own
    // recordings of a real person. Consent is the organization's responsibility.
    "audio.train.intro": "A voice trained from a real speaker's recordings. Ready in about 45 minutes.",
    "audio.train.speakerNameLabel": "Speaker name",
    "audio.train.speakerNamePlaceholder": "e.g. Maria (narrator)",
    "audio.train.addRecordings": "Add recordings",
    "audio.train.addRecordingsAriaLabel": "Add recordings of the speaker",
    "audio.train.recordingTips": "One speaker, clean speech, any language · 5–60 min in total · WAV, or MP3/M4A up to 20 MB per file",
    "audio.train.fileTooLarge": "Over 20 MB",
    "audio.train.fileTooLargeUseWav": "Over {mb} MB — use a WAV for a recording this long",
    "audio.train.tooMuchData": "Over {mb} MB in total (the limit is {max} min) — remove some",
    "audio.train.removeRecordingAriaLabel": "Remove {name}",
    "audio.train.audioMeter": "{minutes} min",
    "audio.train.tooMuchAudio": "Over {max} min — remove some",
    "audio.train.consentTitle": "Consent is on your organization",
    "audio.train.consentBody": "You need the speaker's informed consent, and you must follow the laws that apply to you and to them. We record who confirmed and when.",
    "audio.train.consentCheckbox": "For my organization, I confirm the speaker consented and this use is lawful.",
    "audio.train.consentCheckboxAriaLabel": "Confirm the speaker's consent on behalf of your organization",
    "audio.train.uploading": "Uploading {done} of {total}…",
    "audio.train.start": "Start training",
    "audio.train.minimumHint": "{min} min minimum",
    "audio.train.recommendedHint": "{recommended}+ min sounds best",
    "audio.train.fullStatement": "Read the full statement",
    "audio.newVoice.errorCharacterRequired": "Pick a character voice.",
    "audio.newVoice.kindGroupLabel": "Voice kind",

    // CharacterVoicePicker — the Characters tab: pre-built synthetic character
    // voices a project adds to its cast in one click.
    "audio.characters.filterGroupAriaLabel": "Filter character voices",
    "audio.characters.filterFemale": "Female",
    "audio.characters.filterMale": "Male",
    "audio.characters.filterYoung": "Young",
    "audio.characters.filterMiddleAged": "Middle-aged",
    "audio.characters.filterOld": "Old",
    "audio.characters.rangeTreble": "Treble",
    "audio.characters.rangeSoprano": "Soprano",
    "audio.characters.rangeMezzo": "Mezzo",
    "audio.characters.rangeAlto": "Alto",
    "audio.characters.rangeTenor": "Tenor",
    "audio.characters.rangeBaritone": "Baritone",
    "audio.characters.rangeBass": "Bass",
    "audio.characters.noMatches": "No character voices match these filters.",
    "audio.characters.previewAriaLabel": "Preview {name}",
    "audio.characters.pauseAriaLabel": "Stop previewing {name}",
    "audio.characters.addAriaLabel": "Add {name} to the cast",
    "audio.characters.useAriaLabel": "Use {name}",
    "audio.characters.currentAriaLabel": "{name} is this voice's character",
    "audio.characters.inCastAriaLabel": "{name} is already in the cast",
    "audio.characters.footnote": "Synthetic voices — no real person's voice.",
    "audio.newVoice.namePlaceholder": "e.g. Narrator",
    "audio.newVoice.nameAriaLabel": "Voice name",
    "audio.newVoice.engineLabel": "Engine",
    "audio.newVoice.inworldVoiceLabel": "Voice",
    "audio.newVoice.inworldVoiceLoading": "Loading voices…",
    "audio.newVoice.inworldCustomVoice": "Designed voice",
    "audio.newVoice.tabPrebuilt": "Prebuilt voice",
    "audio.newVoice.tabDesign": "Voice design",
    "audio.newVoice.inworldSourceGroupLabel": "Inworld voice source",
    "audio.newVoice.designPromptPlaceholder":
      "A middle-aged male voice with a clear British accent, speaking at a steady pace with a warm, neutral tone.",
    "audio.newVoice.designPromptHint":
      "Write in English. Include age, gender, accent, pitch, pace, and tone. Under 30 characters rarely works.",
    "audio.newVoice.designPromptTooShort": "Write at least 30 characters so Inworld can shape a voice.",
    "audio.newVoice.designStructuredEmpty": "Fill in at least one attribute so Inworld can shape a voice.",
    "audio.newVoice.designModeGroupLabel": "Voice design mode",
    "audio.newVoice.designModeFreeform": "Freeform",
    "audio.newVoice.designModeStructured": "Structured",
    "audio.newVoice.designModeFreeformHint":
      "Describe the voice in your own words, and we build the full voice profile from it",
    "audio.newVoice.designModeStructuredHint":
      "Edit the voice profile directly for full control over the voice's nuances",
    "audio.newVoice.designPresetGroupLabel": "Voice design presets",
    "audio.newVoice.designPresetAgent": "Agent",
    "audio.newVoice.designPresetNarrator": "Narrator",
    "audio.newVoice.designPresetInstructor": "Instructor",
    "audio.newVoice.designPresetPirate": "Pirate",
    "audio.newVoice.designStructuredLabel": "Voice profile",
    "audio.newVoice.designStructuredHint":
      "One attribute per line, as key: value. Fill in the ones that matter. Dialect carries language and accent.",
    "audio.newVoice.designScriptLabel": "Preview script",
    "audio.newVoice.designScriptHint":
      "The previews speak this. About 50–400 characters in English shapes the voice best.",
    "audio.newVoice.designScriptHelpAria": "About the preview script",
    "audio.newVoice.designScriptTooShort": "Write at least 50 characters so the preview has enough to say.",
    "audio.newVoice.designLanguageHint":
      "The language this designed voice will speak. The preview script is read in this language too.",
    "audio.newVoice.catalogLanguageHint":
      "Stock voices for languages Inworld already has speakers for.",
    "audio.newVoice.catalogMissingLanguageHint":
      "Can't find the language? Go to the Voice design tab to design one yourself.",
    "audio.newVoice.designLanguageHelpAria": "About the language",
    "audio.newVoice.designLanguageSearch": "Find a language…",
    "audio.newVoice.designLanguageSearchAria": "Find a language",
    "audio.newVoice.designAccentLabel": "Accent",
    "audio.newVoice.designAccentHint":
      "Regional accent for that language. Default is just en; American English is en-US; British is en-GB.",
    "audio.newVoice.catalogAccentHint":
      "Regional accent used to load matching stock voices. Default is the language tag without a region.",
    "audio.newVoice.designAccentHelpAria": "About the accent",
    "audio.newVoice.designAccentUS": "American",
    "audio.newVoice.designAccentGB": "British",
    "audio.newVoice.designAccentMX": "Mexican",
    "audio.newVoice.designAccentBR": "Brazilian",
    "audio.newVoice.designAccentDefault": "Default",
    "audio.newVoice.designAccentStandard": "Standard",
    "audio.newVoice.designGenerate": "Generate previews",
    "audio.newVoice.designKnobsHint":
      "These options only apply when you generate a line with this voice. They don't affect the previews you hear in this dialog.",
    "audio.newVoice.designGenerating": "Generating…",
    "audio.newVoice.designDocsLink": "Voice design guide",
    "audio.newVoice.designPreviewLabel": "Preview {n}",
    "audio.newVoice.designPlayPreview": "Play preview {n}",
    "audio.newVoice.designStopPreview": "Stop preview {n}",
    "audio.newVoice.designSelectPreview": "Voice previews",
    "audio.newVoice.designExistingHint":
      "This saved voice was designed. Play the sample you picked, or generate new previews to replace it.",
    "audio.newVoice.designSavedLabel": "Saved voice",
    "audio.newVoice.designPlaySaved": "Play saved voice",
    "audio.newVoice.designStopSaved": "Stop saved voice",
    "audio.newVoice.errorDesignPreviewRequired":
      "Generate previews and pick one before creating this voice.",
    "audio.newVoice.errorDesignNoProject": "Open a project file before designing a voice.",
    "audio.newVoice.errorProviderFailed":
      "The voice provider couldn't create this voice. Try again later, or close this and choose a built-in voice.",
    "audio.newVoice.errorSignInRequired":
      "Your sign-in didn't reach the voice service. Sign in again, then click Generate previews.",
    "audio.newVoice.inworldLanguageLabel": "Language",
    "audio.newVoice.inworldLanguagePlaceholder": "Choose a language",
    "audio.newVoice.inworldLanguageHint":
      "At least one language lane doesn't use a language code Inworld recognizes. Choose the closest match so we can load matching voices.",
    "audio.newVoice.inworldLanguageOther": "Other",
    "audio.newVoice.inworldLanguageCodeLabel": "Language code",
    "audio.newVoice.inworldLanguageCodeHint":
      "Use a BCP-47 tag Inworld should speak, for example sv-SE.",
    "audio.newVoice.errorInworldLanguageRequired": "Choose a language for this Inworld voice.",
    "audio.newVoice.audioQualityLabel": "Audio quality",
    "audio.newVoice.audioQualityHint":
      "Standard uses Inworld TTS 2 Flash — faster and lower cost. Highest uses Inworld TTS 2 for a fuller, more expressive reading, and unlocks Delivery and steering.",
    "audio.newVoice.audioQualityStandard": "Standard",
    "audio.newVoice.audioQualityHighest": "Highest",
    "audio.newVoice.steeringBestPractices": "Best practices",
    "audio.newVoice.deliveryLabel": "Delivery",
    "audio.newVoice.deliveryHint":
      "How varied the reading is. More stable stays consistent; more creative has a wider emotional " +
      "range.",
    "audio.newVoice.deliveryNeedsHighest":
      "Delivery is available with Highest audio quality (Inworld TTS 2). Flash ignores this control.",
    "audio.newVoice.deliveryStable": "More stable",
    "audio.newVoice.deliveryBalanced": "Balanced",
    "audio.newVoice.deliveryCreative": "More creative",
    "audio.newVoice.talkingSpeedLabel": "Talking speed",
    "audio.newVoice.talkingSpeedHint":
      "How fast the voice speaks. 1.0 is the voice's native speed. Values below 0.8 can sound less natural.",
    "audio.newVoice.talkingSpeedResetAria": "Reset talking speed",
    "audio.newVoice.audioQualityHelpAria": "About audio quality",
    "audio.newVoice.deliveryHelpAria": "About delivery",
    "audio.newVoice.talkingSpeedHelpAria": "About talking speed",
    "audio.newVoice.describeLabel": "Describe the voice",
    "audio.newVoice.describePlaceholder": "e.g. a warm older man, calm and clear",
    "audio.newVoice.mmsLanguageLabel": "Language",
    "audio.newVoice.reuseTakeSummary": "Or reuse audio from a line",
    "audio.newVoice.takeRecorded": "Recorded",
    "audio.newVoice.errorNameRequired": "Name the voice.",
    "audio.newVoice.errorReferenceRequired": "Add a reference clip before creating a cloned voice.",
    "audio.newVoice.errorCloneConsentRequired": "Confirm the speaker's consent before creating a cloned voice.",
    "audio.newVoice.makeNarratorHint":
      "Make this the narrator — used for lines without an explicit speaker.",
    "audio.newVoice.makeNarratorButton": "Make narrator",
    "audio.newVoice.createButton": "Create voice",
    "audio.newVoice.deleteDialogTitle": "Delete voice",
    "audio.newVoice.deleteDialogDescription":
      'Delete "{voiceName}"? This removes the voice for everyone in the project and cannot be undone.',
    "audio.newVoice.deleteDialogCheckbox":
      "I understand this deletes the voice for everyone in the project.",
    "audio.newVoice.unnamedVoiceFallback": "this voice",
    "audio.newVoice.mmsUnsupportedCode": "Unsupported code: {code}",
    "audio.newVoice.mmsChooseLanguage": "Choose a language",
    "audio.newVoice.mmsOtherCode": "Other MMS code",
    "audio.newVoice.mmsCodeLabel": "MMS code",

    // VoicePlaybackBar — the Media view's bottom playback strip.
    "audio.playbackBar.lineFallback": "Line",
    "audio.playbackBar.nothingPlaying": "Nothing playing",
    "audio.playbackBar.pressPlayToListen": "Press play to listen",
    "audio.playbackBar.noVoicedLines": "No voiced lines yet",
    "audio.playbackBar.previousLine": "Previous line",
    "audio.playbackBar.nextLine": "Next line",
    "audio.playbackBar.playAll": "Play all",
    // Media redesign, layout: the same button in the media view's top bar,
    // whose tooltip names its key.
    "audio.playbackBar.playAllSpace": "Play all (Space)",
    "audio.playbackBar.playbackSpeed": "Playback speed",
    "audio.playbackBar.unmute": "Unmute",
    "audio.playbackBar.mute": "Mute",
    // Sam, Dec 7: the play bar's settings button (speed and "Play through").
    "audio.playbackBar.playSettings": "Play settings",
    "audio.playbackBar.speedBackToNormal": "Back to 1×",
    "audio.playbackBar.playThroughChapters": "Play through chapters",
    "audio.playbackBar.playThroughChaptersOn": "When a chapter ends, Play carries on into the next one.",
    "audio.playbackBar.playThroughChaptersOff": "Play stops at the end of each chapter.",
    "audio.playbackBar.playThroughMilestones": "Play through milestones",
    "audio.playbackBar.playThroughMilestonesOn": "When a milestone ends, Play carries on into the next one.",
    "audio.playbackBar.playThroughMilestonesOff": "Play stops at the end of each milestone.",
    // AQU-2434 (review, Nov 9): the speaker's tooltip, one whole sentence for
    // each thing it can silence. It was the verb above with English words
    // glued on after it, which no translation could reach. The two bare verbs
    // above are no longer shown; they stay because the translated catalogs
    // carry them.
    "audio.playbackBar.mutePlayback": "Mute playback",
    "audio.playbackBar.unmutePlayback": "Unmute playback",
    "audio.playbackBar.muteFilmSound": "Mute the film's own sound",
    "audio.playbackBar.unmuteFilmSound": "Unmute the film's own sound",

    // CombinedBoundaryEditor — split a multi-line "Voice together" clip.
    "audio.boundaryEditor.title": "Split the combined clip by line",
    "audio.boundaryEditor.description":
      "Drag the dividers so each marker sits at the end of a line. Click a segment to hear just that line. Defaults to an even split by text length.",
    "audio.boundaryEditor.previewSegment": "Preview {snippet}",
    "audio.boundaryEditor.dividerLabel": "Divider {index}",
    "audio.boundaryEditor.loadingClip": "Loading clip…",
    "audio.boundaryEditor.saveSplits": "Save splits",

    // AudioRecordingModal — full-screen mic-recording flow.
    "audio.recordingModal.signInRequired": "Sign in to save recordings",
    "audio.recordingModal.offlineMessage":
      "You're offline — recordings can't be saved without a connection. Reconnect and try again.",
    "audio.recordingModal.micBlocked":
      "Microphone access is blocked. To record audio, allow microphone access in your browser's site settings and reload the page.",
    "audio.recordingModal.dialogTitle": "Record audio — {cellLabel}",
    "audio.recordingModal.targetWindow": "{seconds}s window",
    "audio.recordingModal.cellFallback": "Cell {index}",
    "audio.recordingModal.autoAdvanceOnTooltip":
      "Moving to the next line after each save — click to stay here",
    "audio.recordingModal.autoAdvanceOffTooltip":
      "Staying on this line after each save — click to move on automatically",
    "audio.recordingModal.autoAdvanceDisableLabel": "Stay on this line after saving",
    "audio.recordingModal.autoAdvanceEnableLabel": "Move to the next line after saving",
    "audio.recordingModal.muteBeepTooltip": "Mute countdown beep",
    "audio.recordingModal.unmuteBeepTooltip": "Enable countdown beep",
    "audio.recordingModal.muteVideoTooltip": "Mute the film",
    "audio.recordingModal.unmuteVideoTooltip": "Unmute the film",
    "audio.recordingModal.videoMutedBadge": "Muted",
    "audio.recordingModal.videoMutedWhileRecording":
      "The scene plays muted while recording so it can't bleed into your take.",
    "audio.recordingModal.videoScenePreview": "Scene for this line — plays while you record.",
    "audio.recordingModal.closeTooltip": "Close (Esc)",
    "audio.recordingModal.emptySource": "empty",
    "audio.recordingModal.readAloudLabel": "Read aloud",
    "audio.recordingModal.editTextTooltip": "Edit this text",
    "audio.recordingModal.notTranslated": "not translated",
    // COMEANDSEE slice 2 (board 81 C): a line with no text and none paired.
    "audio.recordingModal.generateWith": "Generate with {voice}",
    "audio.recordingModal.originPulled": "pulled from a reference",
    "audio.recordingModal.originTrimmed": "pulled from a reference, then trimmed",
    "audio.recordingModal.countingHint": "Recording starts in…",
    "audio.recordingModal.countingGo": "GO",
    "audio.recordingModal.recordingStatus": "Recording",
    "audio.recordingModal.overrunWarning": "Past target duration — this will overrun the cue.",
    "audio.recordingModal.nearLimitWarning":
      "Recording is 25 minutes — it will stop automatically at 30 minutes.",
    "audio.recordingModal.capturedHint": "Captured — review and save, or retake.",
    "audio.recordingModal.saveFailedNotice":
      "Saving failed — the take is safe, try Save again. ({error})",
    "audio.recordingModal.savedStatus": "Saved — moving to the next line…",
    "audio.recordingModal.idleHintPrefix": "Press",
    "audio.recordingModal.idleHintSuffix":
      "or click Start. The beep plays a 3-2-1 countdown before recording.",
    "audio.recordingModal.genericError": "Something went wrong.",
    "audio.recordingModal.errorHint": "Press Space or Start to try again.",
    "audio.recordingModal.prevCellTooltip": "Previous line (←)",
    "audio.recordingModal.prevButton": "Prev",
    "audio.recordingModal.nextCellTooltip": "Next line (→)",
    "audio.recordingModal.retakeTooltip": "Retake (Esc)",
    "audio.recordingModal.retakeButton": "Retake",
    "audio.recordingModal.stopTooltip": "Stop (Space or Esc)",
    "audio.recordingModal.startButton": "Start",
    "audio.recordingModal.generateTtsButton": "Generate TTS",
    // AQU-646: leaving the recorder with a take that was never attached.
    "audio.recordingModal.unsavedTakeTitle": "Keep this take?",
    "audio.recordingModal.unsavedTakeBody":
      "You recorded a take and haven't saved it yet. Leaving this line without saving throws it away.",
    "audio.recordingModal.discardTake": "Throw it away",
    "audio.recordingModal.saveTake": "Save take",
    "audio.recordingModal.cancelCountdown": "Cancel countdown",

    // AudioRecordingModal, AQU-646 rebuild — the film panel beside the
    // recorder, the two-row header, the per-phase notices, and the utility
    // strip along the bottom (takes / recording format / recorder settings).
    // Keys above with near-identical wording belong to the pre-rebuild layout
    // and are still translated; these are the strings the dialog renders now.
    // AQU-2575: the media view's panels' words, Hide film and Show film.
    "audio.recordingModal.collapseFilmAriaLabel": "Hide film",
    "audio.recordingModal.collapseFilmButton": "Hide film",
    "audio.recordingModal.expandFilmAriaLabel": "Show film",
    "audio.recordingModal.prevLineTooltip": "Previous line (⌥←)",
    "audio.recordingModal.nextLineTooltip": "Next line (⌥→)",
    "audio.recordingModal.veryShortWindowTitle":
      "This section is very short — you can still record, but there is barely room for anything.",
    "audio.recordingModal.lineCounter": "{index} / {total}",
    "audio.recordingModal.lineCounterWindow": "{index} / {total} · window {seconds}s",
    "audio.recordingModal.lineCounterVeryShort":
      "{index} / {total} · window {seconds}s · very short",
    "audio.tts.voicedSeveral": plural({
      one: "Voiced {count} paired line",
      other: "Voiced {count} paired lines",
    }),
    "audio.tts.voicedSeveralDetail":
      "This line is paired with several lines, so each one was given its whole text. Trim them to fit.",
    "audio.tts.mixedCharacters": plural({
      one: "{count} paired line had more than one character",
      other: "{count} paired lines had more than one character",
    }),
    "audio.tts.mixedCharactersDetail":
      "Each was voiced as the character on its first line. Check them if the wrong voice would matter.",
    "audio.tts.siblingFailed": plural({
      one: "{count} paired line could not be voiced",
      other: "{count} paired lines could not be voiced",
    }),
    "audio.tts.siblingFailedDetail":
      "The clip you played was saved. Delete it and press the button again to retry the rest.",
    "audio.tts.serverOnlyNeedsGenerate":
      "Generate audio on this line first to hear {engine} TTS.",
    "audio.tts.playbackFailed": "That voice clip couldn't be played.",
    "audio.tts.offlineBlocked": "Offline: {engine} needs a connection to generate audio.",
    "audio.tts.offlineSuggestLocal": "Offline: {engine} needs a connection. Switch this voice to the on-device MMS voice to preview it offline.",
    "audio.tts.offlinePreviewOnly": "Offline: preview with the on-device voice. The clip won't be saved.",
    "audio.tts.failedTooltip": "Couldn't generate audio — {reason}",
    "audio.recordingModal.cueReferenceLabel": "This cue:",
    "audio.recordingModal.maxDuration": "max {minutes}m",
    "audio.recordingModal.overrunNotice": "Past the window — this will overrun the cue.",
    "audio.recordingModal.nearLimitNotice":
      "Recording is {warnMinutes} minutes — it stops automatically at {hardStopMinutes}.",
    "audio.recordingModal.capturedNotice": "Captured — review, then keep or retake.",
    "audio.recordingModal.noTimedWindow": "This line has no timed window.",
    "audio.recordingModal.readyTakeCaption": "{label} · {seconds}s",
    "audio.recordingModal.trimReadout": "{start} – {end} · {length}",
    "audio.recordingModal.trimReset": "Reset trim",
    "audio.recordingModal.trimHint": "Space plays · drag a line to trim",
    "audio.recordingModal.takesDrawerTitle": "Keep the takes drawer open",
    "audio.recordingModal.takesExpand": "Show all takes",
    "audio.recordingModal.takesCollapse": "Put the takes back",
    "audio.recordingModal.uploadButton": "Upload",
    "audio.recordingModal.takesLabel": "Takes",
    "audio.recordingModal.formatLockedTooltip":
      "This take is already captured — the format applies to the next one.",
    "audio.recordingModal.formatWavTooltip":
      "Recording at full WAV quality — about three times the file size. Click to record " +
      "compressed instead.",
    "audio.recordingModal.formatCompressedTooltip":
      "Recording compressed — much smaller files, a little less detail. Click to record at " +
      "full WAV quality.",
    "audio.recordingModal.formatWavAriaLabel": "Recording format: WAV — click to record compressed",
    "audio.recordingModal.formatCompressedAriaLabel":
      "Recording format: compressed — click to record in WAV",
    // AQU-2261: the format (i)'s own name, not the export dialog's "Format".
    "audio.recordingModal.formatInfoAria": "About the recording format",
    "audio.recordingModal.settingsAriaLabel": "Recorder settings",
    "audio.recordingModal.autoAdvanceTitle": "Move on after saving a recording",
    "audio.recordingModal.countdownTitle": "Countdown",
    "audio.recordingModal.countdownInfo":
      "Counts down 3, 2, 1 before recording starts, so you can get ready. Fast, Normal and " +
      "Slow give each number half a second, a second, or a second and a half. Off starts " +
      "recording the moment you press Record.",
    "audio.recordingModal.beepInfo":
      "Plays a short beep on each number of the countdown, so you can keep your eyes on the " +
      "text. It does nothing while the countdown is off.",
    "audio.recordingModal.autoAdvanceInfo":
      "When on, saving a recording takes you to the next line, and on the last line closes " +
      "the recorder. A file you upload always stays on its line.",
    "audio.recordingModal.takesDrawerInfo":
      "When on, this line's takes are listed under the recorder, as many as fit, and the " +
      "arrow beside Takes brings up the rest. When off, only the Takes bar shows, and its " +
      "arrow brings up the list.",
    "audio.recordingModal.countdownSpeedOff": "Off",
    "audio.recordingModal.countdownSpeedFast": "Fast",
    "audio.recordingModal.countdownSpeedNormal": "Normal",
    "audio.recordingModal.countdownSpeedSlow": "Slow",
    "audio.recordingModal.beepTitle": "Countdown beep",
    "audio.recordingModal.noTakesYet": "No takes yet — record one and it lands here.",

    // RecordingVideoSurface — the film panel inside that dialog, and the
    // headphones-only control that lets its sound out.
    "audio.recordingModal.filmAriaLabel": "Film for the line being recorded",
    "audio.recordingModal.filmMuteAriaLabel": "Mute the film",
    "audio.recordingModal.filmUnmuteAriaLabel": "Unmute the film (headphones only)",
    "audio.recordingModal.filmAudibleWarning":
      "The film is not muted. Use headphones — on speakers it will be recorded into your take.",

    // TakesStrip — per-cell recorded-take management row.
    "audio.takesStrip.heading": "Takes ({count})",
    "audio.takesStrip.cleanedLabel": "Cleaned",
    "audio.takesStrip.takeFallback": "Take",
    "audio.takesStrip.renameTooltip": "Rename take",
    "audio.takesStrip.unknownLengthTooltip": "Length unknown — re-record or re-upload to fix",
    "audio.takesStrip.pendingSyncTooltip": "Saving — kept safe on this device until it syncs",
    "audio.takesStrip.syncFailedTooltip":
      "Couldn't save to the server — this take is still on this device. Retry to send it again.",
    "audio.takesStrip.syncFailedRetry": "Not saved — retry",
    "audio.takesStrip.recordedByBadge": "{date} · {author}",
    "audio.takesStrip.recordedLabel": "Recorded",
    "audio.takesStrip.generatedLabel": "Generated",
    "audio.takesStrip.recordedByTooltip": "Recorded {datetime} by {author}",
    "audio.takesStrip.generatedByTooltip": "Generated {datetime} by {author}",
    "audio.takesStrip.textDriftBadge": "Text changed",
    "audio.takesStrip.textDriftTooltip":
      "Recorded {date}, when this line read: “{text}”. The text has changed since — " +
      "re-record to match, or keep this take if you are reviewing the older wording.",
    "audio.takesStrip.playTakeTooltip": "Play take",
    "audio.takesStrip.removeNoiseTooltip": "Remove noise (adds a cleaned take)",
    "audio.takesStrip.revertTooltip": "Revert to the original recording",
    "audio.takesStrip.activeTakeTooltip": "Active take",
    "audio.takesStrip.useTakeTooltip": "Use this take",
    "audio.takesStrip.deleteTakeTooltip": "Delete take",

    // VoiceLibraryPanel — the Voices sidebar (select / assign / manage cast).
    "audio.library.searchPlaceholder": "Search voices…",
    "audio.library.noVoicesYet": "No voices yet",
    "audio.library.rowHint": "Click to select · drag onto a line to assign",
    "audio.library.narratorHint":
      "Narrator — lines without an explicit speaker use this voice.",
    "audio.library.moreActionsLabel": "More voice actions",
    "audio.library.moreTooltip": "More",
    "audio.library.setNarrator": "Make narrator",
    "audio.library.voicedStats": "{voiced}/{assigned} voiced",
    "audio.library.noLinesYet": "no lines yet",
    "audio.library.cloneEngineLabel": "Clone",
    "audio.library.characterEngineLabel": "Character",
    "audio.library.customEngineLabel": "Custom",
    "audio.library.trainingEngineLabel": "Training",
    "audio.library.trainingFailedLabel": "Training failed",
    // AQU-3007: export a voice's settings to a .txt file.
    "audio.library.exportSettings": "Export settings…",

    // A plain "Replace" button (GenerateOverwriteDialog, onboarding's saved
    // key, the Clone voice tab's clip).
    "audio.clone.replaceButton": "Replace",
    // VoiceCloneSection — record/upload the short clip an Inworld quick clone
    // is made from (Clone voice tab).
    "audio.clone.activeBadge": "Active",
    "audio.clone.needsContext":
      "Open this from a project workspace to record or upload a reference clip.",
    "audio.clone.stopRecordingButton": "Stop ({seconds}s)",
    "audio.clone.recordButton": "Record reference",
    "audio.clone.uploadButton": "Upload audio",
    "audio.clone.dropzoneTitle": "Add a reference clip",
    "audio.clone.dropzoneHint": "5–15 seconds of one clear speaker, with no music or background noise.",
    "audio.clone.dropzoneDrop": "Drop to use as the reference",
    "audio.clone.errorNotAudio": "That file isn't audio. Use a short recording.",
    "audio.clone.errorNoContext": "No project context for upload.",
    "audio.clone.errorTooLarge": "Reference clip too large (max 8 MB). Use a few seconds.",
    "audio.clone.previewTooltip": "Preview reference clip",
    "audio.clone.previewFailed": "Preview failed",

    // AudioBulkProgressBanner — batch transcribe-all / synth-all progress.
    "audio.bulkProgress.cancelTooltip": "Cancel batch",
    "audio.bulkProgress.changingVoices": "Changing voices",
    "audio.changeVoice.batchDone": plural({
      one: "Changed the voice of {count} take",
      other: "Changed the voice of {count} takes",
    }),
    "audio.changeVoice.batchFailed": plural({
      one: "{count} take could not be converted; its cell shows why.",
      other: "{count} takes could not be converted; their cells show why.",
    }),
    "audio.changeVoice.batchSkippedNotTrained": plural({
      one: "{count} cell was skipped because its voice has no trained voice model.",
      other: "{count} cells were skipped because their voice has no trained voice model.",
    }),
    // AQU-2499 (review, Nov 9): lines that share one recording with others.
    // Said before the run (the confirmation) and after it (the toast), so it
    // is in the present tense, true in both.
    "audio.changeVoice.batchSkippedShared": plural({
      one: "{count} line stays as it is: it shares its recording with other lines, and Change voice can't re-voice one line of a shared recording yet.",
      other: "{count} lines stay as they are: each shares its recording with other lines, and Change voice can't re-voice one line of a shared recording yet.",
    }),
    // AQU-1681: hosted transcription allows 60 requests per 15 minutes; a
    // batch that reaches it waits and carries on by itself.
    "audio.bulkProgress.waitingForLimit": "Transcription limit reached, continuing at {time}",
    // AQU-2836: the connection went; the batch goes on by itself when it is back.
    "audio.bulkProgress.waitingForConnection": "Waiting for connection…",
    // AQU-2375: the end of a transcription run says how many rows landed and
    // how many did not, and a run a page reload stopped is carried on.
    "audio.transcribeRun.progressSections": plural({
      one: "Transcribing {count} section of \"{name}\"…",
      other: "Transcribing {count} sections of \"{name}\"…",
    }),
    "audio.transcribeRun.progressRecordings": plural({
      one: "Transcribing {count} recording…",
      other: "Transcribing {count} recordings…",
    }),
    "audio.transcribeRun.progressCount": "Transcribing — {done} of {count} done…",
    "audio.transcribeRun.carryingOn": "Carrying on transcribing \"{name}\" after the page reloaded — {done} of {count} done…",
    "audio.transcribeRun.waitingForFile":
      "Transcribing \"{name}\" stopped when the page reloaded, at {done} of {count}. It carries on when you open \"{name}\".",
    "audio.transcribeRun.waitingForLanguage":
      "Transcribing \"{name}\" stopped when the page reloaded, at {done} of {count}. It was started in {language}, and carries on when you open this file in {language}.",
    "audio.transcribeRun.doneSections": plural({
      one: "Transcribed {count} section of \"{name}\".",
      other: "Transcribed {count} sections of \"{name}\".",
    }),
    "audio.transcribeRun.doneRecordings": plural({
      one: "Transcribed {count} recording.",
      other: "Transcribed {count} recordings.",
    }),
    "audio.transcribeRun.partialSections": plural({
      one: "Transcribed {done} of {count} section of \"{name}\".",
      other: "Transcribed {done} of {count} sections of \"{name}\".",
    }),
    "audio.transcribeRun.partialRecordings": plural({
      one: "Transcribed {done} of {count} recording.",
      other: "Transcribed {done} of {count} recordings.",
    }),
    "audio.transcribeRun.failedAllNamed": "Couldn't transcribe \"{name}\": {reason}",
    "audio.transcribeRun.failedAll": "Couldn't transcribe: {reason}",
    "audio.transcribeRun.stopped": "Transcription stopped — {done} of {count} done.",
    "audio.transcribeRun.failedSome": plural({
      one: "{count} couldn't be transcribed: {reason}",
      other: "{count} couldn't be transcribed. The first one said: {reason}",
    }),
    // Sam, Nov 12: AQU-2521's reason, in the one closing message.
    "audio.transcribeRun.heardNothing": plural({
      one: "{count} had nothing to transcribe.",
      other: "{count} had nothing to transcribe.",
    }),
    "audio.transcribeRun.retry": plural({
      one: "Retry {count}",
      other: "Retry the {count}",
    }),
    // AQU-2426 × AQU-2375: one line's words (Import and transcribe…, Split
    // into lines… › At sentences, with words), a window of at most a minute
    // at a time, kept as they land.
    "audio.lineWords.progress": plural({
      one: "Transcribing \"{name}\" to find its lines — {done} of {count} minute…",
      other: "Transcribing \"{name}\" to find its lines — {done} of {count} minutes…",
    }),
    "audio.lineWords.partial": plural({
      one: "Transcribed {done} of {count} minute of \"{name}\".",
      other: "Transcribed {done} of {count} minutes of \"{name}\".",
    }),
    "audio.lineWords.staysWhole": "It stays one line, with the words it has, until every minute is transcribed.",
    "audio.lineWords.stopping": "Stopping \"{name}\" after this minute…",
    // AQU-2837: before the first minute is sent, the recording (often a
    // film) is read: downloaded when it is not on this device, then decoded.
    "audio.lineWords.reading": "Reading \"{name}\"…",
    "audio.lineWords.readingBytes": "{received} of {total}",
    "audio.lineWords.preparing": "Getting the sound ready…",
    "audio.lineWords.readStopped": "Stopped. \"{name}\" is still one line.",
    "audio.lineWords.stopped": plural({
      one: "Stopped transcribing \"{name}\" — {done} of {count} minute done.",
      other: "Stopped transcribing \"{name}\" — {done} of {count} minutes done.",
    }),
    "audio.lineWords.stoppedKept": "It is still one line. The words so far are kept, so transcribing it again sends only the rest.",
    "audio.lineWords.transcribeRest": "Transcribe the rest",
    "audio.lineWords.readyAfterReload":
      "Finished transcribing \"{name}\" after the page reloaded. Its words are on the line, and Split into lines… › At sentences, with words uses them at no cost.",
    "audio.lineWords.dialogPartial": plural({
      one: "{done} of {count} minute is transcribed. The rest couldn't be: {reason} Transcribing again sends only the rest; the words so far stay on the line.",
      other: "{done} of {count} minutes are transcribed. The rest couldn't be: {reason} Transcribing again sends only the rest; the words so far stay on the line.",
    }),

    // BatchVoiceDialog (AQU-1722) — "Generate voice" on the selection bar:
    // speak every selected line in one chosen voice.
    "audio.batchVoice.title": "Generate voice",
    "audio.batchVoice.tooltip": "Generate a take for each of {count} selected lines, in one voice",
    "audio.batchVoice.needTranslated": "Select at least one translated line",
    "audio.batchVoice.voiceLabel": "Voice to use",
    "audio.batchVoice.existingLabel": "Lines that already have generated audio",
    "audio.batchVoice.existingSkip": "Leave them as they are",
    "audio.batchVoice.existingSkipHint": "Their current take is kept and no credits are spent on them.",
    "audio.batchVoice.existingOverwrite": "Generate them again",
    "audio.batchVoice.existingOverwriteHint":
      "Adds a new take in the chosen voice and plays that instead. The earlier take stays in the line's history.",
    "audio.batchVoice.estimate": plural(
      {
        one: "{count} line · about {words} words · about {credits}",
        other: "{count} lines · about {words} words · about {credits}",
      },
      "count",
    ),
    "audio.batchVoice.allowanceExhausted":
      "Your word allowance for this period is used up, so none of these lines can be generated yet.",
    "audio.batchVoice.allowancePartial": plural(
      {
        one: "{count} line is past your remaining word allowance and will not be generated.",
        other: "{count} lines are past your remaining word allowance and will not be generated.",
      },
      "count",
    ),
    "audio.batchVoice.skipParatext": plural(
      { one: "{count} heading skipped", other: "{count} headings skipped" },
      "count",
    ),
    "audio.batchVoice.skipNoText": plural(
      {
        one: "{count} line skipped — not translated yet",
        other: "{count} lines skipped — not translated yet",
      },
      "count",
    ),
    "audio.batchVoice.skipHasAudio": plural(
      {
        one: "{count} line skipped — it already has generated audio",
        other: "{count} lines skipped — they already have generated audio",
      },
      "count",
    ),
    "audio.batchVoice.skipInFlight": plural(
      {
        one: "{count} line skipped — already generating",
        other: "{count} lines skipped — already generating",
      },
      "count",
    ),
    "audio.batchVoice.skipOverAllowance": plural(
      {
        one: "{count} line skipped — past your word allowance",
        other: "{count} lines skipped — past your word allowance",
      },
      "count",
    ),
    "audio.batchVoice.skipDeclined": plural(
      {
        one: "{count} line skipped — the voice model download was declined",
        other: "{count} lines skipped — the voice model download was declined",
      },
      "count",
    ),
    "audio.batchVoice.generate": plural(
      {
        one: "Generate {count} line in {voice}",
        other: "Generate {count} lines in {voice}",
      },
      "count",
    ),
    "audio.batchVoice.doneTitle": plural(
      { one: "Generated {count} line", other: "Generated {count} lines" },
      "count",
    ),
    "audio.batchVoice.partialTitle": plural(
      {
        one: "Generated {count} line — some did not finish",
        other: "Generated {count} lines — some did not finish",
      },
      "count",
    ),
    "audio.batchVoice.failedTitle": "Couldn't generate voice for these lines",
    "audio.batchVoice.offline": "You're offline. Generating voice for these lines needs a connection.",
    "audio.batchVoice.moreFailures": plural(
      { one: "{count} more failure", other: "{count} more failures" },
      "count",
    ),
    "audio.batchVoice.stoppedAtCap": plural(
      {
        one: "Stopped at your AI budget — {count} line was not attempted",
        other: "Stopped at your AI budget — {count} lines were not attempted",
      },
      "count",
    ),
    "audio.batchVoice.cancelledRest": plural(
      {
        one: "Canceled — {count} line was not attempted",
        other: "Canceled — {count} lines were not attempted",
      },
      "count",
    ),
    "audio.batchVoice.skippedTotal": plural(
      { one: "{count} line skipped", other: "{count} lines skipped" },
      "count",
    ),

    // GEMINI_TTS_VOICES (tts-providers.ts) — tone/character description for
    // each named Gemini voice. Several voices share the same description
    // (Google's own catalog repeats these words across voices), so this is
    // one key per DISTINCT description, not one per voice.
    "audio.voice.bright": "Bright",
    "audio.voice.upbeat": "Upbeat",
    "audio.voice.informative": "Informative",
    "audio.voice.firm": "Firm",
    "audio.voice.excitable": "Excitable",
    "audio.voice.youthful": "Youthful",
    "audio.voice.breezy": "Breezy",
    "audio.voice.easyGoing": "Easy-going",
    "audio.voice.breathy": "Breathy",
    "audio.voice.clear": "Clear",
    "audio.voice.smooth": "Smooth",
    "audio.voice.gravelly": "Gravelly",
    "audio.voice.soft": "Soft",
    "audio.voice.even": "Even",
    "audio.voice.mature": "Mature",
    "audio.voice.forward": "Forward",
    "audio.voice.friendly": "Friendly",
    "audio.voice.casual": "Casual",
    "audio.voice.gentle": "Gentle",
    "audio.voice.lively": "Lively",
    "audio.voice.knowledgeable": "Knowledgeable",
    "audio.voice.warm": "Warm",

    // TTS_PROVIDER_INFOS (tts-providers.ts) — one-line explanatory hint per
    // TTS engine, shown as a tooltip on the engine picker card in
    // NewVoiceModal. (Each engine's `title`/`shortTitle` stays plain English —
    // it is the engine's brand name — so only the hint sentence is keyed here.)
    "audio.provider.inworldHint":
      "Runs on our servers. Standard uses Inworld TTS 2 Flash; Highest uses Inworld TTS 2. No API key needed; usage counts toward your AI allowance.",
    "audio.provider.geminiHint": "Bring your own Google AI key. High-quality voices you can describe in words.",

    // ElevenLabs engine (AQU-2299, bring-your-own-key): connect card, voice
    // browser, model + settings, cloning, and its error popovers.
    "audio.provider.elevenLabsHint": "Bring your own ElevenLabs key. Expressive voices in many languages, instant cloning and speech-to-speech.",
    "audio.elevenLabs.connectTitle": "Connect ElevenLabs",
    "audio.elevenLabs.keyPlaceholder": "Paste your ElevenLabs API key",
    "audio.elevenLabs.keyAriaLabel": "ElevenLabs API key",
    "audio.elevenLabs.connectButton": "Connect",
    "audio.elevenLabs.keyStaysOnDevice": "Stays on this device",
    "audio.elevenLabs.getKey": "Get a key",
    "audio.elevenLabs.disconnect": "Disconnect",
    "audio.elevenLabs.restrictedKeyNeeds": "A restricted key needs:",
    "audio.elevenLabs.permissionOptional": "optional",
    "audio.elevenLabs.permission.textToSpeech": "Reads lines aloud and plays voice previews.",
    "audio.elevenLabs.permission.speechToSpeech": "Re-voices a recording with Change voice.",
    "audio.elevenLabs.permission.voices": "Lists your voices, searches the voice library, adds library voices and clones voices.",
    "audio.elevenLabs.permission.models": "Lists the speech models you can pick.",
    "audio.elevenLabs.permission.user": "Shows the characters you have left and whether your plan can clone. Without it the key still works.",
    "audio.elevenLabs.accountUnavailable": "Couldn't check your ElevenLabs account.",
    "audio.elevenLabs.checkingAccount": "Checking your account\u2026",
    "audio.elevenLabs.charactersLeft": "{left} characters left",
    "audio.elevenLabs.connectedNoQuota": "Connected",
    "audio.elevenLabs.connectedNoQuotaHint": "This key can't read your ElevenLabs account, so the characters left aren't shown.",
    "audio.elevenLabs.searchPlaceholder": "Search your voices",
    "audio.elevenLabs.searchAriaLabel": "Search ElevenLabs voices",
    "audio.elevenLabs.categoryPremade": "Premade",
    "audio.elevenLabs.categoryCloned": "Cloned",
    "audio.elevenLabs.categoryDesigned": "Designed",
    "audio.elevenLabs.categoryProfessional": "Professional",
    "audio.elevenLabs.loadingVoices": "Loading voices",
    "audio.elevenLabs.noVoices": "No voices match.",
    "audio.elevenLabs.loadMore": "Show more voices",
    "audio.elevenLabs.playPreviewAriaLabel": "Play a preview of {name}",
    "audio.elevenLabs.pausePreviewAriaLabel": "Pause the preview of {name}",
    "audio.elevenLabs.selectVoiceAriaLabel": "Use {name}",
    "audio.elevenLabs.modelLabel": "Model",
    "audio.elevenLabs.modelProject": "Project's model ({model})",
    "audio.elevenLabs.projectModelLabel": "ElevenLabs model",
    "audio.elevenLabs.projectModelHelp": "Every ElevenLabs voice in this project speaks with this model. A voice can choose its own under Adjust.",
    "audio.elevenLabs.modelMultilingualV2": "Most natural; best for long narration",
    "audio.elevenLabs.modelV4": "Most emotive; reads tags like [whispers]",
    "audio.elevenLabs.modelV3": "Expressive delivery; reads tags like [whispers]",
    "audio.elevenLabs.modelFlash": "Fastest and cheapest; good for drafts",
    "audio.elevenLabs.stability": "Stability",
    "audio.elevenLabs.speed": "Speed",
    "audio.elevenLabs.stopPreview": "Stop",
    "audio.elevenLabs.previewSample": "In the beginning was the Word, and the Word was with God.",
    "audio.elevenLabs.errorVoiceRequired": "Pick an ElevenLabs voice.",
    "audio.elevenLabs.clonePlanNote": "Your ElevenLabs plan can't clone voices. Upgrade it in ElevenLabs to clone.",
    "audio.elevenLabs.cloneRecordingTips": "One speaker, clean speech \u00b7 up to 20 MB per file",
    "audio.elevenLabs.cloneFromLines": "or use this project's recordings",
    "audio.elevenLabs.cloneFromLinesAriaLabel": "Lines with a take",
    "audio.elevenLabs.cloneMinimumHint": "{seconds} s minimum",
    "audio.elevenLabs.cloneRecommendedHint": "1–2 min sounds best",
    "audio.elevenLabs.cloneGreatHint": "Plenty for a good clone",
    "audio.elevenLabs.cloning": "Cloning…",
    "audio.elevenLabs.cloneButton": "Clone voice",
    "audio.elevenLabs.cloneNameFirst": "Name the voice above first.",
    "audio.elevenLabs.cloneCard": "Clone a voice",
    "audio.elevenLabs.cloneTotal": "Total {duration}",
    "audio.elevenLabs.adjust": "Adjust",
    "audio.elevenLabs.hearIt": "Hear it",

    // Clip inspector, Add a voice and Make speech: the Voices rail's own panels (AQU-2577).
    "audio.inspector.title": "This clip",
    "audio.inspector.backToVoices": "Back to all voices",
    "audio.inspector.takeGone": "This clip is no longer on the line.",
    "audio.inspector.recording": "A person's recording",
    "audio.inspector.playTake": "Play this take",
    "audio.inspector.pauseTake": "Pause this take",
    "audio.inspector.howMade": "How this was made",
    "audio.inspector.stepRecorded": "Recorded by a person",
    "audio.inspector.stepSpoken": "Spoken by {name}",
    "audio.inspector.stepRevoiced": "Changed into {name}'s voice",
    "audio.inspector.removedVoice": "a removed voice",
    "audio.inspector.delivery": "How it is spoken",
    "audio.inspector.deliveryNeedsElevenLabs": "Speed, expressiveness and tags can be set for ElevenLabs voices. {name} is not one.",
    "audio.inspector.scope": "Use these settings for",
    "audio.inspector.scopeLine": "Only this line",
    "audio.inspector.scopeVoice": "All {name} lines",
    "audio.inspector.expressiveness": "Expressiveness",
    "audio.inspector.closeness": "Stay close to voice",
    "audio.inspector.characterVoice": "{name}'s voice",
    "audio.inspector.characterVoiceNote": "Used whenever a line is changed into {name}'s voice. Regenerate to hear it on this line.",
    "audio.inspector.tags": "Tags on this line",
    "audio.inspector.otherTag": "Other…",
    "audio.inspector.otherTagAriaLabel": "A tag of your own",
    "audio.inspector.otherTagPlaceholder": "e.g. slowly",
    "audio.inspector.tagsNote": "Tags are performed, not read out. They are never part of the translation.",
    "audio.inspector.tagsNeedModel": "{name} uses {model}, which would read a tag aloud, so tags are left out.",
    "audio.inspector.useTagModel": "Use Eleven v4 for this voice",
    "audio.inspector.regenerate": "Regenerate this line",
    "audio.inspector.hearItFirst": "Hear it first",
    "audio.inspector.voice": "Voice for this line",
    "audio.inspector.lineVoice": "This line's voice is {name}.",
    "audio.inspector.useVoice": "Use {name} for this line",
    "audio.inspector.newVoiceFromTake": "Train a voice from this",
    "audio.addVoice.title": "Add a voice",
    "audio.addVoice.searchPlaceholder": "Search voices",
    "audio.addVoice.onlyLanguage": "Only {language}",
    "audio.addVoice.account": "In your ElevenLabs account",
    "audio.addVoice.library": "ElevenLabs voice library",
    "audio.addVoice.inProject": "Already in this project",
    "audio.addVoice.addAriaLabel": "Add {name} to this project",
    "audio.addVoice.makeNew": "Or make a new one",
    "audio.addVoice.cloneTitle": "Clone a real speaker",
    "audio.addVoice.cloneBody": "From a short clip of one person. Ready in about a minute.",
    "audio.addVoice.designTitle": "Pick or describe a voice",
    "audio.addVoice.designBody": "Ready-made voices from other engines, or one designed from a description.",
    "audio.addVoice.trainTitle": "Train a voice on Aquilla",
    "audio.addVoice.trainBody": "5 to 60 minutes of one speaker. Ready in about 45 minutes. No ElevenLabs key needed.",
    "audio.addVoice.consentNote": "Cloning or training a real person asks your organization to confirm their consent first.",
    "audio.makeSpeech.title": "Make speech",
    "audio.makeSpeech.ghost": "Pick this line to make its speech. Shift-click to pick several.",
    "audio.makeSpeech.makingLine": "Making this line's speech…",
    "audio.makeSpeech.selectedCount": plural({
      one: "{count} line selected",
      other: "{count} lines selected",
    }),
    "audio.makeSpeech.noLines": "No lines selected. Click a line on the timeline.",
    "audio.makeSpeech.shiftHint": "Shift-click more lines on the timeline to add them.",
    "audio.makeSpeech.translateNone": "All these lines are already translated.",
    "audio.makeSpeech.translateSome": plural({
      one: "{count} line isn't translated yet. It's translated first, and you check it before any speech is made.",
      other: "{count} lines aren't translated yet. They're translated first, and you check them before any speech is made.",
    }),
    "audio.makeSpeech.step1": "Translate first",
    "audio.makeSpeech.step2": "Speak it",
    "audio.makeSpeech.readerAriaLabel": "The voice that reads the selected lines",
    "audio.makeSpeech.speedOwn": "Voice default",
    "audio.makeSpeech.speedReset": "Go back to the voice's own speed",
    "audio.makeSpeech.tags": "Tags on these lines",
    "audio.makeSpeech.tagsSomeSkipped": "Tags are performed, not read out. A voice whose model would read a tag aloud says the line without it.",
    "audio.makeSpeech.step3": "Clone",
    "audio.makeSpeech.cloneToggle": "Clone into another voice",
    "audio.makeSpeech.cloneOff": "The lines stay in the voice above.",
    "audio.makeSpeech.cloneNoVoices": "No voice here can be cloned into. Train a voice or add an ElevenLabs voice first.",
    "audio.makeSpeech.characterAriaLabel": "The voice to clone into",
    "audio.makeSpeech.run": plural({
      one: "Make speech for {count} line",
      other: "Make speech for {count} lines",
    }),
    "audio.makeSpeech.newTakeNote": "Each line gets a new take. Recordings people made are kept.",
    "audio.makeSpeech.progress": "This run",
    "audio.makeSpeech.progressCount": "{done} of {total} done",
    "audio.makeSpeech.stateWaiting": "In the queue",
    "audio.makeSpeech.stateReview": "Translated — check it",
    "audio.makeSpeech.stateSkipped": "No text to speak",
    "audio.makeSpeech.stateFailed": "Failed",
    "audio.makeSpeech.noReason": "no reason was given.",
    "audio.makeSpeech.translateUnavailable": "AI translation isn't set up for this project. Check the AI settings.",
    "audio.makeSpeech.saveUnavailable": "Your edit couldn't be saved here. Edit the line in the text view.",
    "audio.makeSpeech.cloneVoiceGone": "The voice to clone into was removed from this project.",
    "audio.makeSpeech.cloneNoTake": "The spoken take didn't arrive in time, so there was nothing to clone. Try again.",
    "audio.makeSpeech.cloneNotCloneable": "{name} can read text but can't be cloned into. Pick a trained or ElevenLabs voice.",
    "audio.makeSpeech.blockedElevenLabsKey": "{name} needs your ElevenLabs key. Connect it under Add a voice.",
    "audio.makeSpeech.blockedGeminiKey": "{name} needs a Gemini API key. Add one in project settings.",
    "audio.makeSpeech.blockedTraining": "{name} is still training.",
    "audio.makeSpeech.blockedTrainingFailed": "{name} didn't finish training. Train it again to use it.",
    "audio.makeSpeech.blockedLanguage": "{name} speaks {language}, not the language of these lines.",
    "audio.makeSpeech.noUsableVoice": "None of these voices can speak these lines yet.",
    "audio.makeSpeech.reviewTitle": plural({
      one: "Check the translation",
      other: "Check the translations",
    }),
    "audio.makeSpeech.reviewBody": "The voice reads exactly this text. Fix anything that's wrong first.",
    "audio.makeSpeech.reviewConfirm": "Make speech",
    "audio.makeSpeech.reviewCancel": "Stop here",
    "audio.makeSpeech.stepTranslating": "Translating",
    "audio.makeSpeech.stepSpeaking": "Speaking",
    "audio.makeSpeech.stepRevoicing": "Cloning",
    "audio.aiError.elevenLabsNoKeyTitle": "ElevenLabs key needed",
    "audio.aiError.elevenLabsNoKeyBody": "This voice uses ElevenLabs with your own API key, and this device has none. Connect your key in the Voice Studio (edit the voice) or in Project settings → Voice.",
    "audio.aiError.elevenLabsInvalidKeyTitle": "ElevenLabs rejected your key",
    "audio.aiError.elevenLabsInvalidKeyBody": "Check the key in your ElevenLabs account, then disconnect and connect it again.",
    "audio.aiError.elevenLabsMissingPermissionTitle": "Your ElevenLabs key isn't allowed to do that",
    "audio.aiError.elevenLabsMissingPermissionBody": "This ElevenLabs key is restricted and is missing the permission \u201c{permission}\u201d. In ElevenLabs, edit the key to allow it, then try again.",
    "audio.aiError.elevenLabsMissingPermissionUnnamedBody": "This ElevenLabs key is restricted and is missing a permission this needs. In ElevenLabs, edit the key's permissions, then try again.",
    "audio.aiError.elevenLabsQuotaTitle": "Out of ElevenLabs characters",
    "audio.aiError.elevenLabsQuotaBody": "Your ElevenLabs account has used this period's characters. Upgrade your ElevenLabs plan or wait for it to reset.",
    "audio.aiError.elevenLabsCloneNotAllowedTitle": "Cloning isn't on your ElevenLabs plan",
    "audio.aiError.elevenLabsCloneNotAllowedBody": "Instant voice cloning needs a paid ElevenLabs plan. Upgrade in ElevenLabs, or use one of your existing voices.",
    "audio.aiError.elevenLabsRateLimitedTitle": "ElevenLabs is busy",
    "audio.aiError.elevenLabsRateLimitedBody": "Too many ElevenLabs requests at once for your account. Wait a moment and try again.",
    "audio.aiError.elevenLabsFailedTitle": "ElevenLabs couldn't do that",
    "audio.aiError.elevenLabsFailedBody": "ElevenLabs didn't complete the request. Try again; if it keeps failing, check the voice still exists in your ElevenLabs account.",
    "audio.provider.mmsHintSherpa": "Local browser voices loaded from the Sherpa-ONNX MMS mirror.",
    "audio.provider.mmsHintHosted": "Local browser voices loaded from hosted MMS models.",
    "audio.provider.mmsHintFallback": "Local browser voices for supported MMS languages.",

    // CastGutterVoice — the small per-row character/voice avatar in the
    // stacked media lens' text-table gutter.
    "audio.castGutter.namedTooltip": "{castName} — voiced by {voiceName}",
    "audio.castGutter.defaultTooltip": "{voiceName} — default (no one cast yet)",
    "audio.castGutter.chooseCharacterAriaLabel": "{tooltip}. Choose a character",
    "audio.castGutter.noCharacter": "No character",
    "audio.castGutter.addVoice": "Add a voice…",
    "audio.castGutter.recordingTooltip": "{label} · pick a voice to re-voice it",
    "audio.castGutter.cameraTooltip": "{label} · {camera}",

    // useCellAudio — errors surfaced while loading/streaming a cell's audio.
    "audio.error.noAttachment": "No audio attachment on this cell",
    "audio.error.legacyLfsUnsupported": "Unsupported audio URL (legacy LFS): {url}",
    "audio.error.notSignedIn": "Not signed in",
    "audio.error.notAvailableOffline": "Not available offline",
    "audio.error.recordingDeleted": "This audio recording has been deleted and cannot be played.",
    "audio.error.streamingFailed": "Playback failed — the media source could not be streamed.",

    // play-queue — multi-cell playback queue error, shown in VoicePlaybackBar.
    "audio.error.queueLoadFailed": "Audio failed to load",
    // play-queue — AQU-2501: playback waited for part of a line that never
    // arrived (or will not play), and carried on without it.
    "audio.hold.skipped": "Part of {line} didn't load in time, so playback went on without it.",
    "audio.hold.lineNumber": "line {n}",
    "audio.hold.tapToHear": "Your device paused the sound. Press Play to carry on.",

    // transcribe.ts — guard-clause errors before a per-cell transcription
    // attempt starts, categorized and shown via CellTranscribeBadge.
    "audio.error.noDownloadableAudio":
      "This recording has no downloadable audio yet. Try again after it finishes syncing.",
    "audio.error.notTranscribableLocation": "This audio isn't stored in a transcribable location.",
    "audio.error.signInToTranscribe": "Sign in to transcribe audio.",

    // ai-consent.ts — display name of each heavy in-browser AI model, shown
    // in the first-run download-consent dialog (AiModelConsentDialog).
    "audio.consent.whisperLabel": "Whisper (transcription)",
    "audio.consent.mmsLabel": "MMS (multilingual TTS)",
    // Shared compact + Learn more copy (consent prompt, onboarding checklist,
    // Preferences → Local models). AQU-1211: tell the operator what they get
    // and when, without unexplained "word-level timing" / "scrub" / "karaoke".
    "audio.consent.whisper.short":
      "After you save a recording, this device transcribes it automatically. The spoken words then light up in the cell as the recording plays. Recordings never leave this device.",
    "audio.consent.whisper.learnMore":
      "A transcript preview under the cell shows whether the recording matches your text, differs " +
      "from it (on a line with no text yet, you can use the transcript as the text), or that you " +
      "edited after recording.\n\n{modifier}+click a word in the cell itself — not the transcript preview — to " +
      "jump playback there. A plain click in the cell still places the cursor.\n\nManage or remove " +
      "this model later in Preferences → On-device AI models.",
    "audio.consent.mms.short":
      "Reads the cell's text aloud on this device in many languages. Your text isn't sent to any server.",
    "audio.consent.mms.learnMore":
      "Each language is downloaded the first time you use it. Manage or remove this model later in " +
      "Preferences → On-device AI models.",

    // ai-error.ts categorizeAiError() — plain-language heading for each
    // failure category, shown as the popover title (InlineAiError et al.).
    "audio.aiError.dailyLimitTitle": "Daily AI limit reached",
    "audio.aiError.modelNotAvailableTitle": "Model not available",
    "audio.aiError.tooLargeTitle": "Too much text for this model",
    "audio.aiError.protectedFormatTitle": "Protected formatting stopped this draft",
    "audio.aiError.geminiKeyRequiredTitle": "Gemini API key required",
    "audio.aiError.openRouterKeyRequiredTitle": "OpenRouter API key required",
    "audio.aiError.geminiFailedTitle": "Gemini TTS failed",
    "audio.aiError.inworldNotConfiguredTitle": "Inworld TTS isn't configured",
    "audio.aiError.inworldFailedTitle": "Inworld TTS failed",
    "audio.aiError.creditCapTitle": "AI credit allowance used up",
    "audio.aiError.voiceConvertNotConfiguredTitle": "Voice conversion isn't set up",
    "audio.aiError.voiceConvertFailedTitle": "Voice conversion failed",
    "audio.aiError.voiceConvertSlowTitle": "The voice service was starting up",
    "audio.aiError.voiceConvertSlowBody": "It took too long to answer, which usually means it had been idle. Try again; the next one is usually quick.",
    "audio.aiError.signInRequiredTitle": "Sign in required",
    "audio.aiError.gitProjectUnsupportedTitle": "Not yet supported on Git projects",
    "audio.aiError.nothingToReadTitle": "Nothing to read aloud",
    "audio.aiError.translationNotConfiguredTitle": "Translation not configured",
    "audio.aiError.ttsNotConfiguredTitle": "Voice generation isn't set up",
    "audio.aiError.translationFailedTitle": "Translation failed",
    "audio.aiError.networkTitle": "Network error",
    "audio.aiError.modelLoadFailedTitle": "Couldn't load model",
    "audio.aiError.audioFormatUnsupportedTitle": "Audio format not supported",
    "audio.aiError.timedOutTitle": "The request timed out",
    "audio.aiError.rateLimitedTitle": "Too many requests right now",
    "audio.aiError.providerUnavailableTitle": "The AI service is unavailable",
    "audio.aiError.providerRejectedTitle": "The AI provider rejected this request",
    "audio.aiError.unknownTitle": "Something went wrong",
    // AQU-510: the BODY of each AI failure. The titles above were localized by
    // AQU-891; the bodies stayed English literals, so the sentence a translator
    // actually reads to decide what to do was the untranslated half.
    "audio.aiError.dailyLimitBody":
      "Daily AI limit reached — resets at midnight UTC. Try again tomorrow, or switch this project to a custom AI provider.",
    // AQU-1869: the platform-wide spend ceiling, not the user's own quota.
    "audio.aiError.spendCeilingBody":
      "Hosted AI is paused for the rest of the day — the platform reached its daily AI spend ceiling. It resets at midnight UTC. Nothing is wrong with your project; your own work is unaffected. To keep going now, switch this project to a custom AI provider in Project settings.",
    "audio.aiError.tooLargeBody":
      "This request was larger than the selected model can handle. Draft fewer cells at once, lower the number of examples in AI settings, or pick a model with a larger context window.",
    // AQU-1964: a draft refused for changing a protected IDML anchor. The
    // refusal is correct; the silence was the bug.
    "audio.aiError.protectedFormatBody":
      "The AI draft changed formatting this document protects, so it was discarded and nothing was saved. Draft the cell again, or type the translation yourself around the protected part. The technical detail below names the protected part of the file.",
    "audio.aiError.geminiKeyRequiredBody":
      "Add a Gemini API key to use this Gemini voice, or switch the line to Inworld TTS (hosted, no key) or a local MMS engine.",
    "audio.aiError.geminiFailedBody":
      "Gemini couldn't generate this line. Check the API key, or switch this voice to Inworld TTS.",
    "audio.aiError.translationNotConfiguredBody":
      "Set up an AI provider for this project before generating voice on untranslated cells.",
    "audio.aiError.ttsNotConfiguredBody":
      "Switch this project to a local MMS voice, which runs in the browser, or ask an administrator to configure the server voice service.",
    "audio.aiError.networkBody":
      "Check your connection and try again. Local voices keep working offline once their model is downloaded.",
    "audio.aiError.audioFormatUnsupportedBody": "Try uploading a .wav, .mp3, or .ogg file.",
    "audio.aiError.timedOutBody":
      "The AI provider took too long to respond. Try again — if it keeps happening, send a smaller request or switch models.",
    "audio.aiError.rateLimitedBody":
      "The AI provider is rate-limiting requests. Wait a moment and try again.",
    "audio.aiError.transcriptionModelUnavailableTitle": "The transcription model isn't responding",
    "audio.aiError.transcriptionModelUnavailableBody":
      "Try again in a moment. If it keeps failing, choose a different model in Preferences → " +
      "On-device AI models → Transcription, or transcribe on this device instead.",
    "audio.aiError.providerUnavailableBody":
      "The AI provider returned a server error. This is usually temporary — try again in a moment.",
    "audio.aiError.providerRejectedBody":
      "The request didn't reach a model. Open the technical detail below and copy it to support if this keeps happening.",
    "audio.aiError.unknownBody":
      "The AI request didn't finish. Open the technical detail below and copy it to support if this keeps happening.",
    // AQU-2426: importing and splitting recordings.
    "audio.transcribeCost.audioLabel": "Audio",
    "audio.transcribeCost.requestsLabel": "Requests",
    "audio.transcribeCost.timeLabel": "Roughly how long",
    "audio.transcribeCost.modelLabel": "Model",
    "audio.transcribeCost.creditsLabel": "Credits",
    "audio.transcribeCost.hours": plural({ one: "{count} hour", other: "{count} hours" }),
    "audio.transcribeCost.minutes": plural({ one: "{count} minute", other: "{count} minutes" }),
    "audio.transcribeCost.seconds": plural({ one: "{count} second", other: "{count} seconds" }),
    "audio.transcribeCost.hoursAndMinutes": "{hours} {minutes}",
    "audio.transcribeCost.minutesAndSeconds": "{minutes} {seconds}",
    "audio.transcribeCost.inRecordings": plural({ one: "{length}, in {count} recording", other: "{length}, in {count} recordings" }),
    "audio.transcribeCost.requestsEachMinute": "About {count}, one for each minute",
    "audio.transcribeCost.requestsTwoEachMinute": "About {count}, two for each minute",
    "audio.transcribeCost.about": "About {length}",
    "audio.transcribeCost.aboutWithWait": "About {length}, with a wait at the limit",
    "audio.transcribeCost.limitInfoLabel": "About the wait at the limit",
    "audio.transcribeCost.limitInfo": "Transcription takes up to 60 requests every 15 minutes for each person. After the first 60, it waits and carries on by itself; you can keep working.",
    "audio.transcribeCost.modelAuto": "{model}, chosen automatically for {language}",
    "audio.transcribeCost.modelAutoNoLanguage": "{model}, chosen automatically",
    "audio.transcribeCost.modelChosen": "{model}, from your Preferences",
    "audio.transcribeCost.onDeviceModel": "Whisper, on this device",
    "audio.transcribeCost.onDeviceRequests": "None: it runs on this device",
    "audio.transcribeCost.onDeviceTime": "Depends on this device",
    "audio.transcribeCost.onDevice": "On this device: no credits and no limit",
    "audio.transcribeCost.creditsShare": "About {credits} credits, {percent}% of this week's remaining",
    "audio.transcribeCost.creditsOnly": "About {credits} credits",
    "audio.transcribeBlock.import": "Only people who can import files in this project can transcribe, and in this project that is {role} and up (Project settings → Who can import files).",
    "audio.transcribeBlock.timingLocked": "Transcribing a recording cuts it into lines, which changes their timing. Timing is locked for this project, so only {role} and up can do that.",
    "audio.transcribeBlock.creditsToday": "Your organization has reached today's AI limit, so transcription is off until it resets at midnight.",
    "audio.transcribeBlock.creditsWeek": "Your organization has reached this week's AI limit, so transcription is off until it resets next week.",
    "audio.transcribeBlock.splitFree": "Split at pauses is free and works now.",
    // AQU-3025
    "audio.tts.playGenerated": "Play generated voice ({voice})",
    "audio.tts.generateAndPlay": "Generate & play ({voice} — {engine})",
    "audio.tts.translateFirst": "Translate this line first to generate voice",
    "audio.tts.downloadingModel": "Downloading voice model ({percent}%)…",
    "audio.tts.loadingModel": "Loading voice model…",
    "audio.tts.synthesizing": "Synthesizing speech…",
    "audio.error.clipMissing": "This clip's audio is missing.",
    "audio.attach.unplayable": "A {extension} file can't be played in a browser — convert it to .wav, .mp3, .m4a, .aac, .ogg, .opus, .flac or .webm first.",
    "audio.attach.notAudio": "That doesn't look like an audio file — pick a .wav, .mp3, .m4a, .aac, .ogg, .opus, .flac or .webm.",
    "audio.attach.tooLarge": "That file is {size} MB — the limit is {limit} MB. Pick a clip of just this line, or trim it first.",
    "audio.attach.signIn": "Sign in to upload recordings",
    "audio.attach.signInToJoin": "Sign in to join recordings",
    "audio.recordingModal.takeTooLarge": "This take is {size} MB, over the {limit} MB upload limit. Record a shorter take, or switch the format to compressed.",
    "audio.recordingModal.takeSaved": "{take} saved",
    "audio.recordingModal.takeAdded": "{take} added",
    "audio.takesStrip.numberedTake": "Take {number}",
    "audio.takesStrip.numberedTakePiece": "Take {number} · {piece}",
    "audio.provider.yourKeyBadge": "Your key",
    "audio.provider.inworldBlurb": "Hosted Inworld TTS 2 and Flash — multilingual, with Voice Design.",
    "audio.provider.geminiBlurb": "Highest quality, promptable; many languages.",
    "audio.provider.geminiCaveat": "Needs your own Google AI key.",
    "audio.provider.elevenLabsBlurb": "Expressive multilingual voices, cloning and speech-to-speech.",
    "audio.provider.elevenLabsCaveat": "Needs your own ElevenLabs API key.",
    "audio.provider.mmsBlurb": "Free, on-device; many languages.",
    "audio.provider.mmsCaveat": "One model per language; may affect performance.",
    "audio.aiError.openRouterKeyRequiredBody": "This server has no OpenRouter key for hosted AI. In Project settings → AI → AI model (advanced), switch the provider to Custom, choose OpenRouter, and paste your key. Your key is sent from this browser to OpenRouter and is not billed as Aquilla usage.",
    "audio.aiError.inworldNotConfiguredBody": "This line uses Inworld TTS, not Gemini. Hosted TTS isn't wired on this server, so a Gemini API key will not fix it.",
    "audio.aiError.inworldFailedBody": "Inworld TTS couldn't generate this line. This is not a Gemini key problem.",
    "audio.aiError.voiceConvertNotConfiguredBody": "Voice conversion isn't set up on this server, so character and trained voices can't re-voice this line. This is not a Gemini key problem.",
    "audio.aiError.voiceConvertFailedBody": "Voice conversion couldn't re-voice this line. This is not a Gemini key problem.",
    "audio.aiError.signInGenerateBody": "Not signed in — sign in again to generate voice.",
    "audio.aiError.signInChangeVoiceBody": "Not signed in — sign in again to change the voice.",
  },
  context: {
    _context: {
      description:
        "Audio in the Media view — recording, TTS generation, voice " +
        "management, and playback for turning a translated project into narrated " +
        "audio. Domain terms translators will not know from the English alone: a " +
        "'take' is one recorded or generated audio attempt for a line (there can be " +
        "several; the user picks a keeper); a 'voice' is a named TTS configuration, a " +
        "ready-made character voice, or a voice trained from a real person's " +
        "recordings, that reads lines aloud; 'Change voice' re-voices an existing take " +
        "into a character or trained voice; a 'boundary' or 'divider' marks where one line ends and the next " +
        "begins inside a single combined audio clip that covers several lines at " +
        "once; 'diarization' (mentioned in code comments only, not user-facing here) " +
        "is unrelated to these keys.",
      screenshot: "audio-studio",
    },
    keys: {
      "audio.narrator": {
        description:
          "Status word meaning this voice is the project's default narrator — " +
          "used for any line that has no explicit speaker assigned. Tooltip on the " +
          "narrator star in the Voices list, and the accessible name plus tooltip of " +
          "the filled-star button in the voice editor's footer (no visible label). " +
          "Noun, not a verb.",
      },
      "audio.voices.importCharacterSheet": { description: "Link-style button under 'New voice' in the Voices panel: imports a spreadsheet that says which character speaks each line (and whether the camera is on them), matched to the file's lines by time.", maxLength: 32 },
      "audio.newVoice.createLabel": {
        description:
          "Label meaning 'start creating a new voice'. Used twice with the same " +
          "wording: as the dialog's heading when the New Voice dialog is opened fresh " +
          "(not editing an existing voice), and as the button in the Voices sidebar " +
          "that opens that dialog. Short noun phrase, not a full sentence.",
      },
      "audio.newVoice.titleEdit": {
        description:
          "Heading of the same dialog as audio.newVoice.createLabel, shown instead " +
          "when the user opened it to edit a voice that already exists.",
      },
      "audio.newVoice.tabTts": {
        description:
          "Tab label for the 'generate speech with a TTS engine' way of making a " +
          "voice, as opposed to the Characters and Train voice tabs. TTS = text-to-speech; keep as a " +
          "recognizable acronym if the target language commonly does, otherwise spell " +
          "it out briefly.",
        maxLength: 18,
      },
      "audio.newVoice.tabClone": {
        description:
          "Tab label for the 'quick clone of a real person's voice from one short " +
          "clip' way of making a voice (Inworld instant cloning), next to the TTS " +
          "voice, Characters and Train voice tabs. A tab naming a kind of voice, not " +
          "the ElevenLabs 'Clone voice' action button.",
        maxLength: 18,
      },
      "audio.newVoice.cloneIntro": {
        description:
          "One-line intro at the top of the Clone voice tab. A quick clone copies a " +
          "speaker's voice from a single short clip using Inworld (a company name — " +
          "do not translate). 'train a voice' points to the Train voice tab, which " +
          "makes a closer copy from longer recordings.",
      },
      "audio.newVoice.tabCharacter": {
        description:
          "Tab label for picking a ready-made character voice from a built-in list, " +
          "next to the TTS voice, Clone voice and Train voice tabs.",
        maxLength: 18,
      },
      "audio.newVoice.tabTrain": {
        description:
          "Tab label for training a custom voice from recordings of a real person, next to " +
          "the TTS voice and Characters tabs.",
        maxLength: 18,
      },
      "audio.train.addRecordingsAriaLabel": {
        description: "Accessible label of the file picker for adding audio recordings of the speaker.",
      },
      "audio.train.removeRecordingAriaLabel": {
        description: "Accessible label of the remove button next to one picked recording.",
        placeholders: { name: "The recording's file name, e.g. 'session-1.wav'." },
      },
      "audio.train.audioMeter": {
        description: "Total length of the picked recordings, above the progress bar.",
        placeholders: { minutes: "Total minutes picked so far, one decimal, e.g. '12.5'." },
      },
      "audio.train.minimumHint": {
        description: "Right of the meter while there is not enough audio yet.",
        placeholders: { min: "Minimum minutes required, e.g. '5'." },
      },
      "audio.train.recommendedHint": {
        description: "Right of the meter once the minimum is met: how much audio gives the best quality.",
        placeholders: { recommended: "Recommended minutes, e.g. '15'." },
      },
      "audio.train.fileTooLargeUseWav": {
        description: "Shown in red next to one picked recording in Train voice when a compressed audio file (MP3, M4A) is over the per-file size limit. Uncompressed WAV files have no per-file limit, so the fix is to use a WAV. WAV, MP3 and MB are not translated.",
        placeholders: { mb: "The per-file size limit in megabytes, e.g. '20'." },
      },
      "audio.train.tooMuchData": {
        description: "Shown instead of the meter line in Train voice when the picked recordings are too large to upload in total, even though they may be within the maximum length. MB is not translated.",
        placeholders: {
          mb: "The total upload limit in megabytes, e.g. '1600'.",
          max: "Maximum minutes of audio allowed, e.g. '60'.",
        },
      },
      "audio.train.tooMuchAudio": {
        description: "Shown instead of the meter line when the recordings exceed the maximum.",
        placeholders: { max: "Maximum minutes allowed, e.g. '60'." },
      },
      "audio.train.consentCheckboxAriaLabel": {
        description:
          "Accessible label of the consent checkbox. The user confirms, for their organization, " +
          "that the speaker consented and that the use is lawful. Keep the legal meaning exact.",
      },
      "audio.train.uploading": {
        description: "Start button text while the recordings upload.",
        placeholders: { done: "Recordings uploaded so far, e.g. '3'.", total: "Recordings in total, e.g. '8'." },
      },
      "audio.castGutter.addVoice": { description: "Last row of a line's voice dropdown: opens the New voice dialog to add a voice to the cast." },
      "audio.castGutter.recordingTooltip": {
        description: "Tooltip of a line's voice circle in the Media table when its audio is a person's recording and no voice is assigned.",
        placeholders: { label: "What the circle names the take, e.g. 'Your recording' or 'Recorded by Ana'." },
      },
      "audio.characters.filterGroupAriaLabel": {
        description:
          "Accessible group label (not visible text) for the row of filter chips " +
          "(Female, Male, Young, …) above the list of character voices.",
      },
      "audio.characters.filterYoung": {
        description: "Age filter chip and card label for character voices: children to people in their twenties.",
      },
      "audio.characters.filterMiddleAged": {
        description: "Age filter chip and card label for character voices: people in their thirties to fifties.",
      },
      "audio.characters.filterOld": {
        description: "Age filter chip and card label for character voices: people sixty and older.",
      },
      "audio.characters.rangeTreble": { description: "Vocal range (singing term) on a character voice card: a boy's high voice." },
      "audio.characters.rangeSoprano": { description: "Vocal range (singing term) on a character voice card: the highest female voice." },
      "audio.characters.rangeMezzo": { description: "Vocal range (singing term, short for mezzo-soprano) on a character voice card." },
      "audio.characters.rangeAlto": { description: "Vocal range (singing term) on a character voice card: the lowest female voice." },
      "audio.characters.rangeTenor": { description: "Vocal range (singing term) on a character voice card: the highest male voice." },
      "audio.characters.rangeBaritone": { description: "Vocal range (singing term) on a character voice card: the middle male voice." },
      "audio.characters.rangeBass": { description: "Vocal range (singing term) on a character voice card: the lowest male voice." },
      "audio.characters.previewAriaLabel": {
        description: "Accessible label of the play button on a character voice card.",
        placeholders: { name: "The character voice's name, e.g. 'Hearth'." },
      },
      "audio.characters.pauseAriaLabel": {
        description: "Accessible label of the same button while that character's preview is playing.",
        placeholders: { name: "The character voice's name, e.g. 'Hearth'." },
      },
      "audio.characters.addAriaLabel": {
        description: "Accessible label of the + button on a character card; adds that voice to the project's cast.",
        placeholders: { name: "The character voice's name, e.g. 'Hearth'." },
      },
      "audio.characters.useAriaLabel": {
        description: "Accessible label of the same button while editing a voice: switches it to this character.",
        placeholders: { name: "The character voice's name, e.g. 'Hearth'." },
      },
      "audio.characters.currentAriaLabel": {
        description: "Accessible label of the same (disabled) button on the character the edited voice already uses.",
        placeholders: { name: "The character voice's name, e.g. 'Hearth'." },
      },
      "audio.characters.inCastAriaLabel": {
        description: "Accessible label of the same (disabled) button when that character is already in the cast.",
        placeholders: { name: "The character voice's name, e.g. 'Hearth'." },
      },
      "audio.newVoice.kindGroupLabel": {
        description:
          "Accessible group label (not visible text) for the TTS / Characters / Train " +
          "voice tabs, read by screen readers to announce what the tabs are choosing between.",
      },
      "audio.newVoice.namePlaceholder": {
        description:
          "Placeholder text shown inside the empty voice-name text field, before the " +
          "user types anything. An example name ('Narrator'), not an instruction — " +
          "keep the 'e.g.' abbreviation or the target language's equivalent.",
      },
      "audio.newVoice.nameAriaLabel": {
        description:
          "Accessible name for the voice-name text input, read by screen readers. " +
          "Same meaning as the visible 'Name' field label beside it, just for " +
          "assistive tech.",
      },
      "audio.newVoice.engineLabel": {
        description:
          "Form label above the row of TTS engine choice cards (Inworld, Gemini, " +
          "and MMS). 'Engine' means which speech-synthesis backend generates this voice's audio.",
      },
      "audio.newVoice.inworldVoiceLabel": {
        description:
          "Form label above the Inworld stock-voice dropdown on the TTS tab of " +
          "the New Voice dialog. Options are Inworld catalog names for the " +
          "project's target-language lanes (Dennis, Alex, …) — do not translate " +
          "those values. When the project has more than one language lane, each " +
          "option also shows a language-code badge (en-US, es-ES) next to the name.",
      },
      "audio.newVoice.inworldVoiceLoading": {
        description:
          "Short status shown in the Inworld voice dropdown while the catalog is " +
          "fetched from the hosted TTS worker.",
      },
      "audio.newVoice.inworldCustomVoice": {
        description:
          "Fallback label in the Inworld prebuilt-voice dropdown for a Voice Design " +
          "id that is not in the SYSTEM catalog. Shown instead of the raw voice id.",
      },
      "audio.newVoice.tabPrebuilt": {
        description:
          "Nested tab on the Inworld TTS form: pick a stock voice from Inworld's " +
          "library (Dennis, Alex, …), as opposed to designing a new one from a " +
          "text description. Short noun phrase.",
        maxLength: 18,
      },
      "audio.newVoice.tabDesign": {
        description:
          "Nested tab on the Inworld TTS form: create a custom voice from a text " +
          "description (Inworld Voice Design), as opposed to picking a prebuilt " +
          "library voice. Short noun phrase.",
        maxLength: 18,
      },
      "audio.newVoice.inworldSourceGroupLabel": {
        description:
          "Accessible group label (not visible text) for the Prebuilt / Voice design " +
          "tab pair on the Inworld TTS form, read by screen readers.",
      },
      "audio.newVoice.designPromptPlaceholder": {
        description:
          "Placeholder inside the Voice Design description textarea before the user " +
          "types. An example voice description in English, not an instruction.",
      },
      "audio.newVoice.designPromptHint": {
        description:
          "Helper under the Voice Design description label, above the prompt. Tells the user to write " +
          "in English and which attributes to include, and that very short prompts fail.",
      },
      "audio.newVoice.designPromptTooShort": {
        description:
          "Inline validation under the Voice Design description when Generate " +
          "previews is clicked with fewer than 30 characters.",
      },
      "audio.newVoice.designStructuredEmpty": {
        description:
          "Inline validation under the Voice profile textarea when Generate " +
          "previews is clicked with an empty Structured template.",
      },
      "audio.newVoice.designModeGroupLabel": {
        description:
          "Accessible group label (not visible text) for the Freeform / Structured " +
          "tab pair on Voice Design, read by screen readers.",
      },
      "audio.newVoice.designModeFreeform": {
        description:
          "Tab on Voice Design: describe the voice in plain English. Short noun. " +
          "Opposite of Structured.",
        maxLength: 14,
      },
      "audio.newVoice.designModeStructured": {
        description:
          "Tab on Voice Design: edit the voice profile as one attribute per line " +
          "(dialect, gender, age, …). Short noun. Opposite of Freeform.",
        maxLength: 14,
      },
      "audio.newVoice.designModeFreeformHint": {
        description:
          "Hover tooltip on the Freeform tab. Explains that a plain-English " +
          "description is expanded into the full voice profile.",
      },
      "audio.newVoice.designModeStructuredHint": {
        description:
          "Hover tooltip on the Structured tab. Explains that the user edits " +
          "the voice-profile attributes directly for finer control.",
      },
      "audio.newVoice.designPresetGroupLabel": {
        description:
          "Accessible group label (not visible text) for the four starting-point " +
          "chips under the Voice Design prompt (Agent, Narrator, Instructor, " +
          "Pirate), read by screen readers.",
      },
      "audio.newVoice.designPresetAgent": {
        description:
          "Chip under the Voice Design prompt that fills a patient, helpful " +
          "customer-support voice. Short noun. The English prompt it inserts is " +
          "not this string — only the chip label is translated.",
        maxLength: 14,
      },
      "audio.newVoice.designPresetNarrator": {
        description:
          "Chip under the Voice Design prompt that fills a calm narration voice. " +
          "Short noun for that starting style, not the project's default-narrator " +
          "badge (audio.narrator). The English prompt it inserts is not this string.",
        maxLength: 14,
      },
      "audio.newVoice.designPresetInstructor": {
        description:
          "Chip under the Voice Design prompt that fills a soothing instructor " +
          "voice. Short noun. The English prompt it inserts is not this string — " +
          "only the chip label is translated.",
        maxLength: 14,
      },
      "audio.newVoice.designPresetPirate": {
        description:
          "Chip under the Voice Design prompt that fills a theatrical pirate " +
          "voice. Short noun. The English prompt it inserts is not this string — " +
          "only the chip label is translated.",
        maxLength: 14,
      },
      "audio.newVoice.designStructuredLabel": {
        description:
          "Form label above the Structured Voice Design textarea. The textarea is " +
          "a key: value profile (dialect, gender, age, …), not a free-English " +
          "description.",
      },
      "audio.newVoice.designStructuredHint": {
        description:
          "Helper above the Structured Voice Design textarea. Explains that the " +
          "profile is one attribute per line as key: value, that empty keys can " +
          "be left blank, and that Dialect carries language and accent.",
      },
      "audio.newVoice.designScriptLabel": {
        description:
          "Form label above the Voice Design textarea for the spoken preview script " +
          "(the words the generated samples will say), as opposed to the voice " +
          "description field above it.",
      },
      "audio.newVoice.designScriptHint": {
        description:
          "Tooltip on the info icon beside the Voice Design preview-script label. " +
          "Explains that the generated samples speak this text, and that about " +
          "50–400 English characters produce the best voice.",
      },
      "audio.newVoice.designScriptHelpAria": {
        description:
          "Accessible name for the info-icon button beside Preview script. The visible " +
          "label is already on the row; this names the help control for screen readers.",
      },
      "audio.newVoice.designLanguageHint": {
        description:
          "Tooltip on the info icon beside Language on Voice Design. Explains " +
          "that the designed voice and its preview script use this language.",
      },
      "audio.newVoice.catalogLanguageHint": {
        description:
          "Tooltip on the info icon beside Language on the Inworld prebuilt tab. " +
          "Explains that the searchable list is only languages that already have " +
          "Inworld SYSTEM speakers.",
      },
      "audio.newVoice.catalogMissingLanguageHint": {
        description:
          "Helper under Language and Accent on the Inworld prebuilt tab. Tells " +
          "the user to open the Voice design tab when a language is missing " +
          "from the stock catalog. Plain text, not a control.",
      },
      "audio.newVoice.designLanguageHelpAria": {
        description:
          "Accessible name for the info-icon button beside Language on Voice Design " +
          "and on the Inworld prebuilt-voice language picker.",
      },
      "audio.newVoice.designLanguageSearch": {
        description:
          "Placeholder inside the Inworld Language combobox search field on Voice " +
          "Design and on the prebuilt-voice tab. The list is every language Inworld " +
          "returns from supportedLanguages.",
      },
      "audio.newVoice.designLanguageSearchAria": {
        description:
          "Accessible name for the search field inside the Inworld Language combobox " +
          "on Voice Design and on the prebuilt-voice tab.",
      },
      "audio.newVoice.designAccentLabel": {
        description:
          "Form label for the regional-accent dropdown next to Language on Voice Design. " +
          "Short noun.",
        maxLength: 14,
      },
      "audio.newVoice.designAccentHint": {
        description:
          "Tooltip on the info icon beside Accent on Voice Design. Explains that accent " +
          "is the regional variant, that Default is the family code (en for English), " +
          "and that American vs British English are en-US / en-GB.",
      },
      "audio.newVoice.catalogAccentHint": {
        description:
          "Tooltip on the info icon beside Accent on the Inworld prebuilt-voice " +
          "tab. Explains that accent is the regional variant used to load matching " +
          "stock voices, and that Default is the family code without a region.",
      },
      "audio.newVoice.designAccentHelpAria": {
        description:
          "Accessible name for the info-icon button beside Accent on Voice Design.",
      },
      "audio.newVoice.designAccentUS": {
        description:
          "Accent option for en-US. Adjective, as in American English. Not the country name.",
        maxLength: 16,
      },
      "audio.newVoice.designAccentGB": {
        description:
          "Accent option for en-GB. Adjective, as in British English. Not the country name.",
        maxLength: 16,
      },
      "audio.newVoice.designAccentMX": {
        description:
          "Accent option for es-MX. Adjective, as in Mexican Spanish.",
        maxLength: 16,
      },
      "audio.newVoice.designAccentBR": {
        description:
          "Accent option for pt-BR. Adjective, as in Brazilian Portuguese.",
        maxLength: 16,
      },
      "audio.newVoice.designAccentDefault": {
        description:
          "First accent option in Voice Design. The language's family code with " +
          "no regional tag (en, fr, sw). Short noun. Selected until the user " +
          "picks a named regional accent.",
        maxLength: 16,
      },
      "audio.newVoice.designAccentStandard": {
        description:
          "Accent option when the language has no regional tag (for example Yoruba). " +
          "Short noun.",
        maxLength: 16,
      },
      "audio.newVoice.designScriptTooShort": {
        description:
          "Inline validation under the Voice Design preview-script field when " +
          "Generate previews is clicked with fewer than 50 characters.",
      },
      "audio.newVoice.designGenerate": {
        description:
          "Button that asks Inworld to generate up to three listen-able voice " +
          "previews from the description. Verb phrase, present tense.",
        maxLength: 22,
      },
      "audio.newVoice.designKnobsHint": {
        description:
          "Single helper above the Audio quality / Delivery / Talking speed " +
          "controls on the Voice Design tab. Those knobs still save on the voice " +
          "for later line TTS. They do not change Voice Design preview clips " +
          "(or the saved-voice row) you can play in this dialog. 'Generate a " +
          "line' is later cell TTS, not the Generate previews button.",
      },
      "audio.newVoice.designGenerating": {
        description:
          "Busy label on the Generate previews button while Inworld is creating " +
          "the three voice samples. Ellipsis is part of the English.",
        maxLength: 18,
      },
      "audio.newVoice.designDocsLink": {
        description:
          "Link next to the Voice Design hint that opens Inworld's Voice Design " +
          "guide in a new tab. Short noun phrase.",
      },
      "audio.newVoice.designPreviewLabel": {
        description:
          "Visible label for one of the generated Voice Design preview rows. {n} is " +
          "the 1-based index (1, 2, or 3).",
        placeholders: { n: "1-based preview number (1, 2, or 3)" },
      },
      "audio.newVoice.designPlayPreview": {
        description:
          "Accessible name of the play control on Voice Design preview {n}. Screen " +
          "readers only; the visible control is a play icon.",
        placeholders: { n: "1-based preview number (1, 2, or 3)" },
      },
      "audio.newVoice.designStopPreview": {
        description:
          "Accessible name of the stop/pause control on Voice Design preview {n} " +
          "while that preview is playing. Screen readers only.",
        placeholders: { n: "1-based preview number (1, 2, or 3)" },
      },
      "audio.newVoice.designSelectPreview": {
        description:
          "Accessible group label for the Voice Design preview radio buttons " +
          "(Preview 1, Preview 2, Preview 3). Screen readers only; not visible text. " +
          "The chosen radio is the voice that Create/Save will publish.",
      },
      "audio.newVoice.designExistingHint": {
        description:
          "Helper on the Voice Design tab when editing a voice that was already " +
          "designed and published. Tells the user they can play the sample they " +
          "picked (the stored preview clip), generate new previews to replace it, " +
          "or leave it as-is.",
      },
      "audio.newVoice.designSavedLabel": {
        description:
          "Row label for the already-published Voice Design voice when editing. " +
          "Shown next to a play control so the user can hear the saved voice " +
          "without generating new samples.",
      },
      "audio.newVoice.designPlaySaved": {
        description:
          "Accessible name of the play control on the saved Voice Design row. " +
          "Screen readers only.",
      },
      "audio.newVoice.designStopSaved": {
        description:
          "Accessible name of the stop/pause control on the saved Voice Design " +
          "row while that clip is playing. Screen readers only.",
      },
      "audio.newVoice.errorDesignPreviewRequired": {
        description:
          "Footer error when the user hits Create/Save on the Voice Design tab " +
          "without generating and selecting a preview.",
      },
      "audio.newVoice.errorDesignNoProject": {
        description:
          "Inline error when Generate previews is clicked without a project and " +
          "file context (needed to mint a sync token for the worker).",
      },
      "audio.newVoice.errorProviderFailed": {
        description:
          "Inline error on Voice Design after the voice provider still fails once " +
          "the worker has retried. Tells the user to try again later, or close " +
          "the dialog and pick a built-in voice.",
      },
      "audio.newVoice.errorSignInRequired": {
        description:
          "Inline error on Voice Design when the saved sign-in cannot mint a " +
          "sync token (missing session, or a 401 such as an invalid token). " +
          "Tells the user to sign in again, then click Generate previews.",
      },
      "audio.newVoice.inworldLanguageLabel": {
        description:
          "Form label for the Inworld language combobox on the New Voice dialog. " +
          "Used on Voice Design and on the prebuilt-voice tab. The list is every " +
          "language from Inworld's supportedLanguages catalog, with search.",
      },
      "audio.newVoice.inworldLanguagePlaceholder": {
        description:
          "Placeholder inside the Inworld language dropdown before the user picks " +
          "a BCP-47 code. Keep short — it sits in the closed select.",
        maxLength: 24,
      },
      "audio.newVoice.inworldLanguageHint": {
        description:
          "Helper under the Inworld language dropdown. Explains that at least one " +
          "project lane label isn't an Inworld language code, so the user should pick " +
          "the closest supported language to load matching stock voices.",
      },
      "audio.newVoice.inworldLanguageOther": {
        description:
          "Last option in the Inworld language dropdown. Choosing it reveals a " +
          "text field so the user can type a BCP-47 tag that is not in the shortlist. " +
          "Keep short — it is a select option.",
        maxLength: 16,
      },
      "audio.newVoice.inworldLanguageCodeLabel": {
        description:
          "Form label for the raw BCP-47 language-code text field, shown after " +
          "the user picks Other in the Inworld language dropdown.",
      },
      "audio.newVoice.inworldLanguageCodeHint": {
        description:
          "Helper under the raw Inworld language-code field. Tells the user to " +
          "type a BCP-47 tag; sv-SE is an example, do not localize the tag itself.",
      },
      "audio.newVoice.errorInworldLanguageRequired": {
        description:
          "Inline error when Create/Save is pressed on an Inworld voice while the " +
          "language dropdown is still empty and no project lane maps onto an Inworld " +
          "code. Mixed projects with at least one mapped lane can save without a pick.",
      },
      "audio.newVoice.audioQualityLabel": {
        description:
          "Form label for the Inworld audio-quality row in the New Voice dialog. " +
          "Paired with a switch that chooses Standard (Flash model) or Highest (TTS-2).",
      },
      "audio.newVoice.audioQualityHint": {
        description:
          "Tooltip explaining the Audio quality switch: Standard is the faster " +
          "Flash model; Highest is the TTS-2 model and unlocks Delivery and steering.",
      },
      "audio.newVoice.audioQualityStandard": {
        description:
          "Value shown to the left of the Audio quality switch when Flash (Standard) is selected. " +
          "Keep short — it sits in a narrow column beside the toggle.",
        maxLength: 12,
      },
      "audio.newVoice.audioQualityHighest": {
        description:
          "Value shown to the left of the Audio quality switch when TTS-2 (Highest) is selected. " +
          "Keep short — it sits in a narrow column beside the toggle.",
        maxLength: 12,
      },
      "audio.newVoice.steeringBestPractices": {
        description:
          "Link at the right end of the Delivery row when Highest (TTS-2) is on. " +
          "Opens Inworld's steering best-practices page in a new tab. Keep short — " +
          "it sits with an external-link icon.",
        maxLength: 24,
      },
      "audio.newVoice.deliveryLabel": {
        description:
          "Form label for the Inworld Delivery slider (More Stable / Balanced / More Creative) " +
          "in the New Voice dialog. Delivery is disabled until Audio quality is Highest.",
      },
      "audio.newVoice.deliveryHint": {
        description:
          "Tooltip for Delivery when Highest quality is on. Explains that More Stable is " +
          "consistent and More Creative has a wider emotional range.",
      },
      "audio.newVoice.deliveryNeedsHighest": {
        description:
          "Tooltip for Delivery when Audio quality is still Standard. Explains that the " +
          "slider only applies on Highest (Inworld TTS 2) because Flash ignores it.",
      },
      "audio.newVoice.deliveryStable": {
        description:
          "Left tick label under the Delivery slider. Means the most consistent, least " +
          "varied reading. Short phrase, not a sentence.",
        maxLength: 16,
      },
      "audio.newVoice.deliveryBalanced": {
        description:
          "Center tick label under the Delivery slider. Means a middle ground between " +
          "stability and variation. One word if the target language allows.",
        maxLength: 16,
      },
      "audio.newVoice.deliveryCreative": {
        description:
          "Right tick label under the Delivery slider. Means a more varied, expressive " +
          "reading. Short phrase, not a sentence.",
        maxLength: 16,
      },
      "audio.newVoice.talkingSpeedLabel": {
        description:
          "Form label for the Inworld talking-speed slider (0.5× to 1.5×) in the New Voice dialog.",
      },
      "audio.newVoice.talkingSpeedHint": {
        description:
          "Tooltip for talking speed. 1.0 is the voice's native speed; values below 0.8 " +
          "can sound less natural. Keep the numeric examples.",
      },
      "audio.newVoice.talkingSpeedResetAria": {
        description:
          "Accessible name for the circular reset button that returns talking speed to 1.0×. " +
          "The button has no visible text, only an undo-arrow icon.",
      },
      "audio.newVoice.audioQualityHelpAria": {
        description:
          "Accessible name for the info-icon button beside Audio quality. The visible label " +
          "is already on the row; this names the help control for screen readers.",
      },
      "audio.newVoice.deliveryHelpAria": {
        description:
          "Accessible name for the info-icon button beside Delivery. The visible label is " +
          "already on the row; this names the help control for screen readers.",
      },
      "audio.newVoice.talkingSpeedHelpAria": {
        description:
          "Accessible name for the info-icon button beside Talking speed. The visible label " +
          "is already on the row; this names the help control for screen readers.",
      },
      "audio.newVoice.describeLabel": {
        description:
          "Label for a free-text field, shown when the Gemini engine is selected " +
          "on the TTS tab. The user describes in plain words how the voice " +
          "should sound (tone, age, mood).",
      },
      "audio.newVoice.describePlaceholder": {
        description:
          "Placeholder example text inside the empty 'describe the voice' textarea, " +
          "showing the kind of description that works well.",
      },
      "audio.newVoice.mmsLanguageLabel": {
        description:
          "Label for the language-picker field shown only when the MMS engine is " +
          "selected — MMS needs to know which spoken language it is synthesizing, " +
          "not which language the app's own interface is in. Distinct from the " +
          "unrelated 'language.label' key, which is the UI-language switcher.",
      },
      "audio.newVoice.reuseTakeSummary": {
        description:
          "Unused in the current UI. Kept so existing translations do not go missing. " +
          "Was the collapsed summary label for reusing a line's audio in the New voice dialog.",
      },
      "audio.newVoice.takeRecorded": {
        description:
          "Unused in the current UI (From a line now uses a checkmark for the " +
          "chosen take, not a Recorded badge). Kept so existing translations do " +
          "not go missing.",
        maxLength: 16,
      },
      "audio.newVoice.errorNameRequired": {
        description:
          "Inline validation error shown when the user tries to save a voice without " +
          "typing a name first.",
      },
      "audio.newVoice.errorReferenceRequired": {
        description:
          "Inline validation error shown when the user tries to save a Clone voice " +
          "tab voice before attaching a reference clip (the short recording of the " +
          "speaker it copies).",
      },
      "audio.newVoice.errorCloneConsentRequired": {
        description:
          "Inline validation error shown when the user tries to save a Clone voice " +
          "tab voice before ticking the organization's confirmation that the speaker " +
          "consented to an AI copy of their voice.",
      },
      "audio.newVoice.makeNarratorHint": {
        description:
          "Tooltip on the star button in the voice editor's footer that sets this " +
          "voice as narrator. The button shows only a star; this sentence is the " +
          "hover explanation of what the narrator role means before the user clicks it.",
      },
      "audio.newVoice.makeNarratorButton": {
        description:
          "Sets this voice as the project's default narrator (see audio.narrator). " +
          "Accessible name of the star-only button in the voice editor's footer " +
          "(the visible label was removed; the tooltip is makeNarratorHint), and " +
          "the visible label of the same action in a voice row's overflow menu. " +
          "Imperative, short.",
        maxLength: 20,
      },
      "audio.newVoice.createButton": {
        description:
          "Primary submit button in the voice editor's footer when creating a new " +
          "voice (as opposed to editing one, which shows Save instead). Imperative " +
          "verb phrase.",
        maxLength: 20,
      },
      "audio.newVoice.deleteDialogTitle": {
        description:
          "Both the heading of the confirmation dialog shown when deleting a voice, " +
          "and that dialog's affirmative confirm button. Destructive — should read " +
          "clearly as 'delete', matching common.delete's tone.",
      },
      "audio.newVoice.deleteDialogDescription": {
        description:
          "Body text of the delete-voice confirmation dialog, warning that deleting " +
          "affects everyone in the project and cannot be undone.",
        placeholders: {
          voiceName:
            "The voice's own name as the user named it, or a generic fallback " +
            "('this voice') if it has none. User-entered content — do not translate " +
            "the substituted value itself.",
        },
      },
      "audio.newVoice.deleteDialogCheckbox": {
        description:
          "Label beside the required acknowledgement checkbox in the delete-voice " +
          "confirmation dialog, which the user must tick before the destructive " +
          "confirm button becomes usable.",
      },
      "audio.newVoice.unnamedVoiceFallback": {
        description:
          "Fallback stand-in for the voice's name inside " +
          "audio.newVoice.deleteDialogDescription, used only when the voice being " +
          "deleted has no name at all.",
      },
      "audio.newVoice.mmsUnsupportedCode": {
        description:
          "Disabled placeholder option shown in the MMS language dropdown when the " +
          "voice already has a language code set that isn't in the popular-languages " +
          "list and extended codes aren't available to pick from.",
        placeholders: {
          code: "The raw language code that isn't recognized. Not translated.",
        },
      },
      "audio.newVoice.mmsChooseLanguage": {
        description:
          "Disabled placeholder option shown in the MMS language dropdown when no " +
          "language is set yet, prompting the user to pick one.",
      },
      "audio.newVoice.mmsOtherCode": {
        description:
          "Option at the end of the MMS language dropdown that switches to a raw " +
          "code-entry field, for languages not in the popular-languages shortlist.",
      },
      "audio.newVoice.mmsCodeLabel": {
        description:
          "Form label for the raw MMS language-code text field, shown only when " +
          "extended MMS models are available. 'MMS' is the engine's proper name — do " +
          "not translate it.",
      },
      "audio.playbackBar.lineFallback": {
        description:
          "Fallback title shown in the 'now playing' area of the bottom transport " +
          "bar for a line that has no other label. Short noun.",
      },
      "audio.playbackBar.nothingPlaying": {
        description:
          "Title shown in the 'now playing' area of the bottom transport bar when " +
          "playback is stopped and no line is loaded.",
      },
      "audio.playbackBar.pressPlayToListen": {
        description:
          "Subtitle under the 'now playing' title, shown when nothing has ever " +
          "played yet but audio is available — a soft call to action.",
      },
      "audio.playbackBar.noVoicedLines": {
        description:
          "Subtitle under the 'now playing' title, shown when the file has no " +
          "audio at all yet to play (nothing has been recorded or generated).",
      },
      "audio.playbackBar.previousLine": {
        description:
          "Tooltip and accessible name for the transport-bar button that jumps " +
          "playback back to the previous line.",
      },
      "audio.playbackBar.nextLine": {
        description:
          "Tooltip and accessible name for the transport-bar button that jumps " +
          "playback forward to the next line.",
      },
      "audio.playbackBar.playAll": {
        description:
          "Tooltip and accessible name for the central play/pause button, shown " +
          "while audio is stopped or paused (pressing it plays every line in " +
          "sequence, not just one).",
      },
      "audio.playbackBar.playAllSpace": {
        description:
          "Tooltip of the same play button in the media view's top bar, naming " +
          "the key that does the same (the space bar). Keep the key's name as " +
          "the keyboard labels it.",
      },
      "audio.playbackBar.playbackSpeed": {
        description:
          "Label of the playback speed slider in the play bar's settings panel " +
          "(and its accessible name).",
      },
      "audio.playbackBar.unmute": {
        description:
          "Tooltip and accessible name for the volume button when audio is " +
          "currently muted (pressing it unmutes).",
      },
      "audio.playbackBar.mute": {
        description:
          "Tooltip and accessible name for the volume button when audio is " +
          "currently audible (pressing it mutes).",
      },
      "audio.playbackBar.playSettings": {
        description:
          "Tooltip and accessible name of the play bar's settings button (a sliders " +
          "icon). It opens a small panel with the playback speed and the 'Play through' switch.",
      },
      "audio.playbackBar.speedBackToNormal": {
        description:
          "Small link in the play settings panel, beside the speed, shown when the speed " +
          "is not normal. It sets the playback speed back to normal (1×). Keep the '×'.",
      },
      "audio.playbackBar.playThroughChapters": {
        description:
          "Label of a switch in the play settings panel, on a book of the Bible: when on, " +
          "playback continues from the end of one chapter into the next.",
      },
      "audio.playbackBar.playThroughChaptersOn": {
        description: "Explanation under the 'Play through chapters' switch while it is on.",
      },
      "audio.playbackBar.playThroughChaptersOff": {
        description: "Explanation under the 'Play through chapters' switch while it is off.",
      },
      "audio.playbackBar.playThroughMilestones": {
        description:
          "Label of a switch in the play settings panel, on a file divided into milestones " +
          "(sections a person marks in the file): when on, playback continues from one milestone into the next.",
      },
      "audio.playbackBar.playThroughMilestonesOn": {
        description: "Explanation under the 'Play through milestones' switch while it is on.",
      },
      "audio.playbackBar.playThroughMilestonesOff": {
        description: "Explanation under the 'Play through milestones' switch while it is off.",
      },
      "audio.playbackBar.mutePlayback": {
        description:
          "Tooltip and accessible name for the playback bar's speaker button " +
          "while the sound is on, on a file whose recordings are what is " +
          "playing: pressing it silences all of the playback. Verb plus " +
          "what goes quiet, as one sentence.",
      },
      "audio.playbackBar.unmutePlayback": {
        description:
          "The opposite of audio.playbackBar.mutePlayback: the same speaker " +
          "button while the playback is silent, so pressing it brings the " +
          "sound back.",
      },
      "audio.playbackBar.muteFilmSound": {
        description:
          "Tooltip and accessible name for the playback bar's speaker button " +
          "while the sound is on, on a file with a film: pressing it silences " +
          "only the sound that came with the film (its original soundtrack), " +
          "not the recordings playing over the picture. Verb plus what goes " +
          "quiet, as one sentence.",
      },
      "audio.playbackBar.unmuteFilmSound": {
        description:
          "The opposite of audio.playbackBar.muteFilmSound: the same speaker " +
          "button while the film's original soundtrack is silent, so pressing " +
          "it brings that sound back.",
      },
      "audio.boundaryEditor.title": {
        description:
          "Heading of the boundary-editor dialog. Several lines were synthesized " +
          "together into one combined audio clip ('Voice together'); this dialog " +
          "lets the user mark where each line starts and ends inside that one clip.",
      },
      "audio.boundaryEditor.description": {
        description:
          "Instructional paragraph under the dialog's heading, explaining the drag " +
          "and click-to-preview interactions and the default split behaviour.",
      },
      "audio.boundaryEditor.previewSegment": {
        description:
          "Tooltip on a clickable region of the waveform, offering to play just " +
          "that one line's segment of the combined clip.",
        placeholders: {
          snippet:
            "A short auto-generated label for the line: its position number plus " +
            "the start of its translated text, e.g. '1. In the beginning God…'. " +
            "User content — do not translate the substituted value.",
        },
      },
      "audio.recordingModal.trimReadout": {
        description:
          "Small readout under the waveform of a just-recorded take, while the " +
          "operator trims silence off its start and end before saving (AQU-1210): " +
          "where the kept part starts, where it ends, and how long it is.",
        placeholders: {
          start: "Where the kept part starts, as minutes:seconds.tenths, e.g. 0:00.3.",
          end: "Where the kept part ends, same format, e.g. 0:02.7.",
          length: "Length of the kept part, same format, e.g. 0:02.4.",
        },
      },
      "audio.recordingModal.trimReset": {
        description:
          "Tooltip and screen-reader name of the small button that puts a just-" +
          "recorded take's trim lines back where they started (the line's own " +
          "start and just after Stop). Nothing is deleted either way.",
        maxLength: 24,
      },
      "audio.recordingModal.takesDrawerTitle": {
        description:
          "Name of an on/off setting in the recording window's settings menu: whether " +
          "the list of recorded takes rests open under the recorder, or closed to " +
          "just its header bar.",
        maxLength: 40,
      },
      "audio.recordingModal.takesExpand": {
        description:
          "Accessible name of the small arrow beside 'Takes' at the bottom of the " +
          "recording window: pulls the list of takes up over the line and the " +
          "record button so every take shows at once.",
        maxLength: 32,
      },
      "audio.recordingModal.takesCollapse": {
        description:
          "Accessible name of the same arrow once the takes list is pulled up: puts " +
          "the list back at the bottom of the window.",
        maxLength: 32,
      },
      "audio.recordingModal.trimHint": {
        description:
          "Tiny hint beside the trim readout, in two parts: the Space bar plays the " +
          "just-recorded take, and the two vertical lines on the waveform can be " +
          "dragged to cut silence off the start and end of the take before saving. " +
          "'Space' is the keyboard key. Very short.",
        maxLength: 40,
      },
      "audio.recordingModal.readyTakeCaption": {
        description:
          "Caption above the waveform of the line's selected take in the recorder, " +
          "shown before recording (AQU-1217): the take's name and how long the " +
          "part of it that plays is, so the operator can judge it against the " +
          "line's target length at a glance.",
        placeholders: {
          label: "The take's name, e.g. \"Take 3\" or a name the user gave it. User data, not translated.",
          seconds: "Length of the part that plays, in seconds with one decimal, e.g. 3.3.",
        },
      },
      "audio.boundaryEditor.dividerLabel": {
        description:
          "Accessible name for one draggable divider handle between two lines' " +
          "segments in the waveform. Screen-reader users navigate dividers by this " +
          "label plus its position.",
        placeholders: {
          index: "1-based position of this divider among all the dividers.",
        },
      },
      "audio.boundaryEditor.loadingClip": {
        description:
          "Status text shown over the waveform area while the combined clip's audio " +
          "is still being decoded and isn't ready to display or scrub yet.",
      },
      "audio.boundaryEditor.saveSplits": {
        description:
          "Primary submit button that saves the dividers' current positions as each " +
          "line's trim boundaries within the shared clip.",
        maxLength: 20,
      },
      "audio.recordingModal.signInRequired": {
        description:
          "Error shown if the user tries to start recording while signed out — " +
          "recordings must be uploaded to a signed-in session to be saved.",
      },
      "audio.recordingModal.offlineMessage": {
        description:
          "The one message used everywhere the recorder is blocked by lost " +
          "connectivity: as the error when the user tries to start recording " +
          "offline, as the amber notice under a captured take explaining why Save " +
          "is greyed out, and as the tooltip of the disabled Start, Save and " +
          "Generate-TTS buttons. Recording itself happens locally, so the take is " +
          "never lost — only saving it needs the network, which is why the second " +
          "sentence tells the user to reconnect and try again.",
      },
      "audio.recordingModal.micBlocked": {
        description:
          "Error shown when the browser reports microphone permission as denied, " +
          "with actionable next steps (change a browser setting, then reload).",
      },
      "audio.recordingModal.dialogTitle": {
        description:
          "Screen-reader-only title of the recording dialog (not visually shown), " +
          "naming which line is being recorded.",
        placeholders: {
          cellLabel:
            "The line's own label if it has one, otherwise the fallback from " +
            "audio.recordingModal.cellFallback (e.g. 'Cell 3').",
        },
      },
      "audio.recordingModal.targetWindow": {
        description:
          "Small badge in the recording dialog's header showing the target duration " +
          "(the timed cue window) this line's audio is expected to fit within.",
        placeholders: {
          seconds: "Target duration in seconds, to one decimal place.",
        },
      },
      "audio.recordingModal.cellFallback": {
        description:
          "Fallback name for a line that has no label of its own, used both in the " +
          "dialog title and in the visible header. 'Cell' here means one line/row of " +
          "the translation, not a spreadsheet cell in the ordinary sense.",
        placeholders: {
          index: "1-based position of this line among the cells being recorded.",
        },
      },
      "audio.recordingModal.autoAdvanceOnTooltip": {
        description:
          "Tooltip of the header toggle that controls what happens after a take is " +
          "saved, shown while auto-advance is ON: the first clause states the " +
          "current behaviour (the recorder jumps to the next line), the second " +
          "tells the user that clicking turns it off. Keep both halves.",
      },
      "audio.recordingModal.autoAdvanceOffTooltip": {
        description:
          "Tooltip of the same header toggle while auto-advance is OFF: the " +
          "recorder stays on the current line after each save, and clicking turns " +
          "jumping back on. Keep both halves.",
      },
      "audio.recordingModal.autoAdvanceDisableLabel": {
        description:
          "Accessible name of the auto-advance toggle while it is ON — never " +
          "visible. Unlike the tooltip it names what pressing the button WILL DO " +
          "(stop moving on, stay on this line), which is what a screen-reader user " +
          "needs to hear before activating it.",
      },
      "audio.recordingModal.autoAdvanceEnableLabel": {
        description:
          "Accessible name of the auto-advance toggle while it is OFF, naming what " +
          "pressing it will do: start jumping to the next line after each save. " +
          "Never visible.",
      },
      "audio.recordingModal.muteBeepTooltip": {
        description:
          "Tooltip and accessible name for the header button that silences the " +
          "3-2-1 countdown beep, shown when the beep is currently on.",
      },
      "audio.recordingModal.unmuteBeepTooltip": {
        description:
          "Tooltip and accessible name for the same header button, shown when the " +
          "beep is currently off (pressing it turns the beep back on).",
      },
      "audio.recordingModal.muteVideoTooltip": {
        description:
          "Tooltip and accessible name for the button that mutes the linked scene " +
          "video shown inside the recording dialog, used while its sound is on.",
      },
      "audio.recordingModal.unmuteVideoTooltip": {
        description:
          "Tooltip and accessible name for the same button while the scene video is " +
          "already muted (pressing it turns the video's sound back on).",
      },
      "audio.recordingModal.videoMutedBadge": {
        description:
          "Very short badge drawn over the top-right corner of the scene video while " +
          "its sound is off. Keep it to one word if the language allows.",
      },
      "audio.recordingModal.videoMutedWhileRecording": {
        description:
          "Explains why the scene video's sound is forced off during a take: an " +
          "audible video would be picked up by the microphone ('bleed into your " +
          "take' is recording-studio idiom for exactly that).",
      },
      "audio.recordingModal.videoScenePreview": {
        description:
          "Caption under the scene video between takes, naming what the video is " +
          "(the footage for the line being dubbed) and when it will play.",
      },
      "audio.recordingModal.closeTooltip": {
        description:
          "Tooltip for the dialog's close button, including its keyboard shortcut " +
          "hint. '(Esc)' names the Escape key and is conventionally left " +
          "untranslated/abbreviated the way key names are elsewhere in this dialog.",
      },
      "audio.recordingModal.emptySource": {
        description:
          "Italic placeholder shown instead of the source text when the line has no " +
          "source text at all.",
      },
      "audio.recordingModal.readAloudLabel": {
        description:
          "Small caption above the translated text the user should read aloud into " +
          "the microphone — this is the actual script for the recording.",
      },
      "audio.recordingModal.editTextTooltip": {
        description:
          "Tooltip and screen-reader label on the small pencil beside the 'Read aloud' " +
          "caption. Clicking it closes the recorder and puts the cursor in this line's " +
          "translation in the editor, so a mistake in the script can be fixed right away.",
      },
      "audio.recordingModal.generateWith": {
        description:
          "Button beside Upload in the recording window: make this line's take with a synthetic voice instead " +
          "of recording it, reading the text shown above.",
        placeholders: { voice: "The voice's name, e.g. Hadi" },
      },
      "audio.recordingModal.originPulled": {
        description:
          "Small note under the text to read in the recording window: the line's own words were pulled (copied) " +
          "from the paired lines of a reference file (another file shown beside this one) and not changed since.",
      },
      "audio.recordingModal.originTrimmed": {
        description:
          "Small note under the text to read in the recording window: the line's own words were pulled (copied) " +
          "from the paired lines of a reference file and then edited, usually shortened to fit the line.",
      },
      "audio.recordingModal.notTranslated": {
        description:
          "Italic placeholder shown instead of the read-aloud script when the line " +
          "hasn't been translated yet, so there is nothing to record.",
      },
      "audio.recordingModal.countingHint": {
        description:
          "Small caption under the large 3-2-1 countdown numbers, shown while the " +
          "countdown is running before recording actually starts.",
      },
      "audio.recordingModal.countingGo": {
        description:
          "The word shown in place of a number at the very end of the countdown, " +
          "the instant recording begins. Should read as a short, energetic 'go'.",
        maxLength: 8,
      },
      "audio.recordingModal.recordingStatus": {
        description:
          "Status label beside a pulsing red dot, shown while the microphone is " +
          "actively capturing audio.",
      },
      "audio.recordingModal.overrunWarning": {
        description:
          "Warning shown while recording once the elapsed time exceeds the line's " +
          "target duration (its timed cue window), so the user knows they've gone " +
          "past where the line is supposed to end.",
      },
      "audio.recordingModal.nearLimitWarning": {
        description:
          "Warning shown while recording once it has run for 25 minutes, telling " +
          "the user the hard 30-minute cutoff is approaching.",
      },
      "audio.recordingModal.capturedHint": {
        description:
          "Status line shown after stopping a recording, above the audio preview " +
          "player, telling the user they can now listen back before deciding to " +
          "keep it or record again.",
      },
      "audio.recordingModal.saveFailedNotice": {
        description:
          "Red notice under the audio preview after an upload attempt failed for a " +
          "reason other than being offline. The reassurance matters most: the " +
          "recording is still in hand and the Save button is still there, so the " +
          "user can simply press it again. The raw technical error is appended in " +
          "parentheses — keep the parentheses.",
        placeholders: {
          error:
            "The underlying error message, usually untranslated technical text from " +
            "the browser or server.",
        },
      },
      "audio.recordingModal.savedStatus": {
        description:
          "Brief success message shown right after a recording is saved, just " +
          "before the dialog auto-advances to the next line.",
      },
      "audio.recordingModal.idleHintPrefix": {
        description:
          "First half of a two-part instructional sentence shown before recording " +
          "starts: '{this} <Space key> {suffix}'. The literal word 'Space' between " +
          "this and audio.recordingModal.idleHintSuffix is rendered as a keyboard-key " +
          "chip and is not itself a translatable key (keyboard key names are kept as " +
          "printed on the key). Word order may need to move the whole sentence around " +
          "the key chip in the target language; approximate the same meaning.",
      },
      "audio.recordingModal.idleHintSuffix": {
        description:
          "Second half of the same instructional sentence as " +
          "audio.recordingModal.idleHintPrefix, continuing after the 'Space' key chip.",
      },
      "audio.recordingModal.genericError": {
        description:
          "Fallback error text shown in the recording dialog's error state when the " +
          "underlying failure has no specific message of its own. Distinct from the " +
          "app-wide error.generic.title heading — this is inline status text inside " +
          "the recorder, not a full failure screen.",
      },
      "audio.recordingModal.errorHint": {
        description:
          "Small caption under the error message, telling the user how to try " +
          "again. 'Space' here is the same kind of keyboard-key reference as in " +
          "audio.recordingModal.idleHintPrefix.",
      },
      "audio.recordingModal.prevCellTooltip": {
        description:
          "Tooltip for the footer's previous-line navigation button, including its " +
          "arrow-key shortcut hint.",
      },
      "audio.recordingModal.prevButton": {
        description:
          "Visible label of the footer's previous-line navigation button (paired " +
          "with a left-chevron icon).",
        maxLength: 12,
      },
      "audio.recordingModal.nextCellTooltip": {
        description:
          "Tooltip for the footer's next-line navigation button, including its " +
          "arrow-key shortcut hint.",
      },
      "audio.recordingModal.retakeTooltip": {
        description:
          "Tooltip for the 'record again' button shown after a take is captured, " +
          "including its keyboard shortcut hint.",
      },
      "audio.recordingModal.retakeButton": {
        description:
          "Visible label of the 'record again' button, discarding the current " +
          "preview and starting a fresh recording.",
        maxLength: 14,
      },
      "audio.recordingModal.stopTooltip": {
        description:
          "Tooltip for the button that stops an in-progress recording, including " +
          "its keyboard shortcut hint.",
      },
      "audio.recordingModal.startButton": {
        description:
          "Visible label of the button that begins the countdown-then-record flow " +
          "from the idle or error state.",
        maxLength: 14,
      },
      "audio.recordingModal.generateTtsButton": {
        description:
          "Visible label of the button beside Start that synthesizes this line's " +
          "audio with a text-to-speech voice instead of recording a human one. " +
          "'TTS' is the industry abbreviation for text-to-speech; keep it if it is " +
          "recognised in the target language, otherwise use the local short form.",
        maxLength: 18,
      },
      "audio.tts.voicedSeveral": {
        description:
          "Toast title after one press of a line's voice button generated more " +
          "than one clip, which happens when the line is paired with " +
          "several lines of another file. Only one clip can be played " +
          "back, so without this the rest are invisible work. The count is how " +
          "many were actually written, not how many were attempted.",
        placeholders: { count: "How many clips were generated. Always 2 or more." },
      },
      "audio.tts.voicedSeveralDetail": {
        description:
          "Toast body for the above: why there is more than one clip, and what " +
          "to do about it — each clip says the whole line rather than just " +
          "its own line's share, so they need trimming.",
      },
      "audio.tts.mixedCharacters": {
        description:
          "Toast title after a bulk voice generation, when a paired line was " +
          "paired with lines of another file that have DIFFERENT characters assigned. " +
          "Measured on a real episode: 96 such lines cover two or " +
          "more lines, of which 5 disagree about the character. The run " +
          "generates in the first line's character (Sam's ruling) and reports " +
          "the rest here rather than silently choosing.",
        placeholders: { count: "How many paired lines had disagreeing characters." },
      },
      "audio.tts.mixedCharactersDetail": {
        description:
          "Toast body for the above: which character was used, and that it is " +
          "worth a look rather than an error.",
      },
      "audio.tts.siblingFailed": {
        description:
          "Error toast after one press of a line's voice button, when the " +
          "line is paired with several lines of another file and some of the extra " +
          "clips failed to generate. The primary clip succeeded (the user just " +
          "heard it), so without this the failure is invisible and those lines " +
          "stay silent.",
        placeholders: { count: "How many paired lines failed." },
      },
      "audio.tts.siblingFailedDetail": {
        description:
          "Toast body for the above: reassures that the clip they heard is " +
          "safe, and names the only recovery path — the button becomes a replay " +
          "button once the first clip lands, so retrying means removing it.",
      },
      "audio.tts.serverOnlyNeedsGenerate": {
        description:
          "AQU-510: shown on the line's voice button when the project's voice " +
          "engine runs only on the server, so there is nothing to synthesize in " +
          "the browser for a preview. Guides the user to generate the audio " +
          "first rather than reporting the internal server-only guard. States " +
          "what to do, not what went wrong.",
        placeholders: {
          engine: "Short name of the configured voice engine, e.g. 'Inworld'. A product name — leave it untranslated.",
        },
      },
      "audio.tts.playbackFailed": {
        description:
          "AQU-510: shown on the line's voice button when a clip that was " +
          "generated successfully then fails to load in the browser's audio " +
          "player (a dead blob URL or an unsupported codec). About playback, " +
          "not about generation — the clip itself may be fine. Deliberately " +
          "separate from audio.error.queueLoadFailed, which is the same class " +
          "of failure on a different surface: that one is the multi-cell " +
          "playback queue, rendered in the VoicePlaybackBar in place of the " +
          "voice name, where this one is one line's own button. Keep the two " +
          "wordings distinct — merging them would re-point a string translators " +
          "were given a specific surface for.",
      },
      "audio.tts.offlineBlocked": {
        description: "Tooltip on the disabled generate-voice button while offline when the voice uses a hosted engine.",
        placeholders: { engine: "Short engine name, e.g. 'Inworld' or 'Gemini'." },
      },
      "audio.tts.offlineSuggestLocal": {
        description: "Tooltip on the disabled generate-voice button while offline when the on-device MMS voice model is downloaded and could be used instead.",
        placeholders: { engine: "Short engine name, e.g. 'Inworld' or 'Gemini'." },
      },
      "audio.tts.offlinePreviewOnly": {
        description: "Tooltip on the generate-voice button while offline when the voice is the on-device MMS model: it plays but is not saved.",
      },
      "audio.tts.failedTooltip": {
        description:
          "AQU-510: tooltip and accessible name of the line's voice button once " +
          "generation has failed, so a translator who cannot read English still " +
          "learns what the red button means. The reason is already a localized " +
          "sentence; this key only frames it. Keep it short — it is a tooltip.",
        placeholders: {
          reason: "An already-localized one-sentence reason, produced by the app's error categoriser. Insert exactly as given; do not add punctuation before it.",
        },
      },
      "audio.recordingModal.unsavedTakeTitle": {
        description:
          "Heading of the confirmation shown when someone tries to leave the " +
          "recorder while a take they just recorded has not been saved. Asked " +
          "as a question because both answers are reasonable.",
      },
      "audio.recordingModal.unsavedTakeBody": {
        description:
          "Body of that confirmation. States plainly that the recording is not " +
          "stored yet and what leaving would cost, because nothing on screen " +
          "otherwise distinguishes a saved take from an unsaved one. Says " +
          "LEAVING THIS LINE rather than closing: the same confirmation now " +
          "also covers the previous/next arrows, which step to another line " +
          "without closing the recorder (2026-08-27).",
      },
      "audio.recordingModal.discardTake": {
        description:
          "The button that leaves the recorder WITHOUT keeping the take. " +
          "Worded concretely rather than as 'Discard' so it cannot be misread " +
          "as merely dismissing the question.",
      },
      "audio.recordingModal.saveTake": {
        description:
          "The button that keeps the take, on that same confirmation. Matches " +
          "the recorder's own Save control, which is what it triggers.",
      },
      "audio.recordingModal.cancelCountdown": {
        description:
          "Button shown only during the 3-2-1 countdown that aborts it before " +
          "recording starts, returning to the idle state.",
        maxLength: 20,
      },
      "audio.recordingModal.collapseFilmAriaLabel": {
        description:
          "Screen-reader name of the small button in the top-right corner of the " +
          "film panel that hides the film, leaving the narrow recorder column on " +
          "its own. Its visible caption, audio.recordingModal.collapseFilmButton, " +
          "is the same words; both match the media view's Hide film " +
          "(editor.dock.filmHide), so translate them alike.",
      },
      "audio.recordingModal.expandFilmAriaLabel": {
        description:
          "Screen-reader name of the button in the recorder's header that brings " +
          "the film back beside the recorder after it was hidden. Only offered " +
          "when this line actually has a film. Its visible caption is the media " +
          "view's own Show film (editor.dock.filmShow), so translate them alike.",
      },
      "audio.recordingModal.lineCounter": {
        description:
          "Position readout under the line's name in the recording dialog's " +
          "header, when the line has no timed window: which line of the file is " +
          "being recorded, out of how many. Rendered in a narrow fixed-width " +
          "strip between the previous/next arrows, so it must stay very short.",
        placeholders: {
          index: "1-based position of the line being recorded.",
          total: "How many lines are in this recording run altogether.",
        },
      },
      "audio.recordingModal.lineCounterWindow": {
        description:
          "The same position readout as audio.recordingModal.lineCounter, with " +
          "the length of this line's timed window appended after a middle dot. " +
          "The 'window' is how many seconds the finished recording is meant to " +
          "fit into. The trailing 's' is the abbreviation for seconds.",
        placeholders: {
          index: "1-based position of the line being recorded.",
          total: "How many lines are in this recording run altogether.",
          seconds:
            "Length of the line's timed window in seconds, to two decimal places.",
        },
      },
      "audio.recordingModal.lineCounterVeryShort": {
        description:
          "The same readout as audio.recordingModal.lineCounterWindow, with a " +
          "third part warning that the window is so short there is barely room to " +
          "say anything. Shown in amber. Recording is still allowed — this is a " +
          "caution, never a refusal.",
        placeholders: {
          index: "1-based position of the line being recorded.",
          total: "How many lines are in this recording run altogether.",
          seconds:
            "Length of the line's timed window in seconds, to two decimal places.",
        },
      },
      "audio.recordingModal.maxDuration": {
        description:
          "Tiny readout in the corner of the live recording meter naming the " +
          "longest this take may run before it is stopped automatically. The " +
          "trailing 'm' is the abbreviation for minutes. Abbreviated hard: it " +
          "shares one narrow row with the running clock.",
        placeholders: {
          minutes: "Whole minutes at which recording stops by itself.",
        },
        maxLength: 12,
      },
      "audio.recordingModal.nearLimitNotice": {
        description:
          "Amber warning under the meter once a take has been running a long " +
          "time, telling the performer how long it has been and when it will be " +
          "cut off. Both numbers are whole minutes and the second one has no unit " +
          "word of its own — it borrows 'minutes' from the first clause.",
        placeholders: {
          warnMinutes: "How many minutes the take has been running.",
          hardStopMinutes:
            "How many minutes in total the recorder allows before stopping by itself.",
        },
      },
      "audio.recordingModal.formatInfoAria": {
        description:
          "Screen-reader name of the small (i) beside the recorder's WAV / compressed " +
          "toggle. A click opens a note on what each format costs in file size and detail.",
      },
      "audio.recordingModal.formatWavAriaLabel": {
        description:
          "Screen-reader name of the recording-format toggle while it is set to " +
          "WAV, stating the current setting and what pressing it would do. WAV is " +
          "the uncompressed, larger, higher-quality file format; 'compressed' is " +
          "the smaller alternative. The visible caption is just the word 'WAV'.",
      },
      "audio.recordingModal.formatCompressedAriaLabel": {
        description:
          "Screen-reader name of the same toggle while it is set to the " +
          "compressed format, stating the current setting and what pressing it " +
          "would do. The visible caption is the single word 'COMPRESSED'.",
      },
      "audio.recordingModal.countdownInfo": {
        description:
          "Opens under the recorder settings' Countdown row when its (i) is clicked. Says what " +
          "the count before recording is for and what its four speeds (Off, Fast, Normal, Slow) " +
          "do. Plain, short sentences.",
      },
      "audio.recordingModal.beepInfo": {
        description:
          "Opens under the recorder settings' Countdown beep switch when its (i) is clicked: " +
          "what the beep is, and that it needs the countdown on.",
      },
      "audio.recordingModal.autoAdvanceInfo": {
        description:
          "Opens under the recorder settings' 'Move on after saving a recording' switch when its " +
          "(i) is clicked: what happens after a recording is saved with it on, and that an " +
          "uploaded file never moves you on.",
      },
      "audio.recordingModal.takesDrawerInfo": {
        description:
          "Opens under the recorder settings' 'Keep the takes drawer open' switch when its (i) is " +
          "clicked: where the line's takes are shown with it on, and with it off. 'Takes' is the " +
          "name of the bar under the recorder; 'the arrow' is the small chevron on that bar.",
      },
      "audio.recordingModal.settingsAriaLabel": {
        description:
          "Screen-reader name of the gear button at the end of the recorder's " +
          "bottom strip. It opens a small menu of recorder preferences: whether " +
          "to move on to the next line after each save, whether the film plays " +
          "along when a take is played back, how fast the 3-2-1 countdown runs " +
          "before each take (or whether it runs at all), and whether it beeps.",
      },
      "audio.recordingModal.countdownTitle": {
        description:
          "Name of the preference in the recorder's gear menu that decides " +
          "whether a 3-2-1 countdown runs before each take. The noun for the " +
          "count-in itself, not an instruction.",
        maxLength: 24,
      },
      "audio.recordingModal.countdownSpeedOff": {
        description:
          "First of four side-by-side choices under 'Countdown' in the recorder's " +
          "gear menu: no count at all — pressing Record starts capturing at once. " +
          "Four choices share a narrow row, so keep it to one short word.",
        maxLength: 8,
      },
      "audio.recordingModal.countdownSpeedFast": {
        description:
          "Second of the four countdown choices: count three, two, one at half a " +
          "second per number. One short word; the row is narrow.",
        maxLength: 8,
      },
      "audio.recordingModal.countdownSpeedNormal": {
        description:
          "Third of the four countdown choices, and the default: count three, two, " +
          "one at one second per number. One short word; the row is narrow.",
        maxLength: 8,
      },
      "audio.recordingModal.countdownSpeedSlow": {
        description:
          "Fourth of the four countdown choices: count three, two, one at a second " +
          "and a half per number. One short word; the row is narrow.",
        maxLength: 8,
      },
      "audio.recordingModal.filmAriaLabel": {
        description:
          "Screen-reader name of the video element showing the film for the line " +
          "being recorded. The film is reference only — the performer watches it " +
          "to time their delivery — so this names what the picture is, not " +
          "something to operate.",
      },
      "audio.recordingModal.filmMuteAriaLabel": {
        description:
          "Screen-reader name of the button under the film while its sound is " +
          "playing: pressing it silences the film. Imperative.",
      },
      "audio.recordingModal.filmUnmuteAriaLabel": {
        description:
          "Screen-reader name of the same button while the film is silent: " +
          "pressing it lets the film's sound out. The parenthetical is a warning, " +
          "not a condition of the button — on speakers the film would be recorded " +
          "into the take, so this is only safe on headphones.",
      },
      "audio.takesStrip.heading": {
        description:
          "Small caption above the row of take chips for the current line, naming " +
          "how many takes exist. A 'take' is one recorded attempt at this line — " +
          "there can be several, and the user picks which one to keep.",
        placeholders: {
          count: "Number of takes recorded for this line so far.",
        },
      },
      "audio.takesStrip.cleanedLabel": {
        description:
          "Label on a take chip meaning this take is a noise-reduced ('denoised') " +
          "copy of an earlier take, not an original recording. Short, sits beside a " +
          "small icon.",
        maxLength: 12,
      },
      "audio.takesStrip.takeFallback": {
        description:
          "Placeholder name for a take row that has no stored name yet — takes are " +
          "named ('Take 1', 'Take 2', …) and users can rename them, but those names " +
          "are stored data and are never translated. This word only fills the gap " +
          "for an older recording until its name is filled in, so it should be the " +
          "bare noun for one recorded attempt, with no number.",
        maxLength: 12,
      },
      "audio.takesStrip.renameTooltip": {
        description:
          "Tooltip and accessible name for the small pencil button on a take row " +
          "that turns its name into an editable text box.",
      },
      "audio.takesStrip.unknownLengthTooltip": {
        description:
          "Hover title on the '?' shown in place of a take's duration when the app " +
          "never captured how long that recording is — an older take saved before " +
          "durations were measured. Names the two ways to fix it.",
      },
      "audio.takesStrip.pendingSyncTooltip": {
        description:
          "Hover title on the cloud badge of a take that has been saved on this " +
          "device but not yet uploaded to the server. Reassurance: nothing is lost " +
          "while it waits.",
      },
      "audio.takesStrip.syncFailedTooltip": {
        description:
          "Hover title on the red badge of a take whose save to the server FAILED " +
          "and will not be retried automatically. Distinct from the 'saving' badge: " +
          "that one is still on its way, this one is stuck and needs the user to " +
          "retry. Reassures that the recording itself is not lost.",
      },
      "audio.takesStrip.syncFailedRetry": {
        description:
          "Label on the small red button shown on a take that failed to save to the " +
          "server; pressing it queues the save again. Very short — it sits inline on " +
          "a compact take row.",
      },
      "audio.takesStrip.recordedByBadge": {
        description:
          "Inline provenance stamp on a compact take row: the short calendar " +
          "date the take was made and the person who made it, separated by a " +
          "middle dot. Answers 'when was this recorded, and by whom' at a glance " +
          "while auditing a line's takes. The separator may be replaced with " +
          "whatever punctuation reads naturally in the target language; keep it " +
          "very short, as it shares one row with the take's name, length and " +
          "action buttons and is truncated when the column is narrow. The exact " +
          "time is the DateTooltip hover, prefixed by recordedLabel or " +
          "generatedLabel — not this string.",
        maxLength: 40,
        placeholders: {
          date: "Short calendar date the take was made (fmtShortCalendarDate), already formatted for the user's locale — e.g. 'September 24' within the last year, else 'Sep 2024'.",
          author: "Name of the person who made the take, as recorded on the event log.",
        },
      },
      "audio.takesStrip.recordedLabel": {
        description:
          "DateTooltip hover prefix on a take a person RECORDED with a microphone. " +
          "The visible stamp is the short calendar date; this word prefixes the " +
          "full datetime on hover ('Recorded September 24, 10:52:02 PM').",
        maxLength: 16,
      },
      "audio.takesStrip.generatedLabel": {
        description:
          "DateTooltip hover prefix on a take SYNTHESISED by a text-to-speech " +
          "voice rather than spoken into a microphone. Same role as " +
          "audio.takesStrip.recordedLabel; the verb differs because the named " +
          "person chose to generate the take, they did not perform it.",
        maxLength: 16,
      },
      "audio.takesStrip.recordedByTooltip": {
        description:
          "Unused in the current UI (the take stamp's hover is DateTooltip with " +
          "audio.takesStrip.recordedLabel). Kept so existing translations do not " +
          "go missing. Was the native browser title on a recorded take's stamp.",
        placeholders: {
          datetime: "Date AND time the take was recorded, already formatted for the user's locale.",
          author: "Name of the person who recorded the take.",
        },
      },
      "audio.takesStrip.generatedByTooltip": {
        description:
          "Unused in the current UI (the take stamp's hover is DateTooltip with " +
          "audio.takesStrip.generatedLabel). Kept so existing translations do not " +
          "go missing. Was the native browser title on a generated take's stamp.",
        placeholders: {
          datetime: "Date AND time the take was generated, already formatted for the user's locale.",
          author: "Name of the person who generated the take.",
        },
      },
      "audio.takesStrip.textDriftBadge": {
        description:
          "Very short label on an amber badge marking a take that was recorded " +
          "against an OLDER version of this line's text — the wording has been " +
          "edited since the recording was made, so the audio and the text no longer " +
          "agree. Not an error: the take is fine, it just speaks the old wording. " +
          "Sits inline on a compact take row beside the take's name.",
        maxLength: 16,
      },
      "audio.takesStrip.textDriftTooltip": {
        description:
          "Hover title on that badge. Gives the date the take was recorded and " +
          "quotes the line's wording AS IT READ THEN, then says the text has since " +
          "changed and names the two reasonable responses. Deliberately not a " +
          "warning — reviewing audio against its own older wording is a normal " +
          "workflow, so the tone is informative.",
        placeholders: {
          date: "Date the recording was made, already formatted for the user's locale.",
          text: "The line's text as it read at the moment of recording, quoted verbatim.",
        },
      },
      "audio.takesStrip.playTakeTooltip": {
        description:
          "Tooltip and accessible name for a take chip's play button, shown while " +
          "that take is not playing (pressing it plays this one take).",
      },
      "audio.takesStrip.removeNoiseTooltip": {
        description:
          "Tooltip and accessible name for the button on an original take that runs " +
          "on-device noise removal, producing a new 'Cleaned' take alongside it.",
      },
      "audio.takesStrip.revertTooltip": {
        description:
          "Tooltip and accessible name for the button on a cleaned take that " +
          "switches selection back to the original recording it was cleaned from.",
      },
      "audio.takesStrip.activeTakeTooltip": {
        description:
          "Tooltip and accessible name for a take chip's selection button, shown " +
          "when that take is already the one currently in use for this line (the " +
          "button is disabled in this state).",
      },
      "audio.takesStrip.useTakeTooltip": {
        description:
          "Tooltip and accessible name for a take chip's selection button, shown " +
          "for a take that is NOT currently in use — pressing it makes this the " +
          "active take for the line.",
      },
      "audio.takesStrip.deleteTakeTooltip": {
        description:
          "Tooltip and accessible name for the button that permanently deletes one " +
          "take from the line.",
      },
      "audio.library.searchPlaceholder": {
        description:
          "Placeholder in the search box above a list of voices, which filters the list by " +
          "name as the user types. Used by the Voices sidebar panel and by the voice picker " +
          "on a single cell, either of which can hold dozens of voices. Ends with a single " +
          "ellipsis glyph.",
      },
      "audio.library.noVoicesYet": {
        description:
          "Empty-state message shown in the Voices list when the project has no " +
          "voices at all yet (before any search is typed).",
      },
      "audio.library.rowHint": {
        description:
          "Tooltip on a voice row in the sidebar, explaining its two interactions: " +
          "click to make it the active/selected voice, or drag it onto a line in the " +
          "editor to assign that voice to that line.",
      },
      "audio.library.narratorHint": {
        description:
          "Tooltip on the small narrator badge/star shown on the project's default " +
          "voice, explaining what 'narrator' means here (see audio.narrator).",
      },
      "audio.library.moreActionsLabel": {
        description:
          "Accessible name (not visible text) for the '⋯' overflow-menu button on a " +
          "voice row, which opens Edit / Set as narrator / Delete actions.",
      },
      "audio.library.moreTooltip": {
        description:
          "Tooltip for the same '⋯' overflow-menu button, shown as visible hover " +
          "text rather than to assistive tech.",
        maxLength: 12,
      },
      "audio.library.setNarrator": {
        description:
          "Item in a voice row's overflow menu that sets this voice as the " +
          "project's default narrator (see audio.narrator). Hidden once a voice is " +
          "already the narrator.",
      },
      "audio.library.voicedStats": {
        description:
          "Small status text on a voice row showing how many of the lines assigned " +
          "to this voice already have generated/recorded audio, out of how many are " +
          "assigned in total.",
        placeholders: {
          voiced: "Count of assigned lines that already have audio.",
          assigned: "Total count of lines assigned to this voice in the current file.",
        },
      },
      "audio.library.noLinesYet": {
        description:
          "Fallback status text on a voice row (instead of audio.library.voicedStats) " +
          "when this voice isn't the narrator and has no lines assigned to it at all.",
      },
      "audio.library.customEngineLabel": {
        description:
          "Small engine label under a voice's name in the Voices panel (where a TTS " +
          "voice shows its engine, e.g. 'Inworld'), for a ready custom voice trained from recordings.",
        maxLength: 12,
      },
      "audio.library.trainingEngineLabel": {
        description: "Same slot, while a custom voice is still training.",
        maxLength: 12,
      },
      "audio.library.trainingFailedLabel": {
        description: "Same slot, when training a custom voice failed.",
        maxLength: 16,
      },
      "audio.library.cloneEngineLabel": {
        description:
          "Same slot as audio.library.customEngineLabel, shown for a quick clone: a " +
          "voice copied from one short clip of a real person (Inworld instant cloning).",
        maxLength: 12,
      },
      "audio.library.characterEngineLabel": {
        description:
          "Same slot as audio.library.customEngineLabel, shown for voices picked from " +
          "the built-in list of ready-made character voices.",
        maxLength: 12,
      },
      "audio.clone.replaceButton": {
        description:
          "Everyday imperative 'Replace' button: swaps something already set for a new " +
          "one — existing audio in the Generate overwrite dialog, a saved API key in " +
          "onboarding, a quick clone's reference clip.",
        maxLength: 16,
      },
      "audio.clone.activeBadge": {
        description:
          "Small badge on the Clone voice tab once a reference clip is attached, " +
          "confirming the clone has its clip.",
        maxLength: 12,
      },
      "audio.clone.needsContext": {
        description:
          "Message shown instead of the record/upload controls when the Clone voice " +
          "tab is opened without a project/file to upload into (e.g. a detached preview).",
      },
      "audio.clone.stopRecordingButton": {
        description:
          "Button shown while recording a reference clip that stops the capture, " +
          "with the elapsed time counting up beside the label.",
        placeholders: {
          seconds: "Elapsed recording time in seconds, to one decimal place.",
        },
      },
      "audio.clone.recordButton": {
        description:
          "Button that starts recording a fresh reference clip from the microphone, " +
          "shown when no clip is attached yet.",
        maxLength: 20,
      },
      "audio.clone.uploadButton": {
        description:
          "Button that opens a file picker to upload an existing audio file as the " +
          "reference clip, shown when no clip is attached yet.",
        maxLength: 20,
      },
      "audio.clone.dropzoneTitle": {
        description:
          "Heading inside the empty dashed dropzone on the Clone voice tab, inviting " +
          "the user to attach the short clip the voice is copied from.",
      },
      "audio.clone.dropzoneHint": {
        description:
          "Subtitle under audio.clone.dropzoneTitle: what makes a good reference clip. " +
          "Record, upload, and drag-and-drop are the zone itself.",
      },
      "audio.clone.dropzoneDrop": {
        description:
          "Temporary subtitle shown while an audio file is dragged over the " +
          "reference dropzone, replacing audio.clone.dropzoneHint.",
      },
      "audio.clone.errorNotAudio": {
        description:
          "Inline error when a dropped or picked file is not audio (e.g. an image " +
          "or document), telling the user to use a short recording instead.",
      },
      "audio.clone.errorNoContext": {
        description:
          "Inline error shown if an upload is attempted with no project/file to " +
          "upload into (an unexpected state, not a normal user mistake).",
      },
      "audio.clone.errorTooLarge": {
        description:
          "Inline error shown when the chosen reference file exceeds the 8 MB size " +
          "limit, with guidance that only a short clip is actually needed.",
      },
      "audio.clone.previewTooltip": {
        description:
          "Tooltip on the small play button next to an attached reference clip, " +
          "offering to play it back so the user can confirm it's the right audio.",
      },
      "audio.clone.previewFailed": {
        description:
          "Visible label the preview button switches to if playback of the " +
          "reference clip fails to load.",
      },
      "audio.bulkProgress.cancelTooltip": {
        description:
          "Tooltip and accessible name for the small 'x' button on the bulk-progress " +
          "banner that cancels the running batch job.",
      },
      "audio.bulkProgress.changingVoices": {
        description:
          "Label on the bulk-progress banner while 'Change voice of existing audio' " +
          "runs: existing recordings are being re-voiced into their assigned character " +
          "or trained voices. Sits beside a progress bar, so keep it short.",
        maxLength: 24,
      },
      "audio.changeVoice.batchDone": {
        description:
          "Toast title after the bulk 'Change voice of existing audio' run finishes. " +
          "A take is one recorded or generated version of a line's audio.",
        placeholders: { count: "How many takes were converted." },
      },
      "audio.changeVoice.batchFailed": {
        description:
          "Toast detail after the bulk run when some conversions failed. Each failed " +
          "cell shows its own error badge with the reason.",
        placeholders: { count: "How many conversions failed." },
      },
      "audio.changeVoice.batchSkippedShared": {
        description:
          "Shown twice for the bulk 'Change voice of existing audio' run: in its " +
          "confirmation, BEFORE anything has run, and in the toast after it. So it is " +
          "in the present tense and must read true in both: these lines are left as " +
          "they are. Their recording is also used by other lines (for example a whole " +
          "chapter uploaded as one file and placed on each verse), and re-voicing one " +
          "line would re-voice the whole recording. 'Change voice' is the name of the action.",
        placeholders: { count: "How many lines are left as they are." },
      },
      "audio.changeVoice.batchSkippedNotTrained": {
        description:
          "Toast detail after the bulk run (also the confirmation's notice): cells " +
          "assigned a plain text-to-speech voice were left alone, because Change voice " +
          "needs a character voice or a voice trained from a person's recordings.",
        placeholders: { count: "How many cells were skipped." },
      },
      "audio.bulkProgress.waitingForLimit": {
        description:
          "Shown on the bulk-progress banner while a long transcription waits: the " +
          "hosted transcription service accepts only so many requests in a quarter of " +
          "an hour, so the batch pauses and carries on by itself at the time shown. " +
          "Nothing is lost and the person does not need to do anything.",
        placeholders: { time: "Clock time the batch carries on, e.g. 7:45 PM, in the reader's locale." },
      },
      "audio.transcribeRun.progressSections": {
        description:
          "Progress toast title when a recording's sections start being transcribed into " +
          "text (speech recognition), before any is done.",
        placeholders: { count: "How many sections will be transcribed.", name: "The recording's file name." },
      },
      "audio.transcribeRun.progressRecordings": {
        description:
          "Progress toast title when several recordings start being transcribed into text " +
          "(speech recognition), before any is done.",
        placeholders: { count: "How many recordings will be transcribed." },
      },
      "audio.transcribeRun.progressCount": {
        description: "Progress toast title while a transcription run goes on.",
        placeholders: { done: "How many are done so far.", count: "How many the run will do in all." },
      },
      "audio.transcribeRun.carryingOn": {
        description:
          "Progress toast title when the app picks a transcription run back up by itself " +
          "after the browser page was reloaded part-way through. Nothing is lost.",
        placeholders: {
          name: "The file name.",
          done: "How many were already done before the reload.",
          count: "How many the run will do in all.",
        },
      },
      "audio.transcribeRun.waitingForFile": {
        description:
          "Toast after a page reload, when a transcription run was stopped part-way by the " +
          "reload and its file is not open. The run picks up again by itself when the " +
          "person opens that file.",
        placeholders: {
          name: "The file name (appears twice).",
          done: "How many were done before the reload.",
          count: "How many the run will do in all.",
        },
      },
      "audio.transcribeRun.waitingForLanguage": {
        description:
          "Toast after a page reload, when a transcription run over recorded takes was " +
          "stopped part-way by the reload and its file is now open in a different target " +
          "language than the one the run was started in. The run picks up again by itself " +
          "when the person switches the file to that language.",
        placeholders: {
          name: "The file name.",
          done: "How many were done before the reload.",
          count: "How many the run will do in all.",
          language: "The target language the run was started in, e.g. 'French' (appears twice).",
        },
      },
      "audio.transcribeRun.doneSections": {
        description: "Toast when every section of a recording was transcribed into text.",
        placeholders: { count: "How many sections.", name: "The recording's file name." },
      },
      "audio.transcribeRun.doneRecordings": {
        description: "Toast when every recording in a run was transcribed into text.",
        placeholders: { count: "How many recordings." },
      },
      "audio.transcribeRun.partialSections": {
        description:
          "Toast title when some, but not all, sections of a recording were transcribed. " +
          "The line under it says how many could not be and why.",
        placeholders: {
          done: "How many were transcribed.",
          count: "How many the run set out to do.",
          name: "The recording's file name.",
        },
      },
      "audio.transcribeRun.partialRecordings": {
        description:
          "Toast title when some, but not all, recordings in a run were transcribed. The " +
          "line under it says how many could not be and why.",
        placeholders: { done: "How many were transcribed.", count: "How many the run set out to do." },
      },
      "audio.transcribeRun.failedAllNamed": {
        description: "Toast when none of a recording's sections could be transcribed.",
        placeholders: { name: "The recording's file name.", reason: "The error, as the service gave it." },
      },
      "audio.transcribeRun.failedAll": {
        description: "Toast when none of the recordings in a run could be transcribed.",
        placeholders: { reason: "The error, as the service gave it." },
      },
      "audio.transcribeRun.stopped": {
        description: "Toast when someone cancelled a transcription run part-way.",
        placeholders: { done: "How many were done before it stopped.", count: "How many the run set out to do." },
      },
      "audio.transcribeRun.failedSome": {
        description:
          "Line under a transcription toast: how many sections or recordings could not be " +
          "transcribed, and the error the first of them gave.",
        placeholders: { count: "How many failed.", reason: "The first error, as the service gave it." },
      },
      "audio.transcribeRun.heardNothing": {
        description:
          "One reason in the line under a transcription toast, before any failures: the " +
          "audio of some sections or recordings held no speech (music, silence), so there " +
          "were no words to keep. Not an error. The toast's count above leaves them out.",
        placeholders: { count: "How many sections or recordings had no speech in their audio." },
      },
      "audio.transcribeRun.retry": {
        description:
          "Button on the toast that transcribes again only the sections or recordings that " +
          "failed. 'the {count}' means those failed ones.",
        placeholders: { count: "How many failed." },
        maxLength: 24,
      },
      "audio.lineWords.progress": {
        description:
          "Progress toast title while one recording is transcribed into text (speech " +
          "recognition) so it can be cut into lines at its sentences. It goes a minute of " +
          "audio at a time.",
        placeholders: {
          name: "The recording's file name.",
          done: "How many minutes are transcribed so far.",
          count: "How many minutes the recording has (rounded up).",
        },
      },
      "audio.lineWords.partial": {
        description:
          "Toast title when only some minutes of a recording could be transcribed. The " +
          "recording is not cut into lines yet; the lines under the title say why and that " +
          "it stays one line.",
        placeholders: {
          done: "How many minutes were transcribed.",
          count: "How many minutes the recording has (rounded up).",
          name: "The recording's file name.",
        },
      },
      "audio.lineWords.staysWhole": {
        description:
          "Line under a transcription toast: the recording is not cut into lines yet. It " +
          "stays one line and keeps the words that were transcribed; Retry transcribes the " +
          "minutes still missing.",
      },
      "audio.lineWords.stopping": {
        description:
          "Progress toast title right after someone pressed Cancel on a recording that is " +
          "being transcribed a minute at a time. The minute already sent finishes, then it stops.",
        placeholders: { name: "The recording's file name." },
      },
      "audio.lineWords.reading": {
        description: "Progress toast title while a recording (often a film) is downloaded and prepared, before it is transcribed.",
        placeholders: { name: "The recording's file name." },
      },
      "audio.lineWords.readingBytes": {
        description: "Under that toast title: how much of the recording has been downloaded.",
        placeholders: { received: "Amount downloaded, already formatted with its unit (e.g. 12.0 MB).", total: "The recording's size, already formatted with its unit." },
      },
      "audio.lineWords.readStopped": {
        description: "Toast after someone pressed Cancel while the recording was still being read: nothing was transcribed and it was not split.",
        placeholders: { name: "The recording's file name." },
      },
      "audio.lineWords.stopped": {
        description:
          "Toast title after someone cancelled the transcription of a recording part-way. " +
          "The recording was not cut into lines.",
        placeholders: {
          name: "The recording's file name.",
          done: "How many minutes were transcribed before it was stopped.",
          count: "How many minutes the recording has (rounded up).",
        },
      },
      "audio.lineWords.stoppedKept": {
        description:
          "Line under the 'Stopped transcribing' toast title: the recording is still one line, " +
          "and the minutes already transcribed are remembered so they are not paid for twice.",
      },
      "audio.lineWords.transcribeRest": {
        description:
          "Button on the 'Stopped transcribing' toast: transcribes the minutes that were not " +
          "done before Cancel was pressed.",
        maxLength: 28,
      },
      "audio.lineWords.readyAfterReload": {
        description:
          "Toast after a page reload: a recording that was being transcribed in the Split " +
          "into lines dialog finished by itself. Its words were put on the line, and " +
          "choosing 'At sentences, with words' in Split into lines… again costs nothing. " +
          "'Split into lines…' and 'At sentences, with words' are the names of a menu item " +
          "and a choice in that dialog.",
        placeholders: { name: "The recording's file name." },
      },
      "audio.lineWords.dialogPartial": {
        description:
          "Message in the Split into lines dialog when only some minutes of the recording " +
          "could be transcribed. Pressing the transcribe button again sends only the minutes " +
          "still missing. {reason} is a full sentence and ends with its own full stop.",
        placeholders: {
          done: "How many minutes were transcribed.",
          count: "How many minutes the recording has (rounded up).",
          reason: "The first error, as the service gave it.",
        },
      },
      "audio.batchVoice.title": {
        description:
          "Heading of the dialog that generates spoken audio for every line the " +
          "reader has multi-selected, in one chosen voice. 'Voice' is a noun here.",
        maxLength: 28,
      },
      "audio.batchVoice.tooltip": {
        description:
          "Tooltip on the enabled generate-voice button in the selection toolbar. " +
          "It states the scope and, crucially, the difference from 'Voice together' " +
          "beside it: one take PER line rather than one shared clip.",
        placeholders: { count: "Number of selected lines that have a translation." },
      },
      "audio.batchVoice.needTranslated": {
        description:
          "Tooltip when the generate-voice button is disabled because none of the " +
          "selected lines has a translation to speak. Imperative: tells the reader " +
          "what to do.",
      },
      "audio.batchVoice.voiceLabel": {
        description:
          "Small heading over the searchable voice list in the generate-voice " +
          "dialog: which voice every selected line will be spoken in.",
        maxLength: 20,
      },
      "audio.batchVoice.existingLabel": {
        description:
          "Legend of the two-option choice in the generate-voice dialog, shown only " +
          "when some selected line already carries generated audio. Names what the " +
          "choice is about rather than asking a question.",
      },
      "audio.batchVoice.existingSkip": {
        description:
          "First of the two options: leave lines that already have generated audio " +
          "untouched. Imperative, describing what the batch will do.",
        maxLength: 30,
      },
      "audio.batchVoice.existingSkipHint": {
        description:
          "Secondary line under the 'leave them' option, stating its two " +
          "consequences: the take survives and no budget is spent.",
      },
      "audio.batchVoice.existingOverwrite": {
        description:
          "Second of the two options: speak those lines again in the chosen voice. " +
          "Imperative, describing what the batch will do.",
        maxLength: 30,
      },
      "audio.batchVoice.existingOverwriteHint": {
        description:
          "Secondary line under the 'generate again' option. It must keep the " +
          "reassurance that the earlier take is not destroyed — the new one simply " +
          "becomes the one that plays.",
      },
      "audio.batchVoice.estimate": {
        description:
          "The up-front estimate in the generate-voice dialog: how many lines will " +
          "be spoken, how many words that is, and roughly what it costs. 'about' " +
          "must stay — the real cost is only known once the lines are spoken. The " +
          "counted noun is lines, so the plural form follows {count}.",
        placeholders: {
          count: "Number of lines that will actually be generated.",
          words: "Formatted word count across those lines.",
          credits: "Formatted credit estimate, already carrying its unit.",
        },
      },
      "audio.batchVoice.allowanceExhausted": {
        description:
          "Warning in the generate-voice dialog when the org's word allowance for " +
          "the period is spent, so not one selected line can be generated. States " +
          "the fact; the billing screen is where it gets resolved.",
      },
      "audio.batchVoice.allowancePartial": {
        description:
          "Warning in the generate-voice dialog when only part of the selection " +
          "fits the remaining word allowance. Says plainly that those lines will " +
          "not be generated, so a short run is never a surprise.",
        placeholders: { count: "Number of lines that do not fit the remaining allowance." },
      },
      "audio.batchVoice.skipParatext": {
        description:
          "Clause in the generate-voice dialog's plan: this many selected rows are " +
          "headings or notes, which carry no translation to speak.",
        placeholders: { count: "Number of selected headings." },
      },
      "audio.batchVoice.skipNoText": {
        description:
          "Clause in the generate-voice dialog's plan: this many selected lines " +
          "have no committed translation yet, so there is nothing to speak.",
        placeholders: { count: "Number of selected lines this clause is about." },
      },
      "audio.batchVoice.skipHasAudio": {
        description:
          "Clause in the generate-voice dialog's plan: this many selected lines " +
          "already have generated audio and the reader chose to leave them alone.",
        placeholders: { count: "Number of selected lines this clause is about." },
      },
      "audio.batchVoice.skipInFlight": {
        description:
          "Clause in the generate-voice dialog's plan: this many selected lines are " +
          "already being generated, so the batch will not queue them twice.",
        placeholders: { count: "Number of selected lines this clause is about." },
      },
      "audio.batchVoice.skipOverAllowance": {
        description:
          "Clause in the generate-voice dialog's plan: this many selected lines sit " +
          "past the remaining word allowance.",
        placeholders: { count: "Number of selected lines this clause is about." },
      },
      "audio.batchVoice.skipDeclined": {
        description:
          "Clause in the run summary: this many lines were not spoken because the " +
          "reader declined the on-device voice model download. A choice, not a " +
          "fault — keep it neutral.",
        placeholders: { count: "Number of selected lines this clause is about." },
      },
      "audio.batchVoice.generate": {
        description:
          "The confirm button of the generate-voice dialog. It names the scope and " +
          "the voice so the click is unambiguous. 'Generate' is a verb.",
        placeholders: {
          count: "Number of lines that will be generated.",
          voice: "Name of the chosen voice, as the reader named it.",
        },
      },
      "audio.batchVoice.doneTitle": {
        description:
          "Heading of the success notice after a batch voice run where every " +
          "attempted line got audio.",
        placeholders: { count: "Number of lines that got a take." },
      },
      "audio.batchVoice.partialTitle": {
        description:
          "Heading of the notice after a batch voice run that produced some audio " +
          "and also hit failures. States the success count; the body names the " +
          "lines that failed and why.",
        placeholders: { count: "Number of lines that got a take." },
      },
      "audio.batchVoice.offline": {
        description: "Note beside the disabled Generate button in the batch voice dialog while the device is offline.",
      },
      "audio.batchVoice.failedTitle": {
        description:
          "Heading of the error notice when a batch voice run could not start at " +
          "all — it fell over before any line was attempted.",
      },
      "audio.batchVoice.moreFailures": {
        description:
          "Tail clause of the run summary when more lines failed than the notice " +
          "spells out by name.",
        placeholders: { count: "Number of further failures not named individually." },
      },
      "audio.batchVoice.stoppedAtCap": {
        description:
          "Clause in the run summary when the AI budget stopped the run partway. " +
          "Naming the unattempted lines is the point: a batch must never halt " +
          "silently.",
        placeholders: { count: "Number of planned lines the run never reached." },
      },
      "audio.batchVoice.cancelledRest": {
        description:
          "Clause in the run summary when the reader cancelled the batch from the " +
          "progress banner, stating how much was left.",
        placeholders: { count: "Number of planned lines the run never reached." },
      },
      "audio.batchVoice.skippedTotal": {
        description:
          "Clause in the run summary giving the total number of selected lines the " +
          "batch did not speak, for whichever reason. The dialog's plan is where " +
          "the reasons are itemised.",
        placeholders: { count: "Number of selected lines this clause is about." },
      },
      "audio.voice.bright": {
        description:
          "One of a fixed set of one-word tone/character descriptions for a named " +
          "Gemini TTS voice (e.g. 'Zephyr — Bright'), reused verbatim across several " +
          "voices that share the same description in Google's own voice catalog. Not " +
          "yet rendered anywhere in the app (data reserved for a future voice-picker " +
          "list) — keep it a short, standalone adjective, not a sentence.",
      },
      "audio.voice.upbeat": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.informative": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.firm": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.excitable": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.youthful": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.breezy": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.easyGoing": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.breathy": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.clear": {
        description:
          "See audio.voice.bright — same class of key. Describes a VOICE's tone " +
          "(distinct, easy to make out), an adjective — not the 'Clear' button " +
          "(common.clear) that resets a filter or field, which is an imperative verb.",
      },
      "audio.voice.smooth": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.gravelly": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.soft": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.even": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.mature": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.forward": {
        description:
          "See audio.voice.bright — same class of key. Describes a VOICE's personality " +
          "(direct, assertive), an adjective — not the browser-style 'Forward' history " +
          "button (nav.historyControls.forward), which is a navigation command.",
      },
      "audio.voice.friendly": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.casual": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.gentle": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.lively": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.knowledgeable": { description: "See audio.voice.bright — same class of key." },
      "audio.voice.warm": { description: "See audio.voice.bright — same class of key." },
      "audio.provider.inworldHint": {
        description:
          "Tooltip on the Inworld TTS engine card in the TTS engine picker (New " +
          "Voice dialog). Hosted Inworld has two models: Standard is TTS 2 Flash " +
          "(faster) and Highest is TTS 2. No user API key, and usage is metered.",
      },
      "audio.provider.elevenLabsHint": {
        description: "Tooltip on the ElevenLabs engine card in the TTS engine picker. The user must supply their own ElevenLabs API key; 'speech-to-speech' means re-voicing an existing recording into another voice. ElevenLabs is a brand name: do not translate it.",
      },
      "audio.elevenLabs.connectTitle": {
        description: "Screen-reader name of the one-row form where the user pastes their own ElevenLabs API key. ElevenLabs is a brand name: do not translate it.",
      },
      "audio.elevenLabs.keyPlaceholder": {
        description: "Placeholder inside the masked input where the user pastes their own ElevenLabs API key. ElevenLabs is a brand name: do not translate it.",
      },
      "audio.elevenLabs.keyAriaLabel": {
        description: "Screen-reader name of the masked input for the user's ElevenLabs API key.",
      },
      "audio.elevenLabs.connectButton": {
        description: "Button that checks the pasted ElevenLabs key against the user's account and saves it on this device. Short: sits beside the key input.",
      },
      "audio.elevenLabs.keyStaysOnDevice": {
        description: "Muted note under the key input, followed by ' \u00b7 Get a key': the ElevenLabs key is stored only in this browser for this user and is never shared with the project or teammates. Keep it very short.",
      },
      "audio.elevenLabs.getKey": {
        description: "Link that opens the ElevenLabs website's API-keys page in a new tab, where the user can create a key.",
      },
      "audio.elevenLabs.disconnect": {
        description: "Small text button at the end of the connected ElevenLabs line that removes the saved key from this device.",
      },
      "audio.elevenLabs.restrictedKeyNeeds": {
        description: "Muted lead-in under the ElevenLabs API key input, followed by small chips naming the permissions a restricted ElevenLabs key must have (e.g. 'Text to Speech', 'Voices: Write'). The chip names are ElevenLabs' own English labels and are not translated.",
      },
      "audio.elevenLabs.permissionOptional": {
        description: "Small word after one ElevenLabs permission chip ('User: Read') saying the key works without it. Lowercase, very short.",
      },
      "audio.elevenLabs.permission.textToSpeech": {
        description: "Tooltip on the 'Text to Speech' ElevenLabs permission chip under the API key input: what Aquilla uses that permission for.",
      },
      "audio.elevenLabs.permission.speechToSpeech": {
        description: "Tooltip on the 'Speech to Speech' ElevenLabs permission chip: Aquilla's Change voice re-voices an existing recording in another voice.",
      },
      "audio.elevenLabs.permission.voices": {
        description: "Tooltip on the 'Voices: Write' ElevenLabs permission chip: what Aquilla does with the user's ElevenLabs voices and ElevenLabs' public voice library. ElevenLabs is a brand name.",
      },
      "audio.elevenLabs.permission.models": {
        description: "Tooltip on the 'Models' ElevenLabs permission chip: Aquilla lists ElevenLabs' text-to-speech models in a picker.",
      },
      "audio.elevenLabs.permission.user": {
        description: "Tooltip on the optional 'User: Read' ElevenLabs permission chip: it only lets Aquilla show the account's remaining character quota and whether the plan allows voice cloning.",
      },
      "audio.elevenLabs.accountUnavailable": {
        description: "Shown on the connected ElevenLabs line (after 'ElevenLabs \u00b7 ') when the account lookup failed for a reason we cannot name (e.g. offline). A Retry button follows.",
      },
      "audio.elevenLabs.checkingAccount": {
        description: "Shown on the connected ElevenLabs line (after 'ElevenLabs \u00b7 ') while the app reads the account's quota.",
      },
      "audio.inspector.title": {
        description: "Small heading at the top of the clip inspector, the side panel shown while one speech clip is selected on the timeline.",
      },
      "audio.inspector.backToVoices": {
        description: "Accessible label of the back arrow in a voice side panel (clip inspector, Add a voice, Make speech). It returns to the list of the project's voices.",
      },
      "audio.inspector.takeGone": {
        description: "Shown in the clip inspector when the selected clip was deleted or replaced while the panel was open.",
      },
      "audio.inspector.recording": {
        description: "Shown under a clip's name in the clip inspector when a person recorded it and we do not know who.",
      },
      "audio.inspector.playTake": {
        description: "Accessible label of the play button in the clip inspector.",
      },
      "audio.inspector.pauseTake": {
        description: "Accessible label of the pause button in the clip inspector while the clip plays.",
      },
      "audio.inspector.howMade": {
        description: "Section heading in the clip inspector, above the numbered steps that produced the clip (recorded, spoken by a voice, changed into another voice).",
      },
      "audio.inspector.stepRecorded": {
        description: "A step in 'How this was made': the audio is a person's recording and we do not know whose.",
      },
      "audio.inspector.stepSpoken": {
        description: "A step in 'How this was made': a synthetic voice read the line's text aloud (text to speech).",
        placeholders: {
          "name": "The voice's name in the project, e.g. 'Layla'.",
        },
      },
      "audio.inspector.stepRevoiced": {
        description: "A step in 'How this was made': the earlier audio was converted so it sounds like another voice (speech to speech). The words and timing stay the same.",
        placeholders: {
          "name": "The voice's name in the project, e.g. 'Chip Ingram'.",
        },
      },
      "audio.inspector.removedVoice": {
        description: "Stands in for a voice's name in 'How this was made' when that voice has since been deleted from the project.",
      },
      "audio.inspector.delivery": {
        description: "Section heading in the clip inspector, above the controls for how the line is spoken: speed, stability, expressiveness and tags.",
      },
      "audio.inspector.deliveryNeedsElevenLabs": {
        description: "Shown in the clip inspector's Delivery section when the line's voice does not come from ElevenLabs, so the controls do not apply. ElevenLabs is a brand name: do not translate it.",
        placeholders: {
          "name": "The voice's name in the project.",
        },
      },
      "audio.inspector.scope": {
        description: "Accessible name of the two-way switch in the clip inspector that says whether the delivery sliders change only this line or the voice for all its lines.",
      },
      "audio.inspector.scopeLine": {
        description: "One side of the delivery scope switch: the sliders change only the selected line.",
      },
      "audio.inspector.scopeVoice": {
        description: "The other side of the delivery scope switch: the sliders change the voice itself, so every line that voice speaks.",
        placeholders: {
          "name": "The voice's name in the project, e.g. 'Layla'.",
        },
      },
      "audio.inspector.expressiveness": {
        description: "Label of a slider in the clip inspector: how much the voice exaggerates its style (ElevenLabs 'style exaggeration'). 0% is the voice's own delivery.",
      },
      "audio.inspector.closeness": {
        description: "Label of a slider in the clip inspector: how closely the speech sticks to the original voice (ElevenLabs 'similarity').",
      },
      "audio.inspector.characterVoice": {
        description: "Section title in the clip inspector, shown for a take that was changed into a character's voice: the sliders under it tune that character's voice.",
        placeholders: {
          "name": "The character voice's name in the project, e.g. 'Chip'.",
        },
      },
      "audio.inspector.characterVoiceNote": {
        description: "Note under the character voice's sliders in the clip inspector. 'Regenerate' is the button below that speaks the line again; match its translation.",
        placeholders: {
          "name": "The character voice's name in the project, e.g. 'Chip'.",
        },
      },
      "audio.inspector.tags": {
        description: "Label above the row of tag chips in the clip inspector. A tag is a delivery direction such as 'whispers' or 'sighs' that the voice performs; it is not part of the translation.",
      },
      "audio.inspector.otherTag": {
        description: "The last chip in the tag row of the clip inspector: opens a small field to type a tag that is not in the list.",
      },
      "audio.inspector.otherTagAriaLabel": {
        description: "Accessible label of the small field for typing a custom delivery tag in the clip inspector.",
      },
      "audio.inspector.otherTagPlaceholder": {
        description: "Placeholder in the small field for typing a custom delivery tag. Give one short example of a delivery direction.",
      },
      "audio.inspector.tagsNote": {
        description: "Note under the tag chips in the clip inspector, when the voice's model understands tags.",
      },
      "audio.inspector.tagsNeedModel": {
        description: "Note under the tag chips in the clip inspector, when the voice's ElevenLabs model does not understand tags. A link to switch model follows.",
        placeholders: {
          "name": "The voice's name in the project.",
          "model": "The ElevenLabs model's product name, e.g. 'Multilingual v2'. Not translated.",
        },
      },
      "audio.inspector.useTagModel": {
        description: "Link after the note that the voice's model cannot perform tags: switches the voice to the 'Eleven v4' model, which can. 'Eleven v4' is a product name: do not translate it.",
      },
      "audio.inspector.regenerate": {
        description: "Main button in the clip inspector: speaks the selected line again with the current delivery and adds the result as a new take.",
      },
      "audio.inspector.hearItFirst": {
        description: "Button in the clip inspector beside Regenerate: plays the line with the current delivery without saving a take.",
      },
      "audio.inspector.voice": {
        description: "Section heading in the clip inspector, above the controls for which voice speaks the line.",
      },
      "audio.inspector.lineVoice": {
        description: "Sentence in the clip inspector's Voice section naming the voice cast on the selected line.",
        placeholders: {
          "name": "The voice's name in the project.",
        },
      },
      "audio.inspector.useVoice": {
        description: "Accessible label of a voice chip in the clip inspector: casts that voice on the selected line.",
        placeholders: {
          "name": "The voice's name in the project.",
        },
      },
      "audio.inspector.newVoiceFromTake": {
        description: "Button in the clip inspector's Voice section, shown for a person's recording: starts training a new voice from this recording.",
      },
      "audio.addVoice.title": {
        description: "Heading of the side panel for adding a voice to the project.",
      },
      "audio.addVoice.searchPlaceholder": {
        description: "Placeholder of the search field in the Add a voice panel. It searches the user's ElevenLabs voices and ElevenLabs' public voice library together.",
      },
      "audio.addVoice.onlyLanguage": {
        description: "Toggle chip under the search field in the Add a voice panel: limits the public voice library to voices in the project's target language.",
        placeholders: {
          "language": "The target language as the project names it, e.g. 'Arabic' or 'ar'.",
        },
      },
      "audio.addVoice.account": {
        description: "Section heading in the Add a voice panel: voices the user already has in their own ElevenLabs account. ElevenLabs is a brand name: do not translate it.",
      },
      "audio.addVoice.library": {
        description: "Section heading in the Add a voice panel: voices from ElevenLabs' public, shared library that the user has not saved yet. ElevenLabs is a brand name: do not translate it.",
      },
      "audio.addVoice.inProject": {
        description: "Shown in place of the Add button for a voice that is already one of the project's voices.",
      },
      "audio.addVoice.addAriaLabel": {
        description: "Accessible label of the Add button next to a voice in the Add a voice panel.",
        placeholders: {
          "name": "The voice's name.",
        },
      },
      "audio.addVoice.makeNew": {
        description: "Section heading in the Add a voice panel, above the ways to create a voice that does not exist yet.",
      },
      "audio.addVoice.cloneTitle": {
        description: "Title of an option in the Add a voice panel: copy a real person's voice from a short clip.",
      },
      "audio.addVoice.cloneBody": {
        description: "Description under 'Clone a real speaker' in the Add a voice panel.",
      },
      "audio.addVoice.designTitle": {
        description: "Title of an option in the Add a voice panel: choose a ready-made voice from another engine, or describe one in words to have it designed.",
      },
      "audio.addVoice.designBody": {
        description: "Description under 'Pick or describe a voice' in the Add a voice panel.",
      },
      "audio.addVoice.trainTitle": {
        description: "Title of an option in the Add a voice panel: train a custom voice from 5 to 60 minutes of one speaker's recordings. Aquilla is the product name: do not translate it.",
      },
      "audio.addVoice.trainBody": {
        description: "Description under 'Train a voice on Aquilla' in the Add a voice panel. ElevenLabs is a brand name: do not translate it.",
      },
      "audio.addVoice.consentNote": {
        description: "Note at the bottom of the Add a voice panel.",
      },
      "audio.makeSpeech.makingLine": {
        description: "Tooltip and accessible label of the sparkle button beside the record button on an empty line of the timeline, while that line's speech is being made. It shows a spinner and cannot be clicked until it is done.",
      },
      "audio.makeSpeech.ghost": {
        description: "Tooltip and accessible label of the grey sparkle-icon button beside the record button on an empty line of the timeline. Clicking it picks the line and opens the Make speech panel; nothing is generated yet. Shift is the keyboard key.",
      },
      "audio.makeSpeech.shiftHint": {
        description: "Hint under the list of selected lines in the Make speech panel. Shift is the keyboard key.",
      },
      "audio.makeSpeech.translateNone": {
        description: "Note in step 1 (Translate) of the Make speech panel when every selected line already has its translation.",
      },
      "audio.makeSpeech.translateSome": {
        description: "Note in step 1 (Translate) of the Make speech panel: how many of the selected lines have no translation. They are drafted automatically, then shown to the user to check and edit before any speech is made.",
        placeholders: { count: "How many lines have no translation yet." },
      },
      "audio.makeSpeech.title": {
        description: "Heading of the Make speech side panel.",
      },
      "audio.makeSpeech.step1": {
        description: "Title of step 1 in the Make speech panel: lines with no translation are translated automatically. There is nothing to choose in this step.",
      },
      "audio.makeSpeech.step2": {
        description: "Title of step 2 in the Make speech panel: a voice reads the text aloud.",
      },
      "audio.makeSpeech.readerAriaLabel": {
        description: "Accessible label of the voice picker in step 2 of the Make speech panel. The voice picked reads every selected line.",
      },
      "audio.makeSpeech.speedOwn": {
        description: "Shown beside the Speed slider in step 2 of the Make speech panel while the slider has not been moved: the lines are read at the speed already set on the voice.",
      },
      "audio.makeSpeech.speedReset": {
        description: "Accessible name of the small reset button beside the Speed value in the Make speech panel; clears the speed chosen for these lines.",
      },
      "audio.makeSpeech.tags": {
        description: "Label above the audio-tag chips (whispers, sighs…) in step 2 of the Make speech panel. The tags chosen apply to every line the run is about.",
      },
      "audio.makeSpeech.tagsSomeSkipped": {
        description: "Note under the tag chips in the Make speech panel when at least one of the reading voices uses an ElevenLabs model that does not understand audio tags.",
      },
      "audio.makeSpeech.step3": {
        description: "Title of step 3 in the Make speech panel: the spoken audio is converted to sound like another voice (speech to speech). Optional; switched on and off by a toggle.",
      },
      "audio.makeSpeech.characterAriaLabel": {
        description: "Accessible label of the voice picker in step 3 (Clone) of the Make speech panel.",
      },
      "audio.makeSpeech.run": {
        description: "Main button of the Make speech panel.",
        placeholders: {
          "count": "How many lines it will run on.",
        },
      },
      "audio.makeSpeech.newTakeNote": {
        description: "Note under the main button of the Make speech panel.",
      },
      "audio.makeSpeech.progress": {
        description: "Heading above the per-line progress list in the Make speech panel.",
      },
      "audio.makeSpeech.progressCount": {
        description: "Count beside the Progress heading in the Make speech panel.",
        placeholders: {
          "done": "Lines finished so far.",
          "total": "Lines in this run.",
        },
      },
      "audio.makeSpeech.stateWaiting": {
        description: "A line's state in the Make speech progress list: not started yet.",
      },
      "audio.makeSpeech.stateReview": {
        description: "A line's state in the Make speech progress list: it was translated and left for a person to check; no speech was made.",
      },
      "audio.makeSpeech.stateSkipped": {
        description: "A line's state in the Make speech progress list: skipped because it has no text to speak.",
      },
      "audio.makeSpeech.stateFailed": {
        description: "A line's state in the Make speech progress list: a step failed. The reason is shown on the line under it.",
      },
      "audio.makeSpeech.stepTranslating": {
        description: "A line's state in the Make speech progress list: step 1 is running.",
      },
      "audio.makeSpeech.stepSpeaking": {
        description: "A line's state in the Make speech progress list: step 2 (text to speech) is running.",
      },
      "audio.makeSpeech.stepRevoicing": {
        description: "A line's state in the Make speech progress list: step 3 (Clone, speech to speech) is running.",
      },
      "audio.makeSpeech.selectedCount": {
        description: "Heading in the Make speech panel above the list of lines it will run on: the lines selected on the timeline.",
        placeholders: { count: "How many lines are selected." },
      },
      "audio.makeSpeech.noLines": {
        description: "Shown in the Make speech panel in place of the list of lines when no line is selected on the timeline.",
      },
      "audio.makeSpeech.cloneToggle": {
        description: "Accessible label of the on/off switch beside the 'Clone' step title in the Make speech panel.",
      },
      "audio.makeSpeech.cloneOff": {
        description: "Note in step 3 (Clone) of the Make speech panel while the clone switch is off: the lines stay in the voice picked in step 2.",
      },
      "audio.makeSpeech.cloneNoVoices": {
        description: "Note in step 3 (Clone) of the Make speech panel when the project has no voice that speech can be cloned into (only trained voices and ElevenLabs voices can). ElevenLabs is a brand name: do not translate it.",
      },
      "audio.makeSpeech.translateUnavailable": {
        description: "Reason shown under a line in the Make speech progress list when translating it failed because the project has no AI translation model available.",
      },
      "audio.makeSpeech.saveUnavailable": {
        description: "Reason shown under a line in the Make speech progress list when the user's edit in the review dialog could not be saved.",
      },
      "audio.makeSpeech.cloneVoiceGone": {
        description: "Reason shown under a line in the Make speech progress list when the voice chosen in step 3 (Clone) no longer exists.",
      },
      "audio.makeSpeech.cloneNoTake": {
        description: "Reason shown under a line in the Make speech progress list when step 3 (Clone) found no spoken audio to convert.",
      },
      "audio.makeSpeech.blockedElevenLabsKey": {
        description: "Under the voice chips in Make speech step 2: why an ElevenLabs voice can't be picked. The user hasn't connected their own ElevenLabs API key on this device. 'Add a voice' is the name of the sidebar view where the key is connected. ElevenLabs is a brand name: do not translate it.",
        placeholders: { name: "The voice's name, e.g. 'Layla'." },
      },
      "audio.makeSpeech.blockedGeminiKey": {
        description: "Under the voice chips in Make speech step 2: why a Gemini voice can't be picked. The project has no Gemini API key on this device; the key is added in the project settings. Gemini is a brand name: do not translate it.",
        placeholders: { name: "The voice's name, e.g. 'Kore'." },
      },
      "audio.makeSpeech.blockedTraining": {
        description: "Under the voice chips in Make speech step 2: why a voice trained from the organization's recordings can't be picked yet. Training takes a few minutes.",
        placeholders: { name: "The voice's name, e.g. 'Hearth'." },
      },
      "audio.makeSpeech.blockedTrainingFailed": {
        description: "Under the voice chips in Make speech step 2: why a voice trained from the organization's recordings can't be picked. Its training failed.",
        placeholders: { name: "The voice's name, e.g. 'Hearth'." },
      },
      "audio.makeSpeech.blockedLanguage": {
        description: "Under the voice chips in Make speech step 2: why a voice can't be picked. It was made for one language and the lines being spoken are in another.",
        placeholders: { name: "The voice's name, e.g. 'Nova'.", language: "The voice's language name, e.g. 'English (United States)'." },
      },
      "audio.makeSpeech.noUsableVoice": {
        description: "Shown in Make speech step 2 when no voice in the project can speak the selected lines (every voice is blocked; the reasons are listed below it).",
      },
      "audio.makeSpeech.cloneNotCloneable": {
        description: "Reason shown under a line in the Make speech progress list when the voice chosen for step 3 (Clone) cannot be used for speech-to-speech. ElevenLabs is a brand name: do not translate it.",
        placeholders: { name: "The voice's name, e.g. 'Narrator'." },
      },
      "audio.makeSpeech.noReason": {
        description: "Shown after the name of the step that failed (e.g. 'Speaking: ') under a failed line in the Make speech progress list, when the engine gave no reason. Starts lowercase because it follows a colon.",
      },
      "audio.makeSpeech.reviewTitle": {
        description: "Title of the dialog that opens after Make speech translated lines, before any speech is made. The user reads and can edit each translation.",
      },
      "audio.makeSpeech.reviewBody": {
        description: "Sentence under the title of the Make speech review dialog.",
      },
      "audio.makeSpeech.reviewConfirm": {
        description: "Main button of the Make speech review dialog: keep the text as shown (with any edits) and go on to make the speech.",
      },
      "audio.makeSpeech.reviewCancel": {
        description: "Secondary button of the Make speech review dialog: make no speech. The translations are kept.",
      },
      "audio.elevenLabs.connectedNoQuota": {
        description: "Shown on the connected ElevenLabs line (after 'ElevenLabs \u00b7 ') in place of the quota, when the user's API key works but is not allowed to read the account's quota.",
      },
      "audio.elevenLabs.connectedNoQuotaHint": {
        description: "Hover text on the connected ElevenLabs line when it says 'Connected' in place of a quota: the key is restricted, so the remaining characters cannot be read. ElevenLabs is a brand name: do not translate it.",
      },
      "audio.elevenLabs.charactersLeft": {
        description: "Quota on the connected ElevenLabs line, shown after 'ElevenLabs \u00b7 ': how many characters of text the user's ElevenLabs plan can still speak this billing period.",
        placeholders: {
          "left": "Characters remaining, already formatted with digit grouping (e.g. 87,660).",
        },
      },
      "audio.elevenLabs.searchPlaceholder": {
        description: "Placeholder of the search box above the grid of the user's ElevenLabs voices.",
      },
      "audio.elevenLabs.searchAriaLabel": {
        description: "Screen-reader name of the search box above the ElevenLabs voice grid.",
      },
      "audio.elevenLabs.categoryPremade": {
        description: "First part of an ElevenLabs voice card's muted subtitle (e.g. 'Premade \u00b7 American \u00b7 Female'): one of ElevenLabs' own stock voices. One word if possible.",
      },
      "audio.elevenLabs.categoryCloned": {
        description: "First part of an ElevenLabs voice card's muted subtitle: a voice cloned from recordings of a real person (also what a freshly cloned voice says). One word if possible.",
      },
      "audio.elevenLabs.categoryDesigned": {
        description: "First part of an ElevenLabs voice card's muted subtitle: a synthetic voice designed from a text description in ElevenLabs. One word if possible.",
      },
      "audio.elevenLabs.categoryProfessional": {
        description: "First part of an ElevenLabs voice card's muted subtitle: an ElevenLabs Professional Voice Clone (high-fidelity clone trained on long recordings). One word if possible.",
      },
      "audio.elevenLabs.loadingVoices": {
        description: "Screen-reader label for the placeholder cards shown while the ElevenLabs voice list loads.",
      },
      "audio.elevenLabs.noVoices": {
        description: "Empty state of the ElevenLabs voice grid when the search matches nothing.",
      },
      "audio.elevenLabs.loadMore": {
        description: "Quiet text button under the voice grid that loads the next page of the account's voices.",
      },
      "audio.elevenLabs.playPreviewAriaLabel": {
        description: "Screen-reader name of a voice card's round avatar, which plays ElevenLabs' sample clip of that voice.",
        placeholders: {
          "name": "The ElevenLabs voice's name, e.g. Rachel.",
        },
      },
      "audio.elevenLabs.pausePreviewAriaLabel": {
        description: "Screen-reader name of the voice card's avatar while its sample clip plays.",
        placeholders: {
          "name": "The ElevenLabs voice's name, e.g. Rachel.",
        },
      },
      "audio.elevenLabs.selectVoiceAriaLabel": {
        description: "Screen-reader name of a voice card; activating it makes that ElevenLabs voice this cast voice's voice.",
        placeholders: {
          "name": "The ElevenLabs voice's name, e.g. Rachel.",
        },
      },
      "audio.elevenLabs.modelLabel": {
        description: "Label of the select choosing which ElevenLabs speech model reads the lines.",
      },
      "audio.elevenLabs.modelProject": {
        description: "First option of a voice's model select: the voice has no model of its own and speaks with the one chosen for the whole project.",
        placeholders: {
          "model": "The project's ElevenLabs model, by product name, e.g. 'Eleven v3'. Not translated.",
        },
      },
      "audio.elevenLabs.projectModelLabel": {
        description: "Label of the select in the Voices panel that chooses one ElevenLabs speech model for the whole project. 'ElevenLabs' is a product name.",
      },
      "audio.elevenLabs.projectModelHelp": {
        description: "Help line under the project's ElevenLabs model select. 'Adjust' is the name of the button in a voice's settings that opens its own model and sliders; match its translation.",
      },
      "audio.elevenLabs.modelMultilingualV2": {
        description: "One-line description under the 'Multilingual v2' model option (product name, not translated).",
      },
      "audio.elevenLabs.modelV4": {
        description: "One-line description of ElevenLabs' 'Eleven v4' speech model in the model picker. 'Tags' are bracketed delivery directions in the text, such as [whispers]; keep the bracketed example untranslated.",
      },
      "audio.elevenLabs.modelV3": {
        description: "One-line description under the 'Eleven v3' model option (product name, not translated).",
      },
      "audio.elevenLabs.modelFlash": {
        description: "One-line description under the 'Flash v2.5' model option (product name, not translated).",
      },
      "audio.elevenLabs.stability": {
        description: "Slider label inside 'Adjust': how consistent versus expressive the ElevenLabs voice is from line to line.",
      },
      "audio.elevenLabs.speed": {
        description: "Slider label inside 'Adjust': talking speed of the ElevenLabs voice.",
      },
      "audio.elevenLabs.stopPreview": {
        description: "The 'Hear it' button while its sample plays; stops playback.",
      },
      "audio.elevenLabs.previewSample": {
        description: "The sample sentence 'Hear it' speaks aloud. Translate it into the UI language (the opening of the Gospel of John, as your language's Bible renders it).",
      },
      "audio.elevenLabs.errorVoiceRequired": {
        description: "Error under the New voice form when saving an ElevenLabs voice before choosing one from the grid.",
      },
      "audio.elevenLabs.clonePlanNote": {
        description: "Notice at the top of the clone step when the connected ElevenLabs plan cannot clone voices.",
      },
      "audio.elevenLabs.cloneRecordingTips": {
        description: "Muted tips inside the drop zone for cloning samples. Keep the separator and the number.",
      },
      "audio.elevenLabs.cloneFromLines": {
        description: "Muted lead-in, lowercase, inside a clone drop zone (ElevenLabs clone step, and the Clone voice tab): below it, chips name this project's recorded lines by their text; tapping one adds that recording as a cloning sample (on the Clone voice tab, uses it as the one reference clip).",
      },
      "audio.elevenLabs.cloneFromLinesAriaLabel": {
        description: "Screen-reader name of the list of chips for this project's recorded lines that can be added as cloning samples.",
      },
      "audio.elevenLabs.cloneMinimumHint": {
        description: "Hint beside the recordings total while there is too little audio to clone.",
        placeholders: {
          "seconds": "Minimum seconds of speech ElevenLabs needs, e.g. 10.",
        },
      },
      "audio.elevenLabs.cloneRecommendedHint": {
        description: "Hint beside the recordings total once the minimum is met but more audio would help.",
      },
      "audio.elevenLabs.cloneGreatHint": {
        description: "Hint beside the recordings total once there is enough audio for a good clone.",
      },
      "audio.elevenLabs.cloning": {
        description: "Label of the Clone voice button while ElevenLabs creates the voice.",
      },
      "audio.elevenLabs.cloneButton": {
        description: "Primary button of the clone step that creates the ElevenLabs voice clone from the samples (after the consent box is ticked).",
      },
      "audio.elevenLabs.cloneNameFirst": {
        description: "Muted note under a disabled Clone voice button when the Name field at the top of the dialog is empty.",
      },
      "audio.elevenLabs.cloneCard": {
        description: "Last card in the ElevenLabs voice grid (dashed outline, with a plus): opens the step that makes a new ElevenLabs voice from recordings of a real speaker. Keep short.",
      },
      "audio.elevenLabs.cloneTotal": {
        description: "Footer of the clone step's recordings list: the combined length of all recordings.",
        placeholders: {
          "duration": "Total length as minutes:seconds, e.g. 1:30.",
        },
      },
      "audio.elevenLabs.adjust": {
        description: "Small text button with a chevron under the ElevenLabs voice grid; opens the model, stability and speed settings. A verb, one word if possible.",
      },
      "audio.elevenLabs.hearIt": {
        description: "Small button inside 'Adjust' that speaks a short sample line with the chosen voice, model and settings. Keep short.",
      },
      "audio.aiError.elevenLabsNoKeyTitle": {
        description: "Popover title when a line uses an ElevenLabs voice but this device has no ElevenLabs key connected.",
      },
      "audio.aiError.elevenLabsNoKeyBody": {
        description: "Popover body: how to connect the user's own ElevenLabs key. 'Project settings → Voice' names a settings page and section; use their translated names.",
      },
      "audio.aiError.elevenLabsInvalidKeyTitle": {
        description: "Popover title when ElevenLabs answers that the user's API key is invalid or revoked.",
      },
      "audio.aiError.elevenLabsInvalidKeyBody": {
        description: "Popover body for an invalid ElevenLabs key: the fix is to replace it.",
      },
      "audio.aiError.elevenLabsMissingPermissionTitle": {
        description: "Popover title when the user's own ElevenLabs API key is valid but restricted, and lacks the permission for the action they tried (reading text aloud, re-voicing a recording, cloning). ElevenLabs is a brand name: do not translate it.",
      },
      "audio.aiError.elevenLabsMissingPermissionBody": {
        description: "Popover body for a restricted ElevenLabs API key: names the missing permission and says to edit the key in ElevenLabs. ElevenLabs is a brand name: do not translate it.",
        placeholders: {
          "permission": "ElevenLabs' own identifier for the permission, shown as is (e.g. text_to_speech, voices_write). Do not translate.",
        },
      },
      "audio.aiError.elevenLabsMissingPermissionUnnamedBody": {
        description: "Popover body for a restricted ElevenLabs API key when ElevenLabs did not say which permission is missing. ElevenLabs is a brand name: do not translate it.",
      },
      "audio.aiError.elevenLabsQuotaTitle": {
        description: "Popover title when the user's ElevenLabs plan has used up its characters for the billing period.",
      },
      "audio.aiError.elevenLabsQuotaBody": {
        description: "Popover body for an exhausted ElevenLabs quota. It is the user's ElevenLabs plan, not Aquilla's allowance.",
      },
      "audio.aiError.elevenLabsCloneNotAllowedTitle": {
        description: "Popover title when the user's ElevenLabs plan cannot create voice clones.",
      },
      "audio.aiError.elevenLabsCloneNotAllowedBody": {
        description: "Popover body when cloning is not on the user's ElevenLabs plan.",
      },
      "audio.aiError.elevenLabsRateLimitedTitle": {
        description: "Popover title when ElevenLabs (or our per-user limit for it) refuses because of too many requests.",
      },
      "audio.aiError.elevenLabsRateLimitedBody": {
        description: "Popover body for an ElevenLabs rate limit: waiting is the whole fix.",
      },
      "audio.aiError.elevenLabsFailedTitle": {
        description: "Popover title for any other ElevenLabs failure.",
      },
      "audio.aiError.elevenLabsFailedBody": {
        description: "Popover body for a generic ElevenLabs failure. Names only ElevenLabs.",
      },
      "audio.provider.geminiHint": {
        description:
          "Tooltip on the Gemini engine card in the TTS engine picker. 'BYOK' = " +
          "bring your own key — the user must supply their own Google AI key for this " +
          "engine to work.",
      },
      "audio.provider.mmsHintSherpa": {
        description:
          "Tooltip on the MMS engine card in the TTS engine picker, shown in the " +
          "build variant that loads on-device voices from the Sherpa-ONNX MMS " +
          "mirror. 'Sherpa-ONNX' is a proper name for the runtime — do not translate " +
          "it.",
      },
      "audio.provider.mmsHintHosted": {
        description:
          "Tooltip on the MMS engine card, shown in the build variant that loads " +
          "on-device voices from Aquilla's own hosted MMS model bucket rather than " +
          "the Sherpa-ONNX mirror.",
      },
      "audio.provider.mmsHintFallback": {
        description:
          "Tooltip on the MMS engine card, shown when neither the Sherpa-ONNX mirror " +
          "nor a hosted model bucket is configured — a generic fallback description.",
      },
      "audio.castGutter.namedTooltip": {
        description:
          "Hover/accessible text on a line's small voice-avatar circle (the 'cast " +
          "gutter'), shown when the line has an explicitly cast character whose name " +
          "differs from the voice's own name — e.g. 'Peter — voiced by Kore'.",
        placeholders: {
          castName: "The diarized/VTT speaker (character) name. User content — do not translate.",
          voiceName: "The TTS voice's own name (e.g. 'Kore'). Proper name — do not translate.",
        },
      },
      "audio.castGutter.defaultTooltip": {
        description:
          "Hover/accessible text on the cast-gutter avatar, shown when the line falls " +
          "back to the default/narrator voice instead of an explicit cast choice — " +
          "e.g. 'Kore — default (no one cast yet)'.",
        placeholders: {
          voiceName: "The fallback voice's own name (e.g. 'Kore'). Proper name — do not translate.",
        },
      },
      "audio.castGutter.cameraTooltip": {
        description:
          "Hover/accessible text on the cast-gutter avatar for a line that carries a " +
          "camera angle (AQU-1279). Appends the angle to whichever cast text already " +
          "describes the line — e.g. 'Peter — voiced by Kore · on camera'. The angle " +
          "matters to the subtitle workflow even when the dubbing side ignores it, so " +
          "it must be readable in the editor and not only in the timeline lens.",
        placeholders: {
          label:
            "The already-resolved cast text for this avatar (see " +
            "audio.castGutter.namedTooltip / .defaultTooltip / .recordingTooltip), " +
            "inserted verbatim.",
          camera:
            "The camera angle in words ('on camera', 'off camera', 'group shot', " +
            "'mixed'), from cameraLabel() in lib/timeline/cue-character.",
        },
      },
      "audio.castGutter.chooseCharacterAriaLabel": {
        description:
          "Accessible name of the cast-gutter avatar's popover-trigger button, which " +
          "opens the voice picker. Appends an action to whichever hover text " +
          "(audio.castGutter.namedTooltip or .defaultTooltip) already describes the " +
          "current cast state, so a screen-reader user hears both the state and what " +
          "clicking does.",
        placeholders: {
          tooltip:
            "The already-resolved hover text for this avatar (see " +
            "audio.castGutter.namedTooltip / .defaultTooltip), inserted verbatim.",
        },
      },
      "audio.error.noAttachment": {
        description:
          "Internal error message on a thrown AudioError when a cell's audio bytes " +
          "are requested but the cell has no audio attachment pointer at all.",
      },
      "audio.error.legacyLfsUnsupported": {
        description:
          "Internal error message on a thrown AudioError when a cell's audio URL is " +
          "an old GitLab-LFS-style pointer that codex-web can no longer fetch, " +
          "surfaced so the UI can offer a 're-record' affordance.",
        placeholders: {
          url: "The unsupported attachment URL. Technical value — do not translate.",
        },
      },
      "audio.error.notAvailableOffline": {
        description:
          "Shown on an audio or video player when the media is not saved on this device " +
          "and the server can't be reached. Short.",
        maxLength: 32,
      },
      "audio.error.notSignedIn": {
        description:
          "Internal error message on a thrown AudioError when a network fetch of a " +
          "cell's audio needs an authenticated session but none is present.",
      },
      "audio.error.recordingDeleted": {
        description:
          "Internal error message on a thrown AudioError when the server reports a " +
          "404 for a cell's audio — the recording was permanently deleted, so the UI " +
          "should not offer a retry, only re-record.",
      },
      "audio.error.streamingFailed": {
        description:
          "Internal error message on a thrown AudioError when both the streamed " +
          "playback URL and the full-bytes fallback fail to play.",
      },
      "audio.hold.skipped": {
        description:
          "Toast after timeline playback waited about six seconds for part of a line " +
          "(its take, a take on another track, or the original recording under it) " +
          "that did not arrive, and then carried on without it. {line} is the line's " +
          "own label (for example a verse reference) or audio.hold.lineNumber.",
        placeholders: { line: "The line's own label, e.g. 'Ruth 1:8', or 'line 12' (audio.hold.lineNumber)." },
      },
      "audio.hold.lineNumber": {
        description:
          "How a line is named inside audio.hold.skipped when it has no label of its " +
          "own: the number the editor's table shows for it (or its position in the " +
          "file, counting from 1). Lowercase, mid-sentence.",
        placeholders: { n: "The number the table shows for the line, e.g. '12' (or its position, counting from 1)." },
      },
      "audio.hold.tapToHear": {
        description:
          "Toast when the device stopped the app's sound (a phone call, the tab " +
          "sent to the background) and timeline playback is waiting: pressing Play " +
          "lets the browser start the sound again.",
      },
      "audio.error.queueLoadFailed": {
        description:
          "Error status message for the multi-cell playback queue (play-queue.ts) " +
          "when an audio element fails to load and no blob-fallback retry applies. " +
          "Rendered directly in VoicePlaybackBar in place of the current voice's name.",
      },
      "audio.error.noDownloadableAudio": {
        description:
          "Error status for a single-cell transcription attempt (shown via " +
          "CellTranscribeBadge) when the cell's audio pointer exists but has no " +
          "downloadable URL yet — e.g. it is still syncing from another device.",
      },
      "audio.error.notTranscribableLocation": {
        description:
          "Error status for a single-cell transcription attempt when the cell's " +
          "audio URL isn't a location transcription can read from (e.g. an " +
          "unsupported legacy pointer).",
      },
      "audio.error.signInToTranscribe": {
        description:
          "Error status for a single-cell transcription attempt when it needs a " +
          "network fetch (no local cache hit) but the user has no signed-in session.",
      },
      "audio.consent.whisperLabel": {
        description:
          "Display name for the Whisper transcription model in the first-run AI-" +
          "model download consent dialog (AiModelConsentDialog) — names the feature " +
          "in parentheses since 'Whisper' alone doesn't say what it's for.",
      },
      "audio.consent.mmsLabel": {
        description:
          "Display name for the MMS multilingual text-to-speech model in the same " +
          "consent dialog as audio.consent.whisperLabel, same naming pattern.",
      },
      "audio.consent.whisper.short": {
        description:
          "Compact explanation of what Whisper transcription does, reused in the " +
          "first-run download prompt, the onboarding 'Configure voice & transcription' " +
          "step, and Preferences → Local models so the story cannot drift. Plain " +
          "words: after each save the recording is transcribed on this device and " +
          "spoken words light up in the cell during playback. Do not introduce " +
          "unexplained 'karaoke', 'scrub', or 'word-level timing'.",
      },
      "audio.consent.whisper.learnMore": {
        description:
          "Fuller explanation revealed in place by the consent prompt's Learn more " +
          "control (not a second dialog). Covers the transcript preview under the " +
          "cell and its matches / sounds different / edited-after-recording states, " +
          "jumping playback by modifier-clicking a word in the cell editor (not in " +
          "that preview), and Preferences → Local models as the place to manage or " +
          "remove the model. {modifier} is rendered as the Option key glyph on Apple " +
          "and the word Alt elsewhere — keep it next to '+click'. Paragraphs are " +
          "separated by blank lines (keep them).",
        placeholders: {
          modifier:
            "The seek-click modifier, rendered as a keycap: ⌥ (Option) on Mac, Alt otherwise.",
        },
      },
      "audio.consent.mms.short": {
        description:
          "Compact explanation of what the MMS local-voice model does, reused in " +
          "the first-run download prompt and Preferences → Local models. Plain " +
          "words: it reads cell text aloud on this device; text does not leave the " +
          "browser.",
      },
      "audio.consent.mms.learnMore": {
        description:
          "Fuller explanation revealed in place by the MMS consent prompt's Learn " +
          "more control. Notes that each language downloads on first use, and that " +
          "Preferences → Local models is where to manage or remove the model.",
      },
      "audio.aiError.dailyLimitTitle": {
        description:
          "Popover heading from categorizeAiError() when the platform's shared daily " +
          "AI budget has been exhausted (429 from the Aquilla proxy, not a specific " +
          "provider). Short, plain-language — the explanatory sentence is a separate, " +
          "not-yet-keyed body string shown underneath.",
      },
      "audio.aiError.modelNotAvailableTitle": {
        description:
          "Popover heading when the requested model isn't on this platform's " +
          "allowlist for the signed-in tier.",
      },
      "audio.aiError.tooLargeTitle": {
        description:
          "Popover heading when a completion/TTS request exceeded the selected " +
          "model's context window (a 413 or an explicit 'too large' provider error).",
      },
      "audio.aiError.protectedFormatTitle": {
        description:
          "Popover heading (AQU-1964) when an AI draft was discarded because it "
          + "changed formatting the imported document protects — an IDML anchor. "
          + "The draft was refused on purpose and nothing was saved, so the "
          + "heading must read as a deliberate refusal, not a crash or an outage.",
      },
      "audio.aiError.geminiKeyRequiredTitle": {
        description:
          "Popover heading when a Gemini-voice TTS request fails because no Gemini " +
          "API key is configured for the project.",
      },
      "audio.aiError.openRouterKeyRequiredTitle": {
        description:
          "Red-line / popover heading when text generation (the sparkle / draft " +
          "path) fails because the hosted chat proxy has no OPENROUTER_API_KEY. " +
          "Must never be worded as a Gemini or voice-engine problem — this is a " +
          "text-generation credential, and the body tells the user to paste their " +
          "own OpenRouter key under Custom provider (BYOK, not Aquilla usage).",
      },
      "audio.aiError.geminiFailedTitle": {
        description:
          "Popover heading when Gemini TTS ran (a key was present) but the request " +
          "failed or returned no audio. Distinct from geminiKeyRequiredTitle — the " +
          "engine is named so it is not confused with an Inworld TTS failure.",
      },
      "audio.aiError.inworldNotConfiguredTitle": {
        description:
          "Popover heading when hosted Inworld TTS is not wired on this server " +
          "(typical for local pnpm dev: missing INWORLD_API_KEY in sync-worker/.dev.vars). " +
          "Must not be read as a Gemini-key problem.",
      },
      "audio.aiError.inworldFailedTitle": {
        description:
          "Popover heading when Inworld TTS was configured but the synthesize " +
          "call itself failed (upstream vendor error).",
      },
      "audio.aiError.creditCapTitle": {
        description:
          "Popover heading when the sync-worker refused synthesis with 429 " +
          "credit_cap_exceeded because the org has spent its credit allowance " +
          "(AQU-1872). Distinct from inworldFailedTitle — the vendor was never " +
          "called, so this must not be worded as an engine or Gemini-key fault; " +
          "the body names the org admin who can raise the cap.",
      },
      "audio.aiError.voiceConvertNotConfiguredTitle": {
        description:
          "Popover heading when Change voice (or a character or trained voice after " +
          "text-to-speech) needs the voice-conversion service and this server has " +
          "none configured. Distinct from inworldNotConfiguredTitle.",
      },
      "audio.aiError.voiceConvertSlowTitle": { description: "Popover heading when Change voice timed out because the GPU voice service was starting from idle." },
      "audio.aiError.voiceConvertSlowBody": { description: "Popover body for that timeout: nothing is wrong with the line; retrying usually works quickly." },
      "audio.aiError.voiceConvertFailedTitle": {
        description:
          "Popover heading when voice conversion (Change voice, or a character or trained voice after TTS) ran but failed.",
      },
      "audio.aiError.signInRequiredTitle": {
        description:
          "Popover heading when an AI feature (TTS, transcription, drafting) needs " +
          "an authenticated session and none is present.",
      },
      "audio.aiError.gitProjectUnsupportedTitle": {
        description:
          "Popover heading when the attempted AI feature isn't yet supported for " +
          "git-linked projects.",
      },
      "audio.aiError.nothingToReadTitle": {
        description:
          "Popover heading when a 'read aloud'/TTS request has no source or " +
          "translated text to synthesize from.",
      },
      "audio.aiError.translationNotConfiguredTitle": {
        description:
          "Popover heading when generating voice for an untranslated cell needs " +
          "on-the-fly translation, but the project has no completion provider set up.",
      },
      "audio.aiError.ttsNotConfiguredTitle": {
        description:
          "Popover heading when the voice service itself was never configured, " +
          "so generating audio cannot work at all until someone sets it up. " +
          "Distinct from a server being temporarily down: retrying will never " +
          "help, which is why it is worded as a state ('isn't set up') rather " +
          "than as a failure that just happened.",
      },
      "audio.aiError.translationFailedTitle": {
        description:
          "Popover heading when an on-the-fly translation attempt (see " +
          "audio.aiError.translationNotConfiguredTitle) ran but produced no usable " +
          "text.",
      },
      "audio.aiError.networkTitle": {
        description:
          "Popover heading for a connectivity failure (fetch failed / offline) " +
          "while calling an AI feature.",
      },
      "audio.aiError.modelLoadFailedTitle": {
        description:
          "Popover heading when an on-device model (Whisper/MMS/transformers " +
          "runtime) fails to download or initialize.",
      },
      "audio.aiError.audioFormatUnsupportedTitle": {
        description:
          "Popover heading when an uploaded/recorded audio file can't be decoded — " +
          "the explanatory body suggests re-uploading as .wav/.mp3/.ogg.",
      },
      "audio.aiError.timedOutTitle": {
        description: "Popover heading when an AI provider request exceeded its time budget.",
      },
      "audio.aiError.rateLimitedTitle": {
        description:
          "Popover heading when a specific AI provider (not the platform's own " +
          "daily budget, see audio.aiError.dailyLimitTitle) is rate-limiting requests.",
      },
      "audio.aiError.providerUnavailableTitle": {
        description:
          "Popover heading for a 5xx response from the AI provider — framed as " +
          "usually temporary.",
      },
      "audio.aiError.transcriptionModelUnavailableTitle": {
        description:
          "Popover heading when the hosted speech-to-text model returned a server " +
          "error for a recording's transcription.",
      },
      "audio.aiError.transcriptionModelUnavailableBody": {
        description:
          "Popover body for a failed hosted transcription. Names the remedies: retry, " +
          "pick another model in Preferences, or use on-device transcription. Keep the " +
          "Preferences → Local models → Transcription path matching the settings labels.",
      },
      "audio.aiError.providerRejectedTitle": {
        description:
          "Popover heading for a 4xx response from the AI provider that doesn't " +
          "match any more specific category above.",
      },
      "audio.aiError.unknownTitle": {
        description:
          "Popover heading (InlineAiError etc.) when a failure doesn't match any " +
          "specific category — the fallback of categorizeAiError()'s heuristic " +
          "classifier. Distinct from the app-wide error.generic.title heading (a " +
          "full failure-screen title): this is an inline popover heading inside an " +
          "AI-feature affordance, the same register split already documented for " +
          "audio.recordingModal.genericError just above.",
      },

      // AQU-510 — the bodies. Each pairs with the *Title key of the same name
      // and is the sentence that tells the user what to DO. They are rendered
      // together as one block (InlineAiError, CellAiStatusPopover), so a body
      // should follow its title rather than restate it, and must read as an
      // instruction, not a diagnosis: the verbatim provider text is always
      // available separately under "Technical detail", and these strings
      // deliberately REPLACE it as the primary message.
      "audio.aiError.dailyLimitBody": {
        description:
          "Body for the platform's own daily AI budget being spent (not a " +
          "provider rate limit). Names both ways out: wait for the midnight-UTC " +
          "reset, or move the project to its own AI provider so the platform " +
          "budget stops applying. 'UTC' is a technical term the sentence needs — " +
          "keep it recognizable rather than translating it to a local zone.",
      },
      "audio.aiError.spendCeilingBody": {
        description:
          "Body shown under providerUnavailableTitle when the PLATFORM has hit its " +
          "daily dollar ceiling for hosted AI (AQU-1869) and every paid AI call is " +
          "refused until the next UTC day. This is a platform-wide pause, not the " +
          "user's own allowance — unlike dailyLimitBody it must not read as a " +
          "personal quota or tell them to wait out their own limit. Names the one " +
          "thing they can do now: switch the project to its own AI provider in " +
          "Project Settings. 'UTC' and 'Project Settings' are a technical term " +
          "and a UI location — keep the first recognizable and match the second " +
          "to that settings page's translated name.",
      },
      "audio.aiError.tooLargeBody": {
        description:
          "Body for a prompt that exceeded the model's context window (HTTP 413 " +
          "or a context-length error). Lists the three levers in the order a user " +
          "can act on them: draft fewer cells, lower the example count in AI " +
          "settings, or choose a bigger model. 'AI settings' is a UI location — " +
          "match the translation used for that settings section.",
      },
      "audio.aiError.protectedFormatBody": {
        description:
          "Body for protectedFormatTitle (AQU-1964). Says three things in order: "
          + "the draft was discarded, nothing was saved, and the two ways "
          + "forward — draft again, or translate by hand around the protected "
          + "part. 'Technical detail' names the disclosure control beneath it: "
          + "use the same wording as that control's label.",
      },
      "audio.aiError.geminiKeyRequiredBody": {
        description:
          "Body shown when a Gemini voice is selected but no Gemini API key is " +
          "configured. Offers the alternative engines by name so the user is not " +
          "stuck behind an API key they may not be able to obtain. 'Gemini', " +
          "'Inworld TTS' and 'MMS' are product names — leave them untranslated.",
      },
      "audio.aiError.geminiFailedBody": {
        description:
          "Body for a Gemini voice request that reached Gemini and failed there " +
          "(as opposed to a missing key). Both remedies are the user's: check the " +
          "key, or switch engine. 'Gemini' and 'Inworld TTS' are product names.",
      },
      "audio.aiError.translationNotConfiguredBody": {
        description:
          "Body shown when voice generation is attempted on an UNTRANSLATED cell " +
          "and the project has no completion provider — the voice engine is fine; " +
          "there is no text to speak and nothing configured to produce it. Points " +
          "at the completion provider, not at the voice settings.",
      },
      "audio.aiError.ttsNotConfiguredBody": {
        description:
          "Body shown when the server's voice service is not wired up at all. " +
          "Deliberately worded to continue its title rather than repeat it (the " +
          "recorder renders title and body as one sentence). This is NOT a " +
          "temporary outage, so the copy must not suggest retrying: it offers the " +
          "local in-browser engine, or asking an administrator. 'MMS' is a " +
          "product name.",
      },
      "audio.aiError.networkBody": {
        description:
          "Body for a request that never reached the provider (offline, DNS, " +
          "failed fetch). The second sentence is the actionable part for a field " +
          "team on poor connectivity: local voices keep working once downloaded. " +
          "Worth keeping — it is often the only thing the user can still do.",
      },
      "audio.aiError.audioFormatUnsupportedBody": {
        description:
          "Body shown when an uploaded or recorded clip could not be decoded. " +
          "Just the three formats known to work; the file extensions are literal " +
          "and must not be translated or localized in punctuation.",
      },
      "audio.aiError.timedOutBody": {
        description:
          "Body for a provider that did not answer inside the request deadline. " +
          "Retry first, because a timeout often is transient; the two fallbacks " +
          "are a smaller request or a different model.",
      },
      "audio.aiError.rateLimitedBody": {
        description:
          "Body for the AI PROVIDER rate-limiting us (HTTP 429), as distinct from " +
          "the platform's own daily budget above. Waiting is the whole remedy, so " +
          "the sentence stays short and says only that.",
      },
      "audio.aiError.providerUnavailableBody": {
        description:
          "Body for a 5xx from the AI provider. Says the failure is on their side " +
          "and usually temporary, so the user retries instead of hunting through " +
          "their own settings for a cause that is not there.",
      },
      "audio.aiError.providerRejectedBody": {
        description:
          "Body for a 4xx from the AI provider with no more specific category — " +
          "the request was refused before a model saw it. There is no user-side " +
          "remedy to offer honestly, so it directs them to the technical detail " +
          "and to support. 'Technical detail' names the disclosure control " +
          "beneath it: use the same wording as that control's label.",
      },
      "audio.aiError.unknownBody": {
        description:
          "Body for the classifier's final fallback — a failure matching no " +
          "category, whose raw text is a machine dump (JSON, a stack, a wall of " +
          "text) and so is not shown as the primary message. Like " +
          "providerRejectedBody it can only point at the technical detail and " +
          "support. 'Technical detail' names the disclosure control beneath it.",
      },
      // AQU-2426: importing and splitting recordings.
      "audio.transcribeCost.audioLabel": { description: "Label of the first line of what transcribing will cost: how much audio.", maxLength: 24 },
      "audio.transcribeCost.requestsLabel": { description: "Label of the cost line: how many requests are sent to the transcription service.", maxLength: 24 },
      "audio.transcribeCost.timeLabel": { description: "Label of the cost line: roughly how long transcribing will take.", maxLength: 24 },
      "audio.transcribeCost.modelLabel": { description: "Label of the cost line: which transcription model will run.", maxLength: 24 },
      "audio.transcribeCost.creditsLabel": { description: "Label of the cost line: how many of the organization's AI credits it will use.", maxLength: 24 },
      "audio.transcribeCost.hours": { description: "A length of audio or time, in hours, e.g. the '1 hour' of '1 hour 40 minutes'.", placeholders: { count: "A whole number." } },
      "audio.transcribeCost.minutes": { description: "A length of audio or time, in minutes.", placeholders: { count: "A whole number." } },
      "audio.transcribeCost.seconds": { description: "A length of audio or time, in seconds.", placeholders: { count: "A whole number." } },
      "audio.transcribeCost.hoursAndMinutes": { description: "Joins an hours part and a minutes part of one length, e.g. '1 hour 40 minutes'.", placeholders: { hours: "e.g. '1 hour'.", minutes: "e.g. '40 minutes'." } },
      "audio.transcribeCost.minutesAndSeconds": { description: "Joins a minutes part and a seconds part of one length of audio, e.g. '1 minute 12 seconds'. Used under ten minutes, so the length agrees with the number of one-minute requests beside it.", placeholders: { minutes: "e.g. '1 minute'.", seconds: "e.g. '12 seconds'." } },
      "audio.transcribeCost.inRecordings": { description: "The Audio cost line when several recordings are transcribed together, e.g. '1 hour 40 minutes, in 3 recordings'.", placeholders: { length: "Their total length.", count: "How many recordings." } },
      "audio.transcribeCost.requestsEachMinute": { description: "The Requests cost line when each request carries about a minute of audio, e.g. 'About 55, one for each minute'. The count is an estimate.", placeholders: { count: "How many requests." } },
      "audio.transcribeCost.requestsTwoEachMinute": { description: "The Requests cost line when each request carries about half a minute (Omnilingual), e.g. 'About 22, two for each minute'. The count is an estimate.", placeholders: { count: "How many requests." } },
      "audio.transcribeCost.about": { description: "The 'Roughly how long' cost line, e.g. 'About 4 minutes'.", placeholders: { length: "A rounded length, e.g. '4 minutes'." } },
      "audio.transcribeCost.aboutWithWait": { description: "The 'Roughly how long' cost line when the run passes the hourly transcription limit and has to wait part of the way.", placeholders: { length: "A rounded length." } },
      "audio.transcribeCost.limitInfoLabel": { description: "Accessible label of the (i) beside 'with a wait at the limit' (screen readers only)." },
      "audio.transcribeCost.limitInfo": { description: "Text the (i) beside 'with a wait at the limit' opens: why the run waits." },
      "audio.transcribeCost.modelAuto": { description: "The Model cost line when the person's Preferences leave the model on Automatic, e.g. 'Whisper, chosen automatically for English'.", placeholders: { model: "A model name such as 'Whisper'.", language: "The source language's name." } },
      "audio.transcribeCost.modelAutoNoLanguage": { description: "The Model cost line on Automatic when the source language is not known.", placeholders: { model: "A model name." } },
      "audio.transcribeCost.modelChosen": { description: "The Model cost line when the person picked the model in Preferences.", placeholders: { model: "A model name." } },
      "audio.transcribeCost.onDeviceModel": { description: "The Model cost line when transcription runs in the browser on this device." },
      "audio.transcribeCost.onDeviceRequests": { description: "The Requests cost line when transcription runs on this device." },
      "audio.transcribeCost.onDeviceTime": { description: "The 'Roughly how long' cost line when transcription runs on this device." },
      "audio.transcribeCost.onDevice": { description: "The Credits cost line when transcription runs on this device: nothing is paid and there is no hourly limit." },
      "audio.transcribeCost.creditsShare": { description: "The Credits cost line, e.g. 'About 40 credits, 3% of this week's remaining'.", placeholders: { credits: "A number of credits.", percent: "A whole percentage." } },
      "audio.transcribeCost.creditsOnly": { description: "The Credits cost line when this week's balance can't be read.", placeholders: { credits: "A number of credits." } },
      "audio.transcribeBlock.import": { description: "Why someone can't transcribe a recording: their role is below who may import files.", placeholders: { role: "A role name, e.g. 'Project lead'." } },
      "audio.transcribeBlock.timingLocked": { description: "Why someone can't transcribe a recording: transcribing splits it into lines, and this project's timing is locked, which only higher roles may change.", placeholders: { role: "A role name, e.g. 'Maintainer'." } },
      "audio.transcribeBlock.creditsToday": { description: "Why no one can transcribe right now: the organization used its AI credits for today." },
      "audio.transcribeBlock.creditsWeek": { description: "Why no one can transcribe right now: the organization used its AI credits for this week." },
      "audio.transcribeBlock.splitFree": { description: "Added after the reason transcription isn't available, where 'Split at pauses' is offered beside it." },
      // AQU-3025
      "audio.tts.playGenerated": { description: "Tooltip and screen-reader name of the speaker button on a line that already has generated audio. Imperative.", placeholders: { voice: "Name of the voice." } },
      "audio.tts.generateAndPlay": { description: "Tooltip and screen-reader name of the speaker button on a line with no generated audio yet: it makes the audio, then plays it. Imperative.", placeholders: { voice: "Name of the voice.", engine: "Name of the voice engine, e.g. Inworld. Not translated." } },
      "audio.tts.translateFirst": { description: "Why the speaker button is greyed out: the line has no translation to read aloud." },
      "audio.tts.downloadingModel": { description: "The speaker button's tooltip while an on-device voice model downloads.", placeholders: { percent: "Whole-number percentage downloaded so far." } },
      "audio.tts.loadingModel": { description: "The speaker button's tooltip while the voice model loads and no percentage is known." },
      "audio.tts.synthesizing": { description: "The speaker button's tooltip while the audio is being generated." },
      "audio.error.clipMissing": { description: "Shown on a take or its timeline chip when the sound file cannot be found on the server, so nothing plays." },
      "audio.attach.unplayable": { description: "Error after picking an audio file no browser can play. Keep the list of file extensions as it is.", placeholders: { extension: "The picked file's extension with its dot, e.g. .wma." } },
      "audio.attach.notAudio": { description: "Error after picking a file that is not audio. Keep the list of file extensions as it is." },
      "audio.attach.tooLarge": { description: "Error after picking an audio file that is too large for one line.", placeholders: { size: "Size of the picked file in megabytes.", limit: "Largest size allowed in megabytes." } },
      "audio.attach.signIn": { description: "Error when a signed-out person uploads an audio file to a line." },
      "audio.attach.signInToJoin": { description: "Error when a signed-out person joins the pieces of a split take back into one." },
      "audio.recordingModal.takeTooLarge": { description: "Error in the recording window when a finished take is too large to save. The format is the recording-quality setting in the same window.", placeholders: { size: "Size of the take in megabytes.", limit: "Largest size allowed in megabytes." } },
      "audio.recordingModal.takeSaved": { description: "Short confirmation in the recording window after a recorded take is saved, e.g. 'Take 3 saved'.", placeholders: { take: "The take's name, e.g. 'Take 3'." } },
      "audio.recordingModal.takeAdded": { description: "Short confirmation in the recording window after an uploaded audio file becomes a take, e.g. 'Take 3 added'.", placeholders: { take: "The take's name, e.g. 'Take 3'." } },
      "audio.takesStrip.numberedTake": { description: "Name the app gives a take that nobody has renamed. A take is one recorded or generated audio attempt for a line.", placeholders: { number: "The take's number on its line." } },
      "audio.takesStrip.numberedTakePiece": { description: "Name the app gives one piece of a take that was split, e.g. 'Take 3 · 2'.", placeholders: { number: "The take's number on its line.", piece: "The piece's place in the take, counted from 1." } },
      "audio.provider.yourKeyBadge": { description: "Badge on a voice engine's card: it runs on the person's own API key.", maxLength: 16 },
      "audio.provider.inworldBlurb": { description: "One-line description on the Inworld voice engine's card. Inworld TTS 2, Flash and Voice Design are product names." },
      "audio.provider.geminiBlurb": { description: "One-line description on the Gemini voice engine's card. 'Promptable' means the delivery can be directed with written instructions." },
      "audio.provider.geminiCaveat": { description: "Small print under that description." },
      "audio.provider.elevenLabsBlurb": { description: "One-line description on the ElevenLabs voice engine's card. Speech-to-speech means changing the voice of an existing recording." },
      "audio.provider.elevenLabsCaveat": { description: "Small print under that description." },
      "audio.provider.mmsBlurb": { description: "One-line description on the MMS voice engine's card. It runs on the person's own computer." },
      "audio.provider.mmsCaveat": { description: "Small print under that description: each language is a separate download, and running it can slow the computer." },
      "audio.aiError.openRouterKeyRequiredBody": { description: "What to do when AI drafting has no key, under the title audio.aiError.openRouterKeyRequiredTitle. Use the same words for the settings names as the settings screens do." },
      "audio.aiError.inworldNotConfiguredBody": { description: "Explains why voice generation cannot run, under the title audio.aiError.inworldNotConfiguredTitle. TTS is text-to-speech." },
      "audio.aiError.inworldFailedBody": { description: "Explains a failed voice generation, under the title audio.aiError.inworldFailedTitle." },
      "audio.aiError.voiceConvertNotConfiguredBody": { description: "Explains why a recording cannot be changed to another voice, under the title audio.aiError.voiceConvertNotConfiguredTitle." },
      "audio.aiError.voiceConvertFailedBody": { description: "Explains a failed change of voice, under the title audio.aiError.voiceConvertFailedTitle." },
      "audio.aiError.signInGenerateBody": { description: "What to do when generating a voice failed because the session ended." },
      "audio.aiError.signInChangeVoiceBody": { description: "What to do when changing a take's voice failed because the session ended." },
    },
  },
  surfaces: [
    {
      id: "audio-studio",
      title: "Media view",
      route: "/project/:projectId/voice",
      notes:
        "The Media view: left Voices sidebar (select/create/edit/delete voices), " +
        "the timeline over the editor rows with per-line record/generate controls, " +
        "and a bottom playback strip. Take chips, record dialog, and New voice " +
        "controls all nest inside this surface's dialogs and panels.",
    },
  ],
})
