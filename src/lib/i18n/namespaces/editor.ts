/**
 * `editor.*` — the translation editor (AQU-511 fan-out).
 *
 * This is the screen a translator lives in all day: the source/target table,
 * the per-cell action rail and expansion tabs, the audio/timeline lenses, the
 * footnote tray, and the reference sidebars. Almost everything here is an
 * inline control or a status word squeezed next to translation content, so
 * length pressure is the dominant constraint — see the per-key `maxLength`.
 *
 * Shared verbs (Save, Cancel, Close, Delete, Dismiss, Retry, Loading…, Add,
 * Clear, None, Name) are NOT re-keyed here; they come from `common.*`.
 */

import { defineNamespace, plural } from "./types"

/**
 * Shared halves of the milestone-navigator context notes.
 *
 * The navigator keys one sentence per kind of division (chapters, slides,
 * stories…) so the noun is written into the sentence instead of being poured
 * into a frame — see the comment over those keys. That makes eight near-identical
 * notes per sentence, so the part describing the control is written once here and
 * each entry appends the clause naming which kind of file it serves. Every entry
 * is still an explicit literal key, so `tsc` keeps rejecting a note for a key
 * that does not exist.
 */
const MILESTONE_MOVE_BETWEEN =
  "Screen-reader name of the button group holding the previous/next arrows and " +
  "the division picker, in the editor header. Used when "
const MILESTONE_PREVIOUS =
  "Screen-reader name of the left-arrow button; it steps back one division (or " +
  "one cell range within a split division). Icon-only, so this string is the " +
  "only name it has. Used when "
const MILESTONE_NEXT =
  "Screen-reader name of the right-arrow button; it steps forward one division. " +
  "Icon-only, so this string is the only name it has. Used when "
const MILESTONE_CURRENT =
  "Screen-reader name of the picker button between the two arrows. It does " +
  "double duty: it states where the user currently is, then says what the button " +
  "does. Keep both halves. Used when "
const MILESTONE_CURRENT_WITH_CELLS =
  "The same picker name, for a division split into cell ranges, naming the range " +
  "the user is inside. Used when "
const MILESTONE_FIND_PLACEHOLDER =
  "Placeholder in the search field inside the open division picker. Ends with an " +
  "ellipsis glyph (…). It prompts typing, so it should read as an invitation " +
  "rather than a label. Used when "
const MILESTONE_FIND =
  "Screen-reader name of that same search field — the placeholder without its " +
  "trailing ellipsis, which a screen reader would otherwise announce as " +
  "punctuation. Used when "
const MILESTONE_EMPTY =
  "Message inside the picker when the typed query matches no division. Full " +
  "sentence with a period. Used when "

const MILESTONE_LABEL_PLACEHOLDER =
  "The division's own display label ('Matthew 1', a slide title). Content, so " +
  "never translate the substituted value."
const MILESTONE_CELLS_PLACEHOLDER =
  "The cell range within the division, already formatted, e.g. '101–117'. " +
  "Numbers only — do not translate."
const MILESTONE_RANGE_PLACEHOLDER =
  "The inclusive range as already formatted by the app, e.g. '101–117' (en " +
  "dash). Numbers only — do not translate."

/** Which kind of file each vocabulary serves, appended to the notes above. */
const MILESTONE_KIND_CHAPTER =
  "the file is scripture divided into the chapters of a book."
const MILESTONE_KIND_SLIDE =
  "the file is presentation-shaped and divided into slides."
const MILESTONE_KIND_STORY =
  "the file is an oral-Bible or story set divided into stories."
const MILESTONE_KIND_SECTION =
  "the file is a document divided into titled sections, the " +
  "chapter-equivalent for non-scripture."
const MILESTONE_KIND_TIME_RANGE =
  "the file is audio or video divided into spans of time on the " +
  "timeline."
const MILESTONE_KIND_PART =
  "the file is divided into numbered parts."
const MILESTONE_KIND_GROUP =
  "the divisions are arbitrary groupings of cells with no more specific " +
  "name."
const MILESTONE_KIND_MILESTONE =
  "the file mixes several kinds of division, so the catch-all word is " +
  "used."

export const editor = defineNamespace({
  keys: {
    // — Lens switch (text vs audio/media) ————————————————————————————
    "editor.lens.text": "Text",

    // — Batch AI translation banner ————————————————————————————————
    "editor.completion.translating": "Translating",
    "editor.completion.stop": "Stop translating",
    "editor.completion.failed": plural(
      {
        one: "{failed} of {total} cell failed.",
        other: "{failed} of {total} cells failed.",
      },
      "total",
    ),
    "editor.completion.failedPartial": plural(
      {
        one: "{failed} of {total} cell failed — {done} drafted.",
        other: "{failed} of {total} cells failed — {done} drafted.",
      },
      "total",
    ),
    // AQU-2654: a run is honest about itself — which file, how long, and a
    // terminal state for every way it can end.
    "editor.completion.translatingFile": "Translating {file}",
    "editor.completion.elapsed": "{time} elapsed",
    "editor.completion.stalled":
      "No progress for {minutes} minutes. The AI service or your connection may have stopped responding.",
    "editor.completion.done": plural(
      {
        one: "{done} cell drafted in {time}.",
        other: "{done} cells drafted in {time}.",
      },
      "done",
    ),
    "editor.completion.stopped": plural(
      {
        one: "Stopped — {done} of {total} cell drafted.",
        other: "Stopped — {done} of {total} cells drafted.",
      },
      "total",
    ),
    "editor.completion.interrupted": plural(
      {
        one: "Drafting was interrupted when this page reloaded or was suspended — {done} of {total} cell drafted.",
        other: "Drafting was interrupted when this page reloaded or was suspended — {done} of {total} cells drafted.",
      },
      "total",
    ),
    "editor.completion.runFailed": "Drafting stopped unexpectedly: {reason}",
    "editor.completion.failedCells": "Not drafted: {cells}",
    "editor.completion.failedCellsMore": plural(
      {
        one: "Not drafted: {cells} and {count} more",
        other: "Not drafted: {cells} and {count} more",
      },
      "count",
    ),
    "editor.completion.failedReason": "Reason: {reason}",
    "editor.completion.retryRemaining": plural(
      {
        one: "Retry {count} cell",
        other: "Retry {count} cells",
      },
      "count",
    ),
    "editor.completion.resumeRemaining": plural(
      {
        one: "Draft the remaining {count} cell",
        other: "Draft the remaining {count} cells",
      },
      "count",
    ),
    "editor.completion.openFileToRetry": "Open {file} in the editor, then try again.",
    "editor.completion.openFile": "Open file",

    // — Health / decay breakdown popover ——————————————————————————
    "editor.health.needsAttention": "{percent}% of cells need attention",
    "editor.health.noneNeedAttention": "No cells need attention.",
    "editor.health.biggestDrags": "Biggest drags",
    "editor.health.staleSource": plural({
      one: "{count} cell with stale source",
      other: "{count} cells with stale source",
    }),
    "editor.reimport.sourceReview": "Re-importing updated the source text and kept your translation. Validate this line to clear the highlight.",
    "editor.reimport.sourceReviewInfo": "Why this line is highlighted",

    // — Per-cell action rail ————————————————————————————————————————
    "editor.rail.moreActions": "More actions",
    "editor.cell.openDetails": "Open cell details",
    "editor.panel.resizeDefault": "Resize panel",
    "editor.panel.resizeHistory": "Resize history panel",
    "editor.panel.resizeComments": "Resize comments panel",
    "editor.panel.resizeRule": "Resize rule panel",
    "editor.panel.resizeCheck": "Resize file check panel",
    "editor.panel.resizeTranslationNotes": "Resize translation notes panel",
    "editor.panel.resizeParallelBibles": "Resize parallel Bibles panel",
    "editor.panel.resizeVerseResources": "Resize verse resources panel",
    "editor.translationNotes.loadFailed": "Failed to load translation notes",
    "editor.bookHealth.scoreSuffix": " · health {score}",
    "editor.bookHealth.showFewerCells": "Show fewer cells",
    "editor.bookHealth.showMoreCells": plural({
      one: "Show {count} more cell",
      other: "Show {count} more cells",
    }),
    "editor.health.estimatePending": "Waiting for more validated lines",
    "editor.health.estimate": "Automatic estimate {raw}%",
    "editor.health.estimateTrend": "Automatic estimate {raw}% · nearby average {trend}%",
    "editor.health.evidenceUnavailable": "No project source match yet",
    "editor.health.evidence": "Project source match {raw}%",
    "editor.health.evidenceTrend": "Project source match {raw}% · nearby average {trend}%",
    "editor.health.projectBasedNote": plural({
      one: "Estimated from {count} validated line in this project.",
      other: "Estimated from {count} validated lines in this project.",
    }),
    "editor.health.projectBasedDraftNote": plural({
      one: "Estimated from {count} translated draft in this project.",
      other: "Estimated from {count} translated drafts in this project.",
    }),
    "editor.health.consistencyLabel": "Project consistency",
    "editor.health.consistencyHelp": "Matches how your project translates similar source lines.",
    "editor.health.naturalnessLabel": "Project naturalness",
    "editor.health.naturalnessHelp": "Matches the wording and flow of validated lines in this project.",
    "editor.health.signalsHeading": "What stood out",
    "editor.ai.copyError": "Copy error",
    "editor.ai.copyErrorDone": "Copied",

    // — Per-cell audio: record / upload / playback ——————————————————
    "editor.audio.record": "Record audio",
    "editor.audio.recordingDisabled": "Recording disabled",
    "editor.audio.micBlockedTooltip": "Microphone access blocked — click for help",
    "editor.audio.micBlockedTitle": "Microphone blocked",
    "editor.audio.micBlockedHelp":
      "Open your browser's site settings (🔒 in the address bar) and allow " +
      "microphone access, then reload the page.",

    // — Per-cell actions menu (ellipsis popover) ——————————————————
    "editor.cell.addComment": "Add comment",
    "editor.cell.closeDetails": "Close cell details",

    // — Cell details, as a pop-up modal (AQU-2021) ————————————————
    "editor.cellDetail.title": "{ref} details",
    "editor.cellDetail.description":
      "Recording, back-translation, notes and history for this cell.",
    "editor.cellDetail.previous": "Previous cell",
    "editor.cellDetail.next": "Next cell",

    // — Waveform strip under a translated cell ——————————————————————
    "editor.waveform.scrubber": "Audio scrubber",
    "editor.waveform.seekTooltip": "Click to seek",
    "editor.waveform.loading": "Loading waveform…",
    "editor.waveform.needsLoadTooltip":
      "Click to download and decode this clip's waveform",
    "editor.waveform.load": "Load waveform",
    "editor.waveform.decodeErrorTooltip": "Couldn't decode the waveform; click to retry",
    "editor.waveform.retryTooltip": "Couldn't load this clip's waveform; click to retry",
    "editor.waveform.retry": "Retry waveform",
    "editor.waveform.trimStart": "Start of the kept audio",
    "editor.waveform.trimEnd": "End of the kept audio",

    // — Per-cell audio upload ————————————————————————————————————
    "editor.audio.upload": "Upload audio file",
    "editor.audio.uploadSignIn": "Sign in to upload recordings",

    // — Per-cell attachments (AQU-777) ———————————————————————————
    "editor.attachments.attach": "Attach a file",
    "editor.attachments.signIn": "Sign in to attach files",
    "editor.attachments.countTooltip": plural({
      one: "{count} attachment",
      other: "{count} attachments",
    }),
    "editor.attachments.drawerTitle": "Attachments",
    "editor.attachments.closeLabel": "Close attachments panel",
    "editor.attachments.resizeLabel": "Resize attachments panel",
    "editor.attachments.empty": "No attachments in this file yet.",
    "editor.attachments.loading": "Loading attachments…",
    "editor.attachments.loadError": "Couldn't load attachments. Check your connection.",
    "editor.attachments.truncated":
      "Showing the first {count} attachments in this file.",
    "editor.attachments.openFull": "Open full size",
    "editor.attachments.remove": "Remove attachment",
    "editor.attachments.removeFailed": "Couldn't remove this attachment.",
    "editor.attachments.previewAlt": "Attachment preview: {name}",
    "editor.attachments.openInDrawer": "Show in the attachments panel",
    "editor.attachments.cellGroupUnlabelled": "Unlabeled cell",

    // — Empty / loading / error states where the table would be ——————
    "editor.file.loadErrorTitleNamed": "Couldn't load {fileName}",
    "editor.file.loadErrorTitle": "Couldn't load this file",
    "editor.file.loadErrorBody":
      "The file is still safe. Check your connection and try loading it again.",
    "editor.file.retryLoad": "Retry loading file",
    "editor.file.loadingFromCloud": "Loading file from the cloud",
    "editor.file.loadingLanguages": "Loading this project's language lanes",
    "editor.file.noneSelectedTitle": "No file selected",
    "editor.file.noneSelectedBody": "Pick a file from the sidebar to start translating.",
    "editor.file.noFilesTitle": "No files yet",
    "editor.file.noFilesBody": "Import a file to get started.",
    // AQU-2475: the same empty state for someone below the import floor. The
    // body above is an instruction they cannot follow, so it is replaced by the
    // role that can, and no Import button is offered.
    "editor.file.noFilesImportFloor": "{role} can import files.",
    "editor.file.importFile": "Import a file",
    "editor.file.emptyNamedTitle": "{fileName} is empty",
    "editor.file.emptyTitle": "This file has no cells yet",
    "editor.file.emptyBody": "Import content, or start typing in the first cell.",
    "editor.file.importContent": "Import content",

    // — Stale-source badges in the cell rail ————————————————————————
    "editor.stale.directLabel": "Source changed since last revision",
    "editor.stale.directTooltip":
      "The source has changed since this translation was last revised.",
    "editor.stale.upstreamLabel": "Upstream ancestry changed",
    "editor.stale.upstreamTooltip":
      "Something further upstream in the translation chain has changed — this " +
      "cell's ancestry is stale.",

    // — Attaching media to a time-ordered file ——————————————————————
    "editor.media.emptyTitle": "No media on this file yet",
    "editor.media.dropHint": "Drag & drop an audio or video file here, or",
    "editor.media.choose": "Choose media file",
    "editor.media.adding": "Adding media to this file…",
    "editor.media.urlLabel": "Media URL",
    // D#13: not Link a film's placeholder. This field becomes Source audio, and
    // a YouTube link is refused here.
    "editor.media.urlPlaceholder": "A direct link to an audio or video file (not YouTube)",
    "editor.media.attach": "Attach",
    "editor.media.urlHint":
      "Or paste a direct media URL — the clip streams from its source; only " +
      "timing metadata is stored.",

    // — AQU-1565: a time-ordered file whose media is a LINKED video and whose
    //   rows have not arrived yet. Its captions live on the Media view's
    //   timeline, so none of the attach-media copy above applies.
    "editor.media.linkedVideoTitle": "Linked to a film on YouTube",
    "editor.media.linkedVideoTitleGeneric": "Linked to a film",
    // AQU-1566: shown to everyone below maintainer. Under option b the first
    // captions become this file's rows, and only a maintainer attaches them.
    // Sam's D1 (2026-10-05): one sentence.
    "editor.media.linkedVideoNoCaptions":
      "When a maintainer attaches captions, they become this file's rows.",
    "editor.media.linkedVideoCaptionsOn":
      "Its captions are on the Media view's timeline, in {tracks}.",
    "editor.media.openMediaView": "Open Media view",
    // Sam's D1 (2026-10-05): the empty state is one card with one action;
    // an audio or video file is a quiet second way in, and its explanation
    // waits on the step it explains.
    // Sam, Oct 5: only the action is underlined, not the "or" that joins it to
    // the button above, so the link is its own key inside the sentence. Also
    // Oct 5: "the original recording" read as "record your own voice", so the
    // link says what it does and what you bring.
    "editor.media.linkedVideoUseRecording": "or {link}",
    "editor.media.linkedVideoUseRecordingLink": "make rows from an audio or video file",
    "editor.media.linkedVideoAddRecording": "Make rows from an audio or video file",
    "editor.media.linkedVideoRecordingTitle": "Make rows from an audio or video file",
    "editor.media.linkedVideoBackToCaptions": "Back to captions",
    // AQU-1565 follow-up: two hints, because only a YouTube picture keeps its
    // own sound after an upload and offers the sound menu.
    "editor.media.linkedVideoUploadHint":
      "The file has to run to the same timing as the film. Its speech becomes this file's rows. The " +
      "film keeps playing with its own sound; to hear the file instead, pick it from the Sound menu " +
      "on the film.",
    "editor.media.linkedVideoUploadHintGeneric":
      "The file has to run to the same timing as the linked film. Its speech becomes this file's rows.",
    // AQU-1566 (option b): on such a file the first captions attached become
    // its OWN rows, so a maintainer gets the action in place, and a caption
    // track that is already on the timeline can be turned into the rows.
    "editor.media.linkedVideoAttachHint":
      "Attach its captions (VTT, SRT or SBV) and they become this file's rows, ready to translate.",
    // Sam, Oct 5: Aquilla can't take a YouTube video's captions or sound, but
    // its owner can download both from YouTube Studio, so the card says where.
    "editor.media.linkedVideoStudioCaptions":
      "The film's owner can download its captions from YouTube Studio.",
    "editor.media.linkedVideoStudioVideo":
      "The film's owner can download the video file from YouTube Studio.",
    "editor.media.useTrackAsRows": "Use \"{track}\" as this file's rows",
    "editor.media.useTrackAsRowsHint": "Other caption tracks stay on the timeline.",
    // AQU-1681: a linked video NOT on YouTube can give its own sound. Aquilla
    // fetches it, keeps a copy, and splits it into rows like an upload.
    "editor.media.linkedVideoUseSoundLink": "make rows from the film's own sound",
    "editor.media.linkedVideoSoundTitle": "Make rows from the film's own sound",
    "editor.media.linkedVideoSoundHint":
      "Aquilla saves a copy of the film's sound with this file, splits it into rows where the speech " +
      "pauses, and transcribes them. The rows are timed to the film.",
    "editor.media.linkedVideoSoundReadingTracks": "Reading the film's sound tracks…",
    "editor.media.linkedVideoSoundTrackLabel": "Sound track",
    "editor.media.linkedVideoSoundStart": "Make rows",
    "editor.media.linkedVideoSoundDownloading": "Downloading the film's sound…",
    "editor.media.linkedVideoSoundDownloadingPercent": "Downloading the film's sound… {percent}%",
    "editor.media.linkedVideoSoundSaving": "Saving a copy of the sound…",
    "editor.media.linkedVideoSoundMakingRows": "Making rows…",
    "editor.media.linkedVideoSoundCancelled": "Stopped. Nothing was saved.",
    "editor.media.videoSound.fetchFailed":
      "Couldn't download the film's sound. Check your connection and try again.",
    "editor.media.videoSound.fileUnreadable":
      "Couldn't download this film. Its server may not let other sites read it.",
    "editor.media.videoSound.tooLarge": "This film is too large to keep a copy of.",
    "editor.media.videoSound.empty": "The film's sound came back empty.",
    "editor.media.videoSound.noSeparateSound":
      "This film's stream has no separate sound track to read.",
    "editor.media.videoSound.encrypted": "This film's sound is encrypted, so Aquilla can't read it.",
    "editor.media.videoSound.unsupportedFormat":
      "This film's sound is in a streaming format Aquilla can't read yet.",
    "editor.media.videoSound.decodeFailed": "This browser couldn't decode the film's sound.",
    "editor.media.videoSound.offset":
      "The film's sound starts {seconds} s away from its picture, so rows made from it would be out " +
      "of step with the film.",

    // — Footnotes: the inline strip, the bottom tray, and one note's row ——
    "editor.footnotes.label": "Footnotes",
    "editor.footnotes.trayRegion": "Visible footnotes",
    "editor.footnotes.trayHint": "Updates as the editor scrolls",
    "editor.footnotes.closeTray": "Close footnotes tray",
    "editor.footnotes.trayEmpty": "No footnotes in the visible rows.",
    "editor.footnotes.docxReadOnly": "read-only · can't export edits to DOCX yet",
    "editor.footnotes.addTarget": "Add target footnote",
    "editor.footnotes.noTarget": "No target footnote",
    "editor.footnotes.noSource": "No source footnote",
    "editor.footnotes.emptyNote": "Empty footnote",
    "editor.footnotes.emptyTarget": "Empty target footnote",
    "editor.footnotes.targetRole": "Target footnote",
    "editor.footnotes.editPlaceholder": "Translate footnote…",
    "editor.footnotes.editLabel": "Edit footnote",
    "editor.footnotes.editMarker": "Edit footnote {label}",
    "editor.footnotes.clickToEdit": "Click to edit footnote",
    "editor.footnotes.translationLabel": "Footnote translation",
    "editor.footnotes.addTranslation": "Add translation…",
    "editor.footnotes.deleteConfirm": "I'm sure",
    "editor.footnotes.saveConflict":
      "Couldn't save — this footnote changed while you were editing. Copy your " +
      "text, cancel, and reopen it.",

    // — Add-footnote dialog ————————————————————————————————————————
    "editor.footnote.add": "Add footnote",
    "editor.footnote.addDescription":
      "Choose how the marker should appear, then add the note for this anchor.",
    "editor.footnote.markerStyle": "Marker style",
    "editor.footnote.markerStyleGroup": "Footnote marker style",
    "editor.footnote.markerNumbered": "Numbering",
    "editor.footnote.markerNumberedDesc": "Use automatic numeric markers.",
    "editor.footnote.markerLettered": "Lettering",
    "editor.footnote.markerLetteredDesc":
      "Use letter markers for a separate note sequence.",
    "editor.footnote.textLabel": "Footnote text",
    "editor.footnote.textPlaceholder": "Selected text: footnote text…",
    "editor.footnote.attachedTo": "Attached to {ref}.",
    "editor.footnote.textHint":
      "Include the selected word or phrase before a colon when it helps clarify " +
      "the note.",
    "editor.footnote.targetPreview": "Target preview",
    "editor.footnote.previewEmptyCell": "Empty cell",

    // — Milestone (chapter / slide / story / …) navigator in the header ——
    //
    // Every label this navigator renders names the file's kind of division, and
    // the first pass keyed them as frames with the noun poured in ("Previous
    // {singular}" + a separately translated "chapter"). No translator can fix
    // that: Arabic has to agree the noun with the frame around it, Burmese puts
    // it somewhere else in the sentence, and the app was lower-casing a
    // translated word with toLocaleLowerCase on top. So each sentence is keyed
    // once PER KIND with the noun written in, and the count of keys is the price
    // of sentences that can actually be translated.
    //
    // The plural heading a kind uses is still `vocab.<kind>Plural` below — those
    // keys are standalone nouns (a picker group heading, an assignment scope
    // option), so they interpolate into nothing and are shared with dialog.assign.
    "editor.milestone.region": "Milestone navigation",
    "editor.milestone.cellRange": "Cells {range}",
    "editor.milestone.percentTranslated": "{percent}% translated",
    "editor.milestone.percentValidated": "{percent}% validated",
    // AQU-2862: the same line when the audio column stands beside it.
    "editor.milestone.percentTextValidated": "{percent}% of text validated",
    // AQU-2110 — the audio pair, shown instead of (audio-only file) or beside
    // (file with text and takes) the two above.
    "editor.milestone.percentRecorded": "{percent}% recorded",
    "editor.milestone.percentAudioValidated": "{percent}% of audio validated",
    // AQU-515 — pericope suggestions, offered beside the division picker when
    // the open file addresses scripture.
    "editor.pericope.trigger": "Suggested passages",
    "editor.pericope.heading": "Next passages to work on",
    "editor.pericope.range": "{book} {start}–{end}",
    "editor.pericope.agreement": "{count} of 20 Bibles break here",
    "editor.pericope.continues": "Finishes the passage you are in",

    "editor.milestone.splitAria": "Split into milestones",
    "editor.milestone.splitHint":
      "Show only the cells in the current division. Use the arrows to move to the next one.",

    "editor.milestone.chapter.moveBetween": "Move between chapters",
    "editor.milestone.chapter.previous": "Previous chapter",
    "editor.milestone.chapter.next": "Next chapter",
    "editor.milestone.chapter.current": "Current chapter: {label}. Choose chapter",
    "editor.milestone.chapter.currentWithCells":
      "Current chapter: {label}, cells {cells}. Choose chapter",
    "editor.milestone.chapter.findPlaceholder": "Find a chapter…",
    "editor.milestone.chapter.find": "Find a chapter",
    "editor.milestone.chapter.empty": "No chapters found.",

    "editor.milestone.slide.moveBetween": "Move between slides",
    "editor.milestone.slide.previous": "Previous slide",
    "editor.milestone.slide.next": "Next slide",
    "editor.milestone.slide.current": "Current slide: {label}. Choose slide",
    "editor.milestone.slide.currentWithCells":
      "Current slide: {label}, cells {cells}. Choose slide",
    "editor.milestone.slide.findPlaceholder": "Find a slide…",
    "editor.milestone.slide.find": "Find a slide",
    "editor.milestone.slide.empty": "No slides found.",

    "editor.milestone.story.moveBetween": "Move between stories",
    "editor.milestone.story.previous": "Previous story",
    "editor.milestone.story.next": "Next story",
    "editor.milestone.story.current": "Current story: {label}. Choose story",
    "editor.milestone.story.currentWithCells":
      "Current story: {label}, cells {cells}. Choose story",
    "editor.milestone.story.findPlaceholder": "Find a story…",
    "editor.milestone.story.find": "Find a story",
    "editor.milestone.story.empty": "No stories found.",

    "editor.milestone.section.moveBetween": "Move between sections",
    "editor.milestone.section.previous": "Previous section",
    "editor.milestone.section.next": "Next section",
    "editor.milestone.section.current": "Current section: {label}. Choose section",
    "editor.milestone.section.currentWithCells":
      "Current section: {label}, cells {cells}. Choose section",
    "editor.milestone.section.findPlaceholder": "Find a section…",
    "editor.milestone.section.find": "Find a section",
    "editor.milestone.section.empty": "No sections found.",

    "editor.milestone.timeRange.moveBetween": "Move between time ranges",
    "editor.milestone.timeRange.previous": "Previous time range",
    "editor.milestone.timeRange.next": "Next time range",
    "editor.milestone.timeRange.current": "Current time range: {label}. Choose time range",
    "editor.milestone.timeRange.currentWithCells":
      "Current time range: {label}, cells {cells}. Choose time range",
    "editor.milestone.timeRange.findPlaceholder": "Find a time range…",
    "editor.milestone.timeRange.find": "Find a time range",
    "editor.milestone.timeRange.empty": "No time ranges found.",

    "editor.milestone.part.moveBetween": "Move between parts",
    "editor.milestone.part.previous": "Previous part",
    "editor.milestone.part.next": "Next part",
    "editor.milestone.part.current": "Current part: {label}. Choose part",
    "editor.milestone.part.currentWithCells":
      "Current part: {label}, cells {cells}. Choose part",
    "editor.milestone.part.findPlaceholder": "Find a part…",
    "editor.milestone.part.find": "Find a part",
    "editor.milestone.part.empty": "No parts found.",

    "editor.milestone.group.moveBetween": "Move between groups",
    "editor.milestone.group.previous": "Previous group",
    "editor.milestone.group.next": "Next group",
    "editor.milestone.group.current": "Current group: {label}. Choose group",
    "editor.milestone.group.currentWithCells":
      "Current group: {label}, cells {cells}. Choose group",
    "editor.milestone.group.findPlaceholder": "Find a group…",
    "editor.milestone.group.find": "Find a group",
    "editor.milestone.group.empty": "No groups found.",

    "editor.milestone.milestone.moveBetween": "Move between milestones",
    "editor.milestone.milestone.previous": "Previous milestone",
    "editor.milestone.milestone.next": "Next milestone",
    "editor.milestone.milestone.current": "Current milestone: {label}. Choose milestone",
    "editor.milestone.milestone.currentWithCells":
      "Current milestone: {label}, cells {cells}. Choose milestone",
    "editor.milestone.milestone.findPlaceholder": "Find a milestone…",
    "editor.milestone.milestone.find": "Find a milestone",
    "editor.milestone.milestone.empty": "No milestones found.",

    "editor.milestone.vocab.chapterPlural": "Chapters",
    "editor.milestone.vocab.slidePlural": "Slides",
    "editor.milestone.vocab.storyPlural": "Stories",
    "editor.milestone.vocab.sectionPlural": "Sections",
    "editor.milestone.vocab.timeRangePlural": "Time ranges",
    "editor.milestone.vocab.partPlural": "Parts",
    "editor.milestone.vocab.groupPlural": "Groups",
    "editor.milestone.vocab.milestonePlural": "Milestones",

    // — Milestone-navigator fallback labels (AQU-914) — assigned when a division
    // has no persisted label of its own (legacy imports, deterministic re-derive).
    "editor.milestone.vocab.startLabel": "Start",
    "editor.milestone.vocab.story": "Story",
    "editor.milestone.vocab.group": "Group",
    "editor.milestone.vocab.section": "Section",
    "editor.milestone.label.slide": "Slide {number}",
    "editor.milestone.label.story": "Story {number}",
    "editor.milestone.label.part": "Part {number}",

    // — Column names, reused wherever the two sides are named ——————————
    "editor.column.source": "Source",
    "editor.column.target": "Target",
    "editor.column.resizeSplit": "Resize the Source and Target columns",
    "editor.column.splitValue": "Source {source}%, Target {target}%",

    // — View-settings popover ————————————————————————————————————————
    "editor.view.settings": "Editor settings",
    "editor.view.showLineNumbers": "Show line numbers",
    "editor.view.showCellLabels": "Show cell labels",
    "editor.view.showTranslationNotes": "Show translation notes",
    "editor.view.showHealthIndicators": "Show health indicators",
    "editor.view.highlightUnresolvedComments": "Highlight open comments",
    "editor.view.ghostText": "Suggest next words",
    "editor.wordsThatFit.button": "Words that fit here",
    "editor.wordsThatFit.empty": "No suggestions yet",
    "editor.wordsThatFit.replace": "Replace with {word}",
    "editor.view.showCellExamples": "Show examples below cells",
    "editor.view.healthScoreColorCoding": "Health score color coding",
    "editor.health.citedExample": "{source} → {target}",
    "editor.view.visibleStyleSegments": "Visible style segments",
    "editor.view.lowMemory": "Low-memory mode",
    "editor.view.lowMemoryAuto": "Auto",
    "editor.view.lowMemoryOn": "On",
    "editor.view.lowMemoryOff": "Off",
    "editor.view.targetKeyTerms": "Target key terms",
    "editor.view.targetKeyTermsAlways": "Always",
    "editor.view.targetKeyTermsFocused": "Focused cell only",
    "editor.view.targetKeyTermsNever": "Never",
    "editor.view.footnotesHidden": "Hidden",
    "editor.view.footnotesInline": "Inline under cells",
    "editor.view.footnotesTray": "Bottom tray",
    "editor.view.textDirection": "Text direction",
    "editor.view.fontSize": "Font size",
    // AQU-2263: under the two font size rows. {size} is a number of pixels.
    "editor.view.fontSizeDefault": "Default from Preferences: {size}px",
    "editor.view.fontSizeReset": "Reset to default",
    "editor.view.directionAuto": "Auto",
    "editor.view.directionOf": "{side} direction",
    "editor.view.decreaseFontSize": "Decrease {side} font size",
    "editor.view.increaseFontSize": "Increase {side} font size",
    "editor.view.directionMismatch":
      "{side} is forced {forced}, but content looks {detected}",
    "editor.view.dismissDirectionWarning": "Dismiss direction warning",
    "editor.view.dirLtr": "left-to-right",
    "editor.view.dirRtl": "right-to-left",
    "editor.view.dirMixed": "mixed",

    // — Parallel-bibles reference sidebar ————————————————————————————
    "editor.bibles.show": "Show parallel Bibles",
    "editor.bibles.hide": "Hide parallel Bibles",
    "editor.bibles.edgeTab": "Bibles",
    "editor.bibles.title": "Parallel Bibles",
    "editor.bibles.noReferences": "No Bible references",
    "editor.bibles.noReferencesDescription":
      "The current cells have no Bible references with chapter and verse numbers. " +
      "Parallel Bibles needs these references to show matching text.",
    "editor.bibles.scrollHint":
      "Scroll the editor to a verse to see it in other Bible versions.",
    "editor.bibles.noVersions":
      "No versions added yet. Add a Bible version to read alongside your text.",
    "editor.bibles.removeVersion": "Remove {version}",
    "editor.bibles.scrollToVerse": "Scroll to a verse to see its text.",
    "editor.bibles.noTextForRef": "No text for {ref} in this version.",
    "editor.bibles.searchPlaceholder": "Search versions (e.g. 'English', 'BSB')",
    "editor.bibles.searchLabel": "Search Bible versions",
    "editor.bibles.failedToLoad": "Failed to load: {error}",
    "editor.bibles.retryVersion": "Retry {version}",
    "editor.bibles.retryVersions": "Retry loading versions",
    "editor.bibles.loadingVersions": "Loading versions…",
    "editor.bibles.noMatches": "No matches.",
    "editor.bibles.closePicker": "Close picker",
    "editor.bibles.addVersion": "Add version",
    "editor.bibles.attribution": "Text from the",
    "editor.bibles.addBible": "Add Bible",
    "editor.bibles.continued": "cont.",
    "editor.bibles.versNumberingDiffers": "This version numbers the verse differently",
    "editor.bibles.creditLicense": "License",
    "editor.bibles.creditWebsite": "Website",
    "editor.bibles.versShifted": "Numbered {here} in this version ({ref} in English).",
    "editor.bibles.versPsalmTitle": "This version counts the psalm title as a verse, so its numbers run {offset} ahead.",
    "editor.bibles.versPsalmUnsure": "This version may count the psalm title as verse 1. Check the verse numbers.",
    "editor.bibles.versCountDiffers": "Verses here: {verses}. In {version}: {refVerses}. The numbering differs in this chapter.",
    "editor.bibles.makeProjectDefaults": "Make these the project defaults",
    "editor.bibles.useProjectDefaults": "Use the project defaults",
    "editor.bibles.usingProjectDefaults": "Showing this project's default versions.",
    "editor.bibles.projectDefaultsSaved": "Saved as the project defaults.",
    "editor.bibles.projectDefaultsFailed": "The project defaults were not saved. Try again.",

    // — Verse-resources reference sidebar (AQU-461) ————————————————————
    "editor.resources.show": "Show verse resources",
    "editor.resources.hide": "Hide verse resources",
    "editor.resources.edgeTab": "Helps",
    "editor.resources.title": "Verse resources",
    "editor.resources.scrollHint":
      "Scroll the editor to a verse to see the people, places and terms it mentions.",
    "editor.resources.noneForRef": "No linked people, places or terms for {ref}.",
    "editor.resources.failedToLoad": "Couldn't load resources: {error}",
    "editor.resources.openMap": "Open map",
    "editor.resources.mapAria": "Map showing {place} at {coords}",
    "editor.resources.openExternal": "Open the full article",
    "editor.resources.openExternalAria": "Open the full article about {entity}",
    "editor.resources.attribution": "Reference data from the",
    "editor.resources.tabitha.title": "Translation checks",
    "editor.resources.tabitha.loading":
      "Preparing checks for this verse. The first time can take up to a minute.",
    "editor.resources.tabitha.none": "No translation checks for this verse.",
    "editor.resources.tabitha.failed": "Couldn't load translation checks.",
    "editor.resources.tabitha.simpleText": "Simple English",
    "editor.resources.tabitha.cultural": "Cultural background",
    "editor.resources.tabitha.translatorNotes": "Translator notes",

    // — Shared failure state for the reference side panels (AQU-849) ————————
    "editor.resourcePane.crashed":
      "This panel stopped responding. Retry to reload it — your work is untouched.",

    // — Translation-notes reference sidebar ——————————————————————————
    "editor.tn.title": "Translation Notes",
    "editor.tn.hide": "Hide translation notes",
    "editor.tn.focusHint": "Focus a translation cell to see notes for that verse.",
    "editor.tn.noneForRef": "No translation notes for {ref}.",
    "editor.tn.originalPhraseLabel": "Original-language phrase this note is about:",
    "editor.tn.occurrence": "occurrence {n}",
    "editor.tn.support": "See: {article}",

    // — eBible target-import review panel ————————————————————————————
    "editor.ebible.matched": plural({
      one: "{count} verse matched",
      other: "{count} verses matched",
    }),
    "editor.ebible.conflicts": plural({
      one: "{count} conflict (existing target content)",
      other: "{count} conflicts (existing target content)",
    }),
    "editor.ebible.orphans": plural({
      one: "{count} orphan",
      other: "{count} orphans",
    }),
    "editor.ebible.selectedCount": "{selected} / {total} selected",
    "editor.ebible.willOverwrite": "({count} will overwrite existing content)",
    "editor.ebible.selectAll": "All",
    "editor.ebible.selectClean": "Clean only",
    "editor.ebible.noMatches":
      "No source cells matched — the eBible translation may use different book " +
      "references.",
    "editor.ebible.orphanSummary": plural({
      one: "{count} orphan verse (in eBible but no matching source cell)",
      other: "{count} orphan verses (in eBible but no matching source cell)",
    }),
    "editor.ebible.andMore": "…and {count} more",
    "editor.ebible.unmatched": plural({
      one: "{count} source cell had no matching eBible verse.",
      other: "{count} source cells had no matching eBible verse.",
    }),
    "editor.ebible.apply": plural({
      one: "Apply {count} verse",
      other: "Apply {count} verses",
    }),
    "editor.ebible.conflictBadge": "conflict",

    // — Cell validation state words, reused in badges and a11y names ————
    "editor.state.validated": "validated",
    "editor.state.unvalidated": "unvalidated",

    // — Per-cell edit-history drawer ————————————————————————————————
    "editor.history.title": "Edit history",
    "editor.history.close": "Close history",
    "editor.history.loading": "Loading history…",
    "editor.history.loadFailed": "Couldn't load edit history.",
    "editor.history.loadFailedNetwork":
      "Couldn't load edit history — network error. Check your connection.",
    "editor.history.loadFailedServer":
      "Couldn't load edit history — the server returned an error ({status}).",
    "editor.history.noEdits": "No edits yet.",
    "editor.history.refreshFailed":
      "Couldn't refresh from the server — showing local edits.",
    "editor.history.refreshFailedNetwork":
      "Couldn't refresh from the server (network error) — showing local edits.",
    "editor.history.refreshFailedServer":
      "Couldn't refresh from the server (error {status}) — showing local edits.",
    "editor.history.revisions": plural({
      one: "{count} significant revision",
      other: "{count} significant revisions",
    }),
    "editor.history.collapsedNote":
      "({total} total, {hidden} minor intermediate edits collapsed)",
    "editor.history.draftKept": "{pct} of AI draft kept",
    "editor.history.draftKeptAsIs": "AI draft kept as-is",
    "editor.history.draftKeptTooltip":
      "How much of the AI draft above survived this revision, measured character by character. 100% means the draft was validated unchanged.",
    "editor.history.aiTrace.show": "Show prompt",
    "editor.history.aiTrace.hide": "Hide prompt",
    "editor.history.aiTrace.output": "Model output",
    "editor.history.aiTrace.olderVersion":
      "This draft was made on an older version of the cell. The prompt below explains that version, not the current text.",
    "editor.history.aiTrace.missing": "The prompt for this draft was not stored.",
    "editor.history.aiTrace.loadFailed": "Couldn't load the prompt. Open it again to retry.",
    "editor.history.staleBadge": "stale branch",
    "editor.history.staleTooltip":
      "Another edit arrived at the same time and took effect first. This edit was recorded in history, not applied as the cell's current value.",
    "editor.history.syncing": "syncing",
    "editor.history.syncFailed": "sync failed",
    "editor.history.syncFailedTooltip":
      "This edit is safe in this browser, but it could not sync to the server. " +
      "Use the sync indicator to retry or inspect the failure.",
    "editor.history.minorEdits": plural({
      one: "+{count} minor edit",
      other: "+{count} minor edits",
    }),
    "editor.history.author": "by {author}",
    "editor.history.currentBadge": "Current",
    "editor.history.validatedOnImport": "Validated on import",
    "editor.history.justNow": "Just now",
    "editor.history.yesterday": "Yesterday",
    "editor.history.currentMarker": "· current",
    "editor.history.bumpedMarker": "· bumped by a concurrent edit",
    "editor.history.examples": plural({
      one: "{count} example used",
      other: "{count} examples used",
    }),
    "editor.history.promote": "Promote to current",
    "editor.history.promoteConfirm": "Make this the current value?",
    "editor.history.restore": "Restore this version",
    "editor.history.restoreConfirm": "Replace the current text with this version?",
    "editor.history.showIntermediate": "Show intermediate edits",
    "editor.history.hideIntermediate": "Hide intermediate edits",

    // — Multi-cell selection toolbar ————————————————————————————————
    "editor.selection.actions": "Selection actions",
    "editor.selection.count": "{count} selected",
    "editor.selection.needTranslation": "({count} need translation)",
    "editor.selection.playSelected": "Play selected",
    "editor.selection.playSelectedNoAudio": "None of the selected lines has audio yet",
    "editor.selection.playSelectedUnavailable": "Playback isn't available here",
    "editor.selection.voiceTogether": "Voice together",
    "editor.selection.voiceUnavailable": "Voicing isn't available here",
    "editor.selection.voiceNeedTwo": "Select at least two translated lines",
    "editor.selection.voiceTooltip": "Voice {count} lines as one clip",
    "editor.selection.voiceTogetherFailed": "Couldn't voice these lines together",
    "editor.selection.voiceTogetherInworldNotConfigured":
      "These lines use Inworld TTS, not Gemini. Inworld TTS isn't set up on this server, so a Gemini API key will not fix it.",
    "editor.selection.voiceTogetherInworldFailed":
      "Inworld TTS couldn't voice these lines. This is not a Gemini key problem.",
    "editor.selection.translate": "Translate",
    "editor.selection.translateNotConfigured":
      "Translation isn't configured for this project",
    "editor.selection.translateNoPermission":
      "You need the contributor role to draft translations",
    "editor.selection.allTranslated": "All selected cells already have translations",
    "editor.selection.validate": "Validate",
    "editor.selection.validateText": "Validate Text",
    "editor.selection.validatePartial": plural({
      one: "Validate {count} of {total} selected cells",
      other: "Validate {count} of {total} selected cells",
    }),
    "editor.selection.validatePartialNamed": plural({
      one: "Validate {count} of {total} selected cells: {refs}",
      other: "Validate {count} of {total} selected cells: {refs}",
    }),
    "editor.selection.validatePartialRows": plural({
      one: "Validate {count} of {total} selected cells: row {refs}",
      other: "Validate {count} of {total} selected cells: rows {refs}",
    }),
    "editor.selection.validatePartialMoreRefs": plural({
      one: "{count} more",
      other: "{count} more",
    }),
    "editor.selection.validatePartialSkips": plural({
      one: "{count} will be skipped — {reasons}",
      other: "{count} will be skipped — {reasons}",
    }),
    "editor.selection.validateOutOfScope":
      "Some selected cells are outside your assigned files or language lanes",
    "editor.selection.validateAllMine": "All selected cells are already validated by you",
    "editor.selection.validateOwnEdits":
      "You made the latest change to these cells, so someone else must validate them",
    "editor.selection.validateOwnEditsSome":
      "Some selected cells have your latest change, so someone else must validate them",
    "editor.selection.validateNeedTranslation": "Selected cells need a translation first",
    "editor.selection.validateNothingEligible": "Nothing eligible to validate",
    "editor.selection.removeMyValidations": "Remove my text validations",
    "editor.selection.validateAudio": "Validate Audio",
    "editor.selection.validateAudioNoTakes": "Nothing recorded in the selection",
    "editor.selection.validateAudioAllMine": "You have validated every take in the selection",
    "editor.selection.validateAudioNothingEligible": "No takes here are yours to validate",
    "editor.selection.removeMyAudioValidations": "Remove my audio validations",
    "editor.selection.noAudioValidations": "You have not validated any take here",
    "editor.selection.unvalidatedAudioToast": plural({
      one: "Removed your validation from {count} take",
      other: "Removed your validation from {count} takes",
    }),
    "editor.selection.validatedAudioToast": plural({
      one: "Validated {count} take",
      other: "Validated {count} takes",
    }),
    "editor.selection.noValidations": "No cells have your validation",
    "editor.selection.harmonize": "Harmonize…",
    "editor.selection.harmonizeNeedLead":
      "You need the project lead role to run a harmonization sweep",
    "editor.selection.clearTooltip": "Clear selection (Esc)",
    "editor.selection.clear": "Clear selection",
    "editor.selection.copySource": "Copy source",
    "editor.selection.copyTarget": "Copy target",
    "editor.selection.copiedSource": "Source copied",
    "editor.selection.copiedTarget": "Target copied",
    "editor.selection.copyEmpty": "Nothing to copy",
    "editor.selection.copyFailed": "Couldn't copy to the clipboard",
    "editor.selection.validatedToast": plural({
      one: "Validated {count} cell",
      other: "Validated {count} cells",
    }),
    "editor.selection.validatedToastSkipped": plural({
      one: "Validated {count} cell ({already} already validated)",
      other: "Validated {count} cells ({already} already validated)",
    }),
    "editor.selection.unvalidatedToast": plural({
      one: "Removed your validation from {count} cell",
      other: "Removed your validation from {count} cells",
    }),

    // -- AQU-3006: bulk audio delete --
    "editor.selection.deleteAudio": "Delete audio",
    "editor.selection.deleteAudioNoTakes": "None of the selected cells has a recorded take",
    "editor.selection.deleteAudioConfirmTitle": plural({
      one: "Delete audio from {count} cell?",
      other: "Delete audio from {count} cells?",
    }),
    "editor.selection.deleteAudioConfirmBody": plural({
      one: "This will permanently remove {takes} take. Text and text validations are not affected.",
      other: "This will permanently remove {takes} takes. Text and text validations are not affected.",
    }),
    "editor.selection.deleteAudioConfirmValidated": plural({
      one: "Warning: {count} of these takes has been approved or validated.",
      other: "Warning: {count} of these takes have been approved or validated.",
    }),
    "editor.selection.deleteAudioConfirmSkipped": plural({
      one: "{count} cell will be skipped (no permission).",
      other: "{count} cells will be skipped (no permission).",
    }),
    "editor.selection.deleteAudioConfirmAction": "Delete",
    "editor.selection.deleteAudioDeletedToast": plural({
      one: "Deleted audio from {count} cell",
      other: "Deleted audio from {count} cells",
    }),
    "editor.selection.deleteAudioSkippedToast": plural({
      one: "Deleted audio from {count} cell ({skipped} skipped — no permission)",
      other: "Deleted audio from {count} cells ({skipped} skipped — no permission)",
    }),
    "editor.selection.deleteAudioNothingToast": "Nothing to delete — no takes in the selection",

    // -- AQU-1503: batch text validation, shared by the selection toolbar's
    // "Validate text cells" button and the "Batch validate text…" workspace action.
    // Every one of these exists because that surface used to say NOTHING: it
    // bailed on four branches with a bare `return`, so a confirmed dialog that
    // found nothing eligible was an entirely dead click. --
    "editor.batchValidate.skippedSummary": plural({
      one: "Skipped {count} cell — {reasons}",
      other: "Skipped {count} cells — {reasons}",
    }),
    "editor.batchValidate.skip.needsTranslation": plural({
      one: "{count} still needs a translation",
      other: "{count} still need a translation",
    }),
    "editor.batchValidate.skip.aiDraft": plural({
      one: "{count} AI draft was left for individual review",
      other: "{count} AI drafts were left for individual review",
    }),
    "editor.batchValidate.skip.notChosen": plural({
      one: "{count} you left unchecked",
      other: "{count} you left unchecked",
    }),
    "editor.batchFile.validateTitle": "Batch validate text in this file",
    "editor.batchFile.validateCountTitle": plural({
      one: "Validate {count} cell?",
      other: "Validate {count} cells?",
    }),
    "editor.batchFile.draftTitle": "Draft this file",
    "editor.batchFile.legend": "What this run includes",
    "editor.batchFile.ready": plural({
      one: "{count} unvalidated cell",
      other: "{count} unvalidated cells",
    }),
    "editor.batchFile.readyHelp": "Signs off translated cells you have not validated yet.",
    "editor.batchFile.includeUnvalidated": "Include unvalidated cells",
    "editor.batchFile.includeUnvalidatedHelp": plural({
      one: "{count} cell you have not validated.",
      other: "{count} cells you have not validated.",
    }),
    "editor.batchFile.includeUnsigned": "Include cells nobody has validated",
    "editor.batchFile.includeUnsignedHelp": plural({
      one: "{count} cell nobody has validated.",
      other: "{count} cells nobody has validated.",
    }),
    "editor.batchFile.includeSignedByOthers": "Include cells someone else has validated",
    "editor.batchFile.includeSignedByOthersHelp": plural({
      one: "{count} cell someone else has validated.",
      other: "{count} cells someone else has validated.",
    }),
    "editor.batchFile.includeStillShort": "Include cells that still need a signature",
    "editor.batchFile.includeStillShortHelp": plural({
      one: "{count} cell that still needs a signature.",
      other: "{count} cells that still need a signature.",
    }),
    "editor.batchFile.includeEnough": "Include cells that already have enough signatures",
    "editor.batchFile.includeEnoughHelp": plural({
      one: "{count} cell that already has enough signatures.",
      other: "{count} cells that already have enough signatures.",
    }),
    "editor.batchFile.includeUnresolved": "Include cells with unresolved checks",
    "editor.batchFile.includeUnresolvedHelp":
      "These cells are flagged based on your project checks and rules.",
    "editor.batchFile.unresolvedList": plural({
      one: "Show {count} flagged cell",
      other: "Show {count} flagged cells",
    }),
    "editor.batchFile.aiDrafts": plural({
      one: "{count} unvalidated AI draft",
      other: "{count} unvalidated AI drafts",
    }),
    "editor.batchFile.aiDraftsHelp":
      "Leave this off to review each one yourself. Turn it on to sign them off together, under your name.",
    "editor.batchFile.aiDraftsLocked":
      "A translator reviews these one at a time. A reviewer or a project lead can include them here.",
    "editor.batchFile.flagged": plural({
      one: "{count} cell with an open check flag",
      other: "{count} cells with open check flags",
    }),
    "editor.batchFile.flaggedHelp":
      "Checks and rules flagged these. Turn this on to sign them off anyway — your check overrules the flag.",
    "editor.batchFile.empty": plural({
      one: "{count} empty cell",
      other: "{count} empty cells",
    }),
    "editor.batchFile.emptyHelp": "Source text with no translation yet.",
    "editor.batchFile.refresh": plural({
      one: "{count} untouched AI draft to refresh",
      other: "{count} untouched AI drafts to refresh",
    }),
    "editor.batchFile.refreshHelp":
      "Replaces the current AI draft. Cells a person translated are left alone.",
    "editor.batchFile.humanLeft": plural({
      one: "{count} cell a person already translated stays as it is.",
      other: "{count} cells a person already translated stay as they are.",
    }),
    "editor.batchFile.hiddenLeft": plural({
      one: "{count} hidden cell stays parked.",
      other: "{count} hidden cells stay parked.",
    }),
    "editor.batchFile.chapterLabel": "Chapter",
    "editor.batchFile.wholeBook": "Whole book",
    "editor.batchFile.scopeLegend": "How many",
    "editor.batchFile.scopeNext": plural({
      one: "Next {count}",
      other: "Next {count}",
    }),
    "editor.batchFile.scopeAll": plural({
      one: "All {count}",
      other: "All {count}",
    }),
    "editor.batchFile.draftWill": plural({
      one: "This drafts {count} cell. Every draft still needs a person to review it.",
      other: "This drafts {count} cells. Every draft still needs a person to review it.",
    }),
    "editor.batchFile.nothingToDraft": "Nothing in this file can be drafted with these choices.",
    "editor.batchFile.nothingInChapterNamed": "Nothing to validate in {chapter}",
    "editor.batchFile.nothingInFile": "Nothing to validate in this file",
    "editor.batchFile.allAlreadyValidated": plural({
      one: "The {count} cell here is already validated.",
      other: "All {count} cells here are already validated.",
    }),
    "editor.batchFile.confirmDraft": "Draft",
    "editor.batchAudio.title": "Batch validate audio",
    "editor.batchAudio.validateCountTitle": plural({
      one: "Validate {count} recording?",
      other: "Validate {count} recordings?",
    }),
    "editor.batchAudio.includeUnsigned": "Include recordings nobody else has validated",
    "editor.batchAudio.includeUnsignedHelp": plural({
      one: "{count} recording nobody else has validated.",
      other: "{count} recordings nobody else has validated.",
    }),
    "editor.batchAudio.includeSignedByOthers": "Include recordings someone else has validated",
    "editor.batchAudio.includeSignedByOthersHelp": plural({
      one: "{count} recording someone else has validated.",
      other: "{count} recordings someone else has validated.",
    }),
    "editor.batchAudio.includeStillShort": "Include recordings that still need a signature",
    "editor.batchAudio.includeStillShortHelp": plural({
      one: "{count} recording that still needs a signature.",
      other: "{count} recordings that still need a signature.",
    }),
    "editor.batchAudio.includeEnough": "Include recordings that already have enough signatures",
    "editor.batchAudio.includeEnoughHelp": plural({
      one: "{count} recording that already has enough signatures.",
      other: "{count} recordings that already have enough signatures.",
    }),
    "editor.batchAudio.generatedVoices": plural({
      one: "{count} generated voice",
      other: "{count} generated voices",
    }),
    "editor.batchAudio.generatedVoicesNoneHelp":
      "Signs off voices made by text to speech instead of a person.",
    "editor.batchAudio.generatedVoicesHelp":
      "Leave this off to listen to each one yourself. Turn it on to sign them off together, under your name.",
    "editor.batchAudio.generatedVoicesLocked":
      "A translator validates generated voices one at a time. A reviewer or a project lead can include them here.",
    "editor.batchAudio.noRecordings": "There are no recordings here.",
    "editor.batchAudio.allAlreadyValidated": plural({
      one: "You have already validated the {count} recording here.",
      other: "You have already validated all {count} recordings here.",
    }),
    "editor.batchAudio.skip.alreadyMine": plural({
      one: "{count} recording you have already validated",
      other: "{count} recordings you have already validated",
    }),
    "editor.batchAudio.skip.ownRecording": plural({
      one: "{count} recording you made, so someone else must validate it",
      other: "{count} recordings you made, so someone else must validate them",
    }),
    "editor.batchAudio.skip.outOfScope": plural({
      one: "{count} recording outside your assigned files or language lanes",
      other: "{count} recordings outside your assigned files or language lanes",
    }),
    "editor.batchAudio.skip.notAllowed": plural({
      one: "{count} recording this project does not let you validate",
      other: "{count} recordings this project does not let you validate",
    }),
    "editor.batchBooks.section": "Books",
    "editor.batchBooks.validateTitle": "Validate text in books",
    "editor.batchBooks.bookCounts": "{translated}/{total} translated · {count} eligible",
    "editor.batchBooks.remaining": "Still need work after validation ({count})",
    "editor.batchBooks.selectedCount": "Eligible cells selected ({count})",
    "editor.batchBooks.goToCell": "Go to cell",
    "editor.batchBooks.workInBook": "{name} still needs work",
    "editor.batchBooks.afterImport": "Validate imported books",
    "editor.batchBooks.draftTitle": "Draft books",
    "editor.batchBooks.description":
      "Each book you check is included in full. To limit one book to a chapter, open that book and use its file menu.",
    "editor.batchBooks.validateDescription":
      "Select books to validate their eligible translations, including partially translated books. Each sign-off is in your name. Empty cells and cells you already signed are skipped.",
    "editor.batchBooks.aiDrafts": "Include AI drafts",
    "editor.batchBooks.unsignedHelp": "Signs off cells nobody has validated.",
    "editor.batchBooks.signedByOthersHelp": "Signs off cells someone else has validated.",
    "editor.batchBooks.stillShortHelp": "Signs off cells that still need a signature.",
    "editor.batchBooks.enoughHelp": "Signs off cells that already have enough signatures.",
    "editor.batchBooks.aiDraftsHelp":
      "Signs off AI drafts that have not been edited or validated yet.",
    "editor.batchBooks.flaggedHelp":
      "Signs off cells flagged by your project checks and rules.",
    "editor.batchBooks.empty": "Include empty cells",
    "editor.batchBooks.refresh": "Include untouched AI drafts",
    "editor.batchBooks.refreshHelp":
      "Replaces unedited AI drafts. Cells a person translated are left alone.",
    "editor.batchBooks.confirmValidate": "Validate text in books",
    "editor.batchBooks.confirmDraft": "Draft books",
    "editor.batchBooks.menuValidate": "Validate text in books…",
    "editor.batchBooks.menuDraft": "Draft books…",
    "editor.batchBooks.reading": "Reading {name}…",
    "editor.batch.waitingForSync": "Waiting for sync to complete.",
    "editor.batch.syncTimedOutValidate": "Batch validation did not start. Sync did not finish.",
    "editor.batch.syncTimedOutDraft": "Batch draft did not start. Sync did not finish.",
    "editor.batchBooks.loadFailed": "Could not read {name}. Nothing was changed.",
    "editor.batchBooks.historyName": plural({
      one: "{count} book",
      other: "{count} books",
    }),
    "editor.batchValidate.skip.alreadyMine": plural({
      one: "{count} you had already validated",
      other: "{count} you had already validated",
    }),
    "editor.batchValidate.skip.ownEdit": plural({
      one: "{count} has your latest change, so someone else must validate it",
      other: "{count} have your latest change, so someone else must validate them",
    }),
    "editor.batchValidate.skip.outOfScope": plural({
      one: "{count} is outside your assigned files or language lanes",
      other: "{count} are outside your assigned files or language lanes",
    }),
    "editor.batchValidate.skip.notCommitted": plural({
      one: "{count} has no saved translation yet",
      other: "{count} have no saved translation yet",
    }),
    "editor.batchValidate.skip.cappedOut": plural({
      one: "{count} left for the next run",
      other: "{count} left for the next run",
    }),
    // AQU-2507: flagged cells are REPORTED, never silently dropped, and the
    // modal's opt-in is how a reviewer takes them anyway.
    "editor.batchValidate.skip.flagged": plural({
      one: "{count} has an open check flag",
      other: "{count} have open check flags",
    }),
    // AQU-2507: one action validates the whole file, so the run says where it
    // has got to rather than stopping at a chunk boundary.
    "editor.batchValidate.progress": "Validating… {done} of {total} cells signed off.",
    "editor.batchValidate.audioProgress": "Validating… {done} of {total} recordings signed off.",
    "editor.batchValidate.audioDone": plural({
      one: "{count} recording signed off.",
      other: "{count} recordings signed off.",
    }),
    "editor.batchValidate.nothingEligibleTitle": "Nothing was validated",
    "editor.batchValidate.nothingEligibleNoReason":
      "None of these cells is eligible for bulk validation.",
    "editor.batchValidate.noCandidates": "There are no cells here to validate.",
    "editor.batchValidate.noPermission":
      "Your role cannot validate cells in this project.",
    "editor.batchValidate.notNamedValidator":
      "Only the people this project names can validate text.",
    "editor.batchValidate.noTarget": "Open a file before validating.",
    "editor.batchValidate.failedTitle": "Validation could not be saved",
    "editor.batchValidate.failedBody":
      "Something went wrong part-way through. Reload and check which cells were signed off before trying again.",

    // AQU-646 stage 6I: the attach-video DIALOG is gone (Sam, 2026-08-27) — it
    // claimed to upload a video and did nothing. Only this one string outlived
    // it, because four import panels borrow it for their own file pickers. The
    // `editor.video.` prefix is a misnomer now; it is left alone rather than
    // renamed, which would be churn across five files for a key name.
    "editor.video.chooseFile": "Choose file",

    // — Timeline lens (time-ordered files) ————————————————————————
    "editor.timeline.title": "Timeline",
    "editor.timeline.followPlayhead": "Follow playhead",
    "editor.timeline.changeVideo": "Change film",
    "editor.timeline.coreVideoPrompt": "Film URL (leave blank to clear)",
    "editor.timeline.zoomIn": "Zoom in",
    "editor.timeline.zoomOut": "Zoom out",
    "editor.timeline.laneSubtitle": "Subtitles",
    "editor.timeline.laneSubtitleSub": "text · reading",
    "editor.timeline.laneSourceAudio": "Source audio",
    "editor.timeline.laneSourceAudioSub": "original speech",
    "editor.timeline.laneTargetAudio": "Target audio",
    "editor.timeline.laneTargetAudioSub": "takes · generated",
    // COMEANDSEE batch 1 (board 9): a Dub file's rows, and the reference lane
    // that shows its Subtitles file's lines under them.
    "editor.timeline.referenceLaneSub": "from {file} · reference",
    "editor.timeline.lineUpWith": "Link with {file}",
    "editor.timeline.cueLinkTitleFiles": "Pairings · {open} ← {reference}",
    // COMEANDSEE batch 3 (M2, board 18): the References panel in the media
    // view's dock. One-way: a file shows the files it refers to.
    "editor.references.title": "References",
    "editor.references.statusReading": "Reading…",
    "editor.references.statusUpdated": "Updated {time}",
    "editor.references.statusError": "Couldn't read it",
    "editor.references.refresh": "Refresh",
    "editor.references.statusRefreshFailed": "Couldn't refresh · updated {time}",
    "editor.references.lineUp": "Link lines",
    "editor.references.check": "Check",
    "editor.references.empty": "No references.",
    "editor.references.addedHint": "Shown read-only as its own row on the timeline, while it follows the source.",
    "editor.references.add": "Add a reference",
    "editor.references.addNone": "No other files to add",
    "editor.references.remove": "Remove",
    "editor.references.removeNamed": "Remove {file}",
    "editor.references.removeConfirmTitle": "Remove {file} as a reference?",
    "editor.references.removeConfirmBody": "Its row leaves this file's timeline. The pairings between the two files are kept, and come back if you add it again. Lines you pulled from it keep their text.",
    "editor.references.referredByHeading": "Referred to by",
    "editor.references.laneSub": "reference",
    "editor.references.writeFailed": "Couldn't change this file's references. Try again when you're back online.",
    "editor.references.addStep": "Add a reference",
    "editor.references.removeStep": "Remove a reference",
    // Sam, Dec 11: linking a file with a reference runs "Import an audio
    // VTT"'s old timebase check, and corrects the file's line times when they
    // run at another speed. One notice, with no frame-rate talk (Sam, Aug 21):
    // which way the lines drifted, and by how much at the end.
    "editor.references.timebaseCorrected": "Timings corrected to match \"{fileName}\"",
    "editor.references.timebaseRanFast": "This file's lines ran fast and would have been about {seconds} seconds early by the end. Undo puts them back.",
    "editor.references.timebaseRanSlow": "This file's lines ran slow and would have been about {seconds} seconds late by the end. Undo puts them back.",
    "editor.history.stepTimebase": "Correct line timings",
    // Sam, Dec 11: a reference's card says when it moved on since the pull
    // or the pairing. Pulling and pairing stay a person's click.
    "editor.references.changedSincePull": plural({
      one: "{count} line changed in {file} since your pull",
      other: "{count} lines changed in {file} since your pull",
    }),
    "editor.references.notPaired": plural({ one: "{count} line can be paired", other: "{count} lines can be paired" }),
    "editor.references.repair": "Re-pair",
    "editor.references.pullAgainDone": plural({
      one: "Pulled {count} line again from {file}.",
      other: "Pulled {count} lines again from {file}.",
    }),
    "editor.timeline.laneUntimed": "Untimed",
    "editor.timeline.laneUntimedSub": "no timecode yet",
    // AQU-2252 (Sam, Oct 29): an added track made a layer — music, sound
    // effects, ambience — whose takes set no line's length while the file
    // follows its recordings. In words, on the sublabel line, never a badge.
    "editor.timeline.laneLayerSub": "layer · doesn't set line lengths",
    // AQU-646: a track whose button silences something the standard per-track
    // sentences cannot name — on a subtitle file the source row's cues sit over
    // the FILM's soundtrack, and "source audio" there is true but useless. The
    // name is a frame here because the alternative is not naming it at all.
    // AQU-646 stage 6: one menu for everything that attaches material to the
    // file already open, as distinct from Import, which mints a new file.
    "editor.timeline.sourcesMenu": "Sources",
    // D#7: why a Sources row is greyed, behind its (i).
    "editor.timeline.sourcesFilmLeadOnly": "Only a Project Lead or above can link or change the film.",
    "editor.timeline.sourcesCuesMaintainerOnly": "Only a Maintainer or above can import Source cues.",
    "editor.timeline.sourcesSubtitlesMaintainerOnly": "Only a Maintainer or above can extract subtitles.",
    "editor.timeline.sourcesSubtitlesAlreadyIn": "This file's subtitles are already imported.",
    "editor.timeline.sourcesCharactersMaintainerOnly": "Only a Maintainer or above can import characters.",
    "editor.timeline.checkMenu": "Check",
    "editor.timeline.checkMenuLinking": "Linking",
    "editor.timeline.checkMenuAria": "Check this file's pairings and characters",
    "editor.timeline.muteNamed": "Mute {name}",
    "editor.timeline.unmuteNamed": "Unmute {name}",
    "editor.timeline.namedAudible": "{name} is audible — click to mute",
    "editor.timeline.namedMuted": "{name} is muted — click to unmute",
    "editor.timeline.muteSourceAudio": "Mute source audio",
    "editor.timeline.unmuteSourceAudio": "Unmute source audio",
    "editor.timeline.sourceAudioAudible": "Source audio is audible — click to mute",
    "editor.timeline.sourceAudioMuted": "Source audio is muted — click to unmute",
    "editor.timeline.muteTargetAudio": "Mute target audio",
    "editor.timeline.unmuteTargetAudio": "Unmute target audio",
    "editor.timeline.targetAudioAudible": "Target audio is audible — click to mute",
    "editor.timeline.targetAudioMuted": "Target audio is muted — click to unmute",
    // AQU-2204 (Sam, Oct 26): the two timing modes are named for what the
    // file FOLLOWS. Stored values are unchanged ("dubbing" / "audioFirst").
    "editor.timeline.timingModeDubbing": "Follows source",
    "editor.timeline.timingModeDubbingHint":
      "Lines keep their times from the source, and its pauses stay.",
    "editor.timeline.timingModeDubbingHintLocked":
      "Lines keep their times from the source, and its pauses stay. Only a project lead or above can change this.",
    "editor.timeline.timingModeFree": "Follows recordings",
    "editor.timeline.timingModeFreeHint":
      "Lines play back to back, each as long as its recording.",
    "editor.timeline.timingModeFreeHintLocked":
      "Lines play back to back, each as long as its recording. Only a project lead or above can change this.",
    "editor.timeline.timingTip": "Timing",
    "editor.timeline.timingMenuAria": "Timing: {mode}. Change what this file's timeline follows",
    "editor.timeline.timingInfoAria": "About timing",
    "editor.timeline.timingInfo":
      "Follows source keeps every line where the source puts it, with its pauses, so the " +
      "translation is fitted to the original. Follows recordings plays the lines back to back " +
      "at their recordings' length, and the source's own times aren't shown. Switching changes " +
      "no recordings and no times, and applies for everyone on this file.",
    "editor.timeline.timingInfoReadOnly":
      "Follows source keeps every line where the source puts it, with its pauses. Follows " +
      "recordings plays the lines back to back at their recordings' length. Only a project " +
      "lead or above can change this file's timing.",
    "editor.timeline.standInInfoAria": "Why some lines show no times",
    "editor.timeline.standInInfo":
      "A line with no times of its own and no recording yet still takes room on the timeline, " +
      "at a stand-in length worked out from its text at the language's reading pace. It has no " +
      "real time, so it shows none. Recording the line replaces the stand-in with the recording's length.",
    // AQU-2432 (Sam, Nov 9): the marker for an unrecorded line whose room was
    // closed by dragging the next take earlier against it.
    "editor.timeline.lineMarkerNoRoom":
      "{line} isn't recorded yet. It has no room here. Drag the next take later to give it room.",
    "editor.timeline.lineMarkerNarrowRoom":
      "{line} isn't recorded yet. It has only {seconds} s of room here. Drag the next take later to give it room.",
    // AQU-2503 (Sam, Nov 9): a recorded line brought back with no room — the
    // next take plays over its take — drawn as the same marker.
    "editor.timeline.lineMarkerOverlapped":
      "{line} has no room here: the next take plays over its take. Drag the next take later to give it room.",
    // AQU-2503 (browser pass, Nov 10): which take, of which line, on a hover.
    "editor.timeline.takeOfLine": "{take}, {line}",
    // AQU-2503 (Sam, Nov 9): the window "Show cell" opens when bringing a hidden
    // line back needs a choice of what happens around it.
    "editor.showLine.title": "Show {line} again",
    "editor.showLine.titleNumbered": "Show line {number} again",
    "editor.showLine.closedUp": "The lines after it closed up while it was hidden.",
    "editor.showLine.across": "{line} now runs across its time.",
    "editor.showLine.acrossMany": "Other lines now run across its time.",
    "editor.showLine.makeRoom": "Make room for it",
    "editor.showLine.withoutRoom": "Bring it back without room",
    "editor.showLine.oldTime": "Give it its old time back",
    "editor.showLine.fit": "Fit it into the space that's left",
    "editor.showLine.confirm": "Show line",
    "editor.showLine.changed": "Something changed while this was open. Check again before you show the line.",
    "editor.showLine.infoAria": "More about this choice",
    "editor.showLine.movesOneLater": "{line} moves {seconds} s later.",
    "editor.showLine.movesTwoLater": "{first} and {last} move {seconds} s later.",
    "editor.showLine.movesTwoLaterNumbered": "Lines {first} and {last} move {seconds} s later.",
    "editor.showLine.movesManyLater": "{first} to {last} move {seconds} s later.",
    "editor.showLine.movesManyLaterNumbered": "Lines {first} to {last} move {seconds} s later.",
    "editor.showLine.movesOneEarlier": "{line} moves {seconds} s earlier.",
    "editor.showLine.movesTwoEarlier": "{first} and {last} move {seconds} s earlier.",
    "editor.showLine.movesTwoEarlierNumbered": "Lines {first} and {last} move {seconds} s earlier.",
    "editor.showLine.movesManyEarlier": "{first} to {last} move {seconds} s earlier.",
    "editor.showLine.movesManyEarlierNumbered": "Lines {first} to {last} move {seconds} s earlier.",
    "editor.showLine.movesUnevenTwo": "{first} and {last} move by different amounts.",
    "editor.showLine.movesUnevenTwoNumbered": "Lines {first} and {last} move by different amounts.",
    "editor.showLine.movesUnevenMany": "{first} to {last} move by different amounts.",
    "editor.showLine.movesUnevenManyNumbered": "Lines {first} to {last} move by different amounts.",
    "editor.showLine.over": "Nothing moves. Its take plays over {line}'s.",
    "editor.showLine.overNumbered": "Nothing moves. Its take plays over line {number}'s.",
    "editor.showLine.marker": "Nothing moves. It shows as a marker between the lines.",
    "editor.showLine.narrows": "{line} gets {seconds} s less room. Nothing else moves.",
    "editor.showLine.trimsEnd": "{line} is trimmed to end where {returning} starts.",
    "editor.showLine.trimsEndNumbered": "{line} is trimmed to end where line {number} starts.",
    "editor.showLine.trimsStart": "{line} is trimmed to start where {returning} ends.",
    "editor.showLine.trimsStartNumbered": "{line} is trimmed to start where line {number} ends.",
    "editor.showLine.trimsBoth": "The lines across its time are trimmed to make room for it.",
    "editor.showLine.shorter": "It comes back shorter: {seconds} s instead of {oldSeconds} s.",
    "editor.showLine.shorterTakeOver": "Its take plays {seconds} s over {line}'s.",
    "editor.showLine.shorterTakeOverNumbered": "Its take plays {seconds} s over line {number}'s.",
    "editor.showLine.comesBackOver": "It comes back over {line}.",
    "editor.showLine.comesBackOverNumbered": "It comes back over line {number}.",
    // AQU-2503 (Sam, Nov 10): with one way to bring it back, the confirmation
    // says how it comes back, then what that does around it.
    "editor.showLine.backWithRoom": "It comes back with its own room.",
    "editor.showLine.backAtOwnTime": "It comes back at its own time.",
    "editor.showLine.backInSpaceLeft": "It fits into the space that's left.",
    "editor.showLine.makeRoomInfo":
      "The lines after it move later by its length, so everything, music included, lines up as it did before it was hidden.",
    "editor.showLine.withoutRoomTakeInfo":
      "Its take comes in over the next line's take, which turns red the way a dragged overlap does. Drag the takes apart yourself to give it room.",
    "editor.showLine.withoutRoomNarrowsInfo":
      "Nothing you hear moves. The next line has no recording to come in over this one, so it gives up the room instead. With none left, it shows as a dashed marker between the lines.",
    "editor.showLine.withoutRoomEmptyInfo":
      "It shows as a dashed marker between the lines, ready to be recorded, or given room by dragging the next take later.",
    "editor.showLine.oldTimeInfo":
      "It comes back at its own time. A line moved across that time while it was hidden is trimmed back to where it starts or ends.",
    "editor.showLine.fitInfo":
      "The line moved across its time keeps its new length. This line takes the time that is still free, so it is shorter than it was.",
    // AQU-2503 (Sam, Nov 9, drawing 6): the lead's marker where a hidden line lives.
    "editor.timeline.hiddenLineMarkerAria": "{line} is hidden",
    "editor.timeline.timingMenuHeading": "What decides how long each line is",
    "editor.timeline.timingMenuMuteNote": "Muting a track only changes what you hear. It never moves anything.",
    "editor.timeline.timingSourceUnavailable": "This file has no times and no source recording to follow.",
    "editor.timeline.timingInfoNothingToFollow":
      "This file has no times and no source recording, so it follows its recordings: the lines " +
      "play back to back, each as long as its recording. A line not recorded yet takes a " +
      "stand-in length from its words.",
    "editor.timeline.timingLengthSeconds": "{seconds} s",
    "editor.timeline.timingLengthMinutes": "{minutes} min {seconds} s",
    "editor.timeline.timingLengthHours": "{hours} h {minutes} min",
    // AQU-2235: a piece's name in its name bar on the timeline.
    "editor.timeline.takePieceName": "{name} · {n} of {total}",
    "editor.timeline.qualityToggleAria": "Play generated voices at original quality",
    // AQU-646: "Recordings are always compressed" stopped being true when
    // capture began following the device's WAV preference — a take now plays
    // back in whatever format it was actually recorded in.
    "editor.timeline.snapToggleAria": "Snap to neighboring edges",
    // AQU-2251 (Sam, Oct 28): a playback setting in the timeline's ⋯.
    "editor.timeline.skipSilentLines": "Skip lines with nothing to play",
    "editor.timeline.snapOnTooltip": "Snapping on — edges magnet to neighbors",
    "editor.timeline.snapOffTooltip": "Snapping off",
    // AQU-1767 phase 1: cutting takes into independent pieces.
    "editor.timeline.bladeToggleAria": "Blade: cut a take where you click",
    "editor.timeline.bladeOnTooltip": "Blade on: click a take to cut it there (B)",
    "editor.timeline.bladeOffTooltip": "Blade (B): click to cut · S splits at the playhead",
    "editor.timeline.cueBladeOn": "Blade on — click a take to cut it",
    "editor.timeline.cueBladeOffKeys": "B or Esc",
    "editor.timeline.cueBladeOff": "Blade off",
    "editor.timeline.cueBladeTurnOff": "Turn the Blade off",
    "editor.timeline.cueSplit": "Take split at the playhead",
    "editor.timeline.cueUndoHint": "{keys} to undo",
    // AQU-1767 (Sam, 2026-10-14): a take's right-click menu.
    "editor.timeline.takeMenuSplit": "Split here",
    "editor.timeline.takeMenuReRecord": "Re-record this line",
    "editor.timeline.takeMenuRegenerate": "Regenerate voice",
    // AQU-2026: Change voice per line, from the Media timeline's take menu.
    // The action and its reasons are the Audio tab's own
    // (`editor.voice.changeVoice*`) — the two surfaces must not name the same
    // thing differently.
    "editor.timeline.takeMenuSplitAtPlayhead": "Split at the playhead",
    "editor.timeline.takeMenuApprove": "Validate this take",
    "editor.timeline.takeMenuApprovePiece": "Validate this piece",
    // AQU-2733: only the vote the app cast when you recorded it so far.
    "editor.timeline.takeMenuApproveAuto": "Validated automatically — validate it yourself",
    "editor.timeline.takeMenuUnapprove": "Remove my validation",
    "editor.timeline.takeMenuRename": "Rename…",
    "editor.timeline.takeMenuDeleteTake": "Delete take",
    "editor.timeline.takeMenuDeletePiece": "Delete this piece",
    "editor.timeline.renameTakeTitle": "Rename take",
    "editor.timeline.renameTakeLabel": "Name",
    "editor.timeline.renameTakeFailed": "Couldn't rename that take",
    "editor.timeline.deleteTakeFailed": "Couldn't delete that take",
    "editor.timeline.voteTakeFailed": "Couldn't save your validation",
    "editor.timeline.regenerateStarted": "Generating a new voice for this line…",
    "editor.timeline.regenerateDone": "New voice ready",
    "editor.timeline.regenerateFailed": "Couldn't generate a voice for this line",
    "editor.timeline.regenerateNoText": "This line has no translation to speak yet",
    // AQU-2026: per-line Change voice from the take menu. The conversion runs
    // through the cell's tts badge like the Audio tab's, but the timeline draws
    // no voice card to watch, so it reports itself in toasts the way Regenerate
    // above does.
    "editor.timeline.changeVoiceStarted": "Changing this line to {name}…",
    "editor.timeline.changeVoiceDone": "This line is now in {name}'s voice",
    "editor.timeline.changeVoiceFailed": "Couldn't change this line's voice",
    // AQU-1767: the edit history (Undo / Redo), the first slice of app-wide undo.
    "editor.history.undoAria": "Undo",
    "editor.history.redoAria": "Redo",
    "editor.history.undoTooltip": "Undo: {step}",
    "editor.history.redoTooltip": "Redo: {step}",
    "editor.history.nothingToUndo": "Nothing to undo",
    "editor.history.nothingToRedo": "Nothing to redo",
    "editor.history.stepCut": "Cut take",
    "editor.history.stepCutMany": "Cut takes",
    "editor.history.stepTrim": "Trim take",
    "editor.history.stepMove": "Move take",
    "editor.history.stepLineRoom": "Change a line's room",
    "editor.history.undone": "Undid: {step}",
    "editor.history.redone": "Redid: {step}",
    "editor.history.skippedChanged": "Skipped “{step}”: it was changed since",
    "editor.history.skippedGone": "Skipped “{step}”: what it changed no longer exists",
    "editor.history.failed": "Couldn't save “{step}”. Try again.",
    "editor.history.nothingToCut": "No take to cut there",
    // AQU-1767 phase 2: the app-wide history — more kinds of step, the panel.
    "editor.history.stepRemoveRow": "Remove row",
    "editor.history.stepAddRow": "Add row",
    "editor.history.stepRetimeRow": "Change row timing",
    // AQU-2503 (browser pass, Nov 10): the menu's own words.
    "editor.history.stepHideRow": "Hide cell",
    "editor.history.stepShowRow": "Show cell",
    "editor.history.stepEditText": "Edit translation",
    // -- COMEANDSEE slice 1: Pull linked text on a Dub file (board 80) --
    "editor.dub.pullLinked": "Pull linked text",
    "editor.dub.pullIntoEmpty": "Pull linked text into empty lines…",
    "editor.dub.pullTitle": "Pull linked text into {name}",
    "editor.dub.pullLead": "Fills empty lines with the {language} of the lines of {file} they are paired with.",
    "editor.dub.pullLeadNoLanguage": "Fills empty lines with the translation of the lines of {file} they are paired with.",
    "editor.dub.pullFills": plural({ one: "empty line will be filled", other: "empty lines will be filled" }),
    "editor.dub.pullKept": plural({ one: "has your text and stays as it is", other: "have your text and stay as they are" }),
    "editor.dub.pullNoLink": plural({ one: "is paired with nothing and stays empty", other: "are paired with nothing and stay empty" }),
    "editor.dub.pullNotTranslated": plural({
      one: "is paired with lines not translated yet and stays empty",
      other: "are paired with lines not translated yet and stay empty",
    }),
    "editor.dub.pullUndoNote": "Undo takes the whole pull back in one step.",
    "editor.dub.pullGo": plural({ one: "Fill {count} line", other: "Fill {count} lines" }),
    "editor.dub.pullNothing": "There are no empty lines to fill.",
    "editor.dub.pullReading": "Reading {file}…",
    "editor.dub.pullOffline": "{file} couldn't be read. Connect to pull linked text.",
    "editor.dub.pullNotLinedUp": "No line is paired with {file} yet. Link with {file} first.",
    "editor.dub.pulledMark": "pulled from {name}",
    "editor.dub.pullStep": "Pull linked text",
    "editor.dub.pullDone": plural({ one: "Filled {count} line from {name}.", other: "Filled {count} lines from {name}." }),
    "editor.dub.pullFailed": "Couldn't pull the linked text.",
    // Question 276 (Sam, Dec 10): a file's own Delivers, over its language's.
    "editor.fileDelivers.step": "Change what this file delivers",
    "editor.fileDelivers.failed": "Couldn't save what this file delivers.",
    // COMEANDSEE slice 2 (board 77 C): a Dub's own Delivers.
    // COMEANDSEE slice 2 (board 79 A/B): line up a Dub with its Subtitles file.
    "editor.dub.lineUpMenu": "Link with a reference file…",
    "editor.dub.lineUpTitle": "Link with a reference file",
    "editor.dub.lineUpSameFilm": plural({ one: "{count} line · same film", other: "{count} lines · same film" }),
    "editor.dub.lineUpSameFilmLength": plural({ one: "{count} line · same film, {length}", other: "{count} lines · same film, {length}" }),
    "editor.dub.lineUpOtherFile": plural({ one: "{count} line", other: "{count} lines" }),
    "editor.dub.lineUpInfo": "Pairs each line of this file with the other file's lines it covers, by time.",
    "editor.dub.lineUpInfoLabel": "About linking",
    "editor.dub.lineUpInfoMore": "A line can cover several of the other file's lines (joined), one of them can cover several lines here (split), and a line with nothing under it stays unpaired. The other file becomes a reference of this one if it isn't already. Neither file's times move, except to correct this file when it runs at another frame speed than the other (one Undo step).",
    "editor.dub.lineUpGo": "Link",
    "editor.dub.changedMark": "{file} changed",
    "editor.dub.pullAgain": "Pull again",
    "editor.dub.pullAgainTitle": "Pull again into line {line}?",
    "editor.dub.pullAgainLead": "Line {line} has your own text. Pulling would replace it.",
    "editor.dub.pullAgainYours": "Yours",
    "editor.dub.pullAgainTheirs": "Now in {file}",
    "editor.dub.pullAgainKeep": "Keep mine",
    "editor.dub.pullAgainLineChanged": "The line changed while this was open. Nothing was replaced.",
    "editor.history.stepValidate": "Validate Text",
    "editor.history.stepUnvalidate": "Remove your text validation",
    "editor.history.stepValidateMany": plural({
      one: "Validate text on {count} line",
      other: "Validate text on {count} lines",
    }),
    "editor.history.stepUnvalidateMany": plural({
      one: "Remove your text validation from {count} line",
      other: "Remove your text validation from {count} lines",
    }),
    "editor.history.stepValidateAudio": "Validate Audio",
    "editor.history.stepUnvalidateAudio": "Remove your audio validation",
    "editor.history.stepValidateAudioMany": plural({
      one: "Validate {count} recording",
      other: "Validate {count} recordings",
    }),
    "editor.history.stepUnvalidateAudioMany": plural({
      one: "Remove your validation from {count} recording",
      other: "Remove your validation from {count} recordings",
    }),
    "editor.history.stepChooseTake": "Choose take",
    "editor.history.stepDeleteTake": "Delete take",
    "editor.history.stepDeleteAudioMany": plural({
      one: "Delete audio from {count} cell",
      other: "Delete audio from {count} cells",
    }),
    "editor.history.stepRenameTake": "Rename take",
    "editor.history.stepCellLabel": "Change cell label",
    "editor.history.stepAddTrack": "Add track",
    "editor.history.stepAddFolder": "Make folder",
    "editor.history.stepRenameTrack": "Rename track",
    "editor.history.stepTrackColour": plural({
      one: "Change {count} track color",
      other: "Change {count} track colors",
    }),
    "editor.history.stepMoveTrack": plural({
      one: "Move {count} track",
      other: "Move {count} tracks",
    }),
    "editor.history.stepTrackMadeLayer": plural({
      one: "Make {count} track a layer",
      other: "Make {count} tracks layers",
    }),
    "editor.history.stepTrackSetsLengths": plural({
      one: "Make {count} track set line lengths",
      other: "Make {count} tracks set line lengths",
    }),
    "editor.history.stepDeleteTrack": "Delete track",
    "editor.history.stepSettings": plural({
      one: "Change {count} project setting",
      other: "Change {count} project settings",
    }),
    "editor.history.skippedUnavailable": "Skipped “{step}”: it can't be undone anymore",
    "editor.history.blockedElsewhere": "Open “{file}” to undo “{step}”",
    "editor.history.blockedElsewhereNoName": "Open the file it was made in to undo “{step}”",
    "editor.history.undonePartly": plural({
      one: "Undid “{step}” — {count} part was changed since and was left alone",
      other: "Undid “{step}” — {count} parts were changed since and were left alone",
    }),
    "editor.history.redonePartly": plural({
      one: "Redid “{step}” — {count} part was changed since and was left alone",
      other: "Redid “{step}” — {count} parts were changed since and were left alone",
    }),
    "editor.history.panelTitle": "History",
    // Not "Edit history": that is the name of each line's own history drawer
    // (editor.history.title), and two buttons may not share one name.
    "editor.history.panelAria": "Undo history",
    "editor.history.undoSection": "Can undo",
    "editor.history.redoSection": "Can redo",
    "editor.history.skippedSection": "Not undone or redone",
    "editor.history.empty": "Nothing to undo yet. Your edits will appear here.",
    "editor.history.emptyAllUndone": "Everything here is undone. Redo puts steps back.",
    "editor.history.notRedone": "Redo of “{step}”",
    "editor.history.undoThis": "Undo",
    "editor.history.undoToHere": "Undo to here",
    "editor.history.reasonChanged": "Someone changed it afterwards, so it was left as they made it.",
    "editor.history.reasonGone": "What it changed no longer exists.",
    "editor.history.reasonUnavailable": "This step can't be undone anymore.",
    "editor.history.reasonFailed": "It couldn't be saved. Try again.",
    // Decision 11 (2026-10-20): one history per person and project, on every device.
    "editor.history.reasonApproved": "{name} validated the audio afterwards, so it was left as it is.",
    "editor.history.reasonNotAllowed": "You can no longer make this change, so it was left as it is.",
    "editor.history.reasonLinesChanged": "These lines have changed since you made them, so Undo left them as they are.",
    "editor.history.reasonOtherDevice": "It changed a setting kept only on the device it was made on, so it can only be undone there.",
    "editor.history.blockedLanguage": "Open {language} to undo “{step}”",
    "editor.history.blockedOffline": "“{step}” can't be undone or redone while offline. It's kept for when you're back online.",
    "editor.history.movedUndo": "“{step}” was already undone on another of your devices, so nothing changed here",
    "editor.history.movedRedo": "“{step}” was already redone on another of your devices, so nothing changed here",
    "editor.history.skippedApproved": "Skipped “{step}”: {name} validated the audio since",
    "editor.history.skippedNotAllowed": "Skipped “{step}”: you can no longer make that change",
    "editor.history.skippedLinesChanged": "Skipped “{step}”: these lines have changed since you made them, so Undo left them as they are",
    "editor.history.skippedOtherDevice": "“{step}” was made on another device and can only be undone there",
    "editor.history.stepPlace": "{file} · {language}",
    "editor.history.stepRecordTake": "Record take",
    "editor.history.stepUploadTake": "Upload recording",
    "editor.history.stepGenerateVoice": "Generate a voice",
    "editor.history.stepChangeVoice": "Change the voice",
    "editor.history.stepRemoveNoise": "Remove noise",
    "editor.history.stepStationVersion": "Save a new version",
    "editor.history.stepStationSaveOver": "Save over a take",
    "editor.history.stepTakeLevel": "Change volume or fades",
    "editor.history.stepEvenOut": plural({
      one: "Even out loudness · {count} take",
      other: "Even out loudness · {count} takes",
    }),
    "editor.history.stepClearEvenOut": plural({
      one: "Clear even out · {count} take",
      other: "Clear even out · {count} takes",
    }),
    "editor.history.stepTrackVolume": "Change track volume",
    // — AQU-2664: the track header's M | S, fader and ≈ (board 74) ————————
    "editor.mix.group": "Mute and solo",
    "editor.mix.muteLetter": "M",
    "editor.mix.soloLetter": "S",
    "editor.mix.mute": "Mute {name}",
    "editor.mix.solo": "Solo {name}",
    "editor.mix.muteTitle": "Mute",
    "editor.mix.soloTitle": "Solo",
    "editor.mix.fader": "Volume of {name}",
    "editor.mix.faderTitle": "Volume · double-click to type · Option-click for 0 dB",
    "editor.mix.faderLocked": "Your role can't change a track's volume",
    "editor.mix.evenOff": "Even out loudness…",
    "editor.mix.evenFull": "Evened out · click to change",
    // — AQU-2664: the Even out window (board 71) and its toasts (board 73) ——
    "editor.evenOut.menuItem": "Even out loudness…",
    "editor.evenOut.menuItemTracks": "Even out loudness ({count} tracks)…",
    "editor.evenOut.title": "Even out loudness",
    "editor.evenOut.description": "Sets every take to the same loudness. The recordings don’t change.",
    "editor.evenOut.scope": "Which takes",
    "editor.evenOut.wholeFile": "The whole file",
    "editor.evenOut.selectedTracks": "{count} selected tracks",
    "editor.evenOut.trackCount": plural({ one: "{count} track", other: "{count} tracks" }),
    "editor.evenOut.takeCount": plural({ one: "{count} take", other: "{count} takes" }),
    "editor.evenOut.targetLead": "Every take plays at",
    "editor.evenOut.targetValue": "{lufs} LUFS",
    "editor.evenOut.targetInfoLabel": "About this loudness",
    "editor.evenOut.targetInfo":
      "The usual loudness for speech on phones, podcasts and the web. Each take is measured once, and the app plays it at this loudness. A quiet take is raised at most 12 dB; one that would distort is raised as far as it cleanly goes. Evening out comes first; your own volumes (the take’s, the track’s) work on top of it and are never changed by it.",
    "editor.evenOut.clear": "Clear {count}",
    "editor.evenOut.run": plural({ one: "Even out {count} take", other: "Even out {count} takes" }),
    "editor.evenOut.measuring": plural({ one: "Measuring {done} of {count} take…", other: "Measuring {done} of {count} takes…" }),
    "editor.evenOut.skipped": plural({
      one: "{count} take couldn’t be measured on this device and was skipped. It plays at its own volume.",
      other: "{count} takes couldn’t be measured on this device and were skipped. They play at their own volume.",
    }),
    // AQU-2835: takes whose download stalled or dropped (a slow hotspot).
    "editor.evenOut.tooSlow": plural({
      one: "{count} take couldn’t be measured: the connection is too slow. It plays at its own volume. Try again on a better connection.",
      other: "{count} takes couldn’t be measured: the connection is too slow. They play at their own volume. Try again on a better connection.",
    }),
    "editor.evenOut.notAllowed": "You can’t even out takes in this project.",
    "editor.evenOut.waiting": "Another Even out is still running. This one starts when it ends.",
    "editor.evenOut.failed": "Couldn’t even out the takes. Try again.",
    "editor.evenOut.doneToast": plural({
      one: "Evened out {count} take to {lufs} LUFS.",
      other: "Evened out {count} takes to {lufs} LUFS.",
    }),
    "editor.evenOut.heldToast": plural({
      one: "{count} take was too quiet to bring all the way up, so it may need recording again.",
      other: "{count} takes were too quiet to bring all the way up, so they may need recording again.",
    }),
    "editor.evenOut.shortNote": "Some takes were too quiet to bring all the way up, so they may need recording again.",
    "editor.evenOut.clearedTake": "{take} on {line} is no longer evened. Your volume ({volume}) is kept.",
    "editor.evenOut.clearedTrack": plural({
      one: "{track}: {count} take no longer evened. Its own volume and the track’s are kept.",
      other: "{track}: {count} takes no longer evened. Their own volumes and the track’s are kept.",
    }),
    "editor.evenOut.clearedTracks": plural({
      one: "{count} take no longer evened. Its own volume and the tracks’ are kept.",
      other: "{count} takes no longer evened. Their own volumes and the tracks’ are kept.",
    }),
    "editor.evenOut.clearedFile": plural({
      one: "{count} take no longer evened. Every volume you set is kept.",
      other: "{count} takes no longer evened. Every volume you set is kept.",
    }),
    "editor.evenOut.undo": "Undo",
    // — AQU-2664: how a take shows it (board 72) ———————————————————————
    "editor.evenOut.clipEvened": "Evened out",
    "editor.station.evened": "Evened {db}",
    "editor.station.tooQuiet": "Too quiet to bring all the way up, so it may need recording again.",
    "editor.station.tooQuietWhyLabel": "Why it wasn’t brought all the way up",
    "editor.station.tooQuietWhy": "Even out raises a take by at most 12 dB, and never so far that it would distort, so a very quiet recording doesn’t bring its background hiss up with it. This take is still {db} quieter than the others.",
    "editor.station.notEvened": "Not evened",
    "editor.station.yourVolume": "your volume {db}",
    "editor.station.evenAgain": "Even out again",
    "editor.station.helpEvenTerm": "Even out",
    "editor.station.helpEven": "Comes before your volume: the recording is evened first, then your volume and fades. Clear removes only the evening out.",
    "editor.history.stepTimingFollowsRecordings": "Switch to Follows recordings",
    "editor.history.stepTimingFollowsSource": "Switch to Follows source",
    "editor.history.stepRevertNoise": "Go back to the original recording",
    "editor.history.stepVoiceTogether": "Voice lines together",
    "editor.history.stepJoinTake": "Join into one recording",
    "editor.history.stepLinesFromRecording": "Make lines from a recording",
    "editor.history.stepImportRecording": "Import recording",
    "editor.history.stepLinkFilm": "Link film",
    "editor.history.stepUnlinkFilm": "Unlink film",
    "editor.history.stepLinkCue": "Pair two lines",
    "editor.history.stepUnlinkCue": "Unpair two lines",
    "editor.history.stepRepairCues": "Re-pair every line",
    "editor.history.stepCharacters": plural({
      one: "Change {count} character",
      other: "Change {count} characters",
    }),
    "editor.history.stepEditSource": "Edit the source text",
    "editor.history.stepChangeSetting": "Change: {setting}",
    "editor.history.stepUnknown": "A change made in a newer version of Aquilla",
    "editor.timeline.filmTrack": "Film",
    "editor.timeline.filmStripAria": "The film, {name}",
    "editor.timeline.filmHeld": "held {sec} s",
    // AQU-2837: on an iPhone or iPad the film plays at the device's volume,
    // so the film's row shows Mute alone, with an (i) that says why.
    "editor.timeline.filmVolumeMuteOnlyWhy": "Why there is no volume slider",
    "editor.timeline.filmVolumeMuteOnly": "This device plays the film at its own volume, so only Mute works here. Use the device's volume buttons to make it louder or quieter.",
    "editor.timeline.filmCut": "cut {sec} s",
    "editor.timeline.filmFolderPictureSub": "picture",
    "editor.timeline.filmFolderCuesSub": "cues",
    "editor.timeline.bluetoothPill": "Bluetooth",
    "editor.timeline.bluetoothPillInfo": "About playing through Bluetooth",
    "editor.timeline.outputLatencyNote":
      "Bluetooth audio arrives a moment after the app sends it. The playhead is adjusted for the delay it can measure, but a little is unmeasurable — trust your ears over the line for fine timing.",
    "editor.timeline.outputDeviceChangedToast": "Playback paused — the audio output changed.",
    // AQU-646 stage 2: the track colour palette. Each names a PAIR — the tone
    // recorded takes are drawn in, and the near neighbour generated voices get
    // — so the label is the family, not either exact hue.
    // Sam's own seven (2026-08-27), named as his spec names them.
    "editor.timeline.colorCyan": "Cyan",
    "editor.timeline.colorAzure": "Azure",
    "editor.timeline.colorViolet": "Violet",
    "editor.timeline.colorMagenta": "Magenta",
    "editor.timeline.colorAmber": "Amber",
    "editor.timeline.colorGreen": "Green",
    "editor.timeline.measureNote": plural({
      one: "{count} recording has no measured length — its chip is drawn at a guessed width.",
      other:
        "{count} recordings have no measured length — their chips are drawn at guessed widths.",
    }),
    "editor.timeline.measureNow": "Measure now",
    "editor.timeline.measureTooltip":
      "Download each recording, measure its real length, and fix the chips. Nothing else about the takes changes.",
    "editor.timeline.measureOfflineTooltip":
      "Measuring downloads each recording — connect to the internet first.",
    "editor.timeline.measureBusyTooltip": "Another batch is running — wait for it to finish.",
    "editor.timeline.measureDismiss": "Dismiss for now",

    // — Section-scoped transcription (AQU-928) ————————————————————
    "editor.timeline.transcribeSelectionCount": plural({
      one: "{count} section selected",
      other: "{count} sections selected",
    }),
    "editor.timeline.transcribeSelectionActionOne": "Transcribe section",
    "editor.timeline.transcribeSelectionActionMany": plural({
      one: "Transcribe {count} section",
      other: "Transcribe {count} sections",
    }),
    "editor.timeline.transcribeSelectionRecordings": plural({
      one: "{count} recording",
      other: "{count} recordings",
    }),
    "editor.timeline.transcribeSelectionClear": "Clear selection",
    "editor.timeline.transcribeSelectionHint":
      "Ctrl/⌘-click or Shift-click chips to select more sections.",
    "editor.timeline.transcribeSelectionSharedTooltip": plural({
      one: "Some of these sections share one recording, so this runs {count} transcription covering all of them.",
      other: "Some of these sections share one recording, so this runs {count} transcriptions covering all of them.",
    }),
    "editor.timeline.transcribeSelectionNoAudioTooltip":
      "None of the selected sections has audio to transcribe.",
    "editor.timeline.transcribeSelectionBusyTooltip":
      "Another audio batch is running — wait for it to finish.",

    // AQU-646: the video pane, the pairing overlay, and the small lane
    // affordances. Keyed 2026-08-20 — these surfaces were authored inline
    // while the dubbing workflow was being designed.
    // The media view's Text panel: its tab, and its name in the Panels menu.
    // (AQU-1119 named it, as a heading over the dialogue table.) It says
    // "Text" and not "Source text" because SOURCE and TARGET are the two
    // columns inside it — the panel holds both, and naming it after one of its
    // columns read as a mislabel. Deliberately not the track row's name:
    // `TRACK_KIND_LABELS` still calls those "Source text" / "Target text",
    // which is right, because a track IS one side.
    "editor.timeline.textPaneTitle": "Text",
    "editor.timeline.videoPaneLinked": "Linked film",
    "editor.timeline.videoPaneStart": "Click to start the picture",
    // AQU-2253 (review, Nov 13): in place of the line above when the film has
    // loaded nothing new for a minute; playback has been paused.
    "editor.timeline.videoPaneNotArriving": "The film isn't arriving. Check the connection, then press Play.",
    "editor.timeline.videoPanePicture": "picture",
    "editor.timeline.videoPaneBar": "bar",
    "editor.timeline.videoPaneErrorTitle": "This film could not be loaded",
    // Import map X-D-youtube-film-card: the reason under the title, in place of
    // the raw address. The YouTube ones follow the iframe player's error codes.
    "editor.timeline.videoPaneErrorYouTube":
      "YouTube didn't play this video here. Check that it plays on YouTube and that you're online, then retry.",
    "editor.timeline.videoPaneErrorYouTubeMissing":
      "YouTube says this video is private, removed, or doesn't exist.",
    "editor.timeline.videoPaneErrorYouTubeNoEmbed":
      "The video's owner doesn't let it play on other sites. They can allow it in YouTube Studio.",
    "editor.timeline.videoPaneErrorYouTubeBadLink": "This link doesn't point to a YouTube video.",
    "editor.timeline.videoPaneErrorUpload":
      "The film uploaded with this file didn't play. Check that you're online, then retry.",
    "editor.timeline.videoPaneErrorLink":
      "The film at {host} didn't play. Check that the link still works.",
    "editor.timeline.videoPaneOpenOnYouTube": "Open on YouTube",
    // No `videoPaneRetry` or `videoPaneChangeVideo` here: the pane's two
    // buttons reuse `common.retry` and `editor.timeline.changeVideo`. Minting a
    // second key for a word the catalog already carries gives a translator two
    // things to keep consistent for no gain — and rewording the English to dodge
    // the duplicate scan is the mistake this catalog already made once and
    // reverted (see no-duplicates.test.ts on commit 6b2977f5f).
    "editor.timeline.subtitlePosition": "Subtitle position",
    "editor.timeline.subtitleText": "Subtitle text",
    "editor.timeline.audioTrackSearchPlaceholder": "Search languages…",
    "editor.timeline.audioTrackSearchAria": "Search languages",
    "editor.timeline.audioTrackNoMatch": "No language by that name.",
    "editor.timeline.audioTrackFilmAudio": "Film audio",
    // AQU-1565 follow-up: which sound plays under a YouTube picture.
    "editor.timeline.soundSourceTrigger": "Sound: {source}",
    // Sam, Oct 5: the trigger is a text pill naming the choice, not a speaker
    // icon (which read as mute/unmute), and the menu says what it chooses.
    "editor.timeline.soundSourcePillVideo": "Sound: Film",
    "editor.timeline.soundSourcePillRecording": "Sound: Recording",
    "editor.timeline.soundSourceHeading": "Playback sound",
    "editor.timeline.soundSourceVideo": "The film's own sound",
    // Sam's D3 (2026-10-05): the empty Source text lane of a linked video.
    "editor.timeline.noCaptionsYet": "No captions yet",
    "editor.timeline.soundSourceRecording": "Uploaded recording ({name})",
    "editor.timeline.soundSourceRecordingUnnamed": "Uploaded recording",
    "editor.timeline.pairingFromThis": "Pairing from this one — click a line on the other row",
    "editor.timeline.pairedClickToUnpair": "Paired · click to unpair",
    "editor.timeline.clickToPair": "Click to pair with the selected chip",
    "editor.timeline.noSpeechHere": "No speech here · {seconds} s",
    "editor.timeline.takeLoading": "Loading this clip's audio…",
    "editor.timeline.takeSaving": "Saving — kept safe on this device until it syncs",
    "editor.timeline.recordOverStretch": "Record over this stretch",
    "editor.timeline.removeThisLine": "Remove this line",
    "editor.timeline.addLineHere": "Add a line here",

    // The link-video dialog and the chip strip's field labels.
    "editor.timeline.linkVideoTitleChange": "Change the linked film",
    "editor.timeline.linkVideoTitleNew": "Link a film",
    // D#17 (import map, Nov 2): one short line, the rest behind a click (i).
    // The film's sound: a linked film plays with its own sound; with an
    // uploaded recording beside it, that recording is what plays and the film
    // is muted, in both timings (MediaVideoPane, `recordingDrivesPlayback`),
    // except that a YouTube film keeps its own sound until the recording is
    // picked from its Sound menu.
    // AQU-2253 (browser pass, Nov 9): the last sentence said that following the
    // recordings the film plays with its own sound. Since the review's film
    // fix 1 that is wrong beside an uploaded recording, which plays there too.
    "editor.timeline.linkVideoLead": "Paste the address of the film this file was dubbed from.",
    "editor.timeline.linkVideoMoreLabel": "About linking a film",
    "editor.timeline.linkVideoMore":
      "It plays beside the text, in step with the timeline, with its own sound. A YouTube link or " +
      "a direct link to a video file both work. When the file also has an uploaded recording of its " +
      "source, you hear that recording and the film is muted, whether the file follows its source " +
      "or its recordings; a film on YouTube keeps its own sound until you pick the recording from " +
      "its Sound menu.",
    // D#13: not the empty-file card's placeholder, which takes a different link.
    "editor.timeline.linkVideoPlaceholder": "A YouTube link, or a link to a video file",
    "editor.timeline.linkVideoAddressLabel": "Film address",
    "editor.timeline.linkVideoInvalid":
      "That doesn't look like a web address. It should start with http:// or https://.",
    "editor.timeline.linkVideoClear": "Clear film",
    // Import map D#14: an imported film is shown by its name, never by its
    // internal upload address.
    "editor.timeline.linkVideoImported":
      "This file's film is {name}, imported with it. To use a linked film instead, enter its address.",
    "editor.timeline.linkVideoImportedClear":
      "Clearing the film takes away its picture only. Its sound stays as the file's Source audio.",
    "editor.timeline.chipHeadingSubtitle": "Subtitle",
    "editor.timeline.chipSpeaker": "Speaker",
    "editor.timeline.chipCamera": "Camera",

    // The toolbar, the gutter and the Sources/Check menu state badges.
    "editor.timeline.sortableTrackRole": "sortable track",
    "editor.timeline.gutterReorderAria":
      "Timeline tracks — drag a name, or press Alt with the arrow keys, to reorder",
    // AQU-646 stage 2: folders in the track gutter. (Stage 4b retired the
    // "N tracks" sublabel — a slim folder heading has no room for a second
    // line, and the summary band says what is inside better.) Since the media
    // redesign's layout this is a checkbox in the timeline's settings: the
    // track names shown in full, or narrowed to their icons.
    "editor.timeline.gutterExpandAria": "Show the track names",
    // Media redesign, layout (canvas board 23, "Lean chrome: your mix"): the
    // media view's panels — the timeline, the Film and the Text — their 24 px
    // strips with Full screen, Fold and ⋯, the one 40 px top bar, its status
    // ring, and the Panels menu that brings back whatever is folded.
    // AQU-2327: the Station, the media view's audio editing panel.
    "editor.station.title": "Station",
    "editor.station.editIn": "Edit in the Station",
    "editor.station.empty": "Pick a recording on the timeline, or choose Edit in the Station from a take’s ⋯ menu.",
    "editor.station.loading": "Loading the recording…",
    "editor.station.loadFailed": "This recording couldn’t be loaded.",
    // AQU-2835: the Station opens recordings up to 10 minutes long, and only
    // what this device can hold in memory (a phone or an iPad holds less).
    // AQU-2835: transcription refuses a recording (often a film's sound) too
    // long to decode whole in this device's memory. MP3s are read in parts.
    "editor.transcribe.tooLongForDevice": "This recording is too long to transcribe on this device.",
    // AQU-2835: Join refuses pieces whose recording is too long to decode in
    // this device's memory (a phone or an iPad holds less).
    "editor.join.tooLong": "These recordings are too long to join on this device.",
    "editor.station.tooLongToOpen": "This recording is too long to open in the Station on this device. Open it on a computer.",
    "editor.station.tooLongToInsert": "That recording is too long to insert on this device. Insert it on a computer.",
    "editor.station.gone": "This recording is no longer here.",
    "editor.station.nameOnLine": "{take} · {line}",
    "editor.station.lineNumber": "line {n}",
    "editor.station.placedOn": "Placed on {line}",
    "editor.station.placedOnTwo": "Placed on {a} and {b} · open on {open}",
    "editor.station.waiting": "Waiting",
    "editor.station.waitingCount": "Waiting · {done} of {need}",
    "editor.station.approved": "Validated",
    "editor.station.version": "Version {n}",
    "editor.station.approve": "Validate",
    "editor.station.approveAuto": "Validate it yourself",
    "editor.station.approvedAuto": "Validated automatically",
    "editor.station.approveTip": "Validate the clip on {line} (A)",
    "editor.station.approveTakeTip": "Validate the take (A)",
    "editor.station.undoTip": "Undo your last change to this recording",
    "editor.station.nothingToUndo": "Nothing to undo",
    "editor.station.laneTip": "Drag across the recording to select a part; click to place the cursor",
    "editor.station.controlsInfo": "How the Station's controls work",
    "editor.station.helpSelectTerm": "Select",
    "editor.station.helpSelect": "Drag across the waveform to select a part. Click to place the cursor.",
    "editor.station.helpTrimTerm": "Trim",
    "editor.station.helpTrim": "Drag Start or End, or the waveform's edge. To type a time, click Start or End under the waveform.",
    "editor.station.helpEditTerm": "Edit",
    "editor.station.helpEdit": "With a part selected, Keep this trims to it and Delete this cuts it out. Insert audio here adds another recording, a file or a new recording at the cursor.",
    "editor.station.helpVolumeTerm": "Volume",
    "editor.station.helpVolume": "Click the line to add a point; drag a point to change the volume there. Select a point and press ⌫ to remove it. To bend the line between two points, hold {mod} (or turn on Curve) and drag it: up or down for a bow, sideways for an S.",
    "editor.station.helpFadesTerm": "Fades",
    "editor.station.helpFades": "Drag the round knob at a top corner inward to fade in or out. Click it to turn the fade on or off.",
    "editor.station.helpSaveTerm": "Saving",
    "editor.station.helpSave": "Cuts and inserts wait until you save. Save saves over the take, and Undo brings the old sound back. Save's ▾ saves a new version instead and keeps the original.",
    "editor.station.helpKeysTerm": "Keys",
    "editor.station.helpKeys": "Space plays, K keeps, ⌫ deletes, I inserts, A validates, L loops, + and − zoom, 0 shows the whole take, {mod}Z undoes, {mod}S saves. After Record now, Enter keeps the new recording.",
    "editor.station.startFlag": "Start {time}",
    "editor.station.endFlag": "End {time}",
    "editor.station.dragStart": "Drag to trim the start",
    "editor.station.dragEnd": "Drag to trim the end",
    "editor.station.insertFlag": "Insert {time}",
    "editor.station.keepThis": "Keep this",
    "editor.station.keepTip": "Keep only this part (K)",
    "editor.station.deleteThis": "Delete this",
    "editor.station.deleteTip": "Delete this part (⌫)",
    "editor.station.insertHere": "Insert audio here",
    "editor.station.insertTip": "Insert audio here (I)",
    "editor.station.selRange": "{a}–{b} · {len}",
    "editor.station.selAt": "at {time}",
    "editor.station.play": "Play (Space)",
    "editor.station.playSelection": "Play the selection (Space)",
    "editor.station.pause": "Pause (Space)",
    "editor.station.speedTip": "Playback speed",
    "editor.station.timeOf": "{at} / {len}",
    "editor.station.start": "Start",
    "editor.station.end": "End",
    "editor.station.typeStartTip": "Click to type the start time, to 0.01 s",
    "editor.station.typeEndTip": "Click to type the end time, to 0.01 s",
    "editor.station.typeHelp": "Type a time to 0.01 s · Enter sets it · Esc cancels",
    "editor.station.typeStartTipMs": "Click to type the start time, to 0.001 s",
    "editor.station.typeEndTipMs": "Click to type the end time, to 0.001 s",
    "editor.station.typeHelpMs": "Type a time to 0.001 s · Enter sets it · Esc cancels",
    "editor.station.timeAtSample": "{time} · sample {n}",
    "editor.station.set": "Set",
    "editor.station.badTime": "Type a time like 0:01.25 or 1.25.",
    "editor.station.zoomIn": "Zoom in (=)",
    "editor.station.zoomOut": "Zoom out (−)",
    "editor.station.scroll": "Scroll the waveform",
    "editor.station.overviewTip": "The whole take. Drag the box to move.",
    "editor.station.zoomSlider": "Zoom",
    "editor.station.zoomSliderTip": "Zoom: pinch, or {mod} + scroll over the waveform",
    "editor.station.zoomSamples": "{n} samples",
    "editor.station.zoomMs": "{n} ms",
    "editor.station.zoomSec": "{n} s",
    "editor.station.zoomFit": "Fit",
    "editor.station.zoomFitTip": "Show the whole take (0)",
    "editor.station.snap": "Snap",
    "editor.station.snapOff": "off",
    "editor.station.snapOffTip": "Zoomed this far in, a dragged point lands exactly where you drop it.",
    "editor.station.hintCalm": "Drag across the waveform to select a part. Drag its edges to trim. Space plays.",
    "editor.station.history": "History",
    "editor.station.hideHistory": "Hide the history",
    "editor.station.historyNothing": "Nothing yet",
    "editor.station.historyTitle": "History",
    "editor.station.historyFootnote": "Trims, fades and volume are kept on the clip and never change the recording.",
    "editor.station.historyFailed": "The history couldn’t be loaded.",
    "editor.station.historyWho": "{row} · {who}, {when}",
    "editor.station.hRecorded": "Recorded",
    "editor.station.hVersionSaved": "Version {n} saved",
    "editor.station.hVersionSavedWith": "Version {n} saved: {what} · used on {lines}",
    "editor.station.hSavedOver": "Saved over",
    "editor.station.hSavedOverWith": "Saved over: {what} · used on {lines}",
    "editor.station.hTrimmed": "Trimmed: Start {a}, End {b}",
    "editor.station.hApproved": "Validated",
    "editor.station.hUnapproved": "Validation withdrawn",
    "editor.station.hRenamed": "Renamed to “{name}”",
    "editor.station.hMoved": "Moved on the timeline",
    "editor.station.hSplit": "Split at {time}",
    "editor.station.hChosen": "Chosen to play",
    "editor.station.hDeleted": "Deleted",
    "editor.station.placedOnMany": plural(
      {
        one: "Placed on {count} line · open on {open}",
        other: "Placed on {count} lines · open on {open}",
      },
      "count",
    ),
    "editor.station.historyEntries": plural(
      {
        one: "{count} entry",
        other: "{count} entries",
      },
      "count",
    ),
    "editor.station.insertedMark": "Inserted: {label}",
    "editor.station.joinMark": "A part was deleted here",
    "editor.station.loop": "Loop",
    "editor.station.loopTip": "Play the selection over and over (L)",
    "editor.station.curve": "Curve",
    "editor.station.curveTip": "Curve tool: drag the volume line between two points up or down to bow it, or sideways for an S. Double-click it to make it straight again. Hold {mod} to use it for a moment.",
    "editor.station.curveLineTip": "Drag up or down to bow, sideways for an S. Double-click: straight again.",
    "editor.station.removeNoise": "Remove noise…",
    "editor.station.changeVoice": "Change the voice…",
    "editor.station.makesVersion": "Makes a new version",
    "editor.station.hDraftDeleted": "{n}. Deleted {len} at {time} · not saved yet",
    "editor.station.hDraftInserted": "{n}. Inserted {label} ({len}) at {time} · not saved yet",
    "editor.station.hint": "Drag across the waveform to select a part; click to place the cursor. Drag Start or End to trim. Space plays; K keeps, ⌫ deletes, I inserts, A validates, {mod}Z undoes. Hold {hold} to curve the volume line.",
    "editor.station.fromLibrary": "From the library",
    "editor.station.libraryEmpty": "No other recordings in this file yet.",
    "editor.station.fromFile": "From a file…",
    "editor.station.recordNow": "Record now",
    "editor.station.recordLater": "Recording straight into an insert is coming soon.",
    "editor.station.recordFlagIn": "Recording in {n}",
    "editor.station.recordFlagReady": "Get ready",
    "editor.station.recordFlag": "Recording at {time}",
    "editor.station.recordingFor": "Recording · {len}",
    "editor.station.recordStop": "Stop",
    "editor.station.newRecording": "New recording",
    "editor.station.keepRecording": "Keep",
    "editor.station.recordAgain": "Record again",
    "editor.station.micDenied": "The microphone is blocked for this site. Allow it in the browser's site settings, then choose Record now again.",
    "editor.station.recordFailed": "The recording couldn't be made: {message}",
    "editor.station.kindDeleted": "a part deleted",
    "editor.station.kindInserted": "audio inserted",
    "editor.station.kindNoise": "noise removed",
    "editor.station.notSaved": "Not saved: {what}",
    "editor.station.discard": "Discard changes",
    "editor.station.discarded": "Unsaved changes discarded.",
    "editor.station.discardUndo": "Undo",
    "editor.station.applyTo": "Where to use the new version",
    "editor.station.clipOnly": "For this clip only",
    "editor.station.everywhere": "Everywhere",
    "editor.station.placesCount": plural(
      {
        one: "{count} place",
        other: "{count} places",
      },
      "count",
    ),
    "editor.station.save": "Save",
    "editor.station.saveTip": "Save over this take. Undo brings the old sound back ({keys})",
    "editor.station.saveMenu": "More ways to save",
    "editor.station.saveOver": "Save over this take",
    "editor.station.saveNew": "Save as new version",
    "editor.station.savedOver": "Saved over {take} on {lines}. Its history is kept, and Undo brings the old sound back.",
    "editor.station.saving": "Saving…",
    "editor.station.saved": "Saved as version {n}, used on {line}. The original recording is kept.",
    "editor.station.savedEverywhere": "Saved as version {n}, used everywhere ({lines}). The original recording is kept.",
    "editor.station.saveFailed": "The new version couldn’t be saved: {message}",
    // AQU-2836: Save failed or was cancelled; the edits (the draft) are untouched.
    "editor.station.notSavedKept": "Not saved, your edits are kept.",
    "editor.station.notSavedConnection": "Not saved, your edits are kept. The connection is too slow or gone: save again when it's back.",
    "editor.station.notSavedReason": "Not saved, your edits are kept. {message}",
    "editor.station.notAudio": "“{name}” isn’t an audio file the browser can read.",
    "editor.station.insertLost": "Not saved: audio you inserted is no longer on this device, so it would be saved as silence. Select the silent stretch and delete it: that clears it and keeps your later edits.",
    "editor.station.insertFailed": "Not saved: audio you inserted couldn't be loaded, so it would be saved as silence. Try again, or select the silent stretch and delete it: that clears it and keeps your later edits.",
    "editor.station.insertRetry": "Try again",
    "editor.station.insertLoading": "Not saved yet: the audio you inserted is still loading. Try Save again in a moment.",
    "editor.station.keptForLater": "Your changes to {name} are kept until you save or undo them.",
    "editor.station.undoUnsaved": "Undo the last unsaved change",
    "editor.station.undoWhileRecording": "Stop the recording first",
    "editor.station.versionsWhileRecording": "Stop the recording first",
    "editor.station.undoAfterCut": "This take was cut on the timeline since your last change here: press {mod}Z to undo the cut first.",
    "editor.station.undoAfterMove": "This take was moved on the timeline since your last change here: press {mod}Z to take the move back first.",
    "editor.station.fileLabel": "the file “{name}”",
    "editor.station.fadeIn": "Fade in",
    "editor.station.fadeOut": "Fade out",
    "editor.station.fadeInLen": "Fade in {len} s",
    "editor.station.fadeOutLen": "Fade out {len} s",
    "editor.station.fadeTip": "{fade}: drag the corner inward, or click",
    "editor.station.volumeDragTip": "Click to add a point. Drag to change the volume.",
    "editor.station.volumePoint": "Volume point {n}: {db}",
    "editor.station.volumePointTip": "Drag to move it. Double-click to type its level. ⌫ removes it.",
    "editor.station.deletePoint": "Delete point",
    "editor.station.removeAllPoints": "Remove all points",
    "editor.station.lineQuieter": "Whole line quieter",
    "editor.station.lineQuieterTip": "Every point 3 dB quieter",
    "editor.station.lineLouder": "Whole line louder",
    "editor.station.lineLouderTip": "Every point 3 dB louder",
    "editor.station.yourVolumeLine": "your volume line",
    "editor.station.sampleAt": "Sample {n}",
    "editor.station.pointsAfterSave": "Save or discard your cuts and inserts to change the volume points",
    "editor.station.quieter": "Quieter",
    "editor.station.quieterTip": "Drag the line down, or click: 3 dB quieter",
    "editor.station.louder": "Louder",
    "editor.station.louderTip": "Drag the line up, or click: 3 dB louder",
    "editor.station.hLevel": "Volume {db} · fades {fin} in, {fout} out",
    "editor.station.noiseRunning": "Removing noise… it takes about as long as the recording plays.",
    "editor.station.noiseDone": "Noise removed: saved as version {n}, used on {line}. The original recording is kept.",
    "editor.station.voiceStarted": "Changing the voice. The new version appears on the line when it’s ready.",
    "editor.station.voiceUnavailable": "This line’s voice can’t be changed here.",
    "editor.station.recordedInsert": "a recording made here",
    "editor.station.tooLong": "Too long to cut or insert here yet; trims, volume and fades work.",
    "editor.station.takeVersion": "{take} · version {n}",
    "editor.station.sourceReadOnly": "This is the source recording, so it can’t be edited here.",
    "editor.station.sourceName": "Source recording",
    "editor.station.moreTip": "More: remove noise, change the voice, history",
    "editor.station.hintListen": "Drag across the waveform to select a part. Space plays.",
    "editor.dock.film": "Film",
    "editor.dock.bottomLeft": "Bottom left",
    "editor.dock.bottomRight": "Bottom right",
    "editor.dock.fullScreenTip": "Full screen: hide everything else ({keys})",
    "editor.dock.restoreTip": "Restore the other panels ({keys})",
    "editor.dock.restore": "Restore the other panels",
    "editor.dock.restoreShort": "Restore",
    "editor.dock.foldAreaTip": "Hide this area ({keys}). Nothing is left behind; the Panels button brings it back.",
    "editor.dock.foldTimelineTip": "Hide timeline ({keys}). Nothing is left behind; the Panels button brings it back.",
    "editor.dock.foldTimeline": "Hide timeline",
    "editor.dock.moreTip": "Move this panel, or more",
    "editor.dock.timelineMoreTip": "Timeline settings",
    // Sentence case mid-sentence (Sam, Oct 27): "Move to bottom left".
    "editor.dock.menuHeadingBottomLeft": "{panel} · in bottom left",
    "editor.dock.menuHeadingBottomRight": "{panel} · in bottom right",
    "editor.dock.moveToBottomLeft": "Move to bottom left",
    "editor.dock.moveToBottomRight": "Move to bottom right",
    "editor.dock.dragNote": "You can also drag the tab to another area, or double-click it for full screen.",
    "editor.dock.tabTip": "{panel} · {keys} · click to show · double-click for full screen",
    "editor.dock.tracks": "Tracks",
    "editor.dock.zoom": "Zoom",
    "editor.dock.rowHeight": "Row height",
    "editor.dock.timing": "Timing",
    "editor.dock.panels": "Panels",
    "editor.dock.panelsTip": "Panels · {keys}",
    "editor.dock.whereTimeline": "Across the top",
    "editor.dock.stateFolded": "hidden",
    "editor.dock.stateBehind": "a tab behind {panel}",
    "editor.dock.stateFull": "full screen",
    "editor.dock.fullNote": "Full screen hid {folded}. Restoring shows just those.",
    "editor.dock.fullOn": "Full screen is on",
    "editor.dock.stillFolded": "Some still hidden",
    "editor.dock.fullInfoAria": "About full screen",
    "editor.dock.foldedTimeline": "the timeline",
    "editor.dock.foldedBottomLeft": "the bottom left",
    "editor.dock.foldedBottomRight": "the bottom right",
    "editor.dock.foldedLeftPanel": "the left panel (down to its icons)",
    "editor.dock.resetLayout": "Reset layout",
    "editor.dock.resetInfoAria": "About your layout",
    "editor.dock.rememberedNote": "Remembered for you, for this file. Your teammates keep their own arrangement of {file}.",
    "editor.dock.startDub":
      "Reset layout returns to the starting layout for a file with a film: the timeline a little under half the height, and the film about a third of the width beside the text.",
    "editor.dock.startSubtitles":
      "Reset layout returns to the starting layout for a file with a film: the timeline a little under half the height, and the film about a third of the width beside the text.",
    "editor.dock.startScripture":
      "Reset layout returns to the starting layout for a scripture book: the timeline tall above the text.",
    "editor.dock.startPlain":
      "Reset layout returns to the starting layout: the timeline above the film and the text, at their usual sizes.",
    "editor.dock.keysHint": "Panels {panels} · Full screen {full} · Hide {fold} · Restore {restore}",
    "editor.dock.statusTip": "Status: click for the details",
    "editor.dock.statusTitle": "{file} · status",
    "editor.dock.lastSaved": "Last saved {when}",
    "editor.dock.statusCloseNote": "Esc or a click elsewhere closes this.",
    "editor.dock.filmChange": "Change or clear the film…",
    "editor.dock.filmHide": "Hide film",
    "editor.dock.filmShow": "Show film",
    "editor.timeline.folderExpandAria": "Show the tracks in {name}",
    "editor.timeline.folderCollapseAria": "Hide the tracks in {name}",
    "editor.timeline.trackMenuAria": "Track options for {name}",
    "editor.timeline.trackRename": "Rename",
    "editor.timeline.trackColor": "Color",
    // AQU-2252: the checkable item on an added track's ⋯ menu.
    "editor.timeline.trackSetsLineLengths": "Sets line lengths",
    "editor.timeline.trackSetsLineLengthsFailed": "Couldn't change whether the track sets line lengths:",
    // AQU-646 stage 7: one hue per track, picked from six swatches, so the
    // whole vocabulary of axes, weights and previews is gone with the picker.
    // A colour name and a count is all this menu says now.
    // AQU-646 stage 6H rev 2: the colour PICKER's own words. Temporary by
    // design — Sam is using it to craft a palette, and when the palette exists
    // this dialog and these four keys go with it.
    "editor.timeline.trackColorCount": plural({
      one: "Color {count} track",
      other: "Color {count} tracks",
    }),
    "editor.timeline.trackNewFolderFrom": "New folder from this track",
    "editor.timeline.trackNewFolderFromCount": plural({
      one: "New folder from {count} track",
      other: "New folder from {count} tracks",
    }),
    "editor.timeline.trackMoveTo": "Move to",
    "editor.timeline.trackMoveToCount": plural({
      one: "Move {count} track to",
      other: "Move {count} tracks to",
    }),
    "editor.timeline.trackMoveToNewFolder": "New folder",
    "editor.timeline.trackMoveToNoFolder": "No folder",
    "editor.timeline.trackLeaveFolder": "Take out of folder",
    "editor.timeline.trackLeaveFolderCount": plural({
      one: "Take {count} track out of its folder",
      other: "Take {count} tracks out of their folders",
    }),
    "editor.timeline.trackDelete": "Delete track",
    "editor.timeline.trackDeleteFolder": "Delete folder",
    "editor.timeline.trackDeleteCount": plural({
      one: "Delete {count} track",
      other: "Delete {count} tracks",
    }),
    // AQU-1566: a caption track on a linked video with no rows can become the
    // file's rows. It asks first, because the track leaves the timeline.
    "editor.timeline.trackUseAsRows": "Use as this file's rows",
    // AQU-1684: hiding a track is personal — this screen only — and there is
    // always a way back, the "Hidden tracks" menu in the timeline's toolbar.
    "editor.timeline.trackHide": "Hide track",
    "editor.timeline.trackHideCount": plural({
      one: "Hide {count} track",
      other: "Hide {count} tracks",
    }),
    "editor.timeline.trackHideBusy": "Can't hide a track while it's recording or being dragged",
    "editor.timeline.hiddenTracks": plural({
      one: "Hidden tracks ({count})",
      other: "Hidden tracks ({count})",
    }),
    "editor.timeline.hiddenTracksAria": "Tracks you have hidden on this timeline",
    "editor.timeline.hiddenTracksNote": "Hidden for you, on this device",
    "editor.timeline.showTrack": "Show {name}",
    "editor.timeline.showAllTracks": "Show all tracks",
    "editor.timeline.useAsRowsTitle": "Use \"{track}\" as this file's rows?",
    "editor.timeline.useAsRowsBody":
      "Its captions become rows you can translate in the Text view. The track " +
      "leaves the timeline and its captions show in the Source text row instead.",
    "editor.timeline.useAsRowsConfirm": "Use as rows",
    "editor.timeline.useAsRowsFailed": "Couldn't use this track as the file's rows.",
    "editor.timeline.trackAdd": "Add track",
    "editor.timeline.trackAddTrack": "Audio track",
    "editor.timeline.trackAddFolder": "Folder",
    // "Folder" → editor.timeline.trackAddFolder (identical text)
    // AQU-646 stage 6J: the automatic name is DATA, not copy, so it is built in
    // code now — see `nextTrackName`. It has to be stable across locales: a
    // track called "Track 2" is stored under that name and read back by
    // everyone on the project, whatever language each of them is working in.
    // The add-track dialog.
    "editor.timeline.addTrackTitle": "Add an audio track",
    // "Name" → common.name (identical text)
    "editor.timeline.addTrackAlignLabel": "Line it up with",
    "editor.timeline.addTrackAlignHint":
      "The new track's recordings sit against this track's lines. It can't be changed afterwards.",
    // "Add track" → editor.timeline.trackAdd (identical text)
    // The delete confirmation.
    "editor.timeline.deleteTrackTitle": "Delete {name}?",
    "editor.timeline.deleteTracksTitle": plural({
      one: "Delete {count} track?",
      other: "Delete {count} tracks?",
    }),
    "editor.timeline.deleteTrackEmpty": "This track has no recordings on it.",
    "editor.timeline.deleteTrackTakes": plural({
      one: "{count} recording on this track will be deleted with it.",
      other: "{count} recordings on this track will be deleted with it.",
    }),
    "editor.timeline.deleteFolderMembers": plural({
      one: "The {count} track inside it will be moved out, not deleted.",
      other: "The {count} tracks inside it will be moved out, not deleted.",
    }),
    // "Delete" → common.delete (identical text)
    "editor.timeline.rowsShorterAria": "Shorter rows",
    "editor.timeline.rowsShorterTooltip": "Shorter rows — fit more tracks on screen (⌘ + scroll)",
    "editor.timeline.rowsTallerAria": "Taller rows",
    "editor.timeline.rowsTallerTooltip": "Taller rows (⌘ + scroll)",
    "editor.timeline.timingsUnlocked": "Timings unlocked",
    "editor.timeline.pairingsFailed": "The pairings couldn't be loaded — what's shown may be incomplete.",
    // AQU-2259: the audio VTT dialog has no such checkbox. The notice shows
    // with the Pairings drawer open, whose button does the pairing.
    "editor.timeline.neverPaired":
      'These cues have never been paired with the subtitles. Choose "{repairAll}" to work out the pairings.',
    "editor.timeline.badgePairing": "pairing…",
    // AQU-2259: the Sources and Check menu rows, hard-coded English before.
    "editor.timeline.menuCheckCharacters": "Check characters",
    "editor.timeline.menuFilm": "Film",
    // Sam, Oct 30: the cues are the "Source cues", here and on the timeline.
    "editor.timeline.menuAudioCues": "Source cues",
    // No `badgeSaving` — the Sources row's spinner badge reuses `common.saving`.
    // It differed only in case, and a case-only split is pure duplicate work:
    // three of the four target locales have no letter case at all. The badge
    // capitalises as a result, which is the cost of not having a twin.
    "editor.timeline.badgeLinked": "linked",
    "editor.timeline.badgeNotLinked": "not linked",
    "editor.timeline.badgeNotImported": "not imported",
    "editor.timeline.badgeImportedCount": "{count} imported",
    // Sam, Oct 5: the Sources menu's track rows are just greyed out when track
    // editing is off; this is what hovering one says.
    "editor.timeline.trackEditingOffHint": "Track editing is off. Turn it on in Project settings.",

    // — Row hover controls + assurance panel (editing table) ——————
    "editor.row.removeLine": "Remove this line",
    // AQU-1068 round 3: WHY a row cannot take an action. A closed set with
    // one sentence shape — the same string serves the disabled button's tooltip
    // and the disabled menu item's second line, so the two surfaces cannot
    // drift. Shown instead of hiding the control, because an absent button
    // cannot distinguish "not applicable here" from "this feature is broken".
    //
    // The media cause carries TWO strings because the question differs by
    // action: hovering a dead INSERT asks about a new cell, not about the row
    // it happens to sit beside, so describing the row there answered the
    // wrong question (round 4, Sam).
    "editor.row.noRoomReason": "There\u2019s no room here to fit a line.",
    "editor.row.mediaInsertReason": "Cells can\u2019t be added to imported audio.",
    "editor.row.mediaRemoveReason":
      "This row is a piece of the original recording, so it can\u2019t be removed.",
    "editor.row.idmlReason":
      "IDML files keep their original layout, so cells can\u2019t be added or removed.",
    // AQU-1068: the removal confirmation. The body is ASSEMBLED from the
    // fragments below — a resolved-and-concatenated list, the house idiom (see
    // nav.workspaceActions.moreAfterThis) rather than a nested placeholder,
    // because which clauses appear depends on what the cell actually carries.
    "editor.removeCell.title": "Remove this cell?",
    "editor.removeCell.confirmLabel": "Remove it",
    "editor.removeCell.lead": "This removes the cell and everything on it:",
    "editor.removeCell.leadNothing":
      "This removes the cell. There is nothing else attached to it.",
    "editor.removeCell.translations": plural({
      one: "its translation in {count} language lane",
      other: "its translations in {count} language lanes",
    }),
    "editor.removeCell.takes": plural({
      one: "{count} recording",
      other: "{count} recordings",
    }),
    "editor.removeCell.comments": plural({
      one: "{count} comment",
      other: "{count} comments",
    }),
    "editor.removeCell.validations": plural({
      one: "{count} validation",
      other: "{count} validations",
    }),
    "editor.removeCell.sharedTakeWarning":
      "One of those recordings also performs other lines.",
    "editor.removeCell.milestoneWarning":
      "This cell carries the \u201c{label}\u201d heading, which will disappear from chapter navigation.",
    "editor.removeCell.permanent": "This cannot be undone.",
    // AQU-1767 phase 2: removing a row can be undone now (source.cell.restore).
    "editor.removeCell.undoable": "You can undo this with Undo or from History.",
    // AQU-1068: an insert/removal applies instantly and is corrected if the
    // server refuses it — the row comes back (or goes away again) on its own,
    // so the copy explains the reversal rather than asking for an action.
    "editor.addCell.failedToast": "That cell couldn\u2019t be added, so it has been removed again.",
    "editor.removeCell.failedToast": "That cell couldn\u2019t be removed, so it has been put back.",
    "editor.addCell.forbiddenToast": "You don\u2019t have permission to add cells here, so it has been removed again.",
    "editor.removeCell.forbiddenToast": "You don\u2019t have permission to remove cells here, so it has been put back.",
    "editor.removeCell.notYetSavedToast": "That cell is still being saved \u2014 try removing it again in a moment.",
    // AQU-1422: a refused hide/show puts the row back, so these say what the
    // user can now see for themselves — same shape as the removeCell pair above.
    "editor.hideCell.failedToast": "Couldn’t hide that cell, so it is still showing.",
    "editor.showCell.failedToast": "Couldn’t show that cell, so it is still hidden.",
    "editor.hideCell.forbiddenToast":
      "You don’t have permission to hide cells here, so nothing changed.",
    "editor.showCell.forbiddenToast":
      "You don’t have permission to show cells here, so nothing changed.",
    "editor.row.addLine": "Add a line",
    "editor.row.insertAbove": "Insert above",
    "editor.row.insertBelow": "Insert below",
    // AQU-1759: split a passage at its quotation marks, so narration and each
    // quotation become lines of their own and can be given different voices.
    "editor.row.splitAtQuotes": "Split at quotes",
    "editor.row.splitNoQuoteReason": "No quotation to split at \u2014 one speaker throughout.",
    "editor.row.splitFormattedReason": "This line has formatting that can\u2019t be split automatically.",
    "editor.row.splitMarkupReason": "Markup crosses a quotation mark here, so it can\u2019t be split automatically.",
    "editor.row.splitSourceLockedReason": "Splitting changes the source text, which you are not allowed to edit.",
    "editor.splitQuotes.title": "Split this line at its quotation marks?",
    "editor.splitQuotes.description": plural({
      one:
        "It becomes {count} line, so each speaker can have their own voice. Every language lane " +
        "shares the new lines.",
      other:
        "It becomes {count} lines, so each speaker can have their own voice. Every language lane " +
        "shares the new lines.",
    }),
    "editor.splitQuotes.narration": "Narration",
    "editor.splitQuotes.quotation": "Quotation",
    "editor.splitQuotes.translationsNote":
      "Every translation of this line is marked for review, so it has to be done again. A translation that splits the same way is divided between the new lines. Any other stays whole on the first line.",
    "editor.splitQuotes.multiLaneWarning":
      "Splitting changes the source all language lanes share. Each language lane's translation of " +
      "this line is marked so it has to be done again, and each language lane keeps the voice it " +
      "already gave this line on the new narration lines.",
    "editor.splitQuotes.recordingsNote": "Recordings stay on the first line.",
    "editor.splitQuotes.confirm": plural({
      one: "Split into {count} line",
      other: "Split into {count} lines",
    }),
    "editor.splitQuotes.doneToast": plural({
      one: "Split into {count} line.",
      other: "Split into {count} lines.",
    }),
    "editor.splitQuotes.keptToast": plural({
      one: "{count} translation stayed on the first line \u2014 move its quoted part by hand.",
      other: "{count} translations stayed on the first line \u2014 move their quoted parts by hand.",
    }),
    // Not plural()-wrapped: a sweep only reports here when it split two or
    // more lines, so both numbers are always plural.
    "editor.splitQuotes.doneManyToast": "Split {rows} lines into {count}.",
    "editor.splitQuotes.unchangedToast": "That couldn\u2019t be split. Nothing was changed.",
    "editor.splitQuotes.failedToast": "That line couldn\u2019t be split, so it has been put back.",
    "editor.splitQuotes.forbiddenToast": "You don\u2019t have permission to split lines here, so it has been put back.",
    "editor.splitQuotes.castFailedToast":
      "The lines were split, but their voices could not be copied onto the new narration lines.",
    // AQU-1422: the reversible sibling of "Remove this line". The wording says
    // "cell" rather than "line" on purpose — one hide parks the row in EVERY
    // language lane at once, so calling it a line invites the reading that it
    // only affects the lane you are looking at.
    "editor.row.hideCell": "Hide cell",
    "editor.row.showCell": "Show cell",
    "editor.row.hiddenBadgeTooltip":
      "Hidden from translators and left out of exports.",
    "editor.row.hiddenBadgeAria": "Hidden cell",
    // Deliberately NOT plural()-wrapped: "hidden" does not inflect, and the
    // indicator sits in a crowded toolbar where the shortest true string wins.
    "editor.hiddenCells.indicator": "{count} hidden",
    "editor.hiddenCells.indicatorTooltip": plural({
      one:
        "{count} cell in this file is hidden: translators do not see it and exports " +
        "leave it out. Nothing was deleted — show it to bring its text, " +
        "translations, recordings and comments back.",
      other:
        "{count} cells in this file are hidden: translators do not see them and " +
        "exports leave them out. Nothing was deleted — show a cell to bring " +
        "its text, translations, recordings and comments back.",
    }),
    "editor.row.addLineAbove": "Add a line above",
    "editor.row.addLineBelow": "Add a line below",
    "editor.row.draftSearching": "{cellRef}: Looking up similar examples…",
    "editor.row.draftGenerating": "{cellRef}: Translating…",
    "editor.row.aligningStyles": "{cellRef}: Aligning styles…",
    "editor.row.draftPreviewReady": "{cellRef}: Translation preview available",
    "editor.assurance.validatedWithInfractions":
      "A person validated this line, but automatic checks still found an issue.",
    "editor.assurance.validatedClean":
      "A person validated this line, and automatic checks found no issues.",
    "editor.assurance.lowerSupport":
      "This line differs from similar validated lines in your project. Check its terms and wording.",
    "editor.assurance.betterSupport":
      "This line matches your project's validated lines well. A reviewer still needs to validate it.",

    // AQU-646, keyed 2026-08-20: the audio-VTT import dialog, the character-
    // sheet import dialog, the character-check drawer and the pairing drawer.
    // A sentence that was split around an interpolated value in JSX is ONE key
    // here — the fragments cannot be translated, because word order moves
    // between languages. The `{placeholder}` names say what each hole holds.

    // — Import audio VTT dialog ————————————————————————————————
    // AQU-2253 (browser pass, Nov 9): the dialog's title and its Remove button
    // name the track as the Sources menu and the toasts do, "Source cues" (Sam,
    // Oct 30). "Audio VTT" stays where it names the file you pick.
    "editor.timeline.audioVttTitleReplace": "Replace the Source cues",
    "editor.timeline.audioVttTitleNew": "Import Source cues",
    "editor.timeline.audioVttDescription":
      "The cues become a read-only Source cues track on this file's timeline — " +
      "the transcript of what is said in the film, on the film's own timings. The " +
      "dialogue table below is untouched: no rows are added to \"{fileName}\", and " +
      "nothing here is translated or exported.",
    "editor.timeline.audioVttDescriptionReplacing":
      "The Source cues track this file has now will be replaced.",
    "editor.timeline.audioVttCueSummary": plural({ one: "{count} cue, {span}", other: "{count} cues, {span}" }),
    "editor.timeline.audioVttRepairedShortForm": plural({
      one: "{count} short-form timestamp read as minutes and seconds.",
      other: "{count} short-form timestamps read as minutes and seconds.",
    }),
    "editor.timeline.audioVttStrippedTags": plural({ one: "Formatting removed from {count} cue.", other: "Formatting removed from {count} cues." }),
    "editor.timeline.audioVttDroppedCues": plural({
      one: "{count} line carried no usable text and was skipped.",
      other: "{count} lines carried no usable text and were skipped.",
    }),
    "editor.timeline.audioVttChoose": "Choose audio VTT",
    "editor.timeline.audioVttPickHint":
      "The episode's audio VTT — usually the one marked AUDIO_ONLY.",
    "editor.timeline.audioVttTimebaseFyi":
      "The timings will be adjusted slightly to line up with \"{fileName}\".",
    "editor.timeline.audioVttUnmeasurableFyi":
      "The timings couldn't be checked against the subtitles, so no drift correction is made.",
    "editor.timeline.audioVttReconcileNoop":
      "These are the {count} cues this file already has, on the same timings — " +
      "there is nothing to update.",
    "editor.timeline.audioVttKeptOfTotal": "{kept} of {total} cues",
    "editor.timeline.audioVttReconcileKept":
      "{kept} are the ones already here and keep everything attached to them",
    "editor.timeline.audioVttKeptIncluding": "— including {takes}",
    "editor.timeline.audioVttRecordingCount": plural({
      one: "{count} recording",
      other: "{count} recordings",
    }),
    "editor.timeline.audioVttRetimeShift": plural({ one: "{count} shifts by up to {seconds} seconds", other: "{count} shift by up to {seconds} seconds" }),
    "editor.timeline.audioVttCreates": plural({
      one: "{count} new cue will be added.",
      other: "{count} new cues will be added.",
    }),
    // The `one` form reads "1 cue are gone" — that is the English this dialog
    // has always rendered (the component wrote "are" unconditionally and only
    // toggled the noun's "s"), and moving copy into the catalog is not the
    // place to change what a user sees. Flagged for the copy owner.
    "editor.timeline.audioVttDeletes": plural({
      one: "{count} cue is gone from this file and will be removed.",
      other: "{count} cues are gone from this file and will be removed.",
    }),
    "editor.timeline.audioVttOrphanLead": plural({
      one: "{count} recording sits on a cue that is going away",
      other: "{count} recordings sit on a cue that is going away",
    }),
    "editor.timeline.audioVttOrphanWarning":
      "{lead} and will no longer be reachable. The audio itself is kept, but " +
      "nothing in the app would show it.",
    "editor.timeline.audioVttRemoveLead":
      "Take the Source cues track off \"{fileName}\"? The {count} cues and every " +
      "subtitle pairing go with it.",
    "editor.timeline.audioVttRemoveTakesLead": plural({
      one: "{count} recording sits on those cues",
      other: "{count} recordings sit on those cues",
    }),
    "editor.timeline.audioVttRemoveTakes":
      "{lead} and would no longer be reachable — the audio itself is kept, but " +
      "nothing in the app would show it.",
    "editor.timeline.audioVttRemoveRestore":
      "The track goes to Recently deleted, so a project lead can put it back — or " +
      "you can import an audio VTT again afterwards.",
    "editor.timeline.audioVttRemoveGo": "Remove the cues",
    "editor.timeline.audioVttRemove": "Remove the Source cues",
    "editor.timeline.audioVttImport": "Import cues",
    "editor.timeline.audioVttNothingToUpdate": "Nothing to update",
    "editor.timeline.audioVttUpdateCues": plural({ one: "Update {count} cue", other: "Update {count} cues" }),
    "editor.timeline.audioVttImportCues": plural({ one: "Import {count} cue", other: "Import {count} cues" }),
    "editor.timeline.audioVttNoCues":
      "This doesn't look like an audio VTT — no timed cues found.",
    // The audio VTT import and removal toasts (were hard-coded English). The
    // finished import counts cues, never pairings: pairing is
    // many-to-many (import map X-avtt-paired-count).
    "editor.timeline.audioCuesImporting": plural({
      one: "Importing {count} cue…",
      other: "Importing {count} cues…",
    }),
    "editor.timeline.audioCuesPairing": "Pairing the cues with this file's lines…",
    "editor.timeline.audioCuesPairingProgress": "Pairing the cues with this file's lines… {percent}%",
    "editor.timeline.audioCuesSavingPairs": "Saving the pairings…",
    "editor.timeline.audioCuesImported": plural({
      one: "Imported {count} cue.",
      other: "Imported {count} cues.",
    }),
    "editor.timeline.audioCuesFoundLines": plural({
      one: "{count} of them found its line.",
      other: "{count} of them found their lines.",
    }),
    "editor.timeline.audioCuesPairingStopped":
      "The cues are in, but pairing them with this file's lines didn't finish. You can pair them by hand.",
    "editor.timeline.audioCuesImportOffline": "Cues can't be imported while offline.",
    "editor.timeline.audioCuesImportFailed": "Couldn't import the cues.",
    "editor.timeline.audioCuesImportFailedReason": "Couldn't import the cues: {reason}",
    "editor.timeline.audioCuesReplacedNotTidied":
      "The new cues are in, but the ones they replaced couldn't be tidied away.",
    "editor.timeline.audioCuesRemoving": "Removing the Source cues…",
    "editor.timeline.audioCuesRemoved":
      "Removed the Source cues. A Project Lead can bring them back from Recently deleted.",
    "editor.timeline.audioCuesRemoveOffline": "The Source cues can't be removed while offline.",
    "editor.timeline.audioCuesRemoveFailed": "Couldn't remove the Source cues.",
    "editor.timeline.audioCuesRemoveFailedReason": "Couldn't remove the Source cues: {reason}",
    "editor.timeline.importFileEmpty": "That file is empty.",
    // Import map M-caption-rules: one limit behind every door, the one Upload
    // files has (caption-file-limit.ts).
    "editor.timeline.importTooLarge": "\"{fileName}\" is larger than the {limit} limit for imports.",
    // One key, three call sites: the answer to "are you sure?" is the same
    // sentence in the audio-VTT removal and in both character clears.
    "editor.timeline.keepThem": "Keep them",

    // — Extract subtitles dialog (AQU-1139) ————————————————————
    "editor.timeline.subtitleSourceTitle": "Extract subtitles",
    "editor.timeline.subtitleSourceDescription":
      "Read the subtitle text and timings from a subtitle file into \"{fileName}\", so the clip already on it has something to translate.",
    "editor.timeline.subtitleSourceChoose": "Choose subtitle file",
    "editor.timeline.subtitleSourcePickHint":
      "The .vtt, .srt or .sbv file that came with the clip.",
    "editor.timeline.subtitleSourceCueSummary": plural({ one: "{count} cue, {span}", other: "{count} cues, {span}" }),
    "editor.timeline.subtitleSourceCueSummaryUntimed":
      "{count} cues, none of them timed.",
    "editor.timeline.subtitleSourceRepairedShortForm":
      "{count} short-form timestamps read as minutes and seconds.",
    "editor.timeline.subtitleSourceUntimedCues":
      "{count} cues carry no timing and won't appear on the timeline.",
    "editor.timeline.subtitleSourceImport": "Extract cues",
    "editor.timeline.subtitleSourceImportCues": plural({ one: "Extract {count} cue", other: "Extract {count} cues" }),
    "editor.timeline.subtitleSourceDone": plural({ one: "Extracted {count} cue into \"{fileName}\".", other: "Extracted {count} cues into \"{fileName}\"." }),
    "editor.timeline.subtitleSourceFailed": "Couldn't extract those subtitles: {reason}",

    // — Import characters dialog ——————————————————————————————
    "editor.timeline.charactersTitle": "Characters",
    "editor.timeline.charactersImportTitle": "Import characters",
    "editor.timeline.charactersSubtitleLines": plural({ one: "{count} subtitle line", other: "{count} subtitle lines" }),
    "editor.timeline.charactersHeardLines": plural({ one: "{count} cue", other: "{count} cues" }),
    "editor.timeline.charactersBothSides": "{subtitle} and {audio}",
    "editor.timeline.charactersImportedSummary":
      "{summary} carry a character. Import a sheet to replace a side, or clear one " +
      "below.",
    "editor.timeline.charactersImportHint":
      "A spreadsheet with one row per line of \"{fileName}\", saying who speaks it " +
      "and whether the camera is on them. Rows are matched to lines by their " +
      "timestamps.",
    "editor.timeline.charactersSheet": "Sheet",
    "editor.timeline.charactersNoColumn":
      "No character column found in this sheet. Expected a column named something " +
      "like \"Character Label\", \"Cast\" or \"Speaker\".",
    "editor.timeline.charactersSubtitleSheet": "subtitle character sheet",
    "editor.timeline.charactersAudioSheet": "audio character sheet",
    "editor.timeline.charactersWrongKindAudio":
      "This looks like the {sheet}, not the audio one — its rows line up with the " +
      "subtitles instead. Use the other button and it will import fine.",
    "editor.timeline.charactersWrongKindSubtitle":
      "This looks like the {sheet}, not the subtitle one — its rows line up with " +
      "the cues instead. Use the other button and it will import fine.",
    "editor.timeline.charactersMismatchLeadAudio":
      "{count} of this sheet's rows match no cue in \"{fileName}\"",
    "editor.timeline.charactersMismatchLeadSubtitle":
      "{count} of this sheet's rows match no line in \"{fileName}\"",
    "editor.timeline.charactersMismatch":
      "{lead} — starting at row {row}. That normally means the spreadsheet belongs " +
      "to a different episode. Nothing has been changed.",
    "editor.timeline.charactersAssignedLeadAudio": plural({ one: "{count} cue gets a character", other: "{count} cues get a character" }),
    "editor.timeline.charactersAssignedLeadSubtitle": plural({ one: "{count} line gets a character", other: "{count} lines get a character" }),
    "editor.timeline.charactersAssignedSummary":
      "{lead}, {people} people in all. Camera state comes across with them.",
    "editor.timeline.charactersBlankRows": plural({
      one: "{count} row has no character, so its line is left as it is:",
      other: "{count} rows have no character, so their lines are left as they are:",
    }),
    "editor.timeline.charactersBlankRow": "Row {row}:",
    "editor.timeline.charactersBlankRowsMore": "and {count} more",
    "editor.timeline.charactersWithoutRowAudio":
      "{count} cues are not in the sheet and keep whatever they have.",
    "editor.timeline.charactersWithoutRowSubtitle":
      "{count} lines are not in the sheet and keep whatever they have.",
    "editor.timeline.charactersFilledByPosition":
      "{count} rows do not quite match their line; the lines either side pin them, " +
      "so they are matched by position.",
    "editor.timeline.charactersTimecodeRate":
      "The sheet's times are video timecode, read at {rate} frames a second.",
    "editor.timeline.charactersTimecodeNoRate":
      "The sheet's times are video timecode that doesn't line up with this file's lines " +
      "at any common frame rate, so its rows were matched by their words.",
    "editor.timeline.charactersCameraDisagreements":
      "In {count} rows the Camera column and the angle written into the name " +
      "disagree. The column wins.",
    "editor.timeline.charactersPickSubtitle": "Subtitle characters",
    "editor.timeline.charactersPickAudio": "Audio characters",
    "editor.timeline.charactersPickHint":
      "One row per line of \"{fileName}\", or per cue of its audio track. " +
      ".xlsx or .csv.",
    "editor.timeline.charactersAlreadyHave": "{summary} already have a character.",
    "editor.timeline.charactersClearSubtitleTitle": "Clear the characters on the subtitles?",
    "editor.timeline.charactersClearSubtitleBody":
      "{count} lines lose their character name, camera angle and line number. " +
      "Corrections made since the import go too.",
    "editor.timeline.charactersClearSubtitleAlsoAudio":
      "The cues read their characters from these, so they go blank as well.",
    "editor.timeline.charactersClearGo": "Clear the characters",
    "editor.timeline.charactersClearAudioTitle": "Clear the characters on the cues?",
    "editor.timeline.charactersClearAudioBody":
      "{count} lines lose their character name, camera angle and line number.",
    "editor.timeline.charactersClearAudioToSubtitles":
      "They go back to reading their characters from the subtitles.",
    "editor.timeline.charactersClearAudioNone": "They show no character at all.",
    "editor.timeline.charactersClearSubtitles": "Clear subtitles",
    "editor.timeline.charactersClearHeardLines": "Clear cues",
    "editor.timeline.charactersAssignCount": plural({ one: "Assign {count} character", other: "Assign {count} characters" }),
    "editor.timeline.charactersAssign": "Assign characters",
    "editor.timeline.charactersNoRows": "That spreadsheet has no rows.",

    // — Character-check drawer (where the two sheets disagree) ——————
    "editor.timeline.characterCheckSpeakerSettled":
      "Speaker settled — {rejected} was set aside.",
    "editor.timeline.characterCheckCameraSettled":
      "Camera settled — {rejected} was set aside.",
    "editor.timeline.characterCheckSyncing": "Syncing…",
    "editor.timeline.characterCheckSaving": "Saving… {done} of {total}",
    "editor.timeline.characterCheckNothingToCheck": "nothing to check",
    "editor.timeline.characterCheckToCheck": "{count} to check",
    "editor.timeline.characterCheckOneSheet":
      "Both character sheets have to be imported before there is anything to " +
      "check. Each is keyed to one of the two paired files — one row per line of " +
      "each — and comparing them is what turns up a wrong pairing or a wrong sheet.",
    "editor.timeline.characterCheckImportSheets": "Import character sheets",
    "editor.timeline.characterCheckNamesTitle": "Who says it · {count}",
    "editor.timeline.characterCheckNamesHint":
      "The sheets name different people. Either the pairing is wrong or one sheet is.",
    "editor.timeline.characterCheckCameraTitle": "Camera · {count}",
    "editor.timeline.characterCheckCameraHint":
      "Same person; the sheets disagree about whether the camera is on them.",
    "editor.timeline.characterCheckAlsoFlag": "Also flag",
    "editor.timeline.characterCheckFlagMixed": "Mixed against on or off",
    "editor.timeline.characterCheckFlagGroup": "Group against on or off",
    "editor.timeline.characterCheckCamerasClear": "Nothing here disagrees about the camera.",
    "editor.timeline.characterCheckBulkConfirm":
      "Use the {side} sheet's camera answer for all {count} lines? Each lands in " +
      "Resolved and can still be flipped one by one.",
    "editor.timeline.characterCheckBulkGo": "Use {side}",
    "editor.timeline.characterCheckBulkAll": "All {count}:",
    "editor.timeline.characterCheckAllAgree":
      "The two sheets agree everywhere they both have something to say.",
    "editor.timeline.characterCheckShared":
      "{count} pairings sit on a line that covers several lines of the other file, so " +
      "one name cannot describe them all. Nothing to fix.",
    "editor.timeline.characterCheckResolvedToggle": "Resolved · {count}",
    "editor.timeline.characterCheckResetConfirm":
      "Un-resolve all {count}? Every disagreement returns to the list with both " +
      "answers restored. Nothing is deleted from the sheets.",
    "editor.timeline.characterCheckResetAll": "Un-resolve everything",

    // — Pairing (cue-link) drawer ——————————————————————————————
    "editor.timeline.cueLinkHeard": "this file",
    "editor.timeline.cueLinkLine": "other file",
    "editor.timeline.cueLinkPair": "Pair",
    "editor.timeline.cueLinkNotAPair": "Not a pair",
    "editor.timeline.cueLinkTitle": "Pairings",
    "editor.timeline.cueLinkWorking": "working…",
    "editor.timeline.cueLinkNothingToReview": "nothing to review",
    "editor.timeline.cueLinkToReview": "{count} to review",
    "editor.timeline.cueLinkRepairConfirm":
      "Work out every pairing again from scratch? This discards any pairing you " +
      "fixed by hand.",
    "editor.timeline.cueLinkRepairAll": "Re-pair everything",
    "editor.timeline.cueLinkConfidentTitle": "Almost certainly the same line",
    "editor.timeline.cueLinkConfidentHint":
      "Identical wording, moments apart, in a gap the pairings left open.",
    "editor.timeline.cueLinkCrossScriptCandidatesTitle": "Different writing systems",
    "editor.timeline.cueLinkCrossScriptCandidatesHint":
      "The timings line up, but nothing could compare the words — so this was not " +
      "paired for you.",
    "editor.timeline.cueLinkWeakTitle": "Overlapping, few words match",
    "editor.timeline.cueLinkWeakHint":
      "Enough shared wording to notice, not enough to pair on its own.",
    "editor.timeline.cueLinkUncertainTitle": "The only candidate nearby",
    "editor.timeline.cueLinkUncertainHint":
      "Nothing else is unpaired between them, but the words don't agree.",
    "editor.timeline.cueLinkCrossScriptTitle": "Paired on timing alone",
    "editor.timeline.cueLinkCrossScriptHint":
      "Different writing systems, so nothing compared the words.",
    "editor.timeline.cueLinkLowConfidenceTitle": "Paired, with a weak match",
    "editor.timeline.cueLinkLowConfidenceHint": "Weak wording agreement. Probably fine.",
    "editor.timeline.cueLinkOrphanCues": plural({
      one: "{count} line of this file with no line of the other nearby",
      other: "{count} lines of this file with no line of the other nearby",
    }),
    "editor.timeline.cueLinkOrphanText": plural({
      one: "{count} line of the other file with no line of this one nearby",
      other: "{count} lines of the other file with no line of this one nearby",
    }),

    // — A line's voice (the timeline's take menu, the Voices tab) ——————————
    "editor.voice.play": "Play this line",
    "editor.voice.trainFromTake": "Train a voice from this recording",
    // AQU-2212's voice card, its jobs moved (AQU-1758): the one-click when a
    // line's voice and its take disagree, the work in progress, and what a
    // line nobody cast names a person's take.
    "editor.voice.changeTo": "Change to {voice}",
    "editor.voice.generateWith": "Generate · {voice}",
    "editor.voice.workingAs": "Voicing as {voice}…",
    "editor.voice.yourRecording": "Your recording",
    "editor.voice.recordedBy": "Recorded by {name}",
    "editor.voice.originalAudio": "Original audio",
    "editor.voice.changeVoice": "Change voice",
    "editor.voice.changeVoiceCantRevoice":
      "{name} can read text but can't re-voice recordings — Change voice works with character, trained and ElevenLabs voices.",
    "editor.voice.changeVoiceUpToDate": "This take is already in {name}'s voice",
    // AQU-2499 (review, Nov 9): one recording several lines play.
    "editor.voice.changeVoiceShared": plural({
      one: "This recording is shared by {count} line, so Change voice can't re-voice one line of it yet.",
      other: "This recording is shared by {count} lines, so Change voice can't re-voice one line of it yet.",
    }),
    "editor.voice.voicing": "Voicing…",
    "editor.voice.choose": "Choose a voice",
    "editor.voice.activeVoice": "Voice: {name}. Choose a voice",
    // AQU-1758: a take's voice, named on its timeline clip when it is not the line's.
    "editor.voice.removedVoice": "Removed voice",
    "editor.voice.takeVoiceDiffers": "This take was voiced by {takeVoice}. The line’s voice is now {lineVoice}.",
    "editor.voice.takeVoiceRemoved": "This take was voiced by a voice no longer in the project. The line’s voice is now {lineVoice}.",
    // Sam, 2026-09-28: marks in the table header naming its narrow columns.
    "editor.gutter.select": "Select lines for batch actions. Drag up or down the column to select a range.",
    "editor.gutter.notices": "Notices: open comments, a changed source, lost formatting, a voice that failed",
    "editor.gutter.verseNumber": "Verse number",
    "editor.gutter.cellNumber": "Cell number",
    "editor.gutter.textChecks": "Text validation",
    "editor.gutter.audioChecks": "Audio validation",

    // — Rich-text editor: formatting bubble, conflict banner, IDML guards ——
    "editor.format.bold": "Bold",
    "editor.format.boldTooltip": "Bold (Cmd+B)",
    "editor.format.italic": "Italic",
    "editor.format.italicTooltip": "Italic (Cmd+I)",
    "editor.format.underline": "Underline",
    "editor.format.underlineTooltip": "Underline (Cmd+U)",
    "editor.format.strikethrough": "Strikethrough",
    "editor.format.highlight": "Highlight",
    "editor.format.highlightTooltip": "Highlight, a note to come back to these words",
    "editor.format.code": "Inline code",
    "editor.format.menu": "Formatting",
    "editor.format.styleSegmentsOnly":
      "This InDesign file carries its formatting in style segments, so bold and "
      + "italic are not typed in here. Turn on “{option}” to see each segment "
      + "and drag its edges.",
    "editor.format.unavailable": "Click into the text first.",
    "editor.conflict.changedElsewhere": "This cell changed elsewhere while you were editing.",
    "editor.conflict.discardAndReload": "Discard and reload",
    "editor.footnotes.deletePrompt": "Delete footnote {label}?",
    "editor.anchor.cursorPosition": "Cursor position",
    "editor.idml.structureChanged":
      "This edit changed the protected IDML document structure. Undo it or " +
      "re-import the IDML.",
    "editor.idml.caretOutsideSlot":
      "Place the cursor inside an InDesign text slot before adding a line break.",
    "editor.idml.invalidMetadataError":
      "This IDML cell has invalid formatting metadata and must be repaired or re-imported.",
    "editor.idml.missingSourceHtmlError":
      "This IDML cell is missing its protected source HTML and must be re-imported.",
    "editor.idml.plainTextNoAnchorsError":
      "This translated IDML cell has plain text but no formatting anchors. Re-import or " +
      "repair it before editing.",
    "editor.idml.editWouldChangeStructureError":
      "This edit would change the protected IDML document structure.",
    "editor.idml.editWouldChangeFormattingError":
      "This edit would change protected IDML formatting.",
    "editor.idml.noEditableSlotError":
      "Every text run in this IDML cell is protected, so there is nowhere for " +
      "your typing to go. Re-import the IDML to make the text editable.",
    "editor.idml.alignStylesChangedWording":
      "Align styles would have changed the wording, so nothing was saved.",
    "editor.idml.alignStylesUnchanged":
      "Align styles did not move any text. Nothing was changed.",
    "editor.idml.alignStylesEmpty":
      "Align styles returned no placement. Nothing was saved.",
    "editor.idml.alignStylesFailed":
      "Align styles could not place this cell. Nothing was saved.",
    "editor.idml.alignStylesUnavailable":
      "This cell has no style runs to align.",
    "editor.idml.segmentRegular": "Regular",
    "editor.idml.segmentBoldItalic": "Bold italic",
    "editor.idml.segmentSmallCaps": "Small caps",

    // — Text-to-speech status badge on a row ————————————————————————
    "editor.tts.translatingBeforeVoicing": "Translating before voicing",
    "editor.tts.loadingVoiceModel": "Loading voice model",
    "editor.tts.loadingVoiceModelPct": "Loading voice model ({percent}%)",
    "editor.tts.loadingPct": "Loading {percent}%",
    "editor.tts.generatingAudio": "Generating audio…",
    "editor.tts.openAudioSetup": "Open audio setup",
    "editor.tts.failedTooltip": "Audio generation failed — click Generate to retry",
    "editor.tts.notVoiced": "Not voiced",
    "editor.tts.audioFailed": "Audio failed",

    // — Validation button, validator popover and its history ——————————
    "editor.validation.notValidatedTooltip": "Text not validated — click to validate",
    "editor.validation.outOfScopeTooltip": "Outside your assigned files or language lanes",
    "editor.validation.unavailableTooltip": "Text validation unavailable",
    "editor.validation.roleFloorTooltip": "Validation on this project is limited to {role} and above.",
    "editor.validation.namedValidatorsOnlyTooltip": "Only named validators can validate on this project.",
    "editor.validation.ownEditTooltip":
      "You made the latest change to this text, so someone else must validate it",
    "editor.validation.noContentTooltip": "No text to validate",
    "editor.validation.ariaNoContent": "No text to validate — {ref}.",
    "editor.validation.ariaValidatedByYou":
      "Text validated by you, {ref}. Click to see the list, where you can remove your validation.",
    "editor.validation.ariaValidatedByYouNoAction": "Text validated by you, {ref}.",
    "editor.validation.ariaValidatedByOthers":
      "Text validated by others — {ref}. Click to add your validation.",
    "editor.validation.ariaNotValidated": "Text not validated — {ref}. Click to validate.",
    "editor.validation.ariaNotValidatedNoAction": "Text not validated — {ref}.",
    "editor.validation.ariaValidatedByOthersNoAction": "Text validated by others — {ref}.",
    "editor.validation.validatedBy": "Text validated by",
    "editor.readOnly.reviewerNoTextValidation":
      "Viewing as reviewer. You can comment, but this project does not let you validate text.",
    "editor.readOnly.platformView":
      "You're viewing this project as a platform admin. Changes need the admin code.",
    "editor.readOnly.platformViewEnterCode": "Enter code to edit",

    // — Archived lane (AQU-1463): the lane you are in has been frozen ———————
    "editor.laneArchived.title": "{lane} has been archived",
    "editor.laneArchived.body":
      "A project manager archived {lane}, so it is now read-only. You can still read, search, export " +
      "and comment on it, and your other language lanes are unaffected.",
    "editor.laneArchived.acknowledge": "Got it",
    "editor.validation.noActiveValidators": "No active validators",
    "editor.validation.removeYours": "Remove your validation",
    "editor.validation.history": "History",
    "editor.validation.noValidatorsOnState": "No validators on this state",
    "editor.validation.you": "(you)",

    // — Audio validation (AQU-490): the same control, one vote per TAKE ——
    "editor.audioValidation.notValidatedTooltip": "Audio not validated — click to validate",
    // AQU-2733: your only vote is the one the app cast when you recorded it.
    "editor.audioValidation.autoValidatedTooltip": "Validated automatically when you recorded it — click to validate it yourself",
    "editor.audioValidation.ariaAutoValidated": "Audio validated automatically — {ref}. Click to validate it yourself.",
    "editor.audioValidation.outOfScopeTooltip": "Outside your assigned files",
    "editor.audioValidation.unavailableTooltip": "Audio validation unavailable",
    // AQU-2585: a project rule names itself.
    "editor.audioValidation.roleFloorTooltip": "Only {role} and above can validate recordings in this project.",
    "editor.audioValidation.namedValidatorsOnlyTooltip":
      "Only the people named in this project's settings can validate recordings.",
    "editor.audioValidation.noAudioTooltip": "No audio to validate",
    "editor.audioValidation.ariaNoAudio": "No audio to validate — {ref}.",
    "editor.audioValidation.checkingTooltip": "Checking for audio…",
    "editor.audioValidation.ariaChecking": "Checking for audio — {ref}.",
    "editor.audioValidation.ownRecordingTooltip": "You recorded this — someone else must validate it",
    "editor.audioValidation.ariaValidated":
      "Audio validated — {ref}. Click to remove your validation.",
    "editor.audioValidation.ariaPartlyValidated":
      "You have validated {done} of {total} takes — {ref}. Click to validate the rest.",
    "editor.audioValidation.ariaValidatedByOthers":
      "Audio validated by others — {ref}. Click to add your validation.",
    "editor.audioValidation.ariaValidatedNoAction": "Audio validated — {ref}.",
    "editor.audioValidation.validateThisTake": "Validate this take",
    "editor.audioValidation.validatedAutomatically": "Validated automatically",
    "editor.audioValidation.validateItYourself": "Validate it yourself",
    "editor.audioValidation.validateThisPiece": "Validate this piece",
    "editor.audioValidation.ariaPiecesOneByOne":
      "You have validated {done} of {total} pieces — {ref}. Open the list to validate each piece.",
    "editor.audioValidation.ariaPiecesPartlyValidated":
      "You have validated {done} of {total} pieces — {ref}. Click to validate the rest.",
    "editor.audioValidation.ariaNotValidated": "Audio not validated — {ref}. Click to validate.",
    "editor.audioValidation.ariaNotValidatedByYou": "Audio not validated — {ref}.",
    "editor.audioValidation.ariaOthersValidated": plural({
      one: "Someone else has validated this audio — {ref}. {count} more validator needed.",
      other: "Someone else has validated this audio — {ref}. {count} more validators needed.",
    }),
    "editor.audioValidation.ariaYoursMoreNeeded": plural({
      one: "You have validated this audio — {ref}. {count} more validator needed.",
      other: "You have validated this audio — {ref}. {count} more validators needed.",
    }),
    "editor.audioValidation.validatedBy": "Audio validated by",
    "editor.audioValidation.takeFraction": "{done}/{total}",
    "editor.audioValidation.needsMore": plural({
      one: "{count} more validator needed",
      other: "{count} more validators needed",
    }),
    "editor.audioValidation.noValidators": "Nobody has validated this take",
    "editor.audioValidation.noValidatorsPiece": "Nobody has validated this piece",
    "editor.audioValidation.notRecorded": "Not recorded yet",
    "editor.audioValidation.partNotRecordedTooltip": "Part of this line is not recorded yet",
    "editor.audioValidation.ariaPartUnrecorded": "Part of this line is not recorded yet — {ref}.",
    "editor.audioValidation.generatedTake": "Generated voice",
    "editor.audioValidation.defaultTrack": "Main",
    "editor.audioValidation.readOnlyNote": "Only the take that plays for the line can be validated",
    "editor.audioValidation.readOnlyNone":
      "Nobody has validated this take. Only the take that plays for the line can be validated.",

    // — Row chrome: numbering, selection, paragraph and timing markers ——
    "editor.row.noTimingAria": "No specific timing — ordered by sequence",
    "editor.row.noTimingBadge": "no timing",
    "editor.row.scriptureBadge": "verse",
    "editor.row.newParagraph": "New paragraph",
    "editor.row.lineAria": "Line {number}",
    "editor.row.cellAria": "{ref} cell",
    "editor.row.rowFallbackRef": "row {index}",
    // AQU-1722, AQU-2278: a line named in a list (lib/cells/line-name.ts).
    "editor.line.rowName": "row {number}",
    "editor.line.emptyName": "(empty line)",
    "editor.row.editorAria": "{ref} — {state}",
    "editor.row.translationAria": "Translation for {ref}: {source} — {state}",
    // AQU-1163: why a target cell will not take your text — shown as the
    // locked cell's tooltip and appended to its accessible name.
    "editor.row.lockedBy": "Locked — {name} is editing this cell",
    // -- CellPresenceBadges: per-row live-collaborator chips --
    "editor.presence.viewing": "viewing",
    "editor.presence.editing": "editing",
    "editor.presence.typing": "typing…",
    "editor.presence.heldBy": "{name} is editing",
    "editor.row.selectedAria": "Selected cell. Drag to extend selection.",
    "editor.row.selectAria": "Select cell. Drag to select a range.",
    "editor.state.empty": "empty",
    "editor.state.selfValidated": "self-validated",

    // — Open-comment indicator on a row ————————————————————————————
    "editor.comments.open": plural({
      one: "{count} open comment",
      other: "{count} open comments",
    }),
    "editor.comments.openAria": plural({
      one: "{count} open comment — view comments",
      other: "{count} open comments — view comments",
    }),

    // — Table header, lane switcher and whole-file empty states ——————
    "editor.lane.activeAria": "Active language lane",
    "editor.lane.setTargetLanguage": "Set target language",
    "editor.lane.changeTargetLanguage": "Change target language",
    "editor.lane.changeTargetLanguageItem": "Change target language…",
    "editor.lane.addLaneItem": "Manage language lanes…",
    "editor.lane.searchPlaceholder": "Search language lanes…",
    "editor.lane.searchAriaLabel": "Search language lanes",
    "editor.lane.searchEmpty": "No language lanes found.",
    "editor.lane.hideArchived": "Hide archived ({count})",
    "editor.lane.showArchived": "Show archived ({count})",
    "editor.empty.noMediaSegments": "No media segments yet",
    "editor.empty.mediaLayerHint":
      "Import an audio or video file, or record a take, to populate the media layer.",
    // AQU-1565 follow-up: the same empty file for someone who cannot add its
    // recording (it is the file's source audio, Project Lead and up), so
    // telling them to import or record would be a dead end.
    "editor.empty.mediaLayerWaiting":
      "This file's recording hasn't been added yet. A project lead can add it.",
    // AQU-2682: the same empty file for a Project Lead the server will not
    // take source audio from (his access does not cover every language), and
    // the moment before the server has answered.
    "editor.empty.mediaNeedsEveryLanguage":
      "Adding this file's recording needs access to every language in this project. A maintainer can add it.",
    "editor.empty.mediaAccessChecking": "Checking whether you can add this file's recording…",
    // AQU-2836: the same moment while offline, when the server cannot answer.
    "editor.empty.mediaAccessOffline": "You're offline. Connect to add this file's recording.",

    // — USFM note chips in the source text ————————————————————————
    "editor.note.footnote": "Footnote",
    "editor.note.endnote": "Endnote",
    "editor.note.crossReference": "Cross reference",
    "editor.note.empty": "(empty)",

    // — Managed-term chips ————————————————————————————————————————
    "editor.term.managed": "Managed term: {term}",

    // — Write failures surfaced on the row ————————————————————————
    "editor.write.saveFailed": "Could not save — please try again",
    "editor.write.refusedTitle": plural({
      one: "{count} change wasn't saved",
      other: "{count} changes weren't saved",
    }),
    "editor.write.refusedDetail": "{cell}: {reason}. The line now shows what was saved.",
    "editor.write.saveSourceFailed": "Could not save source edit — please try again",
    "editor.write.sourceEditingClosed":
      "Source editing is no longer available on this project — the source editor " +
      "was closed.",

    // — Source column ——————————————————————————————————————————————
    // AQU-1068 item 5: the source cell's one menu, which replaced the pencil
    // and the hover corner. `editor.source.editText` and the row's insert /
    // remove / reason strings are reused verbatim as its entries.
    "editor.cellMenu.trigger": "Cell actions",
    "editor.cellMenu.copySource": "Copy source text",
    "editor.cellMenu.editTimestamps": "Edit timestamps",
    "editor.cellMenu.timingLocked": "Timing is locked for this project.",
    // AQU-2204: the source's times aren't shown while a file follows its recordings.
    "editor.cellMenu.timestampsFollowsRecordings":
      "This file follows its recordings, so the source's times aren't shown. Switch its Timing to Follows source to edit them.",
    "editor.cellMenu.unlockInSettings": "Unlock timing in project settings",
    "editor.cellMenu.startLabel": "Start time",
    "editor.cellMenu.endLabel": "End time",
    "editor.cellMenu.betweenHint": "Lines on either side start at {from} and {to}",
    "editor.cellMenu.afterHint": "The line before starts at {from}",
    "editor.cellMenu.beforeHint": "The line after starts at {to}",
    "editor.cellMenu.badTime": "Type a time like 1:02.5",
    "editor.cellMenu.invertedTimes": "The end has to come after the start.",
    "editor.cellMenu.startsBeforePrevious":
      "This would put the line before the one above it. Its start has to stay after {from}.",
    "editor.cellMenu.startsAfterNext":
      "This would put the line after the one below it. Its start has to stay before {to}.",
    "editor.cellMenu.saveTimestamps": "Save",

    // AQU-2308: "Set a new milestone…" — naming a start→end range of this
    // file's cells so the chapter navigator lists it. The name itself is
    // CONTENT, typed by a maintainer and shown exactly as typed, so it is not
    // in this catalog; everything around it is.
    "editor.cellMenu.setMilestone": "Set a new milestone…",
    "editor.setMilestone.title": "Set a new milestone",
    "editor.setMilestone.description":
      "Name a run of lines and it gets its own entry in this file's navigator.",
    "editor.setMilestone.nameLabel": "Name",
    "editor.setMilestone.namePlaceholder": "The storm",
    "editor.setMilestone.startLabel": "First line",
    "editor.setMilestone.endLabel": "Last line",
    "editor.setMilestone.endPlaceholder": "Pick the last line",
    "editor.setMilestone.searchPlaceholder": "Search this file's lines",
    "editor.setMilestone.noMatches": "No lines match that",
    "editor.setMilestone.save": "Set milestone",
    "editor.setMilestone.backwards": "The last line has to come after the first.",
    "editor.setMilestone.crossesDivision":
      "This range crosses the edge of {division}. A milestone has to stay inside one division.",
    "editor.setMilestone.overlaps":
      "This range overlaps \u201c{name}\u201d. Two milestones cannot share a line.",
    "editor.setMilestone.saveFailed": "That milestone could not be set.",
    // AQU-2310: correcting a milestone from the chapter navigator.
    "editor.setMilestone.startPlaceholder": "Pick the first line",
    "editor.setMilestone.blankName": "A milestone needs a name. The old one is kept until you give it another.",
    "editor.setMilestone.renameTitle": "Rename “{name}”",
    "editor.setMilestone.renameDescription":
      "The new name shows wherever these lines are listed. The lines themselves stay as they are.",
    "editor.setMilestone.renameSave": "Rename",
    "editor.setMilestone.editRangeTitle": "Edit “{name}”",
    "editor.setMilestone.editRangeDescription":
      "Change which lines this milestone covers. Nothing on the lines themselves changes.",
    "editor.milestone.rowActions.label": "Edit “{label}”",
    "editor.milestone.rowActions.rename": "Rename…",
    "editor.milestone.rowActions.editRange": "Edit range…",
    "editor.milestone.rowActions.remove": "Remove",
    "editor.milestone.newMilestone": "New milestone…",
    "editor.removeMilestone.title": "Remove “{name}”?",
    "editor.removeMilestone.description":
      "Its lines go back to the chapter or parts they were in before it was set. " +
      "Nothing on them changes — text, recordings, comments and validations stay as they are.",
    "editor.removeMilestone.confirm": "Remove milestone",
    "editor.removeMilestone.failed": "That milestone could not be removed.",
    "editor.source.textAria": "Source text",
    "editor.source.editText": "Edit source text",
    "editor.source.multiLaneTitle": "Change the source every language lane shares?",
    "editor.source.multiLaneBody":
      "All language lanes share this source. Changing it marks each language lane's translation of this line for review. The words stay, and so does the validation.",
    "editor.source.multiLaneConfirm": "Edit source",
    "editor.source.doneEditing": "Done editing source",
    "editor.source.locked": "Source is locked",
    "editor.source.placeholder": "Source text…",
    "editor.source.formattingBadge": "formatting",
    "editor.source.idmlProtected":
      "IDML source text is protected because changing it would break the link to the original InDesign layout.",
    "editor.source.formattingLossTooltip":
      "The source text has styling (like italics or footnotes) missing from this " +
      "translation, so that styling won't appear in exports.",

    // — AI drafting on the target side ————————————————————————————
    "editor.ai.draftBadge": "AI draft",
    "editor.ai.draftBadgeAria": "AI draft — human review required",
    "editor.ai.lookingUpExamples": "Looking up similar examples…",
    "editor.ai.generatingTranslation": "Translating…",
    "editor.ai.signInForTranslations": "Sign in for AI translations",
    "editor.ai.setUpToEnable": "Set up AI to enable",
    "editor.ai.serviceUnavailable": "AI service unavailable — try again shortly",
    "editor.ai.generating": "Translating…",
    "editor.ai.translateWithAi": "Translate with AI",
    "editor.ai.draftParagraph": "Draft paragraph ({count} cells)",
    "editor.ai.regenerate": "Regenerate — another AI variation",
    "editor.ai.alignStyles": "Align styles",
    "editor.ai.passToStyleSegments": "Pass to style segments",
    "editor.ai.aligningStyles": "Aligning styles…",
    "editor.ai.alignStylesNeedsText": "Translate this cell before aligning styles",
    "editor.ai.alignStylesNeeded": "This cell needs Align styles",

    // — Remaining action-rail tooltips ————————————————————————————
    // AQU-2401: this one is no longer on the rail — it names the Play button
    // in the left validation gutter, beside the audio check.
    "editor.audio.play": "Play audio",
    "editor.audio.noRecordingNote": "Nothing recorded on this line to play",
    "editor.audio.ariaNoRecording": "{ref}: nothing recorded to play",
    "editor.cue.playFrom": "Play from this cue",
    // AQU-1118: the same button while this row's line is the one playing.
    "editor.cue.pause": "Pause",

    // — Expansion tab: health ————————————————————————————————————
    "editor.expansion.retrievalSupport": "Health",
    "editor.expansion.endorsements": plural({
      one: "{count} endorsement · health {percent}%",
      other: "{count} endorsements · health {percent}%",
    }),
    "editor.expansion.lowerSupport":
      "This line differs from similar validated lines in your project. Check its terms and wording.",
    "editor.expansion.betterSupport":
      "This line matches your project's validated lines well. A reviewer still needs to validate it.",

    // — Expansion tab: back-translation ————————————————————————————
    "editor.bt.label": "Back-translation",
    "editor.bt.explainTooltip":
      "A literal translation back into your source language so you can check the " +
      "meaning. Both AI and the word-for-word gloss can make mistakes, so compare " +
      "them against the original.",
    "editor.bt.needsAiTooltip":
      "Sign in or add an AI model in project settings to generate back-translations",
    "editor.bt.regenerateTooltip": "Regenerate back-translation",
    "editor.bt.regenerateAria": "Regenerate the back-translation",
    "editor.bt.editTooltip": "Edit the back-translation",
    "editor.bt.contributorRequired": "Contributor+ required to edit back-translations",
    "editor.bt.failed": "Back-translation failed",
    "editor.bt.translateFirst":
      "Translate this line first to generate a back-translation.",
    "editor.bt.staleWarning":
      "The translation changed after this back-translation was made.",
    "editor.bt.emptyPitch":
      "Generate a literal back-translation of this line to check its meaning against the source.",
    "editor.bt.readingItBack": "Generating back-translation…",
    "editor.bt.readItBack": "Generate back-translation",
    "editor.bt.needsAiHint":
      "Sign in or add an AI model in project settings to generate a back-translation.",
    "editor.bt.contributorCanGenerate":
      "A contributor can generate a back-translation.",
    "editor.bt.originAi": "AI back-translation",
    "editor.bt.originCorrected": "Hand-corrected",
    "editor.bt.freshLabel": "Matches this translation",
    "editor.bt.pairsDisagree": "Statistical gloss differs",
    "editor.bt.pairsLive":
      "Word-for-word gloss from your project's translations — updates as you work",
    "editor.bt.usePairsInstead": "Use this gloss",
    "editor.bt.statisticalGloss": "Statistical gloss",
    "editor.bt.statisticalGlossSub": "— word-for-word, from this project's translations",
    "editor.bt.glossDescriptor":
      "Word-for-word gloss built from this project's existing translations.",
    "editor.bt.aiHeading": "AI back-translation",
    "editor.bt.aiDescriptor":
      "Natural-sounding back-translation written by AI.",
    "editor.bt.glossNotEnoughPairs":
      "Translate a few more lines in this project to build a word-for-word gloss.",
    "editor.bt.glossLoading": "Checking readings against your project’s translations…",
    "editor.bt.glossError": "We couldn’t calculate readings for this line.",
    "editor.bt.exploreReadings": "Alternative readings and meaning",
    "editor.bt.semanticPrediction": "Semantic prediction (experimental)",
    "editor.bt.samePrediction": "The prediction matches the gloss above.",
    "editor.bt.noPrediction": "No sentence prediction for this line yet.",
    "editor.bt.otherSentences": "Other possible readings",
    "editor.bt.predictionWarning":
      "These suggestions can change the meaning. Check who did what, quantities and negatives.",
    "editor.bt.phraseReadings": "Possible phrase matches",
    "editor.bt.phraseGap": "An ellipsis (…) leaves room for other words.",
    "editor.bt.pairedExamples": plural(
      {
        one: "Together in {paired} of {total} example",
        other: "Together in {paired} of {total} examples",
      },
      "total",
    ),
    "editor.bt.stableLead": "One reading consistently leads",
    "editor.bt.sparseEvidence": "Few examples",
    "editor.bt.competingEvidence": "Competing readings",
    "editor.bt.fragileLead": "Top reading may change",
    "editor.bt.sharedEvidence": "Shared examples",
    "editor.bt.translatedWord": "Translated text",
    "editor.bt.computedGloss": "Computed gloss",
    "editor.bt.wordAlternatives": "Alternatives",
    "editor.bt.heatKey": "Stronger shading means more uncertainty",
    "editor.bt.inspect": "Select a word to compare readings.",
    "editor.bt.support": "{amount} model support",
    "editor.bt.supportNote":
      "Percentages show relative support among readings for each match. " +
      "They don’t measure accuracy.",
    "editor.bt.noOtherReadings": "No other readings for this wording.",
    "editor.bt.unscored": "No score",
    "editor.bt.glossDisclaimer":
      "Built from your project's existing translations without AI. " +
      "Early results can be rough. A question mark in brackets indicates an unresolved word.",
    "editor.bt.glossEditTooltip": "Correct this gloss",
    "editor.bt.glossEditAria": "Correct the statistical gloss",
    "editor.bt.glossCorrected": "Corrected by a translator",
    // AQU-2736: a person's work stays on screen and is named as theirs.
    "editor.bt.glossStaleWarning": "Corrected for an earlier version of the translation",
    "editor.bt.correctedHeading": "Back-translation (by a translator)",
    "editor.bt.correctedDescriptor": "Written or corrected by a translator. Automatic updates leave it alone.",
    "editor.bt.confirmReplaceCorrected": "A translator wrote this back-translation. Replace it with a new AI back-translation?",
    "editor.bt.glossEditHint":
      "Your correction replaces the gloss for everyone on this project, and " +
      "teaches these word choices to the glosses of other cells. Clear the box " +
      "to go back to the computed gloss.",
    "editor.bt.glossContributorRequired": "Contributor+ required to correct the gloss",
    "editor.bt.alignment": "Alignment",
    "editor.bt.inlineGenerating": "Back-translating…",
    "editor.bt.inlineStale": "Out of date",
    "editor.bt.inlineOpen": "Open the back-translation",

    // — Back-translation column ————————————————————————————————————
    "editor.btColumn.title": "Back-translation",
    "editor.btColumn.show": "Show the back-translation column",
    "editor.btColumn.hide": "Hide the back-translation column",
    "editor.btColumn.options": "Back-translation options",
    "editor.btColumn.about":
      "Translates each line back into the source language so you can check the meaning.",
    "editor.btColumn.liveLabel": "Update as translations change",
    "editor.btColumn.liveDescription":
      "For everyone on this project. Each saved translation is back-translated, which uses AI credits.",
    "editor.btColumn.liveMaintainerOnly": "Only a maintainer can change this.",
    "editor.btColumn.liveBadge": "Automatic",
    "editor.btColumn.fill": plural({
      one: "Back-translate {count} row",
      other: "Back-translate {count} rows",
    }),
    "editor.btColumn.fillHint":
      "Rows on this page with no back-translation, or one that is out of date. Hand-corrected ones are left alone.",
    "editor.btColumn.fillNone": "Every translated row on this page has a current back-translation.",
    "editor.btColumn.progress": plural({
      one: "{count} row left",
      other: "{count} rows left",
    }),
    "editor.btColumn.stop": "Stop",
    "editor.btColumn.cellGenerate": "Back-translate",
    "editor.btColumn.cellWaiting": "Waiting",
    "editor.btColumn.cellUpdate": "Update this back-translation",
    "editor.btColumn.cellRetry": "Try again",
    "editor.btColumn.cellText": "Back-translation text",
    "editor.btColumn.cellEditHint": "Your correction is kept and is never replaced automatically.",
    "editor.bt.alignmentSub": "— word-level source/target view",
    "editor.transcript.editTooltip": "Correct the transcript",
    "editor.transcript.editAria": "Correct the transcript",
    "editor.transcript.contributorRequired": "Contributor+ required to edit transcripts",

    // — Expansion tab: recording ————————————————————————————————
    "editor.expansion.recording": "Recording",
    "editor.cell.transcribeShort": "Transcribe",
    "editor.audio.noAudioYet": "No audio yet.",
    "editor.audio.recordShort": "Record",
    "editor.audio.heardLineAt": "Paired line · {range}",
    "editor.audio.heardLineShared": plural({
      one: "Shared with {count} other line — changing this recording updates that line too.",
      other: "Shared with {count} other lines — changing this recording updates those lines too.",
    }),

    // — Recording tab: the take that plays, and the others (2026-09-29) ————
    "editor.recordingTab.newTake": "New take",
    "editor.recordingTab.otherTakes": plural({
      one: "{count} other take",
      other: "{count} other takes",
    }),
    // AQU-1767 (Sam, 2026-10-14): a split take is one take made of pieces.
    "editor.recordingTab.splitInto": plural({
      one: "split in {count}",
      other: "split in {count}",
    }),
    "editor.recordingTab.cutAt": "Cut",
    "editor.recordingTab.pieces": plural({
      one: "{count} piece",
      other: "{count} pieces",
    }),
    // Decision 7 (Sam, 2026-10-22): a cut take takes no vote of its own.
    "editor.recordingTab.piecesApproved": plural({
      one: "{approved} of {count} piece validated",
      other: "{approved} of {count} pieces validated",
    }),
    // Slice 3A (Sam, Oct 29): the same count, shorter, for a row too narrow
    // for the whole sentence — first without "pieces", then as a fraction.
    "editor.recordingTab.piecesApprovedShort": plural({
      one: "{approved} of {count} validated",
      other: "{approved} of {count} validated",
    }),
    "editor.recordingTab.piecesApprovedTiny": "{approved}/{count}",
    "editor.recordingTab.matches": "Matches the text",
    "editor.recordingTab.differs": plural({
      one: "{count} word differs",
      other: "{count} words differ",
    }),
    "editor.recordingTab.stale": "Transcript out of date",
    "editor.recordingTab.notTranscribed": "Not transcribed",
    "editor.recordingTab.transcribedOnly": "Transcribed",
    "editor.recordingTab.noTextToCompare": "No text to compare",
    "editor.recordingTab.addedTrack": "Added track",
    "editor.recordingTab.sourceSection": "Source audio",
    "editor.recordingTab.noTakeYet": "No take yet",
    "editor.recordingTab.nonePlays": "No take plays for this line. Use one below, or make a new one.",

    // — Expansion tabs: issues and metadata ————————————————————————
    "editor.expansion.issues": "Issues",
    "editor.expansion.metadata": "Metadata",
    // AQU-2408: the cell's own label, typed in the cell's corner label slot.
    // Metadata, never a voice or a character (docs/decisions/0007).
    "editor.cellLabel.placeholder": "Add a label",
    "editor.cellLabel.inputAria": "Cell label",
    "editor.cellLabel.add": "Add label",
    "editor.cellLabel.edit": "Edit label",
    "editor.metadata.showOnCells": "Show {key} on cells",
    "editor.issues.none": "No check warnings on this line.",
    "editor.issues.waived": "Waived",
    "editor.issues.notYetValidated":
      "Not yet validated — confidence on this line is still low",

    // — Draft-a-whole-paragraph confirm dialog ——————————————————————
    "editor.paragraph.confirmTitle": "Draft this paragraph?",
    "editor.paragraph.confirmAll":
      "Draft this paragraph? {total} cells will be drafted as one unit.",
    "editor.paragraph.confirmPartial":
      "Draft this paragraph? {draftable} of {total} cells will be drafted; " +
      "already-validated cells are kept as-is.",
    "editor.paragraph.confirmAction": "Draft paragraph",

    // — Workspace navigation titles (AQU-914) — the back/forward history
    // popover and the workspace tab breadcrumb. Not editor-table strings, but
    // this pass's new keys are scoped to this namespace file; a dedicated
    // nav-history namespace is a reasonable follow-up once that ownership is
    // free (see src/lib/navigation/deriveTitle.ts).
    "editor.navTitle.home": "Home",
    "editor.navTitle.overview": "Overview",
    "editor.navTitle.adminConsole": "Admin console",
    "editor.navTitle.sharedWithYou": "Shared with you",
    "editor.navTitle.archivedProjects": "Archived projects",
    "editor.navTitle.assignedToMe": "Assigned to me",
    "editor.navTitle.organizationSettings": "Organization settings",
    "editor.navTitle.membersMatrix": "Members matrix",
    "editor.navTitle.members": "Members",
    // ── AQU-2740: strings that were hard-coded in English at the call site ──
    "editor.fileOptionsAria": "File options",
    "editor.navTitle.team": "Team",
    "editor.navTitle.teams": "Teams",
    "editor.navTitle.projectOverview": "Project overview",
    "editor.navTitle.editor": "Editor",
    "editor.navTitle.projectSettings": "Project settings",
    "editor.navTitle.checksAndRules": "Checks & rules",
    "editor.navTitle.voice": "Voice",
    "editor.navTitle.projectMembers": "Project members",

    // — Per-file sync status chip (WS connection to the sync-worker) ————
    "editor.sync.trafficHistory": "Upload and download activity over the past five minutes",
    "editor.sync.replyHistory": "Observed server replies over the past five minutes",
    "editor.sync.fiveMinutesAgo": "5 min ago",
    "editor.sync.historyHelp": "5-second averages. Gaps mean no reply was measured. History builds while this tab is open.",
    "editor.sync.activityNow": "Now",
    "editor.sync.pastFiveMinutes": "Past 5 min",
    "editor.sync.serverReply": "Server reply",
    "editor.sync.transferredTotal": "{amount} total",
    "editor.sync.averageReply": "{time} avg",
    "editor.sync.slowestReply": "Slowest reply: {time}",
    "editor.sync.replyJustNow": "Last reply just now",
    "editor.sync.requestCount": plural({ one: "{count} request", other: "{count} requests" }),
    "editor.sync.failureCount": plural({ one: "{count} failed", other: "{count} failed" }),
    "editor.sync.replySecondsAgo": plural({ one: "Last reply {count}s ago", other: "Last reply {count}s ago" }),
    "editor.sync.replyMinutesAgo": plural({ one: "Last reply {count}m ago", other: "Last reply {count}m ago" }),
    "editor.sync.connection": "Connection",
    "editor.sync.upload": "Upload",
    "editor.sync.download": "Download",
    "editor.sync.responseTime": "Response time",
    "editor.sync.ping": "Ping",
    "editor.sync.connectionDetails": "Connection details",
    "editor.sync.showDetails": "Show connection details",
    "editor.sync.qualityGood": "Good",
    "editor.sync.qualityFair": "OK",
    "editor.sync.qualitySlow": "Slow",
    "editor.sync.noActivity": "Idle",
    "editor.sync.waitingForActivity": "Waiting for activity",
    "editor.sync.activityHelp": "Sync traffic in this tab, not your internet speed. Small transfers are normal. Reply times include server work.",
    "editor.sync.live": "Live",
    "editor.sync.liveTooltip": "Live — all changes are saved to the server and syncing across devices",
    "editor.sync.syncing": "Syncing",
    "editor.sync.syncingTooltip": "Syncing — some changes are still being sent to the server",
    "editor.sync.retrying": "Retrying",
    "editor.sync.retryingTooltip":
      "Retrying — the last attempt to send your changes failed. Edits are saved locally and will be retried.",
    "editor.sync.reconnecting": "Reconnecting",
    "editor.sync.reconnectingTooltip":
      "Reconnecting — the live connection dropped. Edits are saved locally; changes from others may be delayed.",
    "editor.sync.connecting": "Connecting",
    "editor.sync.connectingTooltip": "Connecting to the sync server…",
    "editor.sync.offline": "Offline",
    "editor.sync.offlineTooltip": "Offline — changes are saved on this device and will sync when reconnected",
    "editor.sync.paused": "Paused",
    "editor.sync.pausedTooltip": "Sync paused while the tab is hidden — will resume when you return",
    "editor.sync.noFileOpen": "No file open",
    "editor.sync.noFileOpenTooltip": "Open a file to start editing and syncing",

    // — Outbox (unsynced local writes) status chip in the status bar ————
    // "N failed" is nav.outbox.failedCount (reused — same popover this chip
    // opens already uses it for the identical count).
    "editor.outbox.backlogLabel": "Sync backlog",
    "editor.outbox.queuedLabel": plural({ other: "Queued {count}" }),
    "editor.outbox.syncedLabel": "Synced",
    "editor.outbox.allSavedLabel": "All saved",
    "editor.outbox.failedTooltip": plural({
      one: "{count} change could not be synced after repeated attempts. Click to review.",
      other: "{count} changes could not be synced after repeated attempts. Click to review.",
    }),
    "editor.outbox.backlogTooltip":
      "Could not sync changes to the server. Edits are still saved locally. Click to review.",
    "editor.outbox.queuedTooltip": plural({
      one: "{count} change queued for server sync. Click to review.",
      other: "{count} changes queued for server sync. Click to review.",
    }),
    "editor.outbox.syncedTooltip": "All changes synced. Click to review pending changes.",
    "editor.outbox.allSavedTooltip": "Everything you changed so far is saved. New changes wait until you're back online.",
    "editor.outbox.savedLocallyLabel": plural({ other: "On device · {count}" }),
    "editor.outbox.savedLocallyTooltip": plural({
      one: "Saved on this device, {count} change not uploaded. It uploads when the server is reachable again.",
      other: "Saved on this device, {count} changes not uploaded. They upload when the server is reachable again.",
    }),
    "editor.outbox.syncTimes": "Last upload: {upload}. Last download: {download}.",
    "editor.outbox.never": "never",
    // Tauri desktop: the on-device store stopped saving (src/lib/offline/leader-watchdog.ts).
    "editor.outbox.notSavingLabel": "Not saving",
    "editor.outbox.notSavingTooltip": "Changes on this device aren't being saved. Restart the app to fix this.",
    // AQU-1391 — the repetition badge on a source row and its tooltip.
    "editor.repetition.badge": "Repetition ×{count}",
    "editor.repetition.tooltip": plural({
      one: "This source text appears {count} time in this file. Validating one fills the rest.",
      other: "This source text appears {count} times in this file. Validating one fills the rest.",
    }, "count"),
    "editor.repetition.applied": plural({
      one: "Applied to {count} repeated row",
      other: "Applied to {count} repeated rows",
    }, "count"),
    "editor.repetition.undo": "Undo",
    "editor.repetition.undoFailed": "Couldn't undo the changes to repeated rows.",
    // AQU-1486 — "Validate all repeated rows, or just this one?"
    "editor.repetition.choiceTitle": "Validate the repeated rows too?",
    "editor.repetition.choiceSingleBody": plural({
      one: "This text appears in {count} other row of this file. It gets this translation either way. Validate it now, or leave it to be validated later?",
      other: "This text appears in {count} other rows of this file. They get this translation either way. Validate them now, or leave them to be validated later?",
    }, "count"),
    "editor.repetition.choiceBulkBody": plural({
      one: "The rows you are validating repeat in {count} other row of this file. It gets the same translation either way. Validate it now, or leave it to be validated later?",
      other: "The rows you are validating repeat in {count} other rows of this file. They get the same translation either way. Validate them now, or leave them to be validated later?",
    }, "count"),
    "editor.repetition.choiceCapNote": plural({
      one: "The project's batch validation size leaves room to validate {count} of them. The rest are filled but not validated.",
      other: "The project's batch validation size leaves room to validate {count} of them. The rest are filled but not validated.",
    }, "count"),
    "editor.repetition.validateMore": plural({
      one: "Validate {count} more row",
      other: "Validate {count} more rows",
    }, "count"),
    "editor.repetition.justThisRow": "Just this row",
    "editor.repetition.justTheseRows": "Just these rows",
    "editor.repetition.dontAskAgain": "Don't ask again",
    "editor.repetition.dontAskAgainHelp": "To be asked again, use “Ask me each time” on the message that follows a validation.",
    "editor.repetition.validated": plural({
      one: "Validated {count} repeated row",
      other: "Validated {count} repeated rows",
    }, "count"),
    // AQU-2176 — the dialog that names them.
    "editor.repetition.validatedBody": plural({
      one: "This row was signed off with yours. Choose it to go to it.",
      other: "These rows were signed off with yours. Choose one to go to it.",
    }, "count"),
    "editor.repetition.validatedRowNumber": "Row {number}",
    "editor.repetition.unvalidatedRepeats": plural({
      one: "{count} repeated row has this text but isn't validated",
      other: "{count} repeated rows have this text but aren't validated",
    }, "count"),
    // AQU-2923 — an InDesign paragraph can read the same as another and still
    // be built differently. Auto-fill rebuilds the translation on each row's
    // own layout; where it cannot, the row keeps what it had.
    "editor.repetition.protectedSkipped": plural({
      one: "Left {count} repeated row as it was: its InDesign layout can't hold this translation.",
      other: "Left {count} repeated rows as they were: their InDesign layout can't hold this translation.",
    }, "count"),
    "editor.repetition.validateAll": "Validate all",
    "editor.repetition.askEachTime": "Ask me each time",
    "editor.repetition.validateFailed": "Couldn't validate the repeated rows.",
    "editor.repetition.bulkValidatedNote": plural({
      one: "Also validated {count} repeated row.",
      other: "Also validated {count} repeated rows.",
    }, "count"),
    "editor.repetition.bulkFilledNote": plural({
      one: "Filled {count} repeated row, which still needs validating.",
      other: "Filled {count} repeated rows, which still need validating.",
    }, "count"),
    "editor.repetition.bulkSkippedNote": plural({
      one: "Left {count} repeated row as it was, because the translations disagreed.",
      other: "Left {count} repeated rows as they were, because the translations disagreed.",
    }, "count"),
    // AQU-2177 — the same three outcomes as headings in the dialog that names
    // the rows, instead of sentences appended to a toast that counted them.
    "editor.repetition.bulkReportBody": "Choose a row to go to it.",
    "editor.repetition.bulkGroupValidated": plural({
      one: "Validated {count} repeated row",
      other: "Validated {count} repeated rows",
    }, "count"),
    "editor.repetition.bulkGroupFilled": plural({
      one: "Filled {count} repeated row, still needs validating",
      other: "Filled {count} repeated rows, still need validating",
    }, "count"),
    "editor.repetition.bulkGroupSkipped": plural({
      one: "Left {count} repeated row as it was (translations disagreed)",
      other: "Left {count} repeated rows as they were (translations disagreed)",
    }, "count"),
    "editor.repetition.conflictTitle": "These repeated rows disagree",
    "editor.repetition.conflictBody": plural({
      one: "Rows you are validating translate this source text in different ways. Which translation should the {count} other row get?",
      other: "Rows you are validating translate this source text in different ways. Which translation should the {count} other rows get?",
    }, "count"),
    "editor.repetition.conflictFrom": "From {rows}",
    "editor.repetition.conflictRowName": "row {number}",
    "editor.repetition.conflictSkip": "Skip: leave those rows as they are",
    "editor.repetition.conflictApplyToRest": "Do the same for the rest of this run",
    "editor.repetition.conflictApplyToRestHelp": "Uses the first or last row's translation, or skips, for every other disagreement in this run.",
    "editor.repetition.conflictConfirm": "Use this choice",
    // AQU-2426: importing and splitting recordings.
    "editor.splitLines.notSplitYet": "Not split into lines yet",
    "editor.splitLines.transcribe": "Transcribe…",
    "editor.splitLines.splitAtPauses": "Split at pauses",
    "editor.splitLines.whyNot": "Why you can't transcribe here",
    "editor.splitLines.menuItem": "Split into lines…",
    "editor.splitLines.clipDetails": "Source recording · {length}",
    "editor.splitLines.clipMenuLabel": "More for this recording",
    "editor.splitLines.title": "Split {name} into lines",
    "editor.splitLines.description": "Each part becomes its own line. Nothing changes until you press Split.",
    "editor.splitLines.where": "Where to split",
    "editor.splitLines.atPauses": "At pauses",
    "editor.splitLines.atPausesHint": "Free, and no AI. It cuts wherever the speaker stops.",
    "editor.splitLines.atSentences": "At sentences, with words",
    "editor.splitLines.atSentencesCost": "Transcribes it first: {requests}, {time}, {model}.",
    "editor.splitLines.atSentencesOnDevice": "Transcribes it first, on this device.",
    "editor.splitLines.requestCount": plural({ one: "{count} request", other: "about {count} requests" }),
    "editor.splitLines.aboutLower": "about {length}",
    "editor.splitLines.atSentencesDone": plural({ one: "Transcribed: {count} sentence found.", other: "Transcribed: {count} sentences found." }),
    "editor.splitLines.atSentencesWhat": "Finds where each sentence ends from its words and writes them into each line.",
    "editor.splitLines.whatInfo": "About At sentences, with words",
    "editor.splitLines.lineCount": plural({ one: "{count} line", other: "{count} lines" }),
    "editor.splitLines.lineRange": "{min} to {max} seconds each",
    "editor.splitLines.eachWithWords": "each with its words",
    "editor.splitLines.clickToHear": "Click a part to hear it.",
    "editor.splitLines.previewLabel": "Where the recording will be split",
    "editor.splitLines.partLabel": "Part {number}, {start} to {end}",
    "editor.splitLines.splitInto": plural({ one: "Split into {count} line", other: "Split into {count} lines" }),
    "editor.splitLines.transcribePreview": "Transcribe and preview",
    "editor.splitLines.cutsAfterWords": "The cuts show here once the words are in. If you cancel then, the words stay on the line.",
    "editor.splitLines.keepsLine": "A translation or takes already on this line stay on the first new line.",
    "editor.splitLines.reading": "Reading the recording…",
    "editor.splitLines.transcribing": "Transcribing…",
    "editor.splitLines.waiting": "Waiting at the transcription limit; it carries on by itself.",
    "editor.splitLines.noPauses": "No pauses were found, so it stays one line.",
    "editor.splitLines.readFailed": "Couldn't read this recording: {reason}",
    "editor.splitLines.cannotRead": "This recording isn't stored in the project, so it can't be split here.",
    "editor.splitLines.done": plural({ one: "Split {name} into {count} line.", other: "Split {name} into {count} lines." }),
    "editor.splitLines.undo": "Undo",
    "editor.splitLines.failed": "Couldn't split {name}. {reason}",
    "editor.splitLines.importTranscribing": "Transcribing {name} to find its lines…",
    "editor.splitLines.importDone": plural({ one: "Transcribed {name}: {count} line.", other: "Transcribed {name} into {count} lines." }),
    "editor.splitLines.importNoWords": "No words were found in {name}, so it stays one line.",
    "editor.splitLines.importFailed": "Couldn't transcribe {name}, so it stays one line. {reason}",
    "editor.splitLines.textStayed": "Its text is still on the first line: there were no word times to share it out by.",
    "editor.splitLines.textStayedNoMatch": "Its text is still on the first line: it was changed too much after its words were timed to be shared out by those times.",
    "editor.splitLines.undoWaits": "Undo will run as soon as the split has finished saving.",
    "editor.splitLines.noPermission": "You don\u2019t have permission to split lines here.",
    "editor.history.stepSplitLines": "Split into lines",
    // AQU-3025
    "editor.audio.unavailableNoBrowser": "Recording unavailable — Browser API unavailable",
    "editor.audio.unavailableNoRecorder": "Recording unavailable — MediaRecorder not supported in this browser",
    "editor.audio.unavailableNoMicrophone": "Recording unavailable — Microphone API not exposed — this can happen in Tauri without mic entitlement, or in non-HTTPS contexts",
    "editor.attachments.offline": "You're offline — attachments can't be saved without a connection. Reconnect and try again.",
    "editor.attachments.emptyFile": "That file is empty.",
    "editor.attachments.unsupportedType": "That file type isn't supported — attach a PNG, JPEG, GIF, WebP, AVIF or PDF.",
    "editor.attachments.tooLarge": "That file is {size} MB — the limit is {limit} MB. Try a smaller image.",
    // AQU-3025: toasts and errors that ProjectWorkspace.tsx and EditorTable.tsx
    // used to build in English.
    "editor.characters.changeOffline": "Characters can't be changed while offline.",
    "editor.characters.importOffline": "Characters can't be imported while offline.",
    "editor.characters.clearOffline": "Characters can't be cleared while offline.",
    "editor.characters.removing": plural({ one: "Removing \"{name}\" from {count} line…", other: "Removing \"{name}\" from {count} lines…" }),
    "editor.characters.removingProgress": "Removing \"{name}\" — {done} of {total}…",
    "editor.characters.removedSaving": "\"{name}\" removed — saving to the server…",
    "editor.characters.removeFailed": "Couldn't remove the character: {reason}",
    "editor.characters.removedCastFailed": "Character removed, but the cast assignments could not be updated.",
    "editor.characters.removed": plural({ one: "Removed \"{name}\" from {count} line.", other: "Removed \"{name}\" from {count} lines." }),
    "editor.characters.clearOneFailed": "Couldn't clear the character.",
    "editor.characters.savingDecisions": plural({ one: "Saving {count} decision…", other: "Saving {count} decisions…" }),
    "editor.characters.savingDecisionsProgress": "Saving decisions — {done} of {total}…",
    "editor.characters.decisionsSaved": plural({ one: "{count} decision saved.", other: "{count} decisions saved." }),
    "editor.characters.decisionsFailed": "Couldn't save that: {reason}",
    "editor.characters.undoingDecisions": plural({ one: "Undoing {count} decision…", other: "Undoing {count} decisions…" }),
    "editor.characters.undoingDecisionsProgress": "Undoing decisions — {done} of {total}…",
    "editor.characters.decisionsUndone": "Every character decision was undone — the disagreements are back in the list.",
    "editor.characters.undoDecisionsFailed": "Couldn't reset: {reason}",
    "editor.characters.assigning": plural({ one: "Assigning {count} character…", other: "Assigning {count} characters…" }),
    "editor.characters.assigningProgress": "Assigning characters — {done} of {total}…",
    "editor.characters.assignedSaving": plural({ one: "{count} character assigned — saving to the server…", other: "All {count} characters assigned — saving to the server…" }),
    "editor.characters.importFailed": "Couldn't import the characters: {reason}",
    "editor.characters.importedCastFailed": "Characters imported, but the cast list could not be updated.",
    "editor.characters.peopleCount": plural({ one: "{count} person", other: "{count} people" }),
    "editor.characters.castAdded": plural({ one: "{count} added to the cast", other: "{count} added to the cast" }),
    "editor.characters.linesImported": plural({ one: "{count} line now carries a character — {people}.", other: "{count} lines now carry a character — {people}." }),
    "editor.characters.linesImportedNewVoices": plural({ one: "{count} line now carries a character — {people}, {added}.", other: "{count} lines now carry a character — {people}, {added}." }),
    "editor.characters.cuesImported": plural({ one: "{count} cue now carries a character — {people}.", other: "{count} cues now carry a character — {people}." }),
    "editor.characters.cuesImportedNewVoices": plural({ one: "{count} cue now carries a character — {people}, {added}.", other: "{count} cues now carry a character — {people}, {added}." }),
    "editor.characters.rowsSkipped": plural({ one: "{count} row skipped as unspoken text.", other: "{count} rows skipped as unspoken text." }),
    "editor.characters.noneLines": "There were no characters on the subtitle lines to clear.",
    "editor.characters.clearingLines": plural({ one: "Clearing {count} subtitle line…", other: "Clearing {count} subtitle lines…" }),
    "editor.characters.clearingLinesProgress": "Clearing subtitle lines — {done} of {total}…",
    "editor.characters.clearedLinesSaving": plural({ one: "{count} subtitle line cleared — saving to the server…", other: "All {count} subtitle lines cleared — saving to the server…" }),
    "editor.characters.clearedLines": plural({ one: "Cleared the characters on {count} subtitle line.", other: "Cleared the characters on {count} subtitle lines." }),
    "editor.characters.noneCues": "There were no characters on the cues to clear.",
    "editor.characters.clearingCues": plural({ one: "Clearing {count} cue…", other: "Clearing {count} cues…" }),
    "editor.characters.clearingCuesProgress": "Clearing cues — {done} of {total}…",
    "editor.characters.clearedCuesSaving": plural({ one: "{count} cue cleared — saving to the server…", other: "All {count} cues cleared — saving to the server…" }),
    "editor.characters.clearedCues": plural({ one: "Cleared the characters on {count} cue.", other: "Cleared the characters on {count} cues." }),
    "editor.characters.clearFailed": "Couldn't clear the characters: {reason}",
    "editor.characters.clearedCastFailed": "Characters cleared, but the cast assignments could not be updated.",
    "editor.audioCues.updateOffline": "Audio cues can't be updated while offline.",
    "editor.audioCues.updating": plural({ one: "Updating {count} audio cue…", other: "Updating {count} audio cues…" }),
    "editor.audioCues.updatingProgress": "Updating audio cues — {done} of {total}…",
    "editor.audioCues.updatedSaving": plural({ one: "{count} cue edit made — saving to the server…", other: "All {count} cue edits made — saving to the server…" }),
    "editor.audioCues.updateFailed": "Couldn't update the cues: {reason}",
    "editor.audioCues.pairingProgress": "Pairing the new cues — {done} of {total}…",
    "editor.audioCues.pairingUnfinished": "The cues are updated, but pairing them didn't finish.",
    "editor.audioCues.nothingChanged": "Nothing needed changing.",
    "editor.audioCues.changeRetimed": plural({ one: "retimed {count}", other: "retimed {count}" }),
    "editor.audioCues.changeAdded": plural({ one: "added {count}", other: "added {count}" }),
    "editor.audioCues.changeRemoved": plural({ one: "removed {count}", other: "removed {count}" }),
    "editor.audioCues.changePairings": plural({ one: "changed {count} pairing", other: "changed {count} pairings" }),
    "editor.audioCues.updated": "Audio cues updated — {changes}.",
    "editor.audioCues.recordingsUnreachable": plural({ one: "{count} recording is no longer reachable.", other: "{count} recordings are no longer reachable." }),
    "editor.audioCues.recordingsKept": plural({ one: "The {count} recording stayed attached.", other: "All {count} recordings stayed attached." }),
    "editor.audioCues.repairedSame": "The pairings came out the same.",
    "editor.audioCues.repaired": plural({ one: "Re-paired the cues — changed {count} pairing.", other: "Re-paired the cues — changed {count} pairings." }),
    "editor.audioCues.repairFailed": "Couldn't re-pair the cues.",
    "editor.audioCues.pairingSaveFailed": "Couldn't save that pairing.",
    "editor.audioCues.moveFailed": "Couldn't move that cue.",
    "editor.audioCues.noPairedLine": "No line is paired with this line yet.",
    "editor.subtitles.noClip": "That file has no clip to take subtitles from.",
    "editor.subtitles.alreadyExtracted": "That file already has source lines — extracting again would duplicate them.",
    "editor.subtitles.extracting": plural({ one: "Extracting {count} cue…", other: "Extracting {count} cues…" }),
    "editor.captions.saveFailed": "Couldn't save caption timing.",
    "editor.timing.lockedProject": "The timings are locked for this project.",
    "editor.timing.modeChangeFailed": "Couldn't change the timing mode: {reason}",
    "editor.timing.modeOffline": "The timing mode can't be changed while offline.",
    "editor.video.linkSaveFailed": "Could not save the video link.",
    "editor.validation.changeSaveFailed": "Couldn't save this validation change.",
    "editor.direction.localOnly": "Direction applied locally only — saving project-wide needs a maintainer.",
    "editor.backTranslation.saveFailed": "Couldn't save the back-translation locally — copy your text and reload.",
    "editor.backTranslation.glossSaveFailed": "Couldn't save the gloss correction locally — copy your text and reload.",
    "editor.backTranslation.empty": "The model returned an empty back-translation.",
    "editor.cell.saveFailed": "Couldn't save this change locally — copy your text and reload.",
    "editor.draft.outdatedRetry": "The draft was outdated by another change to this cell and was not saved — try again",
    "editor.draft.outdated": "The draft was outdated by another change and was not saved",
    "editor.draft.noPermission": "You do not have permission to commit target cells",
    "editor.draft.laneArchived": "{lane} is archived and is read-only.",
    "editor.draft.notPrepared": "The draft could not be prepared",
    "editor.draft.cellRemoved": "This cell was removed while the draft was generating, so it was not saved",
    "editor.draft.refused": "The server refused this draft ({status})",
    "editor.file.renameFailed": "Rename failed",
    "editor.file.renameFailedReason": "Rename failed: {reason}",
    "editor.tracks.renameFailed": "Couldn't rename the track: {reason}",
    "editor.tracks.addFailed": "Couldn't add the track: {reason}",
    "editor.tracks.lineLengthsFailed": "Couldn't change whether the track sets line lengths: {reason}",
    "editor.tracks.colourFailed": "Couldn't change the colour: {reason}",
    "editor.tracks.volumeFailed": "Couldn't change the track's volume: {reason}",
    "editor.tracks.leaveFolderFailed": "Couldn't take the track out of its folder: {reason}",
    "editor.tracks.moveFailed": "Couldn't move the track: {reason}",
    "editor.tracks.makeFolderFailed": "Couldn't make the folder: {reason}",
    "editor.tracks.undoFailed": "Couldn't undo the track change: {reason}",
    "editor.tracks.orderOffline": "Track order can't be changed while offline.",
    "editor.tracks.deleteRefused": "The track wasn't deleted: {reason}",
    "editor.tracks.deleteNotPermitted": "The track wasn't deleted: not permitted",
    "editor.tracks.deleteNotNow": "The track couldn't be deleted just now — its recordings were left alone.",
    "editor.tracks.deletePartial": "The track was deleted, but some of its recordings were not: {reason}",
    "editor.tracks.deleteFailed": "Couldn't delete the track: {reason}",
    // AQU-3025: BookHealthSpine.tsx, one whole message per state of a square.
    "editor.bookHealth.cellExcluded": "Cell {number}: heading — not counted toward progress",
    "editor.bookHealth.cellAudioValidated": "Cell {number}: audio validated",
    "editor.bookHealth.cellRecorded": "Cell {number}: recorded, awaiting audio validation",
    "editor.bookHealth.cellValidated": "Cell {number}: human validated",
    "editor.bookHealth.cellAiDraft": "Cell {number}: AI draft, not validated yet",
    "editor.bookHealth.cellTranslated": "Cell {number}: translated, not validated yet",
    "editor.bookHealth.cellUntranslated": "Cell {number}: untranslated",
    "editor.bookHealth.cellTextValidatedRecordingApproved": "Cell {number}: text validated; recording validated",
    "editor.bookHealth.cellTextValidatedRecorded": "Cell {number}: text validated; recorded, not validated yet",
    "editor.bookHealth.cellTextValidatedNotRecorded": "Cell {number}: text validated; not recorded yet",
    "editor.bookHealth.cellAiDraftRecordingApproved": "Cell {number}: AI draft, not validated yet; recording validated",
    "editor.bookHealth.cellAiDraftRecorded": "Cell {number}: AI draft, not validated yet; recorded, not validated yet",
    "editor.bookHealth.cellAiDraftNotRecorded": "Cell {number}: AI draft, not validated yet; not recorded yet",
    "editor.bookHealth.cellTranslatedRecordingApproved": "Cell {number}: translated, not validated yet; recording validated",
    "editor.bookHealth.cellTranslatedRecorded": "Cell {number}: translated, not validated yet; recorded, not validated yet",
    "editor.bookHealth.cellTranslatedNotRecorded": "Cell {number}: translated, not validated yet; not recorded yet",
    "editor.bookHealth.cellNoTextRecordingApproved": "Cell {number}: recording validated; no text yet",
    "editor.bookHealth.cellNoTextRecorded": "Cell {number}: recorded, not validated yet; no text yet",
    "editor.bookHealth.cellNoTextNotRecorded": "Cell {number}: not recorded yet; no text yet",
    "editor.bookHealth.cellWithWarning": "{cell} · automatic warning",
    // AQU-3025: the automatic checks' reasons (fastiso-mapping.ts, HealthRibbon.tsx).
    "editor.health.noteStandsOut": "stands out from how this project translates similar lines",
    "editor.health.noteForeignScript": "uses characters from another script",
    "editor.health.noteUntranslated": "looks like an untranslated source word",
    "editor.health.noteNumberMismatch": "number does not match the source",
    "editor.health.notePossibleTypo": "possible typo",
    "editor.health.noteTermMismatch": "word does not match how this project usually translates this source",
    "editor.health.noteRepeated": "repeated wording",
    "editor.health.noteWordOrder": "word order is unusual for this project",
    "editor.health.noteSpelling": "spelling is unusual for this project",
    "editor.health.notePhrasing": "phrasing is unusual for this project",
    "editor.health.noteTypoFix": "possible typo — try “{fix}”",
    "editor.health.noteRepeatedFix": "repeated wording — consider removing the duplicate",
    "editor.health.wordNote": "“{word}”: {note}",
    "editor.health.wordNoteInline": "“{word}” ({note})",
    "editor.health.phraseStandsOut": "“{phrase}” stands out from similar lines in this project",
    "editor.health.phraseStandsOutShort": "“{phrase}” stands out from similar lines",
    "editor.health.signalWording": "Wording to check",
    "editor.health.signalWords": "Words to check",
    "editor.health.signalMissingTerm": "Missing project term",
    "editor.health.signalPhrase": "Phrase to check",
    "editor.health.signalConsistency": "Consistency note",
    "editor.health.signalNaturalness": "Naturalness note",
    "editor.health.checkOne": "Check {hint}",
    "editor.health.checkTwo": "Check {first} and {second}",
    "editor.health.hintOverallMatch": "overall match with similar lines in this project",
    "editor.health.hintWordChoices": "word choices compared with this project",
    "editor.health.hintMissingOrExtra": "missing or extra content compared with the source",
    "editor.health.hintPhraseOrder": "phrase order compared with the source",
    "editor.health.hintNegation": "negation or emphasis compared with the source",
    "editor.health.hintRareWords": "words that rarely appear in similar contexts",
    "editor.health.hintSpellingNumbers": "spelling, numbers, or punctuation",
    "editor.health.hintLengthFlow": "length and flow compared with this project",
    "editor.health.hintCrossCheck": "cross-check against similar lines in this project",
    "editor.health.hintWordFrequency": "word frequency pattern compared with this project",
    "editor.health.hintSpellingPatterns": "spelling patterns compared with this project",
    "editor.health.hintUnusualWording": "unusual wording for this project",
    "editor.health.hintUnusualCombinations": "unusual word combinations for this project",
    "editor.health.hintSentenceStructure": "sentence structure compared with this project",
    "editor.health.hintPhrasingFlow": "phrasing flow compared with this project",
    "editor.health.hintWordPairing": "word pairing compared with this project",
    "editor.health.hintCharacterFlow": "character flow compared with this project",
    "editor.health.ribbonMajorIssue": "{line} · major automatic issue",
    "editor.health.ribbonIssue": "{line} · automatic issue",
    "editor.health.majorIssue": "Major automatic issue",
    "editor.health.issue": "Automatic issue",
    // AQU-3025: why the text is read-only (useProjectPermissions.ts).
    "editor.readOnly.reviewer": "Viewing as reviewer — you can validate and comment",
    "editor.readOnly.commenter": "Viewing as commenter — you can comment",
    "editor.readOnly.viewer": "Viewing as viewer — read only",
    "editor.readOnly.laneArchived": "{lane} is archived — read-only. You can still read, search, export and comment.",
    "editor.readOnly.door43Source": "Source is synced from Door43 — a maintainer can detach it in Project Settings.",
    // AQU-3025: blocked edits in InDesign cells (idml-editor.ts), by diagnostic code.
    "editor.idml.anchorsInvalid": "The IDML formatting anchors are invalid.",
    "editor.idml.anchorMissing": "This edit would remove protected InDesign formatting. Undo the change or re-import the IDML.",
    "editor.idml.anchorDuplicated": "This edit would duplicate protected InDesign formatting. Paste text inside an existing formatting slot.",
    "editor.idml.anchorReordered": "Protected InDesign formatting cannot be reordered.",
    "editor.idml.newerMetadata": "This IDML cell uses a newer metadata version. Update Aquilla before editing it.",
    "editor.idml.unsupportedMetadata": "This IDML cell has unsupported formatting metadata and must be re-imported.",
    // AQU-3025: timeline names and video controls that were English.
    "editor.timeline.trackTargetText": "Target text",
    "editor.timeline.trackSourceCues": "Source cues",
    "editor.timeline.trackDefault": "Track",
    "editor.timeline.trackDefaultNumbered": "Track {number}",
    "editor.timeline.folderDefaultNumbered": "Folder {number}",
    "editor.timeline.laneTargetTextSub": "text · translated",
    "editor.timeline.laneFolderSub": "group",
    "editor.timeline.filmOwnSound": "the film's own sound",
    "editor.timeline.captionsOnVideo": "On video",
    "editor.timeline.captionsInBar": "In bar",
    "editor.timeline.filmAudioNamed": "Film audio: {name}",
    "editor.timeline.takeRecorded": "Recorded take",
    "editor.timeline.takeLength": "{seconds}s",
    "editor.timeline.takeLengthRatio": "{seconds}s — {ratio}× the original",
    "editor.milestone.frameRange": "Frames {range}",
    "editor.milestone.segmentCount": plural({ one: "{count} segment", other: "{count} segments" }),
    "editor.milestone.label.slideTitled": "Slide {number}: {title}",
    "editor.note.footnoteTooltip": "Footnote: {text}",
    "editor.note.footnoteTooltipRef": "Footnote {ref}: {text}",
    "editor.note.footnoteRef": "Footnote {ref}",
    "editor.sync.liveSynced": "Live · synced {ago}",
    // AQU-3025: an edit made in the agent workbench or an extension was refused.
    "editor.agentCommit.readOnly": "This project is read-only.",
    "editor.agentCommit.roleCannotEdit": "Your project role cannot edit translations.",
    "editor.agentCommit.cellGone": "This cell is no longer available in the open file.",
    "editor.agentCommit.lockedBy": "{name} is editing this cell.",
  },
  context: {
    _context: {
      description:
        "The translation editor — the source/target editing table and everything " +
        "attached to a row: the action rail, the expansion tabs, the audio and " +
        "timeline lenses, footnotes, and the reference sidebars. Strings here are " +
        "inline controls, tooltips and status words rendered immediately beside " +
        "translation text, so they compete for horizontal space with the content " +
        "the user is actually reading. Prefer the shortest wording that stays " +
        "unambiguous, and keep imperative verbs imperative — many of these are " +
        "both the visible label and the screen-reader name of the same button.",
      screenshot: "editor-table",
    },
    keys: {
      "editor.fileOptionsAria": {
        description:
          "Screen-reader name of the '⋯' icon button in the open file's toolbar that opens a menu of actions for the whole file (rename, export, and so on). Not visible text.",
      },
      // AQU-646, keyed 2026-08-20. Only the two classes that require their own
      // entry — a placeholder and an accessibility name; the rest of that batch
      // inherits the namespace description above.
      // AQU-1391. Both carry a placeholder, so both need their own entry.
      // AQU-2835: count-governed, with a placeholder, so it needs its own entry.
      "editor.evenOut.tooSlow": {
        description:
          "A notice after Even out loudness, when some takes could not be " +
          "downloaded because the connection stalled or dropped. Those takes keep " +
          "their own volume. Plain and calm: the person did nothing wrong, and " +
          "trying again on a better connection fixes it.",
        placeholders: {
          count: "How many takes could not be measured. 1 or more.",
        },
      },
      "editor.repetition.badge": {
        description:
          "A compact badge on a source row saying its source text is not unique " +
          "in this file. The multiplication sign is deliberate — it reads as " +
          "'times N' and keeps the badge to a few characters beside the " +
          "translation text. Keep it short; a long form will crowd the row.",
        placeholders: {
          count: "How many cells in this file share this source text, counting this one. Always 2 or more.",
        },
      },
      "editor.repetition.tooltip": {
        description:
          "Hover explanation for the repetition badge. Says both the fact (the " +
          "text recurs) and the consequence (validating one row fills the " +
          "others), because the consequence is what the translator needs to " +
          "know before they click validate.",
        placeholders: {
          count: "How many cells in this file share this source text, counting this one. Always 2 or more.",
        },
      },
      "editor.repetition.applied": {
        description:
          "Toast confirming a validation also filled in that many other rows " +
          "with the same source text. Paired with an Undo action, so it reads " +
          "as a report of something already done, not a question.",
        placeholders: {
          count: "How many other cells received the translation. Always 1 or more.",
        },
      },
      // AQU-1486 — the "validate the repeated rows too?" dialog, its toasts,
      // and the bulk-run conflict picker. Each carries a placeholder.
      "editor.repetition.choiceSingleBody": {
        description:
          "Body of a dialog shown right after the user validated one row whose " +
          "source text repeats elsewhere in the file. The other rows receive the " +
          "same translation whatever the user picks; the question is only whether " +
          "they are also marked validated now or left for someone to validate later.",
        placeholders: {
          count: "How many other rows share this source text and would be validated. Always 1 or more.",
        },
      },
      "editor.repetition.choiceBulkBody": {
        description:
          "Body of the same dialog when the user validated many rows at once " +
          "(a selection, or a whole-file batch). Some of those rows repeat in " +
          "rows outside the run; those rows receive the matching translation " +
          "either way, and the question is whether to validate them too.",
        placeholders: {
          count: "How many rows outside the run would receive a translation and be validated. Always 1 or more.",
        },
      },
      "editor.repetition.choiceCapNote": {
        description:
          "Extra line in the bulk dialog when the project limits how many rows " +
          "one batch validation may validate. Only part of the repeated rows fit " +
          "under that limit; the others still receive the translation but stay " +
          "unvalidated.",
        placeholders: {
          count: "How many of the repeated rows can still be validated under the limit. Always 1 or more.",
        },
      },
      "editor.repetition.validateMore": {
        description:
          "Primary button of the dialog: validate the repeated rows as well as " +
          "the row(s) the user already validated. A button label — keep it short.",
        placeholders: {
          count: "How many additional rows the button validates. Always 1 or more.",
        },
      },
      "editor.repetition.validated": {
        description:
          "Title of the dialog confirming that the repeated rows were filled in " +
          "and marked validated. The dialog lists those rows and carries Undo, " +
          "Done, and sometimes 'Ask me each time'.",
        placeholders: {
          count: "How many repeated rows were validated. Always 1 or more.",
        },
      },
      "editor.repetition.validatedBody": {
        description:
          "Body of that dialog, under the title. Explains that these rows were " +
          "validated as a side effect of the row the reviewer validated " +
          "themselves, and that each listed row is clickable and jumps the " +
          "editor to it. 'Signed off' means 'marked as validated'.",
      },
      "editor.repetition.validatedRowNumber": {
        description:
          "Label for one listed row in that dialog: the row's position in the " +
          "file, as the editor's left gutter numbers it. Sits beside the row's " +
          "reference or timecode, so keep it very short.",
        placeholders: {
          number: "The row's number in the file, already formatted. Never empty.",
        },
      },
      "editor.repetition.protectedSkipped": {
        description:
          "Toast after repetition auto-fill, naming rows it deliberately did " +
          "not fill. The rows repeat the same sentence, but their InDesign " +
          "(IDML) paragraph is put together differently — a line break or a " +
          "locked run the other row has not — so the translation could not be " +
          "placed without breaking the layout, and the row was left unchanged. " +
          "'InDesign' is Adobe's product name: keep it as is.",
        placeholders: {
          count: "How many repeated rows were left unchanged. Always 1 or more.",
        },
      },
      "editor.repetition.unvalidatedRepeats": {
        description:
          "Toast after a typed translation, when the repeated rows already hold " +
          "the same text but nobody has validated them. Paired with a " +
          "'Validate all' button.",
        placeholders: {
          count: "How many repeated rows are waiting for validation. Always 1 or more.",
        },
      },
      "editor.repetition.bulkValidatedNote": {
        description:
          "Sentence appended to the summary toast of a bulk validation, saying " +
          "rows outside the selection were validated as well because they repeat " +
          "a validated row's source text.",
        placeholders: {
          count: "How many repeated rows were also validated. Always 1 or more.",
        },
      },
      "editor.repetition.bulkFilledNote": {
        description:
          "Sentence appended to the summary toast of a bulk validation, saying " +
          "rows outside the selection received a translation but were not " +
          "validated and still need someone to validate them.",
        placeholders: {
          count: "How many repeated rows were filled but not validated. Always 1 or more.",
        },
      },
      "editor.repetition.bulkSkippedNote": {
        description:
          "Sentence appended to the summary toast of a bulk validation, saying " +
          "some repeated rows were left untouched because the validated rows " +
          "disagreed about their translation and the user chose to skip them.",
        placeholders: {
          count: "How many repeated rows were left unchanged. Always 1 or more.",
        },
      },
      "editor.repetition.bulkReportBody": {
        description:
          "Body of the dialog that reports a bulk validation, used when the run " +
          "itself had nothing more to say than its title. Tells the user the " +
          "listed rows below are clickable and jump the editor to them.",
      },
      "editor.repetition.bulkGroupValidated": {
        description:
          "Heading over one group of rows in that dialog: rows outside the run " +
          "that were validated as well, because they repeat a validated row's " +
          "source text. The rows follow as a list. Keep it short.",
        placeholders: {
          count: "How many repeated rows are listed under this heading. Always 1 or more.",
        },
      },
      "editor.repetition.bulkGroupFilled": {
        description:
          "Heading over one group of rows in that dialog: rows outside the run " +
          "that received the translation but were not validated, so someone " +
          "still has to validate them. The rows follow as a list. Keep it short.",
        placeholders: {
          count: "How many repeated rows are listed under this heading. Always 1 or more.",
        },
      },
      "editor.repetition.bulkGroupSkipped": {
        description:
          "Heading over one group of rows in that dialog: rows left untouched " +
          "because the validated rows disagreed about their translation and the " +
          "user chose to skip them. The rows follow as a list. Keep it short.",
        placeholders: {
          count: "How many repeated rows are listed under this heading. Always 1 or more.",
        },
      },
      "editor.repetition.conflictBody": {
        description:
          "Body of a dialog in a bulk validation: two or more of the rows being " +
          "validated share a source text but hold different translations, so " +
          "the user picks which translation the remaining rows with that source " +
          "receive. The options follow as a list.",
        placeholders: {
          count: "How many rows would receive the chosen translation. Always 1 or more.",
        },
      },
      "editor.repetition.conflictFrom": {
        description:
          "Small caption under one translation option in the conflict dialog, " +
          "naming which validated rows hold that translation.",
        placeholders: {
          rows: "A list of row names, already joined, e.g. 'row 3 and row 7' or 'GEN 1:1 and GEN 2:4'.",
        },
      },
      "editor.repetition.conflictRowName": {
        description:
          "How one row is named inside the conflict dialog's caption when it has " +
          "no reference of its own. Lower-case because it is joined into a list " +
          "inside a sentence.",
        placeholders: {
          number: "The row's number in the editor table's # column.",
        },
      },
      "editor.row.draftSearching": {
        description:
          "Screen-reader-only live-region announcement while an AI draft is " +
          "being prepared for one row: it is looking up similar past " +
          "translations. Never visible. Leads with the row's reference so a " +
          "listener knows which line is speaking.",
        placeholders: {
          cellRef: "The row's reference, e.g. a verse or cue id.",
        },
      },
      "editor.row.draftGenerating": {
        description:
          "Screen-reader-only live-region announcement while an AI draft is " +
          "being written for one row. Never visible. Leads with the row's " +
          "reference so a listener knows which line is speaking.",
        placeholders: {
          cellRef: "The row's reference, e.g. a verse or cue id.",
        },
      },
      "editor.row.aligningStyles": {
        description:
          "Screen-reader-only live-region announcement while Align styles is " +
          "moving this row's existing translation into the source's bold and " +
          "italic runs. Never visible. It is not a new translation. Leads with " +
          "the row's reference so a listener knows which line is speaking.",
        placeholders: {
          cellRef: "The row's reference, e.g. a verse or cue id.",
        },
      },
      "editor.row.draftPreviewReady": {
        description:
          "Screen-reader-only live-region announcement when an AI draft is ready " +
          "to look at. Never visible. Leads with the row's reference so a " +
          "listener knows which line is speaking.",
        placeholders: {
          cellRef: "The row's reference, e.g. a verse or cue id.",
        },
      },
      "editor.timeline.gutterReorderAria": {
        description:
          "Screen-reader name of the timeline's track-name gutter, which is a " +
          "reorderable list. Names the list and states both ways to reorder it. " +
          "Never visible.",
      },
      "editor.timeline.trackMenuAria": {
        description:
          "Screen-reader name of the '…' button on a timeline track's row, " +
          "which opens the same options right-clicking the track does. Never " +
          "visible — the button is an icon.",
        placeholders: { name: "The track's name, as the user set it." },
      },
      "editor.timeline.deleteTrackTitle": {
        description:
          "Title of the confirmation asked before deleting a timeline track. " +
          "Deleting really deletes: the recordings on the track go with it.",
        placeholders: { name: "The track's name, as the user set it." },
      },
      "editor.timeline.deleteTracksTitle": {
        description:
          "The same confirmation when SEVERAL selected timeline tracks are " +
          "being deleted at once, where naming them all would not fit. The " +
          "line beneath states how many recordings go with them.",
        placeholders: { count: "How many tracks are being deleted; it also selects the plural form." },
      },
      "editor.timeline.trackColorCount": {
        description:
          "Submenu label when several timeline tracks are selected at once. " +
          "The count is how many of the selected tracks can actually take a " +
          "colour — source rows cannot — so it may be fewer than are selected.",
        placeholders: { count: "How many tracks will be recoloured; it also selects the plural form." },
      },
      "editor.timeline.trackNewFolderFromCount": {
        description:
          "Menu item that creates a folder containing the selected timeline " +
          "tracks. Replaces an older 'move to folder' submenu: a folder is made " +
          "FROM tracks, and moving into an existing one is a drag.",
        placeholders: { count: "How many tracks go into the new folder; it also selects the plural form." },
      },
      "editor.timeline.trackMoveTo": {
        description:
          "Submenu label on a timeline track's menu. Hovering it opens a list " +
          "of the file's folders, each shown by its name; picking one moves " +
          "the track into that folder. Read as 'Move to → <folder name>'.",
      },
      "editor.timeline.trackMoveToCount": {
        description:
          "The same submenu label when several timeline tracks are selected. " +
          "It opens the list of folder names; picking one moves all of them " +
          "into that folder.",
        placeholders: { count: "How many tracks will move; it also selects the plural form." },
      },
      "editor.timeline.trackMoveToNewFolder": {
        description:
          "First choice in the 'Move to' submenu of a timeline track: makes a " +
          "new folder and moves the selected tracks into it. Read as " +
          "'Move to → New folder'.",
      },
      "editor.timeline.trackMoveToNoFolder": {
        description:
          "Choice in the 'Move to' submenu of a timeline track: takes the " +
          "selected tracks out of their folder, back to the top level of the " +
          "track list. Read as 'Move to → No folder'.",
      },
      "editor.timeline.trackLeaveFolderCount": {
        description:
          "Menu item that returns the selected timeline tracks to the top " +
          "level, out of whatever folders they are in. The tracks are not " +
          "deleted or changed in any other way.",
        placeholders: { count: "How many tracks leave their folder; it also selects the plural form." },
      },
      "editor.timeline.trackDeleteCount": {
        description:
          "Menu item that deletes several selected timeline tracks at once. " +
          "The count is how many of the selection can be deleted — the rows a " +
          "file derives cannot — so it may be fewer than are selected. A " +
          "confirmation follows.",
        placeholders: { count: "How many tracks will be deleted; it also selects the plural form." },
      },
      "editor.timeline.deleteTrackTakes": {
        description:
          "The warning line in that confirmation, counting the recordings that " +
          "will be deleted along with the track. Stated plainly because it is " +
          "the fact the person is being asked to accept.",
        placeholders: {
          count:
            "How many recordings are on the track; it also selects which plural form is used.",
        },
      },
      "editor.timeline.deleteFolderMembers": {
        description:
          "Shown instead when the thing being deleted is a FOLDER. The tracks " +
          "inside are not deleted with it — they return to the top level — and " +
          "saying so is what stops the confirmation reading as a threat to them.",
        placeholders: {
          count:
            "How many tracks are inside the folder; it also selects which plural form is used.",
        },
      },
      "editor.timeline.addTrackAlignHint": {
        description:
          "Help text under the 'Line it up with' picker in the add-track " +
          "dialog. The new track's chips are positioned against the chosen " +
          "track's lines, and that choice is made once, at creation.",
      },
      "editor.timeline.gutterExpandAria": {
        description:
          "Checkbox in the timeline's 'Timeline settings' menu: ticked, the " +
          "timeline's track-name column shows every track's full name; " +
          "unticked, it narrows to a strip of icons and gives the space to the " +
          "tracks. Affects every row at once.",
      },
      "editor.station.title": {
        description: "Name of the media view's audio editing panel, where one recording is trimmed, cut, approved and saved as a new version. On its tab, in the Panels menu and in menus.",
      },
      "editor.station.editIn": {
        description: "Menu item and button on a recording (a take) that opens it in the Station, the media view's audio editing panel.",
      },
      "editor.station.empty": {
        description: "One quiet line in the empty Station panel, saying how to open a recording in it.",
      },
      "editor.station.loading": {
        description: "Shown in the Station while a recording's audio is fetched and decoded.",
      },
      "editor.station.loadFailed": {
        description: "Shown in the Station when a recording's audio cannot be fetched or decoded.",
      },
      "editor.station.gone": {
        description: "Shown in the Station when the recording it had open was deleted or moved.",
      },
      "editor.station.nameOnLine": {
        description: "The Station's heading: the recording's name, then the line it was opened on.",
        placeholders: {
          take: "The take's name, e.g. 'Take 2'.",
          line: "The line, e.g. 'line 331' or a verse reference.",
        },
      },
      "editor.station.lineNumber": {
        description: "How a numbered line is named in the Station's heading, e.g. 'line 331'. Lowercase, as it follows a middle dot.",
        placeholders: {
          n: "The line's number.",
        },
      },
      "editor.station.placedOn": {
        description: "Under the Station's heading: the line this recording is used on.",
        placeholders: {
          line: "The line, e.g. 'line 331'.",
        },
      },
      "editor.station.placedOnTwo": {
        description: "Under the Station's heading: the recording is used on two lines; which one the Station opened it on.",
        placeholders: {
          a: "The first line.",
          b: "The second line.",
          open: "The line the Station opened it on.",
        },
      },
      "editor.station.waiting": {
        description: "A recording's validation state in the Station's heading: not validated yet. Follows a clock symbol.",
      },
      "editor.station.waitingCount": {
        description: "A recording's validation state when a project needs more than one validation: how many it has of how many.",
        placeholders: {
          done: "Validations so far.",
          need: "Validations the project needs.",
        },
      },
      "editor.station.approved": {
        description: "A recording's validation state in the Station's heading: validated. Follows a check mark. AQU-2862: the Station is audio only, so the plain word is enough; never 'approved'.",
      },
      "editor.station.version": {
        description: "In the Station's heading, which saved version of the recording this is (the first edit saved is version 2).",
        placeholders: {
          n: "The version number.",
        },
      },
      "editor.station.approve": {
        description: "Button in the Station's heading that validates the open recording (casts your audio validation). AQU-2862: the Station is audio only, so plain 'Validate'; never 'Approve'.",
      },
      "editor.station.approveAuto": {
        description:
          "The Station's Validate button when the only validation you have on the recording is the one the " +
          "app gave automatically when you recorded it: pressing it makes the validation your own.",
        maxLength: 24,
      },
      "editor.station.approvedAuto": {
        description:
          "A recording's state in the Station's heading when the only validation on it is the one the app gave " +
          "automatically to the person who recorded it; it still waits for a person's validation. Follows a clock sign.",
      },
      "editor.station.approveTip": {
        description: "Tooltip of the Station's Validate button; A is its keyboard shortcut.",
        placeholders: {
          line: "The line the recording is open on.",
        },
      },
      "editor.station.approveTakeTip": {
        description: "Tooltip of the Station's Validate button on one piece of a split take, which validates the whole take.",
      },
      "editor.station.undoTip": {
        description: "Tooltip of the Station's Undo button: it takes back your last change to the open recording, even if you changed other things since (Cmd/Ctrl+Z is the project-wide Undo).",
      },
      "editor.station.nothingToUndo": {
        description: "Tooltip of the Station's Undo button when there is nothing to undo.",
      },
      "editor.station.controlsInfo": {
        description: "Screen-reader name of the (i) beside the recording's name in the Station, which opens a short explanation of its controls.",
      },
      "editor.station.helpSelectTerm": { description: "Term in the Station's (i) explanation: selecting part of the recording." },
      "editor.station.helpSelect": { description: "The Station's (i) explanation: how to select and place the cursor." },
      "editor.station.helpTrimTerm": { description: "Term in the Station's (i) explanation: trimming." },
      "editor.station.helpTrim": { description: "The Station's (i) explanation: how to trim with Start and End." },
      "editor.station.helpEditTerm": { description: "Term in the Station's (i) explanation: cutting and inserting." },
      "editor.station.helpEdit": { description: "The Station's (i) explanation: Keep this, Delete this and Insert audio here." },
      "editor.station.helpVolumeTerm": { description: "Term in the Station's (i) explanation: the clip's volume." },
      "editor.station.helpVolume": { description: "The Station's (i) explanation: the volume line and its − and + buttons, and bending it with the Curve tool.", placeholders: { mod: "⌘ on a Mac, Ctrl elsewhere." } },
      "editor.station.helpFadesTerm": { description: "Term in the Station's (i) explanation: fades." },
      "editor.station.helpFades": { description: "The Station's (i) explanation: the round fade knobs at the waveform's top corners." },
      "editor.station.helpSaveTerm": { description: "Term in the Station's (i) explanation: saving a new version." },
      "editor.station.helpSave": { description: "The Station's (i) explanation: unsaved edits; Save, which saves over the take; and Save's ▾ menu, which saves a new version instead. Keep the ▾ symbol as it is." },
      "editor.station.helpKeysTerm": { description: "Term in the Station's (i) explanation: keyboard shortcuts." },
      "editor.station.helpKeys": {
        description: "The Station's (i) explanation: its keyboard shortcuts. Keep the key symbols as they are.",
        placeholders: { mod: "⌘ on a Mac, 'Ctrl+' elsewhere." },
      },
      "editor.station.laneTip": {
        description: "Tooltip and screen-reader name of the Station's waveform.",
      },
      "editor.station.startFlag": {
        description: "Label on the flag marking where the kept part of a recording starts; dragged to trim.",
        placeholders: {
          time: "A time like 0:00.00.",
        },
      },
      "editor.station.endFlag": {
        description: "Label on the flag marking where the kept part of a recording ends; dragged to trim.",
        placeholders: {
          time: "A time like 0:04.20.",
        },
      },
      "editor.station.dragStart": {
        description: "Screen-reader name and tooltip of the Start flag.",
      },
      "editor.station.dragEnd": {
        description: "Screen-reader name and tooltip of the End flag.",
      },
      "editor.station.insertFlag": {
        description: "Label on the flag marking the cursor, where inserted audio goes.",
        placeholders: {
          time: "A time like 0:02.05.",
        },
      },
      "editor.station.keepThis": {
        description: "Button over a selected part of a recording: keep only that part (a trim).",
      },
      "editor.station.keepTip": {
        description: "Tooltip of Keep this; K is its shortcut.",
      },
      "editor.station.deleteThis": {
        description: "Button over a selected part of a recording: delete it, closing the gap.",
      },
      "editor.station.deleteTip": {
        description: "Tooltip of Delete this; ⌫ is its shortcut.",
      },
      "editor.station.insertHere": {
        description: "Button at the cursor or selection: opens the choice of audio to insert there.",
      },
      "editor.station.insertTip": {
        description: "Tooltip of Insert audio here; I is its shortcut.",
      },
      "editor.station.selRange": {
        description: "Readout beside the selection's buttons: where it starts and ends, and its length.",
        placeholders: {
          a: "Start time.",
          b: "End time.",
          len: "Length, e.g. '0.90 s'.",
        },
      },
      "editor.station.selAt": {
        description: "Readout beside the cursor's Insert button: where the cursor is.",
        placeholders: {
          time: "A time like 0:02.05.",
        },
      },
      "editor.station.play": {
        description: "Tooltip of the Station's Play button.",
      },
      "editor.station.playSelection": {
        description: "Tooltip of the Station's Play button while a part is selected.",
      },
      "editor.station.pause": {
        description: "Tooltip of the Station's Pause button.",
      },
      "editor.station.speedTip": {
        description: "Tooltip of the Station's speed menu (0.5× to 2×).",
      },
      "editor.station.timeOf": {
        description: "The Station's running time: where playback is inside the kept part, and the kept part's length.",
        placeholders: {
          at: "Current time.",
          len: "Length of the kept part.",
        },
      },
      "editor.station.start": {
        description: "Label before the kept part's start time in the Station; click to type it.",
      },
      "editor.station.end": {
        description: "Label before the kept part's end time in the Station; click to type it.",
      },
      "editor.station.typeStartTip": {
        description: "Tooltip of the Start time field.",
      },
      "editor.station.typeEndTip": {
        description: "Tooltip of the End time field.",
      },
      "editor.station.typeHelp": {
        description: "Help line shown while a start or end time is being typed.",
      },
      "editor.station.typeStartTipMs": {
        description: "Tooltip of the Start time field when the Station is zoomed in to milliseconds.",
      },
      "editor.station.typeEndTipMs": {
        description: "Tooltip of the End time field when the Station is zoomed in to milliseconds.",
      },
      "editor.station.typeHelpMs": {
        description: "Help line shown while a start or end time is being typed, zoomed in to milliseconds.",
      },
      "editor.station.timeAtSample": {
        description: "A time in the Station when zoomed in close: the time to the millisecond and which audio sample it is at.",
        placeholders: { time: "A time to the millisecond, like 0:01.611.", n: "A sample number, like 77 310." },
      },
      "editor.station.set": {
        description: "Button that applies a typed start or end time.",
      },
      "editor.station.badTime": {
        description: "Message when what was typed is not a time.",
      },
      "editor.station.zoomIn": {
        description: "Screen-reader name and tooltip of the Station's zoom-in button.",
      },
      "editor.station.zoomOut": {
        description: "Screen-reader name and tooltip of the Station's zoom-out button.",
      },
      "editor.station.scroll": {
        description: "Screen-reader name of the slider that scrolls the zoomed waveform.",
      },
      "editor.station.overviewTip": { description: "Tooltip of the strip under the zoomed waveform that shows the whole take with the visible part boxed." },
      "editor.station.zoomSlider": { description: "Screen-reader name of the Station's zoom slider." },
      "editor.station.zoomSliderTip": { description: "Tooltip of the Station's zoom slider, naming the gestures.", placeholders: { mod: "⌘ on a Mac, Ctrl elsewhere." } },
      "editor.station.zoomSamples": { description: "The Station's zoom readout when only a few audio samples are shown.", placeholders: { n: "A count, like 48." } },
      "editor.station.zoomMs": { description: "The Station's zoom readout in milliseconds.", placeholders: { n: "A number, like 400." } },
      "editor.station.zoomSec": { description: "The Station's zoom readout in seconds.", placeholders: { n: "A number, like 6.58." } },
      "editor.station.zoomFit": { description: "Button after the Station's zoom: show the whole take.", maxLength: 10 },
      "editor.station.zoomFitTip": { description: "Tooltip of the Fit button; 0 is its key." },
      "editor.station.snap": { description: "Before 'off' in the Station's transport: snapping of dragged times.", maxLength: 10 },
      "editor.station.snapOff": { description: "After 'Snap' in the Station's transport, when zoomed so far in that dragged times no longer snap.", maxLength: 8 },
      "editor.station.snapOffTip": { description: "Tooltip of 'Snap off' in the Station's transport." },
      "editor.station.hintCalm": {
        description: "One quiet line under the Station's controls, shown when nothing is selected.",
      },
      "editor.station.history": {
        description: "Item in the Station's ⋯ menu that shows the open recording's history.",
      },
      "editor.station.hideHistory": {
        description: "The same item while the history is showing.",
      },
      "editor.station.historyNothing": {
        description: "Grey line under the History item when the recording has no history yet.",
      },
      "editor.station.historyTitle": {
        description: "Small uppercase heading of the history box in the Station.",
      },
      "editor.station.historyFootnote": {
        description: "Footnote of the Station's history box.",
      },
      "editor.station.historyFailed": {
        description: "Shown in the history box when the server's history cannot be read.",
      },
      "editor.station.historyWho": {
        description: "One history row with who made the change and when.",
        placeholders: {
          row: "What happened.",
          who: "The person's name.",
          when: "When, e.g. '2:14 pm' or 'Oct 28, 2:14 pm'.",
        },
      },
      "editor.station.hRecorded": {
        description: "History row: the recording was made or added.",
      },
      "editor.station.hVersionSavedWith": {
        description: "A row in the Station's History: a new version of the recording was saved, what was changed in it, and the lines it is used on, e.g. 'Version 2 saved: a part deleted, audio inserted · used on line 331'.",
        placeholders: {
          n: "The version's number.",
          what: "What changed, already worded and joined, e.g. 'a part deleted, audio inserted'.",
          lines: "The lines it is used on, e.g. 'line 331' or 'line 4, line 9'.",
        },
      },
      "editor.station.hSavedOver": {
        description: "History row: the edited recording was saved over the take, which kept its name.",
      },
      "editor.station.hSavedOverWith": {
        description: "History row: the edited recording was saved over the take, with what changed and where it is used.",
        placeholders: {
          what: "What changed, already worded and joined, e.g. 'a part deleted, audio inserted'.",
          lines: "The lines it is used on, e.g. 'line 331' or 'line 4, line 9'.",
        },
      },
      "editor.station.hVersionSaved": {
        description: "History row: an edited version of the recording was saved.",
        placeholders: {
          n: "The version number.",
        },
      },
      "editor.station.hTrimmed": {
        description: "History row: the kept part was changed.",
        placeholders: {
          a: "Start time.",
          b: "End time.",
        },
      },
      "editor.station.hApproved": {
        description: "History row: someone validated the recording.",
      },
      "editor.station.hUnapproved": {
        description: "History row: someone withdrew their validation.",
      },
      "editor.station.hRenamed": {
        description: "History row: the recording was renamed.",
        placeholders: {
          name: "The new name.",
        },
      },
      "editor.station.hMoved": {
        description: "History row: the recording was moved along the timeline.",
      },
      "editor.station.hSplit": {
        description: "History row: the recording was split in two.",
        placeholders: {
          time: "Where it was split.",
        },
      },
      "editor.station.hChosen": {
        description: "History row: this recording was chosen as the one that plays on its line.",
      },
      "editor.station.hDeleted": {
        description: "History row: the recording was deleted.",
      },
      "editor.station.placedOnMany": {
        description: "Under the Station's heading: the recording is used on several lines; which one the Station opened it on.",
        placeholders: {
          count: "How many lines.",
          open: "The line the Station opened it on.",
        },
      },
      "editor.station.historyEntries": {
        description: "Grey line under the History item: how many rows the history has.",
        placeholders: {
          count: "Number of rows.",
        },
      },
      "editor.station.insertedMark": {
        description: "Tooltip on a stretch of inserted audio not yet saved.",
        placeholders: {
          label: "What was inserted.",
        },
      },
      "editor.station.joinMark": {
        description: "Tooltip on the dashed line where a deleted part was.",
      },
      "editor.station.loop": {
        description: "Button after the speed menu: while on, playback repeats the selected part (or the kept part).",
      },
      "editor.station.loopTip": {
        description: "Tooltip of the Loop button; L is its shortcut.",
      },
      "editor.station.curve": {
        description: "Button after Loop: the volume line's Curve tool. While on, dragging the line between two points bends it instead of moving it.",
      },
      "editor.station.curveTip": {
        description: "Tooltip of the Curve button.",
        placeholders: { mod: "⌘ on a Mac, Ctrl elsewhere: the key held to use the tool for a moment." },
      },
      "editor.station.curveLineTip": {
        description: "Tooltip on the volume line while the Curve tool is on.",
      },
      "editor.station.removeNoise": {
        description: "Item in the Station's ⋯ menu: clean the recording's background noise.",
      },
      "editor.station.changeVoice": {
        description: "Item in the Station's ⋯ menu: re-voice the recording into another voice.",
      },
      "editor.station.makesVersion": {
        description: "Grey line under Remove noise and Change the voice: the original is kept.",
      },
      "editor.station.hDraftDeleted": {
        description: "History row for an unsaved delete.",
        placeholders: {
          n: "Its number.",
          len: "Length deleted, e.g. '0.50 s'.",
          time: "Where.",
        },
      },
      "editor.station.hDraftInserted": {
        description: "History row for an unsaved insert.",
        placeholders: {
          n: "Its number.",
          label: "What was inserted.",
          len: "Its length.",
          time: "Where.",
        },
      },
      "editor.station.hint": {
        description: "One quiet line under the Station's controls when nothing is selected, naming the shortcuts.",
        placeholders: { mod: "⌘ on a Mac, 'Ctrl+' elsewhere.", hold: "⌘ on a Mac, Ctrl elsewhere: the key held to curve the volume line." },
      },
      "editor.station.fromLibrary": {
        description: "First choice in the Insert menu: insert another recording. Until the project has a recordings library it lists this file's other recordings.",
      },
      "editor.station.libraryEmpty": {
        description: "Shown under 'From the library' when there is nothing to insert.",
      },
      "editor.station.fromFile": {
        description: "Choice in the Insert menu: pick an audio file from the computer.",
      },
      "editor.station.recordNow": {
        description: "Choice in the Insert menu: record something and insert it at the cursor.",
      },
      "editor.station.recordLater": {
        description: "Grey line under the greyed 'Record now' while it is not available yet.",
      },
      "editor.station.recordFlagIn": {
        description: "Red flag on the waveform at the cursor, and the line under it, during the count-in before Record now records. Counts down.",
        placeholders: { n: "Seconds left, 3, 2, 1." },
      },
      "editor.station.recordFlagReady": {
        description: "The same red flag in the instant before the count-in starts.",
      },
      "editor.station.recordFlag": {
        description: "Red flag on the waveform where Record now is recording.",
        placeholders: { time: "Where in the recording, e.g. 0:05.48." },
      },
      "editor.station.recordingFor": {
        description: "Red text under the waveform while Record now records.",
        placeholders: { len: "How long so far, e.g. 3.10 s." },
      },
      "editor.station.recordStop": {
        description: "Button under the waveform that stops Record now.",
      },
      "editor.station.newRecording": {
        description: "After Record now stops: the red flag on the new recording, and the start of the line under the waveform that asks to keep it.",
      },
      "editor.station.keepRecording": {
        description: "Button after Record now stops: keep the new recording where it was put in.",
      },
      "editor.station.recordAgain": {
        description: "Text button after Record now stops: throw the new recording away and record again at the same place.",
      },
      "editor.station.micDenied": {
        description: "Message when Record now can't use the microphone because the browser blocks it.",
      },
      "editor.station.recordFailed": {
        description: "Message when Record now fails.",
        placeholders: { message: "The error, as the browser gives it." },
      },
      "editor.station.kindDeleted": {
        description: "What changed, in 'Not saved: …' under the recording's name. Lowercase; joined by commas with the others.",
      },
      "editor.station.kindInserted": {
        description: "What changed, in 'Not saved: …' under the recording's name. Lowercase.",
      },
      "editor.station.kindNoise": {
        description: "What changed, in 'Not saved: …' under the recording's name. Lowercase.",
      },
      "editor.station.discard": {
        description: "Quiet button beside Save under the Station's waveform while changes are unsaved: drops them (the message it leaves can bring them back).",
      },
      "editor.station.discarded": {
        description: "Message after Discard changes, with an Undo action that brings the changes back.",
      },
      "editor.station.discardUndo": {
        description: "Action on the 'Unsaved changes discarded.' message: bring the discarded changes back.",
      },
      "editor.station.notSaved": {
        description: "Amber text at the end of the line under the recording's name, after a change to its sound that is not saved yet.",
        placeholders: {
          what: "What changed, e.g. 'a part deleted, audio inserted'.",
        },
      },
      "editor.station.applyTo": {
        description: "Screen-reader name of Save's menu, shown when the recording is used on more than one line.",
      },
      "editor.station.clipOnly": {
        description: "Item in Save's menu, under 'Save as new version': use the new version only where the Station opened the recording.",
      },
      "editor.station.everywhere": {
        description: "Item in Save's menu, under 'Save as new version': use the new version on every line the recording is placed on.",
      },
      "editor.station.placesCount": {
        description: "After 'Save everywhere': how many lines use the recording.",
        placeholders: {
          count: "Number of lines.",
        },
      },
      "editor.station.save": {
        description: "Button beside Undo and Approve while a change isn't saved: save the edited recording over the take.",
      },
      "editor.station.saveMenu": {
        description: "Tooltip and screen-reader name of the small ▾ beside Save, which opens the other ways to save.",
      },
      "editor.station.saveOver": {
        description: "Item in Save's menu: save the edited recording over the take, on every line it is used on. It keeps its name and its history.",
      },
      "editor.station.saveNew": {
        description: "Item in Save's menu (or its heading, when the recording is used on more than one line): save the edited recording as a new take; the original is kept.",
      },
      "editor.station.savedOver": {
        description: "Message after saving over a take.",
        placeholders: {
          take: "The take's name, e.g. 'Take 2'.",
          lines: "The lines it is used on, e.g. 'line 4' or 'line 4, line 9'.",
        },
      },
      "editor.station.saveTip": {
        description: "Tooltip of Save.",
        placeholders: {
          keys: "The shortcut, e.g. ⌘S.",
        },
      },
      "editor.station.saving": {
        description: "The Save button while the new version uploads.",
      },
      "editor.station.saved": {
        description: "Message after saving a new version used on one line.",
        placeholders: {
          n: "The version number.",
          line: "The line it is used on.",
        },
      },
      "editor.station.savedEverywhere": {
        description: "Message after saving a new version used on every line it was placed on.",
        placeholders: {
          n: "The version number.",
          lines: "The lines, e.g. 'line 316 and line 329'.",
        },
      },
      "editor.station.saveFailed": {
        description: "Message when saving a new version fails; nothing was changed.",
        placeholders: {
          message: "The reason.",
        },
      },
      "editor.station.notSavedReason": {
        description: "Message when Save in the Station fails; the unsaved edits are still there to save again.",
        placeholders: {
          message: "The reason, as the app or server gave it.",
        },
      },
      "editor.station.notAudio": {
        description: "Message when a file picked for inserting cannot be read as audio.",
        placeholders: {
          name: "The file's name.",
        },
      },
      "editor.station.insertLost": {
        description: "Message when Save is pressed in the Station while audio inserted before a reload (a file, or a recording made there) is no longer on this device. Nothing is saved. The inserted audio shows as a silent stretch in the waveform; deleting that stretch removes it without undoing the edits made after it.",
      },
      "editor.station.insertFailed": {
        description: "Message when Save is pressed in the Station while audio inserted before a reload could not be loaded this time (for example part of another recording, fetched over the network while offline). Nothing is saved. 'Try again' is the button beside the message; the inserted audio shows as a silent stretch in the waveform, and deleting that stretch removes it without undoing the edits made after it.",
      },
      "editor.station.insertRetry": {
        description: "Button beside the Station's 'couldn't be loaded' message: loads the inserted audio again.",
      },
      "editor.station.insertLoading": {
        description: "Message when Save is pressed in the Station before audio inserted earlier has finished loading again after a reload. Nothing is saved yet.",
      },
      "editor.station.keptForLater": {
        description: "Message when switching away from a recording with unsaved changes.",
        placeholders: {
          name: "The recording, e.g. 'Take 2 · line 331'.",
        },
      },
      "editor.station.undoUnsaved": {
        description: "Tooltip of the Station's Undo button while there are unsaved changes to the sound.",
      },
      "editor.station.undoWhileRecording": {
        description: "Tooltip and accessible name of the Station's Undo button while 'Record now' is counting in or recording: Undo is greyed until the recording is stopped.",
      },
      "editor.station.versionsWhileRecording": {
        description: "Second line of the Station's ⋯ menu items Remove noise and Change the voice while 'Record now' is counting in or recording: both are greyed until the recording is stopped, as Save is.",
      },
      "editor.station.undoAfterCut": {
        description: "Tooltip of the Station's Undo button, and the message it shows when pressed, when the open take was cut on the timeline after the Station's last change to it. A cut is not the Station's to undo, so the person undoes the cut first with the project-wide Undo shortcut; then the Station's Undo works again.",
        placeholders: { mod: "⌘ on a Mac, 'Ctrl+' elsewhere." },
      },
      "editor.station.undoAfterMove": {
        description: "Tooltip of the Station's Undo button, and the message it shows when pressed, when the open take was moved on the timeline after the Station's last change to it. A move is not the Station's to undo, so the person takes the move back first with the project-wide Undo shortcut; then the Station's Undo works again.",
        placeholders: { mod: "⌘ on a Mac, 'Ctrl+' elsewhere." },
      },
      "editor.station.fileLabel": {
        description: "How an inserted file is named in the History row and the inserted mark's tooltip.",
        placeholders: {
          name: "The file's name without its extension.",
        },
      },
      "editor.station.fadeIn": {
        description: "Label beside the fade-in corner, and its screen-reader name, when there is no fade yet.",
      },
      "editor.station.fadeOut": {
        description: "Screen-reader name of the fade-out corner when there is no fade yet.",
      },
      "editor.station.fadeInLen": {
        description: "The fade-in corner's label and name: how long the fade is.",
        placeholders: {
          len: "Seconds, e.g. 0.30.",
        },
      },
      "editor.station.fadeOutLen": {
        description: "The fade-out corner's name: how long the fade is.",
        placeholders: {
          len: "Seconds, e.g. 0.30.",
        },
      },
      "editor.station.fadeTip": {
        description: "Tooltip of a fade corner.",
        placeholders: {
          fade: "The corner's label, e.g. 'Fade in 0.30 s'.",
        },
      },
      "editor.station.volumeDragTip": {
        description: "Tooltip of the clip's volume line: a click adds a point, a drag changes the volume.",
      },
      "editor.station.volumePoint": { description: "Screen-reader name of one point on the take's volume line.", placeholders: { n: "The point's number, from the left.", db: "Its level, like −3.5 dB or −∞ dB." } },
      "editor.station.volumePointTip": { description: "Tooltip of a point on the take's volume line." },
      "editor.station.deletePoint": { description: "Right-click menu item on a volume point: removes this point.", maxLength: 28 },
      "editor.station.removeAllPoints": { description: "Right-click menu item on a volume point: removes every point, so the take has one volume again.", maxLength: 28 },
      "editor.station.lineQuieter": { description: "Screen-reader name of the minus button that lowers the whole volume line." },
      "editor.station.lineQuieterTip": { description: "Tooltip of the minus button that lowers every point of the volume line by 3 dB." },
      "editor.station.lineLouder": { description: "Screen-reader name of the plus button that raises the whole volume line." },
      "editor.station.lineLouderTip": { description: "Tooltip of the plus button that raises every point of the volume line by 3 dB." },
      "editor.station.yourVolumeLine": { description: "In the Station's evening-out line, when the take's volume is a shaped line: the take's own volume works on top of evening out. Lowercase, after a dot." },
      "editor.station.pointsAfterSave": { description: "Small note on the Station's waveform while cuts or inserts are unsaved: the volume line's points are locked until the cuts and inserts are saved or discarded." },
      "editor.station.sampleAt": { description: "Tooltip of a dragged volume point's time at the deepest zoom: which audio sample it is at.", placeholders: { n: "A sample number, like 246 003." } },
      "editor.station.quieter": {
        description: "Screen-reader name of the volume's minus button.",
      },
      "editor.station.quieterTip": {
        description: "Tooltip of the volume's minus button.",
      },
      "editor.station.louder": {
        description: "Screen-reader name of the volume's plus button.",
      },
      "editor.station.louderTip": {
        description: "Tooltip of the volume's plus button.",
      },
      "editor.station.hLevel": {
        description: "History row: the clip's volume or fades changed.",
        placeholders: {
          db: "The volume, e.g. '−3 dB'.",
          fin: "Fade-in length.",
          fout: "Fade-out length.",
        },
      },
      "editor.station.noiseRunning": {
        description: "Message while noise removal runs on the open recording.",
      },
      "editor.station.noiseDone": {
        description: "Message after noise removal made a new version.",
        placeholders: {
          n: "The version number.",
          line: "The line it is used on.",
        },
      },
      "editor.station.voiceStarted": {
        description: "Message after starting a voice change from the Station.",
      },
      "editor.station.voiceUnavailable": {
        description: "Message when the voice change is not possible for this line.",
      },
      "editor.station.recordedInsert": {
        description: "How audio recorded with 'Record now' is named in the History row and its mark's tooltip.",
      },
      "editor.station.tooLong": {
        description: "Note in the selection's bar on a recording longer than ten minutes, where Delete and Insert are not offered yet.",
      },
      "editor.station.takeVersion": {
        description: "A take's name in the lists of takes when it is a version saved from the Station (it keeps its take's name).",
        placeholders: {
          take: "The take's name, e.g. 'Take 2'.",
          n: "The version number (2 or more).",
        },
      },
      "editor.station.sourceReadOnly": {
        description: "Plain line under the Station's heading when the open recording is the imported source (the original everyone's timing follows): it can be played and looped, not edited.",
      },
      "editor.station.moreTip": {
        description: "Tooltip and accessible name of the ⋯ button on the Station's tab strip: what its menu holds (Remove noise, Change the voice, History).",
      },
      "editor.station.sourceName": {
        description: "The Station's heading names the imported source recording this way (it has no take name), followed by ' · ' and the line, e.g. 'Source recording · line 2'.",
      },
      "editor.station.hintListen": {
        description: "One quiet line under the Station's controls when the recording can only be listened to.",
      },
      "editor.dock.film": {
        description:
          "Name of the panel in the media view that shows the linked video (the " +
          "film being dubbed or subtitled). Used on its tab, in the Panels menu " +
          "and in the panel's ⋯ menu.",
        maxLength: 14,
      },
      "editor.dock.bottomLeft": {
        description:
          "Name of the area below the timeline on the left, where a panel (the " +
          "film or the text) can sit. Used in 'Move to …' and the Panels menu.",
      },
      "editor.dock.bottomRight": {
        description:
          "Name of the area below the timeline on the right, where a panel (the " +
          "film or the text) can sit. Used in 'Move to …' and the Panels menu.",
      },
      "editor.dock.fullScreenTip": {
        description:
          "Tooltip and screen-reader name of a panel's full-screen button: it " +
          "hides every other panel (and the left sidebar) so this one fills the " +
          "media view. Not browser full screen — the window does not change.",
        placeholders: { keys: "A keyboard shortcut as this computer writes it, e.g. ⌘⇧F on a Mac or Ctrl+Shift+F elsewhere. Never translate." },
      },
      "editor.dock.restoreTip": {
        description:
          "Tooltip and screen-reader name of that same button while its panel is " +
          "full screen: it shows again exactly the panels full screen hid.",
        placeholders: { keys: "The key that does the same, 'Esc'. Never translate." },
      },
      "editor.dock.restore": {
        description:
          "Screen-reader name of the Restore button in the Panels menu, which " +
          "shows again the panels full screen hid, putting the media view back " +
          "as it was.",
      },
      "editor.dock.foldAreaTip": {
        description:
          "Tooltip and screen-reader name of an area's hide button (a minus " +
          "sign): the area disappears completely, and the Panels button at the " +
          "top right of the media view brings it back.",
        placeholders: { keys: "A keyboard shortcut as this computer writes it, e.g. ⌘⇧F on a Mac or Ctrl+Shift+F elsewhere. Never translate." },
      },
      "editor.dock.foldTimelineTip": {
        description:
          "Tooltip and screen-reader name of the timeline's hide button (a minus " +
          "sign beside 'Tracks'): the timeline disappears completely, and the " +
          "Panels button brings it back.",
        placeholders: { keys: "A keyboard shortcut as this computer writes it, e.g. ⌘⇧F on a Mac or Ctrl+Shift+F elsewhere. Never translate." },
      },
      "editor.dock.foldTimeline": {
        description: "Menu item in the timeline's ⋯ menu that hides the timeline completely. Its twin in the Panels menu shows it again.",
      },
      "editor.dock.moreTip": {
        description:
          "Tooltip and screen-reader name of the ⋯ button on a panel's strip, " +
          "which opens a menu to move the panel to the other area, make it full " +
          "screen or hide it.",
      },
      "editor.dock.timelineMoreTip": {
        description:
          "Tooltip and screen-reader name of the ⋯ button in the timeline's " +
          "corner, which opens the timeline's settings (snapping, following " +
          "the playhead, track names, zoom, row height).",
      },
      "editor.dock.menuHeadingBottomLeft": {
        description: "Heading of a panel's ⋯ menu while the panel sits in the area below the timeline on the left.",
        placeholders: { panel: "The panel's name: 'Film' or 'Text'." },
      },
      "editor.dock.menuHeadingBottomRight": {
        description: "Heading of a panel's ⋯ menu while the panel sits in the area below the timeline on the right.",
        placeholders: { panel: "The panel's name: 'Film' or 'Text'." },
      },
      "editor.dock.moveToBottomLeft": {
        description:
          "Menu item that moves the panel to the area below the timeline on the left. " +
          "Its icon is a small map of the layout with that area filled.",
      },
      "editor.dock.moveToBottomRight": {
        description:
          "Menu item that moves the panel to the area below the timeline on the right. " +
          "Its icon is a small map of the layout with that area filled.",
      },
      "editor.dock.dragNote": {
        description:
          "Small note at the bottom of a panel's ⋯ menu: the same moves can be " +
          "made by dragging the panel's tab, or double-clicking it.",
      },
      "editor.dock.tabTip": {
        description:
          "Tooltip of a panel's tab on its strip: its name, its keyboard " +
          "shortcut, and what a click and a double-click do.",
        placeholders: {
          panel: "The panel's name: 'Film' or 'Text'.",
          keys: "The panel's shortcut, e.g. ⌥2 or Alt+2. Never translate.",
        },
      },
      "editor.dock.tracks": {
        description:
          "Small label in the timeline's top-left corner, above the column of " +
          "track names; the timeline's layout buttons sit beside it.",
        maxLength: 12,
      },
      "editor.dock.zoom": {
        description: "Label of the horizontal zoom stepper (−, a reading like 1.0×, +) in the timeline's settings.",
      },
      "editor.dock.rowHeight": {
        description: "Label of the track row-height stepper (shorter, a reading in px, taller) in the timeline's settings.",
      },
      "editor.dock.timing": {
        description:
          "Label of the button in the media view's top bar that opens the file's " +
          "timing mode (Original's timing or Free timing).",
        maxLength: 14,
      },
      "editor.dock.panels": {
        description:
          "Label of the button at the top right of the media view that lists its " +
          "panels, shows any that are hidden, and resets the layout — and the heading " +
          "over the list of panels in its menu (shown in capitals there).",
        maxLength: 14,
      },
      "editor.dock.panelsTip": {
        description: "Tooltip of the Panels button, with its keyboard shortcut.",
        placeholders: { keys: "The shortcut, e.g. ⌘\\ or Ctrl+\\. Never translate." },
      },
      "editor.dock.whereTimeline": {
        description:
          "Where the timeline is, in the hover text of its row in the Panels menu: it " +
          "always runs across the top of the media view and never moves (it can only be hidden).",
      },
      "editor.dock.stateFolded": {
        description:
          "Lower-case word joined after a place with ' · ' in a Panels menu row's tooltip " +
          "(e.g. 'Bottom left · hidden'): the panel is hidden.",
      },
      "editor.dock.stateBehind": {
        description:
          "Joined after a place with ' · ' in a Panels menu row's tooltip: the panel shares " +
          "its area with another and is the tab not currently shown.",
        placeholders: { panel: "The panel that is shown in front: 'Film' or 'Text'." },
      },
      "editor.dock.stateFull": {
        description:
          "Lower-case words joined after a place with ' · ' in a Panels menu row's tooltip: " +
          "this panel is full screen, everything else hidden.",
      },
      "editor.dock.fullOn": {
        description:
          "The one short line at the top of the Panels menu while a panel is full screen, " +
          "beside its Restore button. Its (i) opens editor.dock.fullNote beneath it.",
        maxLength: 24,
      },
      "editor.dock.stillFolded": {
        description:
          "In place of editor.dock.fullOn, the same short line at the top of the Panels menu " +
          "once full screen has ended but some of what it hid is still hidden (one panel was " +
          "shown again by hand, or the page was reloaded). Beside the same Restore button; its (i) " +
          "opens editor.dock.fullNote, which lists what is still hidden.",
        maxLength: 24,
      },
      "editor.dock.restoreShort": {
        description:
          "The Restore button on that line: shows again what full screen hid. Its screen-reader " +
          "name is editor.dock.restore. Short.",
        maxLength: 12,
      },
      "editor.dock.fullNote": {
        description:
          "Opened by the (i) on the full-screen line in the Panels menu, beneath that line: what " +
          "full screen hid, and that restoring shows only those.",
        placeholders: {
          folded:
            "A comma-separated list built from 'the timeline', 'the bottom left', " +
            "'the bottom right' and 'the left panel (down to its icons)'.",
        },
      },
      "editor.dock.foldedTimeline": {
        description: "One entry in the list of what full screen hid (see editor.dock.fullNote).",
      },
      "editor.dock.foldedBottomLeft": {
        description: "One entry in the list of what full screen hid (see editor.dock.fullNote): the bottom-left area.",
      },
      "editor.dock.foldedBottomRight": {
        description: "One entry in the list of what full screen hid (see editor.dock.fullNote): the bottom-right area.",
      },
      "editor.dock.foldedLeftPanel": {
        description:
          "One entry in the list of what full screen hid (see editor.dock.fullNote): " +
          "the app's left sidebar (files, search, voices…). Full screen does not hide it " +
          "completely, it narrows it to its column of icons, so the entry says so in brackets.",
      },
      "editor.dock.resetLayout": {
        description:
          "Button in the Panels menu that puts this file's media layout back to " +
          "how this kind of file starts: every panel shown in its usual place and size.",
      },
      "editor.dock.fullInfoAria": {
        description:
          "Screen-reader name of the small (i) button on the full-screen line in the Panels menu, " +
          "which opens what full screen hid (editor.dock.fullNote) beneath the line.",
      },
      "editor.dock.resetInfoAria": {
        description:
          "Screen-reader name of the small (i) button beside Reset layout, whose " +
          "tooltip explains that the layout is remembered per person and per file, and lists the layout's keys.",
      },
      "editor.dock.rememberedNote": {
        description:
          "Tooltip text behind the (i) beside Reset layout: the arrangement is " +
          "kept for this person on this file, and colleagues have their own.",
        placeholders: { file: "The open file's name. Content, never translate." },
      },
      "editor.dock.startDub": {
        description: "Tooltip text behind the (i) beside Reset layout, for a dubbing episode with a film.",
      },
      "editor.dock.startSubtitles": {
        description: "Tooltip text behind the (i) beside Reset layout, for a subtitles file with a film.",
      },
      "editor.dock.startScripture": {
        description: "Tooltip text behind the (i) beside Reset layout, for a scripture book.",
      },
      "editor.dock.startPlain": {
        description: "Tooltip text behind the (i) beside Reset layout, for any other kind of file.",
      },
      "editor.dock.keysHint": {
        description: "Last line of the tooltip behind the (i) beside Reset layout in the Panels menu: the layout's keyboard shortcuts.",
        placeholders: {
          panels: "Shortcut, e.g. ⌘\\. Never translate.",
          full: "Shortcut, e.g. ⌘⇧F. Never translate.",
          fold: "Shortcut for Hide, e.g. ⌘⇧H. Never translate.",
          restore: "Shortcut, 'Esc'. Never translate.",
        },
      },
      "editor.dock.statusTip": {
        description:
          "Tooltip and screen-reader name of the small progress ring in the media " +
          "view's top bar; clicking it opens the file's full status.",
      },
      "editor.dock.statusTitle": {
        description: "Heading of the status popover opened from the progress ring.",
        placeholders: { file: "The open file's name. Content, never translate." },
      },
      "editor.dock.lastSaved": {
        description: "Line in the status popover saying when this project last saved its changes.",
        placeholders: { when: "A relative time such as '2 minutes ago', or the word for never." },
      },
      "editor.dock.statusCloseNote": {
        description: "Small note at the bottom of the status popover saying how to close it.",
      },
      "editor.dock.filmChange": {
        description: "Item in the film button's menu that opens the dialog to change or clear the linked video.",
      },
      "editor.dock.filmHide": {
        description: "Item in the film button's menu that hides the film's panel. Its twin is editor.dock.filmShow.",
      },
      "editor.dock.filmShow": {
        description:
          "Item in the film button's menu that shows the hidden film panel again. Its twin is editor.dock.filmHide. " +
          "Also the caption of the recording window's button that brings the film back beside the recorder.",
      },
      "editor.timeline.folderExpandAria": {
        description:
          "Screen-reader name of the triangle that opens a timeline folder and " +
          "shows the tracks inside it. Never visible — the control is an icon.",
        placeholders: { name: "The folder's name, as the user set it." },
      },
      "editor.timeline.folderCollapseAria": {
        description:
          "Screen-reader name of the triangle that closes a timeline folder. " +
          "The tracks inside are hidden and the folder's own row shows a " +
          "summary of where their audio falls. Never visible — an icon.",
        placeholders: { name: "The folder's name, as the user set it." },
      },
      "editor.timeline.rowsShorterAria": {
        description:
          "Screen-reader name of the button that makes every timeline row " +
          "shorter so more tracks fit. Never visible — the button is an icon. " +
          "A noun phrase naming the result, not a command.",
        maxLength: 20,
      },
      "editor.timeline.rowsTallerAria": {
        description:
          "Screen-reader name of the button that makes every timeline row " +
          "taller. Never visible — the button is an icon. A noun phrase naming " +
          "the result, not a command.",
        maxLength: 20,
      },
      "editor.timeline.badgeImportedCount": {
        description:
          "State badge on the Sources menu's 'Source cues' row, saying how many " +
          "cues the file already carries. Lower-case, no period — it sits beside " +
          "the row's label as a status, not a sentence.",
        placeholders: {
          count: "How many audio cues are imported on this file.",
        },
      },
      "editor.timeline.trackEditingOffHint": {
        description:
          "Tooltip on the Sources menu's greyed-out 'Attach captions' and 'Align " +
          "script' rows. They are unavailable because the project's track-editing " +
          "setting ('Let maintainers add and edit timeline tracks') is off, and only " +
          "people who can turn it on see these rows. 'Project Settings' is the name " +
          "of the settings page.",
      },
      "editor.timeline.noSpeechHere": {
        description:
          "Tooltip on a dashed empty chip covering a stretch of film where nobody " +
          "speaks. Not a sentence — a label and a duration, joined by a middle dot. " +
          "The 's' is the unit symbol for seconds and stays attached to the number.",
        placeholders: {
          seconds: "Length of the silent stretch in seconds, already rounded.",
        },
      },
      "editor.timeline.audioTrackSearchAria": {
        description:
          "Screen-reader name of the text box that filters the film's audio tracks " +
          "by language. Never visible — the box shows its placeholder instead. A " +
          "noun phrase naming what the box searches.",
        maxLength: 24,
      },
      "editor.lens.text": {
        description:
          "First option of the two-option lens switch above the editing table " +
          "(Text | Audio). Selects plain text translation, as opposed to the audio " +
          "lens. A noun naming the mode, not a verb; it is also the button's " +
          "screen-reader name, and the visible label is hidden on narrow screens.",
        maxLength: 12,
        screenshot: "editor-table",
      },
      "editor.completion.translating": {
        description:
          "Label at the left of the batch AI-translation progress bar, shown while " +
          "a whole file's cells are being drafted. A present-participle status word " +
          "('in progress'), not a button and not a command. Sits in a single row " +
          "with the bar and an 'n/total' counter, so it must be very short.",
        maxLength: 16,
      },
      "editor.completion.stop": {
        description:
          "Tooltip and screen-reader name of the X button that aborts the running " +
          "batch AI translation. Imperative; it cancels the remaining cells and " +
          "keeps the ones already drafted.",
        maxLength: 24,
      },
      "editor.completion.failed": {
        description:
          "Summary sentence replacing the progress bar when a batch AI translation " +
          "run finished and every attempted cell failed. Full sentence with a " +
          "period. Honest failure reporting, so do not soften it. The counted noun " +
          "is 'cells', so the plural form is governed by {total}, not {failed}.",
        placeholders: {
          failed: "Number of cells that could not be translated.",
          total: "Number of cells the run attempted in total.",
        },
      },
      "editor.completion.failedPartial": {
        description:
          "Same summary as editor.completion.failed but for a partially successful " +
          "run: some cells failed and some were drafted. Full sentence with a " +
          "period; the dash separates the failure count from the success count. As " +
          "above, the counted noun is 'cells' and the form is governed by {total}.",
        placeholders: {
          failed: "Number of cells that could not be translated.",
          total: "Number of cells the run attempted in total.",
          done: "Number of cells that were translated successfully.",
        },
      },
      "editor.completion.translatingFile": {
        description:
          "Label at the left of the batch AI-translation progress bar when the " +
          "file being drafted is known. Same status word as " +
          "editor.completion.translating followed by the file name; shown app-wide, " +
          "including on pages other than the editor, so the user can tell which " +
          "file the run belongs to.",
        placeholders: {
          file: "Name of the file whose cells are being drafted, e.g. 'Guide.docx'.",
        },
      },
      "editor.completion.elapsed": {
        description:
          "Accessible name and tooltip of the running clock beside the batch " +
          "progress counter: how long the run has been going.",
        placeholders: {
          time: "Elapsed time as m:ss or h:mm:ss, e.g. '3:42'.",
        },
      },
      "editor.completion.stalled": {
        description:
          "Warning shown on the batch AI-translation banner when the run has made " +
          "no progress at all for several minutes. Two full sentences. It is " +
          "followed by Retry and Stop buttons. State the fact plainly; do not " +
          "soften it or promise that it will recover.",
        placeholders: {
          minutes: "Whole number of minutes without progress, at least 5.",
        },
      },
      "editor.completion.done": {
        description:
          "Completion sentence replacing the progress bar when a batch AI " +
          "translation finished and every cell was drafted. Full sentence with a " +
          "period. The counted noun is 'cells', governed by {done}.",
        placeholders: {
          done: "Number of cells that were drafted.",
          time: "How long the run took, as m:ss or h:mm:ss.",
        },
      },
      "editor.completion.stopped": {
        description:
          "Sentence replacing the progress bar after the user pressed Stop on a " +
          "batch AI translation. The cells already drafted are kept. The counted " +
          "noun is 'cells', governed by {total}.",
        placeholders: {
          done: "Number of cells drafted before the run was stopped.",
          total: "Number of cells the run was asked to draft.",
        },
      },
      "editor.completion.interrupted": {
        description:
          "Sentence shown after a page reload when a batch AI translation was " +
          "still running in this browser tab and was cut off (the page was " +
          "reloaded, or the browser put the tab to sleep). Nothing is running any " +
          "more. Followed by a button that drafts the remaining cells. The counted " +
          "noun is 'cells', governed by {total}.",
        placeholders: {
          done: "Number of cells drafted before the interruption.",
          total: "Number of cells the run was asked to draft.",
        },
      },
      "editor.completion.runFailed": {
        description:
          "Line in the batch AI-translation failure summary when the run itself " +
          "broke off (as opposed to individual cells failing). Honest failure " +
          "reporting, so do not soften it.",
        placeholders: {
          reason: "The technical error message, shown verbatim (usually English).",
        },
      },
      "editor.completion.failedCells": {
        description:
          "Line in the batch AI-translation failure summary naming the cells that " +
          "were not drafted, when all of them fit.",
        placeholders: {
          cells: "Comma-separated cell labels, e.g. 'GEN 1:3, GEN 1:4'.",
        },
      },
      "editor.completion.failedCellsMore": {
        description:
          "Same line as editor.completion.failedCells when the list was cut short: " +
          "the first few cell labels, then how many more failed.",
        placeholders: {
          cells: "Comma-separated cell labels, e.g. 'GEN 1:3, GEN 1:4'.",
          count: "Number of further failed cells that are not listed.",
        },
      },
      "editor.completion.failedReason": {
        description:
          "Line in the batch AI-translation failure summary giving the error the " +
          "first failed cell reported.",
        placeholders: {
          reason: "The technical error message, shown verbatim (usually English).",
        },
      },
      "editor.completion.retryRemaining": {
        description:
          "Button on the batch AI-translation banner that drafts again the cells " +
          "the run did not draft (failed, or never reached). Imperative.",
        placeholders: {
          count: "Number of cells that will be drafted.",
        },
      },
      "editor.completion.resumeRemaining": {
        description:
          "Button on the batch AI-translation banner after a run was stopped or " +
          "interrupted: drafts the cells the run never reached. Imperative.",
        placeholders: {
          count: "Number of cells that will be drafted.",
        },
      },
      "editor.completion.openFileToRetry": {
        description:
          "Hint shown when the user pressed Retry on the batch AI-translation " +
          "banner while a different file (or page) is open, so the remaining " +
          "cells are not loaded. Followed by an 'Open file' link.",
        placeholders: {
          file: "Name of the file the run was drafting.",
        },
      },
      "editor.health.needsAttention": {
        description:
          "Line in the health-breakdown popover giving the share of cells in scope " +
          "whose translation has decayed past the warning threshold. 'Need " +
          "attention' means a human should re-check them, not that they are broken.",
        placeholders: {
          percent:
            "Whole-number percentage (already rounded, no % sign) of cells past the " +
            "warning threshold.",
        },
      },
      "editor.health.noneNeedAttention": {
        description:
          "Reassuring empty state of the health-breakdown popover, shown instead of " +
          "the 'biggest drags' list when nothing has decayed past the threshold. " +
          "Full sentence with a period.",
      },
      "editor.health.biggestDrags": {
        description:
          "Heading above the short list of the worst-scoring cells in the health " +
          "popover — the cells dragging the score down most. Idiomatic in English; " +
          "translate the meaning ('what is hurting the score most'), not the image.",
        maxLength: 24,
      },
      "editor.removeCell.translations": {
        description:
          "One clause in the list of what removing a cell destroys, in the removal " +
          "confirmation dialog. Counts the target-language lanes that hold a translation " +
          "of the cell. Reads as an item in a sentence, e.g. \u201cits translations in 3 " +
          "languages\u201d, so it starts lower-case and carries no full stop.",
        placeholders: {
          count:
            "The number of target languages; it also selects which plural form is used.",
        },
      },
      "editor.removeCell.takes": {
        description:
          "One clause in the list of what removing a cell destroys, in the removal " +
          "confirmation dialog. Counts the voice recordings made against that cell. " +
          "Reads as an item in a sentence, so no leading capital and no full stop.",
        placeholders: {
          count:
            "The number of recordings; it also selects which plural form is used.",
        },
      },
      "editor.removeCell.comments": {
        description:
          "One clause in the list of what removing a cell destroys, in the removal " +
          "confirmation dialog. Counts every comment on the cell, replies and already- " +
          "resolved ones included. Reads as an item in a sentence, so no leading capital " +
          "and no full stop.",
        placeholders: {
          count: "The number of comments; it also selects which plural form is used.",
        },
      },
      "editor.removeCell.validations": {
        description:
          "One clause in the list of what removing a cell destroys, in the removal " +
          "confirmation dialog. Counts the reviewers whose approval currently stands on " +
          "the cell. Reads as an item in a sentence, so no leading capital and no full stop.",
        placeholders: {
          count: "The number of validations; it also selects which plural form is used.",
        },
      },
      "editor.removeCell.undoable": {
        description:
          "Last sentence of the 'Remove this cell?' confirmation. Removing a cell can now be " +
          "undone (Cmd/Ctrl+Z, the timeline's Undo button, or the History panel), which brings " +
          "back its translations, recordings, comments and validations.",
      },
      "editor.removeCell.milestoneWarning": {
        description:
          "Extra warning in the removal confirmation dialog, shown only when the cell " +
          "being removed is the one carrying a chapter or section heading. Removing it " +
          "takes that heading out of the chapter navigator.",
        placeholders: {
          label:
            "The heading as it appears in the file, e.g. a chapter number or a section " +
            "title. Content from the user's own document \u2014 never translate it.",
        },
      },
      "editor.health.staleSource": {
        description:
          "Amber warning row in the health popover counting cells whose pinned source text " +
          "has changed since the translation was last revised, so the translation may no " +
          "longer match what it was made from.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.reimport.sourceReview": {
        description:
          "Note that opens from the small (i) on a cell outlined in yellow after a sidebar re-import changed its source " +
          "text. Explains that the translation was kept and that validating the cell removes the outline.",
      },
      "editor.reimport.sourceReviewInfo": {
        description:
          "Screen-reader name of the small (i) button in the corner of a cell outlined in yellow after a re-import " +
          "changed its source text. Clicking it opens the explanation.",
      },
      "editor.rail.moreActions": {
        description:
          "Tooltip and screen-reader name of the '…' overflow button in a cell's " +
          "action rail (AQU-200). Opens a small menu holding the row's " +
          "lower-frequency actions — record, upload audio, play, text-to-speech, " +
          "footnote, comments, history — which no longer each get their own " +
          "button. A noun phrase naming what is inside, not an imperative.",
        maxLength: 20,
      },
      "editor.cell.openDetails": {
        description:
          "Tooltip and screen-reader name of the button on a cell's action rail that expands the cell's detail tabs. " +
          "Pairs with 'Close cell details'. Imperative.",
        maxLength: 30,
      },
      "editor.panel.resizeDefault": {
        description:
          "Screen-reader name of the drag handle on the edge of a right-hand sidebar panel, used when the panel gives no name of its own. Imperative.",
      },
      "editor.panel.resizeHistory": {
        description: "Screen-reader name of the drag handle that resizes the cell history panel. Imperative.",
      },
      "editor.panel.resizeComments": {
        description: "Screen-reader name of the drag handle that resizes the comments panel. Imperative.",
      },
      "editor.panel.resizeRule": {
        description: "Screen-reader name of the drag handle that resizes the rule details panel. Imperative.",
      },
      "editor.panel.resizeCheck": {
        description: "Screen-reader name of the drag handle that resizes the file check findings panel. Imperative.",
      },
      "editor.panel.resizeTranslationNotes": {
        description: "Screen-reader name of the drag handle that resizes the translation notes panel. Imperative.",
      },
      "editor.panel.resizeParallelBibles": {
        description: "Screen-reader name of the drag handle that resizes the parallel Bibles panel. Imperative.",
      },
      "editor.panel.resizeVerseResources": {
        description: "Screen-reader name of the drag handle that resizes the verse resources (Helps) panel. Imperative.",
      },
      "editor.translationNotes.loadFailed": {
        description:
          "Error line in the translation notes sidebar when the notes could not be fetched and the server gave no message.",
      },
      "editor.bookHealth.scoreSuffix": {
        description:
          "Small grey suffix after a chapter's progress words in the left book list, giving its health percentage. " +
          "Starts with a middle dot separator and a space; keep it.",
        placeholders: { score: "Chapter health score, 0–99, a whole number." },
        maxLength: 16,
      },
      "editor.bookHealth.showFewerCells": {
        description: "Small text button under an expanded chapter in the left book list that collapses its cell list.",
        maxLength: 24,
      },
      "editor.bookHealth.showMoreCells": {
        description: "Small text button under a long chapter in the left book list that reveals the remaining cells.",
        placeholders: { count: "Number of cells currently hidden." },
        maxLength: 28,
      },
      "editor.health.estimatePending": {
        description: "First line of the health-ribbon tooltip when the automatic health estimate has not been computed yet.",
      },
      "editor.health.estimate": {
        description: "First line of the health-ribbon tooltip for a chapter's automatic health estimate.",
        placeholders: { raw: "Estimate as a whole-number percentage." },
      },
      "editor.health.estimateTrend": {
        description:
          "Same as the automatic estimate line, with the local trend (a smoothed figure from this device) after a middle dot.",
        placeholders: { raw: "Estimate as a whole-number percentage.", trend: "Local trend as a whole-number percentage." },
      },
      "editor.health.evidenceUnavailable": {
        description:
          "First line of the health-ribbon tooltip when no source-evidence score exists yet for the pre-translation stage.",
      },
      "editor.health.evidence": {
        description: "First line of the health-ribbon tooltip for the pre-translation source-evidence score.",
        placeholders: { raw: "Score as a whole-number percentage." },
      },
      "editor.health.evidenceTrend": {
        description: "Same as the source match line, with the nearby average after a middle dot.",
        placeholders: { raw: "Score as a whole-number percentage.", trend: "Nearby average as a whole-number percentage." },
      },
      "editor.health.projectBasedNote": {
        description: "Note in the Cell Details -> Health tab explaining that the composite score is estimated from validated lines in this project.",
        placeholders: { count: "Number of validated project lines used as the baseline." },
      },
      "editor.health.projectBasedDraftNote": {
        description: "Note in the Cell Details -> Health tab when the estimate uses translated drafts as the baseline because fewer than 8 lines are validated.",
        placeholders: { count: "Number of translated draft lines used as the baseline." },
      },
      "editor.health.consistencyLabel": {
        description: "Card heading for the project-based consistency sub-score inside Cell Details -> Health.",
      },
      "editor.health.consistencyHelp": {
        description: "Short plain-language explanation under the Project consistency sub-score.",
      },
      "editor.health.naturalnessLabel": {
        description: "Card heading for the project-based naturalness sub-score inside Cell Details -> Health.",
      },
      "editor.health.naturalnessHelp": {
        description: "Short plain-language explanation under the Project naturalness sub-score.",
      },
      "editor.health.signalsHeading": {
        description: "Subheading above specific words, typo suggestions, or missing project terms flagged on the line.",
      },
      "editor.ai.copyError": {
        description: "Small button in the AI status popover that copies the raw error text to the clipboard. Imperative.",
        maxLength: 20,
      },
      "editor.ai.copyErrorDone": {
        description: "Label that replaces 'Copy error' for a moment after the raw error text is copied. Past tense.",
        maxLength: 20,
      },
      "editor.audio.record": {
        description:
          "Tooltip and screen-reader name of the microphone button in a cell's " +
          "action rail; it opens the recording modal to capture a spoken take of " +
          "that line. Imperative verb phrase.",
        maxLength: 24,
      },
      "editor.audio.recordingDisabled": {
        description:
          "Tooltip on the microphone button when recording is turned off for this " +
          "cell (for example a read-only or Git-backed project). A state " +
          "description, not an action.",
        maxLength: 28,
      },
      "editor.audio.micBlockedTooltip": {
        description:
          "Tooltip on the microphone button when the browser has denied microphone " +
          "permission. The second half tells the user the button still does " +
          "something — it opens a small help popover rather than recording.",
      },
      "editor.audio.micBlockedTitle": {
        description:
          "Bold heading of the small help popover shown after clicking a blocked " +
          "microphone button. A short state phrase, not a sentence.",
        maxLength: 28,
      },
      "editor.audio.micBlockedHelp": {
        description:
          "Body of the mic-permission help popover: the steps to re-allow the " +
          "microphone. The padlock emoji stands for the browser's site-settings " +
          "icon in the address bar — keep the emoji. Two short sentences in a " +
          "narrow (about 13rem) popover, so keep it compact.",
      },
      "editor.cell.addComment": {
        description:
          "Overflow-menu item that starts a new comment thread on this cell. " +
          "Imperative; 'comment' here means a discussion note between team members " +
          "about the translation, not a footnote in the text.",
        maxLength: 24,
      },
      "editor.cell.closeDetails": {
        description:
          "Screen-reader name of the X button in the header of the panel that " +
          "expands under a cell row (back-translation, audio, footnotes, history). " +
          "It collapses that panel only; it does not close the file or the editor.",
      },
      "editor.cellDetail.title": {
        description:
          "Heading of the pop-up that opens when someone double-clicks a cell " +
          "row — the same tabs the panel under the row shows, given the whole " +
          "screen. '{ref}' is the cell's own name, a scripture reference like " +
          "'GEN 1:1' or a line number. Keep it short; it sits on one line beside " +
          "the previous/next controls.",
        maxLength: 32,
        placeholders: {
          ref: "The cell's own name — a scripture reference such as 'GEN 1:1', or 'row 12' when the file has no references.",
        },
      },
      "editor.cellDetail.description": {
        description:
          "One line under that heading saying what the pop-up holds, so someone " +
          "who opened it by accident can see what it is for. The four nouns are " +
          "the tabs inside it.",
      },
      "editor.cellDetail.previous": {
        description:
          "Screen-reader name of the control that moves the open pop-up to the " +
          "cell ABOVE this one in the file, without closing it. Disabled on the " +
          "first cell.",
        maxLength: 24,
      },
      "editor.cellDetail.next": {
        description:
          "Screen-reader name of the control that moves the open pop-up to the " +
          "cell BELOW this one in the file, without closing it. Disabled on the " +
          "last cell.",
        maxLength: 24,
      },
      "editor.waveform.scrubber": {
        description:
          "Screen-reader name of the waveform strip drawn under a cell's " +
          "translation. It behaves as a slider over the clip's duration: dragging " +
          "moves playback position. 'Scrubber' is the audio-editing term for that " +
          "control; use whatever the target language calls it.",
      },
      "editor.waveform.seekTooltip": {
        description:
          "Tooltip on a ready waveform explaining that clicking it jumps playback " +
          "to that point in the clip. 'Seek' is the audio sense of moving the " +
          "playback position, not searching for something.",
      },
      "editor.waveform.loading": {
        description:
          "Tooltip while the waveform's peak data is being downloaded and decoded. " +
          "The trailing three periods are literal in the English source here " +
          "(not the … glyph used elsewhere); use the target language's normal " +
          "continuation mark.",
      },
      "editor.waveform.needsLoadTooltip": {
        description:
          "Tooltip on a waveform that has not been fetched yet, because the project " +
          "is set to load audio only on demand. Explains that clicking downloads " +
          "the clip and draws its waveform — it does not start playback.",
      },
      "editor.waveform.load": {
        description:
          "Tiny (10px) label centred inside a not-yet-loaded waveform strip, " +
          "beside a download icon. Clicking fetches and draws the waveform. Very " +
          "little room — abbreviate before wrapping.",
        maxLength: 18,
      },
      "editor.waveform.decodeErrorTooltip": {
        description:
          "Tooltip when the clip downloaded but its audio could not be decoded into " +
          "a waveform. Two clauses: what went wrong, then what to do.",
      },
      "editor.waveform.retryTooltip": {
        description:
          "Tooltip on the amber retry overlay shown after a waveform failed to " +
          "load. Two clauses: what went wrong, then what to do. Only the waveform " +
          "drawing failed — the recording itself is fine and still plays.",
      },
      "editor.waveform.retry": {
        description:
          "Tiny (10px) label of the retry overlay inside a failed waveform strip, " +
          "beside a circular-arrow icon. Imperative; retries drawing the waveform, " +
          "not the recording.",
        maxLength: 18,
      },
      "editor.waveform.trimStart": {
        description:
          "Screen-reader name of the vertical line marking where the part of a " +
          "recording that plays begins. Dragging it (or focusing it and pressing " +
          "the arrow keys) trims silence off the start; nothing is deleted. A " +
          "noun phrase naming the line, not a command.",
      },
      "editor.waveform.trimEnd": {
        description:
          "Screen-reader name of the vertical line marking where the part of a " +
          "recording that plays ends. Dragging it trims silence off the end; " +
          "nothing is deleted. A noun phrase naming the line, not a command.",
      },
      "editor.audio.upload": {
        description:
          "Tooltip and screen-reader name of the upload button in a cell's action " +
          "rail, which opens the file picker to attach an existing audio file " +
          "recorded elsewhere (typically on a phone). Distinct from recording in " +
          "the app.",
        maxLength: 24,
      },
      "editor.audio.uploadSignIn": {
        description:
          "Error shown in that popover when the user is signed out: uploading a " +
          "recording needs an account. Imperative sentence telling them what to do, " +
          "not an accusation.",
      },
      "editor.attachments.attach": {
        description:
          "Tooltip and screen-reader name of the paperclip button in a cell's " +
          "action rail, which opens a file picker to attach a screenshot or other " +
          "reference image to that one cell. 'Attach' as a verb — this adds a file " +
          "to the cell, it does not upload a translation.",
        maxLength: 20,
      },
      "editor.attachments.signIn": {
        description:
          "Error shown in the rail's popover when a signed-out user tries to " +
          "attach a file. Imperative sentence telling them what to do, not an " +
          "accusation.",
      },
      "editor.attachments.countTooltip": {
        description:
          "Tooltip of that same paperclip button when the cell already has " +
          "attachments, stating how many. Count-governed.",
        placeholders: {
          count: "How many attachments the cell has. Always 1 or more here.",
        },
        maxLength: 22,
      },
      "editor.attachments.drawerTitle": {
        description:
          "Heading of the right-hand attachments panel, which previews every " +
          "attachment in the open file grouped by the cell it belongs to. A plural " +
          "noun naming the panel's contents.",
        maxLength: 16,
      },
      "editor.attachments.closeLabel": {
        description:
          "Screen-reader name of the X button that closes the attachments panel. " +
          "Icon-only, so this string is the only name it has.",
      },
      "editor.attachments.resizeLabel": {
        description:
          "Screen-reader name of the drag handle on the panel's left edge, which " +
          "makes the panel wider or narrower.",
      },
      "editor.attachments.empty": {
        description:
          "Message filling the attachments panel when the open file has no " +
          "attachments on any cell. Full sentence with a period; states the fact " +
          "rather than instructing, since the way to add one is on the cell itself.",
      },
      "editor.attachments.loading": {
        description:
          "Placeholder in the attachments panel while the file's attachments are " +
          "being fetched. Ends with an ellipsis glyph (…).",
      },
      "editor.attachments.loadError": {
        description:
          "Message in the attachments panel when the fetch failed. Two short " +
          "sentences: what happened, then what to check. Never blames the user's " +
          "data — nothing has been lost.",
      },
      "editor.attachments.truncated": {
        description:
          "Notice at the top of the attachments panel when the file holds more " +
          "attachments than the panel will list, stating how many are shown.",
        placeholders: {
          count:
            "How many attachments the panel is showing — not the file's total, " +
            "which is larger. A number already formatted for the locale.",
        },
      },
      "editor.attachments.openFull": {
        description:
          "Link/button under an attachment's preview in the panel that opens the " +
          "image at full size in a new browser tab.",
        maxLength: 18,
      },
      "editor.attachments.remove": {
        description:
          "Screen-reader name and tooltip of the button that detaches an " +
          "attachment from its cell, for every collaborator. 'Remove' rather than " +
          "'Delete': the file is detached, not scrubbed from history.",
        maxLength: 20,
      },
      "editor.attachments.removeFailed": {
        description:
          "Error shown beside an attachment when detaching it failed. Full " +
          "sentence with a period; the attachment is still there.",
      },
      "editor.attachments.previewAlt": {
        description:
          "Alt text of an attachment's inline image preview in the panel.",
        placeholders: {
          name:
            "The uploaded file's own name, e.g. 'chapter-3-layout.png'. Content, " +
            "so never translate the substituted value.",
        },
      },
      "editor.attachments.openInDrawer": {
        description:
          "Screen-reader name of an attachment link rendered under a cell in the " +
          "editor. Clicking it opens the right-hand attachments panel scrolled to " +
          "that attachment, which is what this string has to convey.",
      },
      "editor.attachments.cellGroupUnlabelled": {
        description:
          "Heading of a group in the attachments panel when the cell it collects " +
          "has no canonical reference (no verse address) to name it by. A noun " +
          "phrase standing in for that missing label.",
        maxLength: 20,
      },
      "editor.file.loadErrorTitleNamed": {
        description:
          "Heading of the panel filling the editing area when a named file failed " +
          "to load. Reassuring, not technical; the body text explains that nothing " +
          "was lost.",
        placeholders: {
          fileName:
            "The file's own name as the user typed or imported it — user data, so " +
            "never translate the substituted value.",
        },
      },
      "editor.file.loadErrorTitle": {
        description:
          "Same failure heading as editor.file.loadErrorTitleNamed, used when the " +
          "file's name is not known yet.",
      },
      "editor.file.loadErrorBody": {
        description:
          "Body of the failed-to-load panel. First sentence reassures that the " +
          "user's work is intact; second suggests the likely cause and the fix. " +
          "Two short sentences.",
      },
      "editor.file.retryLoad": {
        description:
          "Button in the failed-to-load panel that fetches the file again. " +
          "Imperative. Distinct from the bare common.retry because it names what " +
          "is being retried.",
        maxLength: 24,
      },
      "editor.file.loadingFromCloud": {
        description:
          "Accessible label of the skeleton shown while a file's cells are being " +
          "fetched from the server. It is a plain read, so it must NOT say " +
          "'syncing' — that word is reserved in this app for pushing the user's " +
          "own unsaved edits.",
      },
      "editor.file.loadingLanguages": {
        description:
          "Accessible label and status pill of the placeholder that stands in " +
          "for the editor's rows while the project's target languages load " +
          "(usually under a second). The rows are hidden because until then the " +
          "app cannot tell which language's translations to show beside them. " +
          "A plain read, so it must not say 'syncing'.",
      },
      "editor.file.noneSelectedTitle": {
        description:
          "Heading of the neutral empty state filling the editing area when the " +
          "project has files but none is open yet. A state description, not an error.",
        maxLength: 28,
      },
      "editor.file.noneSelectedBody": {
        description:
          "Body under editor.file.noneSelectedTitle, pointing at the file list in " +
          "the left sidebar. One imperative sentence.",
      },
      "editor.file.noFilesTitle": {
        description:
          "Heading of the empty state when the project contains no files at all, so " +
          "there is nothing to pick from the sidebar. Not an error — the project is " +
          "simply new.",
        maxLength: 28,
      },
      "editor.file.noFilesBody": {
        description:
          "Body under editor.file.noFilesTitle. 'Import' means bringing an existing " +
          "document (USFM, docx, subtitles, audio…) into the project.",
      },
      "editor.file.noFilesImportFloor": {
        description:
          "Replaces editor.file.noFilesBody for a member whose role is below the " +
          "project's import floor, where the empty state offers no Import button. " +
          "It names the role that may import instead, so the state is never a dead " +
          "end. One short sentence; {role} is already a plural role noun, so the " +
          "sentence takes a plural verb.",
        placeholders: {
          role: "Plural name of the lowest role that may import a source file in " +
            "this project, e.g. \"Project Leads\" or \"Maintainers\" — read from " +
            "the organization's configured import floor, so it varies per project.",
        },
      },
      "editor.file.importFile": {
        description:
          "Call-to-action button in the no-files empty state; it opens the import " +
          "dialog. Imperative, and 'import' in the bring-a-document-in sense.",
        maxLength: 24,
      },
      "editor.file.emptyNamedTitle": {
        description:
          "Heading shown when the open file loaded successfully but contains no " +
          "cells yet. Names the file so the user knows which one is empty.",
        placeholders: {
          fileName:
            "The file's own name as the user typed or imported it — user data, so " +
            "never translate the substituted value.",
        },
      },
      "editor.file.emptyTitle": {
        description:
          "Same empty-file heading as editor.file.emptyNamedTitle, used when the " +
          "file's name is not known. 'Cells' are the numbered translation units " +
          "(usually a verse or a line) the editor lists one per row.",
      },
      "editor.file.emptyBody": {
        description:
          "Body under the empty-file heading, offering the two ways forward: import " +
          "content into the file, or type directly into the first row.",
      },
      "editor.file.importContent": {
        description:
          "Call-to-action button in the empty-file state; it opens the import dialog " +
          "to add cells to the file that is already open. Imperative.",
        maxLength: 24,
      },
      "editor.stale.directLabel": {
        description:
          "Screen-reader name of the amber warning triangle in a cell's action rail " +
          "shown when the source text this translation was pinned to has since been " +
          "edited. A state description read aloud in place of the icon.",
      },
      "editor.stale.directTooltip": {
        description:
          "Tooltip behind that amber triangle, spelling out the state: the source " +
          "moved on after this translation was last revised, so the translation may " +
          "no longer match. Full sentence.",
      },
      "editor.stale.upstreamLabel": {
        description:
          "Screen-reader name of the violet dotted-border branch icon, shown when " +
          "this cell's own source is unchanged but something earlier in the chain of " +
          "linked projects it derives from has changed.",
      },
      "editor.stale.upstreamTooltip": {
        description:
          "Tooltip behind that violet icon. 'Upstream' and 'ancestry' refer to the " +
          "chain of linked projects this translation derives from — the change " +
          "happened in one of those, not in this project's own source.",
      },
      "editor.media.emptyTitle": {
        description:
          "Heading of the drop zone shown when a time-ordered (audio/video) file has " +
          "no media attached yet. 'Media' means the audio or video recording the " +
          "timeline's clips are cut from.",
        maxLength: 36,
      },
      "editor.media.dropHint": {
        description:
          "Line under editor.media.emptyTitle offering drag-and-drop. It ends with " +
          "'or' on purpose: the file-picker button follows immediately below and " +
          "completes the sentence. Keep that dangling-conjunction structure, or " +
          "rephrase so the button still reads as the alternative.",
      },
      "editor.media.choose": {
        description:
          "Button under the drop zone that opens the operating system's file picker " +
          "for an audio or video file. Imperative.",
        maxLength: 26,
      },
      "editor.media.adding": {
        description:
          "Status line replacing the drop zone while the chosen media is being " +
          "attached, beside a spinner. Present-participle status text.",
      },
      "editor.timeline.linkVideoMoreLabel": {
        description:
          "Screen-reader name of the (i) button beside the Link a film dialog's one-line " +
          "description. Clicking it opens the rest of the explanation in place, under the line.",
      },
      "editor.timeline.linkVideoPlaceholder": {
        description:
          "Grey example text inside the Link a film dialog's address field, shown while it is " +
          "empty. Says what kind of address the field takes: a YouTube link or a direct link to " +
          "a video file.",
      },
      "editor.media.urlPlaceholder": {
        description:
          "Grey example text inside the address field on an empty file's media card, shown while " +
          "it is empty. This field takes a direct link to an audio or video file, which becomes the " +
          "file's source recording; a YouTube link does not work here, so it says so.",
      },
      "editor.media.urlLabel": {
        description:
          "Screen-reader name of the text field for pasting a direct link to an " +
          "audio or video file hosted elsewhere. A noun phrase naming the field.",
      },
      "editor.media.attach": {
        description:
          "Button beside the media URL field that links that URL to the file. " +
          "Imperative. 'Attach' rather than 'upload' because nothing is copied — " +
          "the clip keeps streaming from its original location.",
        maxLength: 14,
      },
      "editor.media.urlHint": {
        description:
          "Explanatory line under the media URL field. The point after the dash is " +
          "reassurance about what is stored: only timing information is kept in the " +
          "project, the audio itself stays at the URL the user provided.",
      },
      "editor.media.linkedVideoTitle": {
        description:
          "Heading of the empty state for a time-ordered file whose media is a " +
          "LINKED YouTube video rather than an uploaded clip. It replaces " +
          "editor.media.emptyTitle for such a file, which does have media. " +
          "'Linked' means the video stays on YouTube and only plays here.",
        maxLength: 36,
      },
      "editor.media.linkedVideoTitleGeneric": {
        description:
          "The same heading as editor.media.linkedVideoTitle for a linked video " +
          "that is not on YouTube, so the service cannot be named.",
        maxLength: 30,
      },
      "editor.media.linkedVideoNoCaptions": {
        description:
          "Line under that heading when the file has no captions yet, shown to " +
          "someone who cannot attach them (below maintainer). 'Captions' are the " +
          "timed lines of text the translator works from; once attached they " +
          "become this file's rows, which the reader will then translate. " +
          "'Maintainer' is the project role name; match the members screen.",
      },
      "editor.media.linkedVideoCaptionsOn": {
        description:
          "The same line once caption tracks DO exist on this file's timeline. It " +
          "exists so the empty table never claims the file has no captions: the " +
          "tracks keep their text in their own files, so none of it appears as " +
          "rows here. Names the tracks so the reader can find them.",
        placeholders: {
          tracks:
            "Comma-separated names of the caption tracks attached to this file's " +
            "timeline, in timeline order — user-authored names, left untranslated.",
        },
      },
      "editor.media.openMediaView": {
        description:
          "Button in that empty state that switches this file to the Media view " +
          "(the video-and-timeline view) where the linked video plays. Imperative. " +
          "'Media view' must match the name in the view switcher.",
        maxLength: 24,
      },
      "editor.media.linkedVideoUseRecording": {
        description:
          "Quiet line under the 'Attach captions' button in the linked-video empty " +
          "state, offering a second way in. Lower-case and starting with 'or' " +
          "because it continues the button above it. {link} is the clickable part " +
          "(editor.media.linkedVideoUseRecordingLink); only it is underlined. " +
          "AQU-1681: a second line of the same shape wraps " +
          "editor.media.linkedVideoUseSoundLink.",
        placeholders: {
          link:
            "The clickable words, editor.media.linkedVideoUseRecordingLink or " +
            "editor.media.linkedVideoUseSoundLink.",
        },
        maxLength: 40,
      },
      "editor.media.linkedVideoUseRecordingLink": {
        description:
          "The clickable part of that line. It opens a second step for uploading " +
          "an audio or video file of this same video instead; its speech is split " +
          "into rows for this file. Lower-case: it continues the sentence.",
        maxLength: 44,
      },
      "editor.media.linkedVideoAddRecording": {
        description:
          "The same link when there is no 'Attach captions' button above it (the " +
          "person may upload a file but not attach captions), so it stands on its " +
          "own and starts with a capital.",
        maxLength: 44,
      },
      "editor.media.linkedVideoRecordingTitle": {
        description:
          "Heading of that second step of the linked-video empty state: upload an " +
          "audio or video file of this same video, and its speech becomes this " +
          "file's rows.",
        maxLength: 44,
      },
      "editor.media.linkedVideoBackToCaptions": {
        description:
          "Link at the bottom of that second step that goes back to the first " +
          "one, where captions are attached.",
        maxLength: 32,
      },
      "editor.media.linkedVideoUploadHint": {
        description:
          "Caveat under that offer, for a YouTube video. The uploaded file is cut " +
          "into this file's rows where its speech is, so a file that runs to a " +
          "different timing than the video would put the rows out of step with it. " +
          "The last sentence says the video keeps its own sound after the upload; " +
          "'Sound menu' is the 'Sound: …' button in the video's bottom-right " +
          "corner (editor.timeline.soundSourcePillVideo).",
      },
      "editor.media.linkedVideoUploadHintGeneric": {
        description:
          "The same caveat for a linked video that is not on YouTube, where there " +
          "is no Sound menu: the uploaded file becomes what plays.",
      },
      "editor.media.linkedVideoAttachHint": {
        description:
          "Line under the linked-video empty state's heading, shown to a maintainer " +
          "when the file has no captions yet. Attaching a caption file (the next " +
          "button, 'Attach captions') turns its timed lines into this file's own " +
          "rows, which is what the translator then works on. VTT, SRT and SBV are " +
          "file formats; keep them as they are.",
      },
      "editor.media.linkedVideoStudioCaptions": {
        description:
          "Second line under that one, only for a YouTube video. Aquilla cannot read " +
          "a YouTube video's captions itself, but whoever uploaded the video can " +
          "download them as a caption file in YouTube Studio (YouTube's site for " +
          "channel owners) and attach it here. 'YouTube Studio' is a product name; " +
          "keep it as it is.",
      },
      "editor.media.linkedVideoStudioVideo": {
        description:
          "Line on the 'Make rows from an audio or video file' step, only for a " +
          "YouTube video. " +
          "Whoever uploaded the video can download it as a video file in YouTube " +
          "Studio, and that file can be uploaded on this step. 'YouTube Studio' is a " +
          "product name; keep it as it is.",
      },
      "editor.media.useTrackAsRows": {
        description:
          "Button in the same empty state, one per caption track already on the " +
          "Media view's timeline. Pressing it (after a confirmation) copies that " +
          "track's captions into this file as its rows, ready to translate.",
        placeholders: {
          track: "The caption track's name, user-authored, left untranslated.",
        },
        maxLength: 60,
      },
      "editor.media.useTrackAsRowsHint": {
        description:
          "Note under those buttons when there is more than one caption track: " +
          "only the chosen track becomes rows, the others stay on the timeline.",
      },
      "editor.media.linkedVideoUseSoundLink": {
        description:
          "Clickable part of a second quiet line in the linked-video empty state, " +
          "shown only to a maintainer on a video that is not on YouTube. It sits " +
          "inside editor.media.linkedVideoUseRecording ('or {link}'), so it is " +
          "lower-case and continues that sentence. It opens a step where Aquilla " +
          "takes the video's OWN soundtrack (nothing to upload) and splits its " +
          "speech into this file's rows.",
        maxLength: 44,
      },
      "editor.media.linkedVideoSoundTitle": {
        description:
          "Heading of that step: the rows of this file are made from the speech in " +
          "the linked video's own soundtrack.",
        maxLength: 44,
      },
      "editor.media.linkedVideoSoundHint": {
        description:
          "Explanation under that heading. Aquilla downloads the video's soundtrack " +
          "and stores a copy with this file (so it keeps working if the video moves), " +
          "cuts it into one row per stretch of speech wherever the speaking pauses, " +
          "and turns each row's speech into text automatically. 'Timed to the video' " +
          "means each row starts and ends at the moment in the video where it is said.",
      },
      "editor.media.linkedVideoSoundReadingTracks": {
        description:
          "Status beside a spinner while the step reads which soundtracks the video " +
          "offers (a streamed film has one per dubbed language).",
      },
      "editor.media.linkedVideoSoundTrackLabel": {
        description:
          "Label before the button that picks which of the video's soundtracks to " +
          "use; each soundtrack is a language the film is dubbed into. Defaults to " +
          "the project's source language.",
        maxLength: 24,
      },
      "editor.media.linkedVideoSoundStart": {
        description:
          "Primary button on that step that starts downloading the soundtrack and " +
          "making the rows. Imperative.",
        maxLength: 20,
      },
      "editor.media.linkedVideoSoundDownloading": {
        description:
          "Progress line while the video's soundtrack downloads, when its size is " +
          "not known in advance (the progress bar under it is indeterminate).",
      },
      "editor.media.linkedVideoSoundDownloadingPercent": {
        description:
          "The same progress line when the share already downloaded is known.",
        placeholders: { percent: "Whole number from 0 to 100." },
      },
      "editor.media.linkedVideoSoundSaving": {
        description:
          "Progress line while the downloaded soundtrack is uploaded and stored with " +
          "this file, after the download and before the rows are made.",
      },
      "editor.media.linkedVideoSoundMakingRows": {
        description:
          "Progress line while the rows are being created from the stored soundtrack. " +
          "It stays until the rows appear.",
      },
      "editor.media.linkedVideoSoundCancelled": {
        description:
          "Shown after the person pressed Cancel during the download or the upload: " +
          "the run stopped and no rows or copy were kept.",
      },
      "editor.media.videoSound.fetchFailed": {
        description:
          "Error on that step when the video's soundtrack could not be downloaded " +
          "even after retrying.",
      },
      "editor.media.videoSound.fileUnreadable": {
        description:
          "Error when the linked video is a direct link to a video file and the " +
          "browser could not download it, most often because the server hosting it " +
          "does not allow pages on other websites to read it.",
      },
      "editor.media.videoSound.tooLarge": {
        description:
          "Error when the linked video file is larger than Aquilla stores for one " +
          "file, so no copy of it can be kept.",
      },
      "editor.media.videoSound.empty": {
        description: "Error when the video's soundtrack downloaded with nothing in it.",
      },
      "editor.media.videoSound.noSeparateSound": {
        description:
          "Error when the streamed video carries its sound only inside the picture " +
          "streams, with no soundtrack Aquilla can download on its own.",
      },
      "editor.media.videoSound.encrypted": {
        description:
          "Error when the streamed video's soundtrack is encrypted (copy-protected), " +
          "which Aquilla does not try to get around.",
      },
      "editor.media.videoSound.unsupportedFormat": {
        description:
          "Error when the streamed video's soundtrack uses an older streaming format " +
          "(MPEG-TS) that the browser cannot decode on its own.",
      },
      "editor.media.videoSound.decodeFailed": {
        description:
          "Error when the browser could not turn the downloaded soundtrack into " +
          "sound it can analyse, usually because it does not support the audio codec.",
      },
      "editor.media.videoSound.offset": {
        description:
          "Error when the soundtrack does not start at the same moment as the " +
          "picture (for example, one has an intro the other lacks). Rows made from " +
          "it would not line up with the video, so none are made. 's' is seconds.",
        placeholders: { seconds: "Seconds of difference, one decimal place, e.g. 4.0." },
      },
      "editor.timeline.trackUseAsRows": {
        description:
          "Item in a caption track's right-click menu on the Media view's " +
          "timeline, offered only on a linked video that has no rows yet. It turns " +
          "this track's captions into the file's own rows (after a confirmation).",
        maxLength: 32,
      },
      "editor.timeline.trackHide": {
        description:
          "Item in a timeline track's right-click menu (and its ⋯ menu) on the Media " +
          "view. It hides the track's lane on this person's own screen only — nothing " +
          "is deleted or muted, and nobody else is affected. A 'track' is one row of the " +
          "timeline, e.g. the source audio or a dub track.",
        maxLength: 30,
      },
      "editor.timeline.trackHideCount": {
        description:
          "The same item when several timeline tracks are selected: hides all of them " +
          "on this person's own screen.",
        placeholders: { count: "How many tracks will be hidden; it also selects the plural form." },
        maxLength: 30,
      },
      "editor.timeline.trackHideBusy": {
        description:
          "Hover text on the greyed-out 'Hide track' item while that track is recording " +
          "a take or being dragged, which is when it may not be hidden.",
      },
      "editor.timeline.hiddenTracks": {
        description:
          "Label of a toolbar menu button on the Media view's timeline, shown only while " +
          "the person has hidden some tracks. Opening it lists those tracks so each can " +
          "be shown again. Keep the count in brackets after the words.",
        placeholders: { count: "How many tracks are hidden; it also selects the plural form." },
        maxLength: 26,
      },
      "editor.timeline.hiddenTracksAria": {
        description:
          "Screen-reader name of that 'Hidden tracks' menu button.",
      },
      "editor.timeline.hiddenTracksNote": {
        description:
          "A heading at the top of the 'Hidden tracks' menu saying that hiding applies " +
          "only to this person, on this device — collaborators still see the tracks.",
        maxLength: 40,
      },
      "editor.timeline.showTrack": {
        description:
          "Item in the 'Hidden tracks' menu that brings one hidden timeline track back " +
          "into view.",
        placeholders: { name: "The track's own name, e.g. 'Source audio' or a name someone gave it. Content, never translate." },
      },
      "editor.timeline.showAllTracks": {
        description:
          "Last item in the 'Hidden tracks' menu: brings every hidden track back into view.",
        maxLength: 30,
      },
      "editor.timeline.useAsRowsTitle": {
        description:
          "Heading of the confirmation that item opens. A question; the answer " +
          "buttons are 'Cancel' and editor.timeline.useAsRowsConfirm.",
        placeholders: {
          track: "The caption track's name, user-authored, left untranslated.",
        },
      },
      "editor.timeline.useAsRowsBody": {
        description:
          "Body of that confirmation. 'Text view' and 'Source text' must match the " +
          "view switcher's Text tab and the timeline row named Source text. The " +
          "track disappears from the timeline because its captions are now the " +
          "file's rows, which the Source text row draws.",
      },
      "editor.timeline.useAsRowsConfirm": {
        description: "Confirm button of that confirmation. Short imperative.",
        maxLength: 24,
      },
      "editor.timeline.useAsRowsFailed": {
        description:
          "Error shown in that confirmation when the change could not be saved " +
          "(for example the track changed meanwhile). The dialog stays open.",
      },
      "editor.timeline.menuCheckCharacters": {
        description: "Check menu row that opens the review of lines whose speaking character disagrees between sources.",
      },
      "editor.timeline.menuFilm": {
        description: "Sources menu row for the film (video) linked to this file; its badge says Linked or Not linked.",
      },
      "editor.timeline.menuAudioCues": {
        description:
          "Sources menu row for the file's source cues: the timed transcript of what is said in the film, " +
          "imported from an audio VTT. The same name as the timeline row that shows those cues, so say it " +
          "the same way in both places. Its badge says how many.",
      },
      "editor.timeline.neverPaired": {
        description:
          "Notice in the timeline's pairing mode when a file's audio cues have never been paired " +
          "with its subtitles. Shown while the Pairings drawer is open.",
        placeholders: {
          repairAll: "The label of the drawer's button, exactly as translated: editor.timeline.cueLinkRepairAll ('Re-pair everything').",
        },
      },
      "editor.timeline.soundSourceTrigger": {
        description:
          "Tooltip and accessible name of the 'Sound: …' button in a YouTube " +
          "video's bottom-right corner, on a file that also has an uploaded " +
          "recording. Says which sound is playing under the picture now.",
        placeholders: {
          source:
            "The current choice, exactly as listed in the menu: " +
            "editor.timeline.soundSourceVideo or editor.timeline.soundSourceRecording.",
        },
      },
      "editor.timeline.soundSourcePillVideo": {
        description:
          "Text of that button when the video plays with its own sound (the " +
          "default). Short: it sits over a small video picture, with a down arrow " +
          "after it that opens the menu. 'Sound' is a noun, as in audio.",
        maxLength: 18,
      },
      "editor.timeline.soundSourcePillRecording": {
        description:
          "Text of the same button when the uploaded recording plays instead and " +
          "the video is silent. Short, like editor.timeline.soundSourcePillVideo.",
        maxLength: 18,
      },
      "editor.timeline.soundSourceHeading": {
        description:
          "Heading of that menu: which sound plays with the video. A noun phrase, " +
          "as in the audio you hear during playback, not a verb.",
        maxLength: 24,
      },
      "editor.timeline.soundSourceVideo": {
        description:
          "Menu choice: play the YouTube video with its own soundtrack. The default. " +
          "Also the label of the dashed placeholder on the timeline's Source audio " +
          "lane of a linked video with no rows yet: what that lane holds is the " +
          "video's own sound.",
        maxLength: 40,
      },
      "editor.timeline.noCaptionsYet": {
        description:
          "Shown inside the empty 'Source text' lane of the Media view's timeline " +
          "on a linked video with no rows yet. A maintainer sees an 'Attach " +
          "captions' link after it (importExport.captionTrack.attach).",
        maxLength: 32,
      },
      "editor.timeline.soundSourceRecording": {
        description:
          "Menu choice: play the recording the user uploaded to this file instead " +
          "of the video's own sound. The video is then silent and follows the " +
          "recording.",
        placeholders: {
          name: "The uploaded recording's file name, e.g. episode.wav. Left as is.",
        },
      },
      "editor.timeline.soundSourceRecordingUnnamed": {
        description:
          "The same choice when the recording has no file name to show.",
        maxLength: 40,
      },
      "editor.footnotes.label": {
        description:
          "Heading of the footnote strip under a cell, and the name of the footnote " +
          "tab in a cell's expansion panel. A footnote here is a translator's note " +
          "carried inside the biblical text itself (a \\f marker in USFM), NOT a " +
          "team comment. Plural noun.",
        maxLength: 16,
      },
      "editor.footnotes.trayRegion": {
        description:
          "Screen-reader name of the tray docked at the bottom of the editor that " +
          "collects the footnotes of whichever rows are currently on screen. " +
          "'Visible' means 'in the rows you can currently see', not 'not hidden'.",
      },
      "editor.footnotes.trayHint": {
        description:
          "Sub-line under the tray's heading explaining that its contents change as " +
          "the user scrolls the editor. A sentence fragment describing behaviour, " +
          "not an instruction. Truncated when too long, so keep it short.",
        maxLength: 34,
      },
      "editor.footnotes.closeTray": {
        description:
          "Screen-reader name of the X button that hides the bottom footnote tray. " +
          "It closes the tray only; the footnotes themselves are untouched.",
      },
      "editor.footnotes.trayEmpty": {
        description:
          "Empty state inside the footnote tray: the rows currently on screen have " +
          "no footnotes. Scrolling elsewhere may show some. Full sentence.",
      },
      "editor.footnotes.docxReadOnly": {
        description:
          "Amber badge beside the footnote heading for a file imported from Word. " +
          "It warns that footnotes cannot be edited here yet, because writing them " +
          "back into the .docx is not safe. 'DOCX' is the file format name and " +
          "stays as-is; the middle dot separates the two halves.",
      },
      "editor.footnotes.addTarget": {
        description:
          "Small link-style button on a footnote row where the source has a note " +
          "but the translation has none yet; it creates the matching note on the " +
          "target side. Imperative.",
        maxLength: 26,
      },
      "editor.footnotes.noTarget": {
        description:
          "Italic placeholder on the target half of a footnote row when the " +
          "translation has no matching note and the user cannot create one. A state " +
          "description, not an error.",
        maxLength: 26,
      },
      "editor.footnotes.noSource": {
        description:
          "Italic placeholder on the source half of a footnote row when the " +
          "translation has a note the source does not — the reverse of " +
          "editor.footnotes.noTarget.",
        maxLength: 26,
      },
      "editor.footnotes.emptyNote": {
        description:
          "Italic placeholder standing in for a footnote whose text is blank, in " +
          "the read-only source view.",
        maxLength: 22,
      },
      "editor.footnotes.emptyTarget": {
        description:
          "Italic placeholder for a target-side footnote whose text is blank, shown " +
          "when the user cannot edit it (so it does not invite typing, unlike " +
          "editor.footnotes.addTranslation).",
        maxLength: 26,
      },
      "editor.footnotes.targetRole": {
        description:
          "Screen-reader-only label announcing that the following text is the " +
          "translated side of a footnote pair. Never visible; it exists so a " +
          "screen-reader user can tell the two halves of the row apart.",
      },
      "editor.footnotes.editPlaceholder": {
        description:
          "Placeholder inside the small textarea for typing a footnote's " +
          "translation. Trailing three periods are literal in the English source. " +
          "It tells the user what to type, so it must read as a prompt, not a label.",
      },
      "editor.footnotes.editLabel": {
        description:
          "Screen-reader name of that footnote textarea. A noun phrase naming the " +
          "field's purpose.",
      },
      "editor.footnotes.editMarker": {
        description:
          "Screen-reader name of the small numbered/lettered marker badge beside a " +
          "footnote; clicking it re-opens that note for editing.",
        placeholders: {
          label:
            "The footnote's marker as it appears in the text — a number ('3') or a " +
            "letter ('b'). Not translatable.",
        },
      },
      "editor.footnotes.clickToEdit": {
        description:
          "Screen-reader name of an editable footnote's text, telling the user the " +
          "text itself is the control that opens the editor.",
      },
      "editor.footnotes.translationLabel": {
        description:
          "Screen-reader name of the same footnote text when the user cannot edit " +
          "it — a plain noun phrase with no call to action.",
      },
      "editor.footnotes.addTranslation": {
        description:
          "Italic prompt shown in place of an editable but still-empty target " +
          "footnote, inviting the user to click and type. Trailing three periods " +
          "are literal in the English source.",
        maxLength: 24,
      },
      "editor.footnotes.deleteConfirm": {
        description:
          "Second state of the footnote Delete button: the user clicked Delete and " +
          "this click actually deletes the note. First person, deliberately " +
          "committing ('yes, I really mean it'). Use whatever a target-language " +
          "user would say to confirm a destructive step in a tiny inline button.",
        maxLength: 14,
      },
      "editor.footnotes.saveConflict": {
        description:
          "Inline error (role=alert) when saving a footnote failed because the " +
          "cell's text changed underneath the open editor, so the app can no longer " +
          "tell where the note belongs. The user's typing is preserved: the three " +
          "imperative steps are the recovery path and must stay in order.",
      },
      "editor.footnote.add": {
        description:
          "Title of the add-footnote dialog and the label of its confirming button " +
          "— the same words in both places. Imperative; it inserts a new note at " +
          "the current cursor position in the translation.",
        maxLength: 24,
        screenshot: "cell-editor",
      },
      "editor.footnote.addDescription": {
        description:
          "Sub-heading of the add-footnote dialog, naming the two things the dialog " +
          "asks for in order: the marker style, then the note text. 'Anchor' is the " +
          "word or phrase in the translation the note hangs off.",
        screenshot: "cell-editor",
      },
      "editor.footnote.markerStyle": {
        description:
          "Label above the pair of choices for how the footnote's marker is printed " +
          "in the text (a number or a letter). 'Marker' is the small raised " +
          "character readers click or look up.",
        maxLength: 20,
        screenshot: "cell-editor",
      },
      "editor.footnote.markerStyleGroup": {
        description:
          "Screen-reader name of the group containing the two marker-style buttons. " +
          "Never visible.",
        screenshot: "cell-editor",
      },
      "editor.footnote.markerNumbered": {
        description:
          "Title of the first marker-style option: markers are numbers that " +
          "renumber themselves as notes are added or removed. A noun naming the " +
          "scheme, not a command.",
        maxLength: 18,
        screenshot: "cell-editor",
      },
      "editor.footnote.markerNumberedDesc": {
        description:
          "One-line description under the Numbering option. 'Automatic' is the " +
          "selling point: the user does not maintain the numbers by hand.",
        screenshot: "cell-editor",
      },
      "editor.footnote.markerLettered": {
        description:
          "Title of the second marker-style option: markers are letters (a, b, c), " +
          "conventionally used for a second, separate series of notes. A noun " +
          "naming the scheme.",
        maxLength: 18,
        screenshot: "cell-editor",
      },
      "editor.footnote.markerLetteredDesc": {
        description:
          "One-line description under the Lettering option. The point is that " +
          "letters keep this note in a series of its own, separate from the " +
          "numbered notes.",
        screenshot: "cell-editor",
      },
      "editor.footnote.textLabel": {
        description:
          "Form label above the large textarea holding the note's wording in the " +
          "add-footnote dialog.",
        maxLength: 20,
        screenshot: "cell-editor",
      },
      "editor.footnote.textPlaceholder": {
        description:
          "Placeholder in that textarea, demonstrating the recommended shape of a " +
          "note: the quoted word from the verse, a colon, then the explanation. " +
          "It is an example, so translate both halves as example words rather than " +
          "as instructions. Trailing three periods are literal.",
        screenshot: "cell-editor",
      },
      "editor.footnote.attachedTo": {
        description:
          "First sentence of the help line under the footnote textarea, naming the " +
          "scripture reference the new note will be attached to. " +
          "editor.footnote.textHint follows it in the same paragraph.",
        placeholders: {
          ref:
            "Scripture reference of the cell, e.g. 'MAT 3:16'. Book codes and numbers " +
            "come from the project's data — do not translate the substituted value. " +
            "The app renders it monospaced and a shade darker than the rest of the " +
            "line, so it must stay a placeholder.",
        },
        screenshot: "cell-editor",
      },
      "editor.footnote.textHint": {
        description:
          "Advice under the footnote textarea, explaining the colon convention that " +
          "editor.footnote.textPlaceholder demonstrates. A recommendation, not a " +
          "requirement.",
        screenshot: "cell-editor",
      },
      "editor.footnote.targetPreview": {
        description:
          "Label above the read-only rendering of the translated cell with the new " +
          "marker inserted, so the user can see where the note will land before " +
          "committing. 'Target' means the translation, as opposed to the source.",
        maxLength: 22,
        screenshot: "cell-editor",
      },
      "editor.footnote.previewEmptyCell": {
        description:
          "Stand-in shown inside the add-footnote preview when the translated cell " +
          "has no text at all, so there is nothing to preview. A state description.",
        maxLength: 20,
        screenshot: "cell-editor",
      },
      "editor.milestone.region": {
        description:
          "Screen-reader name of the prev / picker / next control group in the " +
          "editor header that moves between the file's major divisions. It stays " +
          "generic because the divisions differ by file type (chapters, slides, " +
          "stories…); each kind's own labels are keyed under " +
          "editor.milestone.<kind>.*, with the noun written into the sentence.",
      },
      "editor.milestone.cellRange": {
        description:
          "Label of a cell-range row nested under a division in the picker, and the " +
          "same row's text value. 'Cells' are the numbered translation units; the " +
          "range is inclusive.",
        placeholders: {
          range: MILESTONE_RANGE_PLACEHOLDER,
        },
      },
      "editor.pericope.trigger": {
        description:
          "Label of the button in the editor header that opens the list of " +
          "suggested next passages. Sits next to the chapter picker on the same " +
          "short toolbar row, so it has to stay about as short as the English.",
        maxLength: 24,
      },
      "editor.pericope.heading": {
        description:
          "Heading inside that button's popover, above the two-to-four suggested " +
          "ranges. 'Passage' is a stretch of verses a translator takes on as one " +
          "piece of work — not a chapter and not a single verse.",
        maxLength: 32,
      },
      "editor.pericope.range": {
        description:
          "One suggested range, e.g. 'Genesis 1:1–2:3'. Reorder the parts if the " +
          "language puts the book name after the numbers; keep the dash between " +
          "the two references.",
        placeholders: {
          book: "Full book name, already localized where a localized name exists.",
          start: "Chapter and verse the range starts at, e.g. '1:1'.",
          end: "Chapter and verse the range ends at, inclusive, e.g. '2:3'.",
        },
      },
      "editor.pericope.agreement": {
        description:
          "Second line under a suggested range: how many of the 20 surveyed " +
          "Bible translations start a new section at that point. It is a measure " +
          "of how widely agreed the boundary is, not a quality score. The 20 is " +
          "fixed by the dataset, so it is written into the sentence.",
        maxLength: 40,
        placeholders: {
          count: "How many of the 20 translations draw this section, 1 to 20.",
        },
      },
      "editor.pericope.continues": {
        description:
          "Shown instead of the agreement count when the suggested range starts " +
          "at the translator's own stopping point mid-passage rather than at a " +
          "boundary: finishing it lands them on the next natural break.",
        maxLength: 40,
      },
      "editor.milestone.percentTranslated": {
        description:
          "First line of the two-line progress figure on the right of each picker " +
          "row: the share of the division's cells that have any translation. Sits " +
          "in a fixed 7.5rem column above editor.milestone.percentValidated, so " +
          "both must fit on one short line.",
        maxLength: 20,
        placeholders: {
          percent: "Whole-number percentage, already rounded, without the % sign.",
        },
      },
      "editor.milestone.percentValidated": {
        description:
          "Second line of that progress figure: the share of the division's cells a " +
          "reviewer has marked validated. Validated is a stronger state than " +
          "translated, so the two words must stay clearly different.",
        maxLength: 20,
        placeholders: {
          percent: "Whole-number percentage, already rounded, without the % sign.",
        },
      },
      "editor.milestone.percentTextValidated": {
        description:
          "AQU-2862: editor.milestone.percentValidated on a file that shows the " +
          "audio progress column beside the text one, where a bare 'validated' " +
          "could mean either. The share of the division's lines whose TEXT a " +
          "reviewer has validated; the twin of editor.milestone.percentAudioValidated. " +
          "Hover text and what a screen reader reads.",
        maxLength: 24,
        placeholders: {
          percent: "Whole-number percentage, already rounded, without the % sign.",
        },
      },
      "editor.milestone.percentRecorded": {
        description:
          "AQU-2110: first line of the AUDIO progress figure in the picker row — " +
          "the share of the division's lines that carry a recording. Shown instead " +
          "of the two text lines on a file whose target language has no written " +
          "form (recordings, no text), and beside them on a file that has both. " +
          "Same fixed column as editor.milestone.percentTranslated, so it must fit " +
          "one short line; a marker icon and a magenta swatch carry the meaning " +
          "visually, this wording is hover text and what a screen reader reads.",
        maxLength: 20,
        placeholders: {
          percent: "Whole-number percentage, already rounded, without the % sign.",
        },
      },
      "editor.milestone.percentAudioValidated": {
        description:
          "AQU-2110: second line of that audio figure — the share of the division's " +
          "lines whose recording has been signed off (every chosen take meets the " +
          "project's audio validation requirement). Must read as distinct from " +
          "editor.milestone.percentValidated, which is about the TEXT; on a file " +
          "showing both, the two sit side by side.",
        maxLength: 24,
        placeholders: {
          percent: "Whole-number percentage, already rounded, without the % sign.",
        },
      },
      "editor.milestone.splitAria": {
        description:
          "Label of the switch in ⋯ → Editor settings. It switches the table " +
          "between a continuous list of every cell and a paged view that shows " +
          "only the current division. On means the paged view is active. A " +
          "switch label, so it names the thing being toggled on.",
        maxLength: 28,
        screenshot: "editor-table",
      },
      "editor.milestone.splitHint": {
        description:
          "Tooltip explaining that same switch: what the on state does, and that " +
          "the chapter/section arrows then turn the page. 'Division' stays " +
          "generic because the unit differs by file type (chapter, slide, section…).",
        screenshot: "editor-table",
      },
      "editor.milestone.chapter.moveBetween": {
        description: MILESTONE_MOVE_BETWEEN + MILESTONE_KIND_CHAPTER,
      },
      "editor.milestone.chapter.previous": {
        description: MILESTONE_PREVIOUS + MILESTONE_KIND_CHAPTER,
      },
      "editor.milestone.chapter.next": {
        description: MILESTONE_NEXT + MILESTONE_KIND_CHAPTER,
      },
      "editor.milestone.chapter.current": {
        description: MILESTONE_CURRENT + MILESTONE_KIND_CHAPTER,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
        },
      },
      "editor.milestone.chapter.currentWithCells": {
        description: MILESTONE_CURRENT_WITH_CELLS + MILESTONE_KIND_CHAPTER,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
          cells: MILESTONE_CELLS_PLACEHOLDER,
        },
      },
      "editor.milestone.chapter.findPlaceholder": {
        description: MILESTONE_FIND_PLACEHOLDER + MILESTONE_KIND_CHAPTER,
      },
      "editor.milestone.chapter.find": {
        description: MILESTONE_FIND + MILESTONE_KIND_CHAPTER,
      },
      "editor.milestone.chapter.empty": {
        description: MILESTONE_EMPTY + MILESTONE_KIND_CHAPTER,
      },
      "editor.milestone.slide.moveBetween": {
        description: MILESTONE_MOVE_BETWEEN + MILESTONE_KIND_SLIDE,
      },
      "editor.milestone.slide.previous": {
        description: MILESTONE_PREVIOUS + MILESTONE_KIND_SLIDE,
      },
      "editor.milestone.slide.next": {
        description: MILESTONE_NEXT + MILESTONE_KIND_SLIDE,
      },
      "editor.milestone.slide.current": {
        description: MILESTONE_CURRENT + MILESTONE_KIND_SLIDE,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
        },
      },
      "editor.milestone.slide.currentWithCells": {
        description: MILESTONE_CURRENT_WITH_CELLS + MILESTONE_KIND_SLIDE,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
          cells: MILESTONE_CELLS_PLACEHOLDER,
        },
      },
      "editor.milestone.slide.findPlaceholder": {
        description: MILESTONE_FIND_PLACEHOLDER + MILESTONE_KIND_SLIDE,
      },
      "editor.milestone.slide.find": {
        description: MILESTONE_FIND + MILESTONE_KIND_SLIDE,
      },
      "editor.milestone.slide.empty": {
        description: MILESTONE_EMPTY + MILESTONE_KIND_SLIDE,
      },
      "editor.milestone.story.moveBetween": {
        description: MILESTONE_MOVE_BETWEEN + MILESTONE_KIND_STORY,
      },
      "editor.milestone.story.previous": {
        description: MILESTONE_PREVIOUS + MILESTONE_KIND_STORY,
      },
      "editor.milestone.story.next": {
        description: MILESTONE_NEXT + MILESTONE_KIND_STORY,
      },
      "editor.milestone.story.current": {
        description: MILESTONE_CURRENT + MILESTONE_KIND_STORY,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
        },
      },
      "editor.milestone.story.currentWithCells": {
        description: MILESTONE_CURRENT_WITH_CELLS + MILESTONE_KIND_STORY,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
          cells: MILESTONE_CELLS_PLACEHOLDER,
        },
      },
      "editor.milestone.story.findPlaceholder": {
        description: MILESTONE_FIND_PLACEHOLDER + MILESTONE_KIND_STORY,
      },
      "editor.milestone.story.find": {
        description: MILESTONE_FIND + MILESTONE_KIND_STORY,
      },
      "editor.milestone.story.empty": {
        description: MILESTONE_EMPTY + MILESTONE_KIND_STORY,
      },
      "editor.milestone.section.moveBetween": {
        description: MILESTONE_MOVE_BETWEEN + MILESTONE_KIND_SECTION,
      },
      "editor.milestone.section.previous": {
        description: MILESTONE_PREVIOUS + MILESTONE_KIND_SECTION,
      },
      "editor.milestone.section.next": {
        description: MILESTONE_NEXT + MILESTONE_KIND_SECTION,
      },
      "editor.milestone.section.current": {
        description: MILESTONE_CURRENT + MILESTONE_KIND_SECTION,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
        },
      },
      "editor.milestone.section.currentWithCells": {
        description: MILESTONE_CURRENT_WITH_CELLS + MILESTONE_KIND_SECTION,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
          cells: MILESTONE_CELLS_PLACEHOLDER,
        },
      },
      "editor.milestone.section.findPlaceholder": {
        description: MILESTONE_FIND_PLACEHOLDER + MILESTONE_KIND_SECTION,
      },
      "editor.milestone.section.find": {
        description: MILESTONE_FIND + MILESTONE_KIND_SECTION,
      },
      "editor.milestone.section.empty": {
        description: MILESTONE_EMPTY + MILESTONE_KIND_SECTION,
      },
      "editor.milestone.timeRange.moveBetween": {
        description: MILESTONE_MOVE_BETWEEN + MILESTONE_KIND_TIME_RANGE,
      },
      "editor.milestone.timeRange.previous": {
        description: MILESTONE_PREVIOUS + MILESTONE_KIND_TIME_RANGE,
      },
      "editor.milestone.timeRange.next": {
        description: MILESTONE_NEXT + MILESTONE_KIND_TIME_RANGE,
      },
      "editor.milestone.timeRange.current": {
        description: MILESTONE_CURRENT + MILESTONE_KIND_TIME_RANGE,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
        },
      },
      "editor.milestone.timeRange.currentWithCells": {
        description: MILESTONE_CURRENT_WITH_CELLS + MILESTONE_KIND_TIME_RANGE,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
          cells: MILESTONE_CELLS_PLACEHOLDER,
        },
      },
      "editor.milestone.timeRange.findPlaceholder": {
        description: MILESTONE_FIND_PLACEHOLDER + MILESTONE_KIND_TIME_RANGE,
      },
      "editor.milestone.timeRange.find": {
        description: MILESTONE_FIND + MILESTONE_KIND_TIME_RANGE,
      },
      "editor.milestone.timeRange.empty": {
        description: MILESTONE_EMPTY + MILESTONE_KIND_TIME_RANGE,
      },
      "editor.milestone.part.moveBetween": {
        description: MILESTONE_MOVE_BETWEEN + MILESTONE_KIND_PART,
      },
      "editor.milestone.part.previous": {
        description: MILESTONE_PREVIOUS + MILESTONE_KIND_PART,
      },
      "editor.milestone.part.next": {
        description: MILESTONE_NEXT + MILESTONE_KIND_PART,
      },
      "editor.milestone.part.current": {
        description: MILESTONE_CURRENT + MILESTONE_KIND_PART,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
        },
      },
      "editor.milestone.part.currentWithCells": {
        description: MILESTONE_CURRENT_WITH_CELLS + MILESTONE_KIND_PART,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
          cells: MILESTONE_CELLS_PLACEHOLDER,
        },
      },
      "editor.milestone.part.findPlaceholder": {
        description: MILESTONE_FIND_PLACEHOLDER + MILESTONE_KIND_PART,
      },
      "editor.milestone.part.find": {
        description: MILESTONE_FIND + MILESTONE_KIND_PART,
      },
      "editor.milestone.part.empty": {
        description: MILESTONE_EMPTY + MILESTONE_KIND_PART,
      },
      "editor.milestone.group.moveBetween": {
        description: MILESTONE_MOVE_BETWEEN + MILESTONE_KIND_GROUP,
      },
      "editor.milestone.group.previous": {
        description: MILESTONE_PREVIOUS + MILESTONE_KIND_GROUP,
      },
      "editor.milestone.group.next": {
        description: MILESTONE_NEXT + MILESTONE_KIND_GROUP,
      },
      "editor.milestone.group.current": {
        description: MILESTONE_CURRENT + MILESTONE_KIND_GROUP,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
        },
      },
      "editor.milestone.group.currentWithCells": {
        description: MILESTONE_CURRENT_WITH_CELLS + MILESTONE_KIND_GROUP,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
          cells: MILESTONE_CELLS_PLACEHOLDER,
        },
      },
      "editor.milestone.group.findPlaceholder": {
        description: MILESTONE_FIND_PLACEHOLDER + MILESTONE_KIND_GROUP,
      },
      "editor.milestone.group.find": {
        description: MILESTONE_FIND + MILESTONE_KIND_GROUP,
      },
      "editor.milestone.group.empty": {
        description: MILESTONE_EMPTY + MILESTONE_KIND_GROUP,
      },
      "editor.milestone.milestone.moveBetween": {
        description: MILESTONE_MOVE_BETWEEN + MILESTONE_KIND_MILESTONE,
      },
      "editor.milestone.milestone.previous": {
        description: MILESTONE_PREVIOUS + MILESTONE_KIND_MILESTONE,
      },
      "editor.milestone.milestone.next": {
        description: MILESTONE_NEXT + MILESTONE_KIND_MILESTONE,
      },
      "editor.milestone.milestone.current": {
        description: MILESTONE_CURRENT + MILESTONE_KIND_MILESTONE,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
        },
      },
      "editor.milestone.milestone.currentWithCells": {
        description: MILESTONE_CURRENT_WITH_CELLS + MILESTONE_KIND_MILESTONE,
        placeholders: {
          label: MILESTONE_LABEL_PLACEHOLDER,
          cells: MILESTONE_CELLS_PLACEHOLDER,
        },
      },
      "editor.milestone.milestone.findPlaceholder": {
        description: MILESTONE_FIND_PLACEHOLDER + MILESTONE_KIND_MILESTONE,
      },
      "editor.milestone.milestone.find": {
        description: MILESTONE_FIND + MILESTONE_KIND_MILESTONE,
      },
      "editor.milestone.milestone.empty": {
        description: MILESTONE_EMPTY + MILESTONE_KIND_MILESTONE,
      },
      "editor.milestone.vocab.chapterPlural": {
        description:
          "Plural noun for a scripture file's divisions. Used as the group heading " +
          "over the rows of the division picker and as the scope option for " +
          "assigning whole chapters. It stands alone in both places — nothing is " +
          "interpolated into it — so it takes the language's heading form.",
      },
      "editor.milestone.vocab.slidePlural": {
        description:
          "Plural noun for a presentation-shaped file's divisions; the group " +
          "heading over the division picker's rows. Standalone heading form.",
        maxLength: 18,
      },
      "editor.milestone.vocab.storyPlural": {
        description:
          "Plural noun for an oral-Bible or story-set file's divisions; the group " +
          "heading over the division picker's rows. Standalone heading form.",
        maxLength: 18,
      },
      "editor.milestone.vocab.sectionPlural": {
        description:
          "Plural noun for the titled divisions of a non-scripture document, where " +
          "'section' is the chapter-equivalent unit. Group heading over the " +
          "division picker's rows, and the scope option for assigning whole " +
          "sections. Standalone heading form.",
      },
      "editor.milestone.vocab.timeRangePlural": {
        description:
          "Plural noun for the divisions of an audio or video file — spans of time " +
          "on the timeline. Group heading over the picker's rows; heading form.",
        maxLength: 20,
      },
      "editor.milestone.vocab.partPlural": {
        description:
          "Plural noun for a file divided into numbered parts; the group heading " +
          "over the division picker's rows. Standalone heading form.",
        maxLength: 18,
      },
      "editor.milestone.vocab.groupPlural": {
        description:
          "Plural noun for arbitrary groupings of cells, used when a file's " +
          "divisions have no more specific name. Group heading; heading form.",
        maxLength: 18,
      },
      "editor.milestone.vocab.milestonePlural": {
        description:
          "The catch-all plural used when a file mixes several kinds of division, so " +
          "none of the specific words fits. Choose a neutral word for 'marked " +
          "points or stretches in the file'. Group heading; heading form.",
        maxLength: 20,
      },
      "editor.milestone.vocab.startLabel": {
        description:
          "Full label of the synthetic first division inserted before any cell " +
          "carries a real division tag, for a file with section-based (not " +
          "scripture) divisions — it stands for 'the beginning of the file'. A " +
          "noun naming a position, not the imperative 'begin' — distinct from " +
          "audio.recordingModal.startButton, which starts a recording.",
        maxLength: 16,
      },
      "editor.milestone.vocab.story": {
        description:
          "Singular fallback label for a story-set division whose source path " +
          "yields no friendlier name. Standalone noun — see " +
          "editor.milestone.vocab.storyPlural for the picker's group heading.",
        maxLength: 16,
      },
      "editor.milestone.vocab.group": {
        description:
          "Singular fallback label for a generic (IDML/InDesign) grouping " +
          "division whose source path yields no friendlier name.",
        maxLength: 16,
      },
      "editor.milestone.vocab.section": {
        description:
          "Fallback label for a heading-based division whose own heading text is " +
          "empty, so there is nothing to summarize into a label.",
        maxLength: 16,
      },
      "editor.milestone.label.slide": {
        description:
          "Full label of one division in a presentation-shaped file, naming the " +
          "slide by number. Shown as the picker's current-selection text and in " +
          "its row list.",
        placeholders: {
          number: "The slide's 1-based position in the file. Numbers only — do not translate.",
        },
      },
      "editor.milestone.label.story": {
        description:
          "Full label of one division in an Open Bible Stories file, naming the " +
          "story by number. Shown as the picker's current-selection text and in " +
          "its row list.",
        placeholders: {
          number: "The story's number within the set. Numbers only — do not translate.",
        },
      },
      "editor.milestone.label.part": {
        description:
          "Full label of one division created by splitting a file with no real " +
          "structure into fixed-size chunks, naming the chunk by number.",
        placeholders: {
          number: "The part's 1-based position. Numbers only — do not translate.",
        },
      },
      "editor.column.source": {
        description:
          "The name of the source side generally: the text being translated FROM. Used as " +
          "the left column heading of the editing table, as a settings row label, as the " +
          "label above the source snippet in the comments drawer and the recording dialog, " +
          "as the search filter that looks only at source text, as the badge marking a " +
          "search hit as source-language, and interpolated into other strings ('Source " +
          "direction'). One word, and it must pair contrastively with editor.column.target.",
      },
      "editor.column.target": {
        description:
          "The name of the target side generally: the language being translated INTO. Used " +
          "as the right, editable column heading of the editing table, as a settings row " +
          "label, as the label above the translated snippet in the comments drawer, as the " +
          "search filter that looks only at translated text, as the badge marking a search " +
          "hit as target-language, and interpolated into other strings. Must pair " +
          "contrastively with editor.column.source.",
      },
      "editor.column.resizeSplit": {
        description:
          "Screen-reader name of the drag handle on the line between the editing table's " +
          "Source and Target columns; dragging it widens one column and narrows the other. " +
          "Imperative. Source and Target should match editor.column.source and editor.column.target.",
      },
      "editor.column.splitValue": {
        description:
          "What a screen reader announces as the position of the drag handle between the Source " +
          "and Target columns: each column's share of the table's width. {source} and {target} " +
          "are whole numbers; keep the percent sign as your language writes it. Source and Target " +
          "should match editor.column.source and editor.column.target.",
        placeholders: {
          source: "The Source column's share of the width, a whole number from 0 to 100.",
          target: "The Target column's share of the width, a whole number from 0 to 100.",
        },
      },
      "editor.view.settings": {
        description:
          "Tooltip, screen-reader name and hidden title of the gear-icon popover " +
          "holding per-file display preferences (line numbers, footnote display, " +
          "text direction, font size). 'Editor' here means the translation editor, " +
          "not a person who edits.",
        maxLength: 24,
      },
      "editor.view.showLineNumbers": {
        description:
          "Label of the switch that shows or hides the running line number at the " +
          "left of every row. A switch label, so it names the thing being toggled " +
          "on; do not phrase it as a question.",
        maxLength: 28,
      },
      "editor.view.showCellLabels": {
        description:
          "Label of the switch that shows or hides each cell's own label (a verse " +
          "number, a timecode, a slide title) beside the row.",
        maxLength: 28,
      },
      "editor.view.showTranslationNotes": {
        description:
          "Label of the switch that reveals the translation-notes sidebar — " +
          "published exegetical notes for the verse in focus, fetched from a notes " +
          "resource. Not the user's own comments.",
        maxLength: 32,
      },
      "editor.view.showHealthIndicators": {
        description:
          "Label of the switch that turns the per-row health ribbon, rule " +
          "infractions, and the confidence overlay on or off. Turning it off " +
          "lightens the editor on very large files. Applies to this browser only.",
        maxLength: 32,
      },
      "editor.view.highlightUnresolvedComments": {
        description:
          "Label of the switch that marks every row still carrying an unresolved " +
          "comment thread with a strong accent down its leading edge, so a reviewer " +
          "can scan a long file for the rows that still need them. 'Open' here means " +
          "not yet resolved — the opposite of closed, not 'opened on screen'. Rows " +
          "keep their small always-on comment badge when this is off. Applies to " +
          "this browser only.",
        maxLength: 32,
      },
      "editor.view.ghostText": {
        description:
          "Label of the switch that shows a faint suggested next word (learned " +
          "from this project's own translated lines) after the caret while " +
          "typing a translation. Tab accepts it; Esc hides it. Applies to this " +
          "browser only.",
        maxLength: 32,
      },
      "editor.wordsThatFit.button": {
        description:
          "Tooltip and screen-reader name of the toolbar button, shown above a " +
          "selected word in the translation, that lists other words this " +
          "project's translation uses in the same kinds of places (a project " +
          "thesaurus), so the translator can swap the selected word.",
        maxLength: 40,
      },
      "editor.wordsThatFit.empty": {
        description:
          "Shown in the alternative-words list when the project has not " +
          "translated enough text yet to suggest any.",
        maxLength: 40,
      },
      "editor.wordsThatFit.replace": {
        description:
          "Screen-reader name of one alternative-word button. {word} is the " +
          "alternative that will replace the selected word in the translation.",
        placeholders: {
          word: "The alternative word, in the translation's own language and script.",
        },
        maxLength: 60,
      },
      "editor.view.showCellExamples": {
        description: "Personal View switch controlling retrieved examples and saved AI draft examples.",
      },
      "editor.view.healthScoreColorCoding": {
        description:
          "Label of the switch that colours words in an AI draft: green when the " +
          "word also appears in a cited example translation, orange when the model " +
          "produced it without that support. Turns the health percentage into " +
          "something a consultant can inspect. Applies to this browser only.",
        maxLength: 32,
      },
      "editor.health.citedExample": {
        description:
          "Tooltip on a green (supported) span in an AI draft. Names the cited " +
          "example the span was found in, as source text then target text.",
        placeholders: {
          source: "The example's source-language text, already truncated.",
          target: "The example's target-language text, already truncated.",
        },
      },
      "editor.view.visibleStyleSegments": {
        description:
          "Label of the switch that draws bold, italic, and small-caps runs as " +
          "small inline blocks inside the cell, once a translation has been " +
          "placed into those runs. An empty untranslated cell stays blank and " +
          "can still be typed. After the words are in the runs, the cell stops " +
          "accepting typing so the side of a bold, italic, or small-caps block " +
          "can be dragged, like resizing a window, to take in or give back " +
          "whole words. Turning the switch off " +
          "makes the cell editable again. An empty block shows a faint name. " +
          "Consecutive regular runs stay one sentence, with no box. Applies to " +
          "this browser only.",
        maxLength: 32,
      },
      "editor.view.lowMemory": {
        description:
          "Section heading for the setting that strips the editor back on a " +
          "device short of memory — health indicators, peer-presence overlays, " +
          "and off-screen rows. Three options follow it. Applies to this " +
          "browser only.",
        maxLength: 28,
      },
      "editor.view.lowMemoryAuto": {
        description:
          "Option that lets the device's own reported memory decide whether the " +
          "editor runs stripped back. The default.",
        maxLength: 16,
      },
      "editor.view.lowMemoryOn": {
        description:
          "Option that always runs the editor stripped back, whatever the device reports.",
        maxLength: 16,
      },
      "editor.view.lowMemoryOff": {
        description:
          "Option that always runs the full editor, whatever the device reports.",
        maxLength: 16,
      },
      "editor.view.targetKeyTerms": {
        description:
          "Section heading for the setting that controls subtle highlights on approved " +
          "terminology found in translated target cells.",
        maxLength: 28,
      },
      "editor.view.targetKeyTermsAlways": {
        description:
          "Option that shows approved target key-term highlights in every visible cell.",
        maxLength: 16,
      },
      "editor.view.targetKeyTermsFocused": {
        description:
          "Option that shows approved target key-term highlights only in the focused cell.",
        maxLength: 24,
      },
      "editor.view.targetKeyTermsNever": {
        description:
          "Option that hides approved target key-term highlights. Violation markers remain visible.",
        maxLength: 16,
      },
      "editor.view.footnotesHidden": {
        description:
          "First of three radio options for how footnotes are displayed: not shown " +
          "at all. A state, not a command.",
        maxLength: 18,
      },
      "editor.view.footnotesInline": {
        description:
          "Second footnote-display option: each cell's footnotes appear in a strip " +
          "directly beneath that cell's row.",
        maxLength: 26,
      },
      "editor.view.footnotesTray": {
        description:
          "Third footnote-display option: footnotes are collected in a tray docked " +
          "along the bottom of the editor, showing the notes of the rows currently " +
          "on screen.",
        maxLength: 26,
      },
      "editor.view.textDirection": {
        description:
          "Section heading in the view-settings popover for the left-to-right / " +
          "right-to-left setting of each column. Title Case in English because it " +
          "is a section heading.",
        maxLength: 22,
      },
      "editor.view.fontSizeDefault": {
        description:
          "Under the Source and Target font size rows in a file's Editor settings: the size an untouched file uses, " +
          "which comes from the app font size in Preferences.",
        placeholders: { size: "A whole number of pixels, e.g. 14." },
      },
      "editor.view.fontSize": {
        description:
          "Section heading in the view-settings popover for the per-column text " +
          "size steppers. Title Case in English because it is a section heading.",
        maxLength: 18,
      },
      "editor.view.directionAuto": {
        description:
          "First option of the three-way text-direction control (Auto / LTR / RTL): " +
          "let the app infer direction from the text itself. The other two options " +
          "are the untranslated acronyms LTR and RTL.",
        maxLength: 10,
      },
      "editor.view.directionOf": {
        description:
          "Screen-reader name of one column's three-way text-direction control.",
        placeholders: {
          side:
            "Which column — the already-translated editor.column.source or " +
            "editor.column.target.",
        },
      },
      "editor.view.decreaseFontSize": {
        description:
          "Tooltip and screen-reader name of the 'A−' button that makes one " +
          "column's text one step smaller. Imperative.",
        placeholders: {
          side:
            "Which column, lower-cased by the app from editor.column.source / " +
            "editor.column.target.",
        },
      },
      "editor.view.increaseFontSize": {
        description:
          "Tooltip and screen-reader name of the 'A+' button that makes one " +
          "column's text one step larger. Imperative.",
        placeholders: {
          side:
            "Which column, lower-cased by the app from editor.column.source / " +
            "editor.column.target.",
        },
      },
      "editor.view.directionMismatch": {
        description:
          "Warning toast when a column's direction has been forced by hand but " +
          "its actual text runs the other way — so the text will look wrong. Two " +
          "contrasting halves: what was chosen, then what was detected. Stays on " +
          "screen until the translator dismisses it or repairs the direction.",
        placeholders: {
          side:
            "Which column is mis-set — the translated editor.column.source or " +
            "editor.column.target.",
          forced:
            "The direction the user forced, from editor.view.dirLtr / dirRtl. Rendered " +
            "bold, because it is half of the conflict this warning is about.",
          detected:
            "The direction the text actually appears to run, from " +
            "editor.view.dirLtr / dirRtl / dirMixed. Also rendered bold — the two " +
            "bold values are what the reader compares, so keep both placeholders.",
        },
      },
      "editor.view.dismissDirectionWarning": {
        description:
          "Screen-reader name of the X that hides the direction-mismatch warning. " +
          "It hides the warning only; the mis-set direction is unchanged.",
      },
      "editor.view.dirLtr": {
        description:
          "Name of left-to-right text direction, substituted mid-sentence into " +
          "editor.view.directionMismatch. Lower-case in English for that reason. " +
          "Spell out the direction rather than using the acronym.",
        maxLength: 18,
      },
      "editor.view.dirRtl": {
        description:
          "Name of right-to-left text direction, substituted mid-sentence into " +
          "editor.view.directionMismatch. Lower-case in English for that reason.",
        maxLength: 18,
      },
      "editor.view.dirMixed": {
        description:
          "Substituted into editor.view.directionMismatch when the column's text " +
          "runs both ways, so no single direction was detected. Lower-case, " +
          "mid-sentence.",
        maxLength: 14,
      },
      "editor.bibles.show": {
        description:
          "Screen-reader name of that same collapsed edge tab. Imperative.",
      },
      "editor.bibles.hide": {
        description:
          "Screen-reader name of the X that collapses the parallel-bibles sidebar " +
          "back to its edge tab. Nothing is unpinned or lost.",
      },
      "editor.bibles.edgeTab": {
        description:
          "The one word printed vertically down the collapsed edge tab. Extremely " +
          "tight — it must be short enough to read rotated 90° in a 36px-wide " +
          "column. Abbreviate rather than let it overflow.",
        maxLength: 10,
      },
      "editor.bibles.title": {
        description:
          "Heading of the open parallel-bibles sidebar. 'Parallel' means shown " +
          "side by side with the user's own translation for comparison.",
        maxLength: 22,
      },
      "editor.bibles.noReferences": {
        description: "Empty-state title when no usable Bible reference is available.",
      },
      "editor.bibles.noReferencesDescription": {
        description:
          "Explains why parallel text is unavailable for the current cells. " +
          "Do not imply that the entire file lacks references or suggest scrolling fixes it.",
      },
      "editor.bibles.scrollHint": {
        description:
          "Empty state of the parallel-bibles sidebar before the editor has focused " +
          "a verse. Explains the interaction: the panel follows the editor's scroll " +
          "position. Full sentence.",
      },
      "editor.bibles.noVersions": {
        description:
          "Empty state when a verse is in focus but the user has not chosen any " +
          "comparison translations yet. Two sentences: the state, then the fix.",
      },
      "editor.bibles.removeVersion": {
        description:
          "Screen-reader name of the X that unpins one comparison translation from " +
          "the sidebar. Imperative.",
        placeholders: {
          version:
            "The translation's short identifier, e.g. 'BSB'. A code — never " +
            "translate the substituted value.",
        },
      },
      "editor.bibles.scrollToVerse": {
        description:
          "Shown under a pinned translation when the editor is on a chapter but not " +
          "on a specific verse, so there is no single verse to display. Full " +
          "sentence.",
      },
      "editor.bibles.noTextForRef": {
        description:
          "Shown under a pinned translation that has no text at the current verse — " +
          "the translation may not include that book, or numbers verses differently. " +
          "Not an error.",
        placeholders: {
          ref:
            "The verse reference being looked up, e.g. 'MAT 3:16'. Book codes and " +
            "numbers come from the data — do not translate.",
        },
      },
      "editor.bibles.searchPlaceholder": {
        description:
          "Placeholder in the search field of the add-translation picker. The two " +
          "quoted items are examples of what to type — a language name and a " +
          "translation abbreviation; keep them as-is and translate only the framing " +
          "words.",
      },
      "editor.bibles.searchLabel": {
        description:
          "Screen-reader name of that same search field. A noun phrase naming what " +
          "is searched: published Bible translations.",
      },
      "editor.bibles.failedToLoad": {
        description:
          "Error line in the picker when the list of available translations could " +
          "not be fetched. The reason after the colon comes from the network layer " +
          "and stays in English.",
        placeholders: {
          error: "Raw failure reason from the network layer; not translated.",
        },
      },
      "editor.bibles.retryVersion": {
        description:
          "Screen-reader name of the Retry button shown under one pinned " +
          "translation whose text failed to load. The visible label is the shared " +
          "'Retry'; this names which translation it retries. Imperative.",
        placeholders: {
          version:
            "The translation's identifier, e.g. 'BSB'. A code — never translate the " +
            "substituted value.",
        },
      },
      "editor.bibles.retryVersions": {
        description:
          "Screen-reader name of the Retry button beside the picker's 'could not " +
          "fetch the list of translations' error. Imperative.",
      },
      "editor.bibles.loadingVersions": {
        description:
          "Status text while the list of available translations is being fetched.",
        maxLength: 24,
      },
      "editor.bibles.noMatches": {
        description:
          "Shown in the translation picker when the typed query matches nothing. " +
          "Full sentence with a period, in a very narrow list.",
        maxLength: 20,
      },
      "editor.bibles.closePicker": {
        description:
          "Footer button label while the add-translation picker is open; it hides " +
          "the picker. Imperative. Swaps with editor.bibles.addVersion.",
        maxLength: 20,
      },
      "editor.bibles.addVersion": {
        description:
          "Footer button label when the picker is closed; it opens the picker to " +
          "pin another translation. Imperative.",
        maxLength: 20,
      },
      "editor.bibles.attribution": {
        description:
          "Opening words of the 10px attribution line at the foot of the sidebar. " +
          "It is followed immediately by a link whose text is the data source's " +
          "proper name, which is not translated — so this string ends mid-phrase on " +
          "purpose and the name cannot be moved in front of it.",
      },
      "editor.bibles.creditLicense": {
        description:
          "Link text in the small credit line under each Bible version; it opens the version's license page. One word.",
        maxLength: 14,
      },
      "editor.bibles.creditWebsite": {
        description:
          "Link text in the same credit line; it opens the Bible version publisher's website. One word.",
        maxLength: 14,
      },
      "editor.bibles.versShifted": {
        description:
          "Note above a Bible version whose verse numbers differ from the editor's (Hebrew Bibles number some chapters differently). Says where the same verse is in this version.",
        placeholders: {
          here: "The reference in this version's numbering, e.g. 'MAL 3:19'. Book codes and numbers come from the data — do not translate.",
          ref: "The same verse in English numbering, e.g. 'MAL 4:1'. Do not translate.",
        },
      },
      "editor.bibles.versPsalmTitle": {
        description:
          "Note above a Hebrew Bible version in Psalms: it numbers the psalm's title line as verse 1, so every verse number is higher by the given amount.",
        placeholders: {
          offset: "How many numbers ahead: 1 or 2, as digits.",
        },
      },
      "editor.bibles.versPsalmUnsure": {
        description:
          "Note above a Hebrew Bible version in Psalms when the panel cannot tell whether the title line is numbered. Asks the reader to check the numbers.",
      },
      "editor.bibles.versCountDiffers": {
        description:
          "Note above a Bible version whose chapter has a different number of verses from the first version in the panel, so verses with the same number may not match.",
        placeholders: {
          verses: "Verse count in this version, as digits.",
          version: "The other version's short name, e.g. 'BSB'. A code — do not translate.",
          refVerses: "Verse count in that other version, as digits.",
        },
      },
      "editor.bibles.makeProjectDefaults": {
        description:
          "Footer button in the Parallel Bibles panel, shown only to project leads: saves the versions now shown as the ones every team member sees until they choose their own.",
      },
      "editor.bibles.useProjectDefaults": {
        description:
          "Footer button in the Parallel Bibles panel: drops the user's own choice of versions and shows the ones the project lead chose instead.",
      },
      "editor.bibles.usingProjectDefaults": {
        description:
          "Status line in the Parallel Bibles footer when the versions shown are the ones the project lead chose, not the user's own.",
      },
      "editor.bibles.projectDefaultsSaved": {
        description:
          "Status line after a project lead saved the shown versions as the project defaults.",
      },
      "editor.bibles.projectDefaultsFailed": {
        description:
          "Status line when saving the project default versions failed.",
      },
      "editor.bibles.addBible": {
        description:
          "Button on the Source column heading of the editor. Opens a menu to choose a published Bible translation shown as an extra read-only column beside the source. Short.",
        maxLength: 16,
      },
      "editor.bibles.continued": {
        description:
          "Shown in an extra Bible column on the second and later parts of a verse that the editor split into several rows: the verse's text is on its first part, and this says the row continues it. Abbreviation of 'continued'.",
        maxLength: 8,
      },
      "editor.bibles.versNumberingDiffers": {
        description:
          "Screen-reader name of a small icon beside a Bible verse shown under the source text, marking that this Bible numbers the verse differently from the editor (for example Hebrew Malachi 3:19 is English 4:1).",
      },
      "editor.resources.show": {
        description:
          "Screen-reader name of that same collapsed edge tab. Imperative.",
      },
      "editor.resources.hide": {
        description:
          "Screen-reader name of the X that collapses the verse-resources sidebar " +
          "back to its edge tab. Nothing is unloaded or lost.",
      },
      "editor.resources.edgeTab": {
        description:
          "The one word printed vertically down the collapsed edge tab. Extremely " +
          "tight — it must read rotated 90° in a 36px-wide column. 'Helps' is the " +
          "field's own term for reference material that assists a translator. " +
          "Abbreviate rather than let it overflow.",
        maxLength: 10,
      },
      "editor.resources.title": {
        description:
          "Heading of the open verse-resources sidebar. Names what the panel lists: " +
          "reference articles for the entities the currently-viewed verse mentions.",
        maxLength: 24,
      },
      "editor.resources.scrollHint": {
        description:
          "Empty state shown before the editor has scrolled to a verse. Explains the " +
          "interaction: the panel follows the editor's scroll position. Full sentence.",
      },
      "editor.resources.noneForRef": {
        description:
          "Empty state when a verse IS in view but the corpus links no entities to " +
          "it — common for non-narrative verses. States the fact; nothing is broken " +
          "and there is no action to take.",
        placeholders: {
          ref: "The verse being viewed, as book/chapter/verse (e.g. 'MAT 2 1'). Not translated.",
        },
      },
      "editor.resources.failedToLoad": {
        description:
          "Error line replacing the list when the reference lookup fails (offline, " +
          "or the upstream corpus is down). The verse itself is unaffected.",
        placeholders: {
          error: "Raw English error text from the failed request. Not translated.",
        },
      },
      "editor.resources.openMap": {
        description:
          "Link under a place's locator map; opens that location on openstreetmap.org " +
          "in a new tab, where it can be zoomed. Imperative, very tight — it sits on " +
          "one 10px line opposite the coordinates.",
        maxLength: 16,
      },
      "editor.resources.mapAria": {
        description:
          "Screen-reader description of the locator map image, which is otherwise " +
          "just tiles. Names the place and reads out its coordinates, since a " +
          "non-sighted user cannot see the marker.",
        placeholders: {
          place: "Name of the biblical place shown, e.g. 'Bethlehem (of Judah)'. Not translated.",
          coords:
            "Formatted latitude/longitude, e.g. '31.705°N, 35.210°E'. The N/S/E/W letters are " +
            "English compass abbreviations. Not translated.",
        },
      },
      "editor.resources.openExternal": {
        description:
          "Tooltip on the small external-link icon beside an entity's name; it opens " +
          "that entity's full reference article on the source site in a new tab.",
        maxLength: 24,
      },
      "editor.resources.openExternalAria": {
        description:
          "Screen-reader name of that same icon-only link. Icon-only, so this string " +
          "is the only name it has, and it must say WHICH entity it opens.",
        placeholders: {
          entity: "Name of the person, place or term, e.g. 'Herod'. Not translated.",
        },
      },
      "editor.resources.attribution": {
        description:
          "Opening words of the 10px attribution line at the foot of the sidebar. It " +
          "is followed immediately by links whose text is each data source's proper " +
          "name, which is not translated — so this string ends mid-phrase on purpose " +
          "and the names cannot be moved in front of it.",
      },
      "editor.resources.tabitha.title": {
        description:
          "Heading of the verse-resources section listing TaBiThA's checks for the " +
          "viewed verse: each names a nuance of meaning and asks the translator to " +
          "check that their translation keeps it. Not spell-checks or QA results.",
        maxLength: 32,
      },
      "editor.resources.tabitha.loading": {
        description:
          "Shown under that heading while the checks load. The upstream service " +
          "prepares a verse the first time anyone asks for it, which can be slow, so " +
          "this sets the expectation. Full sentences.",
      },
      "editor.resources.tabitha.none": {
        description:
          "Empty state when the service has no checks for the viewed verse (not every " +
          "book is covered yet). Nothing is broken and there is no action to take.",
      },
      "editor.resources.tabitha.failed": {
        description:
          "Error line when the checks could not be loaded (offline or the service is " +
          "down). The verse and the rest of the panel are unaffected.",
      },
      "editor.resources.tabitha.simpleText": {
        description:
          "Small label above a plain, simplified English rendering of the verse that " +
          "the checks are based on. Names the kind of text, not a language setting.",
        maxLength: 24,
      },
      "editor.resources.tabitha.cultural": {
        description:
          "Small label above short notes explaining customs, places or objects in the " +
          "verse that a reader from another culture may not know.",
        maxLength: 32,
      },
      "editor.resources.tabitha.translatorNotes": {
        description:
          "Small label above published notes written for Bible translators about this " +
          "verse (SIL translator's notes).",
        maxLength: 32,
      },
      "editor.resourcePane.crashed": {
        description:
          "Shown in place of a reference side panel (Parallel Bibles, Verse " +
          "Resources) when the panel itself hit an unexpected error. Sits above a " +
          "Retry button that reloads just that panel, so the second sentence must " +
          "not suggest reloading the page. Reassure that nothing was lost.",
      },
      "editor.tn.title": {
        description:
          "Heading of the translation-notes sidebar. These are published exegetical " +
          "notes about the verse (a translation-helps resource), not the team's own " +
          "comments and not footnotes in the text.",
        maxLength: 24,
      },
      "editor.tn.hide": {
        description:
          "Screen-reader name of the X that hides the translation-notes sidebar.",
      },
      "editor.tn.focusHint": {
        description:
          "Empty state of the translation-notes sidebar before a cell has focus. " +
          "Explains the interaction: notes follow whichever cell the user is in. " +
          "Full sentence.",
      },
      "editor.tn.noneForRef": {
        description:
          "Shown when a verse has focus but the notes resource has nothing for it. " +
          "A neutral state, not an error. Full sentence with a period.",
        placeholders: {
          ref:
            "The verse reference in focus, e.g. 'MAT 3:16'. From the data — do not " +
            "translate. The app renders it in a monospace face, so keep it a " +
            "placeholder rather than writing a reference into the sentence.",
        },
      },
      "editor.tn.originalPhraseLabel": {
        description:
          "Screen-reader-only label read immediately before a note's quoted Hebrew " +
          "or Greek phrase, which is otherwise announced as bare foreign text with " +
          "no introduction. Never drawn on screen, so length is free. 'Original " +
          "language' means the language the scripture was written in, not the " +
          "project's source language. Ends with a colon: the phrase follows.",
      },
      "editor.tn.occurrence": {
        description:
          "Marker under a note's quoted phrase when the verse contains that phrase " +
          "more than once and the note addresses a later instance — so '2' means " +
          "the second occurrence in this verse. Shown only for the 2nd and beyond. " +
          "Lower case, no period: it is a caption, not a sentence, on one 10px line.",
        maxLength: 18,
        placeholders: {
          n: "Which instance in the verse, as a numeral of 2 or more. Not translated.",
        },
      },
      "editor.tn.support": {
        description:
          "Footer line of a note card, linking it to the translation-academy article " +
          "it draws on. 'See:' introduces the article name that follows. One 10px " +
          "line under the note prose.",
        maxLength: 24,
        placeholders: {
          article:
            "Name of the reference article, derived from the note's support reference, " +
            "e.g. 'figs merism'. English resource identifier — not translated.",
        },
      },
      "editor.ebible.matched": {
        description:
          "Summary line in the eBible import review: how many verses of the chosen public " +
          "translation line up with cells in this project. 'Matched' means paired to an " +
          "existing cell, not that the wording agrees.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.ebible.conflicts": {
        description:
          "Amber warning fragment appended to the match summary: matched cells that ALREADY " +
          "have translated text, which importing would overwrite. The parenthetical is the " +
          "reason it is a conflict.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.ebible.orphans": {
        description:
          "Fragment appended to the match summary counting verses present in the eBible " +
          "translation with no cell to import into. 'Orphan' is used in the sense 'has no " +
          "counterpart here'.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.ebible.selectedCount": {
        description:
          "Counter above the review list showing how many of the matched verses are " +
          "ticked for import. The slash separates chosen from available.",
        placeholders: {
          selected: "Number of verses currently ticked.",
          total: "Number of matched verses available to tick.",
        },
      },
      "editor.ebible.willOverwrite": {
        description:
          "Amber warning appended to the selection counter: this many of the ticked " +
          "verses would replace text already in the project. Parenthesised because " +
          "it qualifies the count before it.",
        placeholders: {
          count: "Number of ticked verses whose cell already has a translation.",
        },
      },
      "editor.ebible.selectAll": {
        description:
          "Tiny underlined link that ticks every matched verse, including the ones " +
          "that would overwrite existing text. One word.",
        maxLength: 10,
      },
      "editor.ebible.selectClean": {
        description:
          "Tiny underlined link that ticks only the matched verses whose cell is " +
          "still empty — the safe subset. 'Clean' means 'not yet translated', not " +
          "'tidy'.",
        maxLength: 14,
      },
      "editor.ebible.noMatches": {
        description:
          "Shown instead of the review list when no verse in the chosen eBible " +
          "translation lines up with any cell. The clause after the dash is the " +
          "likely cause, so the user knows it is fixable and not a bug.",
      },
      "editor.ebible.orphanSummary": {
        description:
          "Summary of the collapsed list of eBible verses that had no cell to import into. " +
          "The parenthetical explains what 'orphan' means here.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.ebible.andMore": {
        description:
          "Last row of the truncated orphan list, standing for the entries not " +
          "shown. The leading ellipsis glyph continues the list visually — keep a " +
          "leading continuation mark if the target language uses one.",
        placeholders: { count: "Number of orphan entries not listed." },
      },
      "editor.ebible.unmatched": {
        description:
          "Note counting the project's own source cells that the eBible translation had " +
          "nothing for — the mirror image of an orphan. Full sentence.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.ebible.apply": {
        description:
          "Label of the confirming button that writes the ticked verses into the project's " +
          "target column. Imperative, with the count so the user sees the scope before " +
          "committing.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.ebible.conflictBadge": {
        description:
          "Tiny (9px) amber badge on a review row whose cell already has translated " +
          "text. Lower-case in English because it is a badge, not a sentence. One " +
          "word — there is almost no room.",
        maxLength: 12,
      },
      "editor.state.validated": {
        description:
          "The state word for a translation a reviewer has signed off. Used as a " +
          "small badge in the history drawer and inside the screen-reader name of a " +
          "cell's editor. Lower-case in English because it is a badge and appears " +
          "mid-phrase; it must contrast clearly with editor.state.unvalidated.",
        maxLength: 14,
      },
      "editor.state.unvalidated": {
        description:
          "The state word for a translation that exists but nobody has signed off " +
          "yet. Not an error and not a rejection — just 'not yet checked'. " +
          "Lower-case, appears mid-phrase and as a small badge.",
        maxLength: 16,
      },
      "editor.history.title": {
        description:
          "Heading of the drawer listing every recorded change to one cell's " +
          "translation. A noun phrase naming the panel; the cell's reference is " +
          "appended after it by the layout.",
        maxLength: 22,
      },
      "editor.history.close": {
        description:
          "Screen-reader name of the X that closes the edit-history drawer.",
      },
      "editor.history.loading": {
        description:
          "Status text while a cell's history is being fetched from the server.",
        maxLength: 24,
      },
      "editor.history.loadFailed": {
        description:
          "Shown when the history fetch failed, in place of the list. It must not " +
          "read like 'this cell has no history' — the distinction matters, because " +
          "the cell probably does. A Retry control follows.",
      },
      "editor.history.loadFailedNetwork": {
        description:
          "Variant of 'Couldn't load edit history.' shown after several automatic " +
          "attempts all failed without reaching the server (slow, dropped or " +
          "offline connection). It must say the network failed, not the server, " +
          "so the user checks their connection. A Retry control follows.",
      },
      "editor.history.loadFailedServer": {
        description:
          "Variant of 'Couldn't load edit history.' shown when the server was " +
          "reached but answered with an error, so the user's connection is not " +
          "the problem. A Retry control follows.",
        placeholders: {
          status: "The HTTP status code the server answered with, such as 503. Keep it as digits.",
        },
      },
      "editor.history.noEdits": {
        description:
          "Genuine empty state: the cell has never been edited. Full sentence with " +
          "a period.",
        maxLength: 24,
      },
      "editor.history.refreshFailed": {
        description:
          "Quiet 10px warning above the list when the server could not be reached " +
          "but locally-known edits are being shown. The clause after the dash is " +
          "what the user is looking at. A Retry control follows.",
      },
      "editor.history.refreshFailedNetwork": {
        description:
          "Variant of the refresh warning above the list when every automatic " +
          "attempt failed without reaching the server. The parenthesis names the " +
          "network as the cause; the clause after the dash is what the user is " +
          "looking at. A Retry control follows.",
      },
      "editor.history.refreshFailedServer": {
        description:
          "Variant of the refresh warning above the list when the server answered " +
          "with an error. The clause after the dash is what the user is looking " +
          "at. A Retry control follows.",
        placeholders: {
          status: "The HTTP status code the server answered with, such as 503. Keep it as digits.",
        },
      },
      "editor.history.revisions": {
        description:
          "Count of 'significant' revisions — the app groups bursts of keystrokes into one " +
          "revision, so this is smaller than the raw edit count.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.history.collapsedNote": {
        description:
          "Parenthetical after the revision count, reconciling it with the raw " +
          "number of stored edits: the difference was folded into the groups. " +
          "Parenthesised because it qualifies the count before it.",
        placeholders: {
          total: "Raw number of stored edits, before grouping.",
          hidden: "How many of those were folded into a group and are not listed.",
        },
      },
      "editor.history.draftKept": {
        description:
          "Badge on a history entry that revised an AI draft, stating how much of " +
          "the draft text the reviser kept. Lower-case badge sitting in a row of " +
          "other badges, so it must stay short; 'kept' is the survival sense — " +
          "the share of the draft still present, NOT a share that was deleted.",
        maxLength: 24,
        placeholders: {
          pct: "Already-formatted percentage of the draft that survived, e.g. '62%'.",
        },
      },
      "editor.history.draftKeptAsIs": {
        description:
          "Variant of the same badge for an AI draft that was approved without any " +
          "edit at all, so there is no percentage to state. Lower-case badge.",
        maxLength: 24,
      },
      "editor.history.draftKeptTooltip": {
        description:
          "Tooltip explaining the draft-kept badge. Says what is being compared " +
          "(the AI draft against this revision) and that the unit is characters, so " +
          "a reader does not mistake it for a quality score.",
      },
      "editor.history.aiTrace.show": {
        description:
          "Toggle under an AI-drafted version in the cell history. Opens the exact " +
          "instructions and examples sent to the AI model for that draft.",
        maxLength: 24,
      },
      "editor.history.aiTrace.output": {
        description:
          "Heading above the AI model's raw reply, shown after the prompt messages. " +
          "May differ from the saved text when the reply was cleaned up before saving.",
        maxLength: 24,
      },
      "editor.history.staleBadge": {
        description:
          "Amber badge on a history entry that was recorded but never became the " +
          "cell's value, because a concurrent edit won the slot. 'Branch' is the " +
          "version-control sense: a line of edits that split off and was not " +
          "merged. Two words maximum.",
        maxLength: 18,
      },
      "editor.history.staleTooltip": {
        description:
          "Tooltip explaining the stale-branch badge. 'First-child-of-parent race' " +
          "is this app's conflict rule: when two edits claim the same slot, the " +
          "first one to arrive wins and the other is kept but not applied. Explain " +
          "the outcome plainly; the user's text was not lost, it just is not the " +
          "current value.",
      },
      "editor.history.syncing": {
        description:
          "Badge on a history entry that is saved locally and currently being sent " +
          "to the server. Lower-case because it is a badge. Present participle.",
        maxLength: 14,
      },
      "editor.history.syncFailed": {
        description:
          "Badge on a history entry that is saved locally but could not be sent to " +
          "the server. Lower-case badge. It means 'not uploaded yet', NOT 'lost'.",
        maxLength: 16,
      },
      "editor.history.syncFailedTooltip": {
        description:
          "Tooltip on the sync-failed badge. First clause is the reassurance (the " +
          "edit is safe in this browser), second is where to go to retry. 'Sync " +
          "indicator' is the connection status control in the app chrome.",
      },
      "editor.history.minorEdits": {
        description:
          "Badge counting the intermediate keystroke-level edits folded into a revision " +
          "group. The leading plus sign means 'in addition to the one shown' — keep it.",
        maxLength: 20,
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.history.author": {
        description:
          "Attribution line under a history entry naming who made the edit. A " +
          "sentence fragment, lower-case, immediately followed by the current / " +
          "bumped marker keys.",
        placeholders: {
          author:
            "The person's display name or username, or an agent name for AI edits. " +
            "User data — never translate the substituted value. The app renders it " +
            "in a heavier weight, so it must stay a placeholder.",
        },
      },
      "editor.history.currentBadge": { description: "Badge on the revision used by the cell." },
      "editor.history.validatedOnImport": {
        description:
          "Badge on a revision in a cell's history. The text was brought in by an import that marked it validated as it arrived, so no person validated it by hand. Shown in place of the plain \"Validated\" badge. Two or three words.",
      },
      "editor.history.justNow": { description: "Edit made within the last minute today." },
      "editor.history.yesterday": { description: "Edit made on the previous local calendar day." },
      "editor.history.currentMarker": {
        description:
          "Marker appended to the attribution line of the entry that IS the cell's " +
          "value right now. The leading middle dot is the separator from the author " +
          "name — keep it (or the target language's equivalent inline separator).",
        maxLength: 18,
      },
      "editor.history.bumpedMarker": {
        description:
          "Marker appended to a stale entry's attribution line, saying why it is " +
          "not the current value: another edit landed first. Leading middle dot is " +
          "the separator — keep it.",
        maxLength: 36,
      },
      "editor.history.examples": {
        description:
          "Note under an AI-generated history entry: how many retrieved translation " +
          "examples the model was given as context. Evidence about how the draft was " +
          "produced.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.history.promote": {
        description:
          "Link on a stale history entry that makes that entry the cell's current " +
          "value. Imperative. 'Promote' is the lift-it-up sense; it does not delete " +
          "anything.",
        maxLength: 26,
      },
      "editor.history.promoteConfirm": {
        description:
          "Inline confirmation question shown after clicking Promote, with Confirm " +
          "and Cancel beside it. A question, so keep the question mark.",
      },
      "editor.history.restore": {
        description:
          "Link on an older (non-current, non-stale) history entry that makes that " +
          "entry's text the cell's current value again, as a new edit. Imperative. " +
          "Nothing is deleted; the newer edits stay in the history.",
        maxLength: 26,
      },
      "editor.history.restoreConfirm": {
        description:
          "Inline confirmation question shown after clicking Restore, with Confirm " +
          "and Cancel beside it. A question, so keep the question mark.",
      },
      "editor.history.showIntermediate": {
        description:
          "Tiny (10px) disclosure link that expands the folded keystroke-level " +
          "edits inside a revision group. Imperative. Swaps with " +
          "editor.history.hideIntermediate.",
        maxLength: 30,
      },
      "editor.history.hideIntermediate": {
        description:
          "The same disclosure link once expanded; it collapses the folded edits " +
          "again. Imperative.",
        maxLength: 30,
      },
      "editor.selection.actions": {
        description:
          "Screen-reader name of the floating toolbar that appears at the bottom of " +
          "the editor when several cells are selected. Names the toolbar's purpose; " +
          "never visible.",
      },
      "editor.selection.count": {
        description:
          "Leading text of that toolbar: how many cells are currently selected. " +
          "Sits at the start of a single crowded row of buttons, so keep it short.",
        placeholders: { count: "Number of selected cells." },
        maxLength: 20,
      },
      "editor.selection.needTranslation": {
        description:
          "Muted qualifier after the selection count: how many of the selected " +
          "cells are still empty. Parenthesised because it qualifies the count " +
          "before it.",
        placeholders: { count: "Number of selected cells with no translation yet." },
      },
      "editor.selection.playSelected": {
        description:
          "Button in the selection toolbar (Audio only) that plays the selected " +
          "lines' audio one after another, in the order the table shows them, and " +
          "stops after the last one. 'Play' is a verb. A number beside it counts " +
          "the selected lines it will play. When the file follows its recordings " +
          "that includes lines with nothing to hear yet (except hidden ones): it " +
          "always plays those in silence for their length, whatever the 'Skip " +
          "lines with nothing to play' setting says.",
        maxLength: 22,
      },
      "editor.selection.playSelectedNoAudio": {
        description:
          "Tooltip when the play-selected button is disabled because not one of " +
          "the selected lines has any audio recorded or generated yet, so there " +
          "is nothing to play.",
      },
      "editor.selection.playSelectedUnavailable": {
        description:
          "Tooltip when the play-selected button is disabled because this project " +
          "is not signed in to the audio service, so no clip can be fetched.",
      },
      "editor.selection.voiceTogether": {
        description:
          "Button in the selection toolbar (Media only) that synthesizes the " +
          "selected lines into ONE continuous recording rather than one clip per " +
          "line. 'Together' is the whole point — keep that sense.",
        maxLength: 22,
      },
      "editor.selection.voiceUnavailable": {
        description:
          "Tooltip when the voice-together button is disabled because this file or " +
          "project has no voicing configured at all.",
      },
      "editor.selection.voiceNeedTwo": {
        description:
          "Tooltip when the voice-together button is disabled because fewer than " +
          "two of the selected lines have a translation — there is nothing to join. " +
          "Imperative: tells the user what to do.",
      },
      "editor.selection.voiceTooltip": {
        description:
          "Tooltip on the enabled voice-together button, stating the scope of the " +
          "action. 'Voice' is a verb here: produce spoken audio.",
        placeholders: { count: "Number of translated lines that will be joined." },
      },
      "editor.selection.voiceTogetherFailed": {
        description:
          "Heading of the error notice shown when 'Voice together' fails. The " +
          "notice's body gives the reason in plain words. 'Voice' is a verb: " +
          "produce one spoken recording of the selected lines.",
      },
      "editor.selection.voiceTogetherInworldNotConfigured": {
        description:
          "Body of the 'Voice together' error notice when the lines use the " +
          "hosted Inworld voice engine and this server has no Inworld setup. Says " +
          "plainly that adding a Gemini key would not help. 'Inworld TTS', " +
          "'Gemini' and 'API key' are product and technical names: keep them.",
      },
      "editor.selection.voiceTogetherInworldFailed": {
        description:
          "Body of the 'Voice together' error notice when the hosted Inworld " +
          "voice engine failed on the selected lines. Says plainly that this is " +
          "not about the Gemini key. Keep 'Inworld TTS' and 'Gemini'.",
      },
      "editor.selection.translate": {
        description:
          "Button in the selection toolbar that asks the AI to draft the untranslated " +
          "cells in the selection. Imperative verb; a count badge follows it, so " +
          "keep the word alone short.",
        maxLength: 16,
      },
      "editor.selection.translateNotConfigured": {
        description:
          "Tooltip when the bulk-translate button is disabled because the project " +
          "has no AI model configured. A state, with the implied fix being project " +
          "settings.",
      },
      "editor.selection.translateNoPermission": {
        description:
          "Tooltip when the bulk-translate button is disabled because the user's " +
          "project role cannot save target text — a reviewer/validator can sign off " +
          "on translations but not write them. 'Contributor' is a role name in this " +
          "app.",
      },
      "editor.selection.allTranslated": {
        description:
          "Tooltip when the bulk-translate button is disabled because every " +
          "selected cell already has a translation, so there is nothing to draft.",
      },
      "editor.selection.validate": {
        description:
          "Button in the selection toolbar that records the current user's sign-off " +
          "on the selected translations. Imperative verb; a count badge follows, so " +
          "keep the word alone short. It approves work, it does not check syntax.",
        maxLength: 16,
      },
      "editor.selection.validatePartial": {
        description:
          "Tooltip on the enabled bulk-validate button when the click would sign " +
          "off only some of the selected cells. A second line says why the rest " +
          "are left.",
        placeholders: {
          count: "Cells the click would sign off; selects the plural form.",
          total: "Cells selected in all (always more than count).",
        },
      },
      "editor.selection.validatePartialNamed": {
        description:
          "Same tooltip as validatePartial, naming the cells the click would sign " +
          "off by their references (verse or line labels).",
        placeholders: {
          count: "Cells the click would sign off; selects the plural form.",
          total: "Cells selected in all (always more than count).",
          refs: "A list of cell references such as \"GEN 1:1, GEN 1:2 and 3 more\".",
        },
      },
      "editor.selection.validatePartialRows": {
        description:
          "Same tooltip as validatePartial, naming the cells the click would sign " +
          "off by their row numbers in the editor's # column, for files whose " +
          "lines have no verse or line labels.",
        placeholders: {
          count: "Cells the click would sign off; selects the plural form (row/rows).",
          total: "Cells selected in all (always more than count).",
          refs:
            "A list of the rows' labels in the # column, as shown there, such as " +
            "\"4, 5 and 10\" or \"1, 2, 3 and 3 more\".",
        },
      },
      "editor.selection.validatePartialMoreRefs": {
        description:
          "Last item of the cell list in validatePartialNamed when it is cut " +
          "short: how many further cells the click would also sign off.",
        placeholders: { count: "Cells not named in the list." },
      },
      "editor.selection.validatePartialSkips": {
        description:
          "Second line of the partial bulk-validate tooltip: how many selected " +
          "cells the click will leave alone, then the reasons. Future tense: " +
          "nothing has happened yet.",
        placeholders: {
          count: "Cells the click will leave alone; selects the plural form.",
          reasons: "A list of reason clauses such as \"7 are outside your assigned files or lanes\".",
        },
      },
      "editor.selection.validateOutOfScope": {
        description:
          "Tooltip when bulk-validate is disabled because the selection reaches into " +
          "files or language lanes this user is not assigned to. A permissions " +
          "explanation, not a fault.",
      },
      "editor.selection.validateAllMine": {
        description:
          "Tooltip when bulk-validate is disabled because this user has already " +
          "signed off every selected cell. Nothing is wrong.",
      },
      "editor.selection.validateOwnEdits": {
        description:
          "Tooltip when bulk-validate is disabled because the project does not " +
          "let people validate their own work and this user made the latest " +
          "change to the selected cells. A project rule: someone else has to " +
          "sign them off.",
      },
      "editor.selection.validateOwnEditsSome": {
        description:
          "Tooltip when bulk-validate is disabled and some, but not all, of the " +
          "selected cells were last changed by this user on a project that does " +
          "not let people validate their own work. The rest are blocked for " +
          "another reason (already validated, or no translation yet).",
      },
      "editor.selection.validateNeedTranslation": {
        description:
          "Tooltip when bulk-validate is disabled because the selected cells have " +
          "no translation yet — there is nothing to approve.",
      },
      "editor.selection.validateNothingEligible": {
        description:
          "Catch-all tooltip when bulk-validate is disabled and none of the more " +
          "specific reasons applies.",
      },
      "editor.selection.removeMyValidations": {
        description:
          "Button in the selection toolbar that withdraws THIS user's sign-off from " +
          "the selected cells, leaving other reviewers' sign-offs alone. The " +
          "first-person possessive is load-bearing.",
        maxLength: 30,
      },
      "editor.selection.validateText": {
        description:
          "Label of the selection toolbar's bulk text validation button, and of "
          + "the batch-validate confirm button. AQU-2862: always 'Validate Text', "
          + "paired with 'Validate Audio' (editor.selection.validateAudio) beside it, "
          + "so neither button can be read as the other. A count badge follows.",
        maxLength: 20,
      },
      "editor.selection.validateAudioNoTakes": {
        description:
          "Tooltip when the bulk audio validation button is dark because none "
          + "of the selected lines has a recording at all.",
        maxLength: 60,
      },
      "editor.selection.validateAudioAllMine": {
        description:
          "Tooltip when the bulk audio validation button is dark because the "
          + "reader has already validated every take in the selection.",
        maxLength: 60,
      },
      "editor.selection.validateAudioNothingEligible": {
        description:
          "Tooltip when the bulk audio validation button is dark and neither "
          + "of the plainer reasons applies — the takes are out of the "
          + "reader's assignment, or are generated voices, which are signed "
          + "off one at a time.",
        maxLength: 60,
      },
      "editor.selection.removeMyAudioValidations": {
        description:
          "Label of the button that withdraws the reader's own validation "
          + "from every selected recording. The first-person possessive is "
          + "load-bearing: it never touches anyone else's vote.",
        maxLength: 34,
      },
      "editor.selection.noAudioValidations": {
        description:
          "Tooltip when that button is dark because the reader has not "
          + "validated any take in the selection.",
        maxLength: 60,
      },
      "editor.selection.unvalidatedAudioToast": {
        description:
          "Toast after withdrawing the reader's own validation from the "
          + "selected recordings. Counts takes.",
        placeholders: { count: "How many takes the vote came off." },
      },
      "editor.selection.validateAudio": {
        description:
          "Button in the selection toolbar that validates the recordings on every "
          + "selected line. SEPARATE from the text Validate beside it — signing off "
          + "a translation says nothing about whether anyone has listened to its "
          + "recording. AQU-2862: 'Validate Audio', the twin of 'Validate Text' "
          + "(editor.selection.validateText). The word is 'validate', never 'approve'.",
        maxLength: 26,
      },
      "editor.selection.validatedAudioToast": {
        description: "Confirmation after the bulk recording validation above ran.",
        placeholders: { count: "How many recordings were validated." },
      },
      "editor.selection.noValidations": {
        description:
          "Tooltip when the remove-my-validations button is disabled because none of " +
          "the selected cells carries this user's sign-off.",
      },
      "editor.selection.harmonize": {
        description:
          "Button in the selection toolbar that opens a review sweep for wording " +
          "that should be consistent across the selected cells (key terms, names). " +
          "The trailing ellipsis means 'opens a further screen' — keep it. Only " +
          "shown to project leads.",
        maxLength: 22,
      },
      "editor.selection.harmonizeNeedLead": {
        description:
          "Tooltip when the harmonize button is disabled because the user's project " +
          "role is below lead. 'Project Lead' is a role name in this app.",
      },
      "editor.selection.clearTooltip": {
        description:
          "Tooltip on the X at the end of the selection toolbar. The parenthetical " +
          "is the keyboard shortcut — 'Esc' is the key's name and stays as-is.",
      },
      "editor.selection.clear": {
        description:
          "Screen-reader name of that same X. It only deselects; nothing is deleted.",
      },
      "editor.selection.copySource": {
        description:
          "Button on the selection toolbar. Copies the source text of every selected "
          + "line, in the order the table shows them, one line per paragraph, with "
          + "the line number from the # column. For pasting a whole chapter into a "
          + "document. Pairs with editor.selection.copyTarget. 'Source' is "
          + "editor.column.source.",
        maxLength: 24,
      },
      "editor.selection.copyTarget": {
        description:
          "Button on the selection toolbar. Copies the target text of every selected "
          + "line, in the order the table shows them, one line per paragraph, with "
          + "the line number from the # column. Pairs with editor.selection.copySource. "
          + "'Target' is editor.column.target.",
        maxLength: 24,
      },
      "editor.selection.copiedSource": {
        description:
          "Success toast after Copy source wrote the selected source lines to the clipboard.",
      },
      "editor.selection.copiedTarget": {
        description:
          "Success toast after Copy target wrote the selected target lines to the clipboard.",
      },
      "editor.selection.copyEmpty": {
        description:
          "Shown when Copy source or Copy target is unavailable because none of the "
          + "selected lines has text on that side.",
      },
      "editor.selection.copyFailed": {
        description:
          "Error toast when the browser refused the clipboard write. The selection is unchanged.",
      },
      "editor.selection.validatedToast": {
        description:
          "Success toast after a bulk validate. Past tense — it reports what happened.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.selection.validatedToastSkipped": {
        description:
          "Success toast when some selected cells were skipped because this user had " +
          "already signed them off. The parenthetical is the honest accounting of the " +
          "difference.",
        placeholders: {
          count: "How many cells were newly signed off. Selects the plural form.",
          already: "How many were skipped because they were already signed off.",
        },
      },
      "editor.selection.unvalidatedToast": {
        description:
          "Success toast after withdrawing this user's sign-off in bulk. Past tense.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      // AQU-3006: bulk audio delete
      "editor.selection.deleteAudio": {
        description:
          "Button on the selection toolbar (audio mode). Deletes the active take from each "
          + "selected cell in one action. A short imperative phrase. Visible only on files with audio.",
        maxLength: 24,
      },
      "editor.selection.deleteAudioNoTakes": {
        description:
          "Tooltip or disabled-reason when the Delete audio button is greyed out because none "
          + "of the selected cells has an active take to remove.",
      },
      "editor.selection.deleteAudioConfirmTitle": {
        description:
          "Title of the confirmation dialog before bulk audio deletion. {count} is how many "
          + "cells have a take to delete.",
        placeholders: { count: "Number of cells. Selects the plural form." },
      },
      "editor.selection.deleteAudioConfirmBody": {
        description:
          "Body of the confirmation dialog. {takes} is the total number of individual takes "
          + "(a split take counts its pieces) that will be removed.",
        placeholders: { takes: "Total number of takes being deleted. Selects the plural form." },
      },
      "editor.selection.deleteAudioConfirmValidated": {
        description:
          "Warning sentence added to the confirmation body when one or more of the targeted "
          + "takes has been approved or validated. Approved audio represents completed work, so "
          + "the user should notice this before confirming.",
        placeholders: { count: "Number of validated/approved takes. Selects the plural form." },
      },
      "editor.selection.deleteAudioConfirmSkipped": {
        description:
          "Line added to the confirmation body when some selected cells will be skipped because "
          + "the user does not have permission to delete audio on them (role too low or lane out of scope).",
        placeholders: { count: "Number of cells that will be skipped. Selects the plural form." },
      },
      "editor.selection.deleteAudioConfirmAction": {
        description:
          "Label of the destructive confirm button in the bulk-audio-delete dialog. "
          + "Short imperative, e.g. 'Delete'. The cancel button uses the shared dialog.cancel key.",
        maxLength: 20,
      },
      "editor.selection.deleteAudioDeletedToast": {
        description:
          "Success toast after bulk audio delete, all targeted cells processed. {count} is how "
          + "many cells had their active take removed.",
        placeholders: { count: "Number of cells. Selects the plural form." },
      },
      "editor.selection.deleteAudioSkippedToast": {
        description:
          "Success toast when some cells were skipped (no permission) during bulk audio delete. "
          + "{count} is how many cells had their active take removed; {skipped} is how many were skipped.",
        placeholders: {
          count: "Number of cells whose audio was deleted. Selects the plural form.",
          skipped: "Number of cells skipped.",
        },
      },
      "editor.selection.deleteAudioNothingToast": {
        description:
          "Toast when Delete audio was confirmed but nothing was actually deleted — all targeted "
          + "cells had already had their audio removed or no take was found.",
      },
      // AQU-1503 — the batch-validate reporting set. These strings are the
      // difference between a click that did nothing and a click that SAYS it
      // did nothing and why, so they are reported even on the branches where
      // no cell was signed off.
      "editor.batchValidate.skippedSummary": {
        description:
          "Second line of the toast after a bulk text validation, accounting for "
          + "the cells that were NOT signed off. {reasons} is a list of the "
          + "editor.batchValidate.skip.* clauses below, already joined for this "
          + "locale, so this string only supplies the frame around them. The dash "
          + "may become whatever punctuation introduces a list in your language.",
        placeholders: {
          count:
            "How many cells were skipped in total. Selects the plural form. Always the sum of the clauses in {reasons}.",
          reasons:
            "The already-joined list of reasons, e.g. \"3 still need a translation, 2 you had already validated…\". Do not translate its contents here; translate the skip.* keys.",
        },
      },
      "editor.batchValidate.skip.needsTranslation": {
        description:
          "One clause inside {reasons}: cells with no target text at all. A "
          + "fragment, not a sentence — it is joined with the others and has no "
          + "final punctuation.",
        placeholders: {
          count: "How many cells had no translation. Selects the plural form.",
        },
      },
      "editor.batchValidate.skip.aiDraft": {
        description:
          "One clause inside {reasons}: untouched AI drafts this file-wide run "
          + "left for individual review because the reader did not include them. "
          + "A fragment, not a sentence. Not a refusal of cells someone else "
          + "has already checked.",
        placeholders: {
          count: "How many untouched AI drafts were left out. Selects the plural form.",
        },
      },
      "editor.batchValidate.skip.notChosen": {
        description:
          "One clause inside {reasons}: cells that were eligible, which the "
          + "reader left unticked in the batch modal. A fragment, not a sentence.",
        placeholders: {
          count: "How many eligible cells the reader left unchecked. Selects the plural form.",
        },
      },
      "editor.batchFile.validateTitle": {
        description: "Title of the batch-validate modal for the open file. It validates the TEXT only (AQU-2862: say so, since a file can also hold recordings).",
        maxLength: 40,
      },
      "editor.batchFile.validateCountTitle": {
        description:
          "Title of the batch-validate modal when the current ticks will sign "
          + "off at least one cell. The count is the cells this click validates, "
          + "not the cells the chapter contains.",
        maxLength: 40,
        placeholders: {
          count: "How many cells this click will validate. Selects the plural form.",
        },
      },
      "editor.batchFile.draftTitle": {
        description: "Title of the batch-draft modal for the open file.",
        maxLength: 32,
      },
      "editor.batchFile.legend": {
        description: "Legend over the checkboxes that choose what this run includes.",
        maxLength: 40,
      },
      "editor.batchFile.ready": {
        description:
          "Checkbox label for saved text this reader has not signed off. "
          + "Does not include cells that have an open check flag; those are named on their own line.",
        placeholders: {
          count: "How many such cells this box will sign off. Selects the plural form.",
        },
      },
      "editor.batchFile.readyHelp": {
        description:
          "Help under Include unvalidated cells in the books batch-validate dialog. "
          + "Describes what ticking the box does without quoting a count.",
      },
      "editor.batchFile.includeUnvalidated": {
        description:
          "Checkbox label in the file and books batch-validate dialogs. Checked "
          + "by default. Signs off saved text that has no open check flag.",
        maxLength: 40,
      },
      "editor.batchFile.includeUnvalidatedHelp": {
        description: "Help under that checkbox. Names how many cells the box covers.",
        placeholders: {
          count: "How many unvalidated cells this box will sign off. Selects the plural form.",
        },
      },
      "editor.batchFile.includeUnsigned": {
        description:
          "Checkbox in the file and books batch-validate dialogs when the project "
          + "needs one signature. Checked by default. Cells nobody has validated.",
        maxLength: 48,
      },
      "editor.batchFile.includeUnsignedHelp": {
        description: "Help under that checkbox in the file dialog. Names how many cells it covers.",
        placeholders: {
          count: "How many cells nobody has validated. Selects the plural form.",
        },
      },
      "editor.batchFile.includeSignedByOthers": {
        description:
          "Checkbox in the file and books batch-validate dialogs when the project "
          + "needs one signature. Checked by default. Cells a teammate has already validated.",
        maxLength: 52,
      },
      "editor.batchFile.includeSignedByOthersHelp": {
        description: "Help under that checkbox in the file dialog. Names how many cells it covers.",
        placeholders: {
          count: "How many cells someone else has validated. Selects the plural form.",
        },
      },
      "editor.batchFile.includeStillShort": {
        description:
          "Checkbox in the file and books batch-validate dialogs when the project "
          + "needs more than one signature. Checked by default. Cells that do not "
          + "yet have enough signatures, including ones a teammate has started.",
        maxLength: 52,
      },
      "editor.batchFile.includeStillShortHelp": {
        description: "Help under that checkbox in the file dialog. Names how many cells it covers.",
        placeholders: {
          count: "How many cells still need a signature. Selects the plural form.",
        },
      },
      "editor.batchFile.includeEnough": {
        description:
          "Checkbox in the file and books batch-validate dialogs when the project "
          + "needs more than one signature. Checked by default. Cells that already "
          + "have enough signatures; adding yours is an extra sign-off.",
        maxLength: 60,
      },
      "editor.batchFile.includeEnoughHelp": {
        description: "Help under that checkbox in the file dialog. Names how many cells it covers.",
        placeholders: {
          count: "How many cells already have enough signatures. Selects the plural form.",
        },
      },
      "editor.batchFile.includeUnresolved": {
        description:
          "Checkbox label for cells a project check or rule has flagged. Off by "
          + "default. In the file dialog the verses are listed under the help. "
          + "In the books dialog the help says that list is known only for the open book.",
        maxLength: 48,
      },
      "editor.batchFile.includeUnresolvedHelp": {
        description:
          "Help under that checkbox. Says the flags come from the project's checks and rules.",
      },
      "editor.batchFile.unresolvedList": {
        description:
          "Collapsed control under the unresolved-checks checkbox. Opening it "
          + "shows each flagged cell and a short description of its check.",
        placeholders: {
          count: "How many flagged cells the list contains. Selects the plural form.",
        },
      },
      "editor.batchFile.aiDrafts": {
        description:
          "Count of AI drafts that are still unvalidated. In the file dialog "
          + "this is the checkbox label. In the books dialog it is the line under "
          + "Include AI drafts. Off unless a reviewer or project lead turns it on.",
        placeholders: {
          count: "How many untouched AI drafts are in the open file. Selects the plural form.",
        },
      },
      "editor.batchFile.aiDraftsHelp": {
        description: "Help under that checkbox when the reader may turn it on.",
      },
      "editor.batchFile.aiDraftsLocked": {
        description:
          "Help under that checkbox when the reader is a contributor and cannot "
          + "bulk-validate untouched AI drafts.",
      },
      "editor.batchFile.flagged": {
        description:
          "Count label kept for the books batch dialog's older wording. The "
          + "file dialog uses includeUnresolved and lists the verses under it.",
        placeholders: {
          count: "How many flagged cells are in the open file. Selects the plural form.",
        },
      },
      "editor.batchFile.flaggedHelp": {
        description: "Help under that checkbox.",
      },
      "editor.batchFile.empty": {
        description: "Checkbox label for cells with source text and no translation.",
        placeholders: {
          count: "How many empty cells are in the open file. Selects the plural form.",
        },
      },
      "editor.batchFile.emptyHelp": {
        description: "Help under the empty-cells checkbox.",
      },
      "editor.batchFile.refresh": {
        description:
          "Checkbox label for replacing untouched AI drafts. Off by default, "
          + "because it spends a new draft.",
        placeholders: {
          count: "How many untouched AI drafts can be refreshed. Selects the plural form.",
        },
      },
      "editor.batchFile.refreshHelp": {
        description: "Help under the refresh checkbox. Says human translations are not replaced.",
      },
      "editor.batchFile.humanLeft": {
        description: "Note that cells a person already translated are not drafted.",
        placeholders: {
          count: "How many such cells. Selects the plural form.",
        },
      },
      "editor.batchFile.hiddenLeft": {
        description: "Note that hidden cells stay parked and are not drafted.",
        placeholders: {
          count: "How many hidden cells. Selects the plural form.",
        },
      },
      "editor.batchFile.scopeLegend": {
        description: "Legend over the choice between the next package and the whole selection.",
        maxLength: 24,
      },
      "editor.batchFile.scopeNext": {
        description: "Radio label for drafting only the next package.",
        placeholders: {
          count: "How many cells that package will draft. Selects the plural form.",
        },
      },
      "editor.batchFile.scopeAll": {
        description: "Radio label for drafting every ticked cell.",
        placeholders: {
          count: "How many cells the full selection contains. Selects the plural form.",
        },
      },
      "editor.batchFile.draftWill": {
        description: "Sentence under the draft choices stating how many cells this run will draft.",
        placeholders: {
          count: "How many cells will be drafted. Selects the plural form.",
        },
      },
      "editor.batchFile.nothingToDraft": {
        description: "Shown when the current ticks would draft nothing.",
      },
      "editor.batchFile.nothingInChapterNamed": {
        description:
          "Headline in the batch-validate dialog when the chosen chapter has "
          + "no cells this run can sign off. {chapter} is the chapter label "
          + "from the dropdown, such as \"GEN 1\".",
        placeholders: {
          chapter: "The chapter the reader has selected, e.g. \"GEN 1\".",
        },
      },
      "editor.batchFile.nothingInFile": {
        description:
          "Headline in the batch-validate dialog when the whole open file has "
          + "no cells this run can sign off.",
      },
      "editor.batchFile.allAlreadyValidated": {
        description:
          "The line under that headline when every skipped cell was already "
          + "signed off by this reader.",
        placeholders: {
          count: "How many cells are already validated. Selects the plural form.",
        },
      },
      "editor.batchFile.confirmDraft": {
        description:
          "Confirm button of the batch draft modal: the imperative command that "
          + "starts drafting the chosen cells, in the slot where validate mode shows "
          + "'Validate'. A verb, not the autopilot pipeline's 'Draft' stage caption "
          + "(autopilot.graph.node.draft), which is a noun.",
        maxLength: 16,
      },
      "editor.batchFile.chapterLabel": {
        description: "Accessible name of the chapter dropdown in the open-book batch dialog.",
        maxLength: 24,
      },
      "editor.batchFile.wholeBook": {
        description: "Chapter dropdown option that keeps every chapter of the open book.",
        maxLength: 24,
      },
      "editor.batchAudio.title": {
        description:
          "Title of the dialog that validates the open file's recordings, shown "
          + "when the current choices select none. Matches the menu item that "
          + "opens it. Beside 'Batch validate text', never the same action.",
        maxLength: 40,
      },
      "editor.batchAudio.validateCountTitle": {
        description:
          "Title of that dialog when the current ticks will sign off at least "
          + "one recording. A line can hold several recordings, so this counts "
          + "recordings and not cells.",
        maxLength: 40,
        placeholders: {
          count: "How many recordings this click will validate. Selects the plural form.",
        },
      },
      "editor.batchAudio.includeUnsigned": {
        description:
          "Checkbox in the batch audio dialog when the project needs one "
          + "signature. Checked by default. Recordings no other person has validated.",
        maxLength: 56,
      },
      "editor.batchAudio.includeUnsignedHelp": {
        description: "Help under that checkbox. Names how many recordings it covers.",
        placeholders: {
          count: "How many recordings nobody else has validated. Selects the plural form.",
        },
      },
      "editor.batchAudio.includeSignedByOthers": {
        description:
          "Checkbox in the batch audio dialog when the project needs one "
          + "signature. Checked by default. Recordings a teammate has already validated.",
        maxLength: 60,
      },
      "editor.batchAudio.includeSignedByOthersHelp": {
        description: "Help under that checkbox. Names how many recordings it covers.",
        placeholders: {
          count: "How many recordings someone else has validated. Selects the plural form.",
        },
      },
      "editor.batchAudio.includeStillShort": {
        description:
          "Checkbox in the batch audio dialog when the project needs more than "
          + "one signature. Checked by default. Recordings that do not yet have "
          + "enough signatures, including ones a teammate has started.",
        maxLength: 60,
      },
      "editor.batchAudio.includeStillShortHelp": {
        description: "Help under that checkbox. Names how many recordings it covers.",
        placeholders: {
          count: "How many recordings still need a signature. Selects the plural form.",
        },
      },
      "editor.batchAudio.includeEnough": {
        description:
          "Checkbox in the batch audio dialog when the project needs more than "
          + "one signature. Checked by default. Recordings that already have "
          + "enough signatures; adding yours is an extra sign-off.",
        maxLength: 68,
      },
      "editor.batchAudio.includeEnoughHelp": {
        description: "Help under that checkbox. Names how many recordings it covers.",
        placeholders: {
          count: "How many recordings already have enough signatures. Selects the plural form.",
        },
      },
      "editor.batchAudio.generatedVoices": {
        description:
          "Checkbox label in the batch audio dialog for recordings made by text "
          + "to speech instead of a person. Off unless a reviewer or project "
          + "lead turns it on.",
        placeholders: {
          count: "How many generated voices the chapter or file has. Selects the plural form.",
        },
      },
      "editor.batchAudio.generatedVoicesNoneHelp": {
        description:
          "Help under that checkbox when the chapter or file has no generated "
          + "voices, so the box is disabled. Says what the box is for.",
      },
      "editor.batchAudio.generatedVoicesHelp": {
        description: "Help under that checkbox when the reader may turn it on.",
      },
      "editor.batchAudio.generatedVoicesLocked": {
        description:
          "Help under that checkbox when the reader is a contributor and cannot "
          + "bulk-validate generated voices.",
      },
      "editor.batchAudio.noRecordings": {
        description:
          "The line under 'Nothing to validate in GEN 1' when that chapter, or "
          + "the whole file, has no recordings at all.",
      },
      "editor.batchAudio.allAlreadyValidated": {
        description:
          "The line under that headline when this reader has signed off every "
          + "recording in the chapter or file.",
        placeholders: {
          count: "How many recordings this reader has validated. Selects the plural form.",
        },
      },
      "editor.batchAudio.skip.alreadyMine": {
        description:
          "One item in the list under that headline: recordings this reader has "
          + "already signed off. A fragment, not a sentence.",
        placeholders: {
          count: "How many recordings this reader has already validated. Selects the plural form.",
        },
      },
      "editor.batchAudio.skip.ownRecording": {
        description:
          "One item in that list: recordings this reader made, on a project that "
          + "does not let people validate their own. A fragment, not a sentence.",
        placeholders: {
          count: "How many of the recordings are this reader's own. Selects the plural form.",
        },
      },
      "editor.batchAudio.skip.outOfScope": {
        description:
          "One item in that list: recordings outside the files or target "
          + "languages this member is assigned to. A fragment, not a sentence.",
        placeholders: {
          count: "How many recordings are outside this member's assignment. Selects the plural form.",
        },
      },
      "editor.batchAudio.skip.notAllowed": {
        description:
          "One item in that list: recordings the project's role or named-validator "
          + "settings stop this reader from validating. A fragment, not a sentence.",
        placeholders: {
          count: "How many recordings the project settings keep from this reader. Selects the plural form.",
        },
      },
      "editor.batchBooks.section": {
        description:
          "Label beside the checkbox that checks or clears every book in the header batch dialog.",
        maxLength: 16,
      },
      "editor.batchBooks.bookCounts": { description: "Translated, total and eligible cells in one book for the current target language.", placeholders: { translated: "Cells with target text.", total: "All cells in the book.", count: "Eligible sign-offs." } },
      "editor.batchBooks.remaining": { description: "Link to the first cell still needing translation or signatures after the selected options.", placeholders: { count: "Cells still needing work." } },
      "editor.batchBooks.selectedCount": { description: "Total eligible cells across checked books.", placeholders: { count: "Eligible cells in selected books." } },
      "editor.batchBooks.goToCell": { description: "Opens the first cell that still needs work after validating selected books." },
      "editor.batchBooks.workInBook": { description: "Toast naming a book with remaining translation or validation work.", placeholders: { name: "Book name." } },
      "editor.batchBooks.afterImport": { description: "Title of the optional book validation prompt after importing target translations." },
      "editor.batchBooks.validateTitle": {
        description: "Title of the header dialog that validates the TEXT of whole books (AQU-2862: say text, since a project can also hold recordings).",
        maxLength: 32,
      },
      "editor.batchBooks.draftTitle": {
        description: "Title of the header dialog that drafts whole books.",
        maxLength: 32,
      },
      "editor.batchBooks.description": {
        description:
          "Explains that each checked book is taken in full, and that a chapter "
          + "is chosen from the open book's file menu instead. The draft dialog uses this.",
      },
      "editor.batchBooks.validateDescription": {
        description:
          "Intro for the validate-books dialog. Same book-and-chapter note as "
          + "editor.batchBooks.description, plus that each sign-off is in the "
          + "reader's name and a cell they have already validated is skipped.",
      },
      "editor.batchBooks.aiDrafts": {
        description:
          "Checkbox in the books batch-validate dialog for unvalidated AI drafts. "
          + "Off unless a reviewer or project lead turns it on.",
      },
      "editor.batchBooks.unsignedHelp": {
        description:
          "Help under Include cells nobody has validated in the books dialog. "
          + "No count: the books dialog has not read the cells yet.",
      },
      "editor.batchBooks.signedByOthersHelp": {
        description:
          "Help under Include cells someone else has validated in the books dialog. "
          + "No count: the books dialog has not read the cells yet.",
      },
      "editor.batchBooks.stillShortHelp": {
        description:
          "Help under Include cells that still need a signature in the books dialog, "
          + "shown when the project needs more than one signature.",
      },
      "editor.batchBooks.enoughHelp": {
        description:
          "Help under Include cells that already have enough signatures in the books dialog, "
          + "shown when the project needs more than one signature.",
      },
      "editor.batchBooks.aiDraftsHelp": {
        description:
          "Help under Include AI drafts in the books batch-validate dialog when "
          + "the reader may turn it on. Describes what the box does without a count.",
      },
      "editor.batchBooks.flaggedHelp": {
        description:
          "Help under Include cells with unresolved checks in the books dialog. "
          + "Says the box signs off cells flagged by the project's checks and rules.",
      },
      "editor.batchBooks.empty": {
        description:
          "Checkbox in the draft-books dialog for cells with source text and no translation. Checked by default.",
      },
      "editor.batchBooks.refresh": {
        description:
          "Checkbox in the draft-books dialog for replacing untouched AI drafts. Off by default.",
      },
      "editor.batchBooks.refreshHelp": {
        description:
          "Help under Include untouched AI drafts in the draft-books dialog. "
          + "Explains that only unedited AI drafts are replaced and human translations stay as they are.",
      },
      "editor.batchBooks.confirmValidate": {
        description: "Confirm button that starts validating the text of the checked books. Same words as the dialog title.",
        maxLength: 24,
      },
      "editor.batchBooks.confirmDraft": {
        description: "Confirm button that starts drafting the checked books.",
        maxLength: 24,
      },
      "editor.batchBooks.menuValidate": {
        description: "Header menu item that opens the dialog that validates the text of whole books.",
        maxLength: 28,
      },
      "editor.batchBooks.menuDraft": {
        description: "Header menu item that opens the draft-books dialog.",
        maxLength: 28,
      },
      "editor.batchBooks.reading": {
        description: "Loading toast while a book's cells are fetched.",
        placeholders: {
          name: "The book being read.",
        },
      },
      "editor.batch.waitingForSync": {
        description:
          "Loading toast after Validate books, Draft books, Batch validate text, " +
          "or Draft AI text is confirmed, while edits on this device are still " +
          "being saved. Shown only when something is still syncing. The run " +
          "starts once those edits have landed.",
      },
      "editor.batch.syncTimedOutValidate": {
        description:
          "Error toast when Batch validate text or Validate books is confirmed " +
          "and the edits still syncing do not finish in time. The run does not " +
          "start. It stays until the reader closes it.",
      },
      "editor.batch.syncTimedOutDraft": {
        description:
          "Error toast when Draft AI text or Draft books is confirmed and the " +
          "edits still syncing do not finish in time. The run does not start. " +
          "It stays until the reader closes it.",
      },
      "editor.batchBooks.loadFailed": {
        description: "Error toast when a book could not be read. Nothing was validated or drafted.",
        placeholders: {
          name: "The book that could not be read.",
        },
      },
      "editor.batchBooks.historyName": {
        description: "History step name when a batch covers more than one book.",
        placeholders: {
          count: "How many books the run covers. Selects the plural form.",
        },
      },
      "editor.batchValidate.skip.alreadyMine": {
        description:
          "One clause inside {reasons}: cells this same reader had already signed "
          + "off, so the batch left them alone. A fragment, not a sentence.",
        placeholders: {
          count: "How many cells this reader had already validated. Selects the plural form.",
        },
      },
      "editor.batchValidate.skip.ownEdit": {
        description:
          "One clause inside {reasons}: cells whose latest change this reader "
          + "made, on a project that does not let people validate their own "
          + "work, so someone else has to. A fragment, not a sentence.",
        placeholders: {
          count: "How many cells carried this reader's own latest change. Selects the plural form.",
        },
      },
      "editor.batchValidate.skip.outOfScope": {
        description:
          "One clause inside {reasons}: cells outside the files or target "
          + "languages this member is assigned to. A fragment, not a sentence.",
        placeholders: {
          count: "How many cells were out of this member's assignment. Selects the plural form.",
        },
      },
      "editor.batchValidate.skip.notCommitted": {
        description:
          "One clause inside {reasons}: cells whose translation has not been "
          + "saved yet, so there is no committed version to sign off. A "
          + "fragment, not a sentence.",
        placeholders: {
          count: "How many cells had no saved translation. Selects the plural form.",
        },
      },
      "editor.batchValidate.skip.cappedOut": {
        description:
          "One clause inside {reasons}: eligible cells the project's per-run "
          + "batch limit held back. These are NOT rejected — running the action "
          + "again picks them up — so avoid wording that sounds like a refusal. "
          + "A fragment, not a sentence.",
        placeholders: {
          count: "How many eligible cells the batch limit deferred. Selects the plural form.",
        },
      },
      "editor.batchValidate.skip.flagged": {
        description:
          "One clause inside {reasons}: cells a check or a terminology/style "
          + "rule has flagged, which a file-wide validation leaves out unless "
          + "the reader ticks the include box. NOT a refusal — their sign-off "
          + "would overrule the flag. A fragment, not a sentence.",
        placeholders: {
          count: "How many cells carry an open check flag. Selects the plural form.",
        },
      },
      "editor.batchValidate.progress": {
        description:
          "Toast shown WHILE a file-wide validation runs, updated as each batch "
          + "is saved. The run finishes on its own — this must not read as a "
          + "prompt to click again.",
        placeholders: {
          done: "How many cells have been signed off so far.",
          total: "How many cells the run will sign off in all.",
        },
        maxLength: 80,
      },
      "editor.batchValidate.audioProgress": {
        description:
          "Toast shown WHILE a file-wide recording validation runs. Same rule as "
          + "the text progress toast: it reports progress and does not ask for another click.",
        placeholders: {
          done: "How many recordings have been signed off so far.",
          total: "How many recordings the run will sign off in all.",
        },
        maxLength: 90,
      },
      "editor.batchValidate.audioDone": {
        description: "Toast when a file-wide recording validation finishes and every take was signed off.",
        placeholders: {
          count: "How many recordings were signed off. Selects the plural form.",
        },
        maxLength: 60,
      },
      "editor.batchValidate.nothingEligibleTitle": {
        description:
          "Toast title when a bulk validation ran and signed off no cells at "
          + "all. Neutral, not an error: the usual cause is that every "
          + "candidate was already validated by this reader. The reasons "
          + "follow on the next line.",
      },
      "editor.batchValidate.nothingEligibleNoReason": {
        description:
          "Second line under that title in the rare case where no specific "
          + "reason applies to any cell.",
      },
      "editor.batchValidate.noCandidates": {
        description:
          "Toast when the bulk validation had nothing to look at — an empty "
          + "selection, or a file whose cells have not loaded.",
      },
      "editor.batchValidate.noPermission": {
        description:
          "Toast when the reader's project role is below the validation floor. "
          + "The server is authoritative; this is the client saying so first "
          + "rather than sending a request it knows will be refused.",
      },
      "editor.batchValidate.notNamedValidator": {
        description:
          "Toast, disabled-button tooltip and confirmation text when the project "
          + "keeps a list of named people who may validate text and this user is "
          + "not on it. Their role is not the reason, so the sentence must not "
          + "mention roles.",
      },
      "editor.batchValidate.noTarget": {
        description:
          "Toast when the bulk validation was invoked with no project or file "
          + "open to act on.",
      },
      "editor.batchValidate.failedTitle": {
        description:
          "Toast title when the batch threw part-way through. An error, unlike "
          + "nothingEligibleTitle.",
      },
      "editor.batchValidate.failedBody": {
        description:
          "Second line under that error. It says the batch may be PARTIAL "
          + "because it can be — some cells are already queued when a later one "
          + "throws — and a reader who retries blindly should know that first.",
      },
      // The one survivor of the removed attach-video dialog (stage 6I); the
      // file pickers in the import panels are what use it now.
      "editor.video.chooseFile": {
        description:
          "Button under the drop zone that opens the operating system's file " +
          "picker. Imperative.",
        maxLength: 18,
      },
      "editor.timeline.title": {
        description:
          "Label at the left of the timeline toolbar, naming the strip below it: the " +
          "time-ordered view of a file's audio/video clips. A noun.",
        maxLength: 16,
      },
      "editor.timeline.followPlayhead": {
        description:
          "Tooltip and screen-reader name of the toggle that keeps the timeline " +
          "scrolled to the moving playback marker. When on, the view chases " +
          "playback; when off the user scrolls freely. 'Playhead' is the audio/video " +
          "term for the current-position marker.",
      },
      "editor.timeline.videoPaneErrorLink": {
        description:
          "Reason on the Film panel's error card when a film linked by its web address won't " +
          "play. Replaces the raw address the card used to print.",
        placeholders: { host: "The web site the film is on, e.g. 'cdn.example.com'. Never translate it." },
      },
      "editor.timeline.audioCuesImporting": {
        description: "Toast while an audio VTT's cues (timed lines of speech) are being imported.",
        placeholders: { count: "How many cues the file has." },
      },
      "editor.timeline.audioCuesPairingProgress": {
        description: "Toast while the imported cues are paired with the lines of the open file.",
        placeholders: { percent: "How much of the pairing is done, a whole number from 0 to 100." },
      },
      "editor.timeline.audioCuesImported": {
        description:
          "First sentence of the toast when an audio VTT import finishes. A second sentence " +
          "(editor.timeline.audioCuesFoundLines) may follow it.",
        placeholders: { count: "How many cues were imported." },
      },
      "editor.timeline.audioCuesFoundLines": {
        description:
          "Second sentence of the finished import's toast: how many of the imported cues " +
          "were paired with a line of the open file. 'them' is the cues of the first sentence.",
        placeholders: { count: "How many cues were paired with at least one line." },
      },
      "editor.timeline.audioCuesImportFailedReason": {
        description: "Toast when an audio VTT import fails, followed by the reason.",
        placeholders: { reason: "The reason it failed, already worded. Never translate it." },
      },
      "editor.timeline.audioCuesRemoveFailedReason": {
        description: "Toast when removing the Source cues fails, followed by the reason.",
        placeholders: { reason: "The reason it failed, already worded. Never translate it." },
      },
      "editor.timeline.importTooLarge": {
        description:
          "Error in the Source cues, Subtitles and Characters dialogs when the picked file is " +
          "over the import size limit.",
        placeholders: {
          fileName: "The picked file's name, e.g. 'episode-101.vtt'. Never translate it.",
          limit: "The size limit, already formatted, e.g. '95.0 MB'. Never translate it.",
        },
      },
      "editor.timeline.linkVideoImported": {
        description:
          "In the Change film dialog of a file whose film was imported with it (a video uploaded through Import), above the address field. Names the film; the field is for a link to use instead.",
        placeholders: {
          name: "The file's name, which is the imported film's name. Do not translate.",
        },
      },
      "editor.timeline.linkVideoImportedClear": {
        description:
          "Under the address field of the Change film dialog, for an imported film: what the Clear film button does. 'Source audio' is the name of a timeline row.",
      },
      "editor.timeline.changeVideo": {
        description:
          "The same toolbar button when a video is already attached; it replaces the " +
          "current one. Imperative.",
        maxLength: 18,
      },
      "editor.timeline.coreVideoPrompt": {
        description:
          "Message in the browser's own prompt box that asks for the timeline's " +
          "master video URL. The parenthetical tells the user how to unlink: submit " +
          "an empty value. Plain text — no formatting is possible here.",
      },
      "editor.timeline.zoomIn": {
        description:
          "Screen-reader name of the + button that stretches the timeline so each " +
          "second takes more width. Icon-only, so this is its only name.",
      },
      "editor.timeline.zoomOut": {
        description:
          "Screen-reader name of the − button that compresses the timeline so more " +
          "time fits on screen. Icon-only.",
      },
      "editor.timeline.laneSubtitle": {
        description:
          "Name of the timeline's first track, holding the on-screen text cues. " +
          "Sits in a 128px-wide label column, so it must be short.",
        maxLength: 14,
      },
      "editor.timeline.laneSubtitleSub": {
        description:
          "10px sub-label under the Subtitle track name, saying what the track is " +
          "for: text meant to be read. The middle dot separates the medium from the " +
          "activity — keep the two-word shape.",
        maxLength: 20,
      },
      "editor.timeline.laneSourceAudio": {
        description:
          "Name of the timeline's second track, holding the ORIGINAL recording the " +
          "team is translating from — not their own takes, which have their own " +
          "track. Sits in a 128px-wide label column.",
        maxLength: 16,
      },
      "editor.timeline.laneSourceAudioSub": {
        description:
          "10px sub-label under the Source audio track name, saying what is on it: " +
          "the speech of the original recording.",
        maxLength: 22,
      },
      "editor.timeline.laneTargetAudio": {
        description:
          "Name of the timeline's third track, holding the translated audio — both " +
          "recorded takes and text-to-speech voices. Pairs with " +
          "editor.timeline.laneSourceAudio; 'target' is the translation side, the " +
          "same sense as the Target column in the editor. 128px label column.",
        maxLength: 16,
      },
      "editor.timeline.referenceLaneSub": {
        description:
          "10px sub-label under that read-only row: which file its lines come from, and that it is " +
          "only for reference (it cannot be edited here).",
        placeholders: { file: "The other file's name, e.g. '207 · Subtitles'." },
        maxLength: 40,
      },
      "editor.timeline.lineUpWith": {
        description:
          "Item in the timeline's Check menu on a file joined to another by a reference: opens the list of " +
          "pairings between the lines of this file and the lines of the other file, to review " +
          "them. 'Link' is the name of that tool elsewhere in the app (Sam, Dec 11: was 'Line up').",
        placeholders: { file: "The other file's name, e.g. '207 · Subtitles'." },
      },
      "editor.timeline.cueLinkTitleFiles": {
        description:
          "Heading of the Pairings drawer when it pairs two files: the open file's lines with the lines of " +
          "the reference file it is lined up with. The arrow points from the reference to the open file. " +
          "Same 'Pairings' as editor.timeline.cueLinkTitle.",
        placeholders: { open: "The open file's name.", reference: "The reference file's name." },
      },
      "editor.references.title": {
        description:
          "Name of a panel in the media view (a tab beside Lines and Station, and a row in the Panels menu): " +
          "the other files of the project this file shows beside its own lines, and the files that show it.",
        maxLength: 20,
      },
      "editor.references.statusReading": {
        description: "Small status beside the other file's name in the References panel while its lines are being read.",
        maxLength: 20,
      },
      "editor.references.statusUpdated": {
        description:
          "Small green status beside the other file's name in the References panel: its lines were last brought " +
          "up to date at this time of day. They update by themselves when that file changes; 'Refresh' does it by hand.",
        placeholders: { time: "A time of day, e.g. '14:02'." },
        maxLength: 24,
      },
      "editor.references.statusError": {
        description:
          "Small amber status beside the other file's name in the References panel: its lines could not be read " +
          "(usually offline). The Refresh button beside it tries again.",
        maxLength: 24,
      },
      "editor.references.statusRefreshFailed": {
        description:
          "Small amber status beside the other file's name in the References panel: bringing its lines up to date " +
          "failed (usually offline), so what is shown is still from this time.",
        placeholders: { time: "A time of day, e.g. '14:02', or a date and time when not today." },
        maxLength: 40,
      },
      "editor.references.refresh": {
        description: "Tooltip and screen-reader name of the small refresh button that brings the other file's lines up to date by hand (they also update by themselves while online).",
        maxLength: 24,
      },
      "editor.references.check": { description: "Small button on a reference's card in the References panel. It opens a menu of checks between the open file and that referenced file: Line up (how their lines are paired) and Check characters." },
      "editor.references.lineUp": {
        description:
          "Button on each reference card in the References panel: pairs this file's lines with that file's " +
          "lines by time and opens the Pairings list. On the one lined up, how many pairings are worth a look sits beside it.",
        maxLength: 20,
      },
      "editor.references.empty": {
        description: "The References panel of a file that shows no other file's lines.",
        maxLength: 40,
      },
      "editor.references.addedHint": {
        description:
          "Under the name of a file a person added as a reference, in the References panel: its lines appear " +
          "read-only as their own row on this file's timeline, only while the timeline's timing is set to " +
          "'Follows source' (the timing menu's own words).",
      },
      "editor.references.add": {
        description:
          "Button in the References panel. Opens a menu of the project's other files; choosing one shows its " +
          "lines read-only as a row on this file's timeline, for everyone on the project.",
        maxLength: 30,
      },
      "editor.references.addNone": {
        description: "The only (greyed) entry of the 'Add a reference' menu when every other file is already shown, or there is none.",
        maxLength: 40,
      },
      "editor.references.remove": {
        description: "Tooltip of the small × on a reference's card in the References panel: stop showing that file here.",
        maxLength: 20,
      },
      "editor.references.removeNamed": {
        description: "Screen-reader name of the same × button.",
        placeholders: { file: "The referenced file's name, e.g. '207 · Subtitles'." },
      },
      "editor.references.removeConfirmTitle": {
        description: "Title of the confirmation asked before a reference is removed from the open file (the × on its card in the References panel).",
        placeholders: { file: "The reference file's name (user content)." },
      },
      "editor.references.removeConfirmBody": {
        description:
          "Body of that confirmation: the reference's read-only row leaves the open file's timeline; the line " +
          "pairings between the two files are not deleted and return if the file is added again; lines whose text " +
          "was pulled from it keep that text. Buttons: Remove (editor.references.remove) and Cancel.",
      },
      "editor.references.referredByHeading": {
        description: "Small heading in the References panel above the names of the files that show this file as a reference.",
        maxLength: 30,
      },
      "editor.references.laneSub": {
        description:
          "10px sub-label under a read-only timeline row showing a referenced file's lines. The row's own name is " +
          "that file's name.",
        maxLength: 24,
      },
      "editor.references.writeFailed": {
        description: "Error toast: adding or removing a reference was not saved (usually offline, or no permission).",
      },
      "editor.references.addStep": {
        description: "Undo history entry: a reference was added in the References panel.",
        maxLength: 40,
      },
      "editor.references.removeStep": {
        description: "Undo history entry: a reference was removed in the References panel.",
        maxLength: 40,
      },
      "editor.references.timebaseCorrected": {
        description:
          "Toast title after linking a file with a reference file: this file's line times ran at a slightly " +
          "different speed and were corrected to line up with that reference. No frame-rate words (Sam, Aug 21). " +
          "{fileName} is the reference file's name.",
        maxLength: 80,
        placeholders: {
          fileName: "The reference file's name, as the file list shows it.",
        },
      },
      "editor.references.timebaseRanFast": {
        description:
          "Toast body under editor.references.timebaseCorrected: the file's line times ran a little fast, so " +
          "without the correction its last lines would have come this many seconds too early. Undo (the app's " +
          "undo) restores the old times. Say nothing about frame rates.",
        placeholders: {
          seconds: "How far off the last lines would have been, in seconds, with one decimal, such as 0.9.",
        },
      },
      "editor.references.timebaseRanSlow": {
        description:
          "Toast body under editor.references.timebaseCorrected: the file's line times ran a little slow, so " +
          "without the correction its last lines would have come this many seconds too late. Undo (the app's " +
          "undo) restores the old times. Say nothing about frame rates.",
        placeholders: {
          seconds: "How far off the last lines would have been, in seconds, with one decimal, such as 0.9.",
        },
      },
      "editor.references.changedSincePull": {
        description:
          "Plain note on a reference's card in the References panel: this many lines of the open file were pulled " +
          "from the reference file, and the reference's text for them has changed since. A 'Pull again' button follows.",
        placeholders: { count: "How many lines.", file: "The reference file's name (user content)." },
      },
      "editor.references.notPaired": {
        description:
          "Plain note on a reference's card in the References panel: this many lines could be paired with the " +
          "reference's lines but have no pair now (the reference gained or lost lines). A 'Re-pair' button follows.",
        placeholders: { count: "How many lines." },
      },
      "editor.references.repair": {
        description: "Small button after editor.references.notPaired: pair those lines now. Same verb as 'Re-pair everything'.",
        maxLength: 20,
      },
      "editor.references.pullAgainDone": {
        description: "Toast after 'Pull again' on a reference's card refilled lines with the reference's new text.",
        placeholders: { count: "How many lines.", file: "The reference file's name (user content)." },
      },
      "editor.history.stepTimebase": {
        description:
          "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): every line's " +
          "time in a file was corrected to the speed of its reference file. A short verb phrase.",
        maxLength: 40,
      },
      "editor.timeline.laneTargetAudioSub": {
        description:
          "10px sub-label under the Target audio track name, naming the two things " +
          "that land on it: recorded takes and generated (synthesized) voices. The " +
          "middle dot separates the two — keep the two-word shape.",
        maxLength: 22,
      },
      "editor.timeline.sourcesMenu": {
        description:
          "The timeline's Sources menu: its heading inside the menu, and also the hover text and " +
          "screen-reader name of the icon-only top-bar button that opens it. The menu holds the " +
          "linked film first, then the file's other sources (cues, subtitles, character " +
          "sheets). One word, the same in all three places.",
        maxLength: 24,
      },
      "editor.timeline.checkMenuAria": {
        description:
          "Accessible name of the timeline's Check menu button, whose visible label " +
          "is just 'Check'. Names what the menu opens: the reviews of how the " +
          "file's lines are paired with another file's lines, and of where the two " +
          "character sheets disagree.",
      },
      "editor.timeline.muteNamed": {
        description:
          "Accessible name of a track's speaker button, for a track whose button " +
          "silences something the per-track names cannot describe — on a subtitle " +
          "file the source row's cues sit over the film's own soundtrack. Verb " +
          "plus the thing that goes quiet.",
        placeholders: {
          name: "What goes quiet, already translated — e.g. \"the film's own sound\".",
        },
      },
      "editor.timeline.unmuteNamed": {
        description:
          "The opposite of editor.timeline.muteNamed: accessible name of the same " +
          "speaker button while that track is silent, so pressing it brings the " +
          "sound back.",
        placeholders: {
          name: "What would become audible again, already translated.",
        },
      },
      "editor.timeline.namedAudible": {
        description:
          "Hover tooltip on that same speaker button while the track is audible. " +
          "States the current state and what a click does, separated by a dash.",
        placeholders: {
          name: "What is currently audible, already translated.",
        },
      },
      "editor.timeline.namedMuted": {
        description:
          "Hover tooltip on that same speaker button while the track is silent. " +
          "Mirrors editor.timeline.namedAudible in the opposite state.",
        placeholders: {
          name: "What is currently silent, already translated.",
        },
      },
      "editor.timeline.muteSourceAudio": {
        description:
          "Accessible name of the speaker button on the Source audio track while that " +
          "track is audible: pressing it silences the original recording during " +
          "playback. Never visible.",
      },
      "editor.timeline.unmuteSourceAudio": {
        description:
          "Accessible name of the same speaker button while the Source audio track is " +
          "already silenced: pressing it brings the original recording back. Never " +
          "visible.",
      },
      "editor.timeline.sourceAudioAudible": {
        description:
          "Hover title of that speaker button while the Source audio track is " +
          "audible. Two halves: the track's current state, then what clicking does. " +
          "Keep both.",
      },
      "editor.timeline.sourceAudioMuted": {
        description:
          "Hover title of that speaker button while the Source audio track is " +
          "silenced: current state, then what clicking does.",
      },
      "editor.timeline.muteTargetAudio": {
        description:
          "Accessible name of the speaker button on the Target audio track while it " +
          "is audible: pressing it silences the translated audio during playback. " +
          "Never visible.",
      },
      "editor.timeline.unmuteTargetAudio": {
        description:
          "Accessible name of the same button while the Target audio track is already " +
          "silenced: pressing it brings the translated audio back. Never visible.",
      },
      "editor.timeline.targetAudioAudible": {
        description:
          "Hover title of that speaker button while the Target audio track is " +
          "audible: current state, then what clicking does.",
      },
      "editor.timeline.targetAudioMuted": {
        description:
          "Hover title of that speaker button while the Target audio track is " +
          "silenced: current state, then what clicking does.",
      },
      "editor.timeline.timingModeDubbing": {
        description:
          "Name of one of the two timing choices, shown in the timeline's Timing dropdown " +
          "and after 'Timing:'. The file's lines keep the times the SOURCE gives them (the " +
          "film, the original recording or the cue file), so the translation is fitted to " +
          "the original. 'Follows' = takes its timing from.",
        maxLength: 24,
      },
      "editor.timeline.timingModeDubbingHint": {
        description:
          "One-line description under 'Follows source' in the Timing dropdown: every line " +
          "stays where the source puts it, and the silences between lines stay too.",
      },
      "editor.timeline.timingModeDubbingHintLocked": {
        description:
          "The same sentence as editor.timeline.timingModeDubbingHint plus the note " +
          "that the choice is read-only for this user, shown when their role is below " +
          "project lead so the control renders as plain text. Kept as one key so the " +
          "two sentences can be ordered naturally in the target language.",
      },
      "editor.timeline.timingModeFree": {
        description:
          "Name of the other timing choice in the same dropdown: the lines take their " +
          "timing from the RECORDINGS (the translation's own audio) and play back to back, " +
          "instead of keeping the source's times. Use the same word for 'Follows' as in " +
          "editor.timeline.timingModeDubbing.",
        maxLength: 24,
      },
      "editor.timeline.timingModeFreeHint": {
        description:
          "One-line description under 'Follows recordings' in the Timing dropdown. 'Back to " +
          "back' means each line starts where the previous one ends; each line lasts exactly " +
          "as long as its recording (the source is cut where the line ends).",
      },
      "editor.timeline.timingModeFreeHintLocked": {
        description:
          "The same sentence as editor.timeline.timingModeFreeHint plus the note that " +
          "only a project lead or above can change it, shown when this user's role is " +
          "below that floor. One key so the two sentences can be ordered naturally.",
      },
      "editor.timeline.timingTip": {
        description:
          "Hover text of the Timing control in the media view's top bar, which shows only the current " +
          "choice ('Follows source' / 'Follows recordings') with no label of its own.",
        maxLength: 20,
      },
      "editor.timeline.timingMenuAria": {
        description:
          "Accessible name of the Timing dropdown's button. {mode} is the current choice " +
          "(editor.timeline.timingModeDubbing or editor.timeline.timingModeFree).",
        placeholders: { mode: "The file's current timing choice, e.g. 'Follows source'." },
      },
      "editor.timeline.timingInfoAria": {
        description: "Accessible name of the small (i) button beside the Timing dropdown.",
      },
      "editor.timeline.timingInfo": {
        description:
          "Tooltip of that (i): the longer explanation of the two timing choices, for " +
          "someone who can change it. Use the same names as the dropdown.",
      },
      "editor.timeline.timingInfoReadOnly": {
        description:
          "The same (i) tooltip for someone below project lead, who sees the timing as " +
          "plain text: the two choices in brief, then who can change it.",
      },
      "editor.timeline.standInInfoAria": {
        description:
          "Accessible name of an (i) button on the timeline, shown when some lines have no " +
          "times of their own and are drawn with a dashed outline.",
      },
      "editor.timeline.standInInfo": {
        description:
          "Tooltip of that (i): why a line with no times and no recording still takes room " +
          "on the timeline (a stand-in length from its text) and why it shows no time.",
      },
      "editor.timeline.lineMarkerNoRoom": {
        description:
          "Tooltip and screen-reader name of a small dashed marker on the timeline, between two " +
          "recordings. It marks a line nobody has recorded yet whose room on the timeline was " +
          "closed to nothing, by dragging the next recording earlier against it. Says which line, " +
          "that it has no recording, and how to give it room again. Plain sentences.",
        placeholders: { line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'." },
      },
      "editor.timeline.lineMarkerNarrowRoom": {
        description:
          "The same marker's tooltip when the line still has a little room, too narrow to draw " +
          "as a box. Says how many seconds of room it has.",
        placeholders: {
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          seconds: "The room in seconds, to one decimal, e.g. '0.2'. 's' after it is the unit, seconds.",
        },
      },
      "editor.timeline.lineMarkerOverlapped": {
        description:
          "Tooltip and screen-reader name of the small dashed marker on the timeline for a line that has a recording but was brought back with no room of its own, so the next recording plays over it. Says which line, why, and how to give it room. Plain sentences.",
        placeholders: {
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
        },
      },
      "editor.timeline.takeOfLine": {
        description:
          "Tooltip of a recording (a 'take') on the timeline: the take's name, then the line it belongs to, so a take too narrow to show its name, or one sitting under another line's box, can be told apart. A short label, not a sentence.",
        placeholders: {
          take: "The take's name, e.g. 'Take 3', or a part of a cut take, e.g. 'Take 3 (2 of 3)'.",
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
        },
      },
      "editor.showLine.title": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: its title, naming the line. Imperative.",
        placeholders: {
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
        },
      },
      "editor.showLine.titleNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: its title, for a line known only by its number. Imperative.",
        placeholders: {
          number: "The line's number in the text table, e.g. '3'.",
        },
      },
      "editor.showLine.closedUp": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the sentence under the title when the file follows its recordings: the lines after the hidden one moved up to fill its place.",
      },
      "editor.showLine.across": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the sentence under the title when the file follows its source: this other line now covers part of the hidden line's time.",
        placeholders: {
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
        },
      },
      "editor.showLine.acrossMany": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same sentence when several lines cover its time.",
      },
      "editor.showLine.makeRoom": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the choice that moves the later lines to give it its room back. Short; a choice's name.",
        maxLength: 40,
      },
      "editor.showLine.withoutRoom": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the choice that moves nothing: the line comes back with no room of its own. Short; a choice's name.",
        maxLength: 40,
      },
      "editor.showLine.oldTime": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the choice that puts the line back at its own time and trims the line that was moved over it. Short; a choice's name.",
        maxLength: 40,
      },
      "editor.showLine.fit": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the choice that leaves the other line alone and fits this one into the time still free. Short; a choice's name.",
        maxLength: 40,
      },
      "editor.showLine.confirm": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the button that brings the line back with the chosen choice. Short verb phrase.",
        maxLength: 20,
      },
      "editor.showCell.forbiddenToast": {
        description:
          "Error toast when bringing a hidden cell back ('Show cell', or Undo or Redo of a hide) was refused because the person may not show or hide cells in this project: the cell stays hidden, and nothing around it was changed. The 'show' counterpart of the toast for a refused hide.",
      },
      "editor.showLine.changed": {
        description:
          "In the window shown when a hidden line is brought back: shown when someone changed the lines around it while the window was open, so what happens was worked out again and is shown anew, as two choices or as one confirmation. Plain sentences.",
      },
      "editor.showLine.infoAria": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: screen-reader name of the (i) beside a choice, which opens a longer explanation of it.",
        maxLength: 40,
      },
      "editor.showLine.movesOneLater": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what a choice does: this one line moves later by this much.",
        placeholders: {
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.movesTwoLater": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what a choice does: these two lines move later by this much.",
        placeholders: {
          first: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          last: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.movesTwoLaterNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, for two lines known by their numbers.",
        placeholders: {
          first: "The line's number in the text table, e.g. '3'.",
          last: "The line's number in the text table, e.g. '3'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.movesManyLater": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what a choice does: every line from the first to the last named moves later by this much.",
        placeholders: {
          first: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          last: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.movesManyLaterNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, for lines known by their numbers.",
        placeholders: {
          first: "The line's number in the text table, e.g. '3'.",
          last: "The line's number in the text table, e.g. '3'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.movesOneEarlier": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what a choice does: this one line moves earlier by this much.",
        placeholders: {
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.movesTwoEarlier": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what a choice does: these two lines move earlier by this much.",
        placeholders: {
          first: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          last: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.movesTwoEarlierNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, for two lines known by their numbers.",
        placeholders: {
          first: "The line's number in the text table, e.g. '3'.",
          last: "The line's number in the text table, e.g. '3'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.movesManyEarlier": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what a choice does: every line from the first to the last named moves earlier by this much.",
        placeholders: {
          first: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          last: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.movesManyEarlierNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, for lines known by their numbers.",
        placeholders: {
          first: "The line's number in the text table, e.g. '3'.",
          last: "The line's number in the text table, e.g. '3'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.over": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what bringing it back without room does: nothing moves, and its recording plays over the next line's recording.",
        placeholders: {
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
        },
      },
      "editor.showLine.overNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, for a next line known by its number.",
        placeholders: {
          number: "The line's number in the text table, e.g. '3'.",
        },
      },
      "editor.showLine.marker": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what bringing it back without room does to a line with no recording: nothing moves, and it shows as a small marker between its neighbours.",
      },
      "editor.showLine.narrows": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what bringing it back without room does when the next line has no recording: the next line has this much less room.",
        placeholders: {
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.trimsEnd": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what giving it its old time back does: the first line named, which now runs into the returning line's time, is shortened to end where the returning line starts. Both lines are named, so no 'it' can be misread.",
        placeholders: {
          line: "The name of the line that is shortened: its reference ('Genesis 1:2'), its label, or 'Line 12'. It starts the sentence.",
          returning: "The name of the line being brought back (the one in the title): its reference ('Genesis 1:3') or its label.",
        },
      },
      "editor.showLine.trimsEndNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, when the line being brought back is known by its number.",
        placeholders: {
          line: "The name of the line that is shortened: its reference ('Genesis 1:2'), its label, or 'Line 12'. It starts the sentence.",
          number: "The number, in the text table, of the line being brought back (the one in the title), e.g. '3'.",
        },
      },
      "editor.showLine.trimsStart": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, for a line after it: the first line named is shortened to start where the returning line ends. Both lines are named, so no 'it' can be misread.",
        placeholders: {
          line: "The name of the line that is shortened: its reference ('Genesis 1:4'), its label, or 'Line 12'. It starts the sentence.",
          returning: "The name of the line being brought back (the one in the title): its reference ('Genesis 1:3') or its label.",
        },
      },
      "editor.showLine.trimsStartNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, when the line being brought back is known by its number.",
        placeholders: {
          line: "The name of the line that is shortened: its reference ('Genesis 1:4'), its label, or 'Line 12'. It starts the sentence.",
          number: "The number, in the text table, of the line being brought back (the one in the title), e.g. '3'.",
        },
      },
      "editor.showLine.trimsBoth": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, when several lines are shortened.",
      },
      "editor.showLine.shorter": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: what fitting it into the space left does: it comes back shorter than it was.",
        placeholders: {
          seconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
          oldSeconds: "Seconds, to one decimal, e.g. '4.0'. 's' after it is the unit, seconds.",
        },
      },
      "editor.showLine.shorterTakeOver": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: said after 'It comes back shorter…' when the line's recording keeps its length and so plays on over the next line's recording for this long.",
        placeholders: {
          seconds: "Seconds, to one decimal, e.g. '0.5'. 's' after it is the unit, seconds.",
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
        },
      },
      "editor.showLine.shorterTakeOverNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, for a next line known by its number.",
        placeholders: {
          seconds: "Seconds, to one decimal, e.g. '0.5'. 's' after it is the unit, seconds.",
          number: "The line's number in the text table, e.g. '3'.",
        },
      },
      "editor.showLine.comesBackOver": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the only sentence, when nothing can make room: it comes back over this line, overlapping it.",
        placeholders: {
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
        },
      },
      "editor.showLine.comesBackOverNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the same, for a line known by its number.",
        placeholders: {
          number: "The line's number in the text table, e.g. '3'.",
        },
      },
      "editor.showLine.backWithRoom": {
        description:
          "In the confirmation shown when a hidden line is brought back ('Show cell') and there is only one way to do it: how it comes back. It takes its room back on the timeline; the next sentence says which lines move later. 'It' is the line named in the title.",
      },
      "editor.showLine.backAtOwnTime": {
        description:
          "In the confirmation shown when a hidden line is brought back ('Show cell') and there is only one way to do it: how it comes back. It returns at the start and end time it had; the next sentence says which other line is shortened. 'It' is the line named in the title.",
      },
      "editor.showLine.backInSpaceLeft": {
        description:
          "In the confirmation shown when a hidden line is brought back ('Show cell') and there is only one way to do it: how it comes back. Another line now covers part of its old time, so it is placed in the time still free; the next sentence says how much shorter it is. 'It' is the line named in the title.",
      },
      "editor.showLine.movesUnevenTwo": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell'): what a choice does, when these two lines move but not by the same amount (a line nobody has recorded yet is laid out at a reading pace that changes). The whole of what is said about them.",
        placeholders: {
          first: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          last: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
        },
      },
      "editor.showLine.movesUnevenTwoNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell'): the same, for two lines known by their numbers.",
        placeholders: {
          first: "The line's number in the text table, e.g. '3'.",
          last: "The line's number in the text table, e.g. '3'.",
        },
      },
      "editor.showLine.movesUnevenMany": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell'): what a choice does, when every line from the first to the last named moves but not all by the same amount. The whole of what is said about them.",
        placeholders: {
          first: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
          last: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
        },
      },
      "editor.showLine.movesUnevenManyNumbered": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell'): the same, for lines known by their numbers.",
        placeholders: {
          first: "The line's number in the text table, e.g. '3'.",
          last: "The line's number in the text table, e.g. '3'.",
        },
      },
      "editor.showLine.makeRoomInfo": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the longer explanation the (i) opens beside 'Make room for it'. Plain sentences.",
      },
      "editor.showLine.withoutRoomTakeInfo": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the longer explanation beside 'Bring it back without room' for a line with a recording. 'Red' is the colour two overlapping recordings are drawn in. Plain sentences.",
      },
      "editor.showLine.withoutRoomNarrowsInfo": {
        description:
          "In the window shown when a hidden line is brought back: the longer explanation beside 'Bring it back without room' when the line after it has no recording yet, so that line's room is made smaller instead. Plain sentences.",
      },
      "editor.showLine.withoutRoomEmptyInfo": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the longer explanation beside 'Bring it back without room' for a line with no recording yet. Plain sentences.",
      },
      "editor.showLine.oldTimeInfo": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the longer explanation beside 'Give it its old time back'. Plain sentences.",
      },
      "editor.showLine.fitInfo": {
        description:
          "In the window shown when a hidden line is brought back ('Show cell') and something around it has to give: the longer explanation beside 'Fit it into the space that's left'. Plain sentences.",
      },
      "editor.timeline.hiddenLineMarkerAria": {
        description:
          "Screen-reader name of the small marker on the timeline where a hidden line sits, shown only to someone who may hide lines and has turned on 'Show hidden cells'. Clicking it offers 'Show cell'.",
        placeholders: {
          line: "The line's name: its reference ('Genesis 1:3'), its label, or 'Line 12'.",
        },
      },
      "editor.timeline.timingMenuHeading": {
        description:
          "First line of the Timing menu (choices 'Follows source' / 'Follows recordings'), " +
          "above the two choices. Not clickable.",
      },
      "editor.timeline.timingMenuMuteNote": {
        description:
          "Last line of the Timing menu, under the two choices: muting a track on the timeline " +
          "changes only what you hear, never where lines sit.",
      },
      "editor.timeline.timingSourceUnavailable": {
        description:
          "Line under the greyed-out 'Follows source' choice in the Timing menu, on a file whose " +
          "lines have no times and no source recording (e.g. a Bible book with no reading): why " +
          "it can't be picked.",
      },
      "editor.timeline.timingInfoNothingToFollow": {
        description:
          "Tooltip of the (i) beside the Timing control on a file with no times and no source " +
          "recording: it follows its recordings, and unrecorded lines take a stand-in length.",
      },
      "editor.timeline.timingLengthSeconds": {
        description: "A file's length under a minute, e.g. '16.8 s'.",
        placeholders: { seconds: "Seconds with one decimal, e.g. 16.8." },
      },
      "editor.timeline.timingLengthMinutes": {
        description: "A file's length under an hour, e.g. '12 min 4 s'.",
        placeholders: { minutes: "Whole minutes, 1 to 59.", seconds: "Whole seconds left over, 0 to 59." },
      },
      "editor.timeline.timingLengthHours": {
        description: "A file's length of an hour or more, e.g. '1 h 3 min'.",
        placeholders: { hours: "Whole hours.", minutes: "Whole minutes left over, 0 to 59." },
      },
      "editor.timeline.takePieceName": {
        description:
          "The name shown in the thin bar along the top of one piece of a recording on the " +
          "timeline, after the recording was cut into pieces. For example 'Take 2 · 1 of 2' " +
          "for the first of two pieces of Take 2.",
        placeholders: {
          name: "The recording's own name, e.g. 'Take 2'. User data, never translated.",
          n: "Which piece this is, counting from 1.",
          total: "How many pieces the recording was cut into.",
        },
        maxLength: 40,
      },
      "editor.timeline.qualityToggleAria": {
        description:
          "Accessible name of the toolbar toggle that chooses how synthesized voices " +
          "are downloaded for playback — pressed means the larger original-quality " +
          "audio. Never visible.",
      },
      "editor.timeline.skipSilentLines": {
        description:
          "Checkbox item in the timeline's settings menu (the ⋯ button), a playback " +
          "setting that is on by default. A 'line' is one line of the text (a verse, " +
          "a subtitle). 'Nothing to play' means the line has no recording and no " +
          "original audio yet. When it is on, playback jumps over such lines; when " +
          "it is off, playback takes the line's length on the timeline in silence " +
          "before going on to the next line. It does not apply to 'Play selected': " +
          "when the file follows its recordings, that always plays every selected " +
          "line Play would play (except hidden ones), in silence where there is " +
          "nothing to hear.",
      },
      "editor.timeline.snapToggleAria": {
        description:
          "Accessible name of the toolbar toggle for snapping: while it is on, " +
          "dragging a clip's edge jumps to line up exactly with the neighbouring " +
          "clip's edge. Never visible.",
      },
      "editor.timeline.snapOnTooltip": {
        description:
          "Tooltip of the snapping toggle while snapping is on. 'Magnet to' is the " +
          "metaphor for edges pulling together as they get close — use whatever " +
          "phrasing conveys that, not a literal magnet.",
      },
      "editor.timeline.snapOffTooltip": {
        description:
          "Tooltip of the snapping toggle while snapping is off — dragged edges land " +
          "wherever they are dropped. Two words, no sentence.",
        maxLength: 20,
      },
      "editor.timeline.cueBladeOn": {
        description:
          "Chip shown over the timeline while the Blade tool is on (turned on with the B key " +
          "or the scissors button): every click on a take now cuts it in two. Keep it short; " +
          "it sits in a small pill beside the keys that turn it off.",
        maxLength: 48,
      },
      "editor.timeline.cueBladeOffKeys": {
        description:
          "Keys shown in a small key box in the Blade chip: pressing B again or Escape turns " +
          "the Blade off. Translate only 'or'; B and Esc are the key names on the keyboard.",
        maxLength: 16,
      },
      "editor.timeline.cueBladeOff": {
        description: "Shown for a moment in the same chip right after the Blade is turned off.",
        maxLength: 24,
      },
      "editor.timeline.cueSplit": {
        description:
          "Notification after the S key split the selected take (a recording on the timeline) " +
          "into two pieces at the playhead.",
      },
      "editor.timeline.cueUndoHint": {
        description: "Second line of that notification: which keys undo the split.",
        placeholders: {
          keys: "The undo keys as shown on the keyboard: '⌘Z' on a Mac, 'Ctrl+Z' elsewhere.",
        },
      },
      "editor.timeline.bladeToggleAria": {
        description:
          "Screen-reader name of the timeline toolbar's blade toggle. With the blade on, " +
          "clicking a recorded or generated take on the timeline cuts it in two at that " +
          "point; the two pieces stay on the same line. 'Blade' is the editing tool, as " +
          "in audio and video editors — not a knife.",
      },
      "editor.timeline.bladeOnTooltip": {
        description:
          "Tooltip of the blade toggle while it is on. (B) is the keyboard shortcut — keep it " +
          "as the Latin letter B.",
        maxLength: 60,
      },
      "editor.timeline.bladeOffTooltip": {
        description:
          "Tooltip of the blade toggle while it is off. (B) is the toggle's keyboard shortcut " +
          "and S splits the selected take at the playhead without the blade — keep both as the " +
          "Latin letters B and S.",
        maxLength: 60,
      },
      "editor.timeline.takeMenuSplit": {
        description:
          "Item in the menu that opens when you right-click a take on the timeline: cuts the " +
          "take in two at the point you right-clicked. A 'take' is one recording or generated " +
          "voice on a line.",
        maxLength: 30,
      },
      "editor.timeline.takeMenuRegenerate": {
        description:
          "Item in a take's right-click menu: generates a new AI voice for the line at once, " +
          "with the line's cast voice, and makes it the one that plays.",
        maxLength: 30,
      },
      "editor.timeline.changeVoiceStarted": {
        description:
          "Toast shown when the per-line 'Change voice' starts: the line's existing recording " +
          "is being converted into the named character or trained voice. Nothing is spoken afresh from text.",
        placeholders: { name: "The voice's name, e.g. 'Narrator'." },
      },
      "editor.timeline.changeVoiceDone": {
        description: "Toast shown when the per-line 'Change voice' has finished.",
        placeholders: { name: "The voice's name, e.g. 'Narrator'." },
      },
      "editor.timeline.takeMenuSplitAtPlayhead": {
        description:
          "Item in a take's menu when it is opened from the take's ⋯ button rather than by " +
          "right-clicking: cuts the take in two where the playhead (the timeline's position " +
          "line) crosses it. Greyed out when the playhead is not on this take.",
        maxLength: 32,
      },
      "editor.timeline.takeMenuApproveAuto": {
        description:
          "Item in a take's right-click menu when the only validation you have on the take is the one the app " +
          "gave automatically when you recorded it: choosing it makes the validation your own (it does not remove it).",
        maxLength: 60,
      },
      "editor.timeline.takeMenuDeletePiece": {
        description:
          "Item in a take's right-click menu when the take has been cut: deletes only this " +
          "piece, not the other pieces of the same take.",
        maxLength: 30,
      },
      "editor.history.undoAria": {
        description: "Screen-reader name of the timeline toolbar's Undo button (icon only).",
        maxLength: 20,
      },
      "editor.history.redoAria": {
        description: "Screen-reader name of the timeline toolbar's Redo button (icon only).",
        maxLength: 20,
      },
      "editor.history.undoTooltip": {
        description: "Tooltip of the Undo button, naming the step it would take back.",
        placeholders: { step: "The step's name, e.g. 'Cut take' or 'Move take'." },
        maxLength: 50,
      },
      "editor.history.redoTooltip": {
        description: "Tooltip of the Redo button, naming the step it would do again.",
        placeholders: { step: "The step's name, e.g. 'Cut take' or 'Move take'." },
        maxLength: 50,
      },
      "editor.history.nothingToUndo": {
        description: "Tooltip of the Undo button when there is nothing to undo.",
        maxLength: 30,
      },
      "editor.history.nothingToRedo": {
        description: "Tooltip of the Redo button when there is nothing to redo.",
        maxLength: 30,
      },
      "editor.history.stepCut": {
        description:
          "Name of one step in the edit history: a take (a recording or generated voice on a " +
          "line) was cut into two pieces. Shown in the Undo/Redo tooltips and toasts. A short " +
          "verb phrase.",
        maxLength: 30,
      },
      "editor.history.stepCutMany": {
        description:
          "Name of one step in the edit history where several takes were cut at once, at the " +
          "playhead. Short verb phrase, plural.",
        maxLength: 30,
      },
      "editor.history.stepTrim": {
        description:
          "Name of one step in the edit history: the start or end of a take was shortened or " +
          "lengthened by dragging its edge. Short verb phrase.",
        maxLength: 30,
      },
      "editor.history.stepMove": {
        description:
          "Name of one step in the edit history: a take was dragged to a new time. Short verb phrase.",
        maxLength: 30,
      },
      "editor.history.stepLineRoom": {
        description:
          "Name of one step in the edit history: a take was dragged against a line nobody has " +
          "recorded yet, which made that line's room on the timeline smaller or larger. Short " +
          "verb phrase.",
        maxLength: 30,
      },
      "editor.history.undone": {
        description: "Toast after Undo succeeded.",
        placeholders: { step: "The step's name, e.g. 'Cut take'." },
      },
      "editor.history.redone": {
        description: "Toast after Redo succeeded.",
        placeholders: { step: "The step's name, e.g. 'Cut take'." },
      },
      "editor.history.skippedChanged": {
        description:
          "Toast when Undo or Redo was not applied because someone (a collaborator, or the user " +
          "another way) changed the same take after the step was made. Nothing was changed.",
        placeholders: { step: "The step's name, e.g. 'Cut take'." },
      },
      "editor.history.skippedGone": {
        description:
          "Toast when Undo or Redo was not applied because what it would change (a take, a line, " +
          "a track) has been deleted since. Nothing was changed.",
        placeholders: { step: "The step's name, e.g. 'Cut take'." },
      },
      "editor.history.failed": {
        description: "Toast when Undo or Redo could not be saved (for example, a network error).",
        placeholders: { step: "The step's name, e.g. 'Cut take'." },
      },
      "editor.history.nothingToCut": {
        description:
          "Toast after 'Cut takes at the playhead' when no recorded or generated take lies under " +
          "the playhead, or it is too close to a take's edge to cut.",
      },
      "editor.history.stepRemoveRow": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a line (row) was removed from the file. Undo puts it back with its translations, recordings and comments. A short verb phrase.", maxLength: 40 },
      "editor.history.stepAddRow": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a new empty line (row) was added to the file. A short verb phrase.", maxLength: 40 },
      "editor.history.stepRetimeRow": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a line's start or end time was changed on the timeline. A short verb phrase.", maxLength: 40 },
      "editor.history.stepHideRow": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a line was hidden (parked) with 'Hide cell'. The same words as that menu entry. A short verb phrase.", maxLength: 40 },
      "editor.history.stepShowRow": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a hidden line was shown again with 'Show cell'. The same words as that menu entry. A short verb phrase.", maxLength: 40 },
      "editor.dub.pullLinked": {
        description:
          "Action on a line of a dub file (the dubbing workflow: a 'Dub' file is linked from a " +
          "'Subtitles' file of the same episode): copy the translation of the subtitle lines this " +
          "dub line is linked to into this line's empty text. Menu item / button label.",
        maxLength: 40,
      },
      "editor.dub.pullIntoEmpty": {
        description: "File menu item on a dub file: open a window that fills every empty line with its linked subtitles' translation. Ends with an ellipsis because it opens a window.",
        maxLength: 48,
      },
      "editor.dub.pullTitle": {
        description: "Title of the window that fills a file's empty lines from the lines of a reference file they are paired with.",
        placeholders: { name: "The open file's name (user content)." },
      },
      "editor.dub.pullLead": {
        description: "First sentence of the pull window.",
        placeholders: { language: "The target language's name, e.g. 'Arabic'.", file: "The reference file's name (user content)." },
      },
      "editor.dub.pullLeadNoLanguage": {
        description: "First sentence of the pull window, when the language has no name to show.",
        placeholders: { file: "The reference file's name (user content)." },
      },
      "editor.dub.pullFills": { description: "Pull window: follows a bold number, e.g. '612' + ' empty lines will be filled'. No number in the text." },
      "editor.dub.pullKept": { description: "Pull window: follows a bold number of lines that already have their own text and are left unchanged." },
      "editor.dub.pullNoLink": { description: "Pull window: follows a bold number of lines paired with no line of the reference file, left empty." },
      "editor.dub.pullNotTranslated": { description: "Pull window: follows a bold number of lines whose paired reference lines have no translation yet, left empty." },
      "editor.dub.pullUndoNote": { description: "Pull window: note that one Undo reverses the whole fill." },
      "editor.dub.pullGo": { description: "Pull window's confirm button.", placeholders: { count: "How many lines it fills." }, maxLength: 24 },
      "editor.dub.pullNothing": { description: "Pull window when no line would be filled." },
      "editor.dub.pullReading": {
        description: "Pull window while it reads the reference file's lines from the server.",
        placeholders: { file: "The reference file's name (user content)." },
      },
      "editor.dub.pullOffline": {
        description: "Pull window when the reference file could not be read (usually offline).",
        placeholders: { file: "The reference file's name (user content)." },
      },
      "editor.dub.pullNotLinedUp": {
        description: "Pull window when no line is paired with the reference file yet, so nothing can be pulled. A 'Link lines' button follows.",
        placeholders: { file: "The reference file's name (user content)." },
      },
      "editor.dub.pulledMark": {
        description: "Small grey note above a line's text saying its text is exactly what was pulled from a reference file. Lower case, like a caption.",
        placeholders: { name: "The reference file's name (user content)." },
        maxLength: 40,
      },
      "editor.dub.pullStep": { description: "Name of one step in the edit history (Undo/Redo): text was pulled into dub lines from their linked subtitles.", maxLength: 40 },
      "editor.dub.pullDone": {
        description: "Toast after filling dub lines from the subtitle file.",
        placeholders: { count: "How many lines were filled.", name: "The subtitle file's name (user content)." },
      },
      "editor.dub.pullFailed": { description: "Error toast when filling dub lines failed." },
      "editor.fileDelivers.step": {
        description: "Name of one step in the edit history (Undo/Redo): a project lead changed what one file delivers (Text, Audio, or Text and audio), or set it back to its language's choice.",
        maxLength: 40,
      },
      "editor.fileDelivers.failed": { description: "Error toast when changing what a file delivers could not be saved." },
      "editor.dub.lineUpMenu": {
        description: "File menu item on any file: opens a window to pair each of this file's lines with the lines of another file, by time. Ends with an ellipsis because it opens a window.",
      },
      "editor.dub.lineUpTitle": { description: "Title of the window that lines up the open file with another file of the project." },
      "editor.dub.lineUpSameFilm": {
        description: "Line-up window: under a file's name, its number of lines and that it plays the same film as the Dub.",
        placeholders: { count: "Number of lines in the file." },
      },
      "editor.dub.lineUpSameFilmLength": {
        description: "Line-up window: as 'lineUpSameFilm', with the film's length after it, e.g. '42:06'.",
        placeholders: { count: "Number of lines in the file.", length: "The film's length, e.g. 42:06." },
      },
      "editor.dub.lineUpOtherFile": {
        description: "Line-up window: under a file's name when it does not play the same film as the open file: its line count.",
        placeholders: { count: "Number of lines in the file." },
      },
      "editor.dub.lineUpInfo": { description: "Line-up window: one sentence saying what lining up does; an (i) beside it opens more." },
      "editor.dub.lineUpInfoLabel": { description: "Screen-reader label of the (i) in the line-up window." },
      "editor.dub.lineUpInfoMore": {
        description: "Line-up window: the longer explanation the (i) opens: how lines pair, that the other file becomes a reference, and that times move only to correct a file at another frame speed.",
      },
      "editor.dub.lineUpGo": { description: "Line-up window: the button that lines the two files up." },
      "editor.dub.changedMark": {
        description: "Small amber note above a line's text: the reference line it was pulled from has changed since. Followed by ' · ' and the 'Pull again' link. Lower case, like a caption.",
        placeholders: { file: "The reference file's name (user content)." },
      },
      "editor.dub.pullAgain": { description: "Link-styled button after the 'subtitle changed' note: fill the dub line with the subtitle's new text.", maxLength: 20 },
      "editor.dub.pullAgainTitle": {
        description: "Title of the window asking before Pull again replaces a dub line someone edited.",
        placeholders: { line: "The line's number in the editor, e.g. 701." },
      },
      "editor.dub.pullAgainLead": {
        description: "First sentence of the Pull again window: the line holds text the user wrote, and pulling would replace it.",
        placeholders: { line: "The line's number in the editor, e.g. 701." },
      },
      "editor.dub.pullAgainLineChanged": { description: "Toast after Replace in the Pull again window when the dub line's text changed while the window was open (an edit here or by someone else): nothing was written." },
      "editor.dub.pullAgainYours": { description: "Pull again window: label beside the line's current text (the user's own).", maxLength: 14 },
      "editor.dub.pullAgainTheirs": { description: "Pull again window: label beside the paired reference line's current text.", placeholders: { file: "The reference file's name (user content)." } },
      "editor.dub.pullAgainKeep": { description: "Pull again window: button that closes it and leaves the line as it is.", maxLength: 20 },
      "editor.history.stepEditText": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the user edited the translation of a line (one editing session). A short verb phrase.", maxLength: 40 },
      "editor.history.stepValidate": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the user validated one line's TEXT. AQU-2862: 'Validate Text', the twin of stepValidateAudio, because the history lists both kinds. A short verb phrase.", maxLength: 40 },
      "editor.history.stepUnvalidate": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the user took back their own validation of one line's text. A short verb phrase.", maxLength: 40 },
      "editor.history.stepValidateAudio": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the user validated one recording. AQU-2862: 'Validate Audio', the twin of stepValidate. A short verb phrase.", maxLength: 40 },
      "editor.history.stepUnvalidateAudio": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the user took back their own validation of one recording. A short verb phrase.", maxLength: 40 },
      "editor.history.stepChooseTake": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the user chose which take (recording) plays for a line. A short verb phrase.", maxLength: 40 },
      "editor.history.stepDeleteTake": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a take (recording or generated voice) was deleted. A short verb phrase.", maxLength: 40 },
      "editor.history.stepDeleteAudioMany": { description: "Name of one history step: the user deleted the active take (recording or generated voice) from many cells at once. {count} is the number of cells.", placeholders: { count: "A number." } },
      "editor.history.stepRenameTake": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a take (recording) was renamed. A short verb phrase.", maxLength: 40 },
      "editor.history.stepCellLabel": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a cell's label (a short note typed on the line) was set, changed or cleared. A short verb phrase.", maxLength: 40 },
      "editor.history.stepAddTrack": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): an audio track was added to the timeline. A short verb phrase.", maxLength: 40 },
      "editor.history.stepAddFolder": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a folder of timeline tracks was made. A short verb phrase.", maxLength: 40 },
      "editor.history.stepRenameTrack": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a timeline track was renamed. A short verb phrase.", maxLength: 40 },
      "editor.history.stepDeleteTrack": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a timeline track (and its recordings) was deleted. A short verb phrase.", maxLength: 40 },
      "editor.history.stepValidateMany": { description: "Name of one history step: the user validated the text of many lines at once (bulk). {count} is the number of lines.", placeholders: { count: "A number." } },
      "editor.history.stepUnvalidateMany": { description: "Name of one history step: the user took back their own text validation from many lines at once. {count} is the number of lines.", placeholders: { count: "A number." } },
      "editor.history.stepValidateAudioMany": { description: "Name of one history step: the user validated many recordings at once. {count} is the number of recordings.", placeholders: { count: "A number." } },
      "editor.history.stepUnvalidateAudioMany": { description: "Name of one history step: the user took back their own validation from many recordings at once. {count} is the number of recordings.", placeholders: { count: "A number." } },
      "editor.history.stepTrackColour": { description: "Name of one history step: the colour of one or more timeline tracks was changed. {count} is how many tracks.", placeholders: { count: "A number." } },
      "editor.history.stepTrackMadeLayer": { description: "Name of one history step: one or more audio tracks on the timeline were made layers (music, sound effects, ambience), so their recordings no longer decide how long each line lasts. {count} is how many tracks.", placeholders: { count: "A number." } },
      "editor.history.stepTrackSetsLengths": { description: "Name of one history step: one or more audio tracks on the timeline were set back to deciding how long each line lasts (the opposite of making them layers). {count} is how many tracks.", placeholders: { count: "A number." } },
      "editor.history.stepMoveTrack": { description: "Name of one history step: one or more timeline tracks were moved (reordered, or into/out of a folder). {count} is how many tracks.", placeholders: { count: "A number." } },
      "editor.history.stepSettings": { description: "Name of one history step: the user saved project settings. {count} is how many settings changed.", placeholders: { count: "A number." } },
      "editor.history.skippedUnavailable": { description: "Toast when Undo/Redo could not run because this kind of step can no longer be undone (for example, it was made by an older version of the app). Nothing was changed.", placeholders: { step: "The step's name." } },
      "editor.history.blockedElsewhere": { description: "Toast when Undo is waiting because the step was made in another file. The step is kept; it can be undone after opening that file.", placeholders: { file: "The file's name, as the user named it.", step: "The step's name." } },
      "editor.history.blockedElsewhereNoName": { description: "Same as blockedElsewhere, when the file's name is not known.", placeholders: { step: "The step's name." } },
      "editor.history.undonePartly": { description: "Toast after Undo of a step made of several parts (e.g. validating many lines) where some parts were changed by someone since and were left alone.", placeholders: { step: "The step's name.", count: "How many parts were left alone." } },
      "editor.history.redonePartly": { description: "Toast after Redo of a step made of several parts where some parts were changed since and were left alone.", placeholders: { step: "The step's name.", count: "How many parts were left alone." } },
      "editor.history.panelTitle": { description: "Title of the History panel, which lists the user's recent steps they can undo." },
      "editor.history.panelAria": { description: "Accessible name of the button that opens the History panel." },
      "editor.history.undoSection": { description: "Heading over the list of steps that can be undone (newest first)." },
      "editor.history.redoSection": { description: "Heading over the list of steps that were undone and can be redone." },
      "editor.history.skippedSection": { description: "Heading over recent undos/redos that did not happen, each with the reason." },
      "editor.history.empty": { description: "Shown in the History panel when there is nothing to undo yet." },
      "editor.history.emptyAllUndone": { description: "Shown in the History panel's undo list when every step has been undone and some can still be redone (they are listed above it)." },
      "editor.history.notRedone": { description: "In the History panel's \"Not undone\" list, names a REDO that did not happen (an undo shows just the step's name).", placeholders: { step: "The step's name, e.g. 'Hide cell'." } },
      "editor.history.undoThis": { description: "Button on the newest step in the History panel: undo just this step." },
      "editor.history.undoToHere": { description: "Button on an older step in the History panel: undo every step down to and including this one, newest first." },
      "editor.history.reasonChanged": { description: "Why an undo did not happen: a collaborator (or the user, another way) changed the same thing after the step." },
      "editor.history.reasonGone": { description: "Why an undo did not happen: the line, take or track it changed has been deleted since." },
      "editor.history.reasonUnavailable": { description: "Why an undo did not happen: this kind of step can no longer be undone." },
      "editor.history.reasonFailed": { description: "Why an undo did not happen: it could not be saved (for example, a network error)." },
      "editor.history.reasonApproved": { description: "Why an undo did not happen: someone else validated the recording this step made, after it was made. Undoing would throw their validation away.", placeholders: { name: "The username of the person who validated it." } },
      "editor.history.reasonNotAllowed": { description: "Why an undo did not happen: the user may no longer make this change (for example, they lost access to that language)." },
      "editor.history.reasonLinesChanged": { description: "Why undoing 'make lines from a recording' did not happen: someone recorded, translated or edited one of those lines after they were made, so all of them were kept." },
      "editor.history.reasonOtherDevice": { description: "Why an undo in the History panel did not happen: the step changed a project setting that is kept only on one device (such as Audio loading), and this is a different device." },
      "editor.history.blockedOffline": { description: "Toast when Undo or Redo is waiting because the step can only be written with a connection (for example switching a file's timing) and the device is offline. The step is kept; it can be undone or redone once back online.", placeholders: { step: "The step's name." } },
      "editor.history.blockedLanguage": { description: "Toast when Undo is waiting because the step was made in another language that could not be opened from here. The step is kept; it can be undone after opening that language.", placeholders: { language: "The language's name as the language switcher shows it.", step: "The step's name." } },
      "editor.history.movedUndo": { description: "Toast when Undo found that the same person had already undone this step on another computer or browser. Nothing was changed.", placeholders: { step: "The step's name." } },
      "editor.history.movedRedo": { description: "Toast when Redo found that the same person had already redone this step on another computer or browser. Nothing was changed.", placeholders: { step: "The step's name." } },
      "editor.history.skippedApproved": { description: "Toast when Undo was not applied because someone else validated the recording the step made since. Nothing was changed.", placeholders: { step: "The step's name.", name: "The username of the person who validated it." } },
      "editor.history.skippedNotAllowed": { description: "Toast when Undo was not applied because the user may no longer make that change. Nothing was changed.", placeholders: { step: "The step's name." } },
      "editor.history.skippedLinesChanged": { description: "Toast when undoing 'make lines from a recording' was not applied: someone recorded, translated or edited one of those lines after they were made, so every line was kept.", placeholders: { step: "The step's name." } },
      "editor.history.skippedOtherDevice": { description: "Toast when Undo or Redo was not applied because the step changed a project setting kept only on another device (such as Audio loading).", placeholders: { step: "The step's name." } },
      "editor.history.stepPlace": { description: "Second line of a step in the History panel: the file and the language the step was made in.", placeholders: { file: "The file's name.", language: "The language's name as the language switcher shows it." } },
      "editor.history.stepRecordTake": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a new take was recorded on a line. A short verb phrase.", maxLength: 40 },
      "editor.history.stepUploadTake": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): an audio file was uploaded as a line's take. A short verb phrase.", maxLength: 40 },
      "editor.history.stepGenerateVoice": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a voice (text-to-speech take) was generated for a line. A short verb phrase.", maxLength: 40 },
      "editor.history.stepChangeVoice": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a take was converted to another (cloned) voice, which adds the converted take. A short verb phrase.", maxLength: 40 },
      "editor.history.stepEvenOut": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): takes were set to the same loudness ('evened out'), without changing the recordings. {count} is how many takes. Keep the same words as the 'Even out loudness' menu item.", maxLength: 48, placeholders: { count: "A number of takes." } },
      "editor.history.stepClearEvenOut": { description: "Name of one step in the edit history: evening out was taken off takes, so they play at their own volume again. {count} is how many takes.", maxLength: 48, placeholders: { count: "A number of takes." } },
      "editor.history.stepTrackVolume": { description: "Name of one step in the edit history: a timeline track's volume fader was moved. A short verb phrase.", maxLength: 40 },
      "editor.mix.group": { description: "Screen-reader name of the pair of small buttons in a timeline track's header: M (mute) and S (solo, play this track alone)." },
      "editor.mix.muteLetter": { description: "The one letter on a timeline track's mute button (M, as in audio software). Keep it to one letter.", maxLength: 1 },
      "editor.mix.soloLetter": { description: "The one letter on a timeline track's solo button (S, as in audio software: play this track alone). Keep it to one letter.", maxLength: 1 },
      "editor.mix.mute": { description: "Screen-reader name of a timeline track's M button, which silences the track for you.", placeholders: { name: "The track's name." } },
      "editor.mix.solo": { description: "Screen-reader name of a timeline track's S button, which plays only this track (and any other soloed ones) for you.", placeholders: { name: "The track's name." } },
      "editor.mix.muteTitle": { description: "Tooltip on a timeline track's M button.", maxLength: 20 },
      "editor.mix.soloTitle": { description: "Tooltip on a timeline track's S button (play this track alone).", maxLength: 20 },
      "editor.mix.fader": { description: "Screen-reader name of a timeline track's volume slider (and of the field that opens when you double-click it to type a value).", placeholders: { name: "The track's name." } },
      "editor.mix.faderTitle": { description: "Tooltip on a timeline track's small volume slider: drag it, double-click to type a value, Option-click (Alt-click) to put it back to 0 dB." },
      "editor.mix.faderLocked": { description: "Tooltip on a timeline track's volume slider for someone whose role cannot change it." },
      "editor.mix.evenOff": { description: "Tooltip and name of the ≈ button in a timeline track's header, before the track is evened out: opens the 'Even out loudness' window." },
      "editor.mix.evenFull": { description: "Tooltip and name of the lit ≈ button in a timeline track's header: the track's takes are evened out; a click opens the window to change it." },
      "editor.evenOut.menuItem": { description: "Menu item (file menu and track menu) that opens the 'Even out loudness' window, which sets every take to the same loudness.", maxLength: 36 },
      "editor.evenOut.menuItemTracks": { description: "Track menu item with several tracks selected; opens the 'Even out loudness' window on them.", maxLength: 44, placeholders: { count: "How many tracks are selected (2 or more)." } },
      "editor.evenOut.title": { description: "Title of the window that sets every take to the same loudness.", maxLength: 40 },
      "editor.evenOut.description": { description: "The line under the 'Even out loudness' window's title." },
      "editor.evenOut.scope": { description: "Screen-reader name of the choice of which takes to even out (the whole file, one track, or the selected tracks)." },
      "editor.evenOut.wholeFile": { description: "Choice in the 'Even out loudness' window: every take in the file.", maxLength: 32 },
      "editor.evenOut.selectedTracks": { description: "Choice in the 'Even out loudness' window: the tracks selected on the timeline.", maxLength: 32, placeholders: { count: "How many tracks are selected (2 or more)." } },
      "editor.evenOut.trackCount": { description: "Part of the line under a choice in the 'Even out loudness' window: how many tracks it covers.", placeholders: { count: "A number of tracks." } },
      "editor.evenOut.takeCount": { description: "Part of the line under a choice in the 'Even out loudness' window: how many takes it covers.", placeholders: { count: "A number of takes." } },
      "editor.evenOut.targetLead": { description: "In the 'Even out loudness' window, before the loudness in bold ('−16 LUFS'): every take will play at this loudness." },
      "editor.evenOut.targetValue": { description: "A loudness, shown in bold after 'Every take plays at'. LUFS is the loudness unit; keep it as LUFS.", placeholders: { lufs: "A loudness number with a minus sign, like −16." } },
      "editor.evenOut.targetInfoLabel": { description: "Screen-reader name of the (i) beside the loudness in the 'Even out loudness' window; it opens an explanation." },
      "editor.evenOut.targetInfo": { description: "The explanation the (i) opens in the 'Even out loudness' window: what −16 LUFS is, the 12 dB limit, and that a person's own volumes work on top of evening out." },
      "editor.evenOut.clear": { description: "Button in the 'Even out loudness' window: takes evening out off the takes in the chosen scope that have it.", maxLength: 20, placeholders: { count: "How many takes are evened out in that scope." } },
      "editor.evenOut.run": { description: "The main button of the 'Even out loudness' window.", maxLength: 32, placeholders: { count: "How many takes it will even out." } },
      "editor.evenOut.measuring": { description: "Progress text while the 'Even out loudness' window measures each take's loudness.", placeholders: { done: "How many takes are measured so far.", count: "How many takes it will measure." } },
      "editor.evenOut.skipped": { description: "Shown in the 'Even out loudness' window after a run, when some takes could not be measured on this device (too long, a slow network, too little memory).", placeholders: { count: "How many takes were skipped." } },
      "editor.evenOut.waiting": { description: "Shown in the 'Even out loudness' window when another Even out (or a background one) is still running; this one starts after it." },
      "editor.evenOut.notAllowed": { description: "Shown when the person's role does not allow evening out takes." },
      "editor.evenOut.failed": { description: "Error toast when evening out takes failed." },
      "editor.evenOut.doneToast": { description: "Toast after evening out: how many takes now play at the loudness. Followed by an Undo button.", placeholders: { count: "How many takes were evened out.", lufs: "The loudness, like −16." } },
      "editor.evenOut.heldToast": { description: "Second sentence of the toast after evening out, when some takes were too quiet to raise all the way (raising them more would mostly raise hiss, or distort). A plain note, not a warning: the take may need recording again.", placeholders: { count: "How many takes fell short." } },
      "editor.evenOut.shortNote": { description: "A quiet grey note in the 'Even out loudness' window, under the target: some evened takes in the chosen tracks were too quiet for evening out to raise all the way (it raises at most 12 dB, so hiss isn't raised), so they may need recording again. A plain note, not a warning." },
      "editor.evenOut.clearedTake": { description: "Toast after clearing evening out from one take in the Station.", placeholders: { take: "The take's name, like 'Take 2'.", line: "The line's name or number.", volume: "The take's own volume, like −2 dB." } },
      "editor.evenOut.clearedTrack": { description: "Toast after clearing evening out from one track's takes.", placeholders: { track: "The track's name.", count: "How many takes." } },
      "editor.evenOut.clearedTracks": { description: "Toast after clearing evening out from the takes of several selected tracks.", placeholders: { count: "How many takes." } },
      "editor.evenOut.clearedFile": { description: "Toast after clearing evening out from every take in the file.", placeholders: { count: "How many takes." } },
      "editor.evenOut.undo": { description: "The Undo button on an 'Even out loudness' toast.", maxLength: 12 },
      "editor.evenOut.clipEvened": { description: "Tooltip on the small ≈ mark on a timeline clip's name bar: the take is evened out." },
      "editor.station.evened": { description: "In the Station, under the play controls: how much evening out raised or lowered this take.", placeholders: { db: "A signed number of decibels, like +10.2 dB." } },
      "editor.station.tooQuiet": { description: "In the Station, a quiet note under the evening-out line: this take was too quiet for evening out to raise it all the way to the others' loudness, so it may need recording again. A plain note, not a warning." },
      "editor.station.tooQuietWhyLabel": { description: "Accessible name of the (i) button after the Station's 'too quiet' note; it opens the explanation below it." },
      "editor.station.tooQuietWhy": { description: "The explanation the (i) opens under the Station's 'too quiet' note: why evening out stops raising a take (a 12 dB limit so hiss isn't raised, and never to distortion).", placeholders: { db: "How far the take still falls short, like 2.4 dB (no sign)." } },
      "editor.station.notEvened": { description: "In the Station, after evening out was cleared from this take." },
      "editor.station.yourVolume": { description: "In the Station's evening-out line: the take's own volume, which works on top of evening out. Lowercase, after a dot.", placeholders: { db: "A volume like −2 dB or 0 dB." } },
      "editor.station.evenAgain": { description: "Link in the Station's line after clearing: evens this take out again.", maxLength: 24 },
      "editor.station.helpEvenTerm": { description: "Term in the Station's (i) explanation: evening out (setting takes to the same loudness)." },
      "editor.station.helpEven": { description: "The Station's (i) explanation of evening out: it comes before the take's own volume, and Clear removes only it." },
      "editor.history.stepTakeLevel": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a take's volume or its fade in/out was changed in the Station. A short verb phrase.", maxLength: 40 },
      "editor.history.stepTimingFollowsRecordings": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the file's timing was switched to 'Follows recordings' (each line lasts as long as its recording). Use the same words as the timing control's 'Follows recordings'. A short verb phrase.", maxLength: 40 },
      "editor.history.stepTimingFollowsSource": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the file's timing was switched to 'Follows source' (lines keep the times of the original). Use the same words as the timing control's 'Follows source'. A short verb phrase.", maxLength: 40 },
      "editor.history.stepRevertNoise": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): after background noise was removed from a take, the original (uncleaned) recording was chosen to play again. A short verb phrase.", maxLength: 40 },
      "editor.history.stepVoiceTogether": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): several selected lines were given one generated voice, read in one go ('Voice together'). A short verb phrase.", maxLength: 40 },
      "editor.history.stepJoinTake": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a take that was cut into pieces was joined into one new recording, which plays instead of the pieces. A short verb phrase.", maxLength: 40 },
      "editor.history.stepStationVersion": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): an edited recording was saved from the Station as a new version, which adds a take that plays instead of the old one. A short verb phrase.", maxLength: 40 },
      "editor.history.stepStationSaveOver": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): an edited recording was saved from the Station over the take it was made from, which replaces that take. A short verb phrase.", maxLength: 40 },
      "editor.history.stepRemoveNoise": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): background noise was removed from a take, which adds a cleaned take. A short verb phrase.", maxLength: 40 },
      "editor.history.stepLinesFromRecording": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): an audio or video file was split into new lines (rows) of the open file, with their transcripts. A short verb phrase.", maxLength: 40 },
      "editor.history.stepImportRecording": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): an audio or video file was imported as a new file of lines. Undo moves the new file to Recently deleted. A short verb phrase.", maxLength: 40 },
      "editor.history.stepLinkFilm": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a film (video link) was linked to the file, or replaced. A short verb phrase.", maxLength: 40 },
      "editor.history.stepUnlinkFilm": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the file's film (video link) was cleared. A short verb phrase.", maxLength: 40 },
      "editor.history.stepLinkCue": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a line was paired with a line of another file (the file it references). A short verb phrase.", maxLength: 40 },
      "editor.history.stepUnlinkCue": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the pairing between a line and a line of another file was removed. A short verb phrase.", maxLength: 40 },
      "editor.history.stepRepairCues": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): every line was paired with the other file's lines again from scratch ('Re-pair'). A short verb phrase.", maxLength: 40 },
      "editor.history.stepCharacters": { description: "Name of one history step: the character (speaker) of one or more lines was set, changed or cleared. {count} is how many lines.", placeholders: { count: "A number." } },
      "editor.history.stepEditSource": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): the source text of a line was edited (one editing session). A short verb phrase.", maxLength: 40 },
      "editor.history.stepUnknown": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel) when the step was made on another of the person's devices running a newer version of the app, so this version has no name for it.", maxLength: 60 },
      "editor.history.stepChangeSetting": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): one project setting was changed. {setting} is the setting's own name as Project settings shows it, for example 'Who can export'.", placeholders: { setting: "The name of the setting that was changed." }, maxLength: 60 },
      "editor.timeline.filmTrack": {
        description:
          "The name of the row pinned at the top of the media view's timeline whenever a film " +
          "(a linked film) is open: a strip of the film's frames on its own clock. Under it, " +
          "in smaller text, the film's file name.",
      },
      "editor.timeline.filmStripAria": {
        description:
          "Screen-reader name of the film strip on the timeline's Film row. Clicking the strip " +
          "moves the playhead, and the film, to that moment.",
        placeholders: { name: "The film's name, e.g. 'showcase-film.webm'." },
      },
      "editor.timeline.filmHeld": {
        description:
          "Small white mark over a film imported as a file, on the timeline's Film row, while " +
          "the file follows its recordings: this line's recording runs longer than the line's " +
          "own stretch of film, so the film's last frame is held still for this long. Lower case.",
        placeholders: { sec: "Seconds, with one decimal, e.g. '1.7'." },
        maxLength: 18,
      },
      "editor.timeline.filmFolderPictureSub": {
        description:
          "Small grey second line under 'Film' in the timeline's left column, for a film imported " +
          "as a file. The film sits in a folder named after the file, beside its 'Source audio' " +
          "row ('original speech'), and this row is only its picture. Lower case, one or two words.",
        maxLength: 24,
      },
      "editor.timeline.filmFolderCuesSub": {
        description:
          "Small grey second line under 'Source cues' in the timeline's left column, inside the " +
          "folder of a film imported as a file. The row shows the lines heard in the film, from " +
          "its audio cue file (a transcript of the film's own speech). Lower case, one or two words.",
        maxLength: 24,
      },
      "editor.timeline.filmCut": {
        description:
          "Small white mark at the right edge of a piece of a film imported as a file, on the " +
          "timeline's Film row, while the file follows its recordings: this line's recording " +
          "is shorter than the line's own stretch of film, so this much of the stretch is cut " +
          "away (as its original sound is). Lower case.",
        placeholders: { sec: "Seconds, with one decimal, e.g. '0.4'." },
        maxLength: 18,
      },
      "editor.timeline.bluetoothPill": {
        description:
          "Small amber pill beside the timeline's heading, shown only while the " +
          "audio output looks like Bluetooth. One word: the name of the " +
          "connection. Its info button opens editor.timeline.outputLatencyNote.",
      },
      "editor.timeline.bluetoothPillInfo": {
        description:
          "Screen-reader label of the info button on the Bluetooth pill; it opens " +
          "the explanation that Bluetooth audio arrives slightly late.",
      },
      "editor.timeline.outputLatencyNote": {
        description:
          "The explanation behind the Bluetooth pill's info button in the timeline " +
          "header, shown only while the audio output looks like Bluetooth. The app already shifts the playhead by the delay " +
          "the browser reports; this says the REMAINDER cannot be measured, so the " +
          "line may still sit slightly ahead of what is heard. Not a warning and " +
          "not an error — the person can do nothing about it, and nothing is broken.",
      },
      "editor.timeline.outputDeviceChangedToast": {
        description:
          "Toast shown when playback was stopped because the audio output device " +
          "changed mid-playback — headphones connected or unplugged. States what " +
          "happened and why; the person simply presses play again.",
      },
      "editor.timeline.measureNote": {
        description:
          "Amber notice above the timeline: some recordings were saved before the app " +
          "measured how long each one is, so their blocks on the track are drawn at a " +
          "guessed width instead of their real length. Sits beside the 'Measure now' " +
          "button that fixes it.",
        placeholders: {
          count:
            "How many recordings have no measured length; it also selects which " +
            "plural form is used.",
        },
      },
      "editor.timeline.measureNow": {
        description:
          "Button in that notice that starts the measuring pass. Imperative; 'now' " +
          "signals it happens on click rather than on its own.",
        maxLength: 16,
      },
      "editor.timeline.measureTooltip": {
        description:
          "Tooltip of the Measure-now button in its ready state, spelling out what " +
          "the pass does. The reassurance in the last sentence matters: only each " +
          "recording's length is stored, and the audio itself is untouched.",
      },
      "editor.timeline.measureOfflineTooltip": {
        description:
          "Tooltip of the Measure-now button while it is disabled because the device " +
          "is offline — measuring has to fetch each recording first. Names the " +
          "condition that unblocks it.",
      },
      "editor.timeline.measureBusyTooltip": {
        description:
          "Tooltip of the Measure-now button while it is disabled because another " +
          "bulk audio job is already running; only one runs at a time.",
      },
      "editor.timeline.measureDismiss": {
        description:
          "Accessible name of the small X that hides the measure notice for this " +
          "visit. 'For now' is deliberate: the notice returns next time the timeline " +
          "opens while unmeasured recordings remain. Never visible.",
      },
      "editor.timeline.transcribeSelectionRecordings": {
        description:
          "Shown beside the selected-section count when the two differ: several " +
          "sections can share ONE recording (a cue of another file that covers " +
          "more than one line), so the recording is transcribed once and " +
          "covers all of them. Stating both numbers is how the user learns that " +
          "before pressing, rather than wondering afterwards.",
        placeholders: { count: "How many recordings will actually be transcribed." },
      },
      "editor.timeline.transcribeSelectionSharedTooltip": {
        description:
          "Tooltip explaining why the section count and the recording count " +
          "differ — the sections share one recording, and one transcription " +
          "covers all of them.",
        placeholders: { count: "How many recordings will actually be transcribed." },
      },
      "editor.timeline.transcribeSelectionCount": {
        description:
          "Read-out on the timeline's transcribe row, stating how many sections the " +
          "user has picked on the lanes. It is the confirmation that transcribing is " +
          "about to run on a chosen subset rather than the whole file, so the number " +
          "carries the meaning — keep it in the string.",
        placeholders: {
          count:
            "How many timeline sections are currently selected; it also selects " +
            "which plural form is used. Never zero — a separate string covers that.",
        },
      },
      "editor.timeline.transcribeSelectionActionMany": {
        description:
          "Label of the transcribe button on that row when more than one section is " +
          "selected, so the count tells the user how much work the click starts. " +
          "Imperative. A separate string covers the single-section label.",
        maxLength: 28,
        placeholders: {
          count:
            "How many selected sections have audio and will actually be " +
            "transcribed; it also selects which plural form is used.",
        },
      },
      "editor.timeline.laneUntimed": {
        description:
          "Name of the holding area below the timeline for clips that have no start " +
          "or end time yet, so they cannot be placed. A state word.",
        maxLength: 14,
      },
      "editor.timeline.laneUntimedSub": {
        description:
          "10px sub-label under the Untimed area, restating why those clips are " +
          "parked there: they carry no timecode.",
        maxLength: 20,
      },
      "editor.timeline.laneLayerSub": {
        description:
          "10px sub-label under an audio track's name on the timeline, shown when the " +
          "track has been made a LAYER (music, sound effects, ambience): its recordings " +
          "play over the lines but do not decide how long each line lasts. The middle " +
          "dot separates 'layer' from the explanation. Plain words, lower case.",
        maxLength: 36,
      },
      "editor.timeline.trackSetsLineLengths": {
        description:
          "A checkable item in an audio track's menu on the timeline. Ticked (the " +
          "default), the track's recordings decide how long each line lasts — a line " +
          "lasts as long as its longest recording. Unticked, the track is a layer " +
          "(music, sound effects) whose recordings play over the lines without " +
          "changing their lengths.",
        maxLength: 28,
      },
      "editor.timeline.trackSetsLineLengthsFailed": {
        description:
          "Start of an error message when switching 'Sets line lengths' on a timeline " +
          "track did not save; the reason the server gave follows it.",
      },
      "editor.voice.play": {
        description:
          "Tooltip and screen-reader name of the round play button over the " +
          "waveform. 'This line' matters: playback is scoped to this one cell, not " +
          "the whole file. Swaps with common.pause.",
        maxLength: 22,
      },
      "editor.voice.trainFromTake": {
        description:
          "Tooltip and accessible name of the graduation-cap button on the take in a " +
          "line's Recording tab, and an item of that take's right-click menu on the " +
          "timeline. It opens the New voice dialog on its Train voice tab with this " +
          "recording already added, to train a custom voice of the person speaking. " +
          "'Train' as in training a voice model.",
        maxLength: 48,
      },
      "editor.voice.changeTo": {
        description:
          "Button in a line's Recording tab, and the first item of its take's menu on the timeline, " +
          "when the line's voice and its take disagree: re-voices the take into the voice the line is cast as.",
        placeholders: { voice: "Voice name, e.g. 'Hearth'." },
      },
      "editor.voice.generateWith": {
        description:
          "The same button when the voice cannot re-voice the take: synthesizes the line's text in the " +
          "named voice (the line's character, or the project's default voice).",
        placeholders: { voice: "The voice's display name, e.g. 'Narrator'." },
        maxLength: 32,
      },
      "editor.voice.workingAs": {
        description: "Status in a line's Recording tab, and on its clip on the timeline, while its audio is being generated or re-voiced.",
        placeholders: { voice: "Voice name, e.g. 'Hearth'." },
      },
      "editor.voice.yourRecording": { description: "What a line's voice circle names its take when the audio is the current user's own recording and no voice is assigned." },
      "editor.voice.recordedBy": {
        description: "What a line's voice circle names its take when the audio is someone's recording and no voice is assigned.",
        placeholders: { name: "Username of the person who recorded it." },
      },
      "editor.voice.originalAudio": { description: "What a line's voice circle names its take when the audio is the imported original programme audio." },
      "editor.voice.changeVoice": {
        description:
          "Accessible name of the icon button on a line that already has a take (and of " +
          "the timeline take-menu item). It keeps the recording and makes it sound " +
          "like the assigned character or trained voice. No new speech is generated from text.",
        maxLength: 18,
      },
      "editor.voice.changeVoiceCantRevoice": {
        description:
          "Tooltip on the disabled 'Change voice' button (and the disabled timeline " +
          "menu item) when the line's voice is a text-to-speech voice or a quick " +
          "(Inworld) clone: it can speak typed text, but it cannot turn an existing " +
          "recording into its voice. Change voice keeps a take's words and timing and " +
          "only changes who it sounds like; only ready-made character voices, voices " +
          "trained from a real person's recordings, and ElevenLabs voices can do that. " +
          "'Change voice' is the name of the button.",
        placeholders: {
          name: "The assigned voice's name from the project's cast — user data, never translate it.",
        },
      },
      "editor.voice.changeVoiceShared": {
        description:
          "Shown on the disabled 'Change voice' menu item, in the Station, and as a " +
          "message, when the take's recording is also used by other lines (a whole " +
          "chapter uploaded as one file and placed on each verse, or one saved version " +
          "used on several lines). Change voice would have to re-voice all of it, so " +
          "for now it is not offered there. 'Change voice' is the name of the action.",
        placeholders: { count: "How many lines use this one recording, this line included (2 or more)." },
      },
      "editor.voice.changeVoiceUpToDate": {
        description:
          "Tooltip on the disabled 'Change voice' button when the selected take was " +
          "already converted into this voice from its current reference recording.",
        placeholders: {
          name: "The assigned voice's name from the project's cast — user data, never translate it.",
        },
      },
      "editor.voice.voicing": {
        description:
          "Status text while text-to-speech is producing this line's audio, in both the " +
          "waveform overlay and the small badge on the row. Present participle of the verb " +
          "'to voice'. Rendered as small as 9px, so keep it very short.",
        maxLength: 12,
      },
      "editor.voice.removedVoice": {
        description:
          "Small label on a generated (synthetic) take's clip on the timeline, where " +
          "the label normally shows the name of the voice the take was made in: that " +
          "voice has since been removed from the project.",
        maxLength: 16,
      },
      "editor.voice.takeVoiceDiffers": {
        description:
          "Tooltip of a generated (synthetic) take's clip on the timeline, whose small " +
          "label names the voice it was made in, shown when that is a different voice " +
          "from the one the line now has (choosing a voice for a line does not " +
          "regenerate its audio).",
        placeholders: {
          takeVoice: "The name of the voice the take was made in (e.g. 'Mary').",
          lineVoice: "The name of the voice the line now has (e.g. 'Juan').",
        },
      },
      "editor.voice.takeVoiceRemoved": {
        description:
          "The same tooltip when the voice the take was made in has since been removed " +
          "from the project.",
        placeholders: { lineVoice: "The name of the voice the line now has (e.g. 'Juan')." },
      },
      "editor.gutter.select": {
        description:
          "Tooltip on a small mark in the editing table's header, above the narrow " +
          "column of per-line select boxes at the far left. Selected lines get batch " +
          "actions (such as voicing several lines together); dragging along the " +
          "column selects several at once.",
      },
      "editor.gutter.notices": {
        description:
          "Tooltip on a small mark in the editing table's header, above a narrow " +
          "column that is usually empty and shows an icon when a line has one of " +
          "these: an open comment, source text that changed since translation, " +
          "formatting lost on import, or a synthetic voice that failed to generate.",
      },
      "editor.gutter.verseNumber": {
        description:
          "Tooltip on a small mark (#) in the editing table's header, above the column " +
          "of numbers, when those numbers are Bible verse numbers.",
        maxLength: 24,
      },
      "editor.gutter.cellNumber": {
        description:
          "Tooltip on the same mark when the numbers simply count the cells (the " +
          "rows of the table) rather than being Bible verse numbers.",
        maxLength: 24,
      },
      "editor.gutter.textChecks": {
        description:
          "Tooltip on a small mark in the editing table's header, above the " +
          "text-validation column; the column beside it is audio validation.",
        maxLength: 24,
      },
      "editor.gutter.audioChecks": {
        description:
          "Tooltip on a small mark in the editing table's header, above the " +
          "audio-validation column, beside text validation.",
        maxLength: 24,
      },
      "editor.voice.choose": {
        description:
          "Tooltip on the cast picker button that opens the searchable list of " +
          "voices. Imperative.",
        maxLength: 20,
      },
      "editor.voice.activeVoice": {
        description:
          "Screen-reader name of the cast picker button. Two parts: which voice is " +
          "currently selected, then what pressing it does.",
        placeholders: {
          name:
            "The voice's own name as configured in the project's cast — user data, " +
            "so never translate the substituted value.",
        },
      },
      "editor.format.bold": {
        description:
          "Screen-reader name of the B button in the formatting bubble that appears " +
          "over selected text in the translation editor. The typographic weight, not " +
          "the adjective for a daring person.",
        maxLength: 16,
      },
      "editor.format.boldTooltip": {
        description:
          "Tooltip of that same B button: the name plus its keyboard shortcut. " +
          "'Cmd' is the macOS modifier key's name and the letter is the physical " +
          "key — leave the parenthesised shortcut exactly as it is.",
      },
      "editor.format.italic": {
        description:
          "Screen-reader name of the I button in the formatting bubble — slanted " +
          "type. Some scripts have no italic form; use the term a local typesetter " +
          "would use, or keep the loanword.",
        maxLength: 16,
      },
      "editor.format.italicTooltip": {
        description:
          "Tooltip of the italic button: the name plus its keyboard shortcut. Leave " +
          "the parenthesised shortcut exactly as it is.",
      },
      "editor.format.underline": {
        description:
          "Screen-reader name of the U button in the formatting bubble — a line " +
          "under the text.",
        maxLength: 16,
      },
      "editor.format.underlineTooltip": {
        description:
          "Tooltip of the underline button: the name plus its keyboard shortcut. " +
          "Leave the parenthesised shortcut exactly as it is.",
      },
      "editor.format.strikethrough": {
        description:
          "Tooltip and screen-reader name of the S button in the formatting bubble — " +
          "a line drawn through the text, conventionally marking it as removed.",
        maxLength: 18,
      },
      "editor.format.highlight": {
        description:
          "Screen-reader name of the highlighter button in the formatting bubble: " +
          "marks the selected words with a coloured background, as with a " +
          "highlighter pen, usually as a note to come back to them.",
        maxLength: 16,
      },
      "editor.format.highlightTooltip": {
        description:
          "Tooltip of that same highlighter button: its name, then what a " +
          "highlight is for (flagging words to revisit, as editors do on paper).",
      },
      "editor.format.code": {
        description:
          "Tooltip and screen-reader name of the button that marks the selection as " +
          "monospaced code inside a normal line. 'Inline' distinguishes it from a " +
          "whole code block.",
        maxLength: 18,
      },
      "editor.format.menu": {
        description:
          "Tooltip and screen-reader name of the icon-only button in a focused "
          + "cell's floating action rail that opens the bold/italic/underline "
          + "buttons. The noun for the act of styling text, not a file format.",
        maxLength: 20,
      },
      "editor.format.styleSegmentsOnly": {
        description:
          "Text inside that menu when the cell comes from an InDesign (IDML) "
          + "file, where formatting belongs to the source's style segments "
          + "rather than to marks the translator types. Two sentences: why the "
          + "buttons are not here, then what to switch on instead. The curly "
          + "quotes around the placeholder name a checkbox in the view menu.",
        placeholders: {
          option:
            "The exact, already-translated name of that view option "
            + "('Visible style segments') — translate it the same way here.",
        },
      },
      "editor.format.unavailable": {
        description:
          "Shown in place of the formatting buttons in the rare case the menu "
          + "is open with no live text cursor to apply a mark to. It tells the "
          + "user the one thing that fixes it. Full sentence.",
      },
      "editor.conflict.changedElsewhere": {
        description:
          "Amber banner above the editor when a teammate (or another device) " +
          "committed a new value for this cell while the user was typing. It states " +
          "the fact only — the button beside it is the action. Full sentence.",
      },
      "editor.conflict.discardAndReload": {
        description:
          "Button in that amber banner. It throws away the user's uncommitted typing " +
          "and loads the other person's value instead — destructive to local work, " +
          "so it must not read as a harmless refresh. Imperative.",
        maxLength: 24,
      },
      "editor.footnotes.deletePrompt": {
        description:
          "Inline confirmation floating in the corner of the editor after the user " +
          "deleted a footnote marker, naming which note is about to go. A question, " +
          "so keep the question mark. Confirm/cancel controls follow it; the confirm " +
          "reuses editor.footnotes.deleteConfirm.",
        placeholders: {
          label:
            "The footnote's marker as it appears in the text — a number ('3') or a " +
            "letter ('b'). Not translatable.",
        },
      },
      "editor.anchor.cursorPosition": {
        description:
          "Stand-in preview of where a new footnote will be anchored when the user " +
          "has selected no text, so there is no wording to show. A noun phrase " +
          "naming the insertion point.",
        maxLength: 22,
      },
      "editor.idml.structureChanged": {
        description:
          "Inline error (role=alert) shown for a file imported from Adobe InDesign " +
          "(IDML), where the layout's structure must survive translation. The edit " +
          "broke that structure, so it was refused. Two sentences: what happened, " +
          "then the two ways out. 'IDML' is the file-format name and stays as-is.",
      },
      "editor.idml.caretOutsideSlot": {
        description:
          "Inline error when the user pressed Shift+Enter in an InDesign file with " +
          "the cursor outside a translatable text frame, so a line break could not " +
          "be inserted. Imperative — it tells the user where to put the cursor. " +
          "'InDesign' is the product name and stays as-is; 'text slot' is the " +
          "translatable frame in the layout.",
      },
      "editor.idml.invalidMetadataError": {
        description:
          "Inline error (role=alert) replacing the whole editor when an IDML cell's " +
          "persisted formatting metadata fails validation on load — a corrupt import, " +
          "not something the user did in this session. 'IDML' is the file-format name " +
          "and stays as-is.",
      },
      "editor.idml.missingSourceHtmlError": {
        description:
          "Inline error (role=alert) replacing the whole editor when an IDML cell's " +
          "protected source HTML is absent from its metadata — a corrupt or partial " +
          "import. 'IDML' is the file-format name and stays as-is.",
      },
      "editor.idml.plainTextNoAnchorsError": {
        description:
          "Inline error (role=alert) shown when a translated IDML cell holds plain " +
          "text but none of the formatting anchors that plain text should be " +
          "distributed across — likely edited before IDML support existed. Two " +
          "sentences: what's wrong, then the two ways out. 'IDML' is the " +
          "file-format name and stays as-is.",
      },
      "editor.idml.editWouldChangeStructureError": {
        description:
          "Rejection message (role=alert, via reportIdmlError) for an in-progress " +
          "edit that would restructure the protected IDML document — the edit is " +
          "refused before it lands, distinct from editor.idml.structureChanged which " +
          "reports a structural break already detected on commit. 'IDML' is the " +
          "file-format name and stays as-is.",
      },
      "editor.idml.alignStylesChangedWording": {
        description:
          "Inline error after Align styles. The model tried to rephrase the " +
          "translation instead of only moving words between style runs, so the " +
          "app refused to save. The 'nothing was saved' half must survive.",
      },
      "editor.idml.alignStylesUnchanged": {
        description:
          "Inline notice after Align styles when the model left every word in " +
          "the run it was already in. Nothing was written. Not a failure of the " +
          "translation itself.",
      },
      "editor.idml.alignStylesEmpty": {
        description:
          "Inline error when Align styles comes back without a placement for " +
          "the runs. The 'nothing was saved' half must survive.",
      },
      "editor.idml.alignStylesFailed": {
        description:
          "Inline error when Align styles cannot rebuild the cell's protected " +
          "structure. The 'nothing was saved' half must survive. 'Align styles' " +
          "is the name of the action.",
      },
      "editor.idml.alignStylesUnavailable": {
        description:
          "Inline error when Align styles is asked of a cell that has no " +
          "separate style runs to move words between. One sentence.",
      },
      "editor.idml.editWouldChangeFormattingError": {
        description:
          "Rejection message (role=alert, via reportIdmlError) for an in-progress " +
          "edit that would alter protected IDML formatting anchors — the edit is " +
          "refused before it lands. 'IDML' is the file-format name and stays as-is.",
      },
      "editor.idml.noEditableSlotError": {
        description:
          "Rejection message (role=alert, via reportIdmlError) shown when a typed " +
          "or pasted character has no editable slot to land in because every run " +
          "in the cell is protected (AQU-1962) — the keystroke used to vanish with " +
          "no message. 'IDML' is the file-format name and stays as-is.",
      },
      "editor.tts.translatingBeforeVoicing": {
        description:
          "Tooltip on the tiny (9px) status badge beside a row while the AI is " +
          "drafting the translation that will then be spoken. Explains the two-step " +
          "order: translate first, voice second.",
      },
      "editor.tts.loadingVoiceModel": {
        description:
          "Tooltip while the speech model is being downloaded before it can speak " +
          "this line. A one-off cost, not per line.",
      },
      "editor.tts.loadingVoiceModelPct": {
        description:
          "Same tooltip as editor.tts.loadingVoiceModel with download progress.",
        placeholders: {
          percent: "Whole-number download percentage, already rounded, no % sign.",
        },
      },
      "editor.tts.loadingPct": {
        description:
          "The 9px badge itself while the speech model downloads, with progress. " +
          "Present participle plus a percentage. Almost no room — abbreviate the " +
          "word rather than let the badge wrap. When no progress figure is " +
          "available the badge falls back to common.loading.",
        placeholders: {
          percent: "Whole-number download percentage, already rounded, no % sign.",
        },
        maxLength: 16,
      },
      "editor.tts.generatingAudio": {
        description:
          "Tooltip behind the voicing badge (editor.voice.voicing), saying what is happening in " +
          "plainer words. Trailing character is a single ellipsis glyph.",
      },
      "editor.tts.openAudioSetup": {
        description:
          "Recovery button in the audio-error popover; it navigates to the " +
          "project's voice/audio settings so the user can fix the configuration. " +
          "Imperative.",
        maxLength: 24,
      },
      "editor.tts.failedTooltip": {
        description:
          "Tooltip on the muted badge left behind after the user dismissed an " +
          "audio-generation error. 'Generate' names the AI-voice button on the row, " +
          "so keep it recognisable as that control's name.",
      },
      "editor.tts.notVoiced": {
        description:
          "Muted 9px badge shown after dismissing an audio error, so the row does " +
          "not look as though it has audio. A state, not an error. Truncated at " +
          "80px — very tight.",
        maxLength: 14,
      },
      "editor.tts.audioFailed": {
        description:
          "Red 9px badge that opens the audio-error popover. Deliberately says " +
          "which thing failed rather than just 'Failed', because a row can carry " +
          "several kinds of failure. Truncated at 80px.",
        maxLength: 14,
      },
      "editor.validation.notValidatedTooltip": {
        description:
          "Tooltip on a row's validation button when the user may sign this " +
          "translation off. Two halves: the current state, then the invitation.",
      },
      "editor.validation.outOfScopeTooltip": {
        description:
          "Tooltip when the validation button is unavailable because this cell's " +
          "file or language lane is not assigned to the user. A scope limit, not a " +
          "role limit.",
      },
      "editor.validation.unavailableTooltip": {
        description:
          "The note that opens from the disabled Validate button when the reader " +
          "cannot validate text and the app cannot name which project rule is the " +
          "reason. Deliberately vague — do not guess a cause.",
      },
      "editor.validation.roleFloorTooltip": {
        description:
          "The note that opens from the disabled Validate button when the project's " +
          "minimum role is why the reader cannot validate. Names that role. One short " +
          "sentence. {role} is already a plural role noun.",
        placeholders: {
          role: "Plural name of the lowest role that may validate text in this project, " +
            "e.g. \"Project Leads\" or \"Maintainers\", as common.role.* is translated.",
        },
      },
      "editor.validation.namedValidatorsOnlyTooltip": {
        description:
          "The note that opens from the disabled Validate button when the project's " +
          "named-validator list is why the reader cannot validate.",
      },
      "editor.validation.ownEditTooltip": {
        description:
          "Tooltip on a row's validation button when the project does not let " +
          "people validate their own work and this user made the latest change " +
          "to the cell's translation. A project rule, not a fault: someone else " +
          "has to sign it off. Same idea as the audio control's \"You recorded " +
          "this\" tooltip.",
      },
      "editor.validation.ariaValidatedByYou": {
        description:
          "Screen-reader name of the validation button when THIS user has already " +
          "signed the cell off. Pressing it opens and keeps open the list of who " +
          "validated the text; that list has a 'Remove your validation' button. " +
          "The press itself does not withdraw anything. Three parts: state, which " +
          "cell, what the press does.",
        placeholders: {
          ref:
            "The cell's reference, e.g. 'MAT 3:16', or a fallback row number. From " +
            "the data — do not translate.",
        },
      },
      "editor.validation.ariaValidatedByYouNoAction": {
        description:
          "Screen-reader name of the validation button when THIS user has already " +
          "signed the cell off but can no longer change validations here (for " +
          "example their role changed), so the press offers nothing.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.readOnly.reviewerNoTextValidation": {
        description:
          "Banner above the editor for a reviewer (who cannot edit) when the " +
          "project's minimum role to validate or its list of named validators " +
          "leaves them out, so they cannot validate text here either. Replaces " +
          "the usual 'Viewing as reviewer, you can validate and comment' banner.",
      },
      "editor.readOnly.platformView": {
        description:
          "Banner above the editor for a platform administrator who opened a " +
          "project they do not belong to without entering their emailed admin " +
          "code. The project is read-only until they enter it. Replaces the " +
          "generic 'Viewing as viewer' banner.",
      },
      "editor.readOnly.platformViewEnterCode": {
        description:
          "Button in the platform-admin read-only banner. Opens the dialog " +
          "where the admin enters the emailed code that unlocks editing.",
      },
      "editor.laneArchived.title": {
        description:
          "Title of the modal that interrupts a member the moment the language " +
          "they are translating in is archived by a project manager. Names the " +
          "language, because the member may have several open in other tabs.",
        placeholders: {
          lane: "The archived language's own label, e.g. 'Spanish'. Content — do not translate.",
        },
      },
      "editor.laneArchived.body": {
        description:
          "Body of that same modal. It has to carry three facts: a person did " +
          "this deliberately, the language is now read-only rather than gone, " +
          "and the member's other languages still work. Keep all three — the " +
          "member's first fear is that they have lost their work.",
        placeholders: {
          lane: "The archived language's own label, e.g. 'Spanish'. Content — do not translate.",
        },
      },
      "editor.laneArchived.acknowledge": {
        description:
          "The only button on that modal, and the only way to close it: Esc and " +
          "a click outside deliberately do nothing. An acknowledgement, not an " +
          "action — nothing is undone or confirmed by pressing it.",
        maxLength: 20,
      },
      "editor.validation.ariaValidatedByOthers": {
        description:
          "Screen-reader name when other reviewers have signed off but this user " +
          "has not; pressing it adds this user's sign-off alongside theirs.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.validation.ariaNotValidated": {
        description:
          "Screen-reader name when nobody has signed the cell off yet.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.validation.ariaNotValidatedNoAction": {
        description:
          "Screen-reader name when nobody has signed the cell off and the viewer cannot " +
          "validate it (outside their files or lanes, or their role cannot).",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.validation.ariaValidatedByOthersNoAction": {
        description:
          "Screen-reader name when other people have validated the cell and the viewer " +
          "cannot add a validation of their own.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.validation.noContentTooltip": {
        description:
          "Tooltip on the faded, unclickable validation circle shown on a line that " +
          "has no translated text, so there is nothing to validate. Not an error.",
      },
      "editor.validation.ariaNoContent": {
        description:
          "Screen-reader label for the faded validation circle on a line with no text.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.validation.validatedBy": {
        description:
          "Heading of the popover listing the people who have signed this " +
          "translation's TEXT off. Names the text half because an audio twin sits " +
          "beside it. A sentence fragment introducing the list of names that follows.",
        maxLength: 22,
      },
      "editor.validation.noActiveValidators": {
        description:
          "Empty state of that popover: sign-offs existed at some point but none is " +
          "current (the translation changed, or they were withdrawn). The history " +
          "below still shows them.",
      },
      "editor.validation.removeYours": {
        description:
          "Tooltip and screen-reader name of the small trash button beside the " +
          "user's own name in the validator list; it withdraws only their sign-off. " +
          "Imperative.",
        maxLength: 26,
      },
      "editor.validation.history": {
        description:
          "Divider heading inside the validator popover, above the earlier states of " +
          "this cell and who had signed each one off. A noun.",
        maxLength: 16,
      },
      "editor.validation.noValidatorsOnState": {
        description:
          "Shown under an earlier version of the translation in the validator " +
          "history when nobody had signed that particular version off. 'State' " +
          "means that past version of the text.",
      },
      "editor.validation.you": {
        description:
          "Marker appended after the current user's own name in validator lists, so " +
          "they can spot themselves. Parenthesised, second person.",
        maxLength: 12,
      },
      "editor.audioValidation.autoValidatedTooltip": {
        description:
          "AQU-2733. Tooltip on the audio validation control when the viewer's only vote on the " +
          "recording is the one the app cast for them automatically when they recorded it. A click " +
          "turns it into their own validation. The word is 'validate', never 'approve'.",
      },
      "editor.audioValidation.ariaAutoValidated": {
        description:
          "AQU-2733. Screen-reader name of the audio validation button when the viewer's only vote is " +
          "the automatic one from recording the take. A click makes it their own validation.",
        placeholders: { ref: "The line's reference, e.g. 'GEN 1:1'." },
      },
      "editor.audioValidation.notValidatedTooltip": {
        description:
          "Tooltip on the audio validation control when the line's recording has not " +
          "been signed off yet. The word is 'validate', never 'approve'.",
      },
      "editor.audioValidation.outOfScopeTooltip": {
        description:
          "Tooltip when the viewer may validate audio in general but not in this file. " +
          "No lane clause, unlike the text twin: a recording is shared by every target " +
          "language, so audio validation is never per-language.",
      },
      "editor.audioValidation.unavailableTooltip": {
        description:
          "Fallback reason when a project rule does not let the viewer validate " +
          "recordings and the rule cannot be named (an unknown role floor).",
      },
      "editor.audioValidation.roleFloorTooltip": {
        description:
          "Why the viewer cannot validate a recording: the project lets only this role " +
          "and the roles above it validate audio. Shown in the audio validation control " +
          "and behind the (i) of a greyed 'Approve this take' in a take's menu. One short " +
          "sentence. The word is 'validate', never 'approve'. {role} is already a plural " +
          "role noun, so the sentence takes a plural verb.",
        placeholders: {
          role: "Plural name of the lowest role that may validate audio in this project, " +
            "e.g. \"Project Leads\" or \"Maintainers\", as common.role.* is translated.",
        },
      },
      "editor.audioValidation.namedValidatorsOnlyTooltip": {
        description:
          "Why the viewer cannot validate a recording: the project's settings name the " +
          "people who may validate audio, and the viewer is not one of them. Shown in the " +
          "audio validation control and behind the (i) of a greyed 'Approve this take' in " +
          "a take's menu. The word is 'validate', never 'approve'.",
      },
      "editor.audioValidation.ariaValidatedByOthers": {
        description:
          "Screen-reader name when enough other people have validated the line's audio " +
          "and the viewer has not, but still may.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.audioValidation.ariaValidatedNoAction": {
        description:
          "Screen-reader name when the line's audio is fully validated by others and " +
          "the viewer cannot add a validation of their own.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.audioValidation.validatedAutomatically": {
        description:
          "AQU-2733. Under the recorder's name in the 'Audio validated by' list (shown to everyone) when their vote on the recording is the " +
          "one the app cast for them automatically when they recorded it — not one a person gave. The word is 'validate', never 'approve'.",
      },
      "editor.audioValidation.validateItYourself": {
        description:
          "AQU-2733. Small button beside your name in the 'Audio validated by' list when your vote is the automatic " +
          "one: makes it your own validation. The word is 'validate', never 'approve'.",
        maxLength: 24,
      },
      "editor.audioValidation.validateThisTake": {
        description:
          "Button in the validation list of a line with several takes, validating just " +
          "that one take. The word is 'validate', never 'approve'.",
      },
      "editor.audioValidation.noAudioTooltip": {
        description:
          "Tooltip on the faded, unclickable microphone shown on a line that has no " +
          "recording yet, so there is nothing to validate. Not an error.",
      },
      "editor.audioValidation.ariaNoAudio": {
        description:
          "Screen-reader label for the faded circle on a line with no recording. " +
          "{ref} is the line's reference, e.g. 'MRK 4:1'.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.audioValidation.checkingTooltip": {
        description:
          "Tooltip on the grey pulsing placeholder in a line's audio-validation slot " +
          "while the file's recordings are still loading. It is not yet known whether " +
          "the line has audio. Not an error.",
      },
      "editor.audioValidation.ariaChecking": {
        description:
          "Screen-reader label for the placeholder shown while a line's recordings are " +
          "still loading. {ref} is the line's reference, e.g. 'MRK 4:1'.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.audioValidation.ownRecordingTooltip": {
        description:
          "Tooltip when the viewer recorded this take themselves and the project has " +
          "turned self-validation off for audio. States who must act instead.",
      },
      "editor.audioValidation.ariaValidated": {
        description:
          "Screen-reader name of the audio validation button once the viewer has " +
          "validated. {ref} is the line's reference, e.g. 'GEN 1:1'.",
        placeholders: { ref: "The line's reference, e.g. 'GEN 1:1'." },
      },
      "editor.audioValidation.ariaPartlyValidated": {
        description:
          "Screen-reader name when a line carries takes on more than one track and " +
          "some are validated. Every track holding a chosen take must be validated " +
          "before the line counts, so this says how far along it is.",
        placeholders: {
          done: "How many of the line's takes have reached the required number of validators.",
          total: "How many takes the line has, one per track.",
          ref: "The line's reference, e.g. 'GEN 1:1'.",
        },
      },
      "editor.audioValidation.ariaPiecesPartlyValidated": {
        description:
          "Screen-reader name of a line's audio check when its take was cut into pieces, " +
          "this person has validated some of them, and pressing the check validates the " +
          "one piece left. Each piece is validated on its own.",
        placeholders: {
          done: "How many of the take's pieces this person has validated.",
          total: "How many pieces the take was cut into.",
          ref: "The line's reference, e.g. 'GEN 1:1'.",
        },
      },
      "editor.audioValidation.ariaPiecesOneByOne": {
        description:
          "Screen-reader name of a line's audio check when its take was cut into pieces " +
          "and more than one piece still needs this person's validation. Each piece is " +
          "validated on its own, so pressing the check opens the list of pieces rather " +
          "than validating them all.",
        placeholders: {
          done: "How many of the take's pieces this person has validated.",
          total: "How many pieces the take was cut into.",
          ref: "The line's reference, e.g. 'GEN 1:1'.",
        },
      },
      "editor.audioValidation.ariaNotValidatedByYou": {
        description:
          "Screen-reader name when the line's audio is not validated and the "
          + "reader cannot validate what is left — their own recording on a "
          + "project that forbids self-validation, for instance. Same words as "
          + "the clickable version minus the invitation to click.",
        placeholders: { ref: "The line's reference, e.g. GEN 1:1." },
      },
      "editor.audioValidation.ariaOthersValidated": {
        description:
          "Screen-reader name when somebody ELSE has validated this line's "
          + "audio but the project needs more validators and the reader is not "
          + "one of them yet. Matches the filled-mic icon.",
        placeholders: {
          ref: "The line's reference, e.g. GEN 1:1.",
          count: "How many more validators the project still needs.",
        },
      },
      "editor.audioValidation.ariaNotValidated": {
        description: "Screen-reader name of the audio validation button before anyone validates.",
        placeholders: { ref: "The line's reference, e.g. 'GEN 1:1'." },
      },      "editor.audioValidation.ariaYoursMoreNeeded": {
        description:
          "Screen-reader name when the viewer HAS validated but the project asks "
          + "for more validators than the recording has. Without it the button "
          + "announces plain 'validated' while the icon beside it shows a single "
          + "check rather than the double check that means finished — the label "
          + "and the picture would disagree.",
        placeholders: {
          ref: "The line's reference, e.g. 'GEN 1:1'.",
          count: "How many further validators the recording still needs.",
        },
      },
      "editor.audioValidation.validatedBy": {
        description:
          "Heading of the popover listing who has validated the line's AUDIO — the " +
          "twin of 'Text validated by'. On a line with several takes, each take's " +
          "name follows as a sub-heading above its own list.",
        maxLength: 28,
      },
      "editor.audioValidation.takeFraction": {
        description:
          "The badge beside the audio validation icon on a line with several takes: " +
          "how many are validated out of how many exist. Digits and a slash only — it " +
          "sits in a very small space beside the icon.",
        placeholders: {
          done: "How many takes have reached the required number of validators.",
          total: "How many takes the line has.",
        },
        maxLength: 6,
      },
      "editor.audioValidation.needsMore": {
        description:
          "In the take popover: how many further people must validate this take before " +
          "it counts. The project sets the required number.",
        placeholders: { count: "How many more validators are needed." },
        maxLength: 34,
      },
      "editor.audioValidation.noValidators": {
        description: "Shown for a take in the popover that nobody has validated yet.",
        maxLength: 36,
      },
      "editor.audioValidation.noValidatorsPiece": {
        description:
          "Shown for one piece of a cut take in the popover when nobody has validated " +
          "that piece yet. Each piece is validated on its own.",
        maxLength: 36,
      },
      "editor.audioValidation.notRecorded": {
        description:
          "In the list of who validated a line's audio, under one paired line (a line of another " +
          "file that performs part of this line) that nobody has recorded yet, so " +
          "there is nothing of it to validate.",
        maxLength: 36,
      },
      "editor.audioValidation.partNotRecordedTooltip": {
        description:
          "Tooltip on a line's audio validation check when the line is performed as several " +
          "paired lines of another file and at least one of them has not been recorded, so the line " +
          "cannot be fully validated yet.",
        maxLength: 60,
      },
      "editor.audioValidation.ariaPartUnrecorded": {
        description:
          "Screen-reader label for a line's audio validation check when part of the line (one " +
          "of the paired lines performing it) has not been recorded yet. {ref} is " +
          "the line's reference, e.g. 'MRK 4:1'.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.audioValidation.readOnlyNote": {
        description:
          "Foot of the list of who validated a take, in lists of a line's takes (the " +
          "recorder's takes list, the Recording tab). Says why nobody can vote there: a " +
          "vote can only be cast on the take that currently plays for the line. A " +
          "statement, not an instruction.",
        maxLength: 60,
      },
      "editor.audioValidation.readOnlyNone": {
        description:
          "Tooltip on the validation mark of a take in a list of a line's takes when nobody " +
          "has validated it. First says that, then why it cannot be validated from the list: " +
          "only the take that currently plays for the line can be.",
      },
      "editor.audioValidation.generatedTake": {
        description:
          "Labels a take in the popover that was produced by text-to-speech rather than " +
          "recorded by a person. Such takes are never validated automatically.",
        maxLength: 20,
      },
      "editor.audioValidation.defaultTrack": {
        description:
          "Name of the line's main audio track in the take popover, used when a take " +
          "has no name of its own. Extra tracks carry their own names.",
        maxLength: 14,
      },
      "editor.row.noTimingAria": {
        description:
          "Screen-reader name of a row in the timeline view whose cell has no start " +
          "or end time, so it is placed by document order instead. Explains the " +
          "consequence, not just the fact.",
      },
      "editor.row.noTimingBadge": {
        description:
          "Tiny (9px) amber badge in the corner of such a row. Lower-case because it " +
          "is a badge. Two words at most.",
        maxLength: 14,
      },
      "editor.row.scriptureBadge": {
        description:
          "Tiny (9px) badge in the corner of a row holding one verse of the Bible " +
          "text of a study-Bible import, telling a translator the row is scripture " +
          "rather than a study note about it. Lower-case because it is a badge. " +
          "One word.",
        maxLength: 14,
      },
      "editor.row.newParagraph": {
        description:
          "Tooltip on the pilcrow (¶) marker drawn between two rows where a new " +
          "paragraph starts in the source document. A noun phrase naming what the " +
          "marker means, not an action.",
        maxLength: 20,
      },
      "editor.row.lineAria": {
        description:
          "Screen-reader name of the small number pill at the left of a row.",
        placeholders: {
          number:
            "The line or verse number as printed in the pill. A number — do not " +
            "translate.",
        },
      },
      "editor.row.cellAria": {
        description:
          "Screen-reader name of a whole row in the editing grid, used when " +
          "navigating row by row with the keyboard. 'Cell' is this app's word for " +
          "one translation unit (usually a verse or a line).",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.row.rowFallbackRef": {
        description:
          "Stand-in reference used in row and editor names when a cell has no " +
          "scripture reference of its own — just its position in the file. " +
          "Lower-case because it is substituted mid-phrase.",
        placeholders: { index: "1-based position of the row in the file." },
      },
      "editor.line.rowName": {
        description:
          "What a line with no reference (no verse, no cue timing) is called " +
          "wherever lines are listed by name: the selection bar's notes, the " +
          "generate-voice plan, the health card's list of lines that need " +
          "attention. It names the line by the label its row shows in the " +
          "editor table's # column. Shown inside a list of such names or on its " +
          "own as a list entry, so keep it short; lowercase in English.",
        maxLength: 12,
        placeholders: {
          number:
            "The label the line's row shows in the editor table's # column, exactly " +
            "as shown: usually a number (\"4\"), sometimes the source's own label " +
            "(a spreadsheet's row number, \"14a\"). Do not translate or reformat it.",
        },
      },
      "editor.line.emptyName": {
        description:
          "What a line is called in those same lists when it has no reference, no " +
          "number in the # column, no label and no text of its own to go by: an " +
          "empty line. Shown on its own as a list entry.",
        maxLength: 24,
      },
      "editor.row.editorAria": {
        description:
          "Screen-reader name of the editable translation box, so focusing it " +
          "announces which cell it is and what state that cell is in.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
          state:
            "One of the state words: editor.state.validated, " +
            "editor.state.unvalidated, editor.state.selfValidated, " +
            "editor.state.empty — already translated.",
        },
      },
      "editor.row.translationAria": {
        description: "Accessible name of the translation activation button and editor, including source context.",
        placeholders: {
          ref: "Human reference or localized row number.",
          source: "A short excerpt of the source text. Do not translate.",
          state: "Already localized validation or empty state.",
        },
      },
      "editor.row.lockedBy": {
        description:
          "Note that opens when you click a target cell another person currently holds the edit " +
          "lease on, and the suffix appended to that cell's accessible name. It " +
          "answers \"why can't I type here?\" — the cell is read-only for now, not " +
          "broken, and frees up when that person moves on.",
        placeholders: {
          name: "Display name of the collaborator holding the edit lease.",
        },
      },
      "editor.presence.viewing": {
        description:
          "Tiny lowercase state word after a collaborator's name on a cell row and " +
          "in the online-peers list: they have the row selected but hold no edit lock.",
      },
      "editor.presence.editing": {
        description:
          "Tiny lowercase state word after a collaborator's name on a cell row and " +
          "in the online-peers list: they hold the edit lock on that cell.",
      },
      "editor.presence.typing": {
        description:
          "Tiny lowercase state word after a collaborator's name on a cell row while " +
          "their live draft text is changing (last change within ~2 seconds).",
      },
      "editor.presence.heldBy": {
        description:
          "Whole sentence on a cell row naming the collaborator who holds the edit " +
          "lock, so the reader knows why the cell is read-only. Used in low-memory " +
          "mode, where the peer chips that normally carry this are switched off — so " +
          "this string stands alone and must name the person, not just the state.",
        maxLength: 28,
        placeholders: {
          name: "The lock holder's display name, e.g. \"Alice\".",
        },
      },
      "editor.row.selectedAria": {
        description:
          "Screen-reader name of the selection checkbox when the row is selected. " +
          "Shorter than the tooltip because it is read aloud.",
      },
      "editor.row.selectAria": {
        description:
          "Screen-reader name of the selection checkbox when the row is not " +
          "selected.",
      },
      "editor.state.empty": {
        description:
          "State word for a cell with no translation at all, used inside the " +
          "editor's screen-reader name. Lower-case, mid-phrase.",
        maxLength: 12,
      },
      "editor.state.selfValidated": {
        description:
          "State word for a cell the CURRENT user has signed off, as opposed to one " +
          "signed off by someone else. Used inside the editor's screen-reader name. " +
          "Lower-case, mid-phrase.",
        maxLength: 20,
      },
      "editor.comments.open": {
        description:
          "Tooltip on the blue speech-bubble indicator showing a row has unresolved " +
          "discussion. 'Open' means not yet resolved. Comments are team discussion, not " +
          "footnotes.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.comments.openAria": {
        description:
          "Screen-reader name of that indicator: the count plus what clicking does (opens " +
          "the comments panel).",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "editor.lane.activeAria": {
        description:
          "Screen-reader name of the pill in the table header that shows which " +
          "language lane is being edited and opens the lane switcher. A 'lane' is " +
          "one target language inside a multi-language project.",
      },
      "editor.lane.setTargetLanguage": {
        description:
          "Shown in place of a language name when the project has no target " +
          "language set yet, and as the screen-reader name of the control that sets " +
          "one. Imperative.",
        maxLength: 26,
      },
      "editor.lane.changeTargetLanguage": {
        description:
          "Screen-reader name of the same control once a target language IS set, " +
          "where pressing it replaces the existing one. Imperative.",
        maxLength: 26,
      },
      "editor.lane.changeTargetLanguageItem": {
        description:
          "Menu item inside the lane switcher that opens the target-language " +
          "editor. Trailing ellipsis means 'opens a further dialog' — keep it.",
        maxLength: 28,
      },
      "editor.lane.addLaneItem": {
        description:
          "Menu item inside the lane switcher, for a maintainer, that opens " +
          "Languages settings, where lanes are added, renamed and archived. Shown even " +
          "when the project has only one lane. Trailing ellipsis means it opens " +
          "a further screen — keep it. Not shown to a member who can only see " +
          "some lanes.",
        maxLength: 24,
      },
      "editor.lane.searchAriaLabel": {
        description:
          "Accessible label for the search field inside every lane-picker combobox (editor lane switcher, rule scope picker, rules lane filter). Filters the lane list as the user types.",
      },
      "editor.lane.hideArchived": {
        description: "Collapse the archived language options in the open picker.",
        placeholders: { count: "Number of archived language lanes." },
      },
      "editor.lane.showArchived": {
        description:
          "Menu item in the lane switcher that reveals retired language lanes, " +
          "hidden by default so they do not clutter the list. Imperative, with the " +
          "count in parentheses.",
        placeholders: { count: "Number of archived lanes that would be revealed." },
        maxLength: 28,
      },
      "editor.empty.noMediaSegments": {
        description:
          "Heading filling the editing area in Media when a timed file has " +
          "no media clips yet. 'Segments' are the individual timed pieces.",
        maxLength: 30,
      },
      "editor.empty.mediaLayerHint": {
        description:
          "Body under editor.empty.noMediaSegments, listing the two ways to get " +
          "clips: import a file, or record. 'Media layer' is the audio/video track " +
          "of the file.",
      },
      "editor.empty.mediaLayerWaiting": {
        description:
          "Body under editor.empty.noMediaSegments for someone who cannot add the " +
          "file's recording themselves (below Project Lead, or a viewer): nothing " +
          "is here until a project lead uploads the audio or video. 'Project Lead' " +
          "is the project role name; match the members screen.",
      },
      "editor.empty.mediaNeedsEveryLanguage": {
        description:
          "Body under editor.empty.noMediaSegments for a Project Lead who may not add " +
          "the file's recording: it is shared by every language, so adding it needs " +
          "access to every language of the project, and his does not cover them all. " +
          "'Maintainer' is the project role name; match the members screen.",
      },
      "editor.empty.mediaAccessChecking": {
        description:
          "Shown briefly (or while offline) in place of the 'add a recording' action " +
          "while the app asks the server whether this person may add the file's recording.",
      },
      "editor.note.footnote": {
        description:
          "Kind label on the tooltip of a raised note marker in the source text: a " +
          "note printed at the foot of the page. Singular; the plural heading is " +
          "editor.footnotes.label.",
        maxLength: 16,
      },
      "editor.note.endnote": {
        description:
          "Kind label for a note collected at the end of the book rather than at " +
          "the foot of the page. Must be distinguishable from editor.note.footnote.",
        maxLength: 16,
      },
      "editor.note.crossReference": {
        description:
          "Kind label for a note that points at other scripture passages rather " +
          "than explaining anything — the parallel-passage references printed with " +
          "a verse.",
        maxLength: 22,
      },
      "editor.note.empty": {
        description:
          "Italic stand-in inside a note's tooltip when the note carries no text. " +
          "Parenthesised and lower-case because it substitutes for the missing " +
          "content, not for a label.",
        maxLength: 14,
      },
      "editor.term.managed": {
        description:
          "Tooltip and screen-reader name of a highlighted word in the source that " +
          "matches an entry in the project's approved terminology list. 'Managed' " +
          "means the project has an agreed rendering for it, which the user can " +
          "look up by clicking.",
        placeholders: {
          term:
            "The source-language word or phrase itself — project content, so never " +
            "translate the substituted value.",
        },
      },
      "editor.write.saveFailed": {
        description:
          "Inline error (role=alert) when a translation edit could not even be " +
          "queued locally — usually browser storage being full or blocked. The " +
          "optimistic text is rolled back, so the user must retype or retry. " +
          "Imperative second half.",
      },
      "editor.write.refusedTitle": {
        description:
          "Error toast title when the server refused one or more of the user's " +
          "translation edits or validations after they were sent (for example, " +
          "the line's language could not be identified). The edit is undone on " +
          "screen; this tells the user it did not save, so they can redo it.",
        maxLength: 48,
        placeholders: {
          count: "How many of the user's changes the server refused.",
        },
      },
      "editor.write.refusedDetail": {
        description:
          "Body of that toast: which line, and the server's reason, followed by " +
          "what the user now sees.",
        placeholders: {
          cell: "The line's reference (e.g. 'GEN 1:1') — never translate.",
          reason: "The server's own explanation, in English — never translate.",
        },
      },
      "editor.write.saveSourceFailed": {
        description:
          "The same failure for an edit to the SOURCE text, which only project " +
          "leads can make. Named separately so the user knows which side was lost.",
      },
      "editor.write.sourceEditingClosed": {
        description:
          "Inline error when the user's permission to edit source text was " +
          "withdrawn mid-edit, so the open source editor was closed. It explains " +
          "why the editor vanished; keep the cause-and-effect order.",
      },
      "editor.source.textAria": {
        description:
          "Screen-reader name of the read-only source column of one row — the text " +
          "being translated from.",
      },
      "editor.cellMenu.trigger": {
        description:
          "Screen-reader name of the three-dot button at the top-right of a source " +
          "cell. It opens the one menu holding every action on that cell: copy its " +
          "source text, edit its source text, edit its timestamps, insert a cell " +
          "above or below, remove it.",
        maxLength: 20,
      },
      "editor.cellMenu.copySource": {
        description:
          "Right-click entry on a source cell. Copies that cell's source text to " +
          "the clipboard. Shown to anyone who can see the cell, including someone " +
          "who cannot edit it. Imperative.",
        maxLength: 24,
      },
      "editor.cellMenu.editTimestamps": {
        description:
          "Menu entry that opens a small form for typing this line's start and end " +
          "times. Only on files that run on a clock (subtitles, cue sheets). " +
          "Imperative.",
        maxLength: 24,
      },
      "editor.cellMenu.timestampsFollowsRecordings": {
        description:
          "Why a line's 'Edit timestamps' entry is unavailable: the file's Timing is 'Follows " +
          "recordings', where the source's own times aren't shown. Use the same names as the " +
          "timeline's Timing dropdown.",
      },
      "editor.cellMenu.timingLocked": {
        description:
          "Why the timestamps entry is unavailable: a project-wide setting locks " +
          "imported timings against accidental changes. A full sentence — it is " +
          "shown as a second line inside the menu entry, and in the form itself.",
      },
      "editor.cellMenu.unlockInSettings": {
        description:
          "Button shown to a maintainer when timing is locked. It does NOT unlock " +
          "anything — it takes them to the project settings page where the switch " +
          "lives, because the lock covers the whole project and they should see " +
          "that before changing it. Imperative.",
        maxLength: 40,
      },
      // AQU-2308. Every key gets its own entry: the two refusals carry
      // placeholders, and the rest are short controls in a narrow dialog, so a
      // ceiling is the useful thing to tell a translator.
      "editor.cellMenu.setMilestone": {
        description:
          "Menu entry on a source cell that opens a form for naming a run of lines " +
          "(\"lines 50 to 70 are The storm\"), which then gets its own entry in the " +
          "file's chapter navigator. Only maintainers see it. Imperative, and the " +
          "ellipsis is the house convention for an entry that opens a form rather " +
          "than acting at once.",
        maxLength: 28,
      },
      "editor.setMilestone.title": {
        description:
          "Title of that form. The same words as the menu entry without the " +
          "ellipsis, because the form IS the thing the entry promised.",
        maxLength: 32,
      },
      "editor.setMilestone.description": {
        description:
          "One sentence under the title saying what setting a milestone achieves: " +
          "the named range becomes a row in the list a translator navigates the " +
          "file by, beside the chapters or parts already there.",
      },
      "editor.setMilestone.nameLabel": {
        description:
          "Label of the field holding what to call this range. The name is shown " +
          "exactly as typed wherever the milestone appears.",
        maxLength: 12,
      },
      "editor.setMilestone.namePlaceholder": {
        description:
          "Example text in the empty name field, showing the KIND of name wanted — " +
          "what this stretch of the document is about, not a number. Translate it " +
          "as a plausible name in the target language rather than transliterating.",
        maxLength: 20,
      },
      "editor.setMilestone.startLabel": {
        description:
          "Label of the picker choosing the line the range starts on. \"Line\" is the " +
          "row of the file being translated — a verse, a subtitle cue, a paragraph.",
        maxLength: 14,
      },
      "editor.setMilestone.endLabel": {
        description:
          "Label of the picker choosing the line the range finishes on, inclusive. " +
          "Sits directly under the first-line picker.",
        maxLength: 14,
      },
      "editor.setMilestone.endPlaceholder": {
        description:
          "What the last-line picker shows while nothing is chosen — which happens " +
          "when the person moved the first line past the last. Imperative.",
        maxLength: 24,
      },
      "editor.setMilestone.searchPlaceholder": {
        description:
          "Placeholder in the search box inside either line picker. The list holds " +
          "one row per line of the file, found by its number, its reference or the " +
          "words on it.",
        maxLength: 28,
      },
      "editor.setMilestone.noMatches": {
        description:
          "Shown inside a line picker when nothing in the file matches what was " +
          "typed in its search box.",
        maxLength: 24,
      },
      "editor.setMilestone.save": {
        description:
          "The form's confirm button. Imperative, and it names the thing being made " +
          "rather than saying \"Save\", because nothing existed to save until now.",
        maxLength: 18,
      },
      "editor.setMilestone.backwards": {
        description:
          "Why the range cannot be saved: the last line sits before the first one in " +
          "the file. A full sentence, shown under the pickers.",
      },
      "editor.setMilestone.crossesDivision": {
        description:
          "Why the range cannot be saved: it starts inside a division the FILE " +
          "supplies — a Scripture chapter, a heading's section, a slide, a story — " +
          "and runs out the other side. A milestone may sit inside one of those or " +
          "replace stretches the app invented, but never straddle a real boundary. " +
          "A full sentence, shown under the pickers.",
        placeholders: {
          division: "The division whose edge is crossed, named as the navigator names it — \"Mark 4\", \"Introduction\". Content from the file; never translate it.",
        },
      },
      "editor.setMilestone.overlaps": {
        description:
          "Why the range cannot be saved: some of its lines already belong to " +
          "another hand-set milestone, which is named so the person can go and look " +
          "at it. A full sentence, shown under the pickers. Keep the quotation marks " +
          "— they are what separate a typed name from the sentence around it.",
        placeholders: {
          name: "The clashing milestone's name, exactly as a maintainer typed it. Content; never translate it.",
        },
      },
      "editor.setMilestone.saveFailed": {
        description:
          "Error toast when the milestone could not be written — the device is " +
          "offline, or the server refused it. The form's own checks catch every " +
          "refusal a person can cause, so this is the unexpected case.",
      },
      // AQU-2310: the same form, opened from a row of the chapter navigator to
      // correct a milestone, plus the row's own edit menu.
      "editor.setMilestone.startPlaceholder": {
        description:
          "What the first-line picker shows while nothing is chosen — when the " +
          "form was opened from the navigator's \"New milestone…\" rather than from " +
          "a line. Imperative; pairs with the last-line picker's placeholder.",
        maxLength: 24,
      },
      "editor.setMilestone.blankName": {
        description:
          "Shown under the name field when someone renaming a milestone clears its " +
          "name. The form will not save a blank name, and the milestone keeps the " +
          "name it had. A full sentence.",
      },
      "editor.setMilestone.renameTitle": {
        description:
          "Title of the form when it renames one entry of the file's navigator — a " +
          "milestone a person set, or a division the app numbered itself (\"Part 2\"). " +
          "Keep the quotation marks around the name.",
        placeholders: {
          name: "The entry's current name — typed by a maintainer, or the app's own \"Part 2\". Content; never translate it.",
        },
        maxLength: 40,
      },
      "editor.setMilestone.renameDescription": {
        description:
          "One sentence under that title: only the name changes, and the lines it " +
          "covers stay exactly as they are.",
      },
      "editor.setMilestone.renameSave": {
        description: "The rename form's confirm button. Imperative.",
        maxLength: 18,
      },
      "editor.setMilestone.editRangeTitle": {
        description:
          "Title of the form when it changes which lines a hand-set milestone " +
          "covers. Keep the quotation marks around the name.",
        placeholders: {
          name: "The milestone's current name, exactly as a maintainer typed it. Content; never translate it.",
        },
        maxLength: 40,
      },
      "editor.setMilestone.editRangeDescription": {
        description:
          "One sentence under that title: the person is moving where the milestone " +
          "starts or finishes, and nothing written or recorded on those lines changes.",
      },
      "editor.milestone.rowActions.label": {
        description:
          "Screen-reader name and hover text of the small icon button at the end of " +
          "one row of the chapter navigator. It opens a menu to rename, re-range or " +
          "remove that entry. Only maintainers see it. Keep the quotation marks.",
        placeholders: {
          label: "The row's name — \"Part 2\", or a name a maintainer typed. Content; never translate it.",
        },
      },
      "editor.milestone.rowActions.rename": {
        description:
          "Menu entry on a navigator row that opens a form for giving the entry a new " +
          "name. The ellipsis is the house convention for an entry that opens a form.",
        maxLength: 20,
      },
      "editor.milestone.rowActions.editRange": {
        description:
          "Menu entry on a navigator row that opens a form for changing which lines a " +
          "hand-set milestone covers. \"Range\" is the run of lines from first to last.",
        maxLength: 20,
      },
      "editor.milestone.rowActions.remove": {
        description:
          "Menu entry on a navigator row that removes a hand-set milestone after one " +
          "confirmation. Its lines go back to whatever divided them before; nothing " +
          "written on them is touched.",
        maxLength: 20,
      },
      "editor.milestone.newMilestone": {
        description:
          "Entry at the foot of the chapter navigator's list that opens the form for " +
          "naming a new run of lines, with nothing filled in. Only maintainers see it.",
        maxLength: 28,
      },
      "editor.removeMilestone.title": {
        description: "Title of the confirmation before a hand-set milestone is removed.",
        placeholders: {
          name: "The milestone's name, exactly as a maintainer typed it. Content; never translate it.",
        },
        maxLength: 48,
      },
      "editor.removeMilestone.description": {
        description:
          "Body of that confirmation: removing a milestone only removes the name over " +
          "a run of lines — they fold back into the chapter, or the numbered parts, " +
          "they belonged to — and none of the work on those lines is lost.",
      },
      "editor.removeMilestone.confirm": {
        description: "The confirmation's destructive button.",
        maxLength: 20,
      },
      "editor.removeMilestone.failed": {
        description:
          "Error toast when removing a milestone could not be written — offline, or " +
          "the server refused it. The milestone stays listed.",
      },
      "editor.cellMenu.startLabel": {
        description:
          "Label of the field holding when this line starts. Not bare \"Start\": " +
          "beside a second field it would read as a verb, and it collides with " +
          "the recorder's Start button.",
        maxLength: 14,
      },
      "editor.cellMenu.endLabel": {
        description:
          "Label of the field holding when this line ends. Pairs with the start " +
          "field beside it, so the two must read as a matched pair.",
        maxLength: 14,
      },
      "editor.cellMenu.betweenHint": {
        description:
          "Hint under the timestamp fields giving the START times of the lines " +
          "either side. Those two are the only limit: this line may overlap its " +
          "neighbours as much as it likes, but its start must stay between " +
          "theirs, or the file's order changes. {from} and {to} are timecodes " +
          "like 1:02.500.",
        placeholders: {
          from: "The end of the line BEFORE this one, as a timecode like 1:02.500.",
          to: "The start of the line AFTER this one, as a timecode like 1:04.000.",
        },
      },
      "editor.cellMenu.afterHint": {
        description:
          "The same hint when this is the LAST line, so only the line before " +
          "bounds it. {from} is a timecode.",
        placeholders: {
          from: "The end of the line BEFORE this one, as a timecode like 1:02.500.",
        },
      },
      "editor.cellMenu.beforeHint": {
        description:
          "The same hint when this is the FIRST line, so only the line after " +
          "bounds it. {to} is a timecode.",
        placeholders: {
          to: "The start of the line AFTER this one, as a timecode like 1:04.000.",
        },
      },
      "editor.cellMenu.badTime": {
        description:
          "Error under a timestamp field that cannot be read as a time. The example " +
          "is deliberately the short form people actually type; the field accepts " +
          "longer ones too. Keep the example a plain digits-and-punctuation " +
          "timecode in every language.",
      },
      "editor.cellMenu.startsBeforePrevious": {
        description:
          "Error when the start typed would move this line ABOVE the one before " +
          "it, changing the order of the file. Overlapping that line is fine; " +
          "starting earlier than it is not. {from} is the previous line's start, " +
          "a timecode. Nothing is saved.",
        placeholders: {
          from: "The START of the line before this one, as a timecode like 1:02.500.",
        },
      },
      "editor.cellMenu.startsAfterNext": {
        description:
          "The mirror of the entry above: the start typed would move this line " +
          "BELOW the one after it. {to} is the next line's start, a timecode. " +
          "Nothing is saved.",
        placeholders: {
          to: "The START of the line after this one, as a timecode like 1:04.000.",
        },
      },
      "editor.cellMenu.invertedTimes": {
        description:
          "Error under the timestamp fields when the end is at or before the " +
          "start, which is the one span that cannot mean anything. Nothing is " +
          "saved and what was typed is kept, so the person can see and fix it — " +
          "silently swapping the two fields would be the worse surprise.",
      },
      "editor.cellMenu.saveTimestamps": {
        description:
          "Button that commits the typed start and end times. Imperative, one word.",
        maxLength: 12,
      },
      "editor.source.editText": {
        description:
          "Tooltip and screen-reader name of the pencil that opens the source text " +
          "for editing. Only project leads see it; changing source text propagates " +
          "downstream, so it is deliberately explicit. Imperative.",
        maxLength: 24,
      },
      "editor.source.multiLaneTitle": {
        description:
          "Heading of the dialog that appears before the source editor opens, when " +
          "the project has two or more target languages. A question.",
      },
      "editor.source.multiLaneBody": {
        description:
          "Body of that dialog. Says all lanes share the source, without saying how " +
          "many there are. A change marks each lane's translation for review. The " +
          "translation stays, and so does its approval.",
      },
      "editor.source.multiLaneConfirm": {
        description: "Confirm button of that dialog. Imperative. Opens the source editor.",
        maxLength: 24,
      },
      "editor.source.doneEditing": {
        description:
          "The same pencil's label while the source editor is open; pressing it " +
          "closes the editor. It does not discard anything — edits are already " +
          "committed as the user types.",
        maxLength: 24,
      },
      "editor.source.locked": {
        description:
          "Screen-reader name of the padlock shown where the source pencil would " +
          "be when source text cannot be edited (for example the source is pinned " +
          "to an external repository). The tooltip beside it gives the reason.",
      },
      "editor.source.placeholder": {
        description:
          "Placeholder inside the open source-text editor when the cell has no " +
          "source text. Ends with an ellipsis glyph.",
        maxLength: 20,
      },
      "editor.source.idmlProtected": {
        description:
          "Tooltip on the padlock where the source-edit pencil would be, for a file " +
          "imported from Adobe InDesign. Source text there carries invisible " +
          "position markers that tie it back to the original layout, so editing it " +
          "would break the round-trip. Explain the reason plainly; the user has done " +
          "nothing wrong. 'IDML' is the file-format name and stays as-is.",
      },
      "editor.source.formattingBadge": {
        description:
          "Tiny (9px) amber badge in a row's context line warning that the source " +
          "carries inline formatting (bold, italics) the translation cannot keep. " +
          "Lower-case badge — one word.",
        maxLength: 14,
      },
      "editor.source.formattingLossTooltip": {
        description:
          "Tooltip behind editor.source.formattingBadge. Two sentences: what the " +
          "source has, then the consequence at export time. It is a warning about " +
          "losing styling, not about losing text.",
      },
      "editor.ai.draftBadge": {
        description:
          "AQU-2863: one quiet muted word at the right of a line's header while the " +
          "line's current translation is the one the AI wrote. It goes away once a " +
          "person edits or validates the line. A short noun phrase ('a draft made by " +
          "AI'), not a warning and not an instruction; keep it as short as the English.",
        maxLength: 16,
      },
      "editor.ai.draftBadgeAria": {
        description:
          "Screen-reader name of that badge, spelling out what it marks: text a " +
          "model drafted, which a person still has to review and sign off.",
      },
      "editor.ai.lookingUpExamples": {
        description:
          "Status text while the app searches the project's existing translations " +
          "for similar passages to feed the model, before any drafting begins. " +
          "Trailing ellipsis glyph.",
      },
      "editor.ai.generatingTranslation": {
        description:
          "Status text once the model is actually producing the draft — the step " +
          "after editor.ai.lookingUpExamples. Trailing ellipsis glyph.",
      },
      "editor.ai.signInForTranslations": {
        description:
          "Tooltip on the AI-draft button when nobody is signed in, so no model can " +
          "be called. Imperative — the sign-in is the fix.",
      },
      "editor.ai.setUpToEnable": {
        description:
          "Tooltip on an AI button when the project has no model configured yet; " +
          "clicking opens the setup. 'Set up' is the verb, not the noun 'setup'.",
        maxLength: 26,
      },
      "editor.ai.serviceUnavailable": {
        description:
          "Tooltip when the AI service is configured but currently unreachable. The " +
          "clause after the dash is the reassurance that it is temporary and needs " +
          "no action from the user.",
      },
      "editor.ai.generating": {
        description:
          "Tooltip on an AI button while its request is in flight. Present " +
          "participle, trailing ellipsis glyph.",
        maxLength: 18,
      },
      "editor.ai.translateWithAi": {
        description:
          "Tooltip on the sparkle button that asks the model to draft THIS one " +
          "cell. Imperative.",
        maxLength: 24,
      },
      "editor.ai.draftParagraph": {
        description:
          "Tooltip on the button that drafts every cell of the paragraph in one " +
          "model call, so the sentences read together. The count tells the user the " +
          "scope before they click.",
        placeholders: { count: "Number of cells in the paragraph." },
      },
      "editor.ai.regenerate": {
        description:
          "Tooltip on the refresh button that asks the model for a different draft " +
          "of a cell that already has one. The clause after the dash is the point: " +
          "it produces an alternative, not a correction.",
      },
      "editor.ai.alignStyles": {
        description:
          "Hover tooltip on the last icon in a cell's three-dot menu, on files whose " +
          "layout must round-trip (Adobe InDesign). The button itself shows only an " +
          "icon. It asks the model to move the existing translation into the " +
          "source's bold, italic, and plain runs. It does not write a new " +
          "translation. Also the button's accessible name when the action can run. " +
          "Imperative, two words.",
        maxLength: 16,
      },
      "editor.ai.passToStyleSegments": {
        description:
          "Hover tooltip and accessible name of the arrow button in the bottom " +
          "corner of an InDesign cell. Shown while the translation is still one " +
          "unstyled preview sentence. Clicking it places that sentence into the " +
          "source's bold, italic, and plain runs. Imperative.",
        maxLength: 28,
      },
      "editor.ai.aligningStyles": {
        description:
          "Tooltip and status while Align styles is in flight. Present participle, " +
          "trailing ellipsis glyph. Not a translation draft.",
        maxLength: 22,
      },
      "editor.ai.alignStylesNeedsText": {
        description:
          "Tooltip on Align styles when the cell has no translation yet, so there " +
          "are no words to move into style runs. Imperative — translate first.",
      },
      "editor.ai.alignStylesNeeded": {
        description:
          "Hover tooltip and accessible name of the yellow warning in the " +
          "bottom corner of a cell. Shown after the translator typed into plain " +
          "style runs that the editor draws as one piece of text, when those " +
          "words are not yet sitting in each of the source's runs. Clicking it " +
          "runs Align styles. Keep 'Align styles' identical to editor.ai.alignStyles.",
      },
      "editor.audio.play": {
        description:
          "Tooltip and accessible name of the play button in the row's left " +
          "validation gutter, which plays that line's own recording. Swaps with " +
          "common.pause while it is playing. Imperative.",
        maxLength: 18,
      },
      "editor.audio.noRecordingNote": {
        description:
          "Note that opens on a click of the faded play button in the row's left " +
          "validation gutter, on a line with no recording in a file that has " +
          "audio elsewhere. Says there is nothing to hear here, not that the " +
          "button is broken.",
        maxLength: 44,
      },
      "editor.audio.ariaNoRecording": {
        description:
          "Screen-reader label for that same faded play button. {ref} is the " +
          "line's reference, e.g. 'MRK 4:1'.",
        placeholders: {
          ref: "The cell's reference or fallback row number. Do not translate.",
        },
      },
      "editor.cue.playFrom": {
        description:
          "Tooltip on the action-rail button that starts the file's master " +
          "audio/video from this cell's timecode, rather than playing the cell's own " +
          "recording. 'Cue' is the timed entry.",
        maxLength: 24,
      },
      "editor.cue.pause": {
        description:
          "Tooltip on that same action-rail button while this row's line is the one " +
          "playing: it shows a pause icon, and pressing it stops playback. A verb, " +
          "short like 'Play'.",
        maxLength: 24,
      },
      "editor.expansion.retrievalSupport": {
        description:
          "Name of the expansion tab showing this cell's health: how much evidence " +
          "from the project's own validated translations backs the draft. 'Health' " +
          "is the app-wide name for this signal — use the same word the project " +
          "settings panel uses. Tab labels sit beside an icon and hide on narrow " +
          "screens.",
        maxLength: 22,
      },
      "editor.expansion.endorsements": {
        description:
          "Summary line in the health tab: how many times reviewers have " +
          "endorsed this rendering, and the resulting health score as a percentage. The " +
          "middle dot separates the two figures.",
        placeholders: {
          count:
            "Number of endorsements. Selects the plural form, and the app renders it " +
            "emphasised inside the sentence.",
          percent:
            "Health score 0-100, already rounded, without the % sign — the sign " +
            "belongs to this string, so its glyph and position are yours to choose. " +
            "The number itself is rendered emphasised.",
        },
      },
      "editor.expansion.lowerSupport": {
        description:
          "Advice shown when the health score is below the threshold: " +
          "little comparable material was found, so check the wording carefully. Not " +
          "a claim that the translation is wrong.",
      },
      "editor.expansion.betterSupport": {
        description:
          "Advice shown when the score is healthy. The clause after the dash is " +
          "load-bearing: a good score never removes the need for human review.",
      },
      "editor.btColumn.title": {
        description:
          "Heading of the editor's third text column, after Source and Target: " +
          "each translation rendered back into the source language so a reviewer " +
          "can check the meaning. A standard Bible-translation term.",
        maxLength: 24,
      },
      "editor.btColumn.fill": {
        description:
          "Button in the back-translation column's options: back-translates every " +
          "row on the page that has a translation but no current back-translation.",
        placeholders: {
          count: "How many rows will be back-translated; selects the plural form.",
        },
      },
      "editor.btColumn.progress": {
        description:
          "Progress beside the back-translation column heading while rows are " +
          "being back-translated: how many are still waiting or in progress.",
        placeholders: {
          count: "Rows still to be back-translated; selects the plural form.",
        },
      },
      "editor.bt.label": {
        description:
          "Name of the expansion tab and its heading: the AI's rendering of the " +
          "finished translation back into a language the reviewer reads, used to " +
          "check that the meaning carried over. A standard Bible-translation term.",
        maxLength: 24,
      },
      "editor.bt.explainTooltip": {
        description:
          "Tooltip explaining what a back-translation is and how much to trust it. " +
          "Names both checks (AI and the project's own pairs) and insists neither " +
          "is proof. The caution is the load-bearing half and must survive.",
      },
      "editor.bt.needsAiTooltip": {
        description:
          "Tooltip on the disabled regenerate button when no AI model is available: " +
          "either nobody is signed in, or the project has no model configured. Both " +
          "routes are offered.",
      },
      "editor.bt.regenerateTooltip": {
        description:
          "Tooltip on the enabled regenerate button; it asks the model to " +
          "back-translate the current target text again, replacing the existing " +
          "back-translation. Imperative.",
        maxLength: 28,
      },
      "editor.bt.regenerateAria": {
        description:
          "Screen-reader name of that same regenerate button, naming its object " +
          "explicitly because the icon alone is ambiguous on this panel.",
      },
      "editor.bt.editTooltip": {
        description:
          "Tooltip and screen-reader name of the pencil that opens the " +
          "back-translation for hand-editing, so a reviewer can correct the AI's " +
          "reading. Imperative.",
        maxLength: 26,
      },
      "editor.bt.contributorRequired": {
        description:
          "Tooltip on the disabled pencil when the user's project role is below " +
          "contributor. 'Contributor+' means contributor or any higher role — keep " +
          "the 'or above' sense.",
      },
      "editor.bt.failed": {
        description:
          "Label on the inline error shown inside the back-translation tab when the " +
          "AI request to read the translation back did not complete. The provider's " +
          "own error message is shown beside it.",
      },
      "editor.bt.translateFirst": {
        description:
          "Empty state of the back-translation tab when the cell has no translation " +
          "yet: there is nothing to back-translate. Full sentence.",
      },
      "editor.bt.staleWarning": {
        description:
          "Amber warning inside the back-translation tab: the translation was edited " +
          "after this reading was produced, so the reading may describe older text. " +
          "A Refresh button sits beside it. 'Earlier version' is the trust signal — " +
          "do not soften it into a generic 'out of date'.",
      },
      "editor.bt.emptyPitch": {
        description:
          "Invitation shown when no back-translation exists yet, explaining what the " +
          "feature is for before the user spends a model call on it. Uses standard " +
          "Bible-translation / LQA terminology (literal reverse translation, compare " +
          "to source). One sentence, wrapped at about 34 characters.",
      },
      "editor.bt.readingItBack": {
        description:
          "Label of the generate button while the model is working. Present " +
          "participle parallel to editor.bt.readItBack.",
        maxLength: 28,
      },
      "editor.bt.readItBack": {
        description:
          "Primary button that generates the first back-translation. Standard " +
          "industry noun phrase — same term as the tab label. Imperative.",
        maxLength: 26,
      },
      "editor.bt.needsAiHint": {
        description:
          "Small print under the disabled generate button, offering the two ways to " +
          "make an AI model available. Full sentence.",
      },
      "editor.bt.contributorCanGenerate": {
        description:
          "Small print shown instead of the generate button to a user whose role is " +
          "too low: a teammate with more permission can do it. Neutral, not a " +
          "refusal aimed at the reader.",
      },
      "editor.bt.originAi": {
        description:
          "Quiet provenance chip on a model-produced back-translation. Names the " +
          "source so the user does not mistake it for a human check. A noun phrase.",
        maxLength: 22,
      },
      "editor.bt.originCorrected": {
        description:
          "Quiet provenance chip when a contributor has edited the AI " +
          "back-translation. Signals that a human stands behind this wording.",
        maxLength: 18,
      },
      "editor.bt.freshLabel": {
        description:
          "Quiet reassurance when the reading still describes the translation on " +
          "screen. Opposite of editor.bt.staleWarning. A status, not a button.",
        maxLength: 28,
      },
      "editor.bt.pairsDisagree": {
        description:
          "Heading of the statistical-clue card when the project's statistical " +
          "gloss differs from the AI back-translation. This disagreement is the " +
          "point of the card — keep the contrast.",
      },
      "editor.bt.pairsLive": {
        description:
          "Heading of the live statistical gloss shown before an AI back-translation " +
          "exists. It updates as the translator types. Emphasize project pairs, not " +
          "a model.",
      },
      "editor.bt.usePairsInstead": {
        description:
          "Button that adopts the statistical gloss as the saved back-translation, " +
          "replacing the AI wording. Imperative.",
        maxLength: 18,
      },
      "editor.bt.statisticalGloss": {
        description:
          "Heading of a collapsed section holding a rough word-for-word rendering " +
          "computed from the project's own translated pairs, offered as a " +
          "cross-check on the AI reading. 'Gloss' is the word-by-word sense.",
        maxLength: 24,
      },
      "editor.bt.statisticalGlossSub": {
        description:
          "Muted continuation of the statistical-gloss heading, on the same line. " +
          "The leading dash joins it to the heading, so keep an equivalent " +
          "separator and do not start with a capital.",
      },
      "editor.bt.glossDescriptor": {
        description:
          "AQU-1408. Always-visible one-line descriptor under the statistical-gloss " +
          "heading, saying what KIND of output this is so the reader can tell it " +
          "apart from the AI reading below it. Pairs with editor.bt.aiDescriptor: " +
          "this one is the literal, corpus-derived side. Not a tooltip — it is on " +
          "screen at all times, so keep it to one short sentence.",
      },
      "editor.bt.aiHeading": {
        description:
          "AQU-1408. Heading of the AI back-translation section, which sits below " +
          "the statistical gloss. Same wording as editor.bt.originAi, which labels " +
          "the origin of an individual reading; this one names the section.",
        maxLength: 28,
      },
      "editor.bt.aiDescriptor": {
        description:
          "AQU-1408. Always-visible one-line descriptor under the AI " +
          "back-translation heading, saying what KIND of output this is. Pairs " +
          "with editor.bt.glossDescriptor: this one is the smoothed, model-written " +
          "side. Not a tooltip — keep it to one short sentence.",
      },
      "editor.bt.glossNotEnoughPairs": {
        description:
          "Italic message when the project has too few translated pairs to compute a " +
          "word-for-word gloss. It is a matter of corpus size, not an error.",
      },
      "editor.bt.glossLoading": {
        description: "Progress message while the editor computes a local gloss and alternatives from other translated lines.",
      },
      "editor.bt.glossError": {
        description: "The local calculation failed. Any saved human correction stays visible.",
      },
      "editor.bt.exploreReadings": {
        description: "Button below the interlinear gloss that reveals experimental sentence readings.",
      },
      "editor.bt.semanticPrediction": {
        description: "Heading for a tentative reconstruction of the meaning of the whole sentence. Keep the experimental qualifier.",
      },
      "editor.bt.samePrediction": {
        description: "The experimental sentence prediction repeats the visible gloss, so the editor displays this note instead.",
      },
      "editor.bt.noPrediction": {
        description: "The project provides no sentence prediction yet. Word or phrase options may still appear.",
      },
      "editor.bt.otherSentences": {
        description: "Heading for other possible back-translations of the entire line.",
      },
      "editor.bt.predictionWarning": {
        description: "Reminder to verify participants, amounts and negation in experimental sentence readings. Negatives are words like ‘never’.",
      },
      "editor.bt.phraseReadings": {
        description: "Heading for possible matches between translated expressions and source phrases.",
      },
      "editor.bt.phraseGap": {
        description: "Explain the ellipsis in a phrase match. Keep the … symbol so readers see which mark signals intervening words.",
      },
      "editor.bt.pairedExamples": {
        description: "How often two expressions occur in the same pair of lines. The figures are counts of examples.",
        placeholders: {
          paired: "Number of examples containing both expressions.",
          total: "Number of examples containing the translated expression. Controls the plural.",
        },
      },
      "editor.bt.stableLead": {
        description: "The leading interpretation of this expression stays ahead after a small change in the evidence.",
      },
      "editor.bt.sparseEvidence": {
        description: "Only a few project examples support the leading interpretation.",
      },
      "editor.bt.competingEvidence": {
        description: "Different examples support different interpretations of the same expression.",
      },
      "editor.bt.fragileLead": {
        description: "A small change in the examples could change which interpretation leads.",
      },
      "editor.bt.sharedEvidence": {
        description: "Several possible interpretations rely on the same examples.",
      },
      "editor.bt.translatedWord": {
        description: "The upper line of the interlinear view contains the translation under review.",
      },
      "editor.bt.wordAlternatives": {
        description: "Other possible readings for the selected word or phrase in a popover.",
      },
      "editor.bt.computedGloss": {
        description: "Label for the model’s literal reading beneath the draft, separate from any saved correction.",
      },
      "editor.bt.heatKey": {
        description: "Legend for the single colour scale behind computed glosses. Stronger colour means less support.",
      },
      "editor.bt.inspect": {
        description: "Select either a draft word or its gloss to open the readings for that expression.",
      },
      "editor.bt.support": {
        description: "Accessible score for the literal word or phrase in the interlinear view.",
        placeholders: { amount: "Formatted percentage of model support, including the percent sign." },
      },
      "editor.bt.supportNote": {
        description: "Explain why a large percentage among competing readings does not guarantee a correct translation.",
      },
      "editor.bt.noOtherReadings": {
        description: "The model offered no additional words or phrases at this position.",
      },
      "editor.bt.unscored": {
        description: "No support score for an unresolved word or a word with no separate gloss.",
      },
      "editor.bt.glossDisclaimer": {
        description:
          "Small print under the statistical gloss. Explain that the gloss uses " +
          "local translations, that early results can be rough, and that " +
          "a marker like [?word] means the word remains unresolved.",
      },
      "editor.bt.glossEditTooltip": {
        description:
          "AQU-1408. Tooltip on the pencil that opens the statistical gloss for " +
          "editing. 'Correct' rather than 'edit': the gloss is a computed guess " +
          "and the user is fixing it, not authoring from scratch. Imperative.",
        maxLength: 24,
      },
      "editor.bt.glossEditAria": {
        description:
          "AQU-1408. Accessible name of the same pencil button. Spells out what is " +
          "being corrected, since a screen-reader user has no section heading " +
          "adjacent to the control.",
      },
      "editor.bt.glossCorrected": {
        description:
          "AQU-1408. Small badge beside the statistical-gloss heading when the text " +
          "shown is a human correction rather than the computed gloss. A reader " +
          "who cannot tell the two apart cannot weigh either.",
        maxLength: 26,
      },
      "editor.bt.glossStaleWarning": {
        description:
          "AQU-2736. Amber note above a translator's correction of the statistical gloss when the " +
          "translation has changed since the correction was written. The correction is still shown.",
      },
      "editor.bt.correctedHeading": {
        description:
          "AQU-2736. Heading of the back-translation section, in place of 'AI back-translation', once " +
          "a translator has written or corrected the back-translation by hand.",
        maxLength: 40,
      },
      "editor.bt.correctedDescriptor": {
        description:
          "AQU-2736. One line under the 'Back-translation (by a translator)' heading. Says a person " +
          "wrote it and that automatic back-translation runs do not replace it.",
      },
      "editor.bt.confirmReplaceCorrected": {
        description:
          "AQU-2736. Browser confirm when someone presses Refresh or Regenerate on a back-translation " +
          "a translator wrote by hand. OK replaces it with a new AI back-translation; Cancel keeps it.",
      },
      "editor.bt.glossEditHint": {
        description:
          "AQU-1408. Small print under the gloss edit box. Three points, in order: " +
          "the correction is shared with the project, it also teaches other cells' " +
          "glosses, and an empty box restores the computed gloss. The third point " +
          "is the only discoverable path back, so keep it.",
      },
      "editor.bt.glossContributorRequired": {
        description:
          "AQU-1408. Tooltip on the disabled gloss pencil for a member below " +
          "contributor. Says the required level outright rather than hiding the " +
          "control, so the member knows what to ask for.",
      },
      "editor.bt.alignment": {
        description:
          "Heading of a collapsed section showing which source words correspond to " +
          "which target words. 'Alignment' is the standard term for that pairing.",
        maxLength: 20,
      },
      "editor.bt.alignmentSub": {
        description:
          "Muted continuation of the alignment heading, on the same line. The " +
          "leading dash joins it to the heading; do not start with a capital. The " +
          "slash separates the two sides, named by editor.column.source and " +
          "editor.column.target elsewhere.",
      },
      "editor.transcript.editTooltip": {
        description:
          "Tooltip on the pencil that opens the recording transcript for correction, " +
          "so a Whisper mistake can be fixed without re-transcribing. Imperative.",
        maxLength: 28,
      },
      "editor.transcript.editAria": {
        description:
          "Screen-reader name of that same transcript-edit control, naming the " +
          "object because the icon alone is ambiguous next to regenerate.",
      },
      "editor.transcript.contributorRequired": {
        description:
          "Tooltip on the disabled transcript pencil when the user's role is below " +
          "contributor. Mirror editor.bt.contributorRequired; keep the 'or above' sense.",
      },
      "editor.expansion.recording": {
        description:
          "Name of the expansion tab holding this cell's spoken audio — the human " +
          "recording and any synthesized voice. A noun, beside an icon, hidden on " +
          "narrow screens.",
        maxLength: 18,
      },
      "editor.cell.transcribeShort": {
        description:
          "Link in the recording tab, after 'Not transcribed', that runs speech-to-text " +
          "on the take. The short form of editor.cell.transcribe, without naming the model.",
        maxLength: 16,
      },
      "editor.audio.noAudioYet": {
        description:
          "Empty state of the recording tab: the line has no audio of any kind yet. " +
          "The Record button under it opens the recorder.",
      },
      "editor.audio.recordShort": {
        description:
          "Primary button in the recording tab's empty state; it opens the " +
          "recording modal. Imperative, one word.",
        maxLength: 14,
      },
      "editor.audio.heardLineAt": {
        description:
          "Heading over one recording in the Recording tab that belongs to a " +
          "PAIRED LINE — a line of another file that performs this line, with " +
          "its own place on the film. The timecode range says which one, since " +
          "a line can be paired with more than one.",
        placeholders: {
          range: "The paired line's start and end times, e.g. '1:03.4–1:05.9'. Already formatted.",
        },
      },
      "editor.audio.heardLineShared": {
        description:
          "Warning under a paired line's recording when that one performance " +
          "also covers other lines, so recording a new take or choosing " +
          "another of its takes changes them as well. Count-governed; only shown " +
          "when the count is at least one.",
        placeholders: {
          count: "How many OTHER lines this paired line performs (never zero).",
        },
      },
      "editor.recordingTab.newTake": {
        description:
          "Button in the Recording tab that opens the recorder, where a new take is " +
          "recorded, uploaded or generated. 'Take' as in one recording of a line.",
        maxLength: 14,
      },
      "editor.recordingTab.otherTakes": {
        description:
          "Heading over the list of a line's takes other than the one that plays, in " +
          "the Recording tab. Count-governed.",
        placeholders: { count: "How many other takes the line has. Always 1 or more here." },
        maxLength: 24,
      },
      "editor.recordingTab.splitInto": {
        description:
          "After a take's name when it has been split into pieces on the timeline, e.g. " +
          "'Take 1 · split in 2'. The take is still one recording; the pieces are parts of it. " +
          "Count-governed.",
        placeholders: { count: "How many pieces the take is in. Always 2 or more." },
        maxLength: 24,
      },
      "editor.recordingTab.cutAt": {
        description:
          "Screen-reader name of a line on a take's waveform marking where it was split into " +
          "two pieces (a noun: the cut).",
        maxLength: 20,
      },
      "editor.recordingTab.pieces": {
        description:
          "Heading over the list of a split take's pieces in the Recording tab. A piece is " +
          "one part of a take that was split on the timeline. Count-governed.",
        placeholders: { count: "How many pieces the take is in. Always 2 or more." },
        maxLength: 24,
      },
      "editor.recordingTab.piecesApproved": {
        description:
          "Read-only status beside a split take's name, in the Recording tab and the recorder's " +
          "list of takes. Each piece of the take is approved (validated) on its own, so the " +
          "take says how many of its pieces are, e.g. '2 of 3 pieces approved'. Count-governed.",
        placeholders: {
          approved: "How many of the pieces are approved. 0 up to {count}.",
          count: "How many pieces the take is in. Always 2 or more.",
        },
        maxLength: 32,
      },
      "editor.recordingTab.piecesApprovedShort": {
        description:
          "A shorter form of editor.recordingTab.piecesApproved, shown instead of it when the " +
          "row is too narrow for the whole sentence (the recorder's list of takes is narrow): " +
          "the word 'pieces' is left out, e.g. '2 of 3 approved'. The whole sentence is still " +
          "the hover text and what a screen reader reads. Count-governed.",
        placeholders: {
          approved: "How many of the pieces are approved. 0 up to {count}.",
          count: "How many pieces the take is in. Always 2 or more.",
        },
        maxLength: 20,
      },
      "editor.recordingTab.piecesApprovedTiny": {
        description:
          "The shortest form of editor.recordingTab.piecesApproved, for a row too narrow even " +
          "for editor.recordingTab.piecesApprovedShort: how many pieces of a split take are " +
          "approved, as a fraction, e.g. '2/3'. Keep it as short as the English; change the " +
          "slash only if your language writes fractions differently.",
        placeholders: {
          approved: "How many of the pieces are approved. 0 up to {count}.",
          count: "How many pieces the take is in. Always 2 or more.",
        },
        maxLength: 8,
      },
      "editor.recordingTab.matches": {
        description:
          "Beside a take in the Recording tab: the words heard in the recording (from its " +
          "transcript) are the line's text, ignoring case and punctuation.",
        maxLength: 24,
      },
      "editor.recordingTab.differs": {
        description:
          "Beside a take in the Recording tab: the words heard in the recording differ from " +
          "the line's text by this many words (added, dropped or changed). Count-governed.",
        placeholders: { count: "How many words differ. Always 1 or more." },
        maxLength: 24,
      },
      "editor.recordingTab.stale": {
        description:
          "Beside a take in the Recording tab: the take was transcribed before the line's " +
          "text was edited, so its transcript no longer lines up and should be redone.",
        maxLength: 26,
      },
      "editor.recordingTab.notTranscribed": {
        description:
          "Beside a take in the Recording tab: nobody has transcribed it yet, so there is " +
          "nothing to compare with the text. May be followed by a Transcribe link.",
        maxLength: 20,
      },
      "editor.recordingTab.transcribedOnly": {
        description:
          "Beside a take in the Recording tab that has been transcribed but cannot be checked " +
          "against any text: a paired line (one recorded performance) that says only " +
          "one part of a line split across several, so which words it should say is " +
          "not known.",
        maxLength: 20,
      },
      "editor.recordingTab.noTextToCompare": {
        description:
          "Beside a transcribed take in the Recording tab when the line has no translation yet, " +
          "so there is nothing to compare what the take says with.",
        maxLength: 26,
      },
      "editor.recordingTab.addedTrack": {
        description:
          "Name of an audio track a take sits on, when the track has no name this version of " +
          "the app can read (added by a newer version). Shown before the take's own name, " +
          "e.g. 'Added track · Take 1'.",
        maxLength: 20,
      },
      "editor.recordingTab.nonePlays": {
        description:
          "In the Recording tab, when the line has takes but none of them is chosen to play. " +
          "Points to the list of takes below (each has a button to use it) and to the New " +
          "take button beside this text.",
      },
      "editor.recordingTab.noTakeYet": {
        description:
          "In the Recording tab, under a paired line (a line of another file that performs " +
          "part of this line) that nobody has recorded yet. A New take button sits " +
          "beside it.",
        maxLength: 24,
      },
      "editor.recordingTab.sourceSection": {
        description:
          "Name shown on the audio at the top of the Recording tab when what plays for the " +
          "line is its section of the imported programme audio, not a take anyone made.",
        maxLength: 20,
      },
      "editor.expansion.issues": {
        description:
          "Name of the expansion tab listing translation-rule problems found in this " +
          "cell (a checklist of project conventions), beside a warning icon. Plural " +
          "noun; the tab is disabled when there are none.",
        maxLength: 16,
      },
      "editor.cellLabel.placeholder": {
        description:
          "Placeholder inside the empty cell-label text field, inviting the person to " +
          "type one. The field appears in the top corner of a cell, where the label is " +
          "shown. A short imperative.",
        maxLength: 24,
      },
      "editor.cellLabel.inputAria": {
        description:
          "Screen-reader name of the text field a cell's own label is typed in — a " +
          "short note on the line (a section name, a reviewer's mark). It is not a " +
          "voice or a character.",
      },
      "editor.cellLabel.add": {
        description:
          "Tooltip and accessible name of the tag-icon button in a cell's More actions " +
          "menu, on a cell with no label yet. Clicking it opens a small text field in " +
          "the cell's top corner, where the label will show. A short imperative.",
        maxLength: 24,
      },
      "editor.cellLabel.edit": {
        description:
          "Tooltip and accessible name of the same tag-icon button on a cell that " +
          "already has a label; also the start of the accessible name of the label " +
          "itself, which can be clicked to change it. A short imperative.",
        maxLength: 24,
      },
      "editor.expansion.metadata": {
        description:
          "Name of the expansion tab showing extra untranslated columns that came in " +
          "with the import (reference codes, quotes, tags, attached images). A noun.",
        maxLength: 18,
      },
      "editor.metadata.showOnCells": {
        description:
          "Tooltip and screen-reader name of the checkbox beside one field in a cell's " +
          "Metadata tab. Checking it shows that field's value as a small label on every " +
          "cell in the project that has the field. {key} is the field name as imported " +
          "(e.g. \"Field\"), shown verbatim — do not translate it.",
        placeholders: {
          key: "The metadata field name exactly as imported, e.g. \"Field\". Not translated.",
        },
      },
      // AQU-1759 — split a line at its quotation marks.
      "editor.row.splitAtQuotes": {
        description:
          "Menu entry on a source line (the three-dot menu at its top-right). It cuts the " +
          "line at its quotation marks into separate lines — narration, then each quoted " +
          "speech — so each speaker can be given their own voice. Imperative. \"Quotes\" " +
          "means quotation marks, not citations.",
        maxLength: 24,
      },
      "editor.row.splitNoQuoteReason": {
        description:
          "Second line under that menu entry when it is disabled because the line has no " +
          "quotation, or is one speaker throughout. Full sentence.",
      },
      "editor.row.splitFormattedReason": {
        description:
          "Second line under that menu entry when it is disabled because the source line " +
          "carries rich formatting (styles, links) that splitting would lose. Full sentence.",
      },
      "editor.row.splitMarkupReason": {
        description:
          "Second line under that menu entry when it is disabled because scripture markup " +
          "(e.g. a marker around Jesus' words) starts on one side of a quotation mark and " +
          "ends on the other. Full sentence.",
      },
      "editor.row.splitSourceLockedReason": {
        description:
          "Second line under that menu entry when the person may add lines but may not " +
          "edit source text, which splitting does. Full sentence.",
      },
      "editor.splitQuotes.title": {
        description: "Heading of the dialog that previews a split before it happens. A question.",
      },
      "editor.splitQuotes.description": {
        description:
          "Body of that dialog, above the list of new lines. Explains the purpose (one voice " +
          "per speaker) and that the new lines appear in every target language at once.",
        placeholders: { count: "How many lines the one line becomes. Always two or more." },
      },
      "editor.splitQuotes.narration": {
        description:
          "Small tag beside a new line in the preview list, marking it as the narrator's " +
          "words (outside quotation marks). A noun.",
        maxLength: 16,
      },
      "editor.splitQuotes.quotation": {
        description:
          "Small tag beside a new line in the preview list, marking it as quoted speech " +
          "(inside quotation marks). A noun.",
        maxLength: 16,
      },
      "editor.splitQuotes.translationsNote": {
        description:
          "Note in the dialog about existing translations of the line: every one is marked " +
          "for review. A translation with matching quotation marks is divided between the " +
          "new lines; any other stays whole on the first line.",
      },
      "editor.splitQuotes.multiLaneWarning": {
        description:
          "Warning under that note, shown only when the project has two or more target " +
          "lanes. Says the split changes the source all lanes share, without saying how " +
          "many lanes there are, marks each lane's translation to be done again, and " +
          "keeps each lane's existing voice on the new narration lines.",
      },
      "editor.splitQuotes.recordingsNote": {
        description:
          "Note in the dialog, shown when the line already has recordings: they are not moved " +
          "or deleted.",
      },
      "editor.splitQuotes.confirm": {
        description: "The dialog's confirm button. Imperative.",
        placeholders: { count: "How many lines the one line becomes. Always two or more." },
        maxLength: 28,
      },
      "editor.splitQuotes.doneToast": {
        description: "Toast after a split succeeds.",
        placeholders: { count: "How many lines the one line became." },
      },
      "editor.splitQuotes.keptToast": {
        description:
          "Second toast line after a split, when some languages' translations could not be " +
          "divided automatically and stayed whole on the first line.",
        placeholders: { count: "How many languages' translations stayed whole." },
      },
      "editor.splitQuotes.doneManyToast": {
        description:
          "Toast after splitting several lines of a file at once (every line that holds more " +
          "than one speaker). Both numbers are always two or more.",
        placeholders: {
          rows: "How many lines were split.",
          count: "How many lines they became in total.",
        },
      },
      "editor.splitQuotes.unchangedToast": {
        description:
          "Toast when a split could not even be attempted (the line changed meanwhile, or the " +
          "connection failed). Nothing was written.",
      },
      "editor.splitQuotes.failedToast": {
        description:
          "Toast when the server refused a split; the line has been restored as it was.",
      },
      "editor.splitQuotes.forbiddenToast": {
        description:
          "Toast when the server refused a split for lack of permission; the line has been " +
          "restored as it was.",
      },
      "editor.splitQuotes.castFailedToast": {
        description:
          "Error toast after a split whose lines did change, when the voice copy did not " +
          "save. The new narration lines still need the voice the original line had.",
      },
      // AQU-1422 — hide / show one cell.
      "editor.row.hideCell": {
        description:
          "Menu entry on a source cell that parks the cell: translators stop seeing " +
          "it and exports leave it out, but nothing is deleted. Imperative. Say " +
          "\"cell\", not \"line\" — one hide parks the row in every language at once.",
        maxLength: 18,
      },
      "editor.row.showCell": {
        description:
          "The same menu entry on a cell that is already parked — it brings the cell " +
          "back, with its text, translations, recordings and comments intact. " +
          "Imperative. The opposite of \"Hide cell\"; keep the pair recognisable.",
        maxLength: 18,
      },
      "editor.row.hiddenBadgeTooltip": {
        description:
          "Tooltip on the crossed-out-eye badge drawn on a parked cell, for the source " +
          "editor who has turned on \"Show hidden cells\". States the two consequences " +
          "of hiding. Full sentence with a period.",
      },
      "editor.row.hiddenBadgeAria": {
        description:
          "Screen-reader name of that crossed-out-eye badge. A short noun phrase, not " +
          "a sentence.",
        maxLength: 20,
      },
      "editor.hiddenCells.indicator": {
        description:
          "Compact count in the file header telling a source editor how many of this " +
          "file's cells are parked, e.g. \"3 hidden\". Only they see it. Keep it as " +
          "short as the English — it sits in a crowded toolbar.",
        placeholders: {
          count: "How many cells in this file are hidden. Always one or more — the " +
            "indicator is not drawn at zero.",
        },
        maxLength: 16,
      },
      "editor.hiddenCells.indicatorTooltip": {
        description:
          "Tooltip on that count. Explains what hiding does and reassures the reader " +
          "that nothing was lost. Full sentences with periods.",
        placeholders: {
          count: "How many cells in this file are hidden. Always one or more.",
        },
      },
      "editor.issues.none": {
        description:
          "Reassuring empty state of the Issues tab: no rule was broken in this " +
          "cell. Full sentence with a period.",
      },
      "editor.issues.waived": {
        description:
          "Divider heading above rule problems the team has explicitly decided to " +
          "accept, so they no longer count against the cell. Past participle of " +
          "'to waive' — a deliberate exemption, not something ignored by accident.",
        maxLength: 16,
      },
      "editor.issues.notYetValidated": {
        description:
          "Hover text on a cell whose number is tinted only because confidence " +
          "is still low — no specific check has fired. Explains the tint. One " +
          "sentence, no period.",
      },
      "editor.paragraph.confirmTitle": {
        description:
          "Title of the dialog confirming that the AI should draft every cell of the " +
          "paragraph in one go. A question, so keep the question mark.",
        maxLength: 30,
      },
      "editor.paragraph.confirmAll": {
        description:
          "Body of that dialog when every cell in the paragraph will be drafted. It " +
          "repeats the question and then states the scope. 'As one unit' is the " +
          "selling point: the sentences are drafted together so they read as " +
          "continuous prose.",
        placeholders: { total: "Number of cells in the paragraph." },
      },
      "editor.paragraph.confirmPartial": {
        description:
          "Body of that dialog when some cells are already signed off and will be " +
          "left alone. Three parts: the question, the scope, and the reassurance " +
          "that validated work is not touched.",
        placeholders: {
          draftable: "Number of cells that will actually be drafted.",
          total: "Total number of cells in the paragraph.",
        },
      },
      "editor.paragraph.confirmAction": {
        description:
          "Confirming button of the draft-paragraph dialog. Imperative, and it must " +
          "match the wording of editor.ai.draftParagraph's tooltip closely enough " +
          "that the user recognises the same action.",
        maxLength: 22,
      },
      "editor.navTitle.home": {
        description:
          "Label for the app's root route in the back/forward history popover and " +
          "the workspace tab title.",
        screenshot: "workspace-nav",
        maxLength: 20,
      },
      "editor.navTitle.overview": {
        description:
          "Label for a member-org's '/overview' landing route in the back/forward " +
          "history popover and the workspace tab title.",
        screenshot: "workspace-nav",
        maxLength: 20,
      },
      "editor.navTitle.adminConsole": {
        description: "Label for the platform admin console route.",
        screenshot: "workspace-nav",
        maxLength: 24,
      },
      "editor.navTitle.sharedWithYou": {
        description: "Label for the page listing projects shared with the current user.",
        screenshot: "workspace-nav",
        maxLength: 24,
      },
      "editor.navTitle.archivedProjects": {
        description: "Label for the archived-projects list within an organization.",
        screenshot: "workspace-nav",
        maxLength: 24,
      },
      "editor.navTitle.assignedToMe": {
        description:
          "Label for the list of work assigned to the current user within an organization.",
        screenshot: "workspace-nav",
        maxLength: 24,
      },
      "editor.navTitle.organizationSettings": {
        description:
          "Label for an organization's settings area when no specific section is open.",
        screenshot: "workspace-nav",
        maxLength: 28,
      },
      "editor.navTitle.membersMatrix": {
        description:
          "Label for the organization members matrix — the per-project role grid view.",
        screenshot: "workspace-nav",
        maxLength: 24,
      },
      "editor.navTitle.members": {
        description: "Label for an organization's member list.",
        screenshot: "workspace-nav",
        maxLength: 20,
      },
      "editor.navTitle.team": {
        description: "Label for a single team's page within an organization.",
        screenshot: "workspace-nav",
        maxLength: 16,
      },
      "editor.navTitle.teams": {
        description: "Label for an organization's list of teams.",
        screenshot: "workspace-nav",
        maxLength: 16,
      },
      "editor.navTitle.projectOverview": {
        description:
          "Label for a single project's overview card page, outside the workspace.",
        screenshot: "workspace-nav",
        maxLength: 24,
      },
      "editor.navTitle.editor": {
        description:
          "Label for the translation editor surface within a project workspace.",
        screenshot: "workspace-nav",
        maxLength: 16,
      },
      "editor.navTitle.projectSettings": {
        description: "Label for a project's settings surface within the workspace.",
        screenshot: "workspace-nav",
        maxLength: 24,
      },
      "editor.navTitle.checksAndRules": {
        description: "Label for the project's translation checks & rules surface.",
        screenshot: "workspace-nav",
        maxLength: 24,
      },
      "editor.navTitle.voice": {
        description: "Label for the project's voice/audio production surface.",
        screenshot: "workspace-nav",
        maxLength: 16,
      },
      "editor.navTitle.projectMembers": {
        description: "Label for a project's member list.",
        screenshot: "workspace-nav",
        maxLength: 24,
      },
      "editor.sync.trafficHistory": { description: "Upload and download activity over the past five minutes. Connection history chart accessible name." },
      "editor.sync.replyHistory": { description: "Observed server replies over the past five minutes. Connection history chart accessible name." },
      "editor.sync.fiveMinutesAgo": { description: "5 min ago. Connection history chart caption." },
      "editor.sync.historyHelp": { description: "5-second averages. Gaps mean no reply was measured. History builds while this tab is open. Connection history chart caption." },
      "editor.sync.activityNow": { description: "Column heading for the last five seconds of traffic and latest server reply." },
      "editor.sync.pastFiveMinutes": { description: "Column heading for rolling five-minute transfer totals and average reply time." },
      "editor.sync.serverReply": { description: "Label for elapsed request-to-response time, including server processing; not network ping." },
      "editor.sync.transferredTotal": { description: "Amount of sync payload transferred during the past five minutes.", placeholders: { amount: "Localized byte quantity including unit, e.g. 12 kB." } },
      "editor.sync.averageReply": { description: "Mean observed server reply time over the past five minutes.", placeholders: { time: "Localized duration including ms unit." } },
      "editor.sync.slowestReply": { description: "Longest observed server reply time during the past five minutes.", placeholders: { time: "Localized duration including ms unit." } },
      "editor.sync.replyJustNow": { description: "Freshness label when the last observed server reply arrived under one second ago." },
      "editor.sync.requestCount": { description: "Number of completed sync HTTP requests in the past five minutes, including failures.", placeholders: { count: "Number of observed completed HTTP requests." } },
      "editor.sync.failureCount": { description: "Number of transport failures or HTTP error responses in the past five minutes. Not lost edits.", placeholders: { count: "Number of failed requests; zero is shown as 0 failed." } },
      "editor.sync.replySecondsAgo": { description: "Age of the most recent observed server reply in seconds.", placeholders: { count: "Whole elapsed seconds." } },
      "editor.sync.replyMinutesAgo": { description: "Age of the most recent observed server reply in minutes.", placeholders: { count: "Whole elapsed minutes." } },
      "editor.sync.connection": { description: "Connection popover connection label for observed sync activity." },
      "editor.sync.upload": { description: "Connection popover upload label for observed sync activity." },
      "editor.sync.download": { description: "Connection popover download label for observed sync activity." },
      "editor.sync.responseTime": { description: "Connection popover responseTime label for observed sync activity." },
      "editor.sync.ping": { description: "Tile label in the connection popover for the averaged server reply time.", maxLength: 10 },
      "editor.sync.connectionDetails": { description: "Title of the dialog with full sync telemetry: history chart, totals, request counts." },
      "editor.sync.showDetails": { description: "Accessible name of the (i) button in the connection popover that opens the details dialog." },
      "editor.sync.qualityGood": { description: "Latency band shown beside the median server reply time when replies are under 300 ms.", maxLength: 8 },
      "editor.sync.qualityFair": { description: "Latency band shown beside the median server reply time when replies are between 300 ms and 1 s.", maxLength: 8 },
      "editor.sync.qualitySlow": { description: "Latency band shown beside the median server reply time when replies are 1 s or longer.", maxLength: 8 },
      "editor.sync.noActivity": { description: "Connection popover noActivity label for observed sync activity." },
      "editor.sync.waitingForActivity": { description: "Connection popover waitingForActivity label for observed sync activity." },
      "editor.sync.activityHelp": { description: "Plain-language explanation of passively observed sync payload rates and request response times." },
      "editor.sync.live": {
        description:
          "Label of the per-file sync status chip in the editor header when the " +
          "websocket connection to the sync server is up and the initial sync has " +
          "completed. A state adjective beside a colored dot.",
        maxLength: 12,
      },
      "editor.sync.liveTooltip": {
        description: "Tooltip/aria-label of the sync chip in the editor.sync.live state.",
      },
      "editor.sync.syncing": {
        description:
          "Label of the sync status chip while queued local edits are still being " +
          "sent to the server and no attempt has failed yet. A state adjective " +
          "beside a colored dot.",
        maxLength: 12,
      },
      "editor.sync.syncingTooltip": {
        description: "Tooltip/aria-label of the sync chip in the editor.sync.syncing state.",
      },
      "editor.sync.retrying": {
        description:
          "Label of the sync status chip when queued local edits exist and the last " +
          "attempt to send them failed; the app keeps retrying automatically.",
        maxLength: 12,
      },
      "editor.sync.retryingTooltip": {
        description: "Tooltip/aria-label of the sync chip in the editor.sync.retrying state.",
      },
      "editor.sync.reconnecting": {
        description:
          "Label of the sync status chip when the browser is online but the live " +
          "websocket connection to the sync server is currently closed and being re-established.",
        maxLength: 14,
      },
      "editor.sync.reconnectingTooltip": {
        description: "Tooltip/aria-label of the sync chip in the editor.sync.reconnecting state.",
      },
      "editor.sync.connecting": {
        description:
          "Label of the sync status chip while the websocket connection to the sync " +
          "server is being established.",
        maxLength: 16,
      },
      "editor.sync.connectingTooltip": {
        description: "Tooltip/aria-label of the sync chip in the editor.sync.connecting state.",
      },
      "editor.sync.offline": {
        description:
          "Label of the sync status chip after a previously-live connection has " +
          "dropped and the app is retrying with backoff.",
        maxLength: 12,
      },
      "editor.sync.offlineTooltip": {
        description: "Tooltip/aria-label of the sync chip in the editor.sync.offline state.",
      },
      "editor.sync.paused": {
        description:
          "Label of the sync status chip when the connection was deliberately " +
          "dropped because the browser tab is hidden — resumes automatically when " +
          "the user returns to the tab. Distinct from autopilot.status.paused, " +
          "which is an autopilot run a person paused; this is the app pausing an " +
          "idle connection, not a person pausing work.",
        maxLength: 12,
      },
      "editor.sync.pausedTooltip": {
        description: "Tooltip/aria-label of the sync chip in the editor.sync.paused state.",
      },
      "editor.sync.noFileOpen": {
        description:
          "Label of the sync status chip when there is nothing open to sync yet — " +
          "no session, no project/file selected, or sync turned off.",
        maxLength: 16,
      },
      "editor.sync.noFileOpenTooltip": {
        description: "Tooltip/aria-label of the sync chip in the editor.sync.noFileOpen state.",
      },
      "editor.outbox.backlogLabel": {
        description:
          "Short chip text when queued local writes are retrying but have failed " +
          "several times in a row (not yet permanent failures).",
        maxLength: 16,
      },
      "editor.outbox.queuedLabel": {
        description:
          "Short chip text showing how many local writes are queued to sync to the " +
          "server. Same implicit-noun shape as editor.outbox.failedLabel.",
        placeholders: { count: "Number of local writes waiting to sync." },
        maxLength: 16,
      },
      "editor.outbox.syncedLabel": {
        description:
          "Short chip text when the outbox is empty — everything has synced. " +
          "Always visible (not just on failure) so the chip doubles as reassurance.",
        maxLength: 12,
      },
      "editor.outbox.failedTooltip": {
        description:
          "Tooltip/aria-label of the outbox chip in its failed state. Full " +
          "sentence(s); the second sentence is the same 'click to inspect' " +
          "invitation on every outbox tooltip.",
        placeholders: { count: "Number of writes that permanently failed to sync." },
      },
      "editor.outbox.backlogTooltip": {
        description:
          "Tooltip/aria-label of the outbox chip in its backlog (retrying) state. " +
          "Reassures that edits are safe locally before inviting a click.",
      },
      "editor.outbox.queuedTooltip": {
        description:
          "Tooltip/aria-label of the outbox chip in its queued state.",
        placeholders: { count: "Number of local writes waiting to sync." },
      },
      "editor.outbox.savedLocallyLabel": {
        description:
          "Short chip text (Tauri desktop) when edits are saved in the on-device " +
          "offline store but the server is unreachable, so they are not uploaded yet.",
        placeholders: { count: "Number of edits saved on this device but not uploaded." },
        maxLength: 16,
      },
      "editor.outbox.savedLocallyTooltip": {
        description: "Tooltip/aria-label of the outbox chip in its saved-on-this-device (offline) state.",
        placeholders: { count: "Number of edits saved on this device but not uploaded." },
      },
      "editor.outbox.syncTimes": {
        description:
          "Appended to the outbox chip tooltip for a project downloaded for offline use: " +
          "when this device last uploaded and last downloaded changes.",
        placeholders: {
          upload: "Relative time like '5 minutes ago', or editor.outbox.never.",
          download: "Relative time like '5 minutes ago'.",
        },
      },
      "editor.outbox.never": {
        description: "Stands in for a time in editor.outbox.syncTimes when nothing was ever uploaded.",
      },
      "editor.outbox.allSavedLabel": {
        description:
          "Short chip text beside a red 'Offline' mark when nothing is waiting to upload. Takes the place of " +
          "'Synced', which read as a contradiction next to 'Offline'.",
        maxLength: 12,
      },
      "editor.outbox.allSavedTooltip": {
        description: "Tooltip/aria-label of the outbox chip while offline with an empty queue.",
      },
      "editor.outbox.syncedTooltip": {
        description:
          "Tooltip/aria-label of the outbox chip when the queue is empty.",
      },
      "editor.outbox.notSavingLabel": {
        description:
          "Short chip text (desktop app only) when edits are no longer being " +
          "saved on this device at all. Replaces 'Synced' so the chip never " +
          "reassures while work is being lost. Alarming but factual.",
        maxLength: 12,
      },
      "editor.outbox.notSavingTooltip": {
        description:
          "Tooltip/aria-label of the outbox chip in its not-saving state. Full " +
          "sentences; tells the user what's wrong and the one fix (restart the app).",
      },
      // AQU-646, keyed 2026-08-20 — the audio-VTT import dialog, the character-
      // sheet import dialog, the character-check drawer and the pairing drawer.
      // Only the classes that require their own entry (a `{placeholder}` to
      // explain, or a count-governed `plural()`); the rest of that batch
      // inherits the namespace description above.
      "editor.timeline.audioVttDescription": {
        description:
          "Explanatory paragraph under the title of the 'import an audio VTT' " +
          "dialog. Says what the import adds (a read-only track of the film's " +
          "spoken dialogue, named 'Source cues' on the timeline) and, just as " +
          "importantly, what it does NOT touch.",
        placeholders: {
          fileName: "Name of the text file the track attaches to, e.g. 'ep101.vtt'. Content — never translate it.",
        },
      },
      "editor.timeline.audioVttCueSummary": {
        description:
          "One line under the picked file's name summarising what was read out of " +
          "it: how many cues, and the stretch of film they cover. Not a sentence.",
        placeholders: {
          count: "Number of timed cues found in the file.",
          span: "The stretch the cues cover, already formatted as two clock times joined by an en dash, e.g. '0:00 – 45:12'.",
        },
      },
      "editor.timeline.audioVttRepairedShortForm": {
        description:
          "Note under the file summary: some timestamps were written in a short " +
          "form and were read as minutes and seconds rather than hours and minutes.",
        placeholders: { count: "Number of timestamps read that way." },
      },
      "editor.timeline.audioVttStrippedTags": {
        description:
          "Note under the file summary: styling markup inside the cues was " +
          "discarded, keeping only the words.",
        placeholders: { count: "Number of cues that had formatting removed." },
      },
      "editor.timeline.audioVttDroppedCues": {
        description:
          "Note under the file summary: some cues had a timestamp but no words, so " +
          "they were left out.",
        placeholders: { count: "Number of cues skipped for having no text." },
      },
      "editor.timeline.audioVttTimebaseFyi": {
        description:
          "Quiet one-line note in the import dialog when a timing correction was " +
          "detected and will be applied automatically. Informational only — there " +
          "is no choice to make and no technical detail to convey.",
        placeholders: {
          fileName: "Name of the text file the cues will be lined up with. Content — never translate it.",
        },
      },
      "editor.timeline.audioVttReconcileNoop": {
        description:
          "Shown when the picked file holds exactly the cues the timeline already " +
          "has, on the same timings: there is simply nothing to do.",
        placeholders: { count: "Number of cues, which is the same on both sides." },
      },
      "editor.timeline.audioVttKeptOfTotal": {
        description:
          "Bold fraction naming how many of the incoming cues are ones the " +
          "timeline already has. Not a sentence — it opens a longer one.",
        placeholders: {
          kept: "Number of cues that already exist and are kept.",
          total: "Number of cues in the file being imported.",
        },
      },
      "editor.timeline.audioVttReconcileKept": {
        description:
          "What an update does to the cues already on the timeline: they keep " +
          "their identity, and therefore their recordings and their subtitle " +
          "pairings. The sentence may be continued by further clauses.",
        placeholders: {
          kept: "The bold fraction, already phrased as '540 of 550 cues'.",
        },
      },
      "editor.timeline.audioVttKeptIncluding": {
        description:
          "Clause appended to the previous sentence when recordings hang off the " +
          "kept cues — the thing people most want to know survives. Opens with an " +
          "em dash because it continues the sentence before it.",
        placeholders: {
          takes: "The number of recordings, already phrased as '12 recordings' and shown in bold.",
        },
      },
      "editor.timeline.audioVttRecordingCount": {
        description:
          "A count of recorded takes, shown in bold inside a longer sentence. " +
          "Just the number and the noun.",
        placeholders: { count: "Number of recordings." },
      },
      "editor.timeline.audioVttRetimeShift": {
        description:
          "Clause appended to the update summary when some kept cues move in " +
          "time. States the largest move, so the reader can judge whether it matters.",
        placeholders: {
          count: "Number of cues whose timing changes.",
          seconds: "The biggest move in seconds, already rounded to one decimal place.",
        },
      },
      "editor.timeline.audioVttCreates": {
        description:
          "Part of the update summary: cues in the picked file that the timeline " +
          "does not have yet and that will be added.",
        placeholders: { count: "Number of cues being added." },
      },
      "editor.timeline.audioVttDeletes": {
        description:
          "Part of the update summary: cues the timeline has that the picked file " +
          "no longer contains, and which will therefore be taken away.",
        placeholders: { count: "Number of cues being removed." },
      },
      "editor.timeline.audioVttOrphanLead": {
        description:
          "Bold warning clause: recordings are attached to cues that this update " +
          "would remove. Not a sentence — the consequence follows it.",
        placeholders: { count: "Number of recordings sitting on cues that are going away." },
      },
      "editor.timeline.audioVttOrphanWarning": {
        description:
          "The full warning about recordings attached to cues an update would " +
          "remove. Says plainly that the audio is kept but nothing will be able to " +
          "reach it — 'lost' and 'out of reach' call for different amounts of nerve.",
        placeholders: {
          lead: "The bold opening clause, already phrased as '3 recordings sit on a cue that is going away'.",
        },
      },
      "editor.timeline.audioVttRemoveLead": {
        description:
          "The question asked by the second step of removing the Source cues track " +
          "(the timeline row of the film's cues), naming the file and what goes with the track.",
        placeholders: {
          fileName: "Name of the text file losing its Source cues track. Content — never translate it.",
          count: "Number of cues that would be removed.",
        },
      },
      "editor.timeline.audioVttRemoveTakesLead": {
        description:
          "Bold clause in the removal confirmation: recordings are attached to the " +
          "cues being removed. Not a sentence — the consequence follows it.",
        placeholders: { count: "Number of recordings attached to the cues." },
      },
      "editor.timeline.audioVttRemoveTakes": {
        description:
          "The consequence of removing cues that carry recordings: the audio is " +
          "retained on the server but nothing in the app could show it again.",
        placeholders: {
          lead: "The bold opening clause, already phrased as '7 recordings sit on those cues'.",
        },
      },
      "editor.timeline.audioVttUpdateCues": {
        description:
          "Confirm button of the audio-VTT dialog when the import will UPDATE the " +
          "cues already on the timeline rather than create a new track.",
        placeholders: { count: "Number of cues that will be updated." },
      },
      "editor.timeline.audioVttImportCues": {
        description:
          "Confirm button of the audio-VTT dialog when the import will create the " +
          "track for the first time.",
        placeholders: { count: "Number of cues that will be imported." },
      },
      "editor.timeline.subtitleSourceDescription": {
        description:
          "Explanatory line under the Extract subtitles dialog's title: where the " +
          "cues come from (the subtitle file that came with the clip) and which " +
          "file they will land on.",
        placeholders: {
          fileName: "Name of the time-ordered file the cues will be written to, e.g. 'survival-ep1'. Content — never translate it.",
        },
      },
      "editor.timeline.subtitleSourceCueSummary": {
        description:
          "One line under the picked file's name summarising what was read out of " +
          "it: how many cues, and the stretch of the clip they cover. Not a sentence.",
        placeholders: {
          count: "Number of cues found in the sidecar file.",
          span: "The stretch the cues cover, already formatted as two clock times joined by an en dash, e.g. '0:00 – 45:12'.",
        },
      },
      "editor.timeline.subtitleSourceCueSummaryUntimed": {
        description:
          "The same summary line for a sidecar whose cues carry no timings at all, " +
          "so there is no stretch of the clip to name.",
        placeholders: { count: "Number of cues found in the sidecar file." },
      },
      "editor.timeline.subtitleSourceRepairedShortForm": {
        description:
          "Note under the file summary: some timestamps were written in a short " +
          "form and were read as minutes and seconds rather than hours and minutes.",
        placeholders: { count: "Number of timestamps that were read that way." },
      },
      "editor.timeline.subtitleSourceUntimedCues": {
        description:
          "Note under the file summary: some cues have no timing, so they import " +
          "as translatable rows but cannot be placed on the timeline.",
        placeholders: { count: "Number of cues with no timing." },
      },
      "editor.timeline.subtitleSourceImportCues": {
        description:
          "Confirm button of the Extract subtitles dialog once a file is picked, " +
          "naming how many cues will be written. Short — it sits beside Cancel.",
        maxLength: 24,
        placeholders: { count: "Number of cues that will be written." },
      },
      "editor.timeline.subtitleSourceDone": {
        description:
          "Success toast after the cues have been written, naming how many landed " +
          "and on which file.",
        placeholders: {
          count: "Number of cues written.",
          fileName: "Name of the file they landed on. Content — never translate it.",
        },
      },
      "editor.timeline.subtitleSourceFailed": {
        description:
          "Failure toast when writing the cues did not finish. Ends with the " +
          "underlying error, which is not translated.",
        placeholders: {
          reason: "The underlying error message, in English. Never translate the substituted value.",
        },
      },
      "editor.timeline.charactersSubtitleLines": {
        description:
          "A count of subtitle lines, used as a fragment inside longer sentences " +
          "about how many lines already carry a character name.",
        placeholders: { count: "Number of subtitle lines." },
      },
      "editor.timeline.charactersHeardLines": {
        description:
          "A count of cues — timed lines of speech on the file's audio track — used " +
          "as a fragment inside longer sentences.",
        placeholders: { count: "Number of cues." },
      },
      "editor.timeline.charactersBothSides": {
        description:
          "Joins the two counts when both sides of the script have characters, " +
          "e.g. '637 subtitle lines and 548 cues'. Only the conjunction and " +
          "the order belong to the translator.",
        placeholders: {
          subtitle: "The subtitle-side count, already phrased as '637 subtitle lines'.",
          audio: "The audio-side count, already phrased as '548 cues'.",
        },
      },
      "editor.timeline.charactersImportedSummary": {
        description:
          "Explanatory paragraph of the characters dialog once at least one sheet " +
          "has been imported: what is already there, and the two things that can " +
          "be done about it.",
        placeholders: {
          summary: "What is already there, already phrased as e.g. '637 subtitle lines and 548 cues'.",
        },
      },
      "editor.timeline.charactersImportHint": {
        description:
          "Explanatory paragraph of the characters dialog before anything has been " +
          "imported: what the spreadsheet has to look like and how its rows are " +
          "matched to the file's lines.",
        placeholders: {
          fileName: "Name of the file gaining characters. Content — never translate it.",
        },
      },
      "editor.timeline.charactersWrongKindAudio": {
        description:
          "Refusal shown when the sheet picked under the AUDIO button is really " +
          "the subtitle sheet — its rows line up with the subtitles instead. Says " +
          "outright that the other button will work, because nothing is wrong " +
          "with the file.",
        placeholders: {
          sheet: "Which sheet this actually is, already phrased as 'subtitle character sheet' and shown in bold.",
        },
      },
      "editor.timeline.charactersWrongKindSubtitle": {
        description:
          "Refusal shown when the sheet picked under the SUBTITLE button is really " +
          "the audio sheet — its rows line up with the cues instead. Says " +
          "outright that the other button will work, because nothing is wrong " +
          "with the file.",
        placeholders: {
          sheet: "Which sheet this actually is, already phrased as 'audio character sheet' and shown in bold.",
        },
      },
      "editor.timeline.charactersMismatchLeadAudio": {
        description:
          "Bold opening of the refusal when rows of an AUDIO character sheet match " +
          "no cue in the file. Not a sentence — the rest follows after a dash.",
        placeholders: {
          count: "Number of spreadsheet rows that matched nothing.",
          fileName: "Name of the file the sheet was checked against. Content — never translate it.",
        },
      },
      "editor.timeline.charactersMismatchLeadSubtitle": {
        description:
          "Bold opening of the refusal when rows of a SUBTITLE character sheet " +
          "match no line in the file. Not a sentence — the rest follows after a dash.",
        placeholders: {
          count: "Number of spreadsheet rows that matched nothing.",
          fileName: "Name of the file the sheet was checked against. Content — never translate it.",
        },
      },
      "editor.timeline.charactersMismatch": {
        description:
          "The full refusal when a character sheet's rows match nothing: it almost " +
          "always means the spreadsheet belongs to a different episode. Ends by " +
          "reassuring that nothing was written.",
        placeholders: {
          lead: "The bold opening clause naming how many rows matched nothing and in which file.",
          row: "The number of the first spreadsheet row that matched nothing, so it can be looked up.",
        },
      },
      "editor.timeline.charactersAssignedLeadAudio": {
        description:
          "Bold clause in the go-ahead summary for an AUDIO character sheet: how " +
          "many cues gain a character. Not a sentence.",
        placeholders: { count: "Number of cues that will be given a character." },
      },
      "editor.timeline.charactersAssignedLeadSubtitle": {
        description:
          "Bold clause in the go-ahead summary for a SUBTITLE character sheet: how " +
          "many lines gain a character. Not a sentence.",
        placeholders: { count: "Number of lines that will be given a character." },
      },
      "editor.timeline.charactersAssignedSummary": {
        description:
          "The go-ahead summary of a character import: how many lines are affected, " +
          "how many distinct people appear, and that the camera column comes across too.",
        placeholders: {
          lead: "The bold opening clause, already phrased as e.g. '548 cues get a character'.",
          people: "How many different characters appear across the sheet.",
        },
      },
      "editor.timeline.charactersBlankRows": {
        description:
          "Note in the go-ahead summary: these spreadsheet rows name no character, " +
          "so importing changes nothing on their lines. Ends with a colon; the rows are listed under it.",
        placeholders: { count: "Number of spreadsheet rows with no character name." },
      },
      "editor.timeline.charactersBlankRow": {
        description:
          "Start of one entry in the list of rows with no character. The row's own words follow it.",
        placeholders: { row: "Row number in the spreadsheet." },
      },
      "editor.timeline.charactersBlankRowsMore": {
        description: "Last entry in the list of rows with no character, when it is cut short.",
        placeholders: { count: "How many more rows there are that are not listed." },
      },
      "editor.timeline.charactersWithoutRowAudio": {
        description:
          "Note in the go-ahead summary for an AUDIO sheet: cues the " +
          "spreadsheet says nothing about are left exactly as they are.",
        placeholders: { count: "Number of cues absent from the sheet." },
      },
      "editor.timeline.charactersWithoutRowSubtitle": {
        description:
          "Note in the go-ahead summary for a SUBTITLE sheet: lines the " +
          "spreadsheet says nothing about are left exactly as they are.",
        placeholders: { count: "Number of lines absent from the sheet." },
      },
      "editor.timeline.charactersTimecodeRate": {
        description:
          "Note in the go-ahead summary of the character-sheet import: the sheet wrote its times as video timecode (hours:minutes:seconds:frame), and Aquilla found the frame rate at which they line up with the file's lines.",
        placeholders: { rate: "The frame rate, as a number such as 24, 25 or 23.976. Do not translate it." },
      },
      "editor.timeline.charactersTimecodeNoRate": {
        description:
          "Note in the go-ahead summary of the character-sheet import: the sheet wrote its times as video timecode, but at no common frame rate do they line up with the file's lines (the file may have been re-timed or converted wrongly), so the rows were matched by their wording instead.",
      },
      "editor.timeline.charactersFilledByPosition": {
        description:
          "Note in the go-ahead summary: some rows did not match their line on " +
          "timestamp, but the lines on either side did, so their place in the order " +
          "settles it.",
        placeholders: { count: "Number of rows matched by their position rather than their timestamp." },
      },
      "editor.timeline.charactersCameraDisagreements": {
        description:
          "Warning in the go-ahead summary: the sheet's Camera column and the " +
          "camera angle written into the character name say different things. " +
          "States which one is used.",
        placeholders: { count: "Number of rows where the two disagree." },
      },
      "editor.timeline.charactersPickHint": {
        description:
          "Small print under the two file-picking buttons, describing the shape of " +
          "the spreadsheet and the file types accepted. '.xlsx' and '.csv' are file " +
          "extensions — never translate them.",
        placeholders: {
          fileName: "Name of the file gaining characters. Content — never translate it.",
        },
      },
      "editor.timeline.charactersAlreadyHave": {
        description:
          "Reminder beside the file-picking buttons that characters are already " +
          "present, so picking a sheet will replace a side rather than fill an " +
          "empty one.",
        placeholders: {
          summary: "What is already there, already phrased as e.g. '637 subtitle lines and 548 cues'.",
        },
      },
      "editor.timeline.charactersClearSubtitleBody": {
        description:
          "The consequence spelled out in the 'clear the subtitle characters' " +
          "confirmation. Says outright that hand corrections go too, because this " +
          "empties the field rather than undoing the import.",
        placeholders: { count: "Number of lines that would be emptied." },
      },
      "editor.timeline.charactersClearAudioBody": {
        description:
          "The consequence spelled out in the 'clear the cue characters' " +
          "confirmation. A following sentence says what those lines will show instead.",
        placeholders: { count: "Number of cues that would be emptied." },
      },
      "editor.timeline.charactersAssignCount": {
        description:
          "Confirm button of the characters dialog once a sheet has been read and " +
          "accepted, naming how many lines it will write to.",
        placeholders: { count: "Number of lines that will be given a character." },
      },
      "editor.timeline.characterCheckSpeakerSettled": {
        description:
          "Small note on a half-decided row of the character-check drawer: the " +
          "speaker question has been answered, and this is the answer that was " +
          "NOT taken — kept visible so the decision can be reversed.",
        placeholders: { rejected: "The character name that was set aside. Content — never translate it." },
      },
      "editor.timeline.characterCheckCameraSettled": {
        description:
          "Small note on a half-decided row of the character-check drawer: the " +
          "camera question has been answered, and this is the answer that was NOT " +
          "taken — kept visible so the decision can be reversed.",
        placeholders: { rejected: "The camera state that was set aside, e.g. 'on' or 'off', already translated." },
      },
      "editor.timeline.characterCheckSaving": {
        description:
          "Progress text beside a spinner in the character-check drawer's header " +
          "while decisions are being written one at a time. Deliberately counted " +
          "rather than a bare spinner, because a long run reads as hung.",
        placeholders: {
          done: "How many writes have finished.",
          total: "How many writes there are in all.",
        },
      },
      "editor.timeline.characterCheckToCheck": {
        description:
          "Counter in the character-check drawer's header: how many disagreements " +
          "are still open. Lower case — it sits beside the drawer's title.",
        placeholders: { count: "Number of open disagreements." },
      },
      "editor.timeline.characterCheckNamesTitle": {
        description:
          "Heading of the section listing lines whose two character sheets name " +
          "different speakers, with the count after a middle dot.",
        placeholders: { count: "Number of lines in this section." },
      },
      "editor.timeline.characterCheckCameraTitle": {
        description:
          "Heading of the section listing lines whose two character sheets " +
          "disagree about the camera, with the count after a middle dot.",
        placeholders: { count: "Number of lines in this section." },
      },
      "editor.timeline.characterCheckBulkConfirm": {
        description:
          "The 'are you sure' before applying one sheet's camera answer to every " +
          "disputed line at once. Reassures that each one stays reversible.",
        placeholders: {
          side: "Which sheet's answer would be used — the lower-case word 'subtitle' or 'audio', matching the two column headings.",
          count: "Number of lines the sweep would settle.",
        },
      },
      "editor.timeline.characterCheckBulkGo": {
        description:
          "The button that carries out the bulk camera decision. Short on purpose " +
          "— the drawer is narrow and the column headings above carry the meaning.",
        placeholders: {
          side: "Which sheet's answer wins — the lower-case word 'subtitle' or 'audio', matching the two column headings.",
        },
      },
      "editor.timeline.characterCheckBulkAll": {
        description:
          "Label in front of the two bulk-decision buttons, naming how many lines " +
          "they would settle. Ends with a colon because the buttons follow it.",
        placeholders: { count: "Number of lines the bulk buttons would settle." },
      },
      "editor.timeline.characterCheckShared": {
        description:
          "A statement of fact rather than a job: some lines cover several lines " +
          "of the other file at once, so no single character name could be right for all " +
          "of them. Ends by saying plainly that there is nothing to do.",
        placeholders: { count: "Number of pairings in this situation." },
      },
      "editor.timeline.characterCheckResolvedToggle": {
        description:
          "The collapsed section holding settled disagreements, with its count " +
          "after a middle dot. Clicking it opens the list.",
        placeholders: { count: "Number of settled disagreements." },
      },
      "editor.timeline.characterCheckResetConfirm": {
        description:
          "The 'are you sure' before undoing every settled disagreement at once. " +
          "Says that both original answers come back and that nothing is destroyed.",
        placeholders: { count: "Number of settled disagreements that would be reopened." },
      },
      "editor.timeline.cueLinkToReview": {
        description:
          "Counter in the pairing drawer's header: how many pairings are worth a " +
          "look. Lower case — it sits beside the drawer's title.",
        placeholders: { count: "Number of pairings worth reviewing." },
      },
      "editor.timeline.cueLinkOrphanCues": {
        description:
          "A collapsed count at the foot of the pairing drawer: lines of the open " +
          "file with no line of the other (referenced) file anywhere near them, which " +
          "is usually nothing to act on. Clicking it lists them.",
        placeholders: { count: "Number of lines of the open file with nothing nearby." },
      },
      "editor.timeline.cueLinkOrphanText": {
        description:
          "A collapsed count at the foot of the pairing drawer: lines of the other " +
          "(referenced) file with no line of the open file anywhere near them. " +
          "Clicking it lists them.",
        placeholders: { count: "Number of lines of the other file with nothing nearby." },
      },
      // AQU-2426: importing and splitting recordings.
      "editor.splitLines.notSplitYet": { description: "Short notice on a recording over a minute long that is still one line, in the Text view and inside its clip on the timeline. 'Lines' are the file's rows.", maxLength: 40 },
      "editor.splitLines.transcribe": { description: "Small button beside 'Not split into lines yet': transcribe the recording and split it at sentences; a dialog shows the cost first.", maxLength: 20 },
      "editor.splitLines.splitAtPauses": { description: "Small button beside 'Not split into lines yet': split the recording into lines at its pauses straight away (free, can be undone).", maxLength: 24 },
      "editor.splitLines.whyNot": { description: "Accessible label of the (i) beside a greyed 'Transcribe…' (screen readers only); a click opens the reason." },
      "editor.splitLines.menuItem": { description: "Menu item on a source recording (its clip's ⋯ menu on the timeline, and its line's ⋮ menu in the Text view): open the dialog that splits it into several lines.", maxLength: 32 },
      "editor.splitLines.clipDetails": { description: "First, greyed line of a source recording clip's ⋯ menu: what the clip is and how long.", placeholders: { length: "The clip's length, e.g. '0:40'." } },
      "editor.splitLines.clipMenuLabel": { description: "Accessible name of the ⋯ button on a source recording clip on the timeline (screen readers only)." },
      "editor.splitLines.title": { description: "Title of the Split into lines dialog.", placeholders: { name: "The recording's name, e.g. 'Ruth 1 intro.m4a'." } },
      "editor.splitLines.description": { description: "Description under the Split into lines dialog's title." },
      "editor.splitLines.where": { description: "Label above the two choices of where to split a recording.", maxLength: 32 },
      "editor.splitLines.atPauses": { description: "Choice in the Split into lines dialog: cut the recording wherever the speaker stops.", maxLength: 32 },
      "editor.splitLines.atPausesHint": { description: "One line under the 'At pauses' choice." },
      "editor.splitLines.atSentences": { description: "Choice in the Split into lines dialog: transcribe the recording first, then cut it at sentence ends and give each line its words.", maxLength: 40 },
      "editor.splitLines.atSentencesCost": { description: "One line under the 'At sentences, with words' choice: what it costs, e.g. 'Transcribes it first: 1 request, about 10 seconds, Whisper.'", placeholders: { requests: "e.g. '1 request'.", time: "e.g. 'about 10 seconds'.", model: "A model name." } },
      "editor.splitLines.atSentencesOnDevice": { description: "One line under 'At sentences, with words' when transcription runs in the browser on this device." },
      "editor.splitLines.requestCount": { description: "How many transcription requests, inside editor.splitLines.atSentencesCost. More than one is an estimate, so it says 'about'. Lower case.", placeholders: { count: "A number." } },
      "editor.splitLines.aboutLower": { description: "Roughly how long, inside editor.splitLines.atSentencesCost, e.g. 'about 10 seconds'. Lower case.", placeholders: { length: "e.g. '10 seconds'." } },
      "editor.splitLines.atSentencesDone": { description: "Line under 'At sentences, with words' once the recording is transcribed.", placeholders: { count: "A number." } },
      "editor.splitLines.atSentencesWhat": { description: "What 'At sentences, with words' does, shown by its (i) when it isn't available." },
      "editor.splitLines.whatInfo": { description: "Accessible label of the (i) beside a greyed 'At sentences, with words' (screen readers only)." },
      "editor.splitLines.lineCount": { description: "How many lines the split will make, above the preview.", placeholders: { count: "A number." } },
      "editor.splitLines.lineRange": { description: "After the line count above the preview: the shortest and longest line, e.g. '2 to 7 seconds each'.", placeholders: { min: "Seconds.", max: "Seconds." } },
      "editor.splitLines.eachWithWords": { description: "After the line count above the preview when the split comes from transcribed words." },
      "editor.splitLines.clickToHear": { description: "Note under the split preview: a click on a numbered part plays it." },
      "editor.splitLines.previewLabel": { description: "Accessible name of the split preview (screen readers only)." },
      "editor.splitLines.partLabel": { description: "Accessible name of one part in the split preview (screen readers only).", placeholders: { number: "The part's number.", start: "Its start, e.g. '0:05'.", end: "Its end." } },
      "editor.splitLines.splitInto": { description: "Primary button of the Split into lines dialog.", placeholders: { count: "A number." }, maxLength: 32 },
      "editor.splitLines.transcribePreview": { description: "Primary button of the Split into lines dialog when 'At sentences, with words' is chosen and the recording isn't transcribed yet.", maxLength: 32 },
      "editor.splitLines.cutsAfterWords": { description: "Note in the Split into lines dialog before transcribing." },
      "editor.splitLines.keepsLine": { description: "Note above the Split into lines dialog's buttons when the line already has a translation or takes." },
      "editor.splitLines.reading": { description: "Shown in the Split into lines dialog while the recording is read to find its pauses." },
      "editor.splitLines.transcribing": { description: "Shown in the Split into lines dialog while the recording is transcribed." },
      "editor.splitLines.waiting": { description: "Shown while a transcription waits at the hourly limit." },
      "editor.splitLines.noPauses": { description: "Shown in the Split into lines dialog when the recording has no pause to split at." },
      "editor.splitLines.readFailed": { description: "Shown in the Split into lines dialog when the recording could not be read.", placeholders: { reason: "The error, in a few words." } },
      "editor.splitLines.cannotRead": { description: "Shown when a linked (streamed) recording is asked to split." },
      "editor.splitLines.done": { description: "Toast after a recording was split into lines; it offers Undo.", placeholders: { name: "The recording's name.", count: "How many lines." } },
      "editor.splitLines.undo": { description: "Button on the toast after a split: undo it.", maxLength: 16 },
      "editor.splitLines.failed": { description: "Toast when a split could not be written.", placeholders: { name: "The recording's name.", reason: "The error." } },
      "editor.splitLines.importTranscribing": { description: "Toast while a recording just imported with 'Import and transcribe…' is transcribed.", placeholders: { name: "The recording's name." } },
      "editor.splitLines.importDone": { description: "Toast after a recording imported with 'Import and transcribe…' was transcribed and split into lines; it offers Undo.", placeholders: { name: "The recording's name.", count: "How many lines." } },
      "editor.splitLines.importNoWords": { description: "Toast when a recording imported with 'Import and transcribe…' has no words to find.", placeholders: { name: "The recording's name." } },
      "editor.splitLines.importFailed": { description: "Toast when transcribing a just-imported recording failed. It can be transcribed later from its notice.", placeholders: { name: "The recording's name.", reason: "The error." } },
      "editor.splitLines.textStayed": { description: "Line under the 'Split … into N lines' toast when the recording already had a transcript that could not be divided between the new lines, because it has no per-word times. The whole transcript stays on the first new line." },
      "editor.splitLines.textStayedNoMatch": { description: "Line under the 'Split … into N lines' toast when the recording's transcript has per-word times, but the text was edited so much since they were found that they can't say where its words are. The whole transcript stays on the first new line." },
      "editor.splitLines.undoWaits": { description: "Toast when Undo is pressed on the split toast while the new lines are still being saved. Undo then runs by itself once they are." },
      "editor.splitLines.noPermission": { description: "The reason given, after 'Couldn't split …' or 'Couldn't transcribe …', when the person's role is too low to split a recording into lines in this project." },
      "editor.history.stepSplitLines": { description: "Name of one step in the edit history (Undo/Redo tooltips, toasts and the History panel): a source recording was split into several lines. A short verb phrase.", maxLength: 40 },
      // AQU-3025
      "editor.audio.unavailableNoBrowser": { description: "Tooltip on a greyed-out microphone button when the page has no access to browser features." },
      "editor.audio.unavailableNoRecorder": { description: "Tooltip on a greyed-out microphone button in a browser that cannot record. MediaRecorder is the browser feature's name." },
      "editor.audio.unavailableNoMicrophone": { description: "Tooltip on a greyed-out microphone button when the browser or desktop app gives no access to a microphone. Tauri is the desktop app's framework." },
      "editor.attachments.offline": { description: "Error when attaching an image or PDF to a line with no network connection." },
      "editor.attachments.emptyFile": { description: "Error after picking a file with no content to attach to a line." },
      "editor.attachments.unsupportedType": { description: "Error after picking a file of the wrong type to attach to a line." },
      "editor.attachments.tooLarge": { description: "Error after picking a file too large to attach to a line.", placeholders: { size: "Size of the picked file in megabytes.", limit: "Largest size allowed in megabytes." } },
      "editor.characters.changeOffline": {
        description: "Error toast in the editor. Someone tried to change or remove a character (the person who speaks a line) with no connection.",
      },
      "editor.characters.importOffline": {
        description: "Error toast in the editor. Importing a character sheet with no connection.",
      },
      "editor.characters.clearOffline": {
        description: "Error toast in the editor. Clearing every character from a file with no connection.",
      },
      "editor.characters.removing": {
        description: "A loading toast in the editor. A character is being taken off every line that has it.",
        placeholders: { name: "The character's name, as the team typed it.", count: "How many lines have the character." },
      },
      "editor.characters.removingProgress": {
        description: "A loading toast in the editor. Progress of taking a character off its lines.",
        placeholders: { name: "The character's name, as the team typed it.", done: "How many are finished so far.", total: "How many there are in all." },
      },
      "editor.characters.removedSaving": {
        description: "A loading toast in the editor. The character is off every line on this device; the server is not yet told.",
        placeholders: { name: "The character's name, as the team typed it." },
      },
      "editor.characters.removeFailed": {
        description: "Error toast in the editor. Taking a character off its lines failed.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.characters.removedCastFailed": {
        description: "Warning toast in the editor. The lines changed, but the list of which voice speaks which line did not.",
      },
      "editor.characters.removed": {
        description: "Success toast in the editor. The character was taken off its lines.",
        placeholders: { name: "The character's name, as the team typed it.", count: "How many lines changed." },
      },
      "editor.characters.clearOneFailed": {
        description: "Error toast in the editor. Taking the character off one line failed for an unknown reason.",
      },
      "editor.characters.savingDecisions": {
        description: "A loading toast in the editor. In the character check, someone chose which of two disagreeing sheets is right for several lines.",
        placeholders: { count: "How many choices are being saved." },
      },
      "editor.characters.savingDecisionsProgress": {
        description: "A loading toast in the editor. Progress of saving character-check choices.",
        placeholders: { done: "How many are finished so far.", total: "How many there are in all." },
      },
      "editor.characters.decisionsSaved": {
        description: "Success toast in the editor. Character-check choices were saved.",
        placeholders: { count: "How many choices were saved." },
      },
      "editor.characters.decisionsFailed": {
        description: "Error toast in the editor. Saving character-check choices failed.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.characters.undoingDecisions": {
        description: "A loading toast in the editor. Every character-check choice is being taken back.",
        placeholders: { count: "How many choices are being undone." },
      },
      "editor.characters.undoingDecisionsProgress": {
        description: "A loading toast in the editor. Progress of taking back character-check choices.",
        placeholders: { done: "How many are finished so far.", total: "How many there are in all." },
      },
      "editor.characters.decisionsUndone": {
        description: "Success toast in the editor. All character-check choices were taken back, so the lines where the two sheets disagree are listed again.",
      },
      "editor.characters.undoDecisionsFailed": {
        description: "Error toast in the editor. Taking back the character-check choices failed.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.characters.assigning": {
        description: "A loading toast in the editor. An imported character sheet is being applied, one character name per line.",
        placeholders: { count: "How many lines get a character." },
      },
      "editor.characters.assigningProgress": {
        description: "A loading toast in the editor. Progress of applying a character sheet.",
        placeholders: { done: "How many are finished so far.", total: "How many there are in all." },
      },
      "editor.characters.assignedSaving": {
        description: "A loading toast in the editor. The character sheet is applied on this device; the server is not yet told.",
        placeholders: { count: "How many lines got a character." },
      },
      "editor.characters.importFailed": {
        description: "Error toast in the editor. Applying a character sheet failed.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.characters.importedCastFailed": {
        description: "Warning toast in the editor. The lines have their characters, but the project's list of voices did not change.",
      },
      "editor.characters.peopleCount": {
        description: "Fills {people} in '12 lines now carry a character — {people}.' People are characters who speak. No capital, no full stop.",
        placeholders: { count: "How many different characters there are." },
      },
      "editor.characters.castAdded": {
        description: "Fills {added} in '12 lines now carry a character — 3 people, {added}.': characters that were not in the project's cast before. No capital, no full stop.",
        placeholders: { count: "How many characters were new." },
      },
      "editor.characters.linesImported": {
        description: "Success toast in the editor. A character sheet was applied to the file's lines. 'People' are characters.",
        placeholders: { count: "How many lines or cues now have a character.", people: "How many different characters, already translated, e.g. '3 people'." },
      },
      "editor.characters.linesImportedNewVoices": {
        description: "Success toast in the editor. A character sheet was applied to the file's lines, and some characters were new to the project's cast.",
        placeholders: { count: "How many lines or cues now have a character.", people: "How many different characters, already translated, e.g. '3 people'.", added: "How many of them are new, already translated, e.g. '2 added to the cast'." },
      },
      "editor.characters.cuesImported": {
        description: "Success toast in the editor. A character sheet was applied to the file's audio cues (lines heard in the film's sound). 'People' are characters.",
        placeholders: { count: "How many lines or cues now have a character.", people: "How many different characters, already translated, e.g. '3 people'." },
      },
      "editor.characters.cuesImportedNewVoices": {
        description: "Success toast in the editor. A character sheet was applied to the file's audio cues (lines heard in the film's sound), and some characters were new to the project's cast.",
        placeholders: { count: "How many lines or cues now have a character.", people: "How many different characters, already translated, e.g. '3 people'.", added: "How many of them are new, already translated, e.g. '2 added to the cast'." },
      },
      "editor.characters.rowsSkipped": {
        description: "A second sentence after the toast that says a character sheet was applied: rows of the sheet with no character, such as on-screen titles.",
        placeholders: { count: "How many rows were skipped." },
      },
      "editor.characters.noneLines": {
        description: "Toast in the editor. Someone asked to clear the characters from a file's subtitle lines, but there were none.",
      },
      "editor.characters.clearingLines": {
        description: "A loading toast in the editor. The character names are being taken off the file's subtitle lines.",
        placeholders: { count: "How many have a character." },
      },
      "editor.characters.clearingLinesProgress": {
        description: "A loading toast in the editor. Progress of taking the character names off the file's subtitle lines.",
        placeholders: { done: "How many are finished so far.", total: "How many there are in all." },
      },
      "editor.characters.clearedLinesSaving": {
        description: "A loading toast in the editor. The character names are off the subtitle lines on this device; the server is not yet told.",
        placeholders: { count: "How many were cleared." },
      },
      "editor.characters.clearedLines": {
        description: "Success toast in the editor. The character names were taken off the file's subtitle lines.",
        placeholders: { count: "How many were cleared." },
      },
      "editor.characters.noneCues": {
        description: "Toast in the editor. Someone asked to clear the characters from a file's audio cues (lines heard in the film's sound), but there were none.",
      },
      "editor.characters.clearingCues": {
        description: "A loading toast in the editor. The character names are being taken off the file's audio cues (lines heard in the film's sound).",
        placeholders: { count: "How many have a character." },
      },
      "editor.characters.clearingCuesProgress": {
        description: "A loading toast in the editor. Progress of taking the character names off the file's audio cues (lines heard in the film's sound).",
        placeholders: { done: "How many are finished so far.", total: "How many there are in all." },
      },
      "editor.characters.clearedCuesSaving": {
        description: "A loading toast in the editor. The character names are off the audio cues (lines heard in the film's sound) on this device; the server is not yet told.",
        placeholders: { count: "How many were cleared." },
      },
      "editor.characters.clearedCues": {
        description: "Success toast in the editor. The character names were taken off the file's audio cues (lines heard in the film's sound).",
        placeholders: { count: "How many were cleared." },
      },
      "editor.characters.clearFailed": {
        description: "Error toast in the editor. Taking every character off a file failed.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.characters.clearedCastFailed": {
        description: "Warning toast in the editor. The lines changed, but the list of which voice speaks which line did not.",
      },
      "editor.audioCues.updateOffline": {
        description: "Error toast in the editor. Importing a corrected cue file with no connection. An audio cue is a line heard in the film's sound, with its start and end time.",
      },
      "editor.audioCues.updating": {
        description: "A loading toast in the editor. A corrected cue file is being applied. An audio cue is a line heard in the film's sound, with its start and end time.",
        placeholders: { count: "How many cues change." },
      },
      "editor.audioCues.updatingProgress": {
        description: "A loading toast in the editor. Progress of applying a corrected cue file. An audio cue is a line heard in the film's sound, with its start and end time.",
        placeholders: { done: "How many are finished so far.", total: "How many there are in all." },
      },
      "editor.audioCues.updatedSaving": {
        description: "A loading toast in the editor. The cue changes are made on this device; the server is not yet told.",
        placeholders: { count: "How many cues changed." },
      },
      "editor.audioCues.updateFailed": {
        description: "Error toast in the editor. Applying a corrected cue file failed.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.audioCues.pairingProgress": {
        description: "A loading toast in the editor. New audio cues are being matched to the subtitle lines that say the same words.",
        placeholders: { done: "How many are finished so far.", total: "How many there are in all." },
      },
      "editor.audioCues.pairingUnfinished": {
        description: "Warning toast in the editor. The audio cues changed, but matching the new ones to subtitle lines failed.",
      },
      "editor.audioCues.nothingChanged": {
        description: "Success toast in the editor. The cue file that was imported matches the cues already there.",
      },
      "editor.audioCues.changeRetimed": {
        description: "One item in the list inside 'Audio cues updated — {changes}.': cues whose times changed. No capital, no full stop.",
        placeholders: { count: "How many cues." },
      },
      "editor.audioCues.changeAdded": {
        description: "One item in the list inside 'Audio cues updated — {changes}.': new cues. No capital, no full stop.",
        placeholders: { count: "How many cues." },
      },
      "editor.audioCues.changeRemoved": {
        description: "One item in the list inside 'Audio cues updated — {changes}.': deleted cues. No capital, no full stop.",
        placeholders: { count: "How many cues." },
      },
      "editor.audioCues.changePairings": {
        description: "One item in the list inside 'Audio cues updated — {changes}.': matches between a cue and a subtitle line that changed. No capital, no full stop.",
        placeholders: { count: "How many matches." },
      },
      "editor.audioCues.updated": {
        description: "Success toast in the editor. A corrected cue file was applied. An audio cue is a line heard in the film's sound, with its start and end time.",
        placeholders: { changes: "A list of what changed, built from the messages above, e.g. 'retimed 3, added 2'." },
      },
      "editor.audioCues.recordingsUnreachable": {
        description: "A second sentence after 'Audio cues updated': the cues these recordings belonged to were deleted, so nothing in the app opens them.",
        placeholders: { count: "How many recordings." },
      },
      "editor.audioCues.recordingsKept": {
        description: "A second sentence after 'Audio cues updated': every recording is still on its cue.",
        placeholders: { count: "How many recordings." },
      },
      "editor.audioCues.repairedSame": {
        description: "Success toast in the editor. Someone asked the app to match cues and subtitle lines again, and nothing changed.",
      },
      "editor.audioCues.repaired": {
        description: "Success toast in the editor. The app matched cues and subtitle lines again.",
        placeholders: { count: "How many matches changed." },
      },
      "editor.audioCues.repairFailed": {
        description: "Error toast in the editor. Matching cues and subtitle lines again failed.",
      },
      "editor.audioCues.pairingSaveFailed": {
        description: "Error toast in the editor. Linking or unlinking one cue and one subtitle line was not saved.",
      },
      "editor.audioCues.moveFailed": {
        description: "Error toast in the editor. Dragging an audio cue to a new time was not saved.",
      },
      "editor.audioCues.noPairedLine": {
        description: "Toast in the editor. Someone pressed Record on a subtitle line, but recordings belong to audio cues and no cue is matched to that line.",
      },
      "editor.subtitles.noClip": {
        description: "Error toast in the editor. Extracting subtitles from a video, but the file has no video.",
      },
      "editor.subtitles.alreadyExtracted": {
        description: "Error toast in the editor. Extracting subtitles from a video into a file that already has lines.",
      },
      "editor.subtitles.extracting": {
        description: "A loading toast in the editor. Subtitles are being taken from a video into the file.",
        placeholders: { count: "How many subtitle lines." },
      },
      "editor.captions.saveFailed": {
        description: "Error toast in the editor. The new time of a caption was not saved.",
      },
      "editor.timing.lockedProject": {
        description: "Warning toast in the editor. Someone tried to change when a line starts or ends, but the project does not allow it.",
      },
      "editor.timing.modeChangeFailed": {
        description: "Error toast in the editor. The timing mode says whether a file follows the source's times or its own recordings.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.timing.modeOffline": {
        description: "Error toast in the editor. The timing mode says whether a file follows the source's times or its own recordings.",
      },
      "editor.video.linkSaveFailed": {
        description: "Error toast in the editor. Linking a film to the file failed for an unknown reason.",
      },
      "editor.validation.changeSaveFailed": {
        description: "Error toast in the editor. Marking a translation as validated, or taking that back, was not saved.",
      },
      "editor.direction.localOnly": {
        description: "Warning toast in the editor. After an import set the text direction (left to right or right to left): it changed on this device but not for the team, because only a Maintainer can save it.",
      },
      "editor.backTranslation.saveFailed": {
        description: "Error bar in the editor. A back-translation could not be stored on this device and may be lost; the person should copy it and reload the page.",
      },
      "editor.backTranslation.glossSaveFailed": {
        description: "Error bar in the editor. A corrected word-by-word gloss could not be stored on this device and may be lost; the person should copy it and reload the page.",
      },
      "editor.backTranslation.empty": {
        description: "Error in the back-translation tab of a cell: the AI answered with no text.",
      },
      "editor.cell.saveFailed": {
        description: "Error in a cell of the editor. A change could not be stored on this device and may be lost; the person should copy the text and reload the page.",
      },
      "editor.draft.outdatedRetry": {
        description: "Error on a cell. An AI draft arrived after someone else had changed the cell. No full stop.",
      },
      "editor.draft.outdated": {
        description: "Error on a cell after drafting many cells. An AI draft arrived after someone else had changed the cell. No full stop.",
      },
      "editor.draft.noPermission": {
        description: "Error when AI drafts cannot be saved because the person's role may not edit translations. No full stop.",
      },
      "editor.draft.laneArchived": {
        description: "Error when AI drafts cannot be saved because the language was archived by a project manager.",
        placeholders: { lane: "The archived language's own label, e.g. 'Spanish'. Content, do not translate." },
      },
      "editor.draft.notPrepared": {
        description: "Error on a cell after drafting many cells: the draft was never sent. No full stop.",
      },
      "editor.draft.cellRemoved": {
        description: "Error after drafting many cells: someone deleted the cell while the AI was writing. No full stop.",
      },
      "editor.draft.refused": {
        description: "Error on a cell after drafting many cells. No full stop.",
        placeholders: { status: "The HTTP status number, e.g. 403." },
      },
      "editor.file.renameFailed": {
        description: "Error toast in the editor. Renaming a file failed for an unknown reason. No full stop.",
      },
      "editor.file.renameFailedReason": {
        description: "Error toast in the editor. Renaming files failed.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.renameFailed": {
        description: "Error toast in the editor. A track is one row of the timeline.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.addFailed": {
        description: "Error toast in the editor. A track is one row of the timeline.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.lineLengthsFailed": {
        description: "Error toast in the editor. The 'Sets line lengths' switch of a timeline track.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.colourFailed": {
        description: "Error toast in the editor. The colour of a timeline track.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.volumeFailed": {
        description: "Error toast in the editor. The volume slider of a timeline track.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.leaveFolderFailed": {
        description: "Error toast in the editor. Timeline tracks can be grouped in folders.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.moveFailed": {
        description: "Error toast in the editor. Moving a timeline track up, down or into a folder.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.makeFolderFailed": {
        description: "Error toast in the editor. A folder groups timeline tracks.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.undoFailed": {
        description: "Error toast in the editor. Undo of a change to a timeline track.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.orderOffline": {
        description: "Error toast in the editor. Dragging a timeline track with no connection.",
      },
      "editor.tracks.deleteRefused": {
        description: "Error toast in the editor. The server refused to delete the recordings on a timeline track, so the track stayed.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.deleteNotPermitted": {
        description: "Error toast in the editor. The server refused to delete the recordings on a timeline track and gave no reason. No full stop.",
      },
      "editor.tracks.deleteNotNow": {
        description: "Error toast in the editor. The server could not be reached while deleting a timeline track.",
      },
      "editor.tracks.deletePartial": {
        description: "Error toast in the editor. The timeline track is gone, but recordings on it are still stored.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.tracks.deleteFailed": {
        description: "Error toast in the editor. Deleting a timeline track failed.",
        placeholders: { reason: "Why it failed: the server's or the browser's own message, usually in English." },
      },
      "editor.bookHealth.cellExcluded": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The line is a heading, so progress leaves it out.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellAudioValidated": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. Someone approved the recording.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellRecorded": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. There is a recording nobody has approved yet.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellValidated": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. A person marked the translation as correct.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellAiDraft": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The text was written by AI and nobody has checked it.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellTranslated": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. There is text nobody has checked.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellUntranslated": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. There is no text yet.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellTextValidatedRecordingApproved": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The text is checked and the recording is validated.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellTextValidatedRecorded": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The text is checked and the recording is not validated.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellTextValidatedNotRecorded": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The text is checked and there is no recording.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellAiDraftRecordingApproved": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The text is an unchecked AI draft and the recording is validated.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellAiDraftRecorded": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The text is an unchecked AI draft and the recording is not validated.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellAiDraftNotRecorded": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The text is an unchecked AI draft and there is no recording.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellTranslatedRecordingApproved": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The text is not checked and the recording is validated.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellTranslatedRecorded": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The text is not checked and the recording is not validated.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellTranslatedNotRecorded": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. The text is not checked and there is no recording.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellNoTextRecordingApproved": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. There is no text and the recording is validated.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellNoTextRecorded": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. There is no text and the recording is not validated.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellNoTextNotRecorded": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress. A square is one line of the chapter. There is no text and there is no recording.",
        placeholders: { number: "The line's place in the chapter, counted from 1." },
      },
      "editor.bookHealth.cellWithWarning": {
        description: "Screen-reader name of one small square in the sidebar's chapter progress when an automatic check also found a problem on that line.",
        placeholders: { cell: "The square's name without the warning, already translated, e.g. 'Cell 3: untranslated'." },
      },
      "editor.health.noteStandsOut": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
      },
      "editor.health.noteForeignScript": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop. Script means writing system, such as Latin or Arabic.",
      },
      "editor.health.noteUntranslated": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
      },
      "editor.health.noteNumberMismatch": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
      },
      "editor.health.notePossibleTypo": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
      },
      "editor.health.noteTermMismatch": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
      },
      "editor.health.noteRepeated": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
      },
      "editor.health.noteWordOrder": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
      },
      "editor.health.noteSpelling": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
      },
      "editor.health.notePhrasing": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
      },
      "editor.health.noteTypoFix": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
        placeholders: { fix: "The suggested spelling, unchanged." },
      },
      "editor.health.noteRepeatedFix": {
        description: "A short reason an automatic check gives for a word, shown after the word: “casa”: … or “casa” (…). No capital, no full stop.",
      },
      "editor.health.wordNote": {
        description: "Tooltip on an underlined word in the translation: an automatic check found it unusual.",
        placeholders: { word: "The word from the translation, unchanged.", note: "The reason, one of the 'editor.health.note…' messages, already translated." },
      },
      "editor.health.wordNoteInline": {
        description: "One item in a list of words that an automatic check found unusual.",
        placeholders: { word: "The word from the translation, unchanged.", note: "The reason, one of the 'editor.health.note…' messages, already translated." },
      },
      "editor.health.phraseStandsOut": {
        description: "Tooltip on an underlined phrase in the translation.",
        placeholders: { phrase: "The phrase from the translation, unchanged." },
      },
      "editor.health.phraseStandsOutShort": {
        description: "Reason beside 'Phrase to check' in a cell's health details.",
        placeholders: { phrase: "The phrase from the translation, unchanged." },
      },
      "editor.health.signalWording": {
        description: "Label in a cell's health details and in the health ribbon's popover. After it comes words that read unnaturally.",
      },
      "editor.health.signalWords": {
        description: "Label in a cell's health details and in the health ribbon's popover. After it comes words that do not fit the project.",
      },
      "editor.health.signalMissingTerm": {
        description: "Label in a cell's health details and in the health ribbon's popover. After it comes key terms of the project that the translation leaves out.",
      },
      "editor.health.signalPhrase": {
        description: "Label in a cell's health details and in the health ribbon's popover. After it comes a phrase that does not fit the project.",
      },
      "editor.health.signalConsistency": {
        description: "Label in a cell's health details and in the health ribbon's popover. After it comes a comparison with how the project translates similar lines.",
      },
      "editor.health.signalNaturalness": {
        description: "Label in a cell's health details and in the health ribbon's popover. After it comes a comparison with the wording and flow of the project.",
      },
      "editor.health.checkOne": {
        description: "Reason beside 'Consistency note' or 'Naturalness note'.",
        placeholders: { hint: "What to look at, one of the 'editor.health.hint…' messages, already translated." },
      },
      "editor.health.checkTwo": {
        description: "Reason beside 'Consistency note' or 'Naturalness note'.",
        placeholders: { first: "What to look at, one of the 'editor.health.hint…' messages, already translated.", second: "The second thing to look at, from the same messages." },
      },
      "editor.health.hintOverallMatch": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintWordChoices": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintMissingOrExtra": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintPhraseOrder": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintNegation": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintRareWords": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintSpellingNumbers": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintLengthFlow": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintCrossCheck": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintWordFrequency": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintSpellingPatterns": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintUnusualWording": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintUnusualCombinations": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintSentenceStructure": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintPhrasingFlow": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintWordPairing": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.hintCharacterFlow": {
        description: "What to look at, placed inside 'Check …' in a cell's health details, e.g. 'Check phrase order compared with the source'. No capital, no full stop.",
      },
      "editor.health.ribbonMajorIssue": {
        description: "Screen-reader name of the thin coloured strip beside a line, when an automatic check found a serious problem.",
        placeholders: { line: "What the strip says about the line, already translated, e.g. 'Automatic estimate 40%'." },
      },
      "editor.health.ribbonIssue": {
        description: "Screen-reader name of the thin coloured strip beside a line, when an automatic check found a problem.",
        placeholders: { line: "What the strip says about the line, already translated, e.g. 'Automatic estimate 40%'." },
      },
      "editor.health.majorIssue": {
        description: "Line in the popover of the thin coloured strip beside a line: an automatic check found a serious problem.",
      },
      "editor.health.issue": {
        description: "Line in the popover of the thin coloured strip beside a line: an automatic check found a problem.",
      },
      "editor.readOnly.reviewer": {
        description: "Banner above the editor for someone who cannot edit the text. Reviewer is a role.",
      },
      "editor.readOnly.commenter": {
        description: "Banner above the editor for someone who cannot edit the text. Commenter is a role.",
      },
      "editor.readOnly.viewer": {
        description: "Banner above the editor for someone who cannot edit the text. Viewer is a role.",
      },
      "editor.readOnly.laneArchived": {
        description: "Banner above the editor for someone who cannot edit the text. The language they are in was archived by a project manager.",
        placeholders: { lane: "The archived language's own label, e.g. 'Spanish'. Content, do not translate." },
      },
      "editor.readOnly.door43Source": {
        description: "Why the source text cannot be edited. Door43 is a website the text comes from; Maintainer is a role; detach means stop following Door43.",
      },
      "editor.idml.anchorsInvalid": {
        description: "Error in a cell from an InDesign file: the hidden marks that hold its formatting are damaged. IDML is InDesign's file format.",
      },
      "editor.idml.anchorMissing": {
        description: "Error in a cell from an InDesign file when an edit is blocked. IDML is InDesign's file format.",
      },
      "editor.idml.anchorDuplicated": {
        description: "Error in a cell from an InDesign file when an edit is blocked. A slot is a stretch of text with one formatting.",
      },
      "editor.idml.anchorReordered": {
        description: "Error in a cell from an InDesign file when an edit is blocked.",
      },
      "editor.idml.newerMetadata": {
        description: "Error in a cell from an InDesign file that a newer version of the app imported. IDML is InDesign's file format.",
      },
      "editor.idml.unsupportedMetadata": {
        description: "Error in a cell from an InDesign file that the app can no longer read. IDML is InDesign's file format.",
      },
      "editor.timeline.trackTargetText": {
        description: "Name of the timeline row that holds the translated text, until someone renames it.",
      },
      "editor.timeline.trackSourceCues": {
        description: "Name of the timeline row that holds the lines heard in the film's own sound, with their times, until someone renames it.",
      },
      "editor.timeline.trackDefault": {
        description: "Name the app gives a new row on the timeline, until someone renames it.",
      },
      "editor.timeline.trackDefaultNumbered": {
        description: "Name the app gives the next new row on the timeline, until someone renames it.",
        placeholders: { number: "The number that tells several apart, from 1." },
      },
      "editor.timeline.folderDefaultNumbered": {
        description: "Name the app gives the next new folder of timeline rows, until someone renames it.",
        placeholders: { number: "The number that tells several apart, from 1." },
      },
      "editor.timeline.laneTargetTextSub": {
        description: "Small caption under the 'Target text' row's name on the timeline: what the row holds. Lower case.",
      },
      "editor.timeline.laneFolderSub": {
        description: "Small caption for a folder of rows on the timeline. A noun, lower case.",
      },
      "editor.timeline.filmOwnSound": {
        description: "The name put inside 'Mute {name}' and 'Solo {name}' on the timeline's film row: the sound recorded with the film.",
      },
      "editor.timeline.captionsOnVideo": {
        description: "One of two choices for where subtitles show: over the picture.",
        maxLength: 14,
      },
      "editor.timeline.captionsInBar": {
        description: "One of two choices for where subtitles show: in a bar under the picture.",
        maxLength: 14,
      },
      "editor.timeline.filmAudioNamed": {
        description: "Tooltip and screen-reader name of the globe button that picks one of the film's soundtracks.",
        placeholders: { name: "The soundtrack playing now, as the film names it, e.g. 'English'." },
      },
      "editor.timeline.takeRecorded": {
        description: "Heading of the details of a recording on the timeline that a person recorded, as opposed to 'Generated voice'.",
      },
      "editor.timeline.takeLength": {
        description: "The length of a recording on the timeline; s is short for seconds.",
        placeholders: { seconds: "A number with one decimal, e.g. '2.4'." },
      },
      "editor.timeline.takeLengthRatio": {
        description: "The length of a recording on the timeline, compared with the original line; s is short for seconds.",
        placeholders: { seconds: "A number with one decimal, e.g. '2.4'.", ratio: "How many times as long as the original it is, e.g. '1.3'." },
      },
      "editor.milestone.frameRange": {
        description: "Small text under a story's name in the navigator above the text. A frame is one picture of an Open Bible Stories story with its text.",
        placeholders: { range: "The frame numbers, e.g. '1–15'." },
      },
      "editor.milestone.segmentCount": {
        description: "Small text under a stretch of time in the navigator above the text. A segment is one subtitle line.",
        placeholders: { count: "How many segments." },
      },
      "editor.milestone.label.slideTitled": {
        description: "Name of a slide in the navigator above the text.",
        placeholders: { number: "The slide's number.", title: "The slide's own title. Content, do not translate." },
      },
      "editor.note.footnoteTooltip": {
        description: "Screen-reader name of a footnote mark in the text.",
        placeholders: { text: "The footnote's own text. Content." },
      },
      "editor.note.footnoteTooltipRef": {
        description: "Screen-reader name of a footnote mark in the text.",
        placeholders: { ref: "The verse it belongs to, e.g. '1:3'.", text: "The footnote's own text. Content." },
      },
      "editor.note.footnoteRef": {
        description: "Screen-reader name of a footnote mark in the text that has no text yet.",
        placeholders: { ref: "The verse it belongs to, e.g. '1:3'." },
      },
      "editor.sync.liveSynced": {
        description: "Tooltip on the small dot that says the page is up to date.",
        placeholders: { ago: "How long ago, already translated, e.g. '5s ago'." },
      },
      "editor.agentCommit.readOnly": {
        description: "Error in the side panel's editor for a translation. Nobody can edit this project now.",
      },
      "editor.agentCommit.roleCannotEdit": {
        description: "Error in the side panel's editor for a translation. The person's role may not edit.",
      },
      "editor.agentCommit.cellGone": {
        description: "Error in the side panel's editor for a translation. Someone deleted or moved the cell.",
      },
      "editor.agentCommit.lockedBy": {
        description: "Error in the side panel's editor for a translation. Someone else has the cell open.",
        placeholders: { name: "The other person's user name." },
      },
    },
  },
  surfaces: [
    {
      id: "editor-table",
      title: "Editing table",
      route: "/project/:projectId/editor",
      notes:
        "The main translation screen: one row per cell, source on one side and the " +
        "editable target on the other, with a narrow action rail of icon buttons " +
        "between them and status badges above. Almost every string here shares its " +
        "row with translation content, so a translation much longer than the " +
        "English will push controls out of view or truncate. Many labels are both " +
        "the visible text and the button's screen-reader name.",
    },
  ],
})
